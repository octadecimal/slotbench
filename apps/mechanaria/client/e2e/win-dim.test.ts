import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { copyGame, shortStops } from "./game-folder.ts";
import { drawLess, holdTime, startRound } from "./time.ts";
import {
  middleOf,
  openGame,
  reelsOf,
  stillScene,
  temp,
  useDimGames,
  winGame,
  type Round,
} from "./dim-game.ts";

// The pixels between the symbols, open reels and corners of a dimmed win.
useDimGames();

/** The most that any channel of a pixel between the symbols differs from `rest`. */
async function changedBetween(rest: Buffer, now: Buffer) {
  const raw = (picture: Buffer) =>
    sharp(picture).raw().toBuffer({ resolveWithObject: true });
  const [one, other] = await Promise.all([raw(rest), raw(now)]);
  const { width, height, channels } = one.info;
  // The middle of each cell holds its symbol, its shadow and its glow. `at` is a share
  // of the reels' width or height.
  const holds = (at: number, cells: number) =>
    Math.abs(((at * cells) % 1) - 0.5) < 0.4;
  let largest = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (holds((x + 0.5) / width, 5) && holds((y + 0.5) / height, 3)) continue;
      const at = (y * width + x) * channels;
      for (let c = 0; c < channels; c++) {
        largest = Math.max(
          largest,
          Math.abs(one.data[at + c]! - other.data[at + c]!),
        );
      }
    }
  }
  return largest;
}

for (const [layout, viewport, rows] of [
  ["landscape", { width: 1280, height: 720 }, 1],
  ["portrait", { width: 390, height: 844 }, 1],
  ["portrait with taller rows", { width: 390, height: 844 }, 1.25],
] as const) {
  for (const look of ["dim", "sheet"] as const) {
    const expected = look === "dim" ? "changes no pixel" : "darkens pixels";
    test(`a ${look} win ${expected} between the symbols, ${layout}`, async ({
      page,
    }) => {
      const folder = await winGame(temp, look === "dim", true);
      await stillScene(folder, rows);
      await page.setViewportSize(viewport);
      await page.clock.install();
      const dev = await openGame(page, folder, "two-lines");
      try {
        const clip = await reelsOf(page);
        await holdTime(page);
        await startRound(page);
        // By now every reel has settled.
        await page.clock.runFor(1000);
        const frames = [await page.screenshot({ clip })];
        for (let at = 1020; at <= 4600; at += 20) {
          await page.clock.runFor(20);
          frames.push(await page.screenshot({ clip }));
        }
        // The last frame is at rest again.
        const rest = frames.at(-1)!;
        let largest = 0;
        for (const frame of frames) {
          largest = Math.max(largest, await changedBetween(rest, frame));
        }
        // The sheet proves that the comparison sees a dark box where there is one.
        if (look === "dim") {
          expect(largest).toBe(0);
          // While both lines stand, a symbol that lost has half its brightness.
          const [full, dimmed] = await Promise.all(
            [rest, frames[(2800 - 1000) / 20]!].map((picture) =>
              middleOf(picture, 3, 1),
            ),
          );
          for (const [i, value] of full!.entries()) {
            expect(Math.abs(dimmed![i]! - value / 2)).toBeLessThanOrEqual(2);
          }
        } else expect(largest).toBeGreaterThan(20);
      } finally {
        await dev.close();
      }
    });
  }
}

type Edge = "reel-frame" | "reel-overlay" | "reel-mask";

/**
 * A copy of Opening Six that dims, with symbols that nearly fill their cells, nothing that
 * sways or flies, and of the frame, overlay and mask picture only what `edge` names.
 */
async function openingGame(root: string, edge: Edge | undefined) {
  const folder = await copyGame(root, "opening-six");
  await shortStops(folder);
  const scenePath = join(folder, "scene/scene.json");
  const scene = JSON.parse(await readFile(scenePath, "utf8")) as {
    symbols: { scale: number }[];
    grid: { maskId?: string };
    layouts: Record<
      string,
      { placements: Record<string, { visible?: boolean; opacity?: number }> }
    >;
  };
  for (const symbol of scene.symbols) symbol.scale = 1.3;
  if (edge !== "reel-mask") delete scene.grid.maskId;
  for (const { placements } of Object.values(scene.layouts)) {
    for (const id of [
      "reel-frame",
      "reel-overlay",
      "piece-plant",
      "piece-gardener",
    ]) {
      const placement = placements[id];
      if (!placement) continue;
      if (id !== edge) placement.visible = false;
      // Nearly clear: it still stands there, and hides nothing that is drawn past the opening.
      else placement.opacity = 0.02;
    }
  }
  await writeFile(scenePath, JSON.stringify(scene));
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as {
    frontend: {
      children: { winPresentation: { settings: Record<string, unknown> } };
      orchestrations: Record<string, unknown>;
    };
  };
  for (const name of Object.keys(game.frontend.orchestrations)) {
    if (/particles|logo|figure|Feature/i.test(name)) {
      Reflect.deleteProperty(game.frontend.orchestrations, name);
    }
  }
  Object.assign(game.frontend.children.winPresentation.settings, {
    "highlight.style": "symbols",
    "highlight.dim": 0.5,
    "highlight.grow": 0.14,
    "highlight.easeMs": 200,
  });
  await writeFile(path, JSON.stringify(game, null, 2));

  // The big win again, won by the four corners alone: its three open reels lose.
  const rounds = join(folder, "math/rounds");
  const round = JSON.parse(
    await readFile(join(rounds, "big-win.json"), "utf8"),
  ) as Round;
  for (const { payload } of round.events) {
    const first = payload.candidates?.[0];
    if (first) {
      payload.candidates = payload.candidates!.map((candidate, i) => ({
        ...candidate,
        positions: [
          [0, 0],
          [4, 0],
          [0, 2],
          [4, 2],
        ].slice(i % 2, (i % 2) + 3) as [number, number][],
      }));
    }
  }
  await writeFile(join(rounds, "corners.json"), JSON.stringify(round));
  return folder;
}

/** The most red in a narrow band down the middle of a reel, inside its picture. */
async function brightestOf(picture: Buffer, reel: number) {
  const { width, height } = await sharp(picture).metadata();
  const band = await sharp(picture)
    .extract({
      left: Math.round(((reel + 0.45) / 5) * width),
      top: Math.round(height / 6),
      width: Math.round(width / 50),
      height: Math.round((height * 2) / 3),
    })
    .png()
    .toBuffer();
  return (await sharp(band).stats()).channels[0]!.max;
}

/** Every 200 ms of a round, and what stands when it is over. */
async function framesOf(
  page: Page,
  folder: string,
  name: string,
  margin: number,
) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.install();
  const dev = await openGame(page, folder, name);
  try {
    const opening = await reelsOf(page);
    const clip = {
      x: opening.x - margin,
      y: opening.y - margin,
      width: opening.width + 2 * margin,
      height: opening.height + 2 * margin,
    };
    await holdTime(page);
    await drawLess(page);
    await startRound(page);
    const frames: Buffer[] = [];
    for (let at = 200; at <= 12_000; at += 200) {
      await page.clock.runFor(200);
      frames.push(await page.screenshot({ clip }));
    }
    return { frames, rest: await page.screenshot({ clip }) };
  } finally {
    await dev.close();
  }
}

for (const [name, reels, dims] of [
  ["one-open", [1], false],
  ["two-open", [2, 3], false],
  ["big-win", [1, 2, 3], false],
  ["corners", [1, 2, 3], true],
] as const) {
  const what = dims ? "dims as a whole" : "keeps bright";
  test(`a win ${what} the ${String(reels.length)} open reels of ${name}`, async ({
    page,
  }) => {
    const folder = await openingGame(temp, undefined);
    const { frames, rest } = await framesOf(page, folder, name, 0);
    // The frames with the win on them: the last reel, which is closed, has changed.
    // Only once the reels are at rest, after 2.4 s: a symbol that passes darkens a cell too.
    const shares = await Promise.all(
      frames.slice(12).map(async (frame) => {
        const closed =
          (await middleOf(frame, 4, 1))[0]! / (await middleOf(rest, 4, 1))[0]!;
        /** The share of its brightness that the brightest of an open reel still has. */
        const share = async (reel: number) =>
          (await brightestOf(frame, reel)) / (await brightestOf(rest, reel));
        return {
          closed,
          open: await Promise.all(reels.map(share)),
        };
      }),
    );
    const won = shares.filter(({ closed }) => closed < 0.6);
    expect(won.length, "frames with a dimmed symbol").toBeGreaterThan(2);
    for (const [i] of reels.entries()) {
      const darkest = Math.min(...won.map(({ open }) => open[i]!));
      if (dims) expect(darkest).toBeCloseTo(0.5, 1);
      else expect(darkest).toBeGreaterThan(0.93);
    }
  });
}

for (const edge of [
  undefined,
  "reel-frame",
  "reel-overlay",
  "reel-mask",
] as const) {
  const where = edge
    ? `stays inside the opening with a ${edge}`
    : "is drawn past the opening where nothing frames it";
  test(`a winner in a corner ${where}`, async ({ page }) => {
    const folder = await openingGame(temp, edge);
    const margin = 10;
    const { frames, rest } = await framesOf(page, folder, "corners", margin);
    const raw = (picture: Buffer) =>
      sharp(picture).raw().toBuffer({ resolveWithObject: true });
    const { data: still, info } = await raw(rest);
    // A glow only lightens and may reach past. The symbol's own dark rim is its solid part,
    // so the most that a pixel just outside the opening darkens tells where that is.
    let outside = 0;
    for (const frame of frames.slice(15)) {
      const { data } = await raw(frame);
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          const isOut =
            x < margin - 1 ||
            x > info.width - margin ||
            y < margin - 1 ||
            y > info.height - margin;
          const at = (y * info.width + x) * info.channels;
          const far = isOut ? still[at]! - data[at]! : 0;
          outside = Math.max(outside, far);
        }
      }
    }
    if (edge) expect(outside).toBeLessThan(15);
    else expect(outside).toBeGreaterThan(30);
  });
}
