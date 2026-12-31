import { mustPass, type Json } from "../contract/index.ts";
import type { Lifecycle } from "../engine/index.ts";
import { settledOfRound, winMultiple } from "../engine/index.ts";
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
  /** A spin was sent. Its round now has to come, and the shortest spin time runs. */
  wait(): void;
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
  readonly bet: bigint;
  readonly cap: bigint | null;
  readonly hasFalls: boolean;
  readonly celebrates: boolean;
  readonly settledWin: string;
  /** The running total before the final paying wave of a celebrating cascade round. */
  readonly beforeLastWin: string;
  /** The settled balance. */
  readonly balance: bigint;
  /** The part of it that is there without the win. */
  readonly rest: bigint;
  /** What the fields that its answers set were before it. */
  readonly before: readonly (readonly [field: string, value: Json])[];
  readonly restoreDisplay: () => void;
}

/** Whether the round's total through event `upTo` (inclusive), counting accepted wins of any `win-rules-evaluated` before their awards, is strictly above `bet`. */
function isAboveBet(
  events: readonly RecordedEvent[],
  upTo: number,
  bet: bigint,
  cap: bigint | null,
): boolean {
  if (upTo < 0 || events.length === 0) return false;
  const end = Math.min(upTo, events.length - 1);
  let running = 0n;
  let pending: { id: string; amount: string }[] = [];
  const paid = new Set<string>();
  for (let i = 0; i <= end; i += 1) {
    const event = events[i]!;
    const { payload } = event;
    if (payload.kind === "win-rules-evaluated") {
      pending = payload.candidates
        .filter((c) => c.disposition === "accepted")
        .map((c) => ({ id: c.id, amount: c.amount }));
      paid.clear();
    } else if (payload.kind === "award-applied") {
      running = BigInt(event.runningTotal);
      paid.add(payload.id);
    }
  }
  for (const win of pending) {
    if (paid.has(win.id)) continue;
    const requested = BigInt(win.amount);
    if (cap === null) {
      running += requested;
    } else {
      const left = cap - running;
      if (left > 0n) running += requested < left ? requested : left;
    }
  }
  return running > bet;
}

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
    const rawWin = round?.events[to - 1]?.runningTotal ?? "0";
    const win =
      round &&
      round.hasFalls &&
      round.celebrates &&
      to < round.events.length &&
      rawWin === round.settledWin
        ? round.beforeLastWin
        : rawWin;
    write("shown.win", win);
    const { balance = 0n, rest = 0n } = round ?? {};
    const there = rest + BigInt(win);
    write("shown.balance", String(there < balance ? there : balance));
    write(
      "settled.aboveBet",
      round ? isAboveBet(round.events, to - 1, round.bet, round.cap) : false,
    );
    if (round?.hasFalls) {
      write(
        "settled.celebrates",
        to >= round.events.length ? round.celebrates : false,
      );
    }
    write("round.cursor", to);
  };

  const syncCursorFields = () => {
    if (!round) return;
    write(
      "settled.aboveBet",
      isAboveBet(round.events, cursor, round.bet, round.cap),
    );
    if (round.hasFalls) {
      const atEnd = round.events[cursor]?.payload.kind === "round-completed";
      write("settled.celebrates", atEnd ? round.celebrates : false);
    }
  };

  /** Stops where it is. */
  const halt = () => {
    stopHolding();
    const run = walking;
    walking = undefined;
    run?.cancel();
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
    const run = graph.start(next.phases);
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
  const hold = ({
    bet,
    balance,
    round: recorded,
  }: Extract<RoundAnswer, { outcome: "settled" }>) => {
    const events = mustPass("The round", eventsInMinorUnits(recorded, bet));
    const settled = settledOfRound(recorded, bet);
    const win = settled["settled.win"];
    const rest = BigInt(balance) - BigInt(win);
    if (rest < 0n) {
      const message = `The balance of ${balance} is less than the win of ${win}.`;
      report(new Error(message));
    }
    const hasFalls = events.some(
      (event) => event.payload.kind === "grid-transformed",
    );
    let beforeLastWin = "0";
    if (hasFalls && settled["settled.celebrates"]) {
      let lastPaid = -1;
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i]!;
        if (
          event.payload.kind === "award-applied" &&
          BigInt(event.delta) > 0n
        ) {
          lastPaid = i;
          break;
        }
      }
      if (lastPaid >= 0) {
        let waveStart = lastPaid;
        while (
          waveStart > 0 &&
          events[waveStart - 1]!.payload.kind === "award-applied"
        ) {
          waveStart -= 1;
        }
        beforeLastWin = events[waveStart - 1]?.runningTotal ?? "0";
      }
    }
    const cap =
      recorded.rules.cap === null
        ? null
        : (BigInt(recorded.rules.cap) * BigInt(bet)) / BigInt(recorded.wager);
    round = {
      events,
      bet: BigInt(bet),
      cap,
      hasFalls,
      celebrates: settled["settled.celebrates"],
      settledWin: win,
      beforeLastWin,
      balance: BigInt(balance),
      rest: rest < 0n ? 0n : rest,
      before: graph.fieldsSetByRound.map((field) => [field, read(field)]),
      restoreDisplay: graph.rememberDisplay(),
    };
    writeMany({
      ...settled,
      ...(hasFalls && { "settled.celebrates": false }),
      "settled.balance": balance,
    });
    write("round.events", events);
    write("shown.bet", bet);
    pass(0);
    enter("presenting");
  };

  /** Shows what an answer says, or gets a settled round ready and says that it did. */
  const take = (answer: RoundAnswer): boolean => {
    let ready = false;
    leaveFor(() => {
      if (answer.outcome === "pending") {
        enter("waiting");
        return;
      }
      if (answer.outcome === "settled") {
        try {
          hold(answer);
          ready = true;
          return;
        } catch (failure) {
          report(failure);
        }
      }
      forgetRound(answer.balance);
    });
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
      act(() =>
        leaveFor(() => {
          spunAt = clock.now();
          enter("waiting");
        }),
      ),
    giveUp: () => act(() => leaveFor(beIdle)),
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
