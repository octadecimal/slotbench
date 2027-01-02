// What the browser tests of a roll share: a game of their own, time in jumps, and a
// count of what the graphics are asked to make.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Browser, type Page } from "@playwright/test";
import { openGame, stopServer, temp, watch } from "./dim-game.ts";
import { startRound } from "./time.ts";

type Settings = Record<string, unknown>;

interface Document {
  frontend: {
    children: {
      reelSet: { settings?: Settings };
      winPresentation: { settings: Settings };
    };
    orchestrations: Record<string, unknown>;
  };
}

export async function editGame(folder: string, edit: (game: Document) => void) {
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as Document;
  edit(game);
  await writeFile(path, JSON.stringify(game));
}

export const setReels = (folder: string, settings: Settings) =>
  editGame(folder, (game) => {
    const { reelSet } = game.frontend.children;
    reelSet.settings = { ...reelSet.settings, ...settings };
  });

/** A folder of its own for a game of one test. */
export async function folderFor(name: string) {
  const root = join(temp, name);
  await mkdir(root);
  return root;
}

/** What the graphics are asked to make, by name, since the count was cleared. */
declare global {
  interface Window {
    __made?: Record<string, number>;
  }
}

export const making = [
  "createProgram",
  "createTexture",
  "createBuffer",
  "createVertexArray",
] as const;

/** What it is asked to make, and what it is asked to let go of again. */
export const counted = [
  ...making,
  "deleteBuffer",
  "deleteVertexArray",
] as const;

export function countWhatIsMade(names: typeof counted) {
  const made: Record<string, number> = (window.__made = {});
  // Pixi lets go of some things more than once: each counts once.
  const alive = new Set<unknown>();
  for (const name of names) {
    const real = Reflect.get(WebGL2RenderingContext.prototype, name) as (
      ...args: unknown[]
    ) => unknown;
    Reflect.set(
      WebGL2RenderingContext.prototype,
      name,
      function (this: WebGL2RenderingContext, ...args: unknown[]) {
        const result = real.apply(this, args);
        const making = name.startsWith("create");
        if (making) alive.add(result);
        if (making || alive.delete(args[0])) made[name] = (made[name] ?? 0) + 1;
        return result;
      },
    );
  }
}

export const clearCount = (page: Page) =>
  page.evaluate(() => {
    for (const name of Object.keys(window.__made!)) delete window.__made![name];
  });

export const count = (page: Page) =>
  page.evaluate(() => ({ ...window.__made }));

/** Opens a game on a page of its own, at the same moment in every game. */
export async function opened(
  browser: Browser,
  viewport: { width: number; height: number },
  folder: string,
  round: string,
  { deviceScaleFactor = 1, query = "" } = {},
) {
  const context = await browser.newContext({ viewport, deviceScaleFactor });
  const page = await context.newPage();
  watch(page);
  await page.clock.install({ time: 0 });
  await page.addInitScript(countWhatIsMade, counted);
  const dev = await openGame(page, folder, round, query);
  await page.clock.pauseAt(120_000);
  const close = async () => {
    await context.close();
    await dev.close();
    await stopServer();
  };
  return { page, close };
}

export async function lostGraphics(page: Page) {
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
}

/**
 * Lets time pass in jumps. The page draws one picture for each jump and not every one
 * in between, and where things stand goes by the time alone.
 */
export async function pass(page: Page, ms: number, step = 150) {
  for (let left = ms; left > 0; left -= step) {
    await page.clock.fastForward(Math.min(step, left));
  }
}

/**
 * Asks for a round. Its reels move from the first picture after the answer, so that one
 * is drawn before any jump.
 */
export async function ask(page: Page) {
  await startRound(page);
  await page.clock.runFor(32);
}

/** Plays a round that was asked for to its end, and lets what moves come to rest. */
export async function toRest(page: Page) {
  // Spin is on while a round can still be skipped. The bet is on when it is over.
  const bet = page.getByRole("button", { name: "Raise the bet", exact: true });
  for (let i = 0; i < 30 && !(await bet.isEnabled()); i++) {
    await pass(page, 500, 250);
  }
  await expect(bet).toBeEnabled();
  await pass(page, 2000, 500);
}
