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
});
