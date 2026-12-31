import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { mustPass } from "mechanaria-engine-core/contract";
import {
  checkRecordedRound,
  toMinorUnits,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { describe, expect, it } from "vitest";
import { game, openHeadless, session, settle } from "./game.test-support.ts";
import { scaleRound } from "./scale-round.ts";

const verified = verifyArchive(
  readFileSync(
    fileURLToPath(
      import.meta.resolve("mechanaria-pocket-lines/math/pocket-lines.tar"),
    ),
  ),
);
if (!verified.ok) throw new Error(verified.error.message);
const { archive } = verified;
if (archive.kind !== "run-package") throw new Error("It has no rounds.");
const rounds = archive.rounds.map((round, index) =>
  mustPass(`Round ${index}`, checkRecordedRound(round)),
);

const spinButton = { scene: "pocket-table", element: "spin-button" };
const inEuros = new Intl.NumberFormat("en", {
  style: "currency",
  currency: session.currency,
});
const euros = (amount: number) => inEuros.format(amount / 100);

/** The game with a server that plays these rounds, one after the other. */
async function open(...next: RecordedRound[]) {
  let balance = Number(session.balance);
  const opened = openHeadless((path, message) => {
    if (path === "/api/session") return Promise.resolve(session);
    const { requestId, bet } = message as Record<string, string>;
    const round = next.shift();
    if (!round || !requestId || !bet) throw new Error("There is no round.");
    balance +=
      Number(toMinorUnits(round.total, bet, round.wager)) - Number(bet);
    return Promise.resolve({
      outcome: "settled",
      requestId,
      bet,
      balance: String(balance),
      round,
    });
  });
  const { network, engine, read, until, input } = opened;
  network.start(engine);
  await until(() => read("lifecycle") === "idle");
  return {
    ...opened,
    balance: () => balance,
    spin: async () => {
      input.press(spinButton);
      await until(() => read("lifecycle") === "presenting");
    },
    untilIdle: () => until(() => read("lifecycle") === "idle"),
  };
}

/** An effect may ring on after the round. A loop has to be ended. */
const loops = (playing: readonly string[]) =>
  playing.filter((id) => game.sounds[id]?.loops);

/** The grid that the math recorded last in a round. */
const gridOf = ({ events }: RecordedRound) =>
  events.flatMap(({ payload }) =>
    payload.kind === "grid-revealed" ? [payload.columns] : [],
  )[0];
const winOf = ({ total, wager }: RecordedRound, bet: number) =>
  (Number(total) * bet) / Number(wager);

it("is made for this package", () => {
  expect(archive.mathHash).toBe(game.math.identity);
  expect(rounds).toHaveLength(63);
});

it.each(rounds.map((round, index) => [index, round] as const))(
  "shows what is settled at the end of round %i",
  async (_, round) => {
    const { spin, untilIdle, read, readout, failures, balance, audio } =
      await open(round);
    await spin();
    // The bet has left, and no win has come yet.
    expect(readout("balance")).toBe("€999.00");
    expect(readout("win")).toBe("");
    await untilIdle();
    for (const name of ["bet", "balance", "win"]) {
      expect([name, read(`shown.${name}`)]).toEqual([
        name,
        read(`settled.${name}`),
      ]);
    }
    const win = winOf(round, 100);
    expect(read("shown.win")).toBe(String(win));
    expect(balance()).toBe(99_900 + win);
    expect(readout("balance")).toBe(euros(99_900 + win));
    expect(readout("win")).toBe(win === 0 ? "" : euros(win));
    expect(read("shown.grid")).toEqual(gridOf(round));
    expect(loops(audio.playing())).toEqual([]);
    expect(failures).toEqual([]);
  },
);

describe("a skip", () => {
  const first = (isSo: (round: RecordedRound) => boolean) => {
    const found = rounds.find(isSo);
    if (!found) throw new Error("There is no such round.");
    return found;
  };
  const most = rounds.reduce((one, other) =>
    other.events.length > one.events.length ? other : one,
  );
  it.each([
    ["a loss", first(({ total }) => total === "0")],
    ["a win", first(({ total }) => total !== "0")],
    ["the round with the most events", most],
  ])("ends %s in the same place, at every step", async (_, round) => {
    const walked = await open(round);
    await walked.spin();
    await walked.untilIdle();
    for (let step = 0; step < round.events.length; step += 1) {
      const { spin, until, untilIdle, read, all, input, readout, ...rest } =
        await open(round);
      await spin();
      await until(() => (read("round.cursor") as number) >= step);
      // The same button as the spin. The last steps may end at once.
      if (read("lifecycle") === "presenting") input.press(spinButton);
      await until(() => read("lifecycle") === "idle");
      await untilIdle();
      expect(all()).toEqual(walked.all());
      for (const name of ["balance", "bet", "win"] as const) {
        expect(readout(name)).toBe(walked.readout(name));
      }
      expect([step, loops(rest.audio.playing()), rest.failures]).toEqual([
        step,
        [],
        [],
      ]);
    }
  });

  it("tells no clipEnded or clipStopped on stage or reelSet on skip or jump at every step and mid-clip moment of a win and a loss", async () => {
    const winRound = first(({ total, wager }) => BigInt(total) > BigInt(wager));
    const lossRound = first(({ total }) => total === "0");

    // 1. Skip mid-clip at landing and win moments (576, 864, 1120, 1856 ms) on a fresh win.
    for (const skipAtMs of [576, 864, 1120, 1856]) {
      const { spin, clock, stage, graph, input, read, until, failures } =
        await open(winRound);
      await spin();
      for (let passed = 0; passed < skipAtMs; passed += 16) {
        await settle();
        clock.advance(16);
      }
      await settle();
      expect(read("lifecycle"), `presenting at ${skipAtMs} ms`).toBe(
        "presenting",
      );
      const stageEnds: unknown[] = [];
      const groupEnds: unknown[] = [];
      const stopStage = stage.running.listen((event, data) => {
        if (event === "clipEnded" || event === "clipStopped") {
          stageEnds.push({ event, data });
        }
      });
      const reelSet = graph.scope.targets["reelSet"]!.running;
      const stopGroup = reelSet.listen((event, data) => {
        if (event === "clipEnded" || event === "clipStopped") {
          groupEnds.push({ event, data });
        }
      });
      input.press(spinButton);
      await until(() => read("lifecycle") === "idle");
      stopStage();
      stopGroup();
      expect([skipAtMs, stageEnds, groupEnds]).toEqual([skipAtMs, [], []]);
      expect(stage.running.read("playing")).toEqual([]);
      expect(failures).toEqual([]);
    }

    // 2. Skip and jump to every step of both a win and a loss: silent on stage and reelSet.
    for (const [label, round] of [
      ["win", winRound],
      ["loss", lossRound],
    ] as const) {
      for (let step = 0; step < round.events.length; step += 1) {
        const { spin, until, engine, stage, graph, read, failures } =
          await open(round);
        await spin();
        await until(() => (read("round.cursor") as number) >= step);
        const stageEnds: unknown[] = [];
        const groupEnds: unknown[] = [];
        const stopStage = stage.running.listen((event, data) => {
          if (event === "clipEnded" || event === "clipStopped") {
            stageEnds.push({ event, data });
          }
        });
        const reelSet = graph.scope.targets["reelSet"]!.running;
        const stopGroup = reelSet.listen((event, data) => {
          if (event === "clipEnded" || event === "clipStopped") {
            groupEnds.push({ event, data });
          }
        });
        engine.jumpTo(step);
        await settle();
        engine.skip();
        await settle();
        stopStage();
        stopGroup();
        expect([label, step, stageEnds, groupEnds]).toEqual([
          label,
          step,
          [],
          [],
        ]);
        expect(stage.running.read("playing")).toEqual([]);
        expect(failures).toEqual([]);
      }
    }
  });
});

it("plays every round in one session, and the money adds up", async () => {
  const { spin, read, input, failures, balance } = await open(...rounds);
  for (const round of rounds) {
    const before = balance();
    await spin();
    input.press(spinButton);
    await settle();
    expect(read("lifecycle")).toBe("idle");
    expect(balance()).toBe(before - 100 + winOf(round, 100));
    expect(read("shown.balance")).toBe(String(balance()));
  }
  expect(failures).toEqual([]);
});

describe("one reducedMotion value per round across clips, boxes, and amount", () => {
  const multi2 = rounds[52]!;
  const outlinesOf = (stage: Awaited<ReturnType<typeof open>>["stage"]) => {
    const [first] = stage.attached(
      stage.system.element({ scene: "pocket-table", element: "win-outlines" }),
    );
    return first && "shapes" in first
      ? first.shapes.filter(
          (s) =>
            s.shape === "stamp" ||
            (s.shape === "rectangle" && s.fill !== "#000000"),
        )
      : [];
  };
  const winScaleOf = (stage: Awaited<ReturnType<typeof open>>["stage"]) => {
    const [first] = stage.attached(
      stage.system.element({ scene: "pocket-table", element: "win-value" }),
    );
    return first && "scale" in first ? (first.scale ?? 1) : 1;
  };

  for (const startReduced of [true, false]) {
    for (const toggleAtMs of [576, 1504]) {
      it(`keeps ${startReduced ? "reduced" : "normal"} motion when toggled at ${toggleAtMs} ms`, async () => {
        const { spin, clock, stage, read, until, failures } =
          await open(multi2);
        stage.setReducedMotion(startReduced);
        await spin();
        let toggled = false;
        let firstBoxOpacity: number | undefined;
        let maxScale = 1;
        for (let elapsed = 0; elapsed < 5000; elapsed += 16) {
          await settle();
          if (read("lifecycle") === "idle") break;
          if (!toggled && elapsed >= toggleAtMs) {
            toggled = true;
            stage.setReducedMotion(!startReduced);
          }
          const boxes = outlinesOf(stage);
          if (firstBoxOpacity === undefined && boxes.length > 0) {
            firstBoxOpacity = boxes[0]!.opacity ?? 1;
          }
          maxScale = Math.max(maxScale, winScaleOf(stage));
          clock.advance(16);
        }
        await until(() => read("lifecycle") === "idle");

        const relevant = stage.playedClips.filter((c) =>
          ["land", "win", "win-sparkle", "win-flourish"].includes(c.clip),
        );
        expect(relevant.map((c) => c.clip)).toEqual(
          expect.arrayContaining([
            "land",
            "win",
            "win-sparkle",
            "win-flourish",
          ]),
        );
        if (startReduced) {
          expect(
            relevant.every((c) => c.strength === 0),
            "every clip started during the round keeps strength 0",
          ).toBe(true);
          expect(firstBoxOpacity).toBeLessThan(0.5);
          expect(maxScale).toBe(1);
        } else {
          expect(
            relevant.every((c) => c.strength !== 0),
            "every clip started during the round keeps full strength",
          ).toBe(true);
          expect(firstBoxOpacity).toBeLessThan(1);
          expect(maxScale).toBeGreaterThan(1.05);
        }
        expect(failures).toEqual([]);
      });
    }
  }

  it("keeps reducedMotion on a jump inside a round and re-reads it on replay after the round finishes", async () => {
    for (const startReduced of [true, false]) {
      const { spin, clock, stage, engine, read, until, failures } =
        await open(multi2);
      stage.setReducedMotion(startReduced);
      await spin();

      // Advance into the win, toggle reducedMotion mid-round, then jump back to grid-revealed (step 8) and walk on.
      for (let t = 0; t < 1504; t += 16) {
        await settle();
        clock.advance(16);
      }
      stage.setReducedMotion(!startReduced);
      const countBeforeJump = stage.playedClips.length;
      engine.jumpTo(8);
      await settle();
      engine.walkOn();

      let jumpFirstBox: number | undefined;
      let jumpMaxScale = 1;
      for (let t = 0; t < 5000; t += 16) {
        await settle();
        if (read("lifecycle") === "idle") break;
        const boxes = outlinesOf(stage);
        if (jumpFirstBox === undefined && boxes.length > 0) {
          jumpFirstBox = boxes[0]!.opacity ?? 1;
        }
        jumpMaxScale = Math.max(jumpMaxScale, winScaleOf(stage));
        clock.advance(16);
      }
      await until(() => read("lifecycle") === "idle");

      const afterJump = stage.playedClips
        .slice(countBeforeJump)
        .filter((c) => ["win", "win-sparkle", "win-flourish"].includes(c.clip));
      expect(afterJump.map((c) => c.clip)).toEqual(
        expect.arrayContaining(["win", "win-sparkle", "win-flourish"]),
      );
      if (startReduced) {
        expect(afterJump.every((c) => c.strength === 0)).toBe(true);
        expect(jumpFirstBox).toBeLessThan(0.5);
        expect(jumpMaxScale).toBe(1);
      } else {
        expect(afterJump.every((c) => c.strength !== 0)).toBe(true);
        expect(jumpFirstBox).toBeLessThan(1);
        expect(jumpMaxScale).toBeGreaterThan(1.05);
      }

      // Now the round is finished (idle) and live reducedMotion is already `!startReduced`.
      // Replaying the finished round from step 0 reads the new live setting for clips, boxes, and amount.
      const countBeforeReplay = stage.playedClips.length;
      engine.jumpTo(0);
      await settle();
      engine.walkOn();

      let replayFirstBox: number | undefined;
      let replayMaxScale = 1;
      for (let t = 0; t < 5000; t += 16) {
        await settle();
        if (read("lifecycle") === "idle") break;
        const boxes = outlinesOf(stage);
        if (replayFirstBox === undefined && boxes.length > 0) {
          replayFirstBox = boxes[0]!.opacity ?? 1;
        }
        replayMaxScale = Math.max(replayMaxScale, winScaleOf(stage));
        clock.advance(16);
      }
      await until(() => read("lifecycle") === "idle");

      const afterReplay = stage.playedClips
        .slice(countBeforeReplay)
        .filter((c) =>
          ["land", "win", "win-sparkle", "win-flourish"].includes(c.clip),
        );
      expect(afterReplay.map((c) => c.clip)).toEqual(
        expect.arrayContaining(["land", "win", "win-sparkle", "win-flourish"]),
      );
      if (!startReduced) {
        expect(afterReplay.every((c) => c.strength === 0)).toBe(true);
        expect(replayFirstBox).toBeLessThan(0.5);
        expect(replayMaxScale).toBe(1);
      } else {
        expect(afterReplay.every((c) => c.strength !== 0)).toBe(true);
        expect(replayFirstBox).toBeLessThan(1);
        expect(replayMaxScale).toBeGreaterThan(1.05);
      }
      expect(failures).toEqual([]);
    }
  });

  it("re-reads reducedMotion when a presented round is replaced by another round via present or resumeAt", async () => {
    const r39 = rounds[39]!;
    const r52 = rounds[52]!;
    for (const method of ["present", "resumeAt"] as const) {
      for (const startReduced of [true, false]) {
        const { spin, clock, stage, engine, read, until, failures } =
          await open(r39);
        stage.setReducedMotion(startReduced);
        await spin();
        // Advance to step 8 while lifecycle is presenting.
        for (let t = 0; t < 3200; t += 16) {
          await settle();
          if ((read("round.cursor") as number) >= 8) break;
          clock.advance(16);
        }
        expect(read("lifecycle")).toBe("presenting");
        expect(read("round.cursor") as number).toBeGreaterThanOrEqual(8);

        stage.setReducedMotion(!startReduced);
        const countBeforeReplace = stage.playedClips.length;
        const answer52 = {
          outcome: "settled" as const,
          requestId: `replace-${method}-${startReduced}`,
          bet: "100",
          balance: session.balance,
          round: r52,
        };
        if (method === "present") engine.present(answer52);
        else {
          engine.resumeAt(answer52, 0);
          await settle();
          engine.walkOn();
        }

        for (let t = 0; t < 6000; t += 16) {
          await settle();
          if (read("lifecycle") === "idle") break;
          clock.advance(16);
        }
        await until(() => read("lifecycle") === "idle");

        const afterReplace = stage.playedClips
          .slice(countBeforeReplace)
          .filter((c) =>
            ["land", "win", "win-sparkle", "win-flourish"].includes(c.clip),
          );
        expect(afterReplace.length).toBeGreaterThan(0);
        if (startReduced) {
          expect(afterReplace.every((c) => c.strength !== 0)).toBe(true);
        } else {
          expect(afterReplace.every((c) => c.strength === 0)).toBe(true);
        }
        expect(failures).toEqual([]);
      }
    }
  });

  it("keeps reducedMotion from the start of the spin when toggled between waiting and presenting", async () => {
    for (const startReduced of [true, false]) {
      let resolvePlay: ((value: unknown) => void) | undefined;
      const opened = openHeadless((path, message) => {
        if (path === "/api/session") return Promise.resolve(session);
        const { requestId, bet } = message as Record<string, string>;
        return new Promise((resolve) => {
          resolvePlay = () =>
            resolve({
              outcome: "settled",
              requestId,
              bet,
              balance: session.balance,
              round: multi2,
            });
        });
      });
      const { network, engine, read, until, input, stage, clock, failures } =
        opened;
      network.start(engine);
      await until(() => read("lifecycle") === "idle");

      stage.setReducedMotion(startReduced);
      input.press(spinButton);
      await until(() => read("lifecycle") === "waiting");

      // Toggle while waiting (before the answer arrives and presentation begins).
      stage.setReducedMotion(!startReduced);
      resolvePlay?.(undefined);
      await until(() => read("lifecycle") === "presenting");

      for (let t = 0; t < 5000; t += 16) {
        await settle();
        if (read("lifecycle") === "idle") break;
        clock.advance(16);
      }
      await until(() => read("lifecycle") === "idle");

      const relevant = stage.playedClips.filter((c) =>
        ["land", "win", "win-sparkle", "win-flourish"].includes(c.clip),
      );
      expect(relevant.length).toBeGreaterThan(0);
      if (startReduced) {
        expect(relevant.every((c) => c.strength === 0)).toBe(true);
      } else {
        expect(relevant.every((c) => c.strength !== 0)).toBe(true);
      }
      expect(failures).toEqual([]);
    }
  });
});

describe("celebrating only what is won", () => {
  const lossRound = rounds.find((r) => r.total === "0")!;
  const acceptedOf = (round: RecordedRound) => {
    const ev = round.events.find(
      (e) => e.payload.kind === "win-rules-evaluated",
    );
    return ev && ev.payload.kind === "win-rules-evaluated"
      ? ev.payload.candidates.filter((c) => c.disposition === "accepted")
      : [];
  };
  const singleLineWin = rounds.find(
    (r) => r.total !== "0" && acceptedOf(r).length === 1,
  )!;
  const twoLineWin = rounds.find((r) => acceptedOf(r).length === 2)!;
  const makeFiveLineWin = (base: RecordedRound): RecordedRound => {
    const lines: readonly {
      readonly lineId: string;
      readonly positions: readonly [number, number][];
    }[] = [
      {
        lineId: "top",
        positions: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
      },
      {
        lineId: "middle",
        positions: [
          [0, 1],
          [1, 1],
          [2, 1],
        ],
      },
      {
        lineId: "bottom",
        positions: [
          [0, 2],
          [1, 2],
          [2, 2],
        ],
      },
      {
        lineId: "v",
        positions: [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
      },
      {
        lineId: "caret",
        positions: [
          [0, 2],
          [1, 1],
          [2, 0],
        ],
      },
    ];
    const each = BigInt(base.wager);
    const total = String(each * BigInt(lines.length));
    const events: RecordedRound["events"][number][] = [];
    let sequence = 0;
    let addedAwards = false;
    for (const event of base.events) {
      if (event.payload.kind === "win-rules-evaluated") {
        const template = event.payload.candidates.find(
          (c) => c.disposition === "accepted",
        )!;
        const candidates = lines.map((line, i) => ({
          ...template,
          id: `win-${i}`,
          lineId: line.lineId,
          positions: [...line.positions],
          amount: String(each),
          base: String(each),
          disposition: "accepted" as const,
        }));
        events.push({
          ...event,
          sequence: sequence++,
          payload: { ...event.payload, candidates },
        });
        continue;
      }
      if (event.payload.kind === "award-applied") {
        if (!addedAwards) {
          addedAwards = true;
          for (let i = 0; i < lines.length; i++) {
            const running = String(each * BigInt(i + 1));
            events.push({
              ...event,
              sequence: sequence++,
              delta: String(each),
              runningTotal: running,
              payload: {
                ...event.payload,
                id: `win-${i}`,
                requested: String(each),
              },
            });
          }
        }
        continue;
      }
      events.push({
        ...event,
        sequence: sequence++,
        ...(addedAwards && { runningTotal: total }),
      });
    }
    return mustPass(
      "Five-line win",
      checkRecordedRound({ ...base, total, events }),
    );
  };
  const fiveLineWin = makeFiveLineWin(twoLineWin);

  it("celebrates only when paid > bet across exact boundaries, including multiple lines", async () => {
    expect(acceptedOf(singleLineWin)).toHaveLength(1);
    expect(acceptedOf(twoLineWin)).toHaveLength(2);
    expect(acceptedOf(fiveLineWin)).toHaveLength(5);

    const bet = 100n;
    const wager = BigInt(singleLineWin.wager);
    const unit = wager / bet;
    const cases = [
      {
        label: "half",
        round: scaleRound(singleLineWin, wager / 2n, bet),
        celebrates: false,
      },
      {
        label: "below-by-1",
        round: scaleRound(singleLineWin, wager - unit, bet),
        celebrates: false,
      },
      {
        label: "exact-bet",
        round: scaleRound(singleLineWin, wager, bet),
        celebrates: false,
      },
      {
        label: "above-by-1",
        round: scaleRound(singleLineWin, wager + unit, bet),
        celebrates: true,
      },
      {
        label: "two-lines-exact-bet",
        round: scaleRound(twoLineWin, wager, bet),
        celebrates: false,
      },
      {
        label: "two-lines-above-bet",
        round: scaleRound(twoLineWin, wager + unit, bet),
        celebrates: true,
      },
      {
        label: "five-lines-exact-bet",
        round: scaleRound(fiveLineWin, wager, bet),
        celebrates: false,
      },
      {
        label: "five-lines-above-bet",
        round: scaleRound(fiveLineWin, wager + unit, bet),
        celebrates: true,
      },
    ];
    for (const { label, round, celebrates } of cases) {
      const { spin, untilIdle, read, stage, audio, failures } =
        await open(round);
      await spin();
      const clipBefore = stage.playedClips.length;
      const soundBefore = audio.started().length;
      await untilIdle();
      expect(read("settled.celebrates"), label).toBe(celebrates);
      const clips = stage.playedClips
        .slice(clipBefore)
        .map((c) => c.clip)
        .filter((c) => ["win", "win-sparkle", "win-flourish"].includes(c));
      const sounds = audio
        .started()
        .slice(soundBefore)
        .filter((s) => ["line-win", "count-up-tick"].includes(s));
      if (celebrates) {
        expect(clips.length, label).toBeGreaterThan(0);
        expect(sounds.length, label).toBeGreaterThan(0);
      } else {
        expect(clips, label).toEqual([]);
        expect(sounds, label).toEqual([]);
      }
      expect(failures).toEqual([]);
    }
  });

  it("leaves nothing behind after skipping a celebrated win while symbols are lifted, followed by a quiet round and a loss", async () => {
    const bet = 100n;
    const wager = BigInt(twoLineWin.wager);
    const bigWin = scaleRound(twoLineWin, wager * 8n, bet);
    const quietRound = scaleRound(singleLineWin, wager, bet);

    for (const extraAfterLiftMs of [0, 80, 200]) {
      const { spin, untilIdle, read, stage, audio, clock, input, failures } =
        await open(bigWin, quietRound, lossRound);

      // 1. Celebrated win: wait until a symbol win clip has actually lifted symbols, then skip.
      await spin();
      for (let i = 0; i < 400 && read("lifecycle") === "presenting"; i++) {
        await settle();
        if (
          stage.lifted("pocket-table").length > 0 &&
          stage.playedClips.some((c) => c.clip === "win")
        ) {
          break;
        }
        clock.advance(16);
      }
      for (let t = 0; t < extraAfterLiftMs; t += 16) {
        await settle();
        clock.advance(16);
      }
      expect(read("lifecycle"), `offset ${extraAfterLiftMs}ms`).toBe(
        "presenting",
      );
      expect(
        stage.lifted("pocket-table").length,
        `lifted before skip at +${extraAfterLiftMs}ms`,
      ).toBeGreaterThan(0);
      input.press(spinButton);
      await untilIdle();

      // 2. Next round at the bet: must be completely quiet with no lingering lifted symbols from the skipped big win
      const clipsBeforeQuiet = stage.playedClips.length;
      const soundsBeforeQuiet = audio.started().length;
      await spin();
      // Immediately as the new spin starts (inside #908's 120 ms ease window), nothing from the skipped big win stays lifted.
      expect(stage.lifted("pocket-table")).toEqual([]);
      await untilIdle();
      expect(read("settled.celebrates")).toBe(false);
      expect(stage.lifted("pocket-table")).toEqual([]);
      expect(
        stage.playedClips
          .slice(clipsBeforeQuiet)
          .filter((c) =>
            ["win", "win-sparkle", "win-flourish"].includes(c.clip),
          ),
      ).toEqual([]);
      expect(
        audio
          .started()
          .slice(soundsBeforeQuiet)
          .filter((s) => ["line-win", "count-up-tick"].includes(s)),
      ).toEqual([]);

      // 3. Next losing round: no leftover outlines, glow, lifted symbols, or win readout
      await spin();
      expect(stage.lifted("pocket-table")).toEqual([]);
      await untilIdle();
      expect(read("shown.win")).toBe("0");
      for (let t = 0; t < 400; t += 16) {
        await settle();
        clock.advance(16);
      }
      expect(stage.lifted("pocket-table")).toEqual([]);
      const outlines = stage.attached(
        stage.system.element({
          scene: "pocket-table",
          element: "win-outlines",
        }),
      );
      expect(outlines.flatMap((a) => ("shapes" in a ? a.shapes : []))).toEqual(
        [],
      );
      expect(failures).toEqual([]);
    }
  });
});
