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
import {
  fitScene,
  readScene,
  type SceneElement,
  type SceneLayout,
} from "mechanaria-engine-frontend/scene";
import { copyGame } from "./game-folder.ts";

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

    // Standalone index.html carries noindex and viewport-fit=cover (Sample Six enables page parts).
    const standaloneHtml = await readFile(
      join(standaloneOut, "index.html"),
      "utf8",
    );
    expect(standaloneHtml).toContain('<meta name="robots" content="noindex">');
    expect(standaloneHtml).toContain('name="mechanaria-standalone"');
    expect(standaloneHtml).toContain("viewport-fit=cover");

    // Pocket Lines (no page.json) built index.html must NOT carry viewport-fit=cover.
    const pocketHtml = await readFile(
      join(clientRoot, "dist/index.html"),
      "utf8",
    );
    expect(pocketHtml).not.toContain("viewport-fit=cover");

    // Server build: holds no standalone.json, no pool rounds, no .tar, no noindex.
    expect(serverFiles).not.toContain("game/standalone.json");
    expect(serverFiles.some((f) => f.endsWith(".tar"))).toBe(false);
    const serverHtml = await readFile(join(serverOut, "index.html"), "utf8");
    expect(serverHtml).not.toContain('name="mechanaria-standalone"');
    expect(serverHtml).not.toContain('<meta name="robots" content="noindex">');

    // Read the content of every written file in the server build and check for rounds and weights.
    const standaloneJson = JSON.parse(
      await readFile(join(standaloneOut, "game/standalone.json"), "utf8"),
    ) as {
      readonly mathIdentity: string;
      readonly weights: readonly string[];
      readonly rounds: readonly {
        readonly total: string;
        readonly wager: string;
        readonly events: readonly unknown[];
      }[];
      readonly recordedRounds?: Readonly<
        Record<
          string,
          {
            readonly total: string;
            readonly wager: string;
            readonly events: readonly unknown[];
          }
        >
      >;
    };
    const weightsPrefix = `"weights":[${standaloneJson.weights
      .slice(0, 4)
      .map((w) => JSON.stringify(w))
      .join(",")}`;
    const roundSignatures: string[] = [
      `"snapshotId":"${standaloneJson.mathIdentity}"`,
      ...Object.values(standaloneJson.recordedRounds ?? {}).map((r) =>
        JSON.stringify(r.events),
      ),
      ...standaloneJson.rounds.slice(0, 5).map((r) => JSON.stringify(r.events)),
    ];
    const leakedFiles: string[] = [];
    for (const file of serverFiles) {
      const content = (await readFile(join(serverOut, file))).toString("utf8");
      const hasWeights = content.includes(weightsPrefix);
      const hasRounds =
        roundSignatures.some((sig) => content.includes(sig)) ||
        /"wager":"\d+"[^}]*"events":\[/.test(content);
      if (hasWeights || hasRounds) {
        leakedFiles.push(
          `${file} (${[hasRounds && "rounds", hasWeights && "weights"].filter(Boolean).join("+")})`,
        );
      }
    }
    // workbench.html is the one documented exception: it holds only the five recorded
    // workbench rounds (pre-existing before this slice) and no pool weights.
    expect(leakedFiles).toEqual(["workbench.html (rounds)"]);
    const workbenchHtml = await readFile(
      join(serverOut, "workbench.html"),
      "utf8",
    );
    const embeddedMatch = workbenchHtml.match(
      /<script[^>]*id="recorded-rounds"[^>]*>([\s\S]*?)<\/script>/,
    );
    expect(embeddedMatch).not.toBeNull();
    const embeddedRounds = JSON.parse(embeddedMatch![1]!) as Record<
      string,
      unknown
    >;
    expect(Object.keys(embeddedRounds)).toHaveLength(5);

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
    ).rejects.toThrow(/What the settings make of a session/i);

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
      await expect(page.locator(".sl")).toBeVisible();
      await expect(page.getByRole("button", { name: "Spin" })).toBeDisabled();
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();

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
      await expect(page.locator(".sl")).toBeVisible();
      await expect(page.getByRole("button", { name: "Spin" })).toBeDisabled();
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();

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
      await expect(page.locator(".sl")).toBeVisible();
      await expect(page.getByRole("button", { name: "Spin" })).toBeDisabled();
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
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
      await page.clock.install();
      for (let run = 0; run < 2; run += 1) {
        await page.goto(`${staticServer.url}?check`);
        const box = page.locator("#mechanaria-check-result");
        for (let step = 0; step < 260; step += 1) {
          await page.clock.runFor(200);
          const text = (await box.textContent().catch(() => "")) ?? "";
          if (
            text.includes("Play the game") ||
            text.includes("Check refused")
          ) {
            break;
          }
        }
        await expect(box).toBeVisible();
        await expect(box).toContainText("Play the game");
        // Recorded-round buttons stay mounted and disabled during ?check so all page parts are active.
        const roundBtns = page.locator("#ds-rounds .ds-round-btn");
        expect(await roundBtns.count()).toBeGreaterThan(0);
        for (let b = 0; b < (await roundBtns.count()); b += 1) {
          await expect(roundBtns.nth(b)).toBeDisabled();
        }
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

  test("recorded-round buttons appear only on standalone pages, fit safe areas without overlaps across all 5 sizes, pay exact records, ignore clicks while running, and respect quiet losses", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      await page.goto(staticServer.url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 10_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);

      const roundsBar = page.locator("#ds-rounds");
      await expect(roundsBar).toBeVisible();
      const bigWinBtn = roundsBar.getByRole("button", { name: "Big win" });
      const specialBtn = roundsBar.getByRole("button", { name: "Special win" });
      await expect(bigWinBtn).toBeEnabled();
      await expect(specialBtn).toBeEnabled();

      // Info dialog explains that the round buttons play an ordinary round with a chosen result.
      await page.locator("#ds-info-btn").click();
      await expect(page.locator("#ds-info-pop")).toContainText(
        "The round buttons play an ordinary round with a chosen result.",
      );
      await page.keyboard.press("Escape");
      await expect(page.locator("#ds-info-pop")).toBeHidden();

      // No backdrop-filter on #ds-rounds or its buttons.
      const backdropViolations = await page.evaluate(() => {
        const bad: string[] = [];
        for (const el of document.querySelectorAll(
          "#ds-rounds, #ds-rounds *",
        )) {
          const cs = getComputedStyle(el);
          const bf =
            cs.getPropertyValue("backdrop-filter") ||
            cs.getPropertyValue("-webkit-backdrop-filter");
          if (bf && bf !== "none")
            bad.push(`${el.tagName}.${el.className}: ${bf}`);
        }
        return bad;
      });
      expect(backdropViolations).toEqual([]);

      // Read Sample Six's scene to compute exact viewport boxes for reels, buttons, and readouts.
      const sceneDoc = JSON.parse(
        await readFile(join(sampleSixDir, "scene/scene.json"), "utf8"),
      ) as unknown;
      const sampleScene = readScene(sceneDoc);
      const findElement = (
        list: readonly SceneElement[],
        id: string,
      ): SceneElement | undefined => {
        for (const el of list) {
          if (el.id === id) return el;
          const child = findElement(el.children, id);
          if (child) return child;
        }
        return undefined;
      };
      const collectSpriteIds = (el: SceneElement, out: string[]) => {
        out.push(el.id);
        for (const c of el.children) collectSpriteIds(c, out);
      };
      const gameBoxesAt = (vw: number, vh: number) => {
        const layout: SceneLayout =
          vh > vw && sampleScene.portrait ? sampleScene.portrait : sampleScene;
        const fit = fitScene({ width: vw, height: vh }, layout.size);
        const toScreen = (x: number, y: number) => ({
          x: fit.x + x * fit.scale,
          y: fit.y + y * fit.scale,
        });
        const boxes: {
          id: string;
          left: number;
          top: number;
          right: number;
          bottom: number;
        }[] = [];
        const g = layout.grid.opening;
        const gTL = toScreen(g.x, g.y);
        const gBR = toScreen(g.x + g.width, g.y + g.height);
        boxes.push({
          id: "reel-cells",
          left: gTL.x,
          top: gTL.y,
          right: gBR.x,
          bottom: gBR.y,
        });
        for (const id of [
          "spin-button",
          "bet-minus",
          "bet-plus",
          "balance-readout",
          "bet-readout",
          "win-readout",
        ]) {
          const el = findElement(layout.elements, id);
          if (!el) continue;
          const ids: string[] = [];
          collectSpriteIds(el, ids);
          let left = Infinity;
          let top = Infinity;
          let right = -Infinity;
          let bottom = -Infinity;
          for (const sid of ids) {
            const sp = layout.elementSprites.get(sid);
            if (!sp) continue;
            const { a, b, c, d, tx, ty } = sp.transform;
            const pts = [
              [0, 0],
              [sp.size.width, 0],
              [sp.size.width, sp.size.height],
              [0, sp.size.height],
            ] as const;
            for (const [px, py] of pts) {
              const sx = a * px + c * py + tx;
              const sy = b * px + d * py + ty;
              const p = toScreen(sx, sy);
              if (p.x < left) left = p.x;
              if (p.y < top) top = p.y;
              if (p.x > right) right = p.x;
              if (p.y > bottom) bottom = p.y;
            }
          }
          if (Number.isFinite(left)) {
            boxes.push({ id, left, top, right, bottom });
          }
        }
        return boxes;
      };

      // Check all 5 Verify viewports plus realistic notch safe-area insets.
      const viewports = [
        {
          width: 360,
          height: 640,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          width: 390,
          height: 844,
          insets: { top: 59, right: 0, bottom: 34, left: 0 },
        },
        {
          width: 892,
          height: 412,
          insets: { top: 0, right: 59, bottom: 21, left: 59 },
        },
        {
          width: 1280,
          height: 720,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          width: 1920,
          height: 1080,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
      ] as const;

      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.evaluate((insets) => {
          const root = document.documentElement.style;
          root.setProperty("--ds-safe-top", `${insets.top}px`);
          root.setProperty("--ds-safe-right", `${insets.right}px`);
          root.setProperty("--ds-safe-bottom", `${insets.bottom}px`);
          root.setProperty("--ds-safe-left", `${insets.left}px`);
        }, vp.insets);
        await page.waitForTimeout(100);

        const gameBoxes = gameBoxesAt(vp.width, vp.height);
        const check = await page.evaluate(
          ({ insets, boxes }) => {
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const bar = document
              .querySelector<HTMLElement>("#ds-rounds")!
              .getBoundingClientRect();
            const blocked = [...boxes];
            for (const sel of ["#ds-fs", "#ds-info-btn", ".sb-credit"]) {
              const el = document.querySelector<HTMLElement>(sel);
              if (!el) continue;
              const r = el.getBoundingClientRect();
              blocked.push({
                id: sel,
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
              });
            }
            const outOfSafe: string[] = [];
            if (bar.top < insets.top - 1)
              outOfSafe.push(`top ${bar.top} < ${insets.top}`);
            if (bar.left < insets.left - 1)
              outOfSafe.push(`left ${bar.left} < ${insets.left}`);
            if (bar.right > vw - insets.right + 1)
              outOfSafe.push(`right ${bar.right} > ${vw - insets.right}`);
            if (bar.bottom > vh - insets.bottom + 1)
              outOfSafe.push(`bottom ${bar.bottom} > ${vh - insets.bottom}`);

            const overlaps: string[] = [];
            for (const g of blocked) {
              if (
                bar.left < g.right &&
                bar.right > g.left &&
                bar.top < g.bottom &&
                bar.bottom > g.top
              ) {
                overlaps.push(g.id);
              }
            }
            return { outOfSafe, overlaps };
          },
          { insets: vp.insets, boxes: gameBoxes },
        );

        expect(
          check.outOfSafe,
          `rounds bar outside safe area at ${vp.width}x${vp.height}`,
        ).toEqual([]);
        expect(
          check.overlaps,
          `rounds bar overlaps game/chrome at ${vp.width}x${vp.height}`,
        ).toEqual([]);
      }

      // Reset to desktop size and test gameplay behavior.
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.evaluate(() => {
        const root = document.documentElement.style;
        root.removeProperty("--ds-safe-top");
        root.removeProperty("--ds-safe-right");
        root.removeProperty("--ds-safe-bottom");
        root.removeProperty("--ds-safe-left");
      });

      const readTabState = () =>
        page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          if (!key) return null;
          return JSON.parse(sessionStorage.getItem(key)!) as {
            balance: string;
            lastRound?: {
              outcome: string;
              bet: string;
              balance: string;
              round?: { total: string };
            };
          };
        });

      // Click "Big win" -> pays exact recorded 8x bet (800 at bet 100 => balance 100700).
      // While running, buttons are disabled and forced clicks do nothing.
      await bigWinBtn.click();
      await expect(bigWinBtn).toBeDisabled();
      await expect(specialBtn).toBeDisabled();
      await specialBtn.click({ force: true });
      await bigWinBtn.click({ force: true });
      // Blur button before pressing Space so skip runs cleanly, then verify exact payout.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      await page.keyboard.press("Space");
      await expect(bigWinBtn).toBeEnabled({ timeout: 15_000 });
      const afterBigWin = await readTabState();
      expect(afterBigWin?.balance).toBe("100700");
      expect(afterBigWin?.lastRound?.round?.total).toBe("8000000");

      // Keyboard reaches "Special win" and Enter plays the feature round (second look + exact payout).
      await specialBtn.focus();
      await expect(specialBtn).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(specialBtn).toBeDisabled();
      await expect(
        page.locator('#ds-bg .ds-bg-layer[data-look="second"]'),
      ).toHaveClass(/ds-bg-active/, { timeout: 10_000 });
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      });
      await page.keyboard.press("Space");
      await expect(specialBtn).toBeEnabled({ timeout: 15_000 });
      const afterFeature = await readTabState();
      expect(BigInt(afterFeature?.balance ?? "0")).toBeGreaterThan(100_700n);

      // A recorded losing round button pays 0 and never triggers celebration/second look (legal rule).
      const lossRoot = join(temp, "loss-btn-src");
      await mkdir(lossRoot, { recursive: true });
      const lossGame = await copyGame(lossRoot, "sample-six");
      const basePage = JSON.parse(
        await readFile(join(sampleSixDir, "page.json"), "utf8"),
      ) as Record<string, unknown>;
      await writeFile(
        join(lossGame, "page.json"),
        JSON.stringify({
          ...basePage,
          recordedRounds: [{ round: "loss", label: "Quiet <loss>" }],
        }),
      );
      const lossOut = join(temp, "loss-btn-out");
      await runBuild(lossGame, lossOut, true);
      const lossServer = await serveStatic(lossOut);
      try {
        await page.goto(lossServer.url);
        await expect(page.locator(".sl")).toHaveCount(0, { timeout: 10_000 });
        const quietBtn = page.locator("#ds-rounds .ds-round-btn").first();
        // Label is plain text, never parsed as markup.
        await expect(quietBtn).toHaveText("Quiet <loss>");
        await quietBtn.click();
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        });
        await page.keyboard.press("Space");
        await expect(quietBtn).toBeEnabled({ timeout: 15_000 });
        const afterLoss = await readTabState();
        expect(afterLoss?.balance).toBe("99900");
        expect(afterLoss?.lastRound?.round?.total).toBe("0");
        await expect(
          page.locator('#ds-bg .ds-bg-layer[data-look="second"].ds-bg-active'),
        ).toHaveCount(0);
      } finally {
        await lossServer.stop();
      }

      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("404 on any page part, standalone.json, or required image stops started systems, shows failure UI, and blocks spins", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    try {
      const cases = [
        {
          name: "page-host",
          pattern: "**/page-host*.js",
          fallbackAlert: true,
        },
        {
          name: "page-loading",
          pattern: "**/page-loading*.js",
          fallbackAlert: true,
        },
        {
          name: "page-borders",
          pattern: "**/page-borders*.js",
          fallbackAlert: false,
        },
        {
          name: "page-chrome",
          pattern: "**/page-chrome*.js",
          fallbackAlert: false,
        },
        {
          name: "page-rounds",
          pattern: "**/page-rounds*.js",
          fallbackAlert: false,
        },
        {
          name: "standalone-network",
          pattern: "**/standalone-network*.js",
          fallbackAlert: false,
        },
        {
          name: "standalone.json",
          pattern: "**/game/standalone.json",
          fallbackAlert: false,
        },
        {
          name: "required-image",
          pattern: "**/images/pictures/landscape-background.webp",
          fallbackAlert: false,
        },
      ] as const;

      for (const item of cases) {
        await page.route(item.pattern, async (route) => {
          await route.fulfill({ status: 404, body: "missing" });
        });
        await page.goto(staticServer.url);
        if (item.fallbackAlert) {
          const alert = page.locator('body > [role="alert"]');
          await expect(
            alert,
            `${item.name} must show fallback failure text`,
          ).toBeVisible({ timeout: 5_000 });
          await expect(alert).toContainText("The game cannot start.");
        } else {
          await expect(
            page.locator(".sl.sl-failed"),
            `${item.name} must show loading failure prompt`,
          ).toBeVisible({ timeout: 5_000 });
          await expect(page.locator(".sl-oops p")).toHaveText(
            "The game didn't load.",
          );
          await expect(page.locator(".sl-oops button")).toHaveText("Try again");
        }

        // Everything started before the failure must be stopped: no chrome/borders/rounds
        // left running and no enabled game buttons behind the failure screen.
        expect(
          await page
            .locator("#ds-bg, #ds-fs, #ds-info-btn, #ds-rounds")
            .count(),
          `${item.name} must tear down page UI`,
        ).toBe(0);
        expect(
          await page.locator(".page-buttons button").count(),
          `${item.name} must stop input buttons`,
        ).toBe(0);

        // Pressing Space behind the failure screen must never start a paid spin.
        const beforeState = await page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          return key ? sessionStorage.getItem(key) : null;
        });
        await page.keyboard.press("Space");
        await page.waitForTimeout(100);
        const afterState = await page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          return key ? sessionStorage.getItem(key) : null;
        });
        expect(
          afterState,
          `${item.name}: Space must not start a spin after failure`,
        ).toBe(beforeState);

        await page.unroute(item.pattern);
      }

      // Clicking "Try again" after unrouting recovers cleanly, blocks Space until loading
      // finishes, and accepts Space once the loading screen has closed.
      await page.locator(".sl-oops button").click();
      await expect(page.locator(".sl")).toBeVisible({ timeout: 5_000 });
      await page.keyboard.press("Space");
      await expect(page.locator(".sl")).toHaveCount(0, { timeout: 10_000 });
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      const afterLoad = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key
          ? (JSON.parse(sessionStorage.getItem(key)!) as {
              lastRound?: unknown;
            })
          : null;
      });
      expect(
        afterLoad?.lastRound,
        "Space during loading must not start a spin",
      ).toBeUndefined();
    } finally {
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("moves recorded-round buttons into the info window when no free space exists, works with keyboard, and stays open while busy", async ({
    browser,
  }) => {
    // Build a 5-button standalone game with NO info field in page.json (info window must still exist).
    const fiveRoot = join(temp, "five-btn-src");
    await mkdir(fiveRoot, { recursive: true });
    const fiveGame = await copyGame(fiveRoot, "sample-six");
    await writeFile(
      join(fiveGame, "page.json"),
      JSON.stringify({
        schemaVersion: 1,
        loading: false,
        borders: true,
        fullscreen: true,
        credit: true,
        recordedRounds: [
          { round: "big-win", label: "Big win" },
          { round: "feature", label: "Special win" },
          { round: "line-win", label: "Line win" },
          { round: "small-win", label: "Small win" },
          { round: "loss", label: "Quiet loss" },
        ],
      }),
    );
    const fiveOut = join(temp, "five-btn-out");
    await runBuild(fiveGame, fiveOut, true);
    const staticServer = await serveStatic(fiveOut);
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      const sceneDoc = JSON.parse(
        await readFile(join(sampleSixDir, "scene/scene.json"), "utf8"),
      ) as unknown;
      const sampleScene = readScene(sceneDoc);
      const findElement = (
        list: readonly SceneElement[],
        id: string,
      ): SceneElement | undefined => {
        for (const el of list) {
          if (el.id === id) return el;
          const child = findElement(el.children, id);
          if (child) return child;
        }
        return undefined;
      };
      const collectSpriteIds = (el: SceneElement, out: string[]) => {
        out.push(el.id);
        for (const c of el.children) collectSpriteIds(c, out);
      };
      const gameBoxesAt = (vw: number, vh: number) => {
        const layout: SceneLayout =
          vh > vw && sampleScene.portrait ? sampleScene.portrait : sampleScene;
        const fit = fitScene({ width: vw, height: vh }, layout.size);
        const toScreen = (x: number, y: number) => ({
          x: fit.x + x * fit.scale,
          y: fit.y + y * fit.scale,
        });
        const boxes: {
          id: string;
          left: number;
          top: number;
          right: number;
          bottom: number;
        }[] = [];
        const g = layout.grid.opening;
        const gTL = toScreen(g.x, g.y);
        const gBR = toScreen(g.x + g.width, g.y + g.height);
        boxes.push({
          id: "reel-cells",
          left: gTL.x,
          top: gTL.y,
          right: gBR.x,
          bottom: gBR.y,
        });
        for (const id of [
          "spin-button",
          "bet-minus",
          "bet-plus",
          "balance-readout",
          "bet-readout",
          "win-readout",
        ]) {
          const el = findElement(layout.elements, id);
          if (!el) continue;
          const ids: string[] = [];
          collectSpriteIds(el, ids);
          let left = Infinity;
          let top = Infinity;
          let right = -Infinity;
          let bottom = -Infinity;
          for (const sid of ids) {
            const sp = layout.elementSprites.get(sid);
            if (!sp) continue;
            const { a, b, c, d, tx, ty } = sp.transform;
            const pts = [
              [0, 0],
              [sp.size.width, 0],
              [sp.size.width, sp.size.height],
              [0, sp.size.height],
            ] as const;
            for (const [px, py] of pts) {
              const p = toScreen(a * px + c * py + tx, b * px + d * py + ty);
              if (p.x < left) left = p.x;
              if (p.y < top) top = p.y;
              if (p.x > right) right = p.x;
              if (p.y > bottom) bottom = p.y;
            }
          }
          if (Number.isFinite(left)) {
            boxes.push({ id, left, top, right, bottom });
          }
        }
        return boxes;
      };

      await page.goto(staticServer.url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 10_000,
      });
      // Even with no `info` in page.json, info button & window must exist for recorded rounds.
      await expect(page.locator("#ds-info-btn")).toBeVisible();

      const cases = [
        {
          label: "480x270 notch",
          width: 480,
          height: 270,
          insets: { top: 0, right: 59, bottom: 0, left: 59 },
        },
        {
          label: "270x480 turned",
          width: 270,
          height: 480,
          insets: { top: 59, right: 0, bottom: 34, left: 0 },
        },
        {
          label: "320x568 five buttons",
          width: 320,
          height: 568,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          label: "568x320 turned",
          width: 568,
          height: 320,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          label: "768x1024",
          width: 768,
          height: 1024,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
        {
          label: "1024x768 turned",
          width: 1024,
          height: 768,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
        },
      ] as const;

      for (const vp of cases) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.evaluate((insets) => {
          const root = document.documentElement.style;
          root.setProperty("--ds-safe-top", `${insets.top}px`);
          root.setProperty("--ds-safe-right", `${insets.right}px`);
          root.setProperty("--ds-safe-bottom", `${insets.bottom}px`);
          root.setProperty("--ds-safe-left", `${insets.left}px`);
        }, vp.insets);
        await page.waitForFunction(
          ([w, h]) => window.innerWidth === w && window.innerHeight === h,
          [vp.width, vp.height] as const,
        );

        const boxes = gameBoxesAt(vp.width, vp.height);
        await expect
          .poll(
            () =>
              page.evaluate(
                ({ insets, gameBoxes }) => {
                  const bar =
                    document.querySelector<HTMLElement>("#ds-rounds")!;
                  const inInfo = Boolean(bar.closest("#ds-info-pop"));
                  if (inInfo) {
                    return {
                      outOfSafe: [] as string[],
                      overlaps: [] as string[],
                    };
                  }
                  const vw = window.innerWidth;
                  const vh = window.innerHeight;
                  const r = bar.getBoundingClientRect();
                  const outOfSafe: string[] = [];
                  if (r.top < insets.top - 1) outOfSafe.push(`top ${r.top}`);
                  if (r.left < insets.left - 1)
                    outOfSafe.push(`left ${r.left}`);
                  if (r.right > vw - insets.right + 1)
                    outOfSafe.push(`right ${r.right}`);
                  if (r.bottom > vh - insets.bottom + 1)
                    outOfSafe.push(`bottom ${r.bottom}`);
                  const blocked = [...gameBoxes];
                  for (const sel of ["#ds-fs", "#ds-info-btn", ".sb-credit"]) {
                    const el = document.querySelector<HTMLElement>(sel);
                    if (!el) continue;
                    const cr = el.getBoundingClientRect();
                    blocked.push({
                      id: sel,
                      left: cr.left,
                      top: cr.top,
                      right: cr.right,
                      bottom: cr.bottom,
                    });
                  }
                  const overlaps: string[] = [];
                  for (const g of blocked) {
                    if (
                      r.left < g.right &&
                      r.right > g.left &&
                      r.top < g.bottom &&
                      r.bottom > g.top
                    ) {
                      overlaps.push(g.id);
                    }
                  }
                  return { outOfSafe, overlaps };
                },
                { insets: vp.insets, gameBoxes: boxes },
              ),
            { message: `${vp.label}: must fit safe area with no overlaps` },
          )
          .toEqual({ outOfSafe: [], overlaps: [] });
      }

      // On smallest phone size (320x568 with 5 buttons), buttons live in #ds-info-pop.
      await page.setViewportSize({ width: 320, height: 568 });
      await page.evaluate(() => {
        const root = document.documentElement.style;
        root.removeProperty("--ds-safe-top");
        root.removeProperty("--ds-safe-right");
        root.removeProperty("--ds-safe-bottom");
        root.removeProperty("--ds-safe-left");
      });
      await page.waitForFunction(() =>
        Boolean(document.querySelector("#ds-info-pop #ds-rounds")),
      );

      // Keyboard workflow: open info window -> activate "Big win" -> window closes before
      // round completes, focus returns to #ds-info-btn, and the exact recorded round pays.
      const infoBtn = page.locator("#ds-info-btn");
      await infoBtn.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      const bigWinInInfo = page.locator(
        '#ds-info-pop #ds-rounds button[data-round="big-win"]',
      );
      await bigWinInInfo.focus();
      await expect(bigWinInInfo).toBeFocused();
      await page.keyboard.press("Enter");

      // Window closes immediately so the round can be seen, and focus returns to #ds-info-btn.
      await expect(page.locator("#ds-info-pop")).toBeHidden();
      await expect(infoBtn).toBeFocused();

      // While the round is running, re-opening the info window shows disabled buttons;
      // pressing one does nothing and leaves the info window open.
      await infoBtn.click();
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      const featureInInfo = page.locator(
        '#ds-info-pop #ds-rounds button[data-round="feature"]',
      );
      await expect(featureInInfo).toBeDisabled();
      await featureInInfo.click({ force: true });
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator("#ds-info-pop")).toBeHidden();

      // Finish the Big win round and confirm exact payout (8x = 800 on bet 100 -> 100700).
      await infoBtn.evaluate((el) => el.blur());
      await page.keyboard.press("Space");
      await expect(bigWinInInfo).toBeEnabled({ timeout: 15_000 });
      const stateAfter = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key
          ? (JSON.parse(sessionStorage.getItem(key)!) as {
              balance: string;
              lastRound?: { round?: { total: string } };
            })
          : null;
      });
      expect(stateAfter?.balance).toBe("100700");
      expect(stateAfter?.lastRound?.round?.total).toBe("8000000");
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });
});
