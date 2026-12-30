import { readFileSync } from "node:fs";
import type { Data } from "mechanaria-engine-core/contract";
import { engineFields } from "mechanaria-engine-core/engine";
import { createModel } from "mechanaria-engine-core/model";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import { createStandInStage } from "mechanaria-engine-core/systems/frontend/stage";
import { describe, expect, it } from "vitest";
import json from "./descriptor.json" with { type: "json" };
import { counter } from "./index.ts";

const value = { scene: "table", element: "value" };
const tick = { sound: "tick" };

function open({
  countUpTime = 100,
  mediumTime = 200,
  bigTime = 300,
  mediumLimit = 3,
  bigLimit = 8,
  strength = 1,
  references = { value, tick },
  session = true,
}: {
  countUpTime?: number;
  mediumTime?: number;
  bigTime?: number;
  mediumLimit?: number;
  bigLimit?: number;
  strength?: number;
  references?: Record<string, typeof value | typeof tick>;
  session?: boolean;
} = {}) {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: { value: { x: 0, y: 0, width: 200, height: 50 } },
      portrait: { elements: { value: { x: 0, y: 0, width: 80, height: 30 } } },
    },
  });
  const audio = createStandInAudio(clock.system, {
    tick: { kind: "effect", loops: true, volume: 1 },
  });
  const model = createModel(engineFields);
  model.write("settled.celebrates", true);
  if (session) {
    model.write("session.currency", "USD");
    model.write("session.language", "en");
  }
  const systems = [clock, stage, audio];
  const running = counter.create({
    settings: {
      countUpTime,
      mediumTime,
      bigTime,
      mediumLimit,
      bigLimit,
      strength,
      amount: "shown.win",
    },
    references,
    model: model.reader,
    word: (key) => key,
    system: ({ descriptor: { name } }) =>
      systems.find(({ contract }) => contract.descriptor.name === name)
        ?.system as never,
  });
  const heard: [string, Data][] = [];
  running.listen((event, data) => heard.push([event, data]));
  return {
    clock,
    model,
    stage,
    running,
    heard,
    playing: audio.playing,
    started: audio.started,
    turn: stage.turn.bind(stage),
    text: () => {
      const [first] = stage.attached(stage.system.element(value));
      return first && "text" in first ? first.text : undefined;
    },
    scale: () => {
      const [first] = stage.attached(stage.system.element(value));
      return first && "scale" in first ? (first.scale ?? 1) : 1;
    },
    drawn: () => stage.attached(stage.system.element(value)),
    count: (amount: string) => void running.call("countTo", { amount }),
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));
const minor = (text = "") => BigInt(text.replaceAll(/\D/g, "") || 0);

it("is described as its sample says", () => {
  const sample = new URL(
    "../../../../engine/core/schemas/samples/valid/frontend/modules/counter.json",
    import.meta.url,
  );
  expect(json).toEqual(JSON.parse(readFileSync(sample, "utf8")));
});

describe("at rest", () => {
  it("shows the amount in the model, in the money of the session", () => {
    const { model, text } = open();
    model.write("shown.win", "123456");
    expect(text()).toBe("$1,234.56");
    model.write("session.language", "de");
    model.write("session.currency", "EUR");
    expect(text()?.replaceAll(/\s/g, " ")).toBe("1.234,56 €");
  });

  it("looks like the value of a label, and leaves the sides free", () => {
    expect(open().drawn()).toMatchObject([
      {
        look: {
          size: 34,
          color: "#ffffff",
          within: { x: -88, y: -25, width: 176, height: 50 },
        },
      },
    ]);
  });

  it("shows nothing for zero, and nothing before the session", () => {
    expect(open().text()).toBe("");
    const { model, text } = open({ session: false });
    model.write("shown.win", "300");
    expect(text()).toBe("");
  });
});

describe("a count", () => {
  it("refits the running amount in portrait and keeps playing the same tick", async () => {
    const { count, clock, text, turn, drawn, started, heard } = open();
    count("1000");
    clock.advance(48);
    const mid = text();
    expect(mid).not.toBe("$0.00");
    expect(mid).not.toBe("$10.00");
    turn(true);
    expect(drawn()).toMatchObject([
      {
        text: mid,
        look: { within: { x: -28, y: -15, width: 56, height: 30 } },
      },
    ]);
    clock.advance(100);
    await settle();
    expect(started()).toEqual(["tick"]);
    expect(heard).toEqual([["counted", { amount: "1000" }]]);
    expect(text()).toBe("$10.00");
  });
  it("goes up in whole minor units and ends on its amount", async () => {
    const { clock, count, text, running, heard, playing } = open();
    count("9007199254740993000001");
    const seen = [minor(text())];
    expect(running.read("isCounting")).toBe(true);
    expect(playing()).toEqual(["tick"]);
    while (clock.waiting() > 0) {
      clock.advance(1);
      seen.push(minor(text()));
    }
    expect(seen).toEqual(
      [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    expect(new Set(seen).size).toBeGreaterThan(4);
    expect(seen.at(-1)).toBe(9007199254740993000001n);
    expect(playing()).toEqual([]);
    expect(running.read("isCounting")).toBe(false);
    await settle();
    expect(heard).toEqual([["counted", { amount: "9007199254740993000001" }]]);
  });

  it("starts from what is shown now", () => {
    const { clock, count, text } = open();
    count("200");
    clock.advance(200);
    count("300");
    clock.advance(16);
    expect(minor(text())).toBeGreaterThan(200n);
    expect(minor(text())).toBeLessThan(300n);
  });

  it("settles when another overtakes it, which goes on from there", async () => {
    const { clock, count, text, heard, playing } = open();
    count("1000");
    clock.advance(48);
    const mid = minor(text());
    expect(mid).toBeGreaterThan(0n);
    expect(mid).toBeLessThan(1000n);
    count("2000");
    await settle();
    expect(heard).toEqual([["counted", { amount: "1000" }]]);
    expect(playing()).toEqual(["tick"]);
    expect(minor(text())).toBe(mid);
    clock.advance(200);
    await settle();
    expect(heard.slice(1)).toEqual([["counted", { amount: "2000" }]]);
    expect(text()).toBe("$20.00");
    expect(clock.waiting()).toBe(0);
  });

  it.each([
    ["there is no time to count", 0, "300"],
    ["the amount is lower than what is shown", 100, "50"],
    ["the amount is shown already", 100, "100"],
  ])("shows its amount at once when %s", async (_, countUpTime, amount) => {
    const { model, clock, count, text, heard, playing } = open({ countUpTime });
    model.write("shown.win", "100");
    count(amount);
    expect(minor(text())).toBe(BigInt(amount));
    expect(playing()).toEqual([]);
    expect(clock.waiting()).toBe(0);
    await settle();
    expect(heard).toEqual([["counted", { amount }]]);
  });

  it("is not disturbed by the model, and is written in a new language", () => {
    const { model, clock, count, text } = open();
    count("1000");
    clock.advance(48);
    const mid = text();
    expect(mid).not.toBe("$0.00");
    model.write("shown.win", "5");
    expect(text()).toBe(mid);
    model.write("session.currency", "EUR");
    expect(text()).toBe(mid?.replace("$", "€"));
    clock.advance(200);
    expect(text()).toBe("€10.00");
  });

  it("ends when it is reset, and nothing is shown until the model changes", async () => {
    const { model, clock, running, count, text, heard, playing } = open();
    model.write("shown.win", "100");
    count("1000");
    clock.advance(48);
    await running.call("reset");
    await settle();
    expect(text()).toBe("");
    expect(playing()).toEqual([]);
    expect(clock.waiting()).toBe(0);
    expect(heard.map(([event]) => event).sort()).toEqual([
      "counted",
      "wasReset",
    ]);
    model.write("shown.win", "200");
    expect(text()).toBe("$2.00");
  });
});

describe("a snap", () => {
  const steps = Array.from({ length: 15 }, (_, step) => step * 8);

  it.each(steps)("%i ms into a count shows the model at once", async (ms) => {
    const { model, clock, running, count, text, heard, playing } = open();
    count("200");
    clock.advance(ms);
    // As a skip does: the model has the end first, and then everything is drawn.
    model.write("shown.win", "300");
    running.snap();
    const isStill = () => {
      expect(text()).toBe("$3.00");
      expect(playing()).toEqual([]);
      expect(clock.waiting()).toBe(0);
      expect(running.read("isCounting")).toBe(false);
    };
    isStill();
    running.snap();
    clock.advance(1000);
    await settle();
    isStill();
    expect(heard).toEqual([]);
    count("400");
    clock.advance(200);
    expect(text()).toBe("$4.00");
  });

  it("works before the first trigger, and puts back what a reset hid", async () => {
    const { model, running, text } = open();
    running.snap();
    expect(text()).toBe("");
    model.write("shown.win", "100");
    await running.call("reset");
    running.snap();
    expect(text()).toBe("$1.00");
  });
});

it("counts with nothing to show it on and no sound", async () => {
  const { clock, count, running, heard } = open({ references: {} });
  count("300");
  clock.advance(48);
  running.snap();
  count("300");
  clock.advance(200);
  await settle();
  expect(heard).toEqual([["counted", { amount: "300" }]]);
});

describe("win sizes, easing, and scale", () => {
  it("uses size-specific times, slows down at the end, and stands on the amount after three quarters", async () => {
    const { model, clock, count, text, playing, heard } = open({
      countUpTime: 400,
      mediumTime: 800,
      bigTime: 1200,
    });
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    count("1000");
    // 3/4 of 1200 ms is 900 ms. Slows down: first half of 900ms (450ms) covers > half the amount.
    clock.advance(450);
    expect(minor(text())).toBeGreaterThan(500n);
    expect(minor(text())).toBeLessThan(1000n);
    clock.advance(462);
    // At 3/4 (within one frame of 900 ms), it has reached the amount and stopped ticking.
    expect(text()).toBe("$10.00");
    expect(playing()).toEqual([]);
    expect(heard).toEqual([]);
    clock.advance(288);
    await settle();
    expect(heard).toEqual([["counted", { amount: "1000" }]]);
  });

  it("grows with the size and beats softly while counting, and resets on snap and reducedMotion", async () => {
    const { model, stage, clock, count, scale, running, turn } = open({
      countUpTime: 400,
      mediumTime: 800,
      bigTime: 1200,
    });
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    count("1000");
    clock.advance(300);
    const bigMid = scale();
    expect(bigMid).toBeGreaterThan(1.1);
    turn(true);
    // Portrait readout is 30 px tall (< 34 px font), so scale is capped at 1.
    expect(scale()).toBe(1);
    turn(false);
    clock.advance(612);
    // Standing at 3/4 in landscape: still at the big size, no longer beating.
    const standing = scale();
    expect(standing).toBeGreaterThan(1.1);
    clock.advance(88);
    expect(scale()).toBe(standing);

    running.snap();
    expect(scale()).toBe(1);

    // With reducedMotion, scale stays 1 and does not beat.
    stage.setReducedMotion(true);
    model.write("lifecycle", "waiting");
    model.write("lifecycle", "presenting");
    count("2000");
    clock.advance(300);
    expect(scale()).toBe(1);
    await running.call("reset");
  });

  it("limits scale by the final amount's width so a long amount stays inside its box", async () => {
    const { model, clock, count, scale, turn, running } = open({
      countUpTime: 400,
      mediumTime: 800,
      bigTime: 1200,
    });
    // Portrait readout is only 80x30 (within 56x30), so "$1,250.00" cannot scale up past 1.
    turn(true);
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    count("125000");
    clock.advance(300);
    expect(scale()).toBe(1);
    await running.call("reset");
  });

  it("throws when created without the required engine fields", () => {
    const clock = createStandInClock();
    const stage = createStandInStage(clock.system, {
      table: { elements: { value: { x: 0, y: 0, width: 200, height: 50 } } },
    });
    const audio = createStandInAudio(clock.system, {
      tick: { kind: "effect", loops: true, volume: 1 },
    });
    const model = createModel({});
    const systems = [clock, stage, audio];
    expect(() =>
      counter.create({
        settings: {
          countUpTime: 100,
          mediumTime: 200,
          bigTime: 300,
          mediumLimit: 3,
          bigLimit: 8,
          strength: 1,
          amount: "shown.win",
        },
        references: { value, tick },
        model: model.reader,
        word: (key) => key,
        system: ({ descriptor: { name } }) =>
          systems.find(({ contract }) => contract.descriptor.name === name)
            ?.system as never,
      }),
    ).toThrow();
  });

  it("uses root panel room via scene coordinates and preserves scale on replay with amount", () => {
    const clock = createStandInClock();
    const stage = createStandInStage(clock.system, {
      table: {
        size: { x: 0, y: 0, width: 844, height: 390 },
        elements: {
          // Make-game style: root plate is 80px tall centered at (100, 100), value is 40px tall at (100, 118).
          root: { x: 50, y: 60, width: 200, height: 80 },
          value: { x: 50, y: 98, width: 200, height: 40 },
        },
      },
    });
    const audio = createStandInAudio(clock.system, {
      tick: { kind: "effect", loops: true, volume: 1 },
    });
    const model = createModel(engineFields);
    model.write("session.currency", "EUR");
    model.write("session.language", "en");
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    const systems = [clock, stage, audio];
    const running = counter.create({
      settings: {
        countUpTime: 100,
        mediumTime: 200,
        bigTime: 300,
        mediumLimit: 3,
        bigLimit: 8,
        strength: 1,
        amount: "shown.win",
      },
      references: {
        root: { scene: "table", element: "root" },
        value,
        tick,
      },
      model: model.reader,
      word: (key) => key,
      system: ({ descriptor: { name } }) =>
        systems.find(({ contract }) => contract.descriptor.name === name)
          ?.system as never,
    });
    // Replay countTo even when settled.win is 0 must scale using data.amount and root's room.
    running.replay!.apply("countTo", { amount: "799" });
    const [first] = stage.attached(stage.system.element(value));
    const scale = first && "scale" in first ? (first.scale ?? 1) : 1;
    expect(scale).toBeGreaterThan(1.1);
  });

  it("keeps held reducedMotion across a jump mid-round and through skip snap", () => {
    const { model, stage, running, scale } = open();
    stage.setReducedMotion(false);
    stage.holdReducedMotion(true);
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    // Toggle live reducedMotion mid-round, then jump via replay.apply + snap.
    stage.setReducedMotion(true);
    running.replay!.apply("countTo", { amount: "800" });
    // Even if the round ends (releasing the hold) before snap() finishes, snap keeps the applied strength.
    stage.holdReducedMotion(false);
    running.snap();
    expect(scale()).toBeGreaterThan(1.1);
  });

  it("refits scaled amount on a turn after a skip", () => {
    const { model, running, scale, turn } = open();
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    // Skip in narrow portrait (80x30 -> scale 1), then turn to wide landscape (200x50 -> scale > 1.1).
    turn(true);
    running.replay!.apply("countTo", { amount: "800" });
    running.snap();
    expect(scale()).toBe(1);
    turn(false);
    expect(scale()).toBeGreaterThan(1.1);
    // Turning back to narrow portrait shrinks back to 1.
    turn(true);
    expect(scale()).toBe(1);
  });

  it("converts root and value boxes across different scales (Pocket Lines portrait)", () => {
    const clock = createStandInClock();
    // Simulate Pocket Lines portrait: root at scale 1 (scene 1080x1920), value at scale 1.8 (scene 600x1066.67).
    const rootPart = {
      rest: { x: -240, y: -104, width: 480, height: 193.6 },
      scene: { x: -720, y: -1160, width: 1080, height: 1920 },
      visibleAtRest: true,
      pose: { x: 0, y: 0, opacity: 1, visible: true },
      onLayout: () => () => {},
      move: () => {},
      fade: () => {},
      show: () => {},
      attachText: () => {
        throw new Error("unused");
      },
      attachDrawing: () => {
        throw new Error("unused");
      },
      attachSymbol: () => {
        throw new Error("unused");
      },
      grid: {
        opening: { x: 0, y: 0, width: 0, height: 0 },
        columns: 0,
        rows: 0,
        cells: [],
        symbols: new Set<string>(),
        rest: [],
      },
      reel: () => {
        throw new Error("unused");
      },
    };
    let appliedScale = 1;
    const valuePart = {
      ...rootPart,
      rest: { x: -120, y: -32, width: 240, height: 64 },
      scene: {
        x: -720 / 1.8,
        y: -1192 / 1.8,
        width: 1080 / 1.8,
        height: 1920 / 1.8,
      },
      attachText: (look: {
        size: number;
        within?: (r: {
          x: number;
          y: number;
          width: number;
          height: number;
        }) => { x: number; y: number; width: number; height: number };
      }) => {
        const box = look.within
          ? look.within({ x: -120, y: -32, width: 240, height: 64 })
          : { x: -120, y: -32, width: 240, height: 64 };
        return {
          write: () => {},
          scale: (next: number) => {
            appliedScale = next;
          },
          maxScale: (
            words: string,
            room?: number | { width?: number; above?: number; below?: number },
          ) => {
            const estW = Math.max(1, words.length * look.size * 0.6);
            const estH = Math.max(1, look.size);
            const fit = Math.min(1, box.width / estW, box.height / estH);
            const availW =
              typeof room === "object" && room?.width !== undefined
                ? Math.min(box.width, room.width)
                : box.width;
            const availH =
              typeof room === "number"
                ? room
                : typeof room === "object" &&
                    room?.above !== undefined &&
                    room?.below !== undefined
                  ? Math.min(room.above, room.below) * 2
                  : box.height;
            const allowed = Math.min(availW / estW, availH / estH);
            return fit > 0 ? Math.max(1, allowed / fit) : 1;
          },
          remove: () => {},
        };
      },
    };
    const model = createModel(engineFields);
    model.write("session.currency", "USD");
    model.write("session.language", "en");
    model.write("settled.winMultiple", { numerator: "3", denominator: "1" });
    model.write("settled.celebrates", true);
    const audio = createStandInAudio(clock.system, {
      tick: { kind: "effect", loops: true, volume: 1 },
    });
    const fakeStage = {
      contract: { descriptor: { name: "stage" } },
      system: {
        reducedMotion: false,
        element: (ref?: { element?: string }) =>
          ref?.element === "root"
            ? rootPart
            : ref?.element === "value"
              ? valuePart
              : undefined,
      },
    };
    const systems = [clock, fakeStage, audio];
    const running = counter.create({
      settings: {
        countUpTime: 100,
        mediumTime: 200,
        bigTime: 300,
        mediumLimit: 3,
        bigLimit: 8,
        strength: 1,
        amount: "shown.win",
      },
      references: {
        root: { scene: "table", element: "root" },
        value,
        tick,
      },
      model: model.reader,
      word: (key) => key,
      system: ({ descriptor: { name } }) =>
        systems.find(({ contract }) => contract.descriptor.name === name)
          ?.system as never,
    });
    running.replay!.apply("countTo", { amount: "600" });
    expect(appliedScale).toBeGreaterThan(1.1);
  });

  it("classifies exact win-multiple boundary fractions (299/100, 300/100, 799/100, 800/100)", async () => {
    const cases = [
      { numerator: "299", denominator: "100", expectedMs: 700 },
      { numerator: "300", denominator: "100", expectedMs: 1600 },
      { numerator: "799", denominator: "100", expectedMs: 1600 },
      { numerator: "800", denominator: "100", expectedMs: 2100 },
    ] as const;
    for (const { numerator, denominator, expectedMs } of cases) {
      const { model, running, clock } = open({
        countUpTime: 700,
        mediumTime: 1600,
        bigTime: 2100,
        mediumLimit: 3,
        bigLimit: 8,
      });
      model.write("settled.winMultiple", { numerator, denominator });
      let done = false;
      void running.call("countTo", { amount: "1000" }).then(() => {
        done = true;
      });
      clock.advance(expectedMs - 16);
      await settle();
      expect(done, `${numerator}/${denominator} before ${expectedMs} ms`).toBe(
        false,
      );
      clock.advance(32);
      await settle();
      expect(done, `${numerator}/${denominator} at ${expectedMs} ms`).toBe(
        true,
      );
    }
  });

  it("shows the amount in one step at normal size without ticking when settled.celebrates is false", async () => {
    const { model, running, clock, started, playing, text, scale } = open({
      countUpTime: 700,
      mediumTime: 1600,
      bigTime: 2100,
      mediumLimit: 3,
      bigLimit: 8,
    });
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    model.write("settled.celebrates", false);
    const result = await running.call("countTo", { amount: "500" });
    expect(result).toEqual({ amount: "500" });
    expect(text()).toBe("$5.00");
    expect(scale()).toBe(1);
    expect(started()).toEqual([]);
    expect(playing()).toEqual([]);
    clock.advance(16);
    expect(text()).toBe("$5.00");
    expect(scale()).toBe(1);
  });

  it("stops listening to eachFrame once the rise finishes and waits via after until duration ends", async () => {
    const baseClock = createStandInClock();
    let frameListeners = 0;
    let framesDuringHold = 0;
    let inHold = false;
    const countedClock = {
      ...baseClock.system,
      eachFrame(run: (now: number) => void) {
        frameListeners += 1;
        const stop = baseClock.system.eachFrame((now) => {
          if (inHold) framesDuringHold += 1;
          run(now);
        });
        let stopped = false;
        return () => {
          if (stopped) return;
          stopped = true;
          frameListeners -= 1;
          stop();
        };
      },
    };
    const stage = createStandInStage(countedClock, {
      table: {
        elements: { value: { x: 0, y: 0, width: 200, height: 50 } },
      },
    });
    const audio = createStandInAudio(countedClock, {
      tick: { kind: "effect", loops: true, volume: 1 },
    });
    const model = createModel(engineFields);
    model.write("settled.celebrates", true);
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("session.currency", "USD");
    model.write("session.language", "en");
    const systems = [
      { contract: { descriptor: { name: "clock" } }, system: countedClock },
      stage,
      audio,
    ];
    const running = counter.create({
      settings: {
        countUpTime: 400,
        mediumTime: 800,
        bigTime: 1200,
        mediumLimit: 3,
        bigLimit: 8,
        strength: 1,
        amount: "shown.win",
      },
      references: { value, tick },
      model: model.reader,
      word: (key) => key,
      system: ({ descriptor: { name } }) =>
        systems.find(({ contract }) => contract.descriptor.name === name)
          ?.system as never,
    });
    const heard: [string, Data][] = [];
    running.listen((event, data) => heard.push([event, data]));

    void running.call("countTo", { amount: "1000" });
    expect(frameListeners).toBe(1);
    // Advance past 3/4 of 1200 ms (900 ms).
    baseClock.advance(912);
    expect(frameListeners).toBe(0);
    expect(heard).toEqual([]);
    inHold = true;
    // Step through the remaining 288 ms hold: zero eachFrame ticks should fire!
    for (let t = 0; t < 272; t += 16) baseClock.advance(16);
    expect(framesDuringHold).toBe(0);
    expect(heard).toEqual([]);
    baseClock.advance(32);
    await settle();
    expect(framesDuringHold).toBe(0);
    expect(heard).toEqual([["counted", { amount: "1000" }]]);
  });

  it("fades a finished win amount within 300 ms on soft reset or shown.win zeroing, with <= 1/6 step per 16 ms", async () => {
    const { model, running, clock, text, scale, drawn } = open({
      countUpTime: 100,
      mediumTime: 200,
      bigTime: 300,
    });
    const opacity = () => {
      const [first] = drawn();
      return first && "text" in first ? (first.opacity ?? 1) : 1;
    };
    model.write("settled.winMultiple", { numerator: "8", denominator: "1" });
    model.write("settled.celebrates", true);
    const done = running.call("countTo", { amount: "1000" });
    clock.advance(320);
    await done;
    expect(text()).toBe("$10.00");
    expect(scale()).toBeGreaterThan(1.1);
    expect(opacity()).toBe(1);

    // Starting a new spin writes shown.win = "0" before calling reset({ soft: true }).
    model.write("shown.win", "0");
    await running.call("reset", { soft: true });
    expect(text()).toBe("$10.00");
    expect(opacity()).toBe(1);

    let prev = 1;
    for (let t = 16; t < 300; t += 16) {
      clock.advance(16);
      const cur = opacity();
      expect(text()).toBe("$10.00");
      expect(cur).toBeLessThan(prev);
      expect(prev - cur).toBeLessThanOrEqual(1 / 6 + 1e-4);
      prev = cur;
    }
    clock.advance(32);
    expect(text()).toBe("");
    expect(scale()).toBe(1);
    expect(opacity()).toBe(1);
    expect(clock.waiting()).toBe(0);
  });

  it("clears immediately on hard reset or after a skipped win", async () => {
    const { model, running, clock, text, drawn } = open();
    const opacity = () => {
      const [first] = drawn();
      return first && "text" in first ? (first.opacity ?? 1) : 1;
    };
    // Hard reset clears a finished win in one step.
    const done = running.call("countTo", { amount: "500" });
    clock.advance(120);
    await done;
    expect(text()).toBe("$5.00");
    await running.call("reset");
    expect(text()).toBe("");
    expect(opacity()).toBe(1);
    expect(clock.waiting()).toBe(0);

    // A skipped win (snap) clears immediately on the next soft reset.
    void running.call("countTo", { amount: "800" });
    clock.advance(48);
    model.write("shown.win", "800");
    running.snap();
    expect(text()).toBe("$8.00");
    model.write("shown.win", "0");
    await running.call("reset", { soft: true });
    expect(text()).toBe("");
    expect(opacity()).toBe(1);
    expect(clock.waiting()).toBe(0);
  });
});
