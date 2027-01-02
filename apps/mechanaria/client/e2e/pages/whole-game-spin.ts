import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import wholeGamePictures from "@slotbench/scene/fixtures/whole-game-images.json" with { type: "json" };
import { engineFields } from "mechanaria-engine-core/engine";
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
import { winHighlight } from "mechanaria-win-highlight-frontend";
import { portraitRows } from "../portrait-rows-fixture.ts";

declare global {
  interface Window {
    spinProof: {
      readonly stage: PageStage;
      readonly draws: () => number;
      startSpin(): void;
      stopSpin(): void;
      advance(ms: number): void;
      showWin(style: "boxes" | "symbols", celebrates: boolean): void;
      clearWin(): Promise<void>;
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
  ...engineFields,
  "shown.grid": { type: "data", start: [] },
  lifecycle: { type: "text", start: "idle" },
});
const reelsRef = { scene: scene.id, element: "reels" };
const context = {
  model: model.reader,
  word: (key: string) => key,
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
};

symbols.create({
  ...context,
  settings: { grid: "shown.grid" },
  references: { cells: reelsRef },
});

const runningReels = reels.create({
  ...context,
  settings: { speed: 12, stagger: 140, bounce: 0.2 },
  references: { cells: reelsRef },
});

const highlights = new Map(
  params.has("portrait-rows")
    ? (["boxes", "symbols"] as const).map(
        (style) =>
          [
            style,
            winHighlight.create({
              ...context,
              settings: {
                ...Object.fromEntries(
                  Object.entries(winHighlight.descriptor.settings).map(
                    ([key, setting]) => [key, setting.default],
                  ),
                ),
                style,
                // A small return shows its box, so that there is a mark to scale.
                quiet: "box",
              },
              references: { root: reelsRef, cells: reelsRef, glow: reelsRef },
            }),
          ] as const,
      )
    : [],
);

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
  showWin(style, celebrates) {
    const highlight = highlights.get(style);
    if (!highlight) throw new Error("The win fixture was not started.");
    const area = stage.system.element(reelsRef);
    for (let column = 0; column < area.grid.columns; column++) {
      area.reel(column).roll(0, { distance: 0, settled: true });
    }
    model.write("settled.winMultiple", {
      numerator: celebrates ? "8" : "1",
      denominator: "1",
    });
    model.write("settled.celebrates", celebrates);
    model.write("settled.aboveBet", celebrates);
    void highlight.call("mark", {
      positions: [
        [0, 0],
        [1, 2],
      ],
    });
  },
  async clearWin() {
    for (const highlight of highlights.values())
      await highlight.call("clear", {});
  },
};
document.title = "Ready";
