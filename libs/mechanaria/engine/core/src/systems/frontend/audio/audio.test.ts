import { describe, expect, it } from "vitest";
import { systemDescriptorSchema } from "../../../contract/index.ts";
import { samplesIn } from "../../../document/samples.test-support.ts";
import {
  call,
  event,
  onRound,
  run,
  settle as settled,
} from "../../../graph/stand-ins.test-support.ts";
import { createStandInClock } from "../../clock/index.ts";
import { createStandInStage } from "../stage/index.ts";
import { audio, createStandInAudio } from "./index.ts";

const bank = {
  click: { kind: "effect", loops: false, volume: 1 },
  spin: { kind: "effect", loops: true, volume: 0.6 },
  jingle: { kind: "music", loops: false, volume: 1 },
  tune: { kind: "music", loops: true, volume: 0.5 },
} as const;

/** Every sound that does not loop takes a second. */
function open(onStage: readonly string[] = []) {
  const clock = createStandInClock();
  const stage = createStandInStage(
    clock.system,
    { table: { elements: {} }, bonus: { elements: {} } },
    onStage,
  );
  const sound = createStandInAudio(clock.system, bank, {
    stage,
    scenes: {
      table: { plays: ["tune"] },
      bonus: { plays: ["tune", "jingle"] },
    },
  });
  const heard: unknown[] = [];
  sound.running.listen((event, data) => heard.push([event, data["sound"]]));
  return { ...sound, clock, stage: stage.running, heard };
}
/** Lets everything that waits for a promise go on. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

it("uses its own descriptor as its sample", () => {
  const sample = samplesIn("valid/frontend/systems").find(
    ({ name }) => name === "audio",
  );
  expect(systemDescriptorSchema.parse(sample?.json)).toEqual(audio.descriptor);
});

describe("a sound of a module", () => {
  it("plays to its end, also twice at once", () => {
    const { system, playing, clock } = open();
    const click = system.sound({ sound: "click" });
    click.play();
    clock.advance(500);
    click.play();
    expect(playing()).toEqual(["click", "click"]);
    clock.advance(500);
    expect(playing()).toEqual(["click"]);
    clock.advance(500);
    expect(playing()).toEqual([]);
    expect(clock.waiting()).toBe(0);
  });

  it("goes on until it is stopped when it loops, and is there once", () => {
    const { system, playing, clock } = open();
    const spin = system.sound({ sound: "spin" });
    spin.play();
    spin.play();
    clock.advance(60_000);
    expect(playing()).toEqual(["spin"]);
    spin.stop();
    spin.stop();
    expect(playing()).toEqual([]);
    spin.play();
    expect(playing()).toEqual(["spin"]);
  });

  it("is ended only by the one who has it", () => {
    const { system, running, playing } = open(["table"]);
    const mine = system.sound({ sound: "click" });
    const other = system.sound({ sound: "click" });
    mine.play();
    mine.play();
    other.play();
    void running.call("play", { sound: "click" });
    expect(playing()).toEqual(["tune", "click", "click", "click", "click"]);
    mine.stop();
    expect(playing()).toEqual(["tune", "click", "click"]);
    running.snap();
    expect(playing()).toEqual(["tune", "click"]);
    other.stop();
    expect(playing()).toEqual(["tune"]);
  });

  it("is skipped when the reference is not set, and must be in the bank", () => {
    const { system } = open();
    expect(system.sound(undefined)).toBeUndefined();
    expect(() => system.sound({ sound: "gong" })).toThrow('no sound "gong"');
    expect(() => system.sound({ scene: "table", element: "lamp" })).toThrow(
      "not a sound",
    );
  });
});

describe("a sound of an orchestration", () => {
  it("is finished when it ends, by itself or because it is stopped", async () => {
    const { running, clock, heard } = open();
    void running.call("play", { sound: "click" });
    void running.call("play", { sound: "spin" });
    clock.advance(1000);
    await settle();
    expect(heard).toEqual([["ended", "click"]]);
    expect(running.read("isPlaying", { sound: "spin" })).toBe(true);
    await running.call("stop", { sound: "spin" });
    await settle();
    expect(heard.slice(1)).toEqual(
      expect.arrayContaining([
        ["stopped", "spin"],
        ["ended", "spin"],
      ]),
    );
    expect(running.read("isPlaying", { sound: "spin" })).toBe(false);
  });

  it("is cut short by a snap, which says nothing", async () => {
    const { running, clock, heard, playing } = open();
    void running.call("play", { sound: "click" });
    void running.call("play", { sound: "spin" });
    running.snap();
    running.snap();
    expect(playing()).toEqual([]);
    clock.advance(5000);
    await settle();
    expect(heard).toEqual([]);
  });

  it("fails when the bank does not have it", async () => {
    const { running } = open();
    await expect(running.call("play", { sound: "gong" })).rejects.toThrow(
      "gong",
    );
    await expect(running.call("stop", { sound: "gong" })).rejects.toThrow(
      "gong",
    );
  });
});

describe("the sounds of the scenes on stage", () => {
  it("play while any scene that has them is on stage", async () => {
    const { stage, started, playing, clock } = open(["table"]);
    expect(playing()).toEqual(["tune"]);
    await stage.call("bringOn", { scene: "bonus" });
    expect(playing()).toEqual(["tune", "jingle"]);
    // It has come to its end, and a change on the stage does not start it again.
    clock.advance(1000);
    await stage.call("takeOff", { scene: "table" });
    expect(playing()).toEqual(["tune"]);
    await stage.call("takeOff", { scene: "bonus" });
    expect(playing()).toEqual([]);
    await stage.call("bringOn", { scene: "bonus" });
    expect(playing()).toEqual(["tune", "jingle"]);
    expect(started()).toEqual(["tune", "jingle", "tune", "jingle"]);
  });

  it("go on through a snap and a stop by an orchestration", async () => {
    const { running, playing } = open(["table"]);
    await running.call("stop", { sound: "tune" });
    running.snap();
    expect(playing()).toEqual(["tune"]);
  });
});

describe("the sounds of the scenes in a running game", () => {
  /** A game over stand-ins, just after it began to answer an event with this block. */
  const play = (onStage: readonly string[], block: object) => {
    const { system: clock } = createStandInClock();
    const scenes = { table: { elements: {} }, bonus: { elements: {} } };
    const stage = createStandInStage(clock, scenes, onStage);
    const audio = createStandInAudio(clock, bank, {
      stage,
      scenes: { table: { plays: ["tune"] }, bonus: { plays: ["spin"] } },
    });
    const { graph } = run(
      { orchestrations: { it: onRound("drawn", [block]) } },
      {
        systems: [stage, audio],
        game: {
          scenes: { table: { revision: "1" }, bonus: { revision: "1" } },
          stage: onStage,
        },
      },
    );
    const { cancel } = graph.start(graph.answersTo(event("drawn")).phases);
    return {
      playing: audio.playing,
      snap: () => graph.snap(),
      cancel,
      onStage: () => stage.running.read("scenes"),
    };
  };

  // Neither lets the stage say that it is done.
  describe.each(["snap", "cancel"] as const)("after a %s", (cutShort) => {
    it.each([
      ["takeOff", "table", [], []],
      ["bringOn", "bonus", ["bonus", "table"], ["tune", "spin"]],
    ])(
      "are those of the scenes that %s left",
      async (trigger, scene, left, sounds) => {
        const game = play(
          ["table"],
          call("stage", trigger, { with: { scene: { value: scene } } }),
        );
        game[cutShort]();
        expect(game.onStage()).toEqual(left);
        expect(game.playing()).toEqual(sounds);
        await settled();
        expect(game.playing()).toEqual(sounds);
      },
    );
  });
});

describe("a page that may not make a sound, before a press or while hidden", () => {
  it("drops effects, and starts later what loops and what the scenes play", async () => {
    const { system, running, heard, playing, started, allow, clock } = open([
      "bonus",
    ]);
    allow(false);
    clock.advance(1000);
    const before = started().length;
    system.sound({ sound: "click" }).play();
    const spin = system.sound({ sound: "spin" });
    spin.play();
    await running.call("play", { sound: "click" });
    expect(heard).toEqual([["ended", "click"]]);
    expect(playing()).toEqual([]);
    expect(running.read("isPlaying", { sound: "spin" })).toBe(false);
    expect(started()).toHaveLength(before);
    allow(true);
    expect(playing()).toEqual(["tune", "spin"]);
    spin.stop();
    expect(playing()).toEqual(["tune"]);
  });

  it("plays what is asked for, when its owner allows the page right then", () => {
    const clock = createStandInClock();
    let pressed = false;
    const sound = createStandInAudio(clock.system, bank, {
      wanted: () => {
        if (pressed) sound.allow(true);
      },
    });
    sound.allow(false);
    const click = sound.system.sound({ sound: "click" });
    click.play();
    expect(sound.started()).toEqual([]);
    pressed = true;
    click.play();
    expect(sound.playing()).toEqual(["click"]);
  });

  it("starts later what a scene plays once", async () => {
    const { stage, playing, allow } = open();
    allow(false);
    await stage.call("bringOn", { scene: "bonus" });
    expect(playing()).toEqual([]);
    allow(true);
    expect(playing()).toEqual(["tune", "jingle"]);
  });

  it("forgets a loop that is stopped before it could start", () => {
    const { system, running, playing, allow } = open();
    allow(false);
    const spin = system.sound({ sound: "spin" });
    spin.play();
    void running.call("play", { sound: "spin" });
    spin.stop();
    running.snap();
    allow(true);
    expect(playing()).toEqual([]);
  });
});

it("goes on without a sound that has no file", async () => {
  const { system, running, playing, heard } = createSilent();
  system.sound({ sound: "spin" }).play();
  await running.call("play", { sound: "spin" });
  expect(playing()).toEqual([]);
  expect(heard).toEqual(["ended"]);

  function createSilent() {
    const { system: clock } = createStandInClock();
    const sound = createStandInAudio(clock, bank, { missing: ["spin"] });
    const heard: string[] = [];
    sound.running.listen((event) => heard.push(event));
    return { ...sound, heard };
  }
});

it("lets go of everything when it stops, for good", async () => {
  const { system, stage, playing, stop, allow, clock } = open(["table"]);
  const spin = system.sound({ sound: "spin" });
  spin.play();
  stop();
  stop();
  allow(true);
  spin.play();
  system.sound({ sound: "click" }).play();
  await stage.call("bringOn", { scene: "bonus" });
  expect(playing()).toEqual([]);
  expect(clock.waiting()).toBe(0);
});

it("does not listen to the stage once it has stopped", () => {
  const { system: clock } = createStandInClock();
  const stage = createStandInStage(clock, {});
  let following = 0;
  const { stop } = createStandInAudio(clock, bank, {
    stage: {
      followScenes(listener) {
        const leave = stage.followScenes(listener);
        following += 1;
        return () => {
          following -= 1;
          leave();
        };
      },
    },
  });
  expect(following).toBe(1);
  stop();
  expect(following).toBe(0);
});

describe("a sound with variants", () => {
  /** Gives these numbers in their order, and then 0 for good. */
  const from =
    (...numbers: number[]) =>
    () =>
      numbers.shift() ?? 0;

  function thumps(
    random: () => number,
    how: { readonly vary?: { pitch: number; decibels: number } } = {},
    variants = 3,
  ) {
    const clock = createStandInClock();
    const sound = createStandInAudio(
      clock.system,
      { thump: { kind: "effect", loops: false, volume: 0.5, ...how } },
      { variants: { thump: variants }, random },
    );
    return { ...sound, thump: sound.system.sound({ sound: "thump" }) };
  }

  it("never takes the one that it has just played", () => {
    let turn = 0;
    const { thump, takes } = thumps(() => ((turn += 7) % 10) / 10);
    for (let stop = 0; stop < 200; stop += 1) thump.play();
    const taken = takes().map(({ variant }) => variant);
    expect(taken.filter((one, at) => one === taken[at - 1])).toEqual([]);
    expect(new Set(taken)).toEqual(new Set([0, 1, 2]));
  });

  it("is still one sound by its name", () => {
    const { thump, started, playing } = thumps(from(0.9));
    thump.play();
    expect(started()).toEqual(["thump"]);
    expect(playing()).toEqual(["thump"]);
    thump.stop();
    expect(playing()).toEqual([]);
  });

  it("takes its only one every time, and asks for no number", () => {
    const { thump, takes } = thumps(
      () => {
        throw new Error("No number is needed.");
      },
      {},
      1,
    );
    thump.play();
    thump.play();
    expect(takes()).toMatchObject([{ variant: 0 }, { variant: 0 }]);
  });

  it("hands on the place that it is played for", () => {
    const { thump, takes } = thumps(from());
    thump.play(3);
    thump.play();
    expect(takes().map(({ place }) => place)).toEqual([3, 0]);
  });

  it("differs a little in pitch and level, as the bank says", () => {
    // The variant, the pitch and the level, twice over.
    const { thump, takes } = thumps(from(0, 1, 1, 0, 0, 0.5), {
      vary: { pitch: 0.1, decibels: 4 },
    });
    thump.play();
    thump.play();
    const [first, second] = takes();
    expect(first?.rate).toBeCloseTo(1.1);
    expect(first?.volume).toBeCloseTo(0.5 * 10 ** (4 / 20));
    expect(second?.rate).toBeCloseTo(0.9);
    expect(second?.volume).toBeCloseTo(0.5);
  });

  it("can be played softer than the bank's volume", () => {
    const { thump, takes } = thumps(from(0, 0));
    thump.play(0, 0.6);
    thump.play();
    expect(takes()[0]?.volume).toBeCloseTo(0.3);
    expect(takes()[1]?.volume).toBeCloseTo(0.5);
  });

  it("is played as it is without that", () => {
    const { thump, takes } = thumps(from(0.4));
    thump.play();
    expect(takes()).toMatchObject([{ rate: 1, volume: 0.5 }]);
  });
});
