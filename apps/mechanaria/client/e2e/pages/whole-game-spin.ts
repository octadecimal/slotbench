import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import wholeGamePictures from "@slotbench/scene/fixtures/whole-game-images.json" with { type: "json" };
import { createModel } from "mechanaria-engine-core/model";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createAssets } from "mechanaria-engine-frontend/systems/assets";
import { createClock } from "mechanaria-engine-frontend/systems/clock";
import { readScene } from "mechanaria-engine-frontend/scene";
import {
  createStage,
  type PageStage,
} from "mechanaria-engine-frontend/systems/stage";
import { reels } from "mechanaria-reels-frontend";
import { symbols } from "mechanaria-symbols-frontend";
import { portraitRows } from "../portrait-rows.test-support.ts";

declare global {
  interface Window {
    spinProof: {
      readonly stage: PageStage;
      readonly draws: () => number;
      startSpin(): void;
      stopSpin(): void;
      advance(ms: number): void;
    };
  }
}

const canvas = document.querySelector("canvas");
if (!canvas) throw new Error("The page has no canvas.");

const params = new URLSearchParams(location.search);
const scene = readScene(params.has("portrait-rows") ? portraitRows : wholeGame);
const manifest = {
  images: Object.fromEntries(
    Object.entries(wholeGamePictures).map(([id, file]) => [
      id,
      { levels: [{ file }] },
    ]),
  ),
  sounds: {},
};
const folder = new URL(
  "../../../../../libs/shared/scene/fixtures/images.json",
  import.meta.url,
);
const assets = createAssets(manifest, folder.href);
await assets.load();

const manual = params.has("manual") ? createStandInClock() : undefined;
const clock = manual ?? createClock();
let draws = 0;
const stage = await createStage({
  canvas,
  clock: clock.system,
  assets: assets.system,
  scenes: { [scene.id]: scene },
  onStage: [scene.id],
  ...(params.has("bonus") && { initialLooks: new Map([[scene.id, "bonus"]]) }),
  afterDraw: () => {
    draws += 1;
  },
});

const model = createModel({
  "shown.grid": { type: "data", start: [] },
  lifecycle: { type: "text", start: "idle" },
});
const systems = new Map<unknown, unknown>([
  [clock, clock.system],
  [stage, stage.system],
]);
const reelsRef = { scene: scene.id, element: "reels" };

symbols.create({
  settings: { grid: "shown.grid" },
  references: { cells: reelsRef },
  model: model.reader,
  word: (key) => key,
  system: <System>(contract: unknown) => {
    for (const [key, value] of systems) {
      if (key === contract) return value as System;
    }
    return stage.system as System;
  },
});

const runningReels = reels.create({
  settings: { speed: 12, stagger: 140, bounce: 0.2 },
  references: { cells: reelsRef },
  model: model.reader,
  word: (key) => key,
  system: <System>(contract: unknown) => {
    if (
      typeof contract === "object" &&
      contract !== null &&
      "descriptor" in contract &&
      (contract as { descriptor: { name: string } }).descriptor.name === "clock"
    ) {
      return clock.system as System;
    }
    if (
      typeof contract === "object" &&
      contract !== null &&
      "descriptor" in contract &&
      (contract as { descriptor: { name: string } }).descriptor.name === "stage"
    ) {
      return stage.system as System;
    }
    return { sound: () => undefined } as System;
  },
});

stage.draw();

window.spinProof = {
  stage,
  draws: () => draws,
  startSpin: () => {
    void runningReels.call("spin", {});
  },
  stopSpin: () => {
    void runningReels.call("stop", {});
  },
  advance: (ms) => manual?.advance(ms),
};
document.title = "Ready";
