import { mustPass, type Json } from "../contract/index.ts";
import {
  roundPresentation,
  winMultiple,
  type Lifecycle,
  type RoundPresentation,
} from "../engine/index.ts";
import { stepsOfAnswers, type Graph } from "../graph/index.ts";
import type { Run } from "../orchestration/index.ts";
import type { Clock } from "../systems/clock/index.ts";
import {
  eventsInMinorUnits,
  type RecordedEvent,
  type RoundAnswer,
  type Session,
} from "../wire/index.ts";
import { goThrough } from "./go-through.ts";

/**
 * Runs a frontend graph through the lifecycle, and walks each recorded round. The app
 * tells it what the server said, and it alone writes the engine's model fields.
 */
export interface Engine {
  /**
   * A session started or was resumed. Sets its balance and rules, forgets the round
   * before it, and is idle.
   */
  start(
    session: Pick<Session, "balance" | "currency" | "language" | "rules">,
  ): void;
  /**
   * A spin was sent. Its round now has to come, and the shortest spin time runs. What
   * answers `spin-started` starts now, and the last win's amount leaves.
   */
  wait(): void;
  /**
   * The round that is waited for may be long in coming, as when the connection is lost.
   * What the wait set rolling comes to rest. The round is still waited for, and one
   * that comes is walked from its start.
   */
  rest(): void;
  /** No round will come, and nothing is known of the balance. Is idle again. */
  giveUp(): void;
  /**
   * The answer to a spin came. A settled round is walked from its start. Without a
   * round it is idle again, with the balance of the answer. A pending one is waited for.
   */
  present(answer: RoundAnswer): void;
  /** As `present`, but a settled round is shown at a step at once: at its end by default. */
  resumeAt(answer: RoundAnswer, step?: number): void;
  /** Ends the round on screen now. Does nothing when no round is being presented. */
  skip(): void;
  /**
   * Shows the round after this many of its events, and holds there. A step inside events
   * that are claimed goes on to the end of them. The last step ends the round.
   */
  jumpTo(step: number): void;
  /** Walks on from where a jump holds. */
  walkOn(): void;
  /** Ends everything, the graph too. Nothing works after it. */
  stop(): void;
}

/** The recorded round that the model holds. */
interface Round {
  readonly events: readonly RecordedEvent[];
  readonly presentation: RoundPresentation;
  /** The settled balance. */
  readonly balance: bigint;
  /** The part of it that is there without the win. */
  readonly rest: bigint;
  /** What the fields that its answers set were before it. */
  readonly before: readonly (readonly [field: string, value: Json])[];
  readonly restoreDisplay: () => void;
}

/** It carries nothing, so it is answered before its round is there. */
const spinStarted = { payload: { kind: "spin-started" } };

export function createEngine({
  graph,
  clock,
  report,
}: {
  /** The frontend graph, made with `engineFields`. */
  readonly graph: Graph;
  readonly clock: Clock;
  /** Hears of everything that goes wrong. The player goes on all the same. */
  readonly report: (failure: unknown) => void;
}): Engine {
  const { model } = graph;
  let round: Round | undefined;
  /** How many events have been shown, as `round.cursor`. */
  let cursor = 0;
  /** The answers to the event at the cursor, while it walks. */
  let walking: Run | undefined;
  /**
   * What a press started before its round was there: the answers to `spin-started`,
   * which the walk takes on, and what was there before them.
   */
  let opened:
    | (Pick<Round, "before" | "restoreDisplay"> & { readonly run: Run })
    | undefined;
  /** How often a spin was sent. */
  let presses = 0;
  /** When the spin was sent, until its own round is over. */
  let spunAt: number | undefined;
  let stopHolding = () => {};
  let stopped = false;

  const read = (field: string) => model.reader.read(field);
  /** The field is set even when a module fails to draw it, so this is no reason to stop. */
  const write = (field: string, value: Json) => {
    try {
      model.write(field, value);
    } catch (failure) {
      report(failure);
    }
  };
  const writeMany = (entries: Readonly<Record<string, Json>>) => {
    try {
      model.writeMany(entries);
    } catch (failure) {
      report(failure);
    }
  };
  const enter = (lifecycle: Lifecycle) => write("lifecycle", lifecycle);
  const isIn = (lifecycle: Lifecycle) => read("lifecycle") === lifecycle;

  /** Things to do, one after the other. A module may ask for one in the middle of another. */
  const toDo: (() => void)[] = [];
  const act = (thing: () => void) => {
    toDo.push(thing);
    if (toDo.length > 1) return;
    for (let next = toDo[0]; next; next = toDo[0]) {
      try {
        if (!stopped) next();
      } catch (failure) {
        report(failure);
      } finally {
        toDo.shift();
      }
    }
  };

  const isOver = () => cursor >= (round?.events.length ?? 0);

  /** What the event at the cursor starts, and where the cursor goes after it. */
  const nextAnswers = () => {
    const [event, ...following] = round?.events.slice(cursor) ?? [];
    if (!event) return undefined;
    const { phases, claimed } = graph.answersTo(event, following);
    return { phases, to: cursor + 1 + claimed };
  };

  /** Puts the cursor after an event, with what the player has seen by then. */
  const pass = (to: number) => {
    cursor = to;
    const step = round?.presentation.afterStep(to);
    const win = step?.["shown.win"] ?? "0";
    write("shown.win", win);
    const { balance = 0n, rest = 0n } = round ?? {};
    const there = rest + BigInt(win);
    write("shown.balance", String(there < balance ? there : balance));
    write("settled.aboveBet", step?.["settled.aboveBet"] ?? false);
    if (round?.presentation.hasFalls) {
      write("settled.celebrates", step!["settled.celebrates"]);
    }
    write("round.cursor", to);
  };

  const syncCursorFields = () => {
    if (!round) return;
    const step = round.presentation.beforeEvent(cursor);
    write("settled.aboveBet", step["settled.aboveBet"]);
    if (round.presentation.hasFalls) {
      write("settled.celebrates", step["settled.celebrates"]);
    }
  };

  /** Stops where it is. */
  const halt = () => {
    stopHolding();
    const runs = [walking, opened?.run];
    walking = undefined;
    opened = undefined;
    for (const run of runs) run?.cancel();
  };

  /** What a jump back to the start of a round puts there again. */
  const remember = (): Pick<Round, "before" | "restoreDisplay"> => ({
    before: graph.fieldsSetByRound.map((field) => [field, read(field)]),
    restoreDisplay: graph.rememberDisplay(),
  });

  /** Starts what a spin starts with, before its round is there. */
  const open = () => {
    const before = remember();
    write("shown.win", "0");
    const run = graph.start(graph.answersTo(spinStarted).phases);
    // One that the walk has taken on is reported there.
    run.done.catch((failure: unknown) => {
      if (walking !== run) report(failure);
    });
    opened = { ...before, run };
  };

  /**
   * No round is to be walked for now: what the press set rolling comes to rest, also
   * what its answers set rolling only later.
   */
  const settleDown = (run: Run) => {
    const press = presses;
    graph.rest();
    void run.done.then(
      (how) => {
        if (how === "finished" && press === presses && !stopped) graph.rest();
      },
      () => {
        // The failure was reported where the run was started.
      },
    );
  };

  const goOn = () => {
    const next = nextAnswers();
    if (!next) {
      walking = undefined;
      if (agree()) end();
      else graph.snap(end);
      return;
    }
    syncCursorFields();
    const begun =
      round?.events[cursor]?.payload.kind === spinStarted.payload.kind
        ? opened?.run
        : undefined;
    if (begun) opened = undefined;
    const run = begun ?? graph.start(next.phases);
    walking = run;
    run.done.then(
      () =>
        act(() => {
          if (walking !== run) return;
          pass(next.to);
          goOn();
        }),
      (failure: unknown) =>
        act(() => {
          report(failure);
          if (walking === run) goTo(Infinity);
        }),
    );
  };

  /** Sets every field as it is at a step. Whoever does this has everything drawn. */
  const setTo = (step: number) => {
    halt();
    round?.restoreDisplay();
    for (const [field, value] of round?.before ?? []) write(field, value);
    pass(0);
    for (
      let next = nextAnswers();
      next && cursor < step;
      next = nextAnswers()
    ) {
      syncCursorFields();
      try {
        goThrough(stepsOfAnswers(next.phases, model), write);
      } catch (failure) {
        report(failure);
      }
      pass(next.to);
    }
    if (isOver()) agree();
  };

  const goTo = (step: number) =>
    graph.snap(() => {
      enter("presenting");
      setTo(step);
      if (isOver()) end();
    });

  /** At the end of a round, what is shown is what is settled. */
  const agree = (): boolean => {
    const wrong = ["bet", "balance", "win"].filter((name) => {
      const shown = read(`shown.${name}`) as string;
      const settled = read(`settled.${name}`) as string;
      if (shown === settled) return false;
      const message = `The round ended with shown.${name} at ${shown}, and settled.${name} is ${settled}.`;
      report(new Error(message));
      write(`shown.${name}`, settled);
      return true;
    });
    return wrong.length === 0;
  };

  /** Is idle, once the spin has taken its shortest time. */
  const end = () => {
    const shortest = Number(read("rules.minimumSpinMs"));
    const left = spunAt === undefined ? 0 : spunAt + shortest - clock.now();
    if (left > 0) stopHolding = clock.after(left, () => act(beIdle));
    else beIdle();
  };
  const beIdle = () => {
    spunAt = undefined;
    enter("idle");
  };

  /**
   * Leaves the round on screen for what comes instead, which says what the lifecycle is.
   * A round that is not over has its end set first, so that its answers have set all they
   * set, and is drawn together with what comes instead.
   */
  const leaveFor = (instead: () => void) => {
    const leave = () => {
      if (!isOver()) setTo(Infinity);
      halt();
      // The time of a spin that waits is that of the round to come.
      if (!isIn("waiting")) spunAt = undefined;
      instead();
    };
    if (isOver()) leave();
    else graph.snap(leave);
  };

  /** Is idle with a balance and no round. */
  const forgetRound = (balance: string) => {
    round = undefined;
    cursor = 0;
    write("round.events", []);
    write("round.cursor", 0);
    writeMany({
      "settled.win": "0",
      "settled.winMultiple": winMultiple("0", "1"),
      "settled.celebrates": false,
      "settled.aboveBet": false,
      "settled.balance": balance,
      "shown.win": "0",
      "shown.balance": balance,
    });
    beIdle();
  };

  /** Puts a settled round in the model, with nothing of it shown yet. */
  const hold = (
    {
      bet,
      balance,
      round: recorded,
    }: Extract<RoundAnswer, { outcome: "settled" }>,
    before: Pick<Round, "before" | "restoreDisplay">,
  ) => {
    const events = mustPass("The round", eventsInMinorUnits(recorded, bet));
    const presentation = roundPresentation(recorded, bet, events);
    const win = presentation.settled["settled.win"];
    const rest = BigInt(balance) - BigInt(win);
    if (rest < 0n) {
      const message = `The balance of ${balance} is less than the win of ${win}.`;
      report(new Error(message));
    }
    round = {
      events,
      presentation,
      balance: BigInt(balance),
      rest: rest < 0n ? 0n : rest,
      before: before.before,
      restoreDisplay: before.restoreDisplay,
    };
    // At once, so that nobody hears of the new round's result beside the old events.
    writeMany({
      "round.events": events,
      ...presentation.initial,
      "settled.balance": balance,
    });
    write("shown.bet", bet);
    pass(0);
    enter("presenting");
  };

  /** Shows what an answer says, or gets a settled round ready and says that it did. */
  const take = (answer: RoundAnswer): boolean => {
    let ready = false;
    // Set aside, so that leaving what is on screen does not cancel it.
    const press = opened;
    opened = undefined;
    leaveFor(() => {
      if (answer.outcome === "pending") {
        enter("waiting");
        return;
      }
      if (answer.outcome === "settled") {
        try {
          hold(answer, press ?? remember());
          ready = true;
          return;
        } catch (failure) {
          report(failure);
        }
      }
      forgetRound(answer.balance);
    });
    if (ready || answer.outcome === "pending") opened = press;
    else if (press) settleDown(press.run);
    return ready;
  };

  return {
    start: ({ balance, currency, language, rules }) =>
      act(() =>
        // Everything, because words and money are in the session's language and currency.
        graph.snap(() =>
          leaveFor(() => {
            write("session.currency", currency);
            write("session.language", language);
            for (const [name, value] of Object.entries(rules)) {
              write(`rules.${name}`, value);
            }
            forgetRound(balance);
          }),
        ),
      ),
    wait: () =>
      act(() => {
        presses += 1;
        leaveFor(() => {
          spunAt = clock.now();
          enter("waiting");
        });
        // After the leaving, whose snap would cut it short.
        open();
      }),
    rest: () =>
      act(() => {
        const press = opened;
        opened = undefined;
        if (press) settleDown(press.run);
      }),
    giveUp: () =>
      act(() => {
        const press = opened;
        opened = undefined;
        leaveFor(beIdle);
        if (press) settleDown(press.run);
      }),
    present: (answer) =>
      act(() => {
        if (take(answer)) goOn();
      }),
    resumeAt: (answer, step = Infinity) =>
      act(() =>
        graph.snap(() => {
          if (take(answer)) goTo(step);
        }),
      ),
    skip: () =>
      act(() => {
        if (isIn("presenting") && !isOver()) goTo(Infinity);
      }),
    jumpTo: (step) =>
      act(() => {
        if (round && !isIn("waiting")) goTo(step);
      }),
    walkOn: () =>
      act(() => {
        if (isIn("presenting") && !isOver() && !walking) goOn();
      }),
    stop: () =>
      act(() => {
        stopHolding();
        walking = undefined;
        graph.stop();
        stopped = true;
      }),
  };
}
