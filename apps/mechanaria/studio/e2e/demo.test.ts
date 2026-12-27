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
  gameFile,
  onFreePort,
  repository,
  runAll,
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

/** What the running test has started and made, to be ended and removed after it. */
const stops: (() => Promise<unknown>)[] = [];
test.afterEach(() => runAll(stops.splice(0)));

/** A new folder, which is removed after the test. */
async function folderFor(prefix: string) {
  const folder = await mkdtemp(prefix);
  stops.push(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** A game server on the copy, once it listens, which is after its checks. */
async function startServer(program: string, options: string[], copy: string) {
  const child: ChildProcess = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(join(app, "e2e/read-copy.test-support.ts")).href,
      join(repository, "apps/mechanaria/server/src", program),
      ...options,
    ],
    { env: { ...process.env, MECHANARIA_GAME_COPY: copy } },
  );
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, "close");
    child.kill("SIGKILL");
    await closed;
  };
  // At once, so that one which never listens or fails a check below is ended too.
  stops.push(stop);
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
  return stop;
}

/** The server that the demo plays on. It plays one losing round after each start. */
const playedServer = (copy: string, data: string, port: number) =>
  startServer(
    "played.test-support.ts",
    ["--data", data, "--port", String(port), "--rounds", "loss"],
    copy,
  );

/** The demo client, which takes the copy where it imports the game. */
async function startClient(copy: string, serverPort: number, port: number) {
  const cacheDir = join(client, "node_modules/.vite", `studio-demo-${port}`);
  stops.push(() => rm(cacheDir, { recursive: true, force: true }));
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
      // The page loads again only when the test says so, not when the copy changes.
      server: { port, strictPort: true, hmr: false },
    });
  } finally {
    if (before === undefined) delete process.env["MECHANARIA_SERVER_PORT"];
    else process.env["MECHANARIA_SERVER_PORT"] = before;
  }
  stops.push(() => server.close());
  await server.listen();
  return `http://127.0.0.1:${port}/`;
}

/** The game document as the client gives it to its page now. */
async function served(page: Page, url: string) {
  const entry = await (await page.request.get(`${url}src/index.ts`)).text();
  const path = /from "\/([^"]*game\.json[^"]*)"/.exec(entry)?.[1];
  if (!path) throw new Error(`The page imports no game: ${entry}`);
  return (await page.request.get(`${url}${path}`)).text();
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
  const folder = await folderFor(join(app, ".copy", "demo-"));
  const data = await folderFor(join(tmpdir(), "studio-demo-"));
  const copy = join(folder, "game.json");
  await copyFile(gameFile, copy);
  const { serverPort, stopServer } = await onFreePort(async (serverPort) => ({
    serverPort,
    stopServer: await playedServer(copy, data, serverPort),
  }));
  const demo = await onFreePort((port) => startClient(copy, serverPort, port));

  await page.clock.install();
  await page.goto(demo);
  await runs(page);
  const usual = await spinTime(page);
  await stopServer();
  const stale = await served(page, demo);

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

  // The server's checks of the file as it was saved, by the program itself.
  const checked = await folderFor(join(tmpdir(), "studio-demo-main-"));
  const stopChecked = await startServer(
    "main.ts",
    ["--data", checked, "--port", "0"],
    copy,
  );
  await stopChecked();

  await playedServer(copy, data, serverPort);
  // Vite notices the change in its own time.
  await slow.poll(() => served(page, demo)).not.toBe(stale);
  expect(await served(page, demo)).toMatch(/stagger\D+(2000|2e3)/);
  await page.reload();
  await runs(page);
  // Five reels stop one after the other, so four times 1860 ms more.
  expect((await spinTime(page)) - usual).toBeGreaterThan(5000);
});
