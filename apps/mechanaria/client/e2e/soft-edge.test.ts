import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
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

/**
 * A still copy of Sample Six without a frame, with settings of its own for the roll. The
 * reels stop together, unless the round is to show Anticipation.
 */
async function softGame(name: string, edgeFade: number, anticipates: boolean) {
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
    // A lift that still shows above the opening while the reel gets to its speed.
    pullDistance: 0.6,
    pullMs: 300,
    bounce: 0.3,
    springMs: 300,
    minSpinMs: 2000,
    // Four cells between two stops, which a reel that is held back needs.
    stagger: anticipates ? 286 : 0,
    tensionCount: anticipates ? 3 : 0,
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

/** What the graphics are asked to make, by name, since the count was cleared. */
declare global {
  interface Window {
    __made?: Record<string, number>;
  }
}

const making = [
  "createProgram",
  "createTexture",
  "createBuffer",
  "createVertexArray",
] as const;

function countWhatIsMade(names: typeof making) {
  const made: Record<string, number> = (window.__made = {});
  for (const name of names) {
    const real = Reflect.get(WebGL2RenderingContext.prototype, name) as (
      ...args: unknown[]
    ) => unknown;
    Reflect.set(
      WebGL2RenderingContext.prototype,
      name,
      function (this: WebGL2RenderingContext, ...args: unknown[]) {
        made[name] = (made[name] ?? 0) + 1;
        return real.apply(this, args);
      },
    );
  }
}

/** Something that happens to a round, before the picture with this number. */
interface Interruption {
  readonly frame: number;
  readonly act: (page: Page) => Promise<unknown>;
}

/** One round of a game, a picture every `frameMs`, from rest to rest. */
async function play(
  page: Page,
  folder: string,
  { round = "loss", interruption = undefined as Interruption | undefined } = {},
) {
  await page.clock.install({ time: 0 });
  await page.addInitScript(countWhatIsMade, making);
  const dev = await openGame(page, folder, round);
  // The same moment in both games, so that their pictures can be laid side by side.
  await page.clock.pauseAt(120_000);
  let at = await around(page);
  const shot = () => page.screenshot({ clip: at.clip });
  const rest = await shot();
  await page.evaluate(() => {
    for (const name of Object.keys(window.__made!)) delete window.__made![name];
  });
  await startRound(page);
  const frames: Buffer[] = [];
  // Long past the landing and its bounce.
  for (let i = 0; i < 80; i++) {
    if (i === interruption?.frame) {
      await interruption.act(page);
      at = await around(page);
    }
    await page.clock.runFor(frameMs);
    frames.push(await shot());
  }
  await page.clock.runFor(4000);
  // A rotation or a reload moves the reels on the page.
  const landed = await page.screenshot({ clip: (await around(page)).clip });
  const made = await page.evaluate(() => ({ ...window.__made }));
  await dev.close();
  await stopServer();
  return { at, rest, frames, landed, made };
}

/** Plays the same round in a game without the soft edge, and in one with it. */
async function both(
  browser: Browser,
  viewport: { width: number; height: number },
  options?: Parameters<typeof play>[2],
) {
  const run = async (name: string, edgeFade: number) => {
    const folder = await softGame(
      name,
      edgeFade,
      options?.round === "tension-miss",
    );
    const context = await browser.newContext({ viewport });
    const played = await play(await context.newPage(), folder, options);
    await context.close();
    return played;
  };
  return { hard: await run("hard", 0), soft: await run("soft", zone) };
}

for (const [layout, viewport] of [
  ["landscape", { width: 800, height: 450 }],
  ["portrait with rows of another height", { width: 450, height: 800 }],
] as const) {
  test(`a soft edge fades a moving reel and nothing at rest, in ${layout}`, async ({
    browser,
  }) => {
    const { hard, soft } = await both(browser, viewport);
    const { at } = soft;
    const { row, clip } = at;
    expect(soft.frames.length).toBe(hard.frames.length);
    const all = (one: Buffer, other: Buffer) =>
      same(one, other, at, 0, clip.height);
    // A round makes nothing for the soft edge.
    expect(soft.made["createProgram"] ?? 0).toBe(0);
    for (const name of making) {
      expect(soft.made[name] ?? 0, name).toBeLessThanOrEqual(
        hard.made[name] ?? 0,
      );
    }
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

const press = (page: Page) => page.keyboard.press("Space");

const interruptions: readonly (readonly [string, string, Interruption])[] = [
  ["a press during the start", "loss", { frame: 2, act: press }],
  ["a press during the landing", "loss", { frame: 41, act: press }],
  ["a press during Anticipation", "tension-miss", { frame: 48, act: press }],
  [
    "a rotation in the middle of a roll",
    "loss",
    {
      frame: 20,
      act: async (page) => {
        await page.setViewportSize({ width: 450, height: 800 });
        // One picture, in which the game takes the new layout.
        await page.clock.runFor(frameMs);
      },
    },
  ],
  [
    "a reload in the middle of a roll",
    "loss",
    {
      frame: 20,
      act: async (page) => {
        await page.reload();
        await page.clock.runFor(8000);
        await expect(
          page.getByRole("button", { name: "Spin", exact: true }),
        ).toBeEnabled();
      },
    },
  ],
  [
    "lost graphics in the middle of a roll",
    "loss",
    {
      frame: 20,
      act: async (page) => {
        const lost = await page
          .locator("canvas")
          .first()
          .evaluateHandle((canvas: HTMLCanvasElement) => {
            const extension = canvas
              .getContext("webgl2")
              ?.getExtension("WEBGL_lose_context");
            if (!extension) throw new Error("No graphics to lose.");
            return extension;
          });
        await lost.evaluate((extension) => extension.loseContext());
        await page.clock.runFor(200);
        await lost.evaluate((extension) => extension.restoreContext());
        await page.clock.runFor(200);
      },
    },
  ],
];

for (const [name, round, interruption] of interruptions) {
  test(`after ${name}, every symbol at rest is whole`, async ({ browser }) => {
    const { hard, soft } = await both(
      browser,
      { width: 800, height: 450 },
      { round, interruption },
    );
    const [one, two] = await Promise.all([
      pixels(soft.landed),
      pixels(hard.landed),
    ]);
    expect(one.equals(two)).toBe(true);
    if (!name.startsWith("a rotation")) return;
    // From the first picture after it, the zone is that of the new rows.
    const { at } = soft;
    const band = Math.ceil(zone * at.row) + 2;
    for (let i = interruption.frame; i < interruption.frame + 10; i++) {
      const frame = soft.frames[i]!;
      expect(
        await same(
          frame,
          hard.frames[i]!,
          at,
          at.row + band,
          at.clip.height - at.row - band,
        ),
        `frame ${i}`,
      ).toBe(true);
      expect(await sameOutside(frame, soft.landed, at), `frame ${i}`).toBe(
        true,
      );
    }
  });
}
