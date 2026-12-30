import { execFile } from "node:child_process";
import { createServer as createHttpServer, type Server } from "node:http";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import type { openGame } from "../src/open-game.ts";
import { copyGame } from "./game-folder.ts";

declare global {
  interface Window {
    __standaloneGame?: Awaited<ReturnType<typeof openGame>>;
  }
}

const clientRoot = fileURLToPath(new URL("../", import.meta.url));
const sampleSixDir = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/sample-six", import.meta.url),
);

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".wav": "audio/wav",
};

async function runBuild(
  game: string,
  output: string,
  standalone: boolean,
): Promise<void> {
  await promisify(execFile)(
    process.execPath,
    [
      join(clientRoot, "build-game.mjs"),
      ...(standalone ? ["--standalone"] : []),
    ],
    {
      cwd: clientRoot,
      env: {
        ...process.env,
        MECHANARIA_GAME: game,
        MECHANARIA_OUT: output,
      },
    },
  );
}

async function listAllFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(join(dir, prefix), {
    withFileTypes: true,
  })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listAllFiles(dir, rel)));
    else out.push(rel);
  }
  return out.sort();
}

async function serveStatic(dir: string): Promise<{
  readonly url: string;
  readonly stop: () => Promise<void>;
}> {
  const root = resolve(dir);
  const server: Server = createHttpServer((req, res) => {
    const raw = (req.url ?? "/").split("?", 1)[0] ?? "/";
    const rel = raw === "/" ? "index.html" : raw.replace(/^\/+/, "");
    const target = resolve(root, rel);
    if (!target.startsWith(root)) {
      res.statusCode = 403;
      res.end();
      return;
    }
    readFile(target)
      .then((bytes) => {
        res.writeHead(200, {
          "content-type":
            mimeTypes[extname(target)] ?? "application/octet-stream",
        });
        res.end(bytes);
      })
      .catch(() => {
        res.statusCode = 404;
        res.end();
      });
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    async stop() {
      server.closeAllConnections();
      await new Promise<void>((res) => server.close(() => res()));
    },
  };
}

function watchErrors(page: Page) {
  const problems: string[] = [];
  const onConsole = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() === "error") problems.push(`console error: ${msg.text()}`);
  };
  const onPageError = (err: Error) =>
    problems.push(`pageerror: ${err.message}`);
  const onRequestFailed = (req: {
    url: () => string;
    failure: () => { errorText: string } | null;
  }) => {
    problems.push(
      `requestfailed: ${req.url()} (${req.failure()?.errorText ?? "unknown"})`,
    );
  };
  const onResponse = (res: { status: () => number; url: () => string }) => {
    if (res.status() >= 400)
      problems.push(`http ${res.status()}: ${res.url()}`);
  };
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("requestfailed", onRequestFailed);
  page.on("response", onResponse);
  return {
    problems,
    stop() {
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
      page.off("requestfailed", onRequestFailed);
      page.off("response", onResponse);
    },
  };
}

test.describe("standalone page without a server", () => {
  let temp: string;
  let standaloneOut: string;
  let serverOut: string;

  test.beforeAll(async ({ browserName }, info) => {
    void browserName;
    temp = await mkdtemp(
      join(tmpdir(), `mechanaria-standalone-w${info.workerIndex}-`),
    );
    standaloneOut = join(temp, "standalone-s6");
    serverOut = join(temp, "server-s6");
    await Promise.all([
      runBuild(sampleSixDir, standaloneOut, true),
      runBuild(sampleSixDir, serverOut, false),
    ]);
  });

  test.afterAll(async () => {
    if (temp) await rm(temp, { recursive: true, force: true });
  });

  test("standalone build writes WebP images, no workbench, noindex by default, and server build holds no rounds", async () => {
    const standaloneFiles = await listAllFiles(standaloneOut);
    const serverFiles = await listAllFiles(serverOut);

    // Standalone build: no workbench, no .tar, PNGs converted to WebP, standalone.json present.
    expect(standaloneFiles).not.toContain("workbench.html");
    expect(standaloneFiles.some((f) => f.endsWith(".tar"))).toBe(false);
    expect(standaloneFiles).toContain("game/standalone.json");
    expect(
      standaloneFiles.some(
        (f) => f.startsWith("game/assets/images/") && f.endsWith(".webp"),
      ),
    ).toBe(true);
    expect(
      standaloneFiles.some(
        (f) => f.startsWith("game/assets/images/") && f.endsWith(".png"),
      ),
    ).toBe(false);

    // Browser bundle never contains @emotiona/consumer's archive reader.
    const jsFiles = standaloneFiles.filter((f) => f.endsWith(".js"));
    for (const file of jsFiles) {
      const code = await readFile(join(standaloneOut, file), "utf8");
      expect(code).not.toContain("emotiona-consumer-pool-v1");
      expect(code).not.toContain("verifyArchive");
    }

    // Standalone index.html carries noindex by default.
    const standaloneHtml = await readFile(
      join(standaloneOut, "index.html"),
      "utf8",
    );
    expect(standaloneHtml).toContain('<meta name="robots" content="noindex">');
    expect(standaloneHtml).toContain('name="mechanaria-standalone"');

    // Server build: holds no standalone.json, no pool rounds, no .tar, no noindex.
    expect(serverFiles).not.toContain("game/standalone.json");
    expect(serverFiles.some((f) => f.endsWith(".tar"))).toBe(false);
    const serverHtml = await readFile(join(serverOut, "index.html"), "utf8");
    expect(serverHtml).not.toContain('name="mechanaria-standalone"');
    expect(serverHtml).not.toContain('<meta name="robots" content="noindex">');

    // noIndex: false in page.json omits the robots meta tag.
    const idxRoot = join(temp, "idx-src");
    await mkdir(idxRoot, { recursive: true });
    const indexableGame = await copyGame(idxRoot, "sample-six");
    const pageJson = JSON.parse(
      await readFile(join(sampleSixDir, "page.json"), "utf8"),
    ) as Record<string, unknown>;
    await writeFile(
      join(indexableGame, "page.json"),
      JSON.stringify({ ...pageJson, noIndex: false }),
    );
    const indexableOut = join(temp, "indexable-out");
    await runBuild(indexableGame, indexableOut, true);
    const indexableHtml = await readFile(
      join(indexableOut, "index.html"),
      "utf8",
    );
    expect(indexableHtml).not.toContain('name="robots"');

    // Build refuses invalid bet levels and damaged math packages.
    const badRoot = join(temp, "bad-src");
    await mkdir(badRoot, { recursive: true });
    const badGame = await copyGame(badRoot, "sample-six");
    await copyFile(join(sampleSixDir, "page.json"), join(badGame, "page.json"));
    const badDoc = JSON.parse(
      await readFile(join(badGame, "game.json"), "utf8"),
    ) as {
      backend: {
        children: { operator: { settings: Record<string, unknown> } };
      };
    };
    badDoc.backend.children.operator.settings["betLevels"] = "500 100";
    await writeFile(join(badGame, "game.json"), JSON.stringify(badDoc));
    await expect(
      runBuild(badGame, join(temp, "bad-out"), true),
    ).rejects.toThrow(/standalone session settings/i);

    await writeFile(join(badGame, "math/sample-six.tar"), "damaged-archive");
    await expect(
      runBuild(badGame, join(temp, "bad-out-2"), true),
    ).rejects.toThrow(/damaged/i);
  });

  test("plays 50 rounds offline, keeps balance and last grid on reload, recovers from corrupt tab state, and runs ?check without a server", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      await page.clock.install();
      await page.goto(staticServer.url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);

      // Switch the browser offline and play 50 rounds with zero network requests and zero errors.
      await ctx.setOffline(true);
      const raise = page.getByRole("button", {
        name: "Raise the bet",
        exact: true,
      });
      for (let i = 0; i < 50; i += 1) {
        await page.keyboard.press("Space");
        await page.clock.runFor(100);
        // Skip quickly so 50 offline rounds stay well under the CI time budget.
        await page.keyboard.press("Space");
        for (let step = 0; step < 30; step += 1) {
          if (await raise.isEnabled()) break;
          await page.clock.runFor(200);
        }
        await expect(raise).toBeEnabled();
      }
      expect(watcher.problems).toEqual([]);

      const beforeReload = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key ? sessionStorage.getItem(key) : null;
      });
      expect(beforeReload).not.toBeNull();
      const savedBefore = JSON.parse(beforeReload!) as {
        balance: string;
        lastRound?: { outcome: string; round?: { events: unknown[] } };
      };
      expect(savedBefore.balance).toMatch(/^[0-9]+$/);
      expect(savedBefore.lastRound?.outcome).toBe("settled");

      // Re-enable static file serving (still NO API server) and reload: balance and last round stay.
      await ctx.setOffline(false);
      await page.reload();
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);

      const afterReload = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key ? sessionStorage.getItem(key) : null;
      });
      expect(afterReload).toBe(beforeReload);

      // Corrupt tab storage -> reloads cleanly with startBalance and zero errors.
      await page.evaluate(() => {
        for (const k of Object.keys(sessionStorage)) {
          if (k.startsWith("mechanaria:standalone:")) {
            sessionStorage.setItem(k, '{"sessionId":"bad","balance":"-9.99"}');
          }
        }
      });
      await page.reload();
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      await page.clock.runFor(4000);
      const recovered = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key
          ? (JSON.parse(sessionStorage.getItem(key)!) as { balance: string })
          : null;
      });
      expect(recovered?.balance).toBe("100000");
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("standalone ?check answers its own recorded rounds in order with no server", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      for (let run = 0; run < 2; run += 1) {
        await page.goto(`${staticServer.url}?check`);
        const box = page.locator("#mechanaria-check-result");
        await expect(box).toBeVisible({ timeout: 15_000 });
        await expect(box).toContainText("Play the game", { timeout: 45_000 });
        const text = (await box.textContent()) ?? "";
        expect(text).toContain("spin:");
        expect(text).toContain("big-win:");
        expect(text).toContain("special-win:");
        expect(text).toContain("next-spin:");
        expect(text).not.toContain("Check refused");
      }
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });
});
