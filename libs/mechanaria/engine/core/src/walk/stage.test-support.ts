import type { Json } from "../contract/index.ts";
import { samplesIn } from "../document/samples.test-support.ts";
import {
  keep,
  lamp,
  library,
  link,
  move,
  onRound,
  onTrigger,
  run,
  settle,
  shown,
  wait,
} from "../graph/stand-ins.test-support.ts";
import type { RecordedRound, RoundAnswer } from "../wire/index.ts";
import { createEngine } from "./index.ts";

/**
 * The two Pocket Lines rounds, of which the win has two awards after event 8, and one
 * whose cap pays less than its win asks for.
 */
export const rounds = Object.fromEntries(
  samplesIn("valid/wire/recorded-round").map(({ name, json }) => [
    name,
    json as RecordedRound,
  ]),
) as Readonly<Record<"win" | "loss" | "capped", RecordedRound>>;

type Settled = Extract<RoundAnswer, { outcome: "settled" }>;

/** The answer for a round with a bet of 200, after which the balance is 5000. */
export const answer = (
  round: RecordedRound,
  more: Partial<Settled> = {},
): Settled => ({
  outcome: "settled",
  requestId: "request-1",
  bet: "200",
  balance: "5000",
  round,
  ...more,
});

export const session = {
  balance: "4800",
  currency: "USD",
  language: "en",
  rules: {
    betLevels: ["100", "200"],
    minimumSpinMs: 0,
    autoplay: false,
    quickStop: false,
    turbo: true,
  },
};

/** Runs a group of lamps through the engine, from a session that has started. */
export function play(
  frontend: object,
  options: Parameters<typeof run>[1] & { readonly minimumSpinMs?: number } = {},
) {
  const { minimumSpinMs = 0, ...more } = options;
  const stage = run(frontend, more);
  const { graph, clock, reported } = stage;
  const { model } = graph;
  const engine = createEngine({
    graph,
    clock: clock.system,
    report: (failure) => reported.push(failure),
  });
  engine.start({ ...session, rules: { ...session.rules, minimumSpinMs } });
  stage.log.length = 0;

  const read = (field: string) => model.reader.read(field);
  /** Lets time pass until something is so. Fails when that takes too long. */
  const until = async (isSo: () => boolean) => {
    for (let passed = 0; passed < 5000; passed += 1) {
      await settle();
      if (isSo()) return;
      clock.advance(1);
    }
    throw new Error("This never comes.");
  };
  return {
    ...stage,
    engine,
    read,
    until,
    untilIdle: () => until(() => read("lifecycle") === "idle"),
    untilCursor: (at: number) =>
      until(() => (read("round.cursor") as number) >= at),
    /** Every field of the model. */
    all: (): Record<string, Json> =>
      Object.fromEntries(
        Object.keys(model.fields).map((name) => [name, read(name)]),
      ),
  };
}

const flasher = library("test-flasher-frontend", {
  children: { bulb: lamp("bulb") },
  fields: { ...shown("bulb"), flashes: { type: "data", start: "none" } },
  triggers: { flash: { with: { as: { type: "data" } }, finishes: "flashed" } },
  orchestrations: {
    flash: onTrigger(
      "flash",
      keep("shown.bulb", "event.as"),
      move("bulb", "white"),
      keep("flashes", "event.as"),
    ),
  },
});

/**
 * A game with something of everything that a jump has to do as a walk does: fields set
 * before and after waits, branches, a list, claims, all phases, and a group's own trigger.
 */
export const everything = {
  frontend: {
    children: {
      grid: lamp("grid"),
      wins: lamp("wins"),
      flasher: link("test-flasher-frontend"),
    },
    fields: {
      ...shown("grid", "wins"),
      drawn: { type: "data", start: null },
      paid: { type: "data", start: "nothing yet" },
      ahead: { type: "data", start: null },
    },
    orchestrations: {
      begin: onRound("round-started", [
        keep("ahead", "round.events.7.payload.stops"),
      ]),
      clear: onRound(
        "spin-started",
        [keep("shown.wins", "settled.bet"), move("wins", "dark")],
        { phase: "before" },
      ),
      spin: onRound("spin-started", [
        move("grid", "blurred", { wait: false }),
        wait(3),
      ]),
      // Only the last one is left.
      drawn: onRound("drawn", [wait(1), keep("drawn", "event.payload")]),
      stop: onRound("grid-revealed", [
        move("grid", "landing"),
        keep("shown.grid", "event.payload.columns"),
        {
          block: "first-of",
          do: [wait(4), move("grid", "bouncing")],
        },
      ]),
      show: onRound(
        "win-rules-evaluated",
        [
          {
            block: "if",
            condition: {
              left: { from: "claimed.count" },
              is: "above",
              right: { value: 0 },
            },
            then: [
              {
                block: "for-each",
                item: "award",
                in: { from: "claimed" },
                do: [
                  {
                    block: "together",
                    do: [
                      {
                        block: "call",
                        target: "flasher",
                        trigger: "flash",
                        with: { as: { from: "award.payload.id" } },
                      },
                      {
                        block: "sequence",
                        do: [wait(2), keep("shown.wins", "award.runningTotal")],
                      },
                    ],
                  },
                ],
              },
            ],
            else: [keep("shown.wins", "settled.win")],
          },
        ],
        { claims: ["award-applied"] },
      ),
      // Nothing comes here, because the claim takes every award.
      award: onRound("award-applied", [keep("paid", "event.payload.id")]),
      end: onRound("round-completed", [keep("paid", "shown.win")], {
        phase: "after",
      }),
    },
  },
  options: { groups: [flasher] },
};
