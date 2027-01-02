import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import sharp from "sharp";
import type {} from "../src/speed-probe.ts";
import { reelsOf, stillScene, useDimGames, winGame } from "./dim-game.ts";
import {
  ask,
  clearCount,
  count,
  folderFor,
  making,
  opened,
  pass,
  setReels,
  toRest,
} from "./roll.test-support.ts";

useDimGames();

// Small windows: CI draws every picture without a graphics card, and each pixel of
// the page is three and a half of the screen.
const layouts = {
  landscape: { width: 480, height: 270 },
  portrait: { width: 270, height: 480 },
};
const sharpness = 3.5;

/** One strong color for each symbol, none of which the scene behind them has. */
const colors = {
  "low-1": [255, 0, 255],
  "low-2": [0, 255, 255],
  "low-3": [255, 255, 0],
  "high-1": [255, 0, 0],
  "high-2": [0, 255, 0],
  top: [0, 0, 255],
} as const;

/** How dark `rollTint` #808080 makes a color. */
const half = 0x80 / 0xff;

/** Makes each symbol's picture a solid square of its color, with room around it. */
async function squares(folder: string) {
  for (const [id, [r, g, b]] of Object.entries(colors)) {
    await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 4,
        background: { r, g, b, alpha: 1 },
      },
    })
      .extend({
        top: 16,
        bottom: 16,
        left: 16,
        right: 16,
        background: { r, g, b, alpha: 0 },
      })
      .png()
      .toFile(join(folder, `assets/images/pictures/${id}.png`));
    // No shadow: the ground is then all there is around a square.
    const shadow = join(folder, `assets/images/symbol-shadow-${id}.png`);
    const { width, height } = await sharp(shadow).metadata();
    await writeFile(
      shadow,
      await sharp({
        create: {
          width,
          height,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .png()
        .toBuffer(),
    );
  }
}

async function game(name: string, trail: number, rollTint: string) {
  const folder = await winGame(await folderFor(name), false, true);
  await stillScene(folder);
  await squares(folder);
  await setReels(folder, {
    trail,
    rollTint,
    // Two reels have long landed while the third still rolls.
    minSpinMs: 1200,
    stagger: 286,
    tensionCount: 0,
    pullDistance: 0,
    pullMs: 0,
    bounce: 0.3,
    springMs: 170,
  });
  return folder;
}

interface Picture {
  readonly data: Buffer;
  readonly width: number;
  readonly height: number;
  readonly channels: number;
}

/**
 * A busy machine draws slowly, and the stage then draws less sharply. Both games have to
 * be drawn alike.
 */
async function holdSharpness(page: Page) {
  await page.waitForFunction(() => window.__mechanariaSpeedProbe !== undefined);
  await page.evaluate(() =>
    window.__mechanariaSpeedProbe!.setSharpnessLocked(true),
  );
  await page.clock.runFor(32);
}

/** The reels' opening, in the screen's own pixels. */
async function shoot(page: Page): Promise<Picture> {
  const { data, info } = await sharp(
    await page.screenshot({ clip: await reelsOf(page) }),
  )
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, ...info };
}

/** One round: at rest, with every reel rolling, with two landed, and with all. */
async function play(
  browser: Browser,
  viewport: { width: number; height: number },
  folder: string,
) {
  const { page, close } = await opened(browser, viewport, folder, "loss", {
    deviceScaleFactor: sharpness,
    query: "?speed-probe",
  });
  await holdSharpness(page);
  const rest = await shoot(page);
  await clearCount(page);
  await ask(page);
  await pass(page, 600);
  const rolling = await shoot(page);
  await pass(page, 1100);
  const last = await shoot(page);
  await toRest(page);
  const landed = await shoot(page);
  const made = await count(page);
  await close();
  return { rest, rolling, last, landed, made };
}

const at = (one: Picture, x: number, y: number) => {
  const start = (y * one.width + x) * one.channels;
  return [one.data[start]!, one.data[start + 1]!, one.data[start + 2]!];
};

const near = (one: readonly number[], other: readonly number[], by = 2) =>
  one.every((value, i) => Math.abs(value - other[i]!) <= by);

/** Whether this is the solid inside of a symbol's square. */
const solid = (color: readonly number[]) =>
  Object.values(colors).some((other) => near(color, other));

/** Every place where two pictures differ by more than a rounding step. */
function differences(one: Picture, other: Picture, from = 0, to = one.width) {
  const places: [number, number][] = [];
  for (let y = 0; y < one.height; y++) {
    for (let x = from; x < to; x++) {
      if (!near(at(one, x, y), at(other, x, y), 1)) places.push([x, y]);
    }
  }
  return places;
}

for (const [layout, viewport] of Object.entries(layouts)) {
  test(`a rolling symbol has one faint copy above it and stays as it is, in ${layout}`, async ({
    browser,
  }) => {
    const plain = await play(
      browser,
      viewport,
      await game("plain", 0, "#ffffff"),
    );
    const copy = await play(
      browser,
      viewport,
      await game("copy", 0.32, "#ffffff"),
    );
    // At rest and once landed there is none.
    expect(differences(plain.rest, copy.rest)).toEqual([]);
    expect(differences(plain.landed, copy.landed)).toEqual([]);

    const changed = differences(plain.rolling, copy.rolling);
    expect(changed.length).toBeGreaterThan(100);
    // No solid pixel of a symbol differs.
    expect(changed.filter(([x, y]) => solid(at(plain.rolling, x, y)))).toEqual(
      [],
    );
    // What differs lies where a symbol below it would reach, 0.187 of a row up.
    const up = Math.round((0.187 * plain.rolling.height) / 3);
    const slack = 3;
    const belowASymbol = (x: number, y: number) => {
      for (let dy = -slack; dy <= slack; dy++) {
        for (let dx = -slack; dx <= slack; dx++) {
          const [px, py] = [x + dx, y + up + dy];
          // Under the opening nothing shows: such a symbol cannot be asked for.
          if (py >= plain.rolling.height) return true;
          if (px < 0 || px >= plain.rolling.width || py < 0) continue;
          if (solid(at(plain.rolling, px, py))) return true;
        }
      }
      return false;
    };
    expect(changed.filter(([x, y]) => !belowASymbol(x, y))).toEqual([]);

    // It is made of what the game has loaded.
    for (const name of making) {
      expect(copy.made[name] ?? 0, name).toBeLessThanOrEqual(
        plain.made[name] ?? 0,
      );
    }
  });
}

test("a rolling symbol has the color of the roll, and a landed one and the ground do not", async ({
  browser,
}) => {
  const viewport = layouts.landscape;
  const plain = await play(
    browser,
    viewport,
    await game("plain", 0, "#ffffff"),
  );
  const tinted = await play(
    browser,
    viewport,
    await game("tinted", 0, "#808080"),
  );
  expect(differences(plain.rest, tinted.rest)).toEqual([]);
  expect(differences(plain.landed, tinted.landed)).toEqual([]);

  const reel = Math.floor(plain.rolling.width / 5);
  // The last reel rolls: its solid pixels are darker, and the ground is as it was.
  let darker = 0;
  for (const [x, y] of differences(plain.last, tinted.last)) {
    const color = at(plain.last, x, y);
    if (!solid(color)) continue;
    expect(
      near(
        at(tinted.last, x, y),
        color.map((value) => value * half),
        3,
      ),
    ).toBe(true);
    darker++;
  }
  expect(darker).toBeGreaterThan(100);
  expect(
    differences(plain.last, tinted.last, 4 * reel).filter(([x, y]) => {
      // Away from every square's edge, only ground is left.
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const [px, py] = [x + dx, y + dy];
          if (px < 0 || px >= plain.last.width) continue;
          if (py < 0 || py >= plain.last.height) return false;
          if (solid(at(plain.last, px, py))) return false;
        }
      }
      return true;
    }),
  ).toEqual([]);
  // The first two reels have landed by then, in their full color.
  expect(differences(plain.last, tinted.last, 0, 2 * reel - 4)).toEqual([]);

  for (const name of making) {
    expect(tinted.made[name] ?? 0, name).toBeLessThanOrEqual(
      plain.made[name] ?? 0,
    );
  }
});

/** The reels' opening with the row above and below it, as one round goes. */
async function outside(
  browser: Browser,
  viewport: { width: number; height: number },
  folder: string,
) {
  const { page, close } = await opened(browser, viewport, folder, "loss", {
    deviceScaleFactor: sharpness,
    query: "?speed-probe",
  });
  await holdSharpness(page);
  const reels = await reelsOf(page);
  const row = Math.min(Math.floor(reels.height / 3), reels.y);
  const clip = { ...reels, y: reels.y - row, height: reels.height + 2 * row };
  const shots: Buffer[] = [];
  await ask(page);
  // Every picture from the lift to after the stop.
  for (let i = 0; i < 100; i++) {
    shots.push(
      await sharp(await page.screenshot({ clip }))
        .raw()
        .toBuffer(),
    );
    await page.clock.runFor(16);
  }
  await close();
  return { shots, share: row / clip.height };
}

for (const [layout, viewport] of Object.entries(layouts)) {
  test(`at a soft edge nothing of the copy shows outside the opening, in ${layout}`, async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const soft = async (name: string, trail: number) => {
      const folder = await game(name, trail, "#ffffff");
      await setReels(folder, {
        edgeFade: 0.4,
        pullDistance: 0.3,
        pullMs: 300,
        stagger: 0,
      });
      return outside(browser, viewport, folder);
    };
    const plain = await soft("plain", 0);
    const copy = await soft("copy", 0.32);
    let inside = 0;
    for (const [i, one] of plain.shots.entries()) {
      const other = copy.shots[i]!;
      const band = Math.floor(one.length * plain.share * 0.97);
      expect(
        one.subarray(0, band).equals(other.subarray(0, band)),
        `above, picture ${i}`,
      ).toBe(true);
      expect(
        one.subarray(-band).equals(other.subarray(-band)),
        `below, picture ${i}`,
      ).toBe(true);
      if (!one.equals(other)) inside++;
    }
    // The copy is there to be seen between the two.
    expect(inside).toBeGreaterThan(20);
  });
}
