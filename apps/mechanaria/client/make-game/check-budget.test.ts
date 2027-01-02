import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRunning,
  defineModule,
  type Library,
} from "mechanaria-engine-core/contract";
import { clock } from "mechanaria-engine-core/systems/clock";
import {
  stage,
  symbolGlowDimensions,
} from "mechanaria-engine-core/systems/frontend/stage";
import {
  readScene,
  reelStripPadding,
  restBoxes,
} from "mechanaria-engine-frontend/scene";
import { readGameFolder } from "mechanaria-game-folder";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  checkBudget,
  measureMomentLayers,
  type ImagePixelInfo,
} from "../src/check-budget.ts";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame } from "../src/headless-game.ts";
import { readGameImageInfo } from "./budget-images.ts";
import { makeGame } from "./make-game.ts";
import { picturesSchema } from "./pictures.ts";
import { samplePictures } from "./sample-pictures.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const gamesDir = join(import.meta.dirname, "../../../../libs/mechanaria/games");

/**
 * The game with blurred reels, which is a setting and not the default. The blur is full from
 * half of the spin's speed: a reel only comes close to its full speed, and short of full blur
 * both pictures of a symbol are drawn.
 */
function withBlur(
  game: Awaited<ReturnType<typeof readGameFolder>>["game"],
): Awaited<ReturnType<typeof readGameFolder>>["game"] {
  const blurred = structuredClone(game);
  const reelSet = blurred.frontend.children["reelSet"]!;
  if (!("settings" in reelSet)) throw new Error("the reel set has no settings");
  reelSet.settings = { ...reelSet.settings, blurSpeed: 7, trail: 0 };
  return blurred;
}

async function openingSixWithTallerPortraitRows() {
  const dir = join(gamesDir, "opening-six");
  const opened = await readGameFolder(dir);
  const base = scenesOf(opened)["pocket-table"]!;
  const document = structuredClone(base.document);
  document.layouts.portrait!.rowScale = 1.25;
  delete document.grid.maskId;
  const scene = {
    ...readScene(document),
    ...(base.motion && { motion: base.motion }),
    ...(base.clips && { clips: base.clips }),
  };
  return {
    game: withBlur(opened.game),
    scene,
    rounds: new Map([
      ["loss", opened.rounds.get("loss")!],
      ["big-win", opened.rounds.get("big-win")!],
    ]),
    imageInfo: await readGameImageInfo(dir, opened.manifest),
  };
}

it("measures the portrait spin all the way down the taller opening in Opening Six", async () => {
  const input = await openingSixWithTallerPortraitRows();
  const result = await checkBudget(input);
  expect(result.problems).toEqual([]);
  const portraitRest = result.moments.find(
    ({ layout, moment }) => layout === "portrait" && moment === "rest",
  );
  const restingSymbols = portraitRest!.layers.filter(({ name }) =>
    name.startsWith("symbol:"),
  );
  expect(
    Math.max(...restingSymbols.map(({ box }) => box.y + box.height)),
  ).toBeCloseTo(492.44, 2);
  const portrait = input.scene.portrait!;
  const bottom = Math.max(
    ...portrait.cells.map(
      ({ transform, size }) => transform.ty + transform.d * size.height,
    ),
  );
  const portraitSpin = result.moments.find(
    ({ layout, moment }) => layout === "portrait" && moment === "spin",
  );
  const blurs = portraitSpin!.layers.filter(({ name }) =>
    name.startsWith("symbol-blur:"),
  );
  expect(blurs.length).toBeGreaterThan(0);
  expect(Math.max(...blurs.map(({ box }) => box.y + box.height))).toBeCloseTo(
    bottom,
  );

  for (const name of ["landscape", "portrait"]) {
    const reports = result.moments.filter(({ layout }) => layout === name);
    expect(
      reports
        .flatMap(({ layers }) => layers)
        .some(({ name }) => name.startsWith("reel-mask:")),
    ).toBe(false);
    expect(
      reports.some(({ layers }) =>
        layers.some(({ name }) => name.startsWith("symbol-blur:")),
      ),
      `${name} spin includes blurred symbols`,
    ).toBe(true);
    expect(
      reports.some(({ layers }) =>
        layers.some(({ name }) => name.startsWith("tall:")),
      ),
    ).toBe(true);
  }
});

it("refuses a spin when only the taller portrait rows exceed the picture budget", async () => {
  const input = await openingSixWithTallerPortraitRows();
  const document = structuredClone(input.scene.document);
  delete document.looks;
  const rounds = new Map([["loss", input.rounds.get("loss")!]]);
  // The existing portrait spin peaks at 2.37x, and the taller one at 2.46x.
  const measure = (peakLimit: number) =>
    checkBudget(
      { ...input, scene: readScene(document), rounds },
      { peakLimit },
    );
  expect((await measure(2.5)).problems).toEqual([]);
  const result = await measure(2.41);
  expect(result.problems).toContainEqual(
    expect.stringMatching(
      /^portrait\/normal\/spin: layer coverage .* exceeds 2\.41x limit/,
    ),
  );
  expect(
    result.problems.every((problem) => problem.startsWith("portrait/")),
  ).toBe(true);

  document.layouts.portrait!.rowScale = 1;
  expect((await measure(2.41)).problems).toEqual([]);
});

function withInjectedModule(
  baseGame: Awaited<ReturnType<typeof readGameFolder>>["game"],
  libraryName: string,
  childName: string,
  element: string,
  trigger: string,
) {
  return {
    ...baseGame,
    frontend: {
      ...baseGame.frontend,
      children: {
        ...baseGame.frontend.children,
        [childName]: {
          library: libraryName,
          version: "0.1.0",
          settings: {},
          references: {
            root: { scene: "pocket-table", element },
          },
          orchestrations: {},
          replaces: {},
          removes: [],
          reads: {},
          writes: {},
        },
      },
      orchestrations: {
        ...baseGame.frontend.orchestrations,
        [`fault_${childName}`]: {
          title: `Fault ${childName}`,
          on: { round: "award-applied" as const },
          phase: "main" as const,
          do: [
            {
              block: "call" as const,
              target: childName,
              trigger,
              wait: false,
              with: {},
            },
          ],
        },
      },
    },
  };
}

describe("picture cost budget", () => {
  let tempRoot: string;
  let madeGameDir: string;
  let sampleSix: Awaited<ReturnType<typeof readGameFolder>>;
  let sampleSixInfo: Map<string, ImagePixelInfo>;

  beforeAll(async () => {
    sampleSix = await readGameFolder(join(gamesDir, "sample-six"));
    sampleSixInfo = await readGameImageInfo(
      join(gamesDir, "sample-six"),
      sampleSix.manifest,
    );

    tempRoot = await mkdtemp(join(tmpdir(), "mechanaria-budget-"));
    const input = join(tempRoot, "pictures");
    await samplePictures(input);
    // Supply a 4x-oversized logo picture to prove make-game shrinks it within the 2.5x limit.
    const listPath = join(input, "pictures.json");
    const list = picturesSchema.parse(
      JSON.parse(await readFile(listPath, "utf8")),
    );
    if (list.landscape.logo) {
      const logoFile = join(input, list.landscape.logo.picture);
      await sharp(logoFile)
        .resize(
          Math.round(list.landscape.logo.width * 4),
          Math.round(list.landscape.logo.height * 4),
          { fit: "fill" },
        )
        .png()
        .toFile(logoFile + ".big.png");
      list.landscape.logo.picture = list.landscape.logo.picture + ".big.png";
      if (list.portrait.logo) {
        list.portrait.logo.picture = list.landscape.logo.picture;
      }
      await writeFile(listPath, JSON.stringify(list));
    }
    madeGameDir = join(tempRoot, "made-game");
    await makeGame(input, madeGameDir);
  });

  afterAll(async () => {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
  });

  it("holds for every game folder under libs/mechanaria/games", async () => {
    const entries = await readdir(gamesDir, { withFileTypes: true });
    const gameNames = entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    expect(gameNames.length).toBeGreaterThanOrEqual(2);

    for (const name of gameNames) {
      const dir = join(gamesDir, name);
      const opened = await readGameFolder(dir);
      const imageInfo = await readGameImageInfo(dir, opened.manifest);
      const scene = scenesOf(opened)["pocket-table"]!;
      const result = await checkBudget({
        game: opened.game,
        scene,
        rounds: opened.rounds,
        math: opened.math,
        imageInfo,
      });
      expect(result.problems, `${name} budget problems`).toEqual([]);
      expect(result.moments.length).toBeGreaterThan(0);
    }
  });

  it("holds for a freshly made game folder and shrinks >2.5x input pictures", async () => {
    const opened = await readGameFolder(madeGameDir);
    const imageInfo = await readGameImageInfo(madeGameDir, opened.manifest);
    const scene = scenesOf(opened)["pocket-table"]!;
    const result = await checkBudget({
      game: opened.game,
      scene,
      rounds: opened.rounds,
      math: opened.math,
      imageInfo,
    });
    expect(result.problems).toEqual([]);
    const logoInfo = imageInfo.get("game-logo-1");
    expect(logoInfo).toBeDefined();
    // 230px wide logo supplied at 4x (920px) is shrunk to <= 2.5x (575px).
    expect(logoInfo!.width).toBeLessThanOrEqual(575);
    expect(logoInfo!.width).toBeLessThan(920);
  });

  it("rejects a game with a filter over the whole screen and names the layer, while allowing a cell-placed game sheen", async () => {
    const baseScene = scenesOf(sampleSix)["pocket-table"]!;
    const brokenScene = {
      ...baseScene,
      motion: {
        checksum: "0".repeat(64),
        pictures: [],
        clips: [],
        document: {
          schemaVersion: 1 as const,
          rigs: [],
          clips: [
            {
              id: "full-screen-sheen",
              name: "full-screen-sheen",
              kind: "effect" as const,
              length: 500,
              place: { kind: "element" as const, id: "game-background" },
              recipe: {
                kind: "sheen" as const,
                color: 0xffffff,
                width: 0.3,
                angle: 0.4,
                opacity: 0.7,
                period: 500,
              },
            },
          ],
        },
      },
    };
    const result = await checkBudget({
      game: sampleSix.game,
      scene: brokenScene,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
    });
    expect(
      result.problems.some((p) => p.includes("filter:sheen:full-screen-sheen")),
      result.problems.join("\n"),
    ).toBe(true);

    const screenSheenScene = {
      ...baseScene,
      motion: {
        checksum: "0".repeat(64),
        pictures: [],
        clips: [],
        document: {
          schemaVersion: 1 as const,
          rigs: [],
          clips: [
            {
              id: "screen-sheen",
              name: "screen-sheen",
              kind: "effect" as const,
              length: 500,
              place: { kind: "screen" as const },
              recipe: {
                kind: "sheen" as const,
                color: 0xffffff,
                width: 0.3,
                angle: 0.4,
                opacity: 0.7,
                period: 500,
              },
            },
          ],
        },
      },
    };
    const screenResult = await checkBudget({
      game: sampleSix.game,
      scene: screenSheenScene,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
    });
    expect(
      screenResult.problems.some((p) =>
        p.includes("filter:sheen:screen-sheen"),
      ),
      screenResult.problems.join("\n"),
    ).toBe(true);

    // A game-placed sheen is bound to a single reel cell when given a position, not full screen.
    const cellSheenScene = {
      ...baseScene,
      motion: {
        checksum: "0".repeat(64),
        pictures: [],
        clips: [],
        document: {
          schemaVersion: 1 as const,
          rigs: [],
          clips: [
            {
              id: "cell-sheen",
              name: "cell-sheen",
              kind: "effect" as const,
              length: 500,
              place: { kind: "game" as const },
              recipe: {
                kind: "sheen" as const,
                color: 0xffffff,
                width: 0.3,
                angle: 0.4,
                opacity: 0.7,
                period: 500,
              },
            },
          ],
        },
      },
    };
    const cellResult = await checkBudget({
      game: sampleSix.game,
      scene: cellSheenScene,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
    });
    expect(
      cellResult.problems,
      "cell-placed game sheen must not be flagged as full-screen",
    ).toEqual([]);
  });

  it("rejects a game whose reels are masked over the whole screen and names the mask", async () => {
    const baseScene = scenesOf(sampleSix)["pocket-table"]!;
    const brokenInfo = new Map(sampleSixInfo);
    brokenInfo.set("reel-mask", {
      width: 1200,
      height: 675,
      opaquePixels: 1200 * 675,
      contentBox: { x: 0, y: 0, width: 1200, height: 675 },
      maskBox: { x: 0, y: 0, width: 1200, height: 675 },
    });
    const result = await checkBudget({
      game: sampleSix.game,
      scene: baseScene,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: brokenInfo,
    });
    expect(
      result.problems.some((p) => p.includes("reel-mask:reel-mask")),
      result.problems.join("\n"),
    ).toBe(true);
  });

  it("rejects a game whose soft shadow runs live in a win and names the layer", async () => {
    const liveShadowLib: Library = defineModule(
      {
        name: "test-live-shadow",
        version: "0.1.0",
        title: "Test live shadow",
        about: "Draws a live soft shadow during a win.",
        references: { root: { kind: "element", title: "Target" } },
        settings: {},
        events: { done: {} },
        triggers: { run: { finishes: "done" } },
      },
      (context, descriptor) => {
        const drawing = context
          .system(stage)
          .element(context.references["root"])
          ?.attachDrawing();
        const timer = context.system(clock);
        return createRunning(descriptor, () => ({
          triggers: {
            run() {
              const stop = timer.eachFrame(() => {
                drawing?.draw([
                  {
                    shape: "rectangle",
                    x: 10,
                    y: 10,
                    width: 100,
                    height: 100,
                    fill: "#ffd700",
                    shadow: { color: "#000000", blur: 14 },
                  },
                ]);
              });
              timer.after(300, stop);
            },
          },
        }));
      },
    );
    const brokenGame = withInjectedModule(
      sampleSix.game,
      "test-live-shadow",
      "liveShadow",
      "win-outlines",
      "run",
    );
    const result = await checkBudget({
      game: brokenGame,
      scene: scenesOf(sampleSix)["pocket-table"]!,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
      extraLibraries: [liveShadowLib],
    });
    expect(
      result.problems.some(
        (p) => p.includes("win-outlines") && p.includes("live soft shadow"),
      ),
      result.problems.join("\n"),
    ).toBe(true);
  });

  it("rejects a live soft shadow that appears for a single frame at 1,760 ms", async () => {
    const oneFrameShadowLib: Library = defineModule(
      {
        name: "test-one-frame-shadow",
        version: "0.1.0",
        title: "Test one-frame shadow",
        about: "Draws a live soft shadow for a single frame at 1,760 ms.",
        references: { root: { kind: "element", title: "Target" } },
        settings: {},
        events: { done: {} },
        triggers: { run: { finishes: "done" } },
      },
      (context, descriptor) => {
        const drawing = context
          .system(stage)
          .element(context.references["root"])
          ?.attachDrawing();
        const timer = context.system(clock);
        return createRunning(descriptor, () => ({
          triggers: {
            run() {
              // 1760 ms after round start is step 110 (110 % 4 === 2), missed by any every-4th-frame sampler.
              timer.after(1760, () => {
                drawing?.draw([
                  {
                    shape: "rectangle",
                    x: 10,
                    y: 10,
                    width: 100,
                    height: 100,
                    fill: "#ffd700",
                    shadow: { color: "#000000", blur: 14 },
                  },
                ]);
                timer.after(16, () => {
                  drawing?.draw([]);
                });
              });
            },
          },
        }));
      },
    );
    const brokenGame = {
      ...sampleSix.game,
      frontend: {
        ...sampleSix.game.frontend,
        children: {
          ...sampleSix.game.frontend.children,
          oneFrameShadow: {
            library: "test-one-frame-shadow",
            version: "0.1.0",
            settings: {},
            references: {
              root: { scene: "pocket-table", element: "win-outlines" },
            },
            orchestrations: {},
            replaces: {},
            removes: [],
            reads: {},
            writes: {},
          },
        },
        orchestrations: {
          ...sampleSix.game.frontend.orchestrations,
          fault_oneFrameShadow: {
            title: "Fault one-frame shadow",
            on: { round: "spin-started" as const },
            phase: "main" as const,
            do: [
              {
                block: "call" as const,
                target: "oneFrameShadow",
                trigger: "run",
                wait: false,
                with: {},
              },
            ],
          },
        },
      },
    };
    const result = await checkBudget({
      game: brokenGame,
      scene: scenesOf(sampleSix)["pocket-table"]!,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
      extraLibraries: [oneFrameShadowLib],
    });
    expect(
      result.problems.some(
        (p) => p.includes("win-outlines") && p.includes("live soft shadow"),
      ),
      `expected 1-frame shadow at 1760 ms to be caught, got: ${JSON.stringify(result.problems)}`,
    ).toBe(true);
  });

  it("counts the tall pictures of open reels and how much larger than shown they are", async () => {
    const dir = join(gamesDir, "opening-six");
    const opened = await readGameFolder(dir);
    const imageInfo = new Map(await readGameImageInfo(dir, opened.manifest));
    const check = () =>
      checkBudget({
        game: opened.game,
        scene: scenesOf(opened)["pocket-table"]!,
        rounds: opened.rounds,
        math: opened.math,
        imageInfo,
      });

    const result = await check();
    const threeOpen = result.moments.filter((m) => m.moment === "big-win");
    expect(threeOpen).toHaveLength(2);
    for (const { layers, layout } of threeOpen) {
      const tall = layers.filter((l) => l.name.startsWith("tall:"));
      expect(tall.map((l) => l.name).sort(), layout).toEqual(
        ["tall-top", "tall-water"].flatMap((id) =>
          [1, 2, 3].map((reel) => `tall:${id} reel ${reel}`),
        ),
      );
      for (const { coverage } of tall) expect(coverage).toBeGreaterThan(0);
    }

    const stored = imageInfo.get("tall-top-1")!;
    imageInfo.set("tall-top-1", {
      ...stored,
      width: stored.width * 4,
      height: stored.height * 4,
    });
    expect((await check()).problems).toEqual([
      expect.stringMatching(/overscale: .*tall-top/),
    ]);
  });

  it("rejects a win-only picture (piece-gardener-cheer-1) at four times its drawn size during played rounds", async () => {
    const brokenInfo = new Map(sampleSixInfo);
    const cheer = sampleSixInfo.get("piece-gardener-cheer-1")!;
    brokenInfo.set("piece-gardener-cheer-1", {
      ...cheer,
      width: cheer.width * 4,
      height: cheer.height * 4,
    });
    const result = await checkBudget({
      game: sampleSix.game,
      scene: scenesOf(sampleSix)["pocket-table"]!,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: brokenInfo,
    });
    expect(
      result.problems.some(
        (p) => p.includes("piece-gardener-cheer-1") && p.includes("overscale"),
      ),
      `expected piece-gardener-cheer-1 4x overscale to be caught, got: ${JSON.stringify(result.problems)}`,
    ).toBe(true);
  });

  it("rejects a game that draws a small piece at four times its size and names the layer", async () => {
    const brokenInfo = new Map(sampleSixInfo);
    const gardener = sampleSixInfo.get("piece-gardener-1")!;
    brokenInfo.set("piece-gardener-1", {
      ...gardener,
      width: gardener.width * 4,
      height: gardener.height * 4,
    });
    const result = await checkBudget({
      game: sampleSix.game,
      scene: scenesOf(sampleSix)["pocket-table"]!,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: brokenInfo,
    });
    expect(
      result.problems.some(
        (p) => p.includes("piece-gardener") && p.includes("overscale"),
      ),
      result.problems.join("\n"),
    ).toBe(true);
  });

  it("rejects a game that makes a blur anew in a round and names the layer", async () => {
    const dynamicBlurLib: Library = defineModule(
      {
        name: "test-dynamic-blur",
        version: "0.1.0",
        title: "Test dynamic blur",
        about: "Creates a new blur stamp each frame of a win.",
        references: { root: { kind: "element", title: "Target" } },
        settings: {},
        events: { done: {} },
        triggers: { run: { finishes: "done" } },
      },
      (context, descriptor) => {
        const drawing = context
          .system(stage)
          .element(context.references["root"])
          ?.attachDrawing();
        const timer = context.system(clock);
        return createRunning(descriptor, () => ({
          triggers: {
            run() {
              let frame = 0;
              const stop = timer.eachFrame(() => {
                frame++;
                drawing?.draw([
                  {
                    shape: "stamp",
                    key: `blur:frame-${frame}`,
                    bounds: { x: 0, y: 0, width: 64, height: 64 },
                    x: 10,
                    y: 10,
                    shapes: [
                      {
                        shape: "rectangle",
                        x: 0,
                        y: 0,
                        width: 64,
                        height: 64,
                        fill: "#ffd700",
                        shadow: { color: "#ffd700", blur: 10 },
                      },
                    ],
                  },
                ]);
              });
              timer.after(400, stop);
            },
          },
        }));
      },
    );
    const brokenGame = withInjectedModule(
      sampleSix.game,
      "test-dynamic-blur",
      "dynamicBlur",
      "win-outlines",
      "run",
    );
    const result = await checkBudget({
      game: brokenGame,
      scene: scenesOf(sampleSix)["pocket-table"]!,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
      extraLibraries: [dynamicBlurLib],
    });
    expect(
      result.problems.some(
        (p) => p.includes("win-outlines") && p.includes("stamp/blur"),
      ),
      result.problems.join("\n"),
    ).toBe(true);
  });

  it("rejects a game that draws a counting amount anew at each step and names the layer", async () => {
    const redrawAmountLib: Library = defineModule(
      {
        name: "test-redraw-amount",
        version: "0.1.0",
        title: "Test redraw amount",
        about: "Redraws a non-digit text amount every frame of a win.",
        references: { root: { kind: "element", title: "Target" } },
        settings: {},
        events: { done: {} },
        triggers: { run: { finishes: "done" } },
      },
      (context, descriptor) => {
        const text = context
          .system(stage)
          .element(context.references["root"])
          ?.attachText({ size: 34, color: "#ffffff" });
        const timer = context.system(clock);
        return createRunning(descriptor, () => ({
          triggers: {
            run() {
              let cents = 100;
              const stop = timer.eachFrame(() => {
                cents += 17;
                text?.write(`€${(cents / 100).toFixed(2)}`);
              });
              timer.after(300, stop);
            },
          },
        }));
      },
    );
    const brokenGame = withInjectedModule(
      sampleSix.game,
      "test-redraw-amount",
      "redrawAmount",
      "win-value",
      "run",
    );
    const result = await checkBudget({
      game: brokenGame,
      scene: scenesOf(sampleSix)["pocket-table"]!,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
      extraLibraries: [redrawAmountLib],
    });
    expect(
      result.problems.some(
        (p) => p.includes("text:win-value") && p.includes("non-digit text"),
      ),
      result.problems.join("\n"),
    ).toBe(true);
  });

  it("rejects a game with three more sheets over the screen and names the layers", async () => {
    const baseScene = scenesOf(sampleSix)["pocket-table"]!;
    const bgEl = baseScene.elements.find((e) => e.id === "game-background")!;
    const bgSprite = baseScene.elementSprites.get("game-background")!;
    const bgNode = baseScene.nodes.get("game-background")!;
    const extraEls = [1, 2, 3].map((n) => ({
      ...bgEl,
      id: `extra-sheet-${n}`,
      name: `extra-sheet-${n}`,
    }));
    const extraSprites = new Map(baseScene.elementSprites);
    const extraNodes = new Map(baseScene.nodes);
    for (const el of extraEls) {
      extraSprites.set(el.id, { ...bgSprite, elementId: el.id });
      extraNodes.set(el.id, bgNode);
    }
    const brokenScene = {
      ...baseScene,
      elements: [...baseScene.elements, ...extraEls],
      elementSprites: extraSprites,
      nodes: extraNodes,
    };
    const result = await checkBudget({
      game: sampleSix.game,
      scene: brokenScene,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
    });
    expect(
      result.problems.some(
        (p) => p.includes("exceeds") && p.includes("extra-sheet-"),
      ),
      result.problems.join("\n"),
    ).toBe(true);
  });

  it("rejects symbol-shadow-top at four times its drawn size", async () => {
    const brokenInfo = new Map(sampleSixInfo);
    const shadow = sampleSixInfo.get("symbol-shadow-top")!;
    brokenInfo.set("symbol-shadow-top", {
      ...shadow,
      width: shadow.width * 4,
      height: shadow.height * 4,
    });
    const result = await checkBudget({
      game: sampleSix.game,
      scene: scenesOf(sampleSix)["pocket-table"]!,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: brokenInfo,
    });
    expect(
      result.problems.some(
        (p) => p.includes("symbol-shadow-top") && p.includes("overscale"),
      ),
      `expected symbol-shadow-top 4x overscale to be caught, got: ${JSON.stringify(result.problems)}`,
    ).toBe(true);
  });

  it("enforces the rest limit (4x), not the peak limit (6x), on a second look at rest", async () => {
    const baseScene = scenesOf(sampleSix)["pocket-table"]!;
    const secondLook = baseScene.looks!.get("second")!;
    const bgEl = secondLook.landscape.elements.find(
      (e) => e.id === "game-background",
    )!;
    const bgSprite =
      secondLook.landscape.elementSprites.get("game-background")!;
    const bgNode = secondLook.landscape.nodes.get("game-background")!;
    // Add 2 full-screen sheets ONLY to the second look so its rest coverage is ~4.38x
    // (above the 4x rest limit, below the 6x peak limit).
    const extraEls = [1, 2].map((n) => ({
      ...bgEl,
      id: `second-extra-${n}`,
      name: `second-extra-${n}`,
    }));
    const extraSprites = new Map(secondLook.landscape.elementSprites);
    const extraNodes = new Map(secondLook.landscape.nodes);
    for (const el of extraEls) {
      extraSprites.set(el.id, { ...bgSprite, elementId: el.id });
      extraNodes.set(el.id, bgNode);
    }
    const brokenLooks = new Map(baseScene.looks);
    brokenLooks.set("second", {
      ...secondLook,
      landscape: {
        ...secondLook.landscape,
        elements: [...secondLook.landscape.elements, ...extraEls],
        elementSprites: extraSprites,
        nodes: extraNodes,
      },
    });
    const brokenScene = { ...baseScene, looks: brokenLooks };
    const result = await checkBudget({
      game: sampleSix.game,
      scene: brokenScene,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
    });
    expect(
      result.problems.some(
        (p) => p.includes("look:second") && p.includes("4.00x"),
      ),
      `expected look:second at rest to use 4.00x limit, got: ${JSON.stringify(result.problems)}`,
    ).toBe(true);
  });

  it("counts a screen-placed frames clip at its real full-screen rectangle instead of 4%", async () => {
    const baseScene = scenesOf(sampleSix)["pocket-table"]!;
    const clipName = "screen-sheet";
    const clipFact = {
      name: clipName,
      subject: { kind: "scene" as const },
      length: 500,
      repeating: true,
    };
    const brokenScene = {
      ...baseScene,
      clips: [...(baseScene.clips ?? []), clipFact],
      motion: {
        checksum: "0".repeat(64),
        pictures: ["game-background-1"],
        clips: [clipFact],
        document: {
          schemaVersion: 1 as const,
          rigs: [],
          clips: [
            {
              id: clipName,
              name: clipName,
              kind: "frames" as const,
              length: 500,
              place: { kind: "screen" as const },
              sheet: "game-background-1",
              columns: 1,
              count: 1,
              fps: 2,
              repeat: true,
            },
          ],
        },
      },
    };
    const gameWithClip = {
      ...sampleSix.game,
      frontend: {
        ...sampleSix.game.frontend,
        orchestrations: {
          ...sampleSix.game.frontend.orchestrations,
          fault_screenFrames: {
            title: "Play screen frames clip",
            on: { round: "award-applied" as const },
            phase: "main" as const,
            do: [
              {
                block: "call" as const,
                target: "stage",
                trigger: "playSceneClip",
                wait: false,
                with: {
                  scene: { value: "pocket-table" },
                  clip: { value: clipName },
                },
              },
            ],
          },
        },
      },
    };
    const result = await checkBudget({
      game: gameWithClip,
      scene: brokenScene,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
    });
    const landFrames = result.moments
      .filter((m) => m.layout === "landscape")
      .flatMap((m) => m.layers)
      .find((l) => l.name === `frames:${clipName}`);
    const portFrames = result.moments
      .filter((m) => m.layout === "portrait")
      .flatMap((m) => m.layers)
      .find((l) => l.name === `frames:${clipName}`);
    expect(
      landFrames,
      "landscape frames:screen-sheet layer must be recorded",
    ).toBeDefined();
    expect(
      portFrames,
      "portrait frames:screen-sheet layer must be recorded",
    ).toBeDefined();
    expect(
      landFrames!.coverage,
      `landscape 1200x675 frames clip must cover 1.0x (100%), got ${landFrames!.coverage}`,
    ).toBeCloseTo(1, 2);
    expect(
      portFrames!.coverage,
      `portrait 1200x675 frames clip keeps aspect ratio (33.75% of 600x1000), got ${(portFrames!.coverage * 100).toFixed(2)}%`,
    ).toBeCloseTo(0.3375, 2);
  });

  it("holds for a made game with wins.style symbols even when all 15 cells win, and keeps omitted wins.style byte-for-byte identical", async () => {
    const root = await mkdtemp(join(tmpdir(), "mechanaria-symbols-budget-"));
    try {
      const input = join(root, "pictures");
      await samplePictures(input);
      const plainDir = join(root, "plain");
      await makeGame(input, plainDir);
      // Verify game.json without wins.style matches committed Sample Six byte-for-byte.
      const plainGameJson = await readFile(join(plainDir, "game.json"), "utf8");
      const sampleGameJson = await readFile(
        join(gamesDir, "sample-six/game.json"),
        "utf8",
      );
      expect(plainGameJson).toBe(sampleGameJson);

      const listPath = join(input, "pictures.json");
      const list = picturesSchema.parse(
        JSON.parse(await readFile(listPath, "utf8")),
      );
      await writeFile(
        listPath,
        JSON.stringify({ ...list, wins: { style: "symbols" } }),
      );
      const symbolsDir = join(root, "symbols");
      await makeGame(input, symbolsDir);

      const opened = await readGameFolder(symbolsDir);
      const imageInfo = await readGameImageInfo(symbolsDir, opened.manifest);
      const scene = scenesOf(opened)["pocket-table"]!;

      // Construct a 15-winning-symbol round to verify worst-case symbols-style budget <= 6x.
      const big = opened.rounds.get("big-win")!;
      const all15: [number, number][] = [];
      for (let col = 0; col < 5; col++) {
        for (let row = 0; row < 3; row++) all15.push([col, row]);
      }
      const all15Round = {
        ...big,
        events: big.events.map((e) =>
          e.payload.kind === "win-rules-evaluated"
            ? {
                ...e,
                payload: {
                  ...e.payload,
                  candidates: [
                    {
                      ...e.payload.candidates[0]!,
                      disposition: "accepted" as const,
                      positions: all15,
                    },
                  ],
                },
              }
            : e,
        ),
      };
      const roundsWith15 = new Map(opened.rounds);
      roundsWith15.set("big-win", all15Round);

      const result = await checkBudget({
        game: opened.game,
        scene,
        rounds: roundsWith15,
        math: opened.math,
        imageInfo,
      });
      expect(result.problems).toEqual([]);
      // Confirm checkBudget observed all 15 glows and all 15 added lights, and no sheet: the
      // losing symbols of the default are dimmed.
      const bigMoment = result.moments.find(
        (m) => m.layout === "landscape" && m.moment === "big-win",
      );
      expect(bigMoment).toBeDefined();
      expect(
        bigMoment!.layers.some((l) => l.name.startsWith("symbol-win-sheet:")),
      ).toBe(false);
      expect(
        bigMoment!.layers.filter((l) => l.name.startsWith("symbol-win-light:"))
          .length,
      ).toBe(15);
      expect(
        bigMoment!.layers.filter((l) => l.name.startsWith("symbol-win-glow:"))
          .length,
      ).toBe(15);

      // Verify exact drawn widths in standard Sample Six symbols big-win:
      // scaled winners (> 77.0 vs resting 75.60), scaled non-winners (~71.82), and scaled
      // glows using symbolGlowDimensions (ratio 84/64 = 1.3125 -> > 101.0 vs unscaled 99.79).
      const stdResult = await checkBudget({
        game: opened.game,
        scene,
        rounds: opened.rounds,
        math: opened.math,
        imageInfo,
      });
      expect(stdResult.problems).toEqual([]);
      const stdRest = stdResult.moments.find(
        (m) => m.layout === "landscape" && m.moment === "rest",
      )!;
      const stdBig = stdResult.moments.find(
        (m) => m.layout === "landscape" && m.moment === "big-win",
      )!;
      const restSymbols = stdRest.layers.filter((l) => l.kind === "symbol");
      const bigSymbols = stdBig.layers.filter((l) => l.kind === "symbol");
      expect(bigSymbols).toHaveLength(restSymbols.length);
      const scaleRatios = bigSymbols.map(
        (layer, i) => layer.box.width / restSymbols[i]!.box.width,
      );
      const maxWinnerWidth = Math.max(...bigSymbols.map((l) => l.box.width));
      const maxRatio = Math.max(...scaleRatios);
      const minRatio = Math.min(...scaleRatios);
      expect(
        maxWinnerWidth,
        "winning symbol width must reflect winner.scale (> 77.0, not resting 75.60)",
      ).toBeGreaterThan(77.0);
      expect(maxRatio).toBeGreaterThan(1.018);
      expect(
        minRatio,
        "non-winning symbol width must keep its own size",
      ).toBeCloseTo(1, 3);

      const glowWidths = stdBig.layers
        .filter((l) => l.name.startsWith("symbol-win-glow:"))
        .map((l) => l.box.width);
      expect(glowWidths.length).toBeGreaterThan(0);
      const maxGlowWidth = Math.max(...glowWidths);
      expect(
        maxGlowWidth,
        "symbol glow width must include winner.scale and symbolGlowDimensions padding (> 101.0, not 99.79)",
      ).toBeGreaterThan(101.0);
      // 64 px max core + 2 * 10 px pad = 84 / 64 = 1.3125x the drawn winner width.
      expect(maxGlowWidth / maxWinnerWidth).toBeCloseTo(84 / 64, 4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("counts the larger winners of a dimmed win of all 15 cells, and no sheet", async () => {
    // The symbols style and dimming are settings of the game: its pictures are the same.
    const folder = join(gamesDir, "sample-six");
    const opened = await readGameFolder(folder);
    const imageInfo = await readGameImageInfo(folder, opened.manifest);
    const scene = scenesOf(opened)["pocket-table"]!;
    const big = opened.rounds.get("big-win")!;
    const all15 = [0, 1, 2, 3, 4].flatMap((col) =>
      [0, 1, 2].map((row): [number, number] => [col, row]),
    );
    const rounds = new Map(opened.rounds).set("big-win", {
      ...big,
      events: big.events.map((e) =>
        e.payload.kind === "win-rules-evaluated"
          ? {
              ...e,
              payload: {
                ...e.payload,
                candidates: [
                  {
                    ...e.payload.candidates[0]!,
                    disposition: "accepted" as const,
                    positions: all15,
                  },
                ],
              },
            }
          : e,
      ),
    });
    /** The layers of the landscape big win, drawn with these settings as well. */
    const winLayers = async (wins: Record<string, string | number>) => {
      const game = structuredClone(opened.game);
      const { winPresentation } = game.frontend.children;
      if (!winPresentation || !("settings" in winPresentation)) {
        throw new Error("No win settings.");
      }
      Object.assign(winPresentation.settings, wins);
      const result = await checkBudget({
        game,
        scene,
        rounds,
        math: opened.math,
        imageInfo,
      });
      expect(result.problems).toEqual([]);
      return result.moments.find(
        (m) => m.layout === "landscape" && m.moment === "big-win",
      )!.layers;
    };
    const glowsIn = (layers: Awaited<ReturnType<typeof winLayers>>) =>
      layers.filter((l) => l.name.startsWith("symbol-win-glow:"));
    const sheetIn = (layers: Awaited<ReturnType<typeof winLayers>>) =>
      layers.some((l) => l.name.startsWith("symbol-win-sheet:"));

    const plain = await winLayers({
      "highlight.style": "symbols",
      "highlight.dim": 0,
    });
    const dimmed = await winLayers({
      "highlight.style": "symbols",
      "highlight.dim": 0.5,
      "highlight.grow": 0.14,
    });

    // With wins.dim there is no sheet to count, and the winners are drawn larger.
    expect(sheetIn(plain)).toBe(true);
    expect(sheetIn(dimmed)).toBe(false);
    expect(glowsIn(dimmed)).toHaveLength(15);
    expect(
      Math.max(...glowsIn(dimmed).map((l) => l.box.width)),
    ).toBeGreaterThan(Math.max(...glowsIn(plain).map((l) => l.box.width)));
  });

  it("matches stage-drawn width for every winner, glow, and outer-reel symbol in both layouts even when the winning symbol scale changes", async () => {
    const root = await mkdtemp(join(tmpdir(), "mechanaria-budget-live-"));
    try {
      const input = join(root, "pictures");
      await samplePictures(input);
      const listPath = join(input, "pictures.json");
      const list = picturesSchema.parse(
        JSON.parse(await readFile(listPath, "utf8")),
      );
      await writeFile(
        listPath,
        JSON.stringify({ ...list, wins: { style: "symbols" } }),
      );
      const symbolsDir = join(root, "symbols");
      await makeGame(input, symbolsDir);

      const opened = await readGameFolder(symbolsDir);
      const imageInfo = await readGameImageInfo(symbolsDir, opened.manifest);
      const baseScene = scenesOf(opened)["pocket-table"]!;

      // Enlarge `high-1` (the 5-of-a-kind winning symbol in Sample Six's big-win) from 0.84 to 1.05
      // so resting cells (where only 1 of row 1's 5 cells is high-1) differ sharply from big-win.
      const scaledDoc = structuredClone(baseScene.document);
      for (const sym of scaledDoc.symbols ?? []) {
        if (sym.id === "high-1") sym.scale = 1.05;
      }
      const scaledScene = readScene(scaledDoc);

      for (const [tag, scene, expectedScale] of [
        ["default-0.84", baseScene, 0.84],
        ["scaled-1.05", scaledScene, 1.05],
      ] as const) {
        const result = await checkBudget({
          game: opened.game,
          scene,
          rounds: opened.rounds,
          math: opened.math,
          imageInfo,
        });
        expect(result.problems, `${tag} budget problems`).toEqual([]);

        const landReelsGrid = restBoxes(scene).get("reel-cells")!.grid;
        for (const layoutName of ["landscape", "portrait"] as const) {
          const layout =
            layoutName === "portrait" && scene.portrait
              ? scene.portrait
              : scene;
          const reelsWorld = layout.nodes.get("reel-cells")!.world;
          const scaleX = Math.hypot(reelsWorld.a, reelsWorld.b);
          const high1 = layout.symbols.get("high-1")!;
          const high1Info = imageInfo.get(high1.symbol.id);
          const dims = symbolGlowDimensions(
            high1Info?.width ?? high1.symbol.width,
            high1Info?.height ?? high1.symbol.height,
          );
          const glowPadFactor = dims.width / dims.coreWidth;

          // Compute real opening bounds in world coords from layout.cells (never doubled safeArea).
          const cellXs = layout.cells.flatMap((c) => [
            c.transform.tx,
            c.transform.tx + c.transform.a * c.size.width,
          ]);
          const openMinX = Math.min(...cellXs);
          const openMaxX = Math.max(...cellXs);

          // 1. At rest: outer reel 0 and outer reel 4 must not be chopped by a shifted opening.
          const restMoment = result.moments.find(
            (m) => m.layout === layoutName && m.moment === "rest",
          )!;
          const restSymbols = restMoment.layers.filter(
            (l) => l.kind === "symbol",
          );
          expect(restSymbols).toHaveLength(15);
          for (let col = 0; col < 5; col++) {
            const symId = layout.grid.rest[col]![1]!;
            const look = layout.symbols.get(symId)!;
            const localW =
              look.symbol.width *
              Math.hypot(look.symbol.transform.a, look.symbol.transform.b);
            const expectedW = localW * scaleX;
            const actual = restSymbols[1 * 5 + col]!;
            expect(
              actual.box.width,
              `${tag} ${layoutName} rest (reel ${col + 1}, row 2): width must match stage without opening chop`,
            ).toBeCloseTo(expectedW, 1);
          }

          // 2. In big-win: all 5 row-1 cells show `high-1` winners with glows (both outer reels & middle).
          const bigMoment = result.moments.find(
            (m) => m.layout === layoutName && m.moment === "big-win",
          )!;
          const bigSymbols = bigMoment.layers.filter(
            (l) => l.kind === "symbol",
          );
          const bigGlows = bigMoment.layers.filter((l) =>
            l.name.startsWith("symbol-win-glow:"),
          );
          expect(bigSymbols).toHaveLength(15);
          expect(bigGlows).toHaveLength(5);

          const baseHigh1WorldW =
            high1.symbol.width *
            Math.hypot(high1.symbol.transform.a, high1.symbol.transform.b) *
            scaleX;
          // Infer the sampled peak frame's winner scale from the middle winner (reel 2, unclipped).
          const middleWinnerW = bigSymbols[1 * 5 + 2]!.box.width;
          const inferredWinnerScale = middleWinnerW / baseHigh1WorldW;
          expect(
            inferredWinnerScale,
            `${tag} ${layoutName} big-win: middle winner scale must match active winner pulse (>1.018) at high-1 scale ${expectedScale}`,
          ).toBeGreaterThan(1.12);
          expect(inferredWinnerScale).toBeLessThan(1.145);

          for (let col = 0; col < 5; col++) {
            const cellLocal = landReelsGrid.cells[col]![1]!;
            const cxLocal = cellLocal.x + cellLocal.width / 2;
            const cxWorld =
              reelsWorld.a * cxLocal +
              reelsWorld.c * (cellLocal.y + cellLocal.height / 2) +
              reelsWorld.tx;
            const rawSymW = baseHigh1WorldW * inferredWinnerScale;
            const clippedSymW =
              Math.min(cxWorld + rawSymW / 2, openMaxX) -
              Math.max(cxWorld - rawSymW / 2, openMinX);
            const actualSym = bigSymbols[1 * 5 + col]!;
            expect(
              actualSym.name,
              `${tag} ${layoutName} big-win reel ${col + 1}: must count live high-1 symbol, not resting symbol`,
            ).toBe(`symbol:${high1.symbol.id}`);
            expect(
              actualSym.box.width,
              `${tag} ${layoutName} big-win reel ${col + 1}: winner width must match stage`,
            ).toBeCloseTo(clippedSymW, 1);

            const rawGlowW = rawSymW * glowPadFactor;
            const clippedGlowW =
              Math.min(cxWorld + rawGlowW / 2, openMaxX) -
              Math.max(cxWorld - rawGlowW / 2, openMinX);
            const actualGlow = bigGlows[col]!;
            expect(
              actualGlow.box.width,
              `${tag} ${layoutName} big-win reel ${col + 1}: glow width must match stage (outer & middle reels)`,
            ).toBeCloseTo(clippedGlowW, 1);
          }
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("counts fallback shape and name at live winner/loser scale with zero picture or glow when a shown symbol has no picture", async () => {
    const root = await mkdtemp(join(tmpdir(), "mechanaria-budget-nopicture-"));
    try {
      const input = join(root, "pictures");
      await samplePictures(input);
      const listPath = join(input, "pictures.json");
      const list = picturesSchema.parse(
        JSON.parse(await readFile(listPath, "utf8")),
      );
      await writeFile(
        listPath,
        JSON.stringify({ ...list, wins: { style: "symbols" } }),
      );
      const symbolsDir = join(root, "symbols");
      await makeGame(input, symbolsDir);

      const opened = await readGameFolder(symbolsDir);
      // No faint copy: without the sheet, a rolling frame would be the dearest of the round,
      // and this test reads the frame of the win.
      const reelSet = opened.game.frontend.children["reelSet"]!;
      if (!("settings" in reelSet)) throw new Error("no reel set settings");
      reelSet.settings = { ...reelSet.settings, trail: 0 };
      const imageInfo = await readGameImageInfo(symbolsDir, opened.manifest);
      const baseScene = scenesOf(opened)["pocket-table"]!;

      // Inspect big-win's landed grid so we know the exact losing symbols on rows 0 and 2.
      const bigRound = opened.rounds.get("big-win")!;
      const gridEvent = bigRound.events.find(
        (e) => e.payload.kind === "grid-revealed",
      );
      if (!gridEvent || gridEvent.payload.kind !== "grid-revealed") {
        throw new Error("Missing grid-revealed event in big-win");
      }
      const bigGrid = gridEvent.payload.columns;
      const loserSymbolId = bigGrid[0]![0]!;
      expect(loserSymbolId).not.toBe("high-1");

      const renameSymbolInScene = (
        doc: typeof baseScene.document,
        renames: Readonly<Record<string, string>>,
      ) => {
        let raw = JSON.stringify(doc);
        for (const [from, to] of Object.entries(renames)) {
          raw = raw.replaceAll(`"${from}"`, `"${to}"`);
        }
        return {
          ...readScene(JSON.parse(raw)),
          ...(baseScene.motion && { motion: baseScene.motion }),
          ...(baseScene.clips && { clips: baseScene.clips }),
        };
      };

      // Case 1: Only `high-1` (all 5 row-1 winners in big-win) has no picture.
      const winnerOnlyScene = renameSymbolInScene(baseScene.document, {
        "high-1": "unknown-picture-sym",
      });
      const winnerOnlyResult = await checkBudget({
        game: opened.game,
        scene: winnerOnlyScene,
        rounds: opened.rounds,
        math: opened.math,
        imageInfo,
      });
      expect(winnerOnlyResult.problems).toEqual([]);

      // Case 2: Both `high-1` (winners) and `loserSymbolId` (losers) have no picture.
      const bothMissingScene = renameSymbolInScene(baseScene.document, {
        "high-1": "unknown-picture-sym",
        [loserSymbolId]: "unknown-loser-sym",
      });
      const bothMissingResult = await checkBudget({
        game: opened.game,
        scene: bothMissingScene,
        rounds: opened.rounds,
        math: opened.math,
        imageInfo,
      });
      expect(bothMissingResult.problems).toEqual([]);

      let loserCountInBig = 0;
      for (let col = 0; col < 5; col++) {
        for (const row of [0, 2]) {
          if (bigGrid[col]![row] === loserSymbolId) loserCountInBig++;
        }
      }
      expect(loserCountInBig).toBeGreaterThan(0);

      for (const layoutName of ["landscape", "portrait"] as const) {
        const layout =
          layoutName === "portrait" && winnerOnlyScene.portrait
            ? winnerOnlyScene.portrait
            : winnerOnlyScene;
        const reelsWorld = layout.nodes.get("reel-cells")!.world;
        const scaleX = Math.hypot(reelsWorld.a, reelsWorld.b);
        const landGrid = restBoxes(winnerOnlyScene).get("reel-cells")!.grid;
        const cellWorldW = landGrid.cells[0]![0]!.width * scaleX;

        // Case 1: 5 pictureless winners -> 0 glows, 10 pictured losers, 5 shapes + 5 names at winner scale.
        const m1 = winnerOnlyResult.moments.find(
          (m) => m.layout === layoutName && m.moment === "big-win",
        )!;
        const glows1 = m1.layers.filter((l) =>
          l.name.startsWith("symbol-win-glow:"),
        );
        const pictures1 = m1.layers.filter((l) => l.kind === "symbol");
        const shapes1 = m1.layers.filter((l) =>
          l.name.startsWith("symbol-shape:"),
        );
        const texts1 = m1.layers.filter(
          (l) => l.name.startsWith("symbol-text:") && l.note === "high-1",
        );

        expect(
          glows1,
          `${layoutName}: pictureless winners must draw 0 symbol-win glows`,
        ).toHaveLength(0);
        expect(
          pictures1,
          `${layoutName}: only the 10 pictured losing cells may count as symbol pictures`,
        ).toHaveLength(10);
        expect(
          shapes1,
          `${layoutName}: all 5 pictureless winners must count their drawn fallback shape`,
        ).toHaveLength(5);
        expect(
          texts1,
          `${layoutName}: all 5 pictureless winners must count their drawn fallback name`,
        ).toHaveLength(5);

        for (const sh of shapes1) {
          const ratio = sh.box.width / (cellWorldW * 0.8);
          expect(
            ratio,
            `${layoutName}: pictureless winner shape must be at winner scale (> 1.12)`,
          ).toBeGreaterThan(1.12);
          expect(ratio).toBeLessThan(1.145);
        }
        for (const tx of texts1) {
          const ratio = tx.box.width / (cellWorldW * 0.66);
          expect(
            ratio,
            `${layoutName}: pictureless winner name must be at winner scale (> 1.12)`,
          ).toBeGreaterThan(1.12);
          expect(ratio).toBeLessThan(1.145);
        }

        // Case 2: pictureless losers also count fallback shape + name at their own size and 0 pictures.
        const m2 = bothMissingResult.moments.find(
          (m) => m.layout === layoutName && m.moment === "big-win",
        )!;
        const glows2 = m2.layers.filter((l) =>
          l.name.startsWith("symbol-win-glow:"),
        );
        const pictures2 = m2.layers.filter((l) => l.kind === "symbol");
        const shapes2 = m2.layers.filter((l) =>
          l.name.startsWith("symbol-shape:"),
        );
        const loserTexts2 = m2.layers.filter(
          (l) => l.name.startsWith("symbol-text:") && l.note === loserSymbolId,
        );
        expect(glows2).toHaveLength(0);
        expect(pictures2).toHaveLength(10 - loserCountInBig);
        expect(shapes2).toHaveLength(5 + loserCountInBig);
        expect(loserTexts2).toHaveLength(loserCountInBig);
        for (const tx of loserTexts2) {
          expect(
            tx.box.width / (cellWorldW * 0.66),
            `${layoutName}: pictureless loser name must be at its own size`,
          ).toBeCloseTo(1, 3);
        }
        const loserShapes2 = shapes2.filter(
          (sh) => sh.box.width / (cellWorldW * 0.8) < 1.01,
        );
        expect(loserShapes2).toHaveLength(loserCountInBig);
        for (const sh of loserShapes2) {
          expect(
            sh.box.width / (cellWorldW * 0.8),
            `${layoutName}: pictureless loser shape must be at its own size`,
          ).toBeCloseTo(1, 3);
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("counts the faint copy above each rolling symbol, and none at rest", async () => {
    const result = await checkBudget({
      game: sampleSix.game,
      scene: scenesOf(sampleSix)["pocket-table"]!,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
    });
    expect(result.problems).toEqual([]);
    for (const layoutName of ["landscape", "portrait"] as const) {
      const [rest, spin] = (["rest", "spin"] as const).map((moment) =>
        result.moments.find(
          (m) => m.layout === layoutName && m.moment === moment,
        )!,
      );
      const copies = (layers: NonNullable<typeof spin>["layers"]) =>
        layers.filter(({ name }) => name.startsWith("symbol-trail:"));
      expect(copies(rest!.layers)).toEqual([]);
      // Three rows and one coming or going, on five reels.
      expect(copies(spin!.layers).length).toBeGreaterThanOrEqual(15);
    }
  });

  it("counts the 4th visible symbol and taller smeared height during spin, tension-start, and tension-end", async () => {
    const scene = scenesOf(sampleSix)["pocket-table"]!;
    const result = await checkBudget({
      game: withBlur(sampleSix.game),
      scene,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
    });
    expect(result.problems).toEqual([]);
    for (const layoutName of ["landscape", "portrait"] as const) {
      const rest = result.moments.find(
        (m) => m.layout === layoutName && m.moment === "rest",
      )!;
      const spin = result.moments.find(
        (m) => m.layout === layoutName && m.moment === "spin",
      )!;
      const tensionStart = result.moments.find(
        (m) => m.layout === layoutName && m.moment === "tension-start",
      );
      const tensionEnd = result.moments.find(
        (m) => m.layout === layoutName && m.moment === "tension-end",
      );
      expect(
        tensionStart,
        `${layoutName} must report tension-start`,
      ).toBeDefined();
      expect(tensionEnd, `${layoutName} must report tension-end`).toBeDefined();

      // At rest, 3 rows x 5 columns = 15 sharp symbol layers.
      const restSharp = rest.layers.filter((l) => l.name.startsWith("symbol:"));
      expect(restSharp).toHaveLength(15);

      // In spin, reels in motion carry a 4th symbol in the opening AND blurred height,
      // so the worst moment has >= 20 smeared layers (4 rows x 5 cols) and higher cost than rest.
      const spinBlur = spin.layers.filter((l) =>
        l.name.startsWith("symbol-blur:"),
      );
      expect(
        spinBlur.length,
        `${layoutName} spin worst frame counts 4th symbol on moving reels`,
      ).toBeGreaterThanOrEqual(20);
      expect(spin.totalCost).toBeGreaterThan(rest.totalCost);

      // Tension start and tension end both have moving/cross-fading reels and taller smear.
      expect(
        tensionStart!.layers.filter((l) => l.name.startsWith("symbol-blur:"))
          .length,
        `${layoutName} tension-start counts blurred symbols on remaining moving reels`,
      ).toBeGreaterThanOrEqual(12);
      expect(
        tensionEnd!.layers.filter((l) => l.name.startsWith("symbol-blur:"))
          .length,
        `${layoutName} tension-end counts blurred symbols during tension exit`,
      ).toBeGreaterThanOrEqual(4);
    }
  });

  it("counts live particles with the motion player's own seeded rule at 1,216 ms and 1,312 ms of Sample Six big win", () => {
    const scene = scenesOf(sampleSix)["pocket-table"]!;
    const sumParticles = (elapsed: number) => {
      const report = measureMomentLayers({
        scene,
        layoutName: "landscape",
        lookId: undefined,
        imageInfo: sampleSixInfo,
        options: {
          skipEmptyStandIns: true,
          cropReelMask: true,
          restLimit: 4,
          peakLimit: 6,
          maxOverscale: 2.5,
        },
        moment: "big-win",
        activeMotionClips: [{ clipName: "particles-big", elapsed }],
        problems: new Set(),
        drawnSizes: new Map(),
      });
      return report.layers
        .filter((l) => l.kind === "particles")
        .reduce((sum, l) => {
          const match = /\(x(\d+)\)$/.exec(l.name);
          return sum + (match ? Number(match[1]) : 0);
        }, 0);
    };
    expect(sumParticles(1216), "live particles at 1,216 ms").toBe(70);
    expect(sumParticles(1312), "live particles at 1,312 ms").toBe(81);
  });

  it("counts blurred symbol pixels from row -2 through openHeadlessGame using the stage's own strip padding rows", async () => {
    const scene = scenesOf(sampleSix)["pocket-table"]!;
    const expectedPadding = reelStripPadding(scene);
    const headless = openHeadlessGame({
      game: withBlur(sampleSix.game),
      scenes: { [scene.id]: scene },
      post: () => Promise.resolve({ status: 200, body: {} }),
    });
    const reelEl = headless.stage.system.element({
      scene: scene.id,
      element: "reel-cells",
    });
    expect(
      reelEl.grid.stripPadding,
      "headless game passes stage's own reelStripPadding to the stand-in stage",
    ).toEqual({
      above: expectedPadding.above,
      below: expectedPadding.below,
      blurAbove: expectedPadding.blurAbove,
      blurBelow: expectedPadding.blurBelow,
    });
    const reel0Attached =
      headless.stage.snapshot().scenes[scene.id]?.elements["reel-cells"]
        ?.reels[0]?.attached ?? [];
    const cellH = scene.grid.opening.height / scene.grid.rows;
    const hasRowMinus2 = reel0Attached.some(
      (item) =>
        "center" in item && item.center.y < scene.grid.opening.y - cellH - 1e-3,
    );
    expect(
      hasRowMinus2,
      "symbols attaches row -2 on the headless stage for blurred overhang",
    ).toBe(true);
    headless.engine.stop();

    const result = await checkBudget({
      game: withBlur(sampleSix.game),
      scene,
      rounds: sampleSix.rounds,
      math: sampleSix.math,
      imageInfo: sampleSixInfo,
    });
    expect(result.problems).toEqual([]);
    for (const layoutName of ["landscape", "portrait"] as const) {
      const spin = result.moments.find(
        (m) => m.layout === layoutName && m.moment === "spin",
      )!;
      const blurLayers = spin.layers.filter((l) =>
        l.name.startsWith("symbol-blur:"),
      );
      // Three rows and a symbol on its way in are four. A fifth on one reel is row -2.
      const onOneReel = blurLayers.reduce(
        (counts, { box }) => counts.set(box.x, (counts.get(box.x) ?? 0) + 1),
        new Map<number, number>(),
      );
      expect(
        Math.max(...onOneReel.values()),
        `${layoutName} spin peak through headless game counts row -2 blurred layers`,
      ).toBeGreaterThanOrEqual(5);
    }
  });
});
