import { describe, expect, it } from "vitest";
import {
  createRunning,
  defineModule,
  mustPass,
  type Data,
  type Offer,
  type RunningSystem,
} from "../../../contract/index.ts";
import { engineFields } from "../../../engine/index.ts";
import {
  demo,
  math,
  scenes,
  world,
} from "../../../game-check/demo.test-support.ts";
import { gameCheck } from "../../../game-check/index.ts";
import { buildGraph } from "../../../graph/index.ts";
import { settle } from "../../../graph/stand-ins.test-support.ts";
import { createEngine } from "../../../walk/index.ts";
import { answer, rounds, session } from "../../../walk/stage.test-support.ts";
import { createStandInClock } from "../../clock/index.ts";
import { createStageClips, type StageMotionPlay } from "./clips/index.ts";
import { createStandInStage, type ClipFact } from "./index.ts";

const heroA = { scene: "table", element: "hero-a" };
const heroB = { scene: "table", element: "hero-b" };

const baseClips: readonly ClipFact[] = [
  {
    name: "idle",
    subject: { kind: "element", id: "hero-a" },
    length: Infinity,
    repeating: true,
  },
  {
    name: "breathe",
    subject: { kind: "element", id: "hero-a" },
    length: Infinity,
    repeating: true,
  },
  {
    name: "jump",
    subject: { kind: "element", id: "hero-a" },
    length: 1200,
    repeating: false,
  },
  {
    name: "spin-loop",
    subject: { kind: "element", id: "hero-a" },
    length: Infinity,
    repeating: true,
  },
  {
    name: "idle",
    subject: { kind: "element", id: "hero-b" },
    length: Infinity,
    repeating: true,
  },
  {
    name: "jump",
    subject: { kind: "element", id: "hero-b" },
    length: 800,
    repeating: false,
  },
  {
    name: "sparkle",
    subject: { kind: "scene" },
    length: 400,
    repeating: false,
    needsPosition: true,
  },
  {
    name: "jump-seq",
    subject: { kind: "scene" },
    length: 1200,
    repeating: false,
    markers: [
      { name: "takeoff", at: 260 },
      { name: "landing", at: 920 },
    ],
  },
  {
    name: "at-zero-seq",
    subject: { kind: "scene" },
    length: 500,
    repeating: false,
    markers: [{ name: "start-cue", at: 0 }],
  },
  {
    name: "cherry-win",
    subject: { kind: "symbol", id: "cherry" },
    length: 500,
    repeating: false,
  },
];

function openStage(
  options: {
    idle?: Readonly<Record<string, string | null>>;
    onStage?: readonly string[];
  } = {},
) {
  const clock = createStandInClock();
  const stage = createStandInStage(
    clock.system,
    {
      table: {
        looks: ["bonus"],
        elements: {
          "hero-a": { x: 0, y: 0, width: 80, height: 120 },
          "hero-b": { x: 200, y: 0, width: 80, height: 120, visible: false },
          cells: { x: 0, y: 0, width: 300, height: 150 },
        },
        portrait: {
          elements: {
            "hero-a": { x: 10, y: 20, width: 80, height: 120 },
            "hero-b": { x: 100, y: 20, width: 80, height: 120, visible: false },
            cells: { x: 0, y: 0, width: 300, height: 150 },
          },
        },
        reels: {
          element: "cells",
          opening: { x: 0, y: 0, width: 300, height: 150 },
          columns: 3,
          rows: 2,
        },
        clips: baseClips,
        ...(options.idle && { idle: options.idle }),
      },
      other: {
        elements: { prop: { x: 0, y: 0, width: 40, height: 40 } },
      },
    },
    options.onStage ?? ["table"],
  );
  const heard: [string, Data][] = [];
  stage.running.listen((event, data) => heard.push([event, data]));
  return { clock, stage, heard };
}

describe("stage clip contract on stand-in", () => {
  it("plays a movement clip on an element and finishes once with its identity", async () => {
    const { clock, stage, heard } = openStage();
    const done = stage.running.call("playClip", {
      element: heroA,
      clip: "jump",
    });
    const started = heard.find(([event]) => event === "clipStarted")?.[1];
    expect(started).toMatchObject({
      clip: "jump",
      subject: { kind: "element", scene: "table", element: "hero-a" },
      position: null,
    });
    const play = started?.["play"] as number;
    expect(play).toBeGreaterThan(0);

    clock.advance(1100);
    await settle();
    expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(0);

    clock.advance(200);
    const result = await done;
    expect(result).toEqual({
      clip: "jump",
      subject: { kind: "element", scene: "table", element: "hero-a" },
      position: null,
      play,
      reason: "finished",
    });
    // Advance well past end: clipEnded must never fire twice.
    clock.advance(2000);
    await settle();
    expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(1);
    stage.dispose?.();
  });

  it("plays a repeating clip until stopped and finishes once when stopped", async () => {
    const { clock, stage, heard } = openStage();
    const done = stage.running.call("playClip", {
      element: heroA,
      clip: "spin-loop",
    });
    clock.advance(5000);
    await settle();
    expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(0);
    const active = stage.running.read("playing") as readonly Data[];
    expect(active).toHaveLength(1);
    const play = active[0]!["play"] as number;

    const stopped = await stage.running.call("stopClip", { play });
    expect(stopped).toMatchObject({ clip: "spin-loop", play });
    await expect(done).resolves.toMatchObject({
      clip: "spin-loop",
      play,
      reason: "stopped",
    });
    // Stopping again does not end the clip a second time.
    await stage.running.call("stopClip", { play });
    expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(1);
    stage.dispose?.();
  });

  it("stops two copies of the same scene clip apart by their play number", async () => {
    const { clock, stage, heard } = openStage();
    const first = stage.running.call("playSceneClip", {
      scene: "table",
      clip: "sparkle",
      position: { column: 0, row: 0 },
    });
    const second = stage.running.call("playSceneClip", {
      scene: "table",
      clip: "sparkle",
      position: { column: 2, row: 1 },
    });
    const active = stage.running.read("playing") as readonly Data[];
    expect(active).toHaveLength(2);
    const firstPlay = active[0]!["play"] as number;
    const secondPlay = active[1]!["play"] as number;
    expect(firstPlay).not.toBe(secondPlay);

    await stage.running.call("stopClip", { play: firstPlay });
    await expect(first).resolves.toEqual({
      clip: "sparkle",
      subject: { kind: "scene", scene: "table" },
      position: { column: 0, row: 0 },
      play: firstPlay,
      reason: "stopped",
    });
    expect(
      (stage.running.read("playing") as readonly Data[]).map((p) => p["play"]),
    ).toEqual([secondPlay]);

    clock.advance(500);
    await expect(second).resolves.toEqual({
      clip: "sparkle",
      subject: { kind: "scene", scene: "table" },
      position: { column: 2, row: 1 },
      play: secondPlay,
      reason: "finished",
    });
    expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(2);
    stage.dispose?.();
  });

  it("announces markers in order even at a low frame rate spanning multiple markers", async () => {
    const { clock, stage, heard } = openStage();
    const done = stage.running.call("playSceneClip", {
      scene: "table",
      clip: "jump-seq",
    });
    // Advance in one huge 1000 ms jump spanning both takeoff (260) and landing (920).
    clock.advance(1000);
    await settle();
    const markers = heard
      .filter(([e]) => e === "clipMarker")
      .map(([, d]) => [d["marker"], d["at"]]);
    expect(markers).toEqual([
      ["takeoff", 260],
      ["landing", 920],
    ]);
    clock.advance(300);
    await expect(done).resolves.toMatchObject({
      clip: "jump-seq",
      reason: "finished",
    });
    // Neither marker fires a second time.
    expect(heard.filter(([e]) => e === "clipMarker")).toHaveLength(2);
    stage.dispose?.();
  });

  it("finishes missing, refused, symbol and scene-off clips cleanly so a round never hangs", async () => {
    const { clock, stage, heard } = openStage();
    const missing = await stage.running.call("playClip", {
      element: heroA,
      clip: "does-not-exist",
    });
    expect(missing).toMatchObject({
      clip: "does-not-exist",
      subject: { kind: "element", scene: "table", element: "hero-a" },
      position: null,
      reason: "missing",
    });
    expect(typeof missing["problem"]).toBe("string");

    // A clip requiring a position is refused politely without hanging.
    const noPos = await stage.running.call("playSceneClip", {
      scene: "table",
      clip: "sparkle",
    });
    expect(noPos).toMatchObject({
      clip: "sparkle",
      position: null,
      reason: "refused",
    });

    // A symbol clip is refused politely in Slice 12.
    const sym = await stage.running.call("playSceneClip", {
      scene: "table",
      clip: "cherry-win",
    });
    expect(sym).toMatchObject({
      clip: "cherry-win",
      reason: "refused",
    });

    // Taking the scene off ends running clips once with reason sceneOff.
    const running = stage.running.call("playClip", {
      element: heroA,
      clip: "jump",
    });
    clock.advance(100);
    await stage.running.call("takeOff", { scene: "table" });
    await expect(running).resolves.toMatchObject({
      clip: "jump",
      reason: "sceneOff",
    });
    expect(stage.running.read("idle")).toEqual([]);
    expect(clock.waiting()).toBe(0);
    expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(4);
    stage.dispose?.();
  });

  it("starts default and configured idle clips, keeps them across snaps, and lets two figures end apart", async () => {
    const { clock, stage } = openStage({
      idle: { "hero-a": "breathe" },
    });
    expect(stage.running.read("idle")).toEqual([
      { scene: "table", element: "hero-a", clip: "breathe" },
      { scene: "table", element: "hero-b", clip: "idle" },
    ]);

    const jumpA = stage.running.call("playClip", {
      element: heroA,
      clip: "jump",
    });
    const jumpB = stage.running.call("playClip", {
      element: heroB,
      clip: "jump",
    });
    clock.advance(850);
    await expect(jumpB).resolves.toMatchObject({
      clip: "jump",
      subject: { kind: "element", scene: "table", element: "hero-b" },
      reason: "finished",
    });
    expect(
      (stage.running.read("playing") as readonly Data[]).map(
        (p) => (p["subject"] as Record<string, string>)["element"],
      ),
    ).toEqual(["hero-a"]);

    clock.advance(400);
    await expect(jumpA).resolves.toMatchObject({
      clip: "jump",
      subject: { kind: "element", scene: "table", element: "hero-a" },
      reason: "finished",
    });

    // Snap ends running clips and restarts idle clips.
    void stage.running.call("playClip", { element: heroA, clip: "jump" });
    clock.advance(100);
    stage.running.snap();
    expect(stage.running.read("playing")).toEqual([]);
    expect(stage.running.read("idle")).toEqual([
      { scene: "table", element: "hero-a", clip: "breathe" },
      { scene: "table", element: "hero-b", clip: "idle" },
    ]);
    stage.dispose?.();
  });

  it("keeps running clips across a turn and a look switch without restarting them", async () => {
    const { clock, stage, heard } = openStage();
    const done = stage.running.call("playClip", {
      element: heroA,
      clip: "jump",
    });
    clock.advance(400);
    stage.turn(true);
    await stage.running.call("setLook", { scene: "table", look: "bonus" });
    expect(heard.filter(([e]) => e === "clipStarted")).toHaveLength(1);
    expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(0);
    clock.advance(800);
    await expect(done).resolves.toMatchObject({
      clip: "jump",
      reason: "finished",
    });
    stage.dispose?.();
  });

  it("leaves only idle clips running after a jump backward in a round or snap while waiting", async () => {
    const clock = createStandInClock();
    const stage = createStandInStage(
      clock.system,
      {
        "pocket-table": {
          elements: Object.fromEntries(
            scenes["pocket-table"]!.elements.map((e) => [
              e.id,
              { x: 0, y: 0, width: 80, height: 80 },
            ]),
          ),
          clips: [
            {
              name: "idle",
              subject: { kind: "element", id: "spin-button" },
              length: Infinity,
              repeating: true,
            },
            {
              name: "celebrate",
              subject: { kind: "scene" },
              length: 1000,
              repeating: false,
            },
          ],
        },
      },
      ["pocket-table"],
    );
    const animatedGame = {
      ...demo,
      frontend: {
        ...demo.frontend,
        orchestrations: {
          ...demo.frontend.orchestrations,
          playOnWin: {
            title: "Play celebrate on win",
            on: { round: "win-rules-evaluated" as const },
            phase: "after" as const,
            do: [
              {
                block: "call" as const,
                target: "stage",
                trigger: "playSceneClip",
                wait: true,
                with: {
                  scene: { value: "pocket-table" },
                  clip: { value: "celebrate" },
                },
              },
            ],
          },
        },
      },
    };
    const instant = (offer: Offer) =>
      createRunning(offer, () => ({
        triggers: Object.fromEntries(
          Object.keys(offer.triggers).map((name) => [name, () => ({})]),
        ),
      }));
    const systems: RunningSystem<unknown>[] = world.systems.map((descriptor) =>
      descriptor.name === "clock"
        ? clock
        : descriptor.name === "stage"
          ? stage
          : {
              contract: { descriptor },
              system: {},
              running: instant(descriptor),
            },
    );
    const graph = mustPass(
      "graph",
      buildGraph({
        game: animatedGame,
        side: "frontend",
        libraries: world.libraries.map((library) =>
          "descriptor" in library
            ? defineModule(library.descriptor, (_, descriptor) =>
                instant(descriptor),
              )
            : library,
        ),
        systems,
        engineFields,
        scenes,
        report(failure) {
          throw failure;
        },
      }),
    );
    const engine = createEngine({
      graph,
      clock: clock.system,
      report: () => {},
    });
    engine.start(session);
    engine.present(answer(rounds.win));
    // Advance until celebrate is actively playing.
    for (let i = 0; i < 100; i += 1) {
      await settle();
      if ((stage.running.read("playing") as readonly Data[]).length > 0) break;
      clock.advance(16);
    }
    expect(stage.running.read("playing")).toHaveLength(1);
    expect(stage.running.read("idle")).toHaveLength(1);

    // Jump backward to step 2: celebrate ends, only idle remains running.
    engine.jumpTo(2);
    await settle();
    expect(stage.running.read("playing")).toEqual([]);
    expect(stage.running.read("idle")).toEqual([
      { scene: "pocket-table", element: "spin-button", clip: "idle" },
    ]);

    // Also while waiting for a server answer, snap ends any running clip and restarts idle.
    engine.wait();
    void stage.running.call("playSceneClip", {
      scene: "pocket-table",
      clip: "celebrate",
    });
    expect(stage.running.read("playing")).toHaveLength(1);
    stage.running.snap();
    expect(stage.running.read("playing")).toEqual([]);
    expect(stage.running.read("idle")).toEqual([
      { scene: "pocket-table", element: "spin-button", clip: "idle" },
    ]);
    engine.stop();
    stage.dispose?.();
  });

  it("warns in gameCheck when an orchestration or idle setting names a missing clip", () => {
    const withMissing = {
      ...demo,
      scenes: {
        "pocket-table": {
          revision: "2",
          plays: [],
          idle: { "spin-button": "missing-idle" },
        },
      },
      frontend: {
        ...demo.frontend,
        orchestrations: {
          ...demo.frontend.orchestrations,
          badClip: {
            title: "Play missing clips",
            on: { round: "round-started" as const },
            phase: "after" as const,
            do: [
              {
                block: "call" as const,
                target: "stage",
                trigger: "playClip",
                wait: true,
                with: {
                  element: {
                    value: { scene: "pocket-table", element: "spin-button" },
                  },
                  clip: { value: "ghost-move" },
                },
              },
              {
                block: "call" as const,
                target: "stage",
                trigger: "playSceneClip",
                wait: true,
                with: {
                  scene: { value: "pocket-table" },
                  clip: { value: "ghost-seq" },
                },
              },
            ],
          },
        },
      },
    };
    const checked = gameCheck({
      game: withMissing,
      side: "frontend",
      world,
      math,
      scenes: {
        "pocket-table": { ...scenes["pocket-table"]!, clips: [] },
      },
    });
    expect(checked.errors).toEqual([]);
    const messages = checked.warnings.map((w) => w.message);
    expect(messages).toContain(
      'The element "spin-button" in scene "pocket-table" has no clip "ghost-move".',
    );
    expect(messages).toContain(
      'The scene "pocket-table" has no clip "ghost-seq".',
    );
    expect(messages).toContain(
      'The element "spin-button" in scene "pocket-table" has no idle clip "missing-idle".',
    );
  });

  it("registers a play before clipStarted or a marker at 0 so listeners can stop, start, takeOff, or snap", async () => {
    // 1. clipStarted stops the same repeating play without hanging.
    {
      const { clock, stage, heard } = openStage();
      let stopResult: Promise<Data> | undefined;
      stage.running.listen((event, data) => {
        if (event === "clipStarted" && data["clip"] === "spin-loop") {
          stopResult = stage.running.call("stopClip", {
            play: data["play"] as number,
          });
        }
      });
      const playDone = stage.running.call("playClip", {
        element: heroA,
        clip: "spin-loop",
      });
      const stopped = await stopResult;
      expect(stopped).toBeDefined();
      expect(stopped?.["problem"]).toBeUndefined();
      await expect(playDone).resolves.toMatchObject({
        clip: "spin-loop",
        reason: "stopped",
      });
      expect(stage.running.read("playing")).toEqual([]);
      expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(1);
      clock.advance(500);
      await settle();
      expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(1);
      stage.dispose?.();
    }

    // 2. clipStarted starts a second clip cleanly alongside the first.
    {
      const { clock, stage } = openStage();
      let second: Promise<Data> | undefined;
      stage.running.listen((event, data) => {
        if (event === "clipStarted" && data["clip"] === "jump") {
          second = stage.running.call("playSceneClip", {
            scene: "table",
            clip: "sparkle",
            position: { column: 0, row: 0 },
          });
        }
      });
      const first = stage.running.call("playClip", {
        element: heroA,
        clip: "jump",
      });
      expect(stage.running.read("playing")).toHaveLength(2);
      clock.advance(450);
      await expect(second).resolves.toMatchObject({
        clip: "sparkle",
        reason: "finished",
      });
      clock.advance(800);
      await expect(first).resolves.toMatchObject({
        clip: "jump",
        reason: "finished",
      });
      stage.dispose?.();
    }

    // 3. clipStarted takes the scene off: the starting clip finishes with sceneOff.
    {
      const { stage, heard } = openStage();
      stage.running.listen((event, data) => {
        if (event === "clipStarted" && data["clip"] === "spin-loop") {
          void stage.running.call("takeOff", { scene: "table" });
        }
      });
      const done = stage.running.call("playClip", {
        element: heroA,
        clip: "spin-loop",
      });
      await expect(done).resolves.toMatchObject({
        clip: "spin-loop",
        reason: "sceneOff",
      });
      expect(stage.running.read("playing")).toEqual([]);
      expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(1);
      stage.dispose?.();
    }

    // 4. clipStarted snaps: playing is empty, no marker at 0 fires, no clipEnded fires.
    {
      const { clock, stage, heard } = openStage({
        idle: { "hero-a": null, "hero-b": null },
      });
      stage.running.listen((event, data) => {
        if (event === "clipStarted" && data["clip"] === "at-zero-seq") {
          stage.running.snap();
        }
      });
      void stage.running.call("playSceneClip", {
        scene: "table",
        clip: "at-zero-seq",
      });
      await settle();
      expect(stage.running.read("playing")).toEqual([]);
      expect(heard.filter(([e]) => e === "clipMarker")).toHaveLength(0);
      expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(0);
      expect(clock.waiting()).toBe(0);
      stage.dispose?.();
    }

    // 5. A marker at 0 stops the same play cleanly.
    {
      const { stage, heard } = openStage();
      let stopped: Promise<Data> | undefined;
      stage.running.listen((event, data) => {
        if (event === "clipMarker" && data["marker"] === "start-cue") {
          stopped = stage.running.call("stopClip", {
            play: data["play"] as number,
          });
        }
      });
      const done = stage.running.call("playSceneClip", {
        scene: "table",
        clip: "at-zero-seq",
      });
      expect((await stopped)?.["problem"]).toBeUndefined();
      await expect(done).resolves.toMatchObject({
        clip: "at-zero-seq",
        reason: "stopped",
      });
      expect(stage.running.read("playing")).toEqual([]);
      expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(1);
      stage.dispose?.();
    }
  });

  it("keeps snap silent and proves rounds finish cleanly with fixed-seed snaps and jumps at every moment", async () => {
    // Direct silent-snap check: no clipEnded, no clipStopped, empty playing, ticker stopped without idles.
    {
      const { clock, stage, heard } = openStage({
        idle: { "hero-a": null, "hero-b": null },
      });
      void stage.running.call("playClip", { element: heroA, clip: "jump" });
      clock.advance(80);
      stage.running.snap();
      await settle();
      expect(stage.running.read("playing")).toEqual([]);
      expect(heard.filter(([e]) => e === "clipEnded")).toEqual([]);
      expect(heard.filter(([e]) => e === "clipStopped")).toEqual([]);
      expect(clock.waiting()).toBe(0);
      stage.dispose?.();
    }

    // Real game graph with a fixed seed: snap & jump before answer, between clips, on a marker, and while waiting on a clip.
    const clock = createStandInClock();
    const stage = createStandInStage(
      clock.system,
      {
        "pocket-table": {
          elements: Object.fromEntries(
            scenes["pocket-table"]!.elements.map((e) => [
              e.id,
              { x: 0, y: 0, width: 80, height: 80 },
            ]),
          ),
          clips: [
            {
              name: "idle",
              subject: { kind: "element", id: "spin-button" },
              length: Infinity,
              repeating: true,
            },
            {
              name: "part-one",
              subject: { kind: "scene" },
              length: 200,
              repeating: false,
              markers: [{ name: "mid", at: 80 }],
            },
            {
              name: "part-two",
              subject: { kind: "scene" },
              length: 200,
              repeating: false,
            },
          ],
        },
      },
      ["pocket-table"],
    );
    const playedSounds: string[] = [];
    const instant = (offer: Offer, trackAudio = false) =>
      createRunning(offer, () => ({
        triggers: Object.fromEntries(
          Object.keys(offer.triggers).map((name) => [
            name,
            (data: Data) => {
              if (trackAudio && name === "play") {
                playedSounds.push(data["sound"] as string);
              }
              return {};
            },
          ]),
        ),
      }));
    const animatedGame = {
      ...demo,
      frontend: {
        ...demo.frontend,
        orchestrations: {
          ...demo.frontend.orchestrations,
          chainedClips: {
            title: "Play two clips in sequence on win",
            on: { round: "win-rules-evaluated" as const },
            phase: "after" as const,
            do: [
              {
                block: "call" as const,
                target: "stage",
                trigger: "playSceneClip",
                wait: true,
                with: {
                  scene: { value: "pocket-table" },
                  clip: { value: "part-one" },
                },
              },
              {
                block: "call" as const,
                target: "stage",
                trigger: "playSceneClip",
                wait: true,
                with: {
                  scene: { value: "pocket-table" },
                  clip: { value: "part-two" },
                },
              },
            ],
          },
          onMidMarker: {
            title: "Sound on mid marker",
            on: { target: "stage", event: "clipMarker" },
            phase: "main" as const,
            do: [
              {
                block: "if" as const,
                condition: {
                  left: { from: "event.marker" },
                  is: "equal" as const,
                  right: { value: "mid" },
                },
                then: [
                  {
                    block: "call" as const,
                    target: "audio",
                    trigger: "play",
                    wait: false,
                    with: { sound: { value: "button-click" } },
                  },
                ],
              },
            ],
          },
        },
      },
    };
    const systems: RunningSystem<unknown>[] = world.systems.map((descriptor) =>
      descriptor.name === "clock"
        ? clock
        : descriptor.name === "stage"
          ? stage
          : {
              contract: { descriptor },
              system: {},
              running: instant(descriptor, descriptor.name === "audio"),
            },
    );
    const graph = mustPass(
      "graph",
      buildGraph({
        game: animatedGame,
        side: "frontend",
        libraries: world.libraries.map((library) =>
          "descriptor" in library
            ? defineModule(library.descriptor, (_, descriptor) =>
                instant(descriptor),
              )
            : library,
        ),
        systems,
        engineFields,
        scenes,
        report(failure) {
          throw failure;
        },
      }),
    );
    const engine = createEngine({
      graph,
      clock: clock.system,
      report: () => {},
    });

    const startedPlays = new Set<number>();
    const cutPlays = new Set<number>();
    const endedCounts = new Map<number, number>();
    let markerSnapArmed = false;
    stage.running.listen((event, data) => {
      if (event === "clipStarted") {
        startedPlays.add(data["play"] as number);
      } else if (event === "clipEnded") {
        const play = data["play"] as number;
        expect(cutPlays.has(play)).toBe(false);
        expect(data["reason"]).not.toBe("snapped");
        endedCounts.set(play, (endedCounts.get(play) ?? 0) + 1);
      } else if (event === "clipMarker" && markerSnapArmed) {
        markerSnapArmed = false;
        for (const p of stage.running.read("playing") as readonly Data[]) {
          cutPlays.add(p["play"] as number);
        }
        engine.jumpTo(0);
      }
    });

    const recordSnap = () => {
      for (const p of stage.running.read("playing") as readonly Data[]) {
        cutPlays.add(p["play"] as number);
      }
    };

    // Deterministic fixed-seed PRNG (seed 728351).
    let state = 728351;
    const nextInt = (bound: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % bound;
    };

    engine.start(session);
    const moments = [
      "before-answer",
      "during-clip",
      "on-marker",
      "between-clips",
      "complete",
    ] as const;

    for (let round = 0; round < 30; round += 1) {
      const mode =
        moments[round < moments.length ? round : nextInt(moments.length)]!;
      if (mode === "before-answer") {
        engine.wait();
        recordSnap();
        stage.running.snap();
        expect(stage.running.read("playing")).toEqual([]);
        engine.present(answer(rounds.win));
      } else {
        engine.present(answer(rounds.win));
      }

      if (mode === "on-marker") {
        markerSnapArmed = true;
      }

      for (let tick = 0; tick < 80; tick += 1) {
        await settle();
        const active = stage.running.read("playing") as readonly Data[];
        if (mode === "during-clip" && active.length > 0 && tick === 2) {
          const soundsBefore = playedSounds.length;
          recordSnap();
          engine.jumpTo(0);
          await settle();
          expect(stage.running.read("playing")).toEqual([]);
          // Nothing from the snapped clip starts after jumping.
          clock.advance(500);
          await settle();
          expect(stage.running.read("playing")).toEqual([]);
          expect(playedSounds.length).toBe(soundsBefore);
          // Finish the round cleanly from the jump point.
          engine.jumpTo(rounds.win.events.length - 1);
          await settle();
          break;
        }
        if (
          mode === "between-clips" &&
          active.some((p) => p["clip"] === "part-two")
        ) {
          recordSnap();
          engine.jumpTo(rounds.win.events.length - 1);
          await settle();
          expect(stage.running.read("playing")).toEqual([]);
          break;
        }
        clock.advance(25);
        if (
          graph.model.reader.read("lifecycle") === "idle" &&
          (stage.running.read("playing") as readonly Data[]).length === 0
        ) {
          break;
        }
      }
      // Every round finishes cleanly and leaves no active clip running.
      engine.skip();
      await settle();
      expect(graph.model.reader.read("lifecycle")).toBe("idle");
      expect(stage.running.read("playing")).toEqual([]);
      expect(stage.running.read("idle")).toEqual([
        { scene: "pocket-table", element: "spin-button", clip: "idle" },
      ]);
    }

    // Every play not cut by a snap ended exactly once; zero cut plays ever announced clipEnded.
    expect(startedPlays.size).toBeGreaterThan(0);
    expect(cutPlays.size).toBeGreaterThan(0);
    for (const play of startedPlays) {
      if (cutPlays.has(play)) {
        expect(endedCounts.get(play) ?? 0).toBe(0);
      } else {
        expect(endedCounts.get(play)).toBe(1);
      }
    }
    engine.stop();
    stage.dispose?.();
  });

  it("removes a finite idle clip when it finishes and stops the clock ticker", async () => {
    const { clock, stage } = openStage({
      idle: { "hero-a": "jump", "hero-b": null },
    });
    expect(stage.running.read("idle")).toEqual([
      { scene: "table", element: "hero-a", clip: "jump" },
    ]);
    expect(clock.waiting()).toBe(1);

    clock.advance(4000);
    await settle();
    expect(stage.running.read("idle")).toEqual([]);
    expect(clock.waiting()).toBe(0);
    stage.dispose?.();
  });

  it("proves an orchestration calling input.skip on clipMarker ends the round and starts nothing after skip (peer before and after)", async () => {
    for (const order of ["peer-before", "peer-after"] as const) {
      const clock = createStandInClock();
      const stage = createStandInStage(
        clock.system,
        {
          "pocket-table": {
            elements: Object.fromEntries(
              scenes["pocket-table"]!.elements.map((e) => [
                e.id,
                { x: 0, y: 0, width: 80, height: 80 },
              ]),
            ),
            clips: [
              {
                name: "part-one",
                subject: { kind: "scene" },
                length: 200,
                repeating: false,
                markers: [{ name: "mid", at: 80 }],
              },
              {
                name: "part-two",
                subject: { kind: "scene" },
                length: 200,
                repeating: false,
              },
            ],
          },
        },
        ["pocket-table"],
      );
      let skipped = false;
      const startedAfterSkip: string[] = [];
      const makeInstant = (offer: Offer, trackAudio = false) =>
        createRunning(offer, () => ({
          triggers: Object.fromEntries(
            Object.keys(offer.triggers).map((name) => [
              name,
              (data: Data) => {
                if (trackAudio && name === "play" && skipped) {
                  startedAfterSkip.push(`audio:${data["sound"] as string}`);
                }
                return {};
              },
            ]),
          ),
        }));

      const skipOrchestration = {
        title: "Skip on marker then try to start a sound and clip",
        on: { target: "stage", event: "clipMarker" },
        phase: "main" as const,
        do: [
          {
            block: "if" as const,
            condition: {
              left: { from: "event.marker" },
              is: "equal" as const,
              right: { value: "mid" },
            },
            then: [
              {
                block: "call" as const,
                target: "input",
                trigger: "skip",
                wait: false,
                with: {},
              },
              {
                block: "call" as const,
                target: "audio",
                trigger: "play",
                wait: false,
                with: { sound: { value: "button-click" } },
              },
              {
                block: "call" as const,
                target: "stage",
                trigger: "playSceneClip",
                wait: false,
                with: {
                  scene: { value: "pocket-table" },
                  clip: { value: "part-two" },
                },
              },
            ],
          },
        ],
      };

      const peerOrchestration = {
        title: "Peer listener on the same clipMarker",
        on: { target: "stage", event: "clipMarker" },
        phase: "main" as const,
        do: [
          {
            block: "if" as const,
            condition: {
              left: { from: "event.marker" },
              is: "equal" as const,
              right: { value: "mid" },
            },
            then: [
              {
                block: "call" as const,
                target: "audio",
                trigger: "play",
                wait: false,
                with: { sound: { value: "button-click" } },
              },
              {
                block: "call" as const,
                target: "stage",
                trigger: "playSceneClip",
                wait: false,
                with: {
                  scene: { value: "pocket-table" },
                  clip: { value: "part-two" },
                },
              },
            ],
          },
        ],
      };

      const markerOrchestrations =
        order === "peer-before"
          ? { peerOnMid: peerOrchestration, skipOnMid: skipOrchestration }
          : { skipOnMid: skipOrchestration, peerOnMid: peerOrchestration };

      const game = {
        ...demo,
        frontend: {
          ...demo.frontend,
          orchestrations: {
            ...demo.frontend.orchestrations,
            playOnWin: {
              title: "Play part-one on win",
              on: { round: "win-rules-evaluated" as const },
              phase: "after" as const,
              do: [
                {
                  block: "call" as const,
                  target: "stage",
                  trigger: "playSceneClip",
                  wait: true,
                  with: {
                    scene: { value: "pocket-table" },
                    clip: { value: "part-one" },
                  },
                },
              ],
            },
            ...markerOrchestrations,
          },
        },
      };

      const systems: RunningSystem<unknown>[] = world.systems.map(
        (descriptor) =>
          descriptor.name === "clock"
            ? clock
            : descriptor.name === "stage"
              ? stage
              : {
                  contract: { descriptor },
                  system: {},
                  running: makeInstant(descriptor, descriptor.name === "audio"),
                },
      );
      const inputSystem = systems.find(
        (entry) => entry.contract.descriptor.name === "input",
      )!;
      const graph = mustPass(
        "graph",
        buildGraph({
          game,
          side: "frontend",
          libraries: world.libraries.map((library) =>
            "descriptor" in library
              ? defineModule(library.descriptor, (_, descriptor) =>
                  makeInstant(descriptor),
                )
              : library,
          ),
          systems,
          engineFields,
          scenes,
          report(failure) {
            throw failure;
          },
        }),
      );
      const engine = createEngine({
        graph,
        clock: clock.system,
        report: () => {},
      });

      // Mirror the client's wiring: input's skipPressed calls engine.skip().
      inputSystem.running.listen((event) => {
        if (event === "skipPressed") {
          skipped = true;
          engine.skip();
        }
      });
      stage.running.listen((event, data) => {
        if (event === "clipStarted" && skipped) {
          startedAfterSkip.push(`clip:${data["clip"] as string}`);
        }
      });

      engine.start(session);
      engine.present(answer(rounds.win));
      for (let tick = 0; tick < 10 && !skipped; tick += 1) {
        await settle();
        clock.advance(20);
      }
      await settle();
      expect(skipped).toBe(true);
      expect(graph.model.reader.read("lifecycle")).toBe("idle");
      expect(stage.running.read("playing")).toEqual([]);
      expect(startedAfterSkip).toEqual([]);

      // Advancing further after skip must also start nothing.
      clock.advance(1000);
      await settle();
      expect(graph.model.reader.read("lifecycle")).toBe("idle");
      expect(stage.running.read("playing")).toEqual([]);
      expect(startedAfterSkip).toEqual([]);

      engine.stop();
      stage.dispose?.();
    }
  });

  it("passes strength 0 to motion.play for element, scene, sequence, and idle clips when reducedMotion is true, keeping markers and duration", async () => {
    const clock = createStandInClock();
    let reduced = false;
    const played: StageMotionPlay[] = [];
    const announced: [string, Data][] = [];

    const runner = createStageClips(
      {
        clips: new Map([["table", baseClips]]),
        grids: new Map([["table", { columns: 3, rows: 2 }]]),
        reducedMotion: () => reduced,
        motion: {
          play: (_scene, _play, options) => played.push(options),
          stop: () => {},
          step: () => {},
        },
      },
      {
        clock: clock.system,
        isOnStage: (scene) => scene === "table",
        onStage: () => ["table"],
        find: () => ({}),
        announce: (event, data) => announced.push([event, data ?? {}]),
      },
    );

    // Normal mode (reduced = false): idle omits strength; element/scene/sequence pass game strength or omit.
    runner.onSceneOn("table");
    const idleNormal = played.filter((p) => p.idle);
    expect(idleNormal).toHaveLength(2);
    expect(idleNormal.every((p) => p.strength === undefined)).toBe(true);

    const elNormal = runner.playClip({ element: heroA, clip: "jump" });
    const elStrong = runner.playClip({
      element: heroB,
      clip: "jump",
      strength: 0.6,
    });
    const sceneNormal = runner.playSceneClip({
      scene: "table",
      clip: "sparkle",
      position: { column: 1, row: 0 },
      strength: 0.8,
    });
    const seqNormal = runner.playSceneClip({
      scene: "table",
      clip: "jump-seq",
    });
    expect(played.slice(2).map((p) => [p.clip, p.strength])).toEqual([
      ["jump", undefined],
      ["jump", 0.6],
      ["sparkle", 0.8],
      ["jump-seq", undefined],
    ]);
    clock.advance(1300);
    await Promise.all([elNormal, elStrong, sceneNormal, seqNormal]);

    // Reduced motion on (reduced = true): idle, element, scene, sequence, and game-given strength all get strength 0.
    played.length = 0;
    announced.length = 0;
    reduced = true;
    runner.snap(); // restarts idles under reducedMotion = true
    const idleReduced = played.filter((p) => p.idle);
    expect(idleReduced).toHaveLength(2);
    expect(idleReduced.every((p) => p.strength === 0)).toBe(true);

    const elReduced = runner.playClip({ element: heroA, clip: "jump" });
    const elGameStrength = runner.playClip({
      element: heroB,
      clip: "jump",
      strength: 0.75,
    });
    const sceneReduced = runner.playSceneClip({
      scene: "table",
      clip: "sparkle",
      position: { column: 0, row: 1 },
      strength: 0.5,
    });
    const seqReduced = runner.playSceneClip({
      scene: "table",
      clip: "jump-seq",
      strength: 0.9,
    });
    expect(played.slice(2).map((p) => [p.clip, p.strength])).toEqual([
      ["jump", 0],
      ["jump", 0],
      ["sparkle", 0],
      ["jump-seq", 0],
    ]);

    // Flipping reducedMotion off mid-clip does not retroactively alter already-started clips;
    // markers, clipStarted, and full clip durations still run to completion.
    reduced = false;
    clock.advance(300);
    await settle();
    expect(
      announced.filter(([e]) => e === "clipStarted").map(([, d]) => d["clip"]),
    ).toEqual(["jump", "jump", "sparkle", "jump-seq"]);
    expect(
      announced
        .filter(([e]) => e === "clipMarker")
        .map(([, d]) => [d["marker"], d["at"]]),
    ).toEqual([["takeoff", 260]]);

    clock.advance(1000);
    const results = await Promise.all([
      elReduced,
      elGameStrength,
      sceneReduced,
      seqReduced,
    ]);
    expect(results.map((r) => r["reason"])).toEqual([
      "finished",
      "finished",
      "finished",
      "finished",
    ]);
    expect(
      announced
        .filter(([e]) => e === "clipMarker")
        .map(([, d]) => [d["marker"], d["at"]]),
    ).toEqual([
      ["takeoff", 260],
      ["landing", 920],
    ]);

    // A clip started after reducedMotion turns off receives its normal strength again.
    played.length = 0;
    const afterOff = runner.playClip({
      element: heroA,
      clip: "jump",
      strength: 0.7,
    });
    expect(played[0]?.strength).toBe(0.7);
    clock.advance(1300);
    await afterOff;

    // Toggling reducedMotion live restarts idle clips with strength 0 (and restores when turned off).
    played.length = 0;
    reduced = false;
    runner.syncIdles?.();
    expect(played.some((p) => p.idle && p.strength === undefined)).toBe(true);
    played.length = 0;
    reduced = true;
    runner.syncIdles?.();
    expect(played.some((p) => p.idle && p.strength === 0)).toBe(true);
    runner.dispose();
  });

  it("passes strength 0 to motion.play for symbol land and win clips under reducedMotion and finishes at the same time", async () => {
    const clock = createStandInClock();
    let reduced = false;
    const played: StageMotionPlay[] = [];
    const symbolClips: readonly ClipFact[] = [
      {
        name: "land",
        subject: { kind: "symbol", id: "cherry" },
        length: 300,
        repeating: false,
      },
      {
        name: "win",
        subject: { kind: "symbol", id: "cherry" },
        length: 900,
        repeating: false,
      },
    ];
    const runner = createStageClips(
      {
        clips: new Map([["table", symbolClips]]),
        grids: new Map([["table", { columns: 5, rows: 3 }]]),
        reducedMotion: () => reduced,
        motion: {
          play: (_scene, _play, options) => played.push(options),
          stop: () => {},
          step: () => {},
        },
      },
      {
        clock: clock.system,
        isOnStage: (scene) => scene === "table",
        onStage: () => ["table"],
        find: () => ({}),
        announce: () => {},
      },
    );

    const runPair = async () => {
      played.length = 0;
      const start = clock.system.now();
      let landEnd = -1;
      let winEnd = -1;
      const land = runner
        .playSymbolClip({
          scene: "table",
          symbol: "cherry",
          position: { column: 0, row: 1 },
          clip: "land",
        })
        .then((res) => {
          landEnd = clock.system.now() - start;
          return res;
        });
      const win = runner
        .playSymbolClip({
          scene: "table",
          symbol: "cherry",
          position: { column: 1, row: 1 },
          clip: "win",
          strength: 0.75,
        })
        .then((res) => {
          winEnd = clock.system.now() - start;
          return res;
        });
      const strengths = played.map((p) => [p.clip, p.strength]);
      clock.advance(288);
      await settle();
      expect(landEnd).toBe(-1);
      clock.advance(16);
      expect((await land).reason).toBe("finished");
      expect(landEnd).toBe(304);

      clock.advance(576);
      await settle();
      expect(winEnd).toBe(-1);
      clock.advance(32);
      expect((await win).reason).toBe("finished");
      expect(winEnd).toBe(912);
      return { strengths, landEnd, winEnd };
    };

    const normal = await runPair();
    expect(normal.strengths).toEqual([
      ["land", undefined],
      ["win", 0.75],
    ]);

    reduced = true;
    const withReduced = await runPair();
    expect(withReduced.strengths).toEqual([
      ["land", 0],
      ["win", 0],
    ]);
    expect(withReduced.landEnd).toBe(normal.landEnd);
    expect(withReduced.winEnd).toBe(normal.winEnd);

    runner.dispose();
  });
});

describe("symbol clips on stand-in stage", () => {
  const openSymbolStage = () => {
    const clock = createStandInClock();
    const stage = createStandInStage(clock.system, {
      table: {
        elements: {
          cells: { x: 0, y: 0, width: 500, height: 300 },
        },
        reels: {
          element: "cells",
          opening: { x: 0, y: 0, width: 500, height: 300 },
          columns: 5,
          rows: 3,
          symbols: ["cherry", "lemon"],
        },
        clips: [
          {
            name: "land",
            subject: { kind: "symbol", id: "cherry" },
            length: 300,
            repeating: false,
          },
          {
            name: "win",
            subject: { kind: "symbol", id: "cherry" },
            length: 900,
            repeating: false,
          },
          {
            name: "land",
            subject: { kind: "symbol", id: "lemon" },
            length: 250,
            repeating: false,
          },
        ],
      },
    });
    const heard: [string, Data][] = [];
    stage.running.listen((event, data) => heard.push([event, data]));
    const area = stage.system.element({ scene: "table", element: "cells" });
    return { clock, stage, area, heard };
  };

  it("plays five staggered copies of one symbol, lifts in reels' order, and restores cleanly", async () => {
    const { clock, stage, area, heard } = openSymbolStage();
    const nodes = [0, 1, 2, 3, 4].map((col) => {
      const node = area.reel(col).attachSymbol({ x: col * 100 + 50, y: 50 }, 0);
      node.show("cherry");
      return node;
    });
    // Start in reverse order, 100 ms apart.
    const plays = [4, 2, 0, 3, 1].map((col, idx) => {
      if (idx > 0) clock.advance(100);
      return nodes[col]!.playClip("win");
    });
    // Lifted order preserves reels' own order (col 0..4), regardless of start order.
    expect(stage.lifted("table")).toEqual([
      { column: 0, row: 0 },
      { column: 1, row: 0 },
      { column: 2, row: 0 },
      { column: 3, row: 0 },
      { column: 4, row: 0 },
    ]);
    expect(stage.running.read("playing")).toHaveLength(5);

    // At t=400 + 512 = 912 ms (frame 57): only col 4 (started at t=0, ends at 900) has finished!
    clock.advance(512);
    await settle();
    expect(stage.running.read("playing")).toHaveLength(4);
    expect(stage.lifted("table")).toEqual([
      { column: 0, row: 0 },
      { column: 1, row: 0 },
      { column: 2, row: 0 },
      { column: 3, row: 0 },
    ]);

    clock.advance(500);
    const results = await Promise.all(plays);
    expect(results.every((r) => r.reason === "finished")).toBe(true);
    expect(stage.running.read("playing")).toEqual([]);
    expect(stage.lifted("table")).toEqual([]);
    expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(5);
    stage.dispose?.();
  });

  it("refuses upper-row strip symbols without a grid row and stops via stage.stopClip", async () => {
    const { clock, stage, area } = openSymbolStage();
    const upper = area.reel(0).attachSymbol({ x: 50, y: -50 });
    upper.show("cherry");
    const upperRes = await upper.playClip("win");
    expect(upperRes.reason).toBe("refused");
    expect(stage.lifted("table")).toEqual([]);

    const cell = area.reel(0).attachSymbol({ x: 50, y: 50 }, 0);
    cell.show("cherry");
    const done = cell.playClip("win");
    expect(stage.lifted("table")).toEqual([{ column: 0, row: 0 }]);
    await stage.running.call("stopClip", { position: [0, 0] });
    await expect(done).resolves.toMatchObject({
      clip: "win",
      position: { column: 0, row: 0 },
      reason: "stopped",
    });
    expect(stage.running.read("playing")).toEqual([]);
    expect(stage.lifted("table")).toEqual([]);

    // Listener stopping inside clipStarted sees complete state (registered & lifted).
    let sawLiftedInStart = false;
    const unlisten = stage.running.listen((event, data) => {
      if (event === "clipStarted") {
        sawLiftedInStart = stage.lifted("table").length === 1;
        void stage.running.call("stopClip", { play: data["play"] as number });
      }
    });
    const stoppedFromStart = await cell.playClip("win");
    unlisten();
    expect(sawLiftedInStart).toBe(true);
    expect(stoppedFromStart.reason).toBe("stopped");
    expect(stage.lifted("table")).toEqual([]);
    clock.advance(1000);
    stage.dispose?.();
  });

  it("handles silent snap cleanly during a symbol clip", async () => {
    const { clock, stage, area, heard } = openSymbolStage();
    const cell = area.reel(1).attachSymbol({ x: 150, y: 50 }, 0);
    cell.show("cherry");
    let settled = false;
    void cell.playClip("win").then(() => {
      settled = true;
    });
    heard.length = 0;
    stage.running.snap();
    expect(stage.running.read("playing")).toEqual([]);
    expect(stage.lifted("table")).toEqual([]);
    clock.advance(2000);
    await settle();
    expect(heard).toEqual([]);
    expect(settled).toBe(false);
    stage.dispose?.();
  });

  it("preserves clip event ordering: an 8 ms clip's end precedes a 12 ms marker on another clip in one 16 ms tick", async () => {
    const clock = createStandInClock();
    const stage = createStandInStage(
      clock.system,
      {
        table: {
          elements: { box: { x: 0, y: 0, width: 100, height: 100 } },
          clips: [
            {
              name: "short-a",
              subject: { kind: "scene" },
              length: 8,
              repeating: false,
            },
            {
              name: "marked-b",
              subject: { kind: "scene" },
              length: 80,
              repeating: false,
              markers: [{ name: "ping", at: 12 }],
            },
          ],
        },
      },
      ["table"],
    );
    const order: string[] = [];
    stage.running.listen((event, data) => {
      if (event === "clipEnded" && data["clip"] === "short-a") {
        order.push("end:short-a");
      } else if (event === "clipMarker" && data["clip"] === "marked-b") {
        order.push(`marker:${data["marker"] as string}`);
      }
    });
    const pA = stage.running.call("playSceneClip", {
      scene: "table",
      clip: "short-a",
    });
    const pB = stage.running.call("playSceneClip", {
      scene: "table",
      clip: "marked-b",
    });
    clock.advance(16);
    await pA;
    expect(order).toEqual(["end:short-a", "marker:ping"]);
    clock.advance(80);
    await pB;
    stage.dispose?.();
  });

  it("does not call onStarted or onMarker when a stage listener stops the play first", async () => {
    const clock = createStandInClock();
    const stage = createStandInStage(
      clock.system,
      {
        table: {
          elements: {
            reels: { x: 0, y: 0, width: 400, height: 200 },
          },
          reels: {
            element: "reels",
            opening: { x: 0, y: 0, width: 400, height: 200 },
            columns: 2,
            rows: 2,
            symbols: ["cherry"],
          },
          clips: [
            {
              name: "win",
              subject: { kind: "symbol", id: "cherry" },
              length: 500,
              repeating: false,
              markers: [
                { name: "start-hit", at: 0 },
                { name: "mid-hit", at: 100 },
              ],
            },
          ],
        },
      },
      ["table"],
    );
    const area = stage.system.element({ scene: "table", element: "reels" });
    const cell = area.reel(0).attachSymbol({ x: 50, y: 50 }, 0);
    cell.show("cherry");

    // 1. Stage clipStarted listener stops the play -> onStarted must NOT fire!
    let calledOnStarted = false;
    const stop1 = stage.running.listen((event, data) => {
      if (event === "clipStarted") {
        void stage.running.call("stopClip", { play: data["play"] as number });
      }
    });
    const res1 = await cell.playClip("win", {
      onStarted: () => {
        calledOnStarted = true;
      },
    });
    stop1();
    expect(res1.reason).toBe("stopped");
    expect(calledOnStarted).toBe(false);

    // 2. Stage clipMarker listener (at 0 and at 100) stops the play -> onMarker must NOT fire!
    const markersSeen: string[] = [];
    const stop2 = stage.running.listen((event, data) => {
      if (event === "clipMarker" && data["marker"] === "mid-hit") {
        void stage.running.call("stopClip", { play: data["play"] as number });
      }
    });
    const p2 = cell.playClip("win", {
      onMarker: (m) => markersSeen.push(m.marker),
    });
    clock.advance(112);
    const res2 = await p2;
    stop2();
    expect(res2.reason).toBe("stopped");
    expect(markersSeen).toEqual(["start-hit"]);
    stage.dispose?.();
  });

  it("removing an old symbol handle a second time does not stop a newly attached handle at the same cell", async () => {
    const { clock, stage, area } = openSymbolStage();
    const oldCell = area.reel(0).attachSymbol({ x: 50, y: 50 }, 0);
    oldCell.show("cherry");
    oldCell.remove();

    const newCell = area.reel(0).attachSymbol({ x: 50, y: 50 }, 0);
    newCell.show("cherry");
    const done = newCell.playClip("win");
    // Removing oldCell a second time must be a no-op!
    oldCell.remove();
    expect(stage.running.read("playing")).toHaveLength(1);
    clock.advance(912);
    await expect(done).resolves.toMatchObject({ reason: "finished" });
    stage.dispose?.();
  });
});
