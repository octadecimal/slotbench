import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { createServer as vite } from "vite";
import { copyGame } from "./game-folder.ts";
import { createServer, freePort } from "./server.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;

test.beforeEach(async () => {
  serverPort = await freePort();
  server = createServer(serverPort);
  temp = await mkdtemp(join(tmpdir(), "mechanaria-speed-"));
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true, force: true });
});

async function startClient(folder: string) {
  const prevGame = process.env.MECHANARIA_GAME;
  const prevPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    const dev = await vite({
      configFile,
      cacheDir: join(temp, "vite"),
      server: { port: 0, watch: null, hmr: false },
    });
    await dev.listen(0);
    const addr = dev.httpServer?.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    return { dev, url: `http://127.0.0.1:${port}/` };
  } finally {
    if (prevGame === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = prevGame;
    if (prevPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
    else process.env.MECHANARIA_SERVER_PORT = prevPort;
  }
}

test("loads neither ?fps nor ?check unless present in URL, and caps density at 3.5", async ({
  browser,
}) => {
  const folder = await copyGame(temp);
  await server.start({ rounds: "loss" });
  const { dev, url } = await startClient(folder);
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3.5,
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  const requested: string[] = [];
  page.on("request", (req) => requested.push(req.url()));
  try {
    await page.goto(url);
    await page.locator("canvas").waitFor({ state: "visible" });
    await page.waitForTimeout(400);

    expect(
      requested.some(
        (u) => u.includes("fps-overlay") || u.includes("check-overlay"),
      ),
    ).toBe(false);
    await expect(page.locator("#mechanaria-fps")).toHaveCount(0);
    await expect(page.locator("#mechanaria-check-result")).toHaveCount(0);

    const canvasPixels = await page.evaluate(() => {
      const c = document.querySelector("canvas");
      return c ? c.width * c.height : 0;
    });
    expect(canvasPixels).toBeGreaterThan(0);
    expect(canvasPixels).toBeLessThanOrEqual(1_750_100);

    // ?fps loads the overlay
    await page.goto(`${url}?fps`);
    await page.locator("#mechanaria-fps").waitFor({ state: "visible" });
    await expect(page.locator("#mechanaria-fps")).toContainText("sharpness");
  } finally {
    await ctx.close();
    await dev.close();
  }
});

test("hidden page draws nothing even when a timer fires", async ({ page }) => {
  const folder = await copyGame(temp);
  await server.start({ rounds: "loss" });
  const { dev, url } = await startClient(folder);
  await page.addInitScript(() => {
    const w = window as unknown as { __glDraws: number };
    w.__glDraws = 0;
    const orig = Object.getOwnPropertyDescriptor(
      HTMLCanvasElement.prototype,
      "getContext",
    )?.value as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      attrs?: unknown,
    ) {
      const ctx = orig.call(
        this,
        type as "webgl2",
        attrs as WebGLContextAttributes,
      ) as WebGL2RenderingContext | null;
      if (ctx && (type === "webgl2" || type === "webgl")) {
        const origClear = ctx.clear.bind(ctx);
        ctx.clear = function (
          ...args: Parameters<WebGL2RenderingContext["clear"]>
        ) {
          w.__glDraws++;
          return origClear(...args);
        };
      }
      return ctx;
    };
  });
  try {
    await page.goto(url);
    await page.locator("canvas").waitFor({ state: "visible" });
    await page.waitForTimeout(500);

    // Hide the page and trigger a spin
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
      (window as unknown as { __glDraws: number }).__glDraws = 0;
    });
    await page.keyboard.press("Space");
    await page.waitForTimeout(1000);
    const hiddenDraws = await page.evaluate(
      () => (window as unknown as { __glDraws: number }).__glDraws,
    );
    expect(hiddenDraws).toBe(0);
  } finally {
    await dev.close();
  }
});
