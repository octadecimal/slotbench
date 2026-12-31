import { describe, expect, it } from "vitest";
import { mustPass } from "../contract/index.ts";
import {
  keep,
  move,
  lamp,
  onRound,
  set,
  shown,
  wait,
} from "../graph/stand-ins.test-support.ts";
import { checkRecordedRound } from "../wire/index.ts";
import { answer, everything, play, rounds } from "./stage.test-support.ts";

const { frontend, options } = everything;

describe.each(["win", "loss"] as const)("the sample %s", (name) => {
  it("walks to its end with shown equal to settled", async () => {
    const stage = play(frontend, options);
    stage.engine.present(answer(rounds[name]));
    expect(stage.read("lifecycle")).toBe("presenting");
    await stage.untilIdle();
    // Three wagers at a bet of 200, or nothing.
    const win = name === "win" ? "600" : "0";
    expect(stage.all()).toMatchObject({
      "round.cursor": rounds[name].events.length,
      "settled.win": win,
      "shown.win": win,
      "settled.bet": "200",
      "shown.bet": "200",
      "settled.balance": "5000",
      "shown.balance": "5000",
      "shown.wins": win,
      paid: win,
      drawn: rounds[name].events[6]?.payload,
    });
    expect(stage.reported).toEqual([]);
  });
});

it("has the whole round in the model from the start, in minor units", () => {
  const stage = play(frontend, options);
  stage.engine.present(answer(rounds.win));
  expect(stage.all()).toMatchObject({
    "settled.win": "600",
    "shown.win": "0",
    "round.cursor": 0,
  });
  expect(stage.read("round.events")).toHaveLength(12);
  expect(stage.read("round.events")).toMatchObject({
    9: { runningTotal: "400", payload: { requested: "400" } },
  });
  // An answer to the first event has already read ahead of it.
  expect(stage.read("ahead")).toEqual([0, 0, 0, 1, 3]);
});

it("walks once, also when it is told to walk on", async () => {
  const stage = play({
    children: { one: lamp("one") },
    fields: shown("one"),
    orchestrations: { it: onRound("round-started", [move("one", "on")]) },
  });
  stage.engine.present(answer(rounds.win));
  stage.engine.walkOn();
  await stage.untilIdle();
  expect(stage.lamp("one").calls).toHaveLength(1);
});

it("takes the bet at the start, and adds each win once it was shown", async () => {
  const stage = play({
    orchestrations: { award: onRound("award-applied", [wait(5)]) },
  });
  const seen: unknown[] = [];
  stage.graph.model.reader.subscribe(["round.cursor"], () => {
    const [at, win, balance] = ["round.cursor", "shown.win", "shown.balance"];
    seen.push([stage.read(at), stage.read(win), stage.read(balance)]);
  });
  stage.engine.present(answer(rounds.win));
  // The balance is 5000 after a win of 600, so it is 4400 without it.
  expect(stage.read("shown.balance")).toBe("4400");
  await stage.untilIdle();
  expect(seen.slice(-4)).toEqual([
    [9, "0", "4400"],
    [10, "400", "4800"],
    [11, "600", "5000"],
    [12, "600", "5000"],
  ]);
});

describe("a round that its cap ends", () => {
  /** Two wins are accepted, and the first already pays all that the cap leaves. */
  const events = rounds.capped.events.map((event) =>
    event.payload.kind === "win-rules-evaluated"
      ? {
          ...event,
          payload: {
            ...event.payload,
            candidates: event.payload.candidates.map((one) => ({
              ...one,
              disposition: "accepted" as const,
            })),
          },
        }
      : event,
  );
  const twoWins = mustPass(
    "The round",
    checkRecordedRound({ ...rounds.capped, events }),
  );
  const game = {
    fields: {
      asked: { type: "data", start: null },
      awards: { type: "data", start: null },
    },
    orchestrations: {
      win: onRound(
        "win-rules-evaluated",
        [
          wait(2),
          keep("awards", "claimed.count"),
          {
            block: "for-each",
            item: "award",
            in: { from: "claimed" },
            do: [keep("asked", "award.payload.requested")],
          },
        ],
        { claims: ["award-applied"] },
      ),
    },
  };

  it("shows what was paid, and not what the win asked for", async () => {
    const stage = play(game);
    const shows: unknown[] = [];
    stage.graph.model.reader.subscribe(["shown.win", "shown.balance"], () =>
      shows.push([stage.read("shown.win"), stage.read("shown.balance")]),
    );
    stage.engine.present(answer(twoWins));
    await stage.untilIdle();
    expect(stage.all()).toMatchObject({
      awards: 1,
      asked: "200",
      "shown.win": "120",
      "settled.win": "120",
      "shown.balance": "5000",
    });
    expect(shows).toContainEqual(["0", "4880"]);
    expect(shows.at(-1)).toEqual(["120", "5000"]);
    expect(stage.reported).toEqual([]);
  });

  it("ends the same from any step", async () => {
    const walked = play(game);
    walked.engine.present(answer(twoWins));
    await walked.untilIdle();
    for (let step = 0; step <= twoWins.events.length; step += 1) {
      const stage = play(game);
      stage.engine.resumeAt(answer(twoWins), step);
      stage.engine.walkOn();
      await stage.untilIdle();
      expect(stage.all(), `step ${step}`).toEqual(walked.all());
    }
  });
});

describe("claimed events", () => {
  const claiming = (claims: string[]) => ({
    fields: {
      taken: { type: "data", start: null },
      own: { type: "number", start: 0 },
    },
    orchestrations: {
      win: onRound("win-rules-evaluated", [keep("taken", "claimed")], {
        claims,
      }),
      award: onRound("award-applied", [set("own", 1)]),
    },
  });

  it("do not run their own answers, and are passed together", async () => {
    const stage = play(claiming(["award-applied"]));
    const cursors: unknown[] = [];
    stage.graph.model.reader.subscribe(["round.cursor"], () =>
      cursors.push(stage.read("round.cursor")),
    );
    stage.engine.present(answer(rounds.win));
    await stage.untilIdle();
    expect(stage.read("taken")).toMatchObject([
      { payload: { id: "win-0" }, runningTotal: "400" },
      { payload: { id: "win-1" }, runningTotal: "600" },
    ]);
    expect(stage.read("own")).toBe(0);
    expect(cursors).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 11, 12]);
    expect(stage.read("shown.win")).toBe("600");
  });

  it("run their own answers when no claim reaches them", async () => {
    const [start, spin, ...rest] = rounds.win.events;
    if (!start || !spin) throw new Error("The sample is too short.");
    const stage = play(claiming(["drawn"]));
    stage.engine.present(
      answer({ ...rounds.win, events: [start, spin, ...rest] }),
    );
    await stage.untilIdle();
    expect(stage.read("taken")).toEqual([]);
    expect(stage.read("own")).toBe(1);
  });
});

describe("what goes wrong", () => {
  const broken = {
    children: { one: lamp("one"), two: lamp("two") },
    fields: { ...shown("one", "two"), last: { type: "text", start: "" } },
    orchestrations: {
      stop: onRound("grid-revealed", [
        move("two", "lit"),
        { block: "call", target: "one", trigger: "fail" },
        set("shown.one", "stopped"),
      ]),
      end: onRound("round-completed", [set("last", "over")]),
    },
  };

  it("in an answer is reported, and the round ends with what is true", async () => {
    const stage = play(broken);
    stage.engine.present(answer(rounds.win));
    await stage.untilIdle();
    expect(stage.reported.map(String)).toEqual(["Error: it broke"]);
    expect(stage.all()).toMatchObject({
      "shown.win": "600",
      "shown.balance": "5000",
      "round.cursor": 12,
      "shown.one": "stopped",
      last: "over",
    });
    expect(stage.allDrawn()).toBe(true);
    // The next round walks as if nothing had happened.
    stage.engine.present(answer(rounds.loss));
    expect(stage.read("lifecycle")).toBe("presenting");
    await stage.untilIdle();
    expect(stage.read("shown.balance")).toBe("5000");
  });

  it("in an answer that a jump has already left does not end the round", async () => {
    const stage = play({
      ...broken,
      children: {
        one: lamp("one", { settings: { speaks: true } }),
        two: lamp("two"),
      },
    });
    stage.engine.present(answer(rounds.win));
    await stage.untilCursor(7);
    // The failed answer has its modules drawn, and one of them says so.
    let asked = false;
    stage.child("one").listen(() => {
      if (!asked) stage.engine.jumpTo(2);
      asked = true;
    });
    await stage.advance(50);
    expect(stage.reported.map(String)).toEqual(["Error: it broke"]);
    expect(stage.read("round.cursor")).toBe(2);
  });

  it("in a balance that is less than the win is reported, and never shows more", async () => {
    const stage = play({});
    const balances: unknown[] = [];
    stage.graph.model.reader.subscribe(["shown.balance"], () =>
      balances.push(stage.read("shown.balance")),
    );
    // The awards pay 400 and then 200.
    stage.engine.present(answer(rounds.win, { balance: "500" }));
    await stage.untilIdle();
    expect(balances).toEqual(["0", "400", "500"]);
    expect(stage.reported.map(String)).toEqual([
      "Error: The balance of 500 is less than the win of 600.",
    ]);
  });

  it("in a block that cannot be done is reported, also at the end of a jump", async () => {
    const stage = play({
      fields: broken.fields,
      orchestrations: {
        broken: onRound("drawn", [keep("last", "event.payload.nothing")]),
        end: onRound("round-completed", [set("last", "over")]),
      },
    });
    stage.engine.present(answer(rounds.win));
    await stage.untilIdle();
    expect(stage.reported.length).toBeGreaterThan(0);
    expect(stage.all()).toMatchObject({ last: "over", "shown.win": "600" });
  });

  it("in a module that draws the model is reported, and the walk goes on", async () => {
    const stage = play({});
    stage.graph.model.reader.subscribe(["shown.win"], () => {
      throw new Error("no such element");
    });
    stage.engine.present(answer(rounds.win));
    await stage.untilIdle();
    expect(stage.read("shown.win")).toBe("600");
    // At each of the two awards.
    expect(stage.reported).toHaveLength(2);
  });

  it("in a total that the events do not reach is reported, and the total shown", async () => {
    for (const end of ["walk", "skip"]) {
      const stage = play({
        ...broken,
        orchestrations: {
          end: onRound("round-completed", [move("one", "lit")]),
        },
      });
      const wrong = { ...rounds.win, total: "4000000" };
      stage.engine.present(answer(wrong));
      if (end === "skip") stage.engine.skip();
      await stage.untilIdle();
      const failures = stage.reported.map(String).join();
      expect(failures).toContain("shown.win at 600, and settled.win is 800");
      expect(failures).toContain("shown.balance at 4800");
      expect(stage.all()).toMatchObject({
        "shown.win": "800",
        "shown.balance": "5000",
      });
      expect(stage.allDrawn()).toBe(true);
    }
  });

  it("in a round that its bet does not divide is reported, and is not walked", () => {
    const stage = play(broken);
    stage.engine.wait();
    stage.engine.present(
      answer({ ...rounds.win, wager: "7" }, { balance: "4900" }),
    );
    expect(stage.reported).toHaveLength(1);
    expect(stage.all()).toMatchObject({
      lifecycle: "idle",
      "shown.balance": "4900",
      "settled.balance": "4900",
      "round.events": [],
    });
  });
});

describe("settled.winMultiple", () => {
  it("is set from the paid win and bet before the first box, and after skip, jump and resume", () => {
    const stage = play(frontend, options);
    stage.engine.present(answer(rounds.win));
    // 600 / 200 = 3/1
    expect(stage.read("settled.winMultiple")).toEqual({
      numerator: "3",
      denominator: "1",
    });

    stage.engine.jumpTo(5);
    expect(stage.read("settled.winMultiple")).toEqual({
      numerator: "3",
      denominator: "1",
    });

    stage.engine.skip();
    expect(stage.read("settled.winMultiple")).toEqual({
      numerator: "3",
      denominator: "1",
    });

    stage.engine.resumeAt(answer(rounds.capped), 5);
    // Capped round pays 120 of bet 200 (120 / 200 = 3/5)
    expect(stage.read("settled.winMultiple")).toEqual({
      numerator: "3",
      denominator: "5",
    });
  });

  it("resets to zero on a loss", async () => {
    const stage = play(frontend, options);
    stage.engine.present(answer(rounds.win));
    await stage.untilIdle();
    stage.engine.present(answer(rounds.loss));
    expect(stage.read("settled.winMultiple")).toEqual({
      numerator: "0",
      denominator: "1",
    });
  });

  it("writes settled.win and settled.winMultiple together so subscribers see both updated", () => {
    const stage = play(frontend, options);
    const seen: unknown[] = [];
    stage.graph.model.reader.subscribe(["settled.win"], () => {
      seen.push([stage.read("settled.win"), stage.read("settled.winMultiple")]);
    });
    stage.engine.present(answer(rounds.win));
    expect(seen).toEqual([["600", { numerator: "3", denominator: "1" }]]);
  });
});

describe("settled.celebrates", () => {
  it("starts false, is true only when win > bet, and updates with settled.win across skip, jump, resume, and giveUp", () => {
    const stage = play(frontend, options);
    expect(stage.read("settled.celebrates")).toBe(false);

    const seen: unknown[] = [];
    stage.graph.model.reader.subscribe(["settled.win"], () => {
      seen.push([stage.read("settled.win"), stage.read("settled.celebrates")]);
    });

    // 600 / 200 -> true
    stage.engine.present(answer(rounds.win));
    expect(stage.read("settled.celebrates")).toBe(true);
    stage.engine.jumpTo(5);
    expect(stage.read("settled.celebrates")).toBe(true);
    stage.engine.skip();
    expect(stage.read("settled.celebrates")).toBe(true);

    // Capped round pays 120 of bet 200 -> false
    stage.engine.resumeAt(answer(rounds.capped), 5);
    expect(stage.read("settled.celebrates")).toBe(false);

    // Exact bet: 120 / 120 -> false (capped round with total = wager)
    const singleAward = {
      ...rounds.win,
      total: rounds.win.wager,
      events: rounds.win.events.flatMap((e) => {
        if (e.payload.kind === "win-rules-evaluated") {
          return [
            {
              ...e,
              payload: {
                ...e.payload,
                candidates: e.payload.candidates.slice(0, 1).map((c) => ({
                  ...c,
                  amount: rounds.win.wager,
                  base: rounds.win.wager,
                })),
              },
            },
          ];
        }
        if (e.payload.kind === "award-applied") {
          if (e.payload.id !== "win-0") return [];
          return [
            {
              ...e,
              delta: rounds.win.wager,
              runningTotal: rounds.win.wager,
              payload: { ...e.payload, requested: rounds.win.wager },
            },
          ];
        }
        if (e.payload.kind === "round-completed") {
          return [{ ...e, runningTotal: rounds.win.wager }];
        }
        return [e];
      }),
    };
    stage.engine.present(answer(singleAward, { bet: "200" }));
    expect(stage.read("settled.celebrates")).toBe(false);

    stage.engine.present(answer(rounds.loss));
    expect(stage.read("settled.celebrates")).toBe(false);
    expect(seen).toEqual([
      ["600", true],
      ["120", false],
      ["200", false],
      ["0", false],
    ]);
  });
});

describe("settled.aboveBet", () => {
  const makeTwoStepRound = (secondWinAmount: string, cap: string | null) =>
    ({
      ...rounds.win,
      wager: "1000000",
      rules: { cap, stepLimit: 4096 },
      total: String(
        (() => {
          const first = 500000n;
          const second = BigInt(secondWinAmount);
          if (cap === null) return first + second;
          const c = BigInt(cap);
          const s = first + second;
          return s < c ? s : c;
        })(),
      ),
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started" },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "win-rules-evaluated",
            candidates: [
              {
                id: "win-0",
                ruleId: "line",
                lineId: "top",
                symbolId: "cherry",
                positions: [
                  [0, 0],
                  [1, 0],
                  [2, 0],
                ],
                base: "500000",
                bonuses: [],
                multiplier: "1",
                amount: "500000",
                disposition: "accepted",
              },
            ],
          },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "500000",
          runningTotal: "500000",
          payload: { kind: "award-applied", id: "win-0", requested: "500000" },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "0",
          runningTotal: "500000",
          payload: {
            kind: "win-rules-evaluated",
            candidates: [
              {
                id: "win-1",
                ruleId: "line",
                lineId: "mid",
                symbolId: "cherry",
                positions: [
                  [0, 1],
                  [1, 1],
                  [2, 1],
                ],
                base: secondWinAmount,
                bonuses: [],
                multiplier: "1",
                amount: secondWinAmount,
                disposition: "accepted",
              },
            ],
          },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: String(
            cap === null
              ? BigInt(secondWinAmount)
              : BigInt(secondWinAmount) < BigInt(cap) - 500000n
                ? BigInt(secondWinAmount)
                : BigInt(cap) - 500000n,
          ),
          runningTotal: String(
            cap === null
              ? 500000n + BigInt(secondWinAmount)
              : 500000n + BigInt(secondWinAmount) < BigInt(cap)
                ? 500000n + BigInt(secondWinAmount)
                : BigInt(cap),
          ),
          payload: {
            kind: "award-applied",
            id: "win-1",
            requested: secondWinAmount,
          },
        },
        {
          sequence: 5,
          modePath: ["base"],
          delta: "0",
          runningTotal: String(
            cap === null
              ? 500000n + BigInt(secondWinAmount)
              : 500000n + BigInt(secondWinAmount) < BigInt(cap)
                ? 500000n + BigInt(secondWinAmount)
                : BigInt(cap),
          ),
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    }) satisfies typeof rounds.win;

  it("counts the win being shown before award-applied, respects the cap, and rewinds on jump and reload", () => {
    const stage = play(frontend, options);
    const above = makeTwoStepRound("600000", null); // 0.5x then 0.6x -> 1.1x > 1x
    const exactBet = makeTwoStepRound("500000", null); // 0.5x then 0.5x -> 1.0x (not above bet)
    const cappedAtBet = makeTwoStepRound("600000", "1000000"); // 0.5x + 0.6x capped at 1.0x

    // Two rounds identical up to step 3 answer the same at step 3 (0.5x <= 1x -> false)
    stage.engine.resumeAt(answer(above, { bet: "200" }), 3);
    expect(stage.read("settled.aboveBet")).toBe(false);
    stage.engine.resumeAt(answer(exactBet, { bet: "200" }), 3);
    expect(stage.read("settled.aboveBet")).toBe(false);

    // At step 4 (after second win-rules-evaluated), above is true, exactBet and cappedAtBet are false
    stage.engine.resumeAt(answer(above, { bet: "200" }), 4);
    expect(stage.read("settled.aboveBet")).toBe(true);
    // Rewind via jumpTo back to step 2 -> false again
    stage.engine.jumpTo(2);
    expect(stage.read("settled.aboveBet")).toBe(false);

    stage.engine.resumeAt(answer(exactBet, { bet: "200" }), 4);
    expect(stage.read("settled.aboveBet")).toBe(false);

    stage.engine.resumeAt(answer(cappedAtBet, { bet: "200" }), 4);
    expect(stage.read("settled.aboveBet")).toBe(false);
  });

  it("updates settled.aboveBet before win-rules-evaluated is answered during live walk and jumpTo", async () => {
    const probeFrontend = {
      children: { one: lamp("one") },
      fields: {
        ...shown("one"),
        sawAboveOnEval: { type: "boolean" as const, start: false },
      },
      orchestrations: {
        onEval: onRound("win-rules-evaluated", [
          {
            block: "set" as const,
            field: "sawAboveOnEval",
            to: { from: "settled.aboveBet" },
          },
          move("one", 10),
        ]),
      },
    };
    const stage = play(probeFrontend, options);
    const above = makeTwoStepRound("600000", null); // step 1: 0.5x <= 1x, step 2: 0.5x + 0.6x = 1.1x > 1x

    // Live walk: pause mid-way through each win-rules-evaluated (while move("one", 10) is running, BEFORE pass).
    stage.engine.present(answer(above, { bet: "200" }));
    await stage.untilCursor(1);
    expect(stage.read("round.cursor")).toBe(1);
    expect(stage.read("settled.aboveBet")).toBe(false);
    expect(stage.read("sawAboveOnEval")).toBe(false);

    await stage.untilCursor(3);
    // Now paused INSIDE win-rules-evaluated #2 (cursor === 3, BEFORE award-applied and BEFORE pass(4)):
    // settled.aboveBet must ALREADY be true while the win is being shown.
    expect(stage.read("round.cursor")).toBe(3);
    expect(stage.read("settled.aboveBet")).toBe(true);
    expect(stage.read("sawAboveOnEval")).toBe(true);

    await stage.untilIdle();
    expect(stage.read("sawAboveOnEval")).toBe(true);

    // Jump/replay (setTo): jumping right after win-rules-evaluated #1 vs #2 must see the same values during evaluation.
    stage.engine.jumpTo(2);
    expect(stage.read("sawAboveOnEval")).toBe(false);
    stage.engine.jumpTo(4);
    expect(stage.read("sawAboveOnEval")).toBe(true);
  });
});
