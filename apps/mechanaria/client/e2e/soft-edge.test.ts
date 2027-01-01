import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import {
  openGame,
  reelsOf,
  stillScene,
  stopServer,
  temp,
  useDimGames,
  winGame,
} from "./dim-game.ts";
import { startRound } from "./time.ts";

useDimGames();

const zone = 0.4;

/** A still copy of Sample Six without a frame, with settings of its own for the roll. */
async function softGame(name: string, edgeFade: number) {
  const root = join(temp, name);
  await mkdir(root);
  const folder = await winGame(root, false, true);
  await stillScene(folder, 1.2);
  const scenePath = join(folder, "scene/scene.json");
  const scene = JSON.parse(await readFile(scenePath, "utf8")) as {
    symbols: { scale: number }[];
  };
  for (const symbol of scene.symbols) symbol.scale = 0.9;
  await writeFile(scenePath, JSON.stringify(scene));
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as {
    frontend: {
      children: { reelSet: { settings: Record<string, unknown> } };
    };
  };
  Object.assign(game.frontend.children.reelSet.settings, {
    edgeFade,
    pullDistance: 0.3,
    pullMs: 300,
    bounce: 0.3,
    springMs: 300,
    minSpinMs: 2000,
    stagger: 0,
  });
  await writeFile(path, JSON.stringify(game));
  return folder;
}

/** The reels' opening with a row above and below it, and that row's height. */
async function around(page: Page) {
  const { x, y, width, height } = await reelsOf(page);
  const row = Math.floor(height / 3);
  return {
    row,
    clip: { x, y: y - row, width, height: height + 2 * row },
  };
}

type Around = Awaited<ReturnType<typeof around>>;

const pixels = (picture: Buffer) => sharp(picture).raw().toBuffer();

/** Whether two pictures are the same between two heights. */
async function same(
  one: Buffer,
  other: Buffer,
  { clip }: Around,
  from: number,
  to: number,
) {
  const [first, second] = await Promise.all([pixels(one), pixels(other)]);
  const line = first.length / clip.height;
  return first
    .subarray(from * line, to * line)
    .equals(second.subarray(from * line, to * line));
}

/** Nothing above or below the opening differs. */
const sameOutside = async (one: Buffer, other: Buffer, at: Around) =>
  (await same(one, other, at, 0, at.row - 1)) &&
  (await same(one, other, at, at.clip.height - at.row + 1, at.clip.height));

const frameMs = 50;

/** One round of a game, a picture every `frameMs`, from rest to rest. */
async function play(page: Page, folder: string) {
  await page.clock.install({ time: 0 });
  const dev = await openGame(page, folder, "loss");
  // The same moment in both games, so that their pictures can be laid side by side.
  await page.clock.pauseAt(120_000);
  const at = await around(page);
  const shot = () => page.screenshot({ clip: at.clip });
  const rest = await shot();
  await startRound(page);
  const frames: Buffer[] = [];
  // Long past the landing and its bounce.
  for (let i = 0; i < 80; i++) {
    await page.clock.runFor(frameMs);
    frames.push(await shot());
  }
  await page.clock.runFor(1000);
  const landed = await shot();
  await dev.close();
  await stopServer();
  return { at, rest, frames, landed };
}

for (const [layout, viewport] of [
  ["landscape", { width: 800, height: 450 }],
  ["portrait with rows of another height", { width: 450, height: 800 }],
] as const) {
  test(`a soft edge fades a moving reel and nothing at rest, in ${layout}`, async ({
    browser,
  }) => {
    const run = async (name: string, edgeFade: number) => {
      const folder = await softGame(name, edgeFade);
      const context = await browser.newContext({ viewport });
      const played = await play(await context.newPage(), folder);
      await context.close();
      return played;
    };
    const hard = await run("hard", 0);
    const soft = await run("soft", zone);
    const { at } = soft;
    const { row, clip } = at;
    expect(soft.frames.length).toBe(hard.frames.length);
    const all = (one: Buffer, other: Buffer) =>
      same(one, other, at, 0, clip.height);
    // At rest every symbol is whole.
    expect(await all(soft.rest, hard.rest)).toBe(true);
    expect(await all(soft.landed, hard.landed)).toBe(true);

    // The reels stand for 2000 ms, so this far from the start and from the landing
    // the zone is as deep as it may be.
    const running = soft.frames.map((_, i) => i).slice(12, 32);
    const band = Math.ceil(zone * row) + 2;
    let faded = 0;
    for (const i of running) {
      const [one, two] = [soft.frames[i]!, hard.frames[i]!];
      // Nothing of a running reel shows outside the opening.
      expect(await sameOutside(one, soft.rest, at), `frame ${i}`).toBe(true);
      // Between the two zones, the soft edge changes nothing.
      expect(
        await same(one, two, at, row + band, clip.height - row - band),
        `frame ${i}`,
      ).toBe(true);
      if (!(await all(one, two))) faded++;
    }
    expect(faded).toBeGreaterThan(running.length / 2);

    // In the pull-back the top symbols move up past the opening, and stay whole.
    const early = await Promise.all(
      soft.frames.slice(0, 5).map((frame) => sameOutside(frame, soft.rest, at)),
    );
    expect(early).toContain(false);
    // So do the landed ones as they swing about their place.
    const late = await Promise.all(
      soft.frames
        .slice(36, 56)
        .map((frame) => sameOutside(frame, soft.landed, at)),
    );
    expect(late).toContain(false);
  });
}
