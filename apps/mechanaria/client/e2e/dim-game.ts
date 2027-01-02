import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { createServer as vite } from "vite";
import { copyGame, session, shortStops } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

let workerViteCache: string;
export let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;
let pageIssues: string[];

/** Notes what goes wrong on a page, which fails the test. */
export function watch(page: Page) {
  page.on("pageerror", (error) => {
    pageIssues.push(`pageerror: ${error.message}`);
  });
  page.on("console", (msg) => {
    const type = msg.type();
    const text = msg.text();
    const isReadPixelsNotice =
      text.includes("GL Driver Message") && text.includes("ReadPixels");
    // The software driver notes a queue of its own running out, with the sheet too.
    const isQueueNotice =
      text.includes("GL Driver Message") &&
      text.includes("outsideRenderPass queueSerial");
    if (
      type === "error" ||
      (type === "warning" && !isReadPixelsNotice && !isQueueNotice)
    ) {
      pageIssues.push(`console.${type}: ${text}`);
    }
  });
  page.on("requestfailed", (req) => {
    const err = req.failure()?.errorText ?? "failed";
    if (req.url().startsWith("blob:") && err === "net::ERR_ABORTED") return;
    pageIssues.push(`requestfailed: ${req.method()} ${req.url()} (${err})`);
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      pageIssues.push(`http ${res.status()}: ${res.url()}`);
    }
  });
}

/** The server, the checks of the page and the folder that each test of a file gets. */
export function useDimGames() {
  test.beforeAll(async ({ browserName }, info) => {
    void browserName;
    workerViteCache = await mkdtemp(
      join(tmpdir(), `mechanaria-dim-vite-w${info.workerIndex}-`),
    );
  });

  test.afterAll(async () => {
    if (workerViteCache) {
      await rm(workerViteCache, { recursive: true, force: true });
    }
  });

  test.beforeEach(async ({ page }) => {
    serverPort = await freePort();
    server = createServer(serverPort);
    temp = await mkdtemp(join(tmpdir(), "mechanaria-dim-"));
    pageIssues = [];
    watch(page);
  });

  test.afterEach(async () => {
    await server.end();
    await rm(temp, { recursive: true });
    expect(
      pageIssues,
      "page must have no failed requests, errors, or warnings",
    ).toEqual([]);
  });
}

async function client(folder: string) {
  const previous = process.env.MECHANARIA_GAME;
  const previousPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    const dev = await vite({
      configFile,
      cacheDir: workerViteCache,
      server: { port: 0, watch: null, hmr: false },
    });
    await dev.listen(0);
    return dev;
  } finally {
    if (previous === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = previous;
    if (previousPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
    else process.env.MECHANARIA_SERVER_PORT = previousPort;
  }
}

/** Ends the server, so that a test can open a second game. */
export const stopServer = () => server.kill();

export async function openGame(
  page: Page,
  folder: string,
  roundName: string,
  query = "",
) {
  await server.start({ game: folder, rounds: roundName });
  const dev = await client(folder);
  const ready = session(page);
  await page.goto(dev.resolvedUrls!.local[0]! + query);
  await ready;
  await expect(
    page.getByRole("button", { name: "Spin", exact: true }),
  ).toBeEnabled();
  return dev;
}

export interface Candidate {
  readonly id: string;
  readonly lineId: string;
  readonly symbolId: string;
  readonly positions: readonly (readonly [number, number])[];
}

export interface Round {
  total: string;
  events: {
    delta: string;
    runningTotal: string;
    sequence: number;
    payload: {
      kind: string;
      id?: string;
      columns?: string[][];
      candidates?: Candidate[];
    };
  }[];
}

/** Sample Six's small win, with a second line in the top row. */
export async function twoLines(folder: string) {
  const rounds = join(folder, "math/rounds");
  const round = JSON.parse(
    await readFile(join(rounds, "small-win.json"), "utf8"),
  ) as Round;
  const events = round.events.flatMap((event) => {
    const { payload } = event;
    for (const reel of [0, 1, 2]) {
      const column = payload.columns?.[reel];
      if (column) column[0] = "high-1";
    }
    const first = payload.candidates?.[0];
    if (first) {
      payload.candidates = [
        first,
        {
          ...first,
          id: "win-1",
          lineId: "top",
          symbolId: "high-1",
          positions: [
            [0, 0],
            [1, 0],
            [2, 0],
          ],
        },
      ];
    }
    if (payload.kind === "award-applied") {
      return [
        event,
        {
          ...event,
          runningTotal: "4000000",
          payload: { ...payload, id: "win-1" },
        },
      ];
    }
    if (payload.kind === "round-completed") event.runningTotal = "4000000";
    return [event];
  });
  round.events = events.map((event, sequence) => ({ ...event, sequence }));
  round.total = "4000000";
  await writeFile(join(rounds, "two-lines.json"), JSON.stringify(round));
}

/** Takes the reels' mask picture and hides the frame and overlay of the scene. */
export async function bareScene(folder: string) {
  const path = join(folder, "scene/scene.json");
  const scene = JSON.parse(await readFile(path, "utf8")) as {
    grid: { maskId?: string };
    layouts: Record<
      string,
      { placements: Record<string, { visible?: boolean }> }
    >;
  };
  delete scene.grid.maskId;
  for (const layout of Object.values(scene.layouts)) {
    for (const id of ["reel-frame", "reel-overlay"]) {
      const placement = layout.placements[id];
      if (placement) placement.visible = false;
    }
  }
  await writeFile(path, JSON.stringify(scene));
}

/** A copy of Sample Six whose symbol wins dim the losing symbols, or use the sheet. */
export async function winGame(root: string, dimmed: boolean, bare: boolean) {
  const folder = await copyGame(root, "sample-six");
  await shortStops(folder);
  await twoLines(folder);
  if (bare) await bareScene(folder);
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as {
    frontend: {
      children: { winPresentation: { settings: Record<string, unknown> } };
    };
  };
  Object.assign(game.frontend.children.winPresentation.settings, {
    "highlight.style": "symbols",
    // No dimming leaves the sheet. Black, so that a share of the brightness can be read.
    "highlight.dim": 0,
    ...(dimmed && {
      "highlight.dim": 0.5,
      "highlight.dimColor": "#000000",
      "highlight.grow": 0.14,
      "highlight.easeMs": 200,
    }),
  });
  await writeFile(path, JSON.stringify(game, null, 2));
  return folder;
}

/**
 * Small symbols leave room between them, and without particles, the figure and the logo
 * nothing else moves over the reels.
 */
export async function stillScene(folder: string, rows = 1) {
  const scenePath = join(folder, "scene/scene.json");
  const scene = JSON.parse(await readFile(scenePath, "utf8")) as {
    symbols: { scale: number }[];
    layouts: Record<
      string,
      {
        rowScale?: number;
        placements: Record<string, { visible?: boolean }>;
      }
    >;
  };
  // The plant and the figure sway, and taller rows reach over them.
  for (const layout of Object.values(scene.layouts)) {
    for (const id of ["piece-plant", "piece-gardener"]) {
      const placement = layout.placements[id];
      if (placement) placement.visible = false;
    }
  }
  for (const symbol of scene.symbols) symbol.scale = 0.5;
  const { portrait } = scene.layouts;
  if (portrait && rows !== 1) portrait.rowScale = rows;
  await writeFile(scenePath, JSON.stringify(scene));
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as {
    frontend: { orchestrations: Record<string, unknown> };
  };
  for (const name of [
    "particlesOnWin",
    "stopParticles",
    "logoOnWin",
    "figureOnWin",
    "restoreFigure",
    "announceFeature",
    "holdFeature",
    "dismissFeature",
    "hideFeature",
  ]) {
    Reflect.deleteProperty(game.frontend.orchestrations, name);
  }
  await writeFile(path, JSON.stringify(game, null, 2));
}

interface Corners {
  corners: (ref: {
    scene: string;
    element: string;
  }) => readonly { x: number; y: number }[] | undefined;
}

/** Where the reels' cells lie on the page. */
export async function reelsOf(page: Page) {
  await page.addScriptTag({
    type: "module",
    content: 'import { game } from "/src/index.ts"; window.__dimGame = game;',
  });
  await page.waitForFunction(
    () => Reflect.get(window, "__dimGame") !== undefined,
  );
  return page.evaluate(() => {
    const game = Reflect.get(window, "__dimGame") as Corners;
    const corners = game.corners({
      scene: "pocket-table",
      element: "reel-cells",
    });
    if (!corners) throw new Error("No reels on the page.");
    const xs = corners.map(({ x }) => x);
    const ys = corners.map(({ y }) => y);
    const x = Math.ceil(Math.min(...xs));
    const y = Math.ceil(Math.min(...ys));
    return {
      x,
      y,
      width: Math.floor(Math.max(...xs)) - x,
      height: Math.floor(Math.max(...ys)) - y,
    };
  });
}

/** How many pixels of two pictures differ. */
export async function changed(one: Buffer, other: Buffer) {
  const raw = (picture: Buffer) => sharp(picture).raw().toBuffer();
  const [first, second] = await Promise.all([raw(one), raw(other)]);
  return first.filter((value, i) => value !== second[i]).length;
}

/** The colors in the middle of a cell, where its symbol is opaque. */
export async function middleOf(picture: Buffer, reel: number, row: number) {
  const { data, info } = await sharp(picture)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const x = Math.floor(((reel + 0.5) / 5) * info.width);
  const y = Math.floor(((row + 0.5) / 3) * info.height);
  const at = (y * info.width + x) * info.channels;
  return [data[at]!, data[at + 1]!, data[at + 2]!];
}
