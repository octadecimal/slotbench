// A game that the studio saved, in the demo: the real server and the real client start on
// it, so both run their checks on it, and the client shows the changed setting. All of
// this is on a copy of the game, which the test makes and deletes.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import {
  app,
  freePort,
  gameFile,
  repository,
  studio,
} from "./studio.test-support.ts";

declare global {
  interface Window {
    demoGame: { readonly model: { read(field: string): unknown } };
  }
}

const client = join(repository, "apps/mechanaria/client");
/** CI has no graphics card, so a page takes longer than the usual five seconds. */
const slow = expect.configure({ timeout: 30_000 });

/** The game's server, on the copy. It plays one losing round after each start. */
async function startGameServer(copy: string, data: string, port: number) {
  const child: ChildProcess = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(join(app, "e2e/read-copy.test-support.ts")).href,
      join(repository, "apps/mechanaria/server/src/played.test-support.ts"),
      "--data",
      data,
      "--port",
      String(port),
      "--rounds",
      "loss",
    ],
    { env: { ...process.env, MECHANARIA_GAME_COPY: copy } },
  );
  let said = "";
  await new Promise<void>((resolve, reject) => {
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on("data", (text) => {
        said += String(text);
        if (said.includes("Listening on")) resolve();
      });
    }
    child.on("close", () => reject(new Error(`It ended, and said: ${said}`)));
  });
  // Without this it would have checked the game's own file.
  expect(said).toContain(`Reading the copy ${copy}`);
  return async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, "close");
    child.kill("SIGKILL");
    await closed;
  };
}

/** The demo client, which takes the copy where it imports the game. */
async function startClient(copy: string, serverPort: number) {
  const port = await freePort();
  const cacheDir = join(client, "node_modules/.vite", `studio-demo-${port}`);
  const before = process.env["MECHANARIA_SERVER_PORT"];
  // The client's settings read this when they are loaded.
  process.env["MECHANARIA_SERVER_PORT"] = String(serverPort);
  let server: ViteDevServer;
  try {
    server = await createServer({
      root: client,
      cacheDir,
      logLevel: "warn",
      resolve: { alias: { "mechanaria-pocket-lines/game.json": copy } },
      server: { port, strictPort: true },
    });
  } finally {
    if (before === undefined) delete process.env["MECHANARIA_SERVER_PORT"];
    else process.env["MECHANARIA_SERVER_PORT"] = before;
  }
  await server.listen();
  return {
    url: `http://127.0.0.1:${port}/`,
    async close() {
      await server.close();
      await rm(cacheDir, { recursive: true, force: true });
    },
  };
}

/** Waits for the client to run the game, which it does only after its checks. */
async function runs(page: Page) {
  await slow(page.getByRole("progressbar")).toHaveCount(0);
  await slow(page.getByRole("alert")).toHaveCount(0);
  // The same module as the page's own, so the same game. After a change of a file, the
  // page names it with a time.
  const entry = await page
    .locator('script[type="module"][src*="src/index.ts"]')
    .getAttribute("src");
  await page.addScriptTag({
    type: "module",
    content: `import { game } from "${entry}"; window.demoGame = game;`,
  });
  await page.waitForFunction(
    () => window.demoGame?.model.read("lifecycle") === "idle",
  );
}

/** How long a losing round takes on the page's own clock, which the test moves. */
async function spinTime(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
  const lifecycle = () =>
    page.evaluate(() => window.demoGame.model.read("lifecycle"));
  await page.keyboard.press("Space");
  await page.waitForFunction(
    () => window.demoGame.model.read("lifecycle") === "presenting",
  );
  let ms = 0;
  while ((await lifecycle()) !== "idle") {
    expect(ms).toBeLessThan(60_000);
    await page.clock.runFor(100);
    ms += 100;
  }
  await page.clock.resume();
  return ms;
}

test("a setting saved with edit shows in the demo client after a reload", async ({
  browser,
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 800, height: 450 });
  // Not among the test's results, which Vite does not watch for changes.
  await mkdir(join(app, ".copy"), { recursive: true });
  const folder = await mkdtemp(join(app, ".copy", "demo-"));
  const data = await mkdtemp(join(tmpdir(), "studio-demo-"));
  const copy = join(folder, "game.json");
  const stops: (() => Promise<void>)[] = [];
  try {
    await copyFile(gameFile, copy);
    const serverPort = await freePort();
    let stopServer = await startGameServer(copy, data, serverPort);
    stops.push(() => stopServer());
    const demo = await startClient(copy, serverPort);
    stops.push(() => demo.close());

    await page.clock.install();
    await page.goto(demo.url);
    await runs(page);
    const usual = await spinTime(page);
    await stopServer();

    const edit = await studio("edit", relative(repository, copy));
    stops.push(edit.close);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    stops.push(() => context.close());
    const studioPage = await context.newPage();
    await studioPage.goto(edit.url);
    await studioPage
      .getByRole("tree", { name: "Module graph" })
      .getByRole("treeitem", { name: /^Reel set/ })
      .click();
    const stagger = studioPage
      .getByRole("complementary", { name: "Inspector" })
      .getByRole("spinbutton", { name: "Time between stops" });
    await slow(stagger).toHaveValue("140");
    await stagger.fill("2000");
    await stagger.press("Enter");
    await studioPage.keyboard.press("Control+s");
    await slow(
      studioPage.getByRole("status").filter({ hasText: /^Saved$/ }),
    ).toBeVisible();

    // The server's checks, of the saved file.
    stopServer = await startGameServer(copy, data, serverPort);
    await page.reload();
    await runs(page);
    // Five reels stop one after the other, so four times 1860 ms more.
    expect((await spinTime(page)) - usual).toBeGreaterThan(5000);
  } finally {
    for (const stop of stops.reverse()) await stop();
    await rm(folder, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  }
});
