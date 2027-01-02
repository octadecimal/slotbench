import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { copyGame, shortStops } from "./game-folder.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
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

/** A copy of Pocket Lines with symbol wins, and nothing else that moves over the reels. */
async function clipWinners(root: string) {
  const folder = await copyGame(root, "pocket-lines");
  await shortStops(folder);
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as {
    frontend: {
      children: { winPresentation: { settings: Record<string, unknown> } };
      orchestrations: Record<string, unknown> & {
        winSparkle: {
          do: [{ then: [{ do: [{ then: { target: string }[] }] }] }];
        };
      };
    };
  };
  const { orchestrations } = game.frontend;
  game.frontend.children.winPresentation.settings["highlight.style"] =
    "symbols";
  // The winners keep their clip, without its stars.
  const each = orchestrations.winSparkle.do[0].then[0].do[0];
  each.then = each.then.filter(({ target }) => target === "reelSet");
  Reflect.deleteProperty(orchestrations, "winFlourish");
  Reflect.deleteProperty(orchestrations, "chimeOnFlourish");
  await writeFile(path, JSON.stringify(game, null, 2));
  return folder;
}

/**
 * How many lines of pixels between two neighboring cells look as at rest: the columns from
 * the middle of one to the middle of the next, or the rows. A symbol that reaches another
 * leaves none.
 */
async function freeBetween(
  rest: Buffer,
  now: Buffer,
  reel: number,
  row: number,
  beside: "right" | "below",
) {
  const raw = (picture: Buffer) =>
    sharp(picture).raw().toBuffer({ resolveWithObject: true });
  const [one, other] = await Promise.all([raw(rest), raw(now)]);
  const { width, height, channels } = one.info;
  const cell = { width: width / 5, height: height / 3 };
  const [along, across] =
    beside === "right"
      ? (["width", "height"] as const)
      : (["height", "width"] as const);
  const [first, second] = beside === "right" ? [reel, row] : [row, reel];
  let free = 0;
  const from = Math.round((first + 0.5) * cell[along]);
  for (let line = from; line < from + cell[along]; line++) {
    let isFree = true;
    // The middle of the cell, so that a neighbor at the side does not count.
    const start = Math.round((second + 0.2) * cell[across]);
    const end = Math.round((second + 0.8) * cell[across]);
    for (let at = start; at < end && isFree; at++) {
      const [x, y] = beside === "right" ? [line, at] : [at, line];
      const pixel = (y * width + x) * channels;
      for (let c = 0; c < channels; c++) {
        if (Math.abs(one.data[pixel + c]! - other.data[pixel + c]!) > 2) {
          isFree = false;
        }
      }
    }
    if (isFree) free += 1;
  }
  return free;
}

for (const [layout, viewport] of [
  ["landscape", { width: 1280, height: 720 }],
  ["portrait", { width: 390, height: 844 }],
] as const) {
  test(`neighboring winners that play a clip never touch, ${layout}`, async ({
    page,
  }) => {
    const folder = await clipWinners(temp);
    await page.setViewportSize(viewport);
    await page.clock.install();
    await listenToSpeakers(page);
    const dev = await openGame(page, folder, "win");
    try {
      const clip = await reelsOf(page);
      await holdTime(page);
      await drawLess(page);
      await startRound(page);
      const stops = async () =>
        (await soundsInOrder(page)).filter((id) => id === "reel-stop").length;
      for (let i = 0; i < 400 && (await stops()) < 5; i += 1) {
        await page.clock.runFor(10);
      }
      expect(await stops()).toBe(5);
      // The last knock is over.
      await page.clock.runFor(200);
      const frames: Buffer[] = [];
      for (let at = 0; at < 4000; at += 20) {
        await page.clock.runFor(20);
        frames.push(await page.screenshot({ clip }));
      }
      await page.clock.runFor(12_000);
      await expect(
        page.getByRole("button", { name: "Spin", exact: true }),
      ).toBeEnabled();
      const rest = await page.screenshot({ clip });
      // Four cherries win the top row and three the middle one, and all play their clip.
      for (const [reel, row, beside] of [
        [0, 0, "right"],
        [1, 0, "right"],
        [2, 0, "right"],
        [0, 1, "right"],
        [1, 1, "right"],
        [0, 0, "below"],
        [1, 0, "below"],
        [2, 0, "below"],
      ] as const) {
        const free = await Promise.all(
          frames.map((frame) => freeBetween(rest, frame, reel, row, beside)),
        );
        const pair = `cell ${String(reel)}/${String(row)} and ${beside}`;
        expect(Math.min(...free), pair).toBeGreaterThan(0);
        // The clip was seen: it took part of the room between them.
        const cell = beside === "right" ? clip.width / 5 : clip.height / 3;
        expect(Math.min(...free), pair).toBeLessThan(cell * 0.6);
      }
    } finally {
      await dev.close();
    }
  });
}
