import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { createServer as vite } from "vite";
import { copyGame, session, shortStops } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";
import { drawLess, holdTime, startRound } from "./time.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

let workerViteCache: string;
let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;
let pageIssues: string[];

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
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true });
  expect(
    pageIssues,
    "page must have no failed requests, errors, or warnings",
  ).toEqual([]);
});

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

async function openGame(page: Page, folder: string, roundName: string) {
  await server.start({ game: folder, rounds: roundName });
  const dev = await client(folder);
  const ready = session(page);
  await page.goto(dev.resolvedUrls!.local[0]!);
  await ready;
  await expect(
    page.getByRole("button", { name: "Spin", exact: true }),
  ).toBeEnabled();
  return dev;
}

interface Candidate {
  readonly id: string;
  readonly lineId: string;
  readonly symbolId: string;
  readonly positions: readonly (readonly [number, number])[];
}

interface Round {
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
async function twoLines(folder: string) {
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
async function bareScene(folder: string) {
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
async function winGame(root: string, dimmed: boolean, bare: boolean) {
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
    ...(dimmed && {
      "highlight.dim": 0.5,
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
async function stillScene(folder: string, rows = 1) {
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
async function reelsOf(page: Page) {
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
async function changed(one: Buffer, other: Buffer) {
  const raw = (picture: Buffer) => sharp(picture).raw().toBuffer();
  const [first, second] = await Promise.all([raw(one), raw(other)]);
  return first.filter((value, i) => value !== second[i]).length;
}

/** The colors in the middle of a cell, where its symbol is opaque. */
async function middleOf(picture: Buffer, reel: number, row: number) {
  const { data, info } = await sharp(picture)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const x = Math.floor(((reel + 0.5) / 5) * info.width);
  const y = Math.floor(((row + 0.5) / 3) * info.height);
  const at = (y * info.width + x) * info.channels;
  return [data[at]!, data[at + 1]!, data[at + 2]!];
}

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

/** Loses the page's graphics and gives them back. */
const loseGraphics = async (page: Page) => {
  await page.evaluate(() => {
    const context = document.querySelector("canvas")?.getContext("webgl2");
    const loss = context?.getExtension("WEBGL_lose_context");
    if (!loss) throw new Error("The graphics cannot be lost.");
    loss.loseContext();
    Reflect.set(window, "__dimLoss", loss);
  });
  await page.clock.runFor(100);
  await page.evaluate(() => {
    const loss = Reflect.get(window, "__dimLoss") as WEBGL_lose_context;
    loss.restoreContext();
  });
};

const interruptions: readonly [string, (page: Page) => Promise<void>][] = [
  [
    // A press skips the round, and after it starts the next one.
    "a press",
    async (page) => {
      const answered = page.waitForResponse(/\/api\/spin$/, { timeout: 1000 });
      const isOver = await page
        .getByRole("button", { name: "Raise the bet", exact: true })
        .isEnabled();
      await page.keyboard.press("Space");
      if (isOver) await answered;
      else answered.catch(() => undefined);
    },
  ],
  [
    "a rotation",
    async (page) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.clock.runFor(200);
      await page.setViewportSize({ width: 1280, height: 720 });
    },
  ],
  [
    "a jump",
    (page) =>
      page.evaluate(() => {
        const jump = Reflect.get(window, "__dimJump") as () => void;
        jump();
      }),
  ],
  [
    "a reload",
    async (page) => {
      const ready = session(page);
      await page.reload();
      await ready;
      await page.clock.runFor(500);
    },
  ],
  ["lost graphics", loseGraphics],
];

for (const [name, interrupt] of interruptions) {
  test(`${name} leaves every symbol at its size and brightness`, async ({
    page,
  }) => {
    const folder = await winGame(temp, true, true);
    await stillScene(folder);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.clock.install();
    await page.route(/\/src\/open-game\.ts(?:\?|$)/, async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const listener = "input.running.listen(";
      expect(source).toContain(listener);
      await route.fulfill({
        response,
        body: source.replace(
          listener,
          "window.__dimJump = () => { engine.jumpTo(0); engine.walkOn(); }; " +
            listener,
        ),
      });
    });
    const dev = await openGame(page, folder, "two-lines");
    try {
      await holdTime(page);
      await drawLess(page);
      const spin = async (until: number) => {
        await startRound(page);
        await page.clock.runFor(until);
      };
      // What the reels show when a round is over and its win has left.
      const clip = await reelsOf(page);
      // A reload shows the reels as they were before the first spin.
      const fresh = await page.screenshot({ clip });
      await spin(6000);
      const rest =
        name === "a reload" ? fresh : await page.screenshot({ clip });
      // While the win comes, while it holds and while it leaves.
      for (const at of [1300, 2800, 4300]) {
        await spin(at);
        await interrupt(page);
        await page.clock.runFor(8000);
        const after = await page.screenshot({ clip });
        expect(await changed(rest, after), `${name} at ${String(at)} ms`).toBe(
          0,
        );
      }
    } finally {
      await dev.close();
    }
  });
}
