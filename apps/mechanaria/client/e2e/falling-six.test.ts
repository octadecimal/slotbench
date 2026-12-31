import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { createServer as vite, preview } from "vite";
import { copyGame, session } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";

const clientRoot = fileURLToPath(new URL("../", import.meta.url));
test.use({ viewport: { width: 800, height: 450 } });
const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
const fallingSixDir = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/falling-six", import.meta.url),
);

let workerViteCache: string;
let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;

test.beforeAll(async ({ browserName }, info) => {
  void browserName;
  workerViteCache = await mkdtemp(
    join(tmpdir(), `mechanaria-falling-vite-w${info.workerIndex}-`),
  );
});

test.afterAll(async () => {
  if (workerViteCache) {
    await rm(workerViteCache, { recursive: true, force: true });
  }
});

test.beforeEach(async () => {
  serverPort = await freePort();
  server = createServer(serverPort);
  temp = await mkdtemp(join(tmpdir(), "mechanaria-falling-"));
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true, force: true });
});

async function startClient(folder: string) {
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

async function openAndExpose(page: Page, url: string) {
  const errors: string[] = [];
  const failed: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("requestfailed", (req) => failed.push(req.url()));

  const ready = session(page);
  await page.goto(url);
  await ready;
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await page.addScriptTag({
    type: "module",
    content: 'import { game } from "/src/index.ts"; window.game = game;',
  });
  await page.waitForFunction(() => "game" in window);
  return { errors, failed };
}

function lastGridOf(round: RecordedRound): (string | null)[][] {
  let grid: (string | null)[][] = [];
  for (const e of round.events) {
    if (e.payload.kind === "grid-revealed") grid = e.payload.columns;
    else if (e.payload.kind === "grid-transformed") grid = e.payload.after;
  }
  return grid;
}

async function readRoundFile(
  folder: string,
  name: string,
): Promise<RecordedRound> {
  const raw = JSON.parse(
    await readFile(join(folder, "math/rounds", `${name}.json`), "utf8"),
  ) as unknown;
  const checked = checkRecordedRound(raw);
  if (!checked.ok) throw new Error(`Invalid round ${name}`);
  return checked.value;
}

test("plays cascading rounds (big-win, just-the-bet) and settles on the last grid on reload", async ({
  page,
}) => {
  const folder = await copyGame(temp, "falling-six");
  const bigWin = await readRoundFile(folder, "big-win");
  const justTheBet = await readRoundFile(folder, "just-the-bet");
  await server.start({ game: folder, rounds: "big-win,just-the-bet" });

  const dev = await startClient(folder);
  try {
    const address = dev.resolvedUrls?.local[0];
    if (!address) throw new Error("No client URL");
    const { errors, failed } = await openAndExpose(page, address);

    // 1. Start big-win (4+ cascades), reload mid-round, and verify final grid & total.
    await page.keyboard.press("Space");
    await page.waitForFunction(
      () =>
        (
          window as unknown as {
            game: { model: { read: (f: string) => unknown } };
          }
        ).game.model.read("lifecycle") === "presenting",
    );

    await page.reload();
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await page.addScriptTag({
      type: "module",
      content: 'import { game } from "/src/index.ts"; window.game = game;',
    });
    await page.waitForFunction(
      () =>
        (
          window as unknown as {
            game?: { model: { read: (f: string) => unknown } };
          }
        ).game?.model.read("lifecycle") === "idle",
    );
    const settledAfterReload = await page.evaluate(() => {
      const m = (
        window as unknown as {
          game: { model: { read: (f: string) => unknown } };
        }
      ).game.model;
      return {
        grid: m.read("shown.grid"),
        celebrates: m.read("settled.celebrates"),
        aboveBet: m.read("settled.aboveBet"),
        shownWin: m.read("shown.win"),
        settledWin: m.read("settled.win"),
      };
    });
    expect(settledAfterReload.grid).toEqual(lastGridOf(bigWin));
    expect(settledAfterReload.celebrates).toBe(true);
    expect(settledAfterReload.aboveBet).toBe(true);
    expect(settledAfterReload.shownWin).toBe(settledAfterReload.settledWin);

    // 2. Play just-the-bet: never celebrates, aboveBet is false, settles on last grid.
    await page.keyboard.press("Space");
    await page.waitForFunction(
      () =>
        (
          window as unknown as {
            game: { model: { read: (f: string) => unknown } };
          }
        ).game.model.read("lifecycle") === "idle",
    );
    const settledJustBet = await page.evaluate(() => {
      const m = (
        window as unknown as {
          game: { model: { read: (f: string) => unknown } };
        }
      ).game.model;
      return {
        grid: m.read("shown.grid"),
        celebrates: m.read("settled.celebrates"),
        aboveBet: m.read("settled.aboveBet"),
      };
    });
    expect(settledJustBet.grid).toEqual(lastGridOf(justTheBet));
    expect(settledJustBet.celebrates).toBe(false);
    expect(settledJustBet.aboveBet).toBe(false);

    expect(errors).toEqual([]);
    expect(failed).toEqual([]);
  } finally {
    await dev.close();
  }
});

test("plays falling-six standalone without a server", async ({ page }) => {
  const outDir = join(temp, "standalone-out");
  await promisify(execFile)(
    process.execPath,
    [join(clientRoot, "build-game.mjs"), "--standalone"],
    {
      cwd: clientRoot,
      env: {
        ...process.env,
        NX_DAEMON: "false",
        MECHANARIA_GAME: fallingSixDir,
        MECHANARIA_OUT: outDir,
      },
    },
  );

  const serverProc = await preview({
    configFile,
    build: { outDir },
    preview: { port: 0 },
  });
  try {
    const address = serverProc.resolvedUrls?.local[0];
    if (!address) throw new Error("No preview URL");
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.goto(address);
    await expect(page.getByRole("progressbar")).toHaveCount(0);
    await page.getByRole("button", { name: "Big win" }).click();
    await expect(page.getByRole("button", { name: "Big win" })).toBeEnabled({
      timeout: 30_000,
    });
    expect(errors).toEqual([]);
  } finally {
    serverProc.httpServer.close();
  }
});
