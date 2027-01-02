import { describe, expect, it } from "vitest";
import {
  createRunning,
  defineModule,
  mustPass,
  type Data,
  type Offer,
  type RunningSystem,
} from "../contract/index.ts";
import { engineFields } from "../engine/index.ts";
import { demo, scenes, world } from "../game-check/demo.test-support.ts";
import { buildGraph } from "../graph/index.ts";
import { settle } from "../graph/stand-ins.test-support.ts";
import { createStandInClock } from "../systems/clock/index.ts";
import { createStandInAudio } from "../systems/frontend/audio/index.ts";
import { createStandInStage } from "../systems/frontend/stage/index.ts";
import type { RecordedRound } from "../wire/index.ts";
import { createEngine, type Engine } from "./index.ts";
import { answer, rounds, session } from "./stage.test-support.ts";

/**
 * The draft of the demo with its draft descriptors. Every trigger of a module or a system
 * takes 5 milliseconds, and the network answers a spin with the given round.
 */
function open(round: RecordedRound) {
  const clock = createStandInClock();
  const reported: unknown[] = [];
  const calls: string[] = [];
  const buttons: (() => void)[] = [];

  const standIn = (name: string, offer: Offer) =>
    createRunning(offer, (announce) => {
      if (name === "Button") {
        buttons.push(() => announce("pressed", { choice: "200" }));
      }
      const trigger = (trigger: string) => async (data: Data) => {
        calls.push(
          [name, trigger, ...Object.values(data)].map(String).join(" "),
        );
        if (trigger === "requestRound") engine.wait();
        await new Promise<void>((resolve) => clock.system.after(5, resolve));
        if (trigger === "requestRound") engine.present(answer(round));
        return data;
      };
      return {
        triggers: Object.fromEntries(
          Object.keys(offer.triggers).map((name) => [name, trigger(name)]),
        ),
      };
    });

  const graph = mustPass(
    "The graph",
    buildGraph({
      game: demo,
      side: "frontend",
      libraries: world.libraries.map((library) =>
        "descriptor" in library
          ? defineModule(library.descriptor, (_, descriptor) =>
              standIn(descriptor.title, descriptor),
            )
          : library,
      ),
      systems: world.systems.map((descriptor): RunningSystem<unknown> =>
        descriptor.name === "clock"
          ? clock
          : {
              contract: { descriptor },
              system: {},
              running: standIn(descriptor.name, descriptor),
            },
      ),
      engineFields,
      scenes,
      report: (failure) => reported.push(failure),
    }),
  );
  const engine: Engine = createEngine({
    graph,
    clock: clock.system,
    report: (failure) => reported.push(failure),
  });
  engine.start(session);
  const [spin] = buttons;
  if (!spin) throw new Error("The demo has no button.");
  return {
    engine,
    calls,
    reported,
    press: spin,
    read: (field: string) => graph.model.reader.read(field),
    advance: async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 1) {
        await settle();
        clock.advance(1);
      }
      await settle();
    },
  };
}

it("a press in the draft of the demo plays the sample win to its end", async () => {
  const { calls, read, press, advance, reported } = open(rounds.win);
  press();
  expect(read("lifecycle")).toBe("waiting");
  await advance(5);
  expect(read("lifecycle")).toBe("presenting");
  await advance(100);
  expect(read("lifecycle")).toBe("idle");
  expect(calls).toEqual([
    "network requestRound 0",
    "Counter reset true",
    "Win highlight clear true 300",
    "Reels spin",
    "Reels stop",
    "Win highlight mark 0,0,1,0,2,0,3,0",
    "Win highlight mark 0,1,1,1,2,1",
    "Win highlight hold",
    "Symbols playClip win 0,0,1,0,2,0,3,0",
    "stage playSceneClip pocket-table win-sparkle 0,0",
    "stage playSceneClip pocket-table win-sparkle 1,0",
    "stage playSceneClip pocket-table win-sparkle 2,0",
    "stage playSceneClip pocket-table win-sparkle 3,0",
    "Symbols playClip win 0,1,1,1,2,1",
    "stage playSceneClip pocket-table win-sparkle 0,1",
    "stage playSceneClip pocket-table win-sparkle 1,1",
    "stage playSceneClip pocket-table win-sparkle 2,1",
    "Counter countTo 600",
    "Win highlight lines",
    "stage playSceneClip pocket-table win-flourish",
    "Win highlight clear true",
  ]);
  expect(read("shown.win")).toBe("600");
  expect(read("shown.balance")).toBe(read("settled.balance"));
  expect(read("shown.grid")).toMatchObject({
    4: ["lemon", "cherry", "cherry"],
  });
  expect(reported).toEqual([]);
});

it("a skip in the middle of it ends at the same place", async () => {
  const { engine, calls, read, press, advance, reported } = open(rounds.win);
  press();
  await advance(12);
  const before = calls.length;
  engine.skip();
  expect(read("lifecycle")).toBe("idle");
  await advance(100);
  expect(calls).toHaveLength(before);
  expect(read("shown.win")).toBe("600");
  expect(read("shown.grid")).toMatchObject({
    4: ["lemon", "cherry", "cherry"],
  });
  expect(reported).toEqual([]);
});

describe("Pocket Lines animations", () => {
  function openWithStage(round: RecordedRound) {
    const clock = createStandInClock();
    const reported: unknown[] = [];
    const buttons: (() => void)[] = [];
    const soundsPlayed: string[] = [];
    const stageEvents: [string, Data][] = [];

    const stage = createStandInStage(
      clock.system,
      {
        "pocket-table": {
          elements: {
            "reel-area": { x: 0, y: 0, width: 800, height: 480 },
            "win-outlines": { x: 0, y: 0, width: 800, height: 480 },
            "win-readout": { x: 0, y: 0, width: 240, height: 64 },
            "spin-button": { x: 0, y: 0, width: 160, height: 160 },
            "spin-face": { x: 0, y: 0, width: 160, height: 160 },
            "bet-minus": { x: 0, y: 0, width: 72, height: 72 },
            "bet-plus": { x: 0, y: 0, width: 72, height: 72 },
            "balance-readout": { x: 0, y: 0, width: 240, height: 64 },
            "bet-readout": { x: 0, y: 0, width: 240, height: 64 },
          },
          clips: scenes["pocket-table"]?.clips ?? [],
        },
      },
      demo.stage,
    );
    stage.running.listen((event, data) => stageEvents.push([event, data]));

    const audio = createStandInAudio(clock.system, demo.sounds, {
      scenes: demo.scenes,
      stage,
    });
    const standIn = (name: string, offer: Offer) =>
      createRunning(offer, (announce) => {
        if (name === "Button") {
          buttons.push(() => announce("pressed", { choice: "200" }));
        }
        const trigger = (trigger: string) => async (data: Data) => {
          if (trigger === "requestRound") engine.wait();
          await new Promise<void>((resolve) => clock.system.after(5, resolve));
          if (trigger === "requestRound") engine.present(answer(round));
          return data;
        };
        return {
          triggers: Object.fromEntries(
            Object.keys(offer.triggers).map((name) => [name, trigger(name)]),
          ),
        };
      });

    const audioProxy: RunningSystem<unknown> = {
      ...audio,
      running: {
        ...audio.running,
        call(trigger, data) {
          if (trigger === "play" && typeof data?.["sound"] === "string") {
            soundsPlayed.push(data["sound"]);
          }
          return audio.running.call(trigger, data);
        },
      },
    };

    const graph = mustPass(
      "The graph",
      buildGraph({
        game: demo,
        side: "frontend",
        libraries: world.libraries.map((library) =>
          "descriptor" in library
            ? defineModule(library.descriptor, (_, descriptor) =>
                standIn(descriptor.title, descriptor),
              )
            : library,
        ),
        systems: world.systems.map((descriptor): RunningSystem<unknown> => {
          if (descriptor.name === "clock") return clock;
          if (descriptor.name === "stage") return stage;
          if (descriptor.name === "audio") return audioProxy;
          return {
            contract: { descriptor },
            system: {},
            running: standIn(descriptor.name, descriptor),
          };
        }),
        engineFields,
        scenes,
        report: (failure) => reported.push(failure),
      }),
    );
    const engine: Engine = createEngine({
      graph,
      clock: clock.system,
      report: (failure) => reported.push(failure),
    });
    engine.start(session);
    const [spin] = buttons;
    if (!spin) throw new Error("The demo has no button.");
    return {
      engine,
      stage,
      stageEvents,
      soundsPlayed,
      reported,
      press: spin,
      read: (field: string) => graph.model.reader.read(field),
      advance: async (ms: number) => {
        for (let passed = 0; passed < ms; passed += 16) {
          await settle();
          clock.advance(16);
        }
        await settle();
      },
    };
  }

  it("plays win-sparkle on each winning cell and win-flourish with chime marker, and none on a loss", async () => {
    const { press, advance, read, stageEvents, soundsPlayed, reported } =
      openWithStage(rounds.win);
    press();
    await advance(16);
    expect(read("lifecycle")).toBe("presenting");
    await advance(2_500);
    expect(read("lifecycle")).toBe("idle");
    const started = stageEvents
      .filter(([event]) => event === "clipStarted")
      .map(([, data]) => [data["clip"], data["position"]]);
    expect(started).toEqual([
      ["win-sparkle", { column: 0, row: 0 }],
      ["win-sparkle", { column: 1, row: 0 }],
      ["win-sparkle", { column: 2, row: 0 }],
      ["win-sparkle", { column: 3, row: 0 }],
      ["win-sparkle", { column: 0, row: 1 }],
      ["win-sparkle", { column: 1, row: 1 }],
      ["win-sparkle", { column: 2, row: 1 }],
      ["win-flourish", null],
    ]);
    expect(
      stageEvents
        .filter(([event]) => event === "clipMarker")
        .map(([, data]) => data["marker"]),
    ).toEqual(["chime"]);
    expect(soundsPlayed).toEqual(["button-click"]);
    expect(reported).toEqual([]);

    // A losing round plays no sparkles and no flourish.
    const loss = openWithStage(rounds.loss);
    loss.press();
    await loss.advance(2_000);
    expect(loss.read("lifecycle")).toBe("idle");
    expect(
      loss.stageEvents.filter(([event]) => event === "clipStarted"),
    ).toEqual([]);
    expect(loss.reported).toEqual([]);
  });

  it("skips running win animations cleanly without firing late markers", async () => {
    const { engine, press, advance, read, stage, soundsPlayed, reported } =
      openWithStage(rounds.win);
    press();
    // Advance until win-sparkle is playing during the count (before win-flourish starts).
    for (let step = 0; step < 30; step += 1) {
      if (
        (stage.running.read("playing") as readonly { clip: string }[]).some(
          (p) => p.clip === "win-sparkle",
        )
      ) {
        break;
      }
      await advance(16);
    }
    expect(read("lifecycle")).toBe("presenting");
    expect(
      (stage.running.read("playing") as readonly unknown[]).length,
    ).toBeGreaterThan(0);
    expect(soundsPlayed).toEqual([]);
    engine.skip();
    expect(read("lifecycle")).toBe("idle");
    expect(stage.running.read("playing")).toEqual([]);
    await advance(1_500);
    expect(soundsPlayed).toEqual([]);
    expect(reported).toEqual([]);
  });

  it("lets win-flourish finish on its own during the next spin without firing a late chime", async () => {
    const { press, advance, read, stage, soundsPlayed, reported } =
      openWithStage(rounds.win);
    press();
    // Wait until the round becomes idle right as win-flourish starts (non-blocking).
    for (let step = 0; step < 30; step += 1) {
      if (
        read("lifecycle") === "idle" &&
        (stage.running.read("playing") as readonly { clip: string }[]).some(
          (p) => p.clip === "win-flourish",
        )
      ) {
        break;
      }
      await advance(16);
    }
    expect(read("lifecycle")).toBe("idle");
    expect(
      (stage.running.read("playing") as readonly { clip: string }[]).some(
        (p) => p.clip === "win-flourish",
      ),
    ).toBe(true);
    expect(soundsPlayed).toEqual([]);

    // Press Spin 48 ms into the nod (before the 180 ms chime): starts next spin immediately,
    // while win-flourish continues softly to its own end without playing a late chime.
    await advance(48);
    press();
    expect(read("lifecycle")).toBe("waiting");
    await advance(32);
    expect(read("lifecycle")).toBe("presenting");
    expect(
      (stage.running.read("playing") as readonly { clip: string }[]).some(
        (p) => p.clip === "win-flourish",
      ),
    ).toBe(true);
    // Advance past the first flourish's 180 ms chime while the second round is still presenting:
    // chimeOnFlourish is guarded by lifecycle === "idle", so no late chime sounds.
    await advance(128);
    expect(soundsPlayed).toEqual([]);
    // Let the second round finish cleanly: only its own flourish chimes once.
    await advance(2_000);
    expect(read("lifecycle")).toBe("idle");
    expect(soundsPlayed).toEqual(["button-click"]);
    expect(reported).toEqual([]);
  });
});
