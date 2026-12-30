import { execFile } from "node:child_process";
import { createServer as createHttpServer, type Server } from "node:http";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { toMinorUnits } from "mechanaria-engine-core/wire";
import {
  fitScene,
  readScene,
  type Scene,
  type SceneElement,
  type SceneLayout,
} from "mechanaria-engine-frontend/scene";
import sharp from "sharp";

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

async function serveStatic(
  dir: string,
  overrides?: Readonly<Record<string, string | Buffer>>,
): Promise<{
  readonly url: string;
  readonly stop: () => Promise<void>;
}> {
  const root = resolve(dir);
  const server: Server = createHttpServer((req, res) => {
    const raw = (req.url ?? "/").split("?", 1)[0] ?? "/";
    const rel = raw === "/" ? "index.html" : raw.replace(/^\/+/, "");
    if (overrides && Object.hasOwn(overrides, rel)) {
      const value = overrides[rel]!;
      res.writeHead(200, {
        "content-type": mimeTypes[extname(rel)] ?? "application/octet-stream",
      });
      res.end(value);
      return;
    }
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

function findSceneElement(
  list: readonly SceneElement[],
  id: string,
): SceneElement | undefined {
  for (const el of list) {
    if (el.id === id) return el;
    const child = findSceneElement(el.children, id);
    if (child) return child;
  }
  return undefined;
}

function collectSpriteIds(el: SceneElement, out: string[]) {
  out.push(el.id);
  for (const c of el.children) collectSpriteIds(c, out);
}

function gameBoxesAt(sampleScene: Scene, vw: number, vh: number) {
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
    "game-logo",
    "spin-button",
    "bet-minus",
    "bet-plus",
    "balance-readout",
    "bet-readout",
    "win-readout",
  ]) {
    const el = findSceneElement(layout.elements, id);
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
}

async function assertNoBackdropFilterOverCanvas(page: Page, state: string) {
  const violations = await page.evaluate(() => {
    const bad: string[] = [];
    for (const el of document.querySelectorAll("*")) {
      if (el.id === "ds-bg" || el.closest("#ds-bg")) continue;
      for (const pseudo of [null, "::before", "::after"] as const) {
        const cs = getComputedStyle(el, pseudo);
        const bf =
          cs.getPropertyValue("backdrop-filter") ||
          cs.getPropertyValue("-webkit-backdrop-filter");
        if (bf && bf !== "none") {
          bad.push(
            `${el.tagName}#${el.id}.${String(el.className)}${pseudo ?? ""}: ${bf}`,
          );
        }
      }
    }
    return bad;
  });
  expect(
    violations,
    `backdrop-filter forbidden over canvas (${state})`,
  ).toEqual([]);
}

async function pixelDiffFraction(a: Buffer, b: Buffer): Promise<number> {
  const ra = await sharp(a).ensureAlpha().raw().toBuffer();
  const rb = await sharp(b).ensureAlpha().raw().toBuffer();
  const len = Math.min(ra.length, rb.length);
  const pixels = len / 4;
  let diff = 0;
  for (let i = 0; i < len; i += 4) {
    if (
      Math.abs(ra[i]! - rb[i]!) > 12 ||
      Math.abs(ra[i + 1]! - rb[i + 1]!) > 12 ||
      Math.abs(ra[i + 2]! - rb[i + 2]!) > 12
    ) {
      diff += 1;
    }
  }
  return pixels > 0 ? diff / pixels : 1;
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
  test.describe.configure({ mode: "default" });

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
    await runBuild(sampleSixDir, standaloneOut, true);
    await runBuild(sampleSixDir, serverOut, false);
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
  });

  test("plays 50 rounds offline, keeps balance and last grid on the rendered page across reload, and recovers from corrupt tab state", async ({
    browser,
  }) => {
    const sampleScene = readScene(
      JSON.parse(
        await readFile(join(sampleSixDir, "scene/scene.json"), "utf8"),
      ) as unknown,
    );
    const boxes480 = gameBoxesAt(sampleScene, 480, 270);
    const toClip = (id: string, inset = 0) => {
      const b = boxes480.find((box) => box.id === id);
      if (!b) throw new Error(`Missing box ${id}`);
      const x = Math.max(0, Math.floor(b.left) + inset);
      const y = Math.max(0, Math.floor(b.top) + inset);
      const width = Math.max(4, Math.ceil(b.right) - x - inset);
      const height = Math.max(4, Math.ceil(b.bottom) - y - inset);
      return { x, y, width, height };
    };
    const gridClip = toClip("reel-cells", 2);
    const balanceClip = toClip("balance-readout", 0);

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

      type StoredTabState = {
        balance: string;
        lastRound?: {
          outcome: string;
          requestId: string;
          bet: string;
          balance: string;
          round?: { wager: string; total: string; events: unknown[] };
        };
      };
      const readTab = () =>
        page.evaluate(() => {
          const key = Object.keys(sessionStorage).find((k) =>
            k.startsWith("mechanaria:standalone:"),
          );
          const raw = key ? sessionStorage.getItem(key) : null;
          return raw ? (JSON.parse(raw) as StoredTabState) : null;
        });

      const initialState = await readTab();
      expect(initialState?.balance).toBe("100000");
      const startBalance = BigInt(initialState!.balance);

      // Switch the browser offline and play 50 distinct rounds, counting every started
      // and settled spin and checking exact bet/win accounting on every round.
      await ctx.setOffline(true);
      const raise = page.getByRole("button", {
        name: "Raise the bet",
        exact: true,
      });
      const seenRequestIds = new Set<string>();
      let prevRequestId: string | undefined;
      let prevBalance = startBalance;
      let totalBet = 0n;
      let totalWon = 0n;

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

        const current = await readTab();
        expect(current?.lastRound?.outcome, `round ${i + 1} must settle`).toBe(
          "settled",
        );
        const reqId = current!.lastRound!.requestId;
        expect(
          reqId,
          `round ${i + 1} must start a new spin with a distinct requestId`,
        ).not.toBe(prevRequestId);
        expect(
          seenRequestIds.has(reqId),
          `round ${i + 1} requestId must not repeat`,
        ).toBe(false);
        seenRequestIds.add(reqId);
        prevRequestId = reqId;

        const bet = BigInt(current!.lastRound!.bet);
        const round = current!.lastRound!.round!;
        const winStr = toMinorUnits(
          round.total,
          current!.lastRound!.bet,
          round.wager,
        );
        expect(
          winStr,
          `round ${i + 1} payout must be whole minor units`,
        ).toBeDefined();
        const won = BigInt(winStr!);
        const nextBalance = BigInt(current!.balance);
        expect(
          nextBalance,
          `round ${i + 1} balance must equal previous - bet + won`,
        ).toBe(prevBalance - bet + won);
        totalBet += bet;
        totalWon += won;
        prevBalance = nextBalance;
      }
      expect(seenRequestIds.size).toBe(50);
      expect(prevBalance).toBe(startBalance - totalBet + totalWon);
      expect(watcher.problems).toEqual([]);

      // Let idle animations settle and capture the ACTUAL rendered reel grid and balance readout.
      await page.clock.runFor(500);
      const beforeGridPng = await page.screenshot({ clip: gridClip });
      const beforeBalancePng = await page.screenshot({ clip: balanceClip });
      const beforeReload = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key ? sessionStorage.getItem(key) : null;
      });
      expect(beforeReload).not.toBeNull();

      // Re-enable static file serving (still NO API server) and reload:
      // both stored state AND the actual rendered last grid & balance on the page must match.
      await ctx.setOffline(false);
      await page.reload();
      await expect(page.locator(".sl")).toBeVisible();
      await expect(page.getByRole("button", { name: "Spin" })).toBeDisabled();
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled();
      await page.clock.runFor(500);

      const afterReload = await page.evaluate(() => {
        const key = Object.keys(sessionStorage).find((k) =>
          k.startsWith("mechanaria:standalone:"),
        );
        return key ? sessionStorage.getItem(key) : null;
      });
      expect(afterReload).toBe(beforeReload);

      const afterGridPng = await page.screenshot({ clip: gridClip });
      const afterBalancePng = await page.screenshot({ clip: balanceClip });
      expect(
        await pixelDiffFraction(beforeGridPng, afterGridPng),
        "rendered last reel grid on the page must match across reload",
      ).toBeLessThan(0.01);
      expect(
        await pixelDiffFraction(beforeBalancePng, afterBalancePng),
        "rendered balance readout on the page must match across reload",
      ).toBeLessThan(0.01);

      // Corrupt tab storage -> reloads cleanly with startBalance, fresh rendered state, and zero errors.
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
      await page.clock.runFor(500);
      const recovered = await readTab();
      expect(recovered?.balance).toBe("100000");
      if (prevBalance !== startBalance) {
        const resetBalancePng = await page.screenshot({ clip: balanceClip });
        expect(
          await pixelDiffFraction(beforeBalancePng, resetBalancePng),
          "rendered balance clip must visibly change when balance resets to startBalance",
        ).toBeGreaterThan(0.005);
      }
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
      viewport: { width: 225, height: 400 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      await page.clock.install();
      for (let run = 0; run < 2; run += 1) {
        await page.goto(`${staticServer.url}?check`);
        const box = page.locator("#mechanaria-check-result");
        for (let step = 0; step < 140; step += 1) {
          await page.clock.runFor(500);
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

  test("recorded-round buttons fit safe areas without overlaps across all 5 sizes, explain chosen results, and use no backdrop-filter in any state", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      // Hold one image briefly so we can verify no backdrop-filter during the loading state.
      let releaseHold: (() => void) | undefined;
      let heldOnce = false;
      await page.route(
        "**/images/pictures/landscape-background.webp",
        async (route) => {
          if (!heldOnce) {
            heldOnce = true;
            await new Promise<void>((resolve) => {
              releaseHold = resolve;
            });
          }
          await route.continue();
        },
      );
      await page.goto(staticServer.url);
      await expect(page.locator(".sl")).toBeVisible();
      await assertNoBackdropFilterOverCanvas(page, "loading");
      releaseHold?.();

      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 10_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);
      await assertNoBackdropFilterOverCanvas(page, "playing");

      const roundsBar = page.locator("#ds-rounds");
      await expect(roundsBar).toBeVisible();
      const bigWinBtn = roundsBar.getByRole("button", { name: "Big win" });
      const specialBtn = roundsBar.getByRole("button", { name: "Special win" });
      await expect(bigWinBtn).toBeEnabled();
      await expect(specialBtn).toBeEnabled();

      // Info dialog explains that the round buttons play an ordinary round with a chosen result.
      await page.locator("#ds-info-btn").click();
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await expect(page.locator("#ds-info-pop")).toContainText(
        "The round buttons play an ordinary round with a chosen result.",
      );
      await assertNoBackdropFilterOverCanvas(page, "window open");
      await page.keyboard.press("Escape");
      await expect(page.locator("#ds-info-pop")).toBeHidden();

      // Check every element and pseudo-element over the canvas while buttons are actively pressed (:active).
      for (const target of [
        { label: "info button", locator: page.locator("#ds-info-btn") },
        { label: "fullscreen button", locator: page.locator("#ds-fs") },
        { label: "recorded-round button", locator: bigWinBtn },
      ]) {
        const box = await target.locator.boundingBox();
        expect(box, `${target.label} must have a bounding box`).not.toBeNull();
        await page.mouse.move(
          box!.x + box!.width / 2,
          box!.y + box!.height / 2,
        );
        await page.mouse.down();
        try {
          await assertNoBackdropFilterOverCanvas(
            page,
            `button pressed: ${target.label}`,
          );
        } finally {
          // Move away before releasing so the probe press doesn't trigger a click/spin.
          await page.mouse.move(0, 0);
          await page.mouse.up();
        }
      }

      const sampleScene = readScene(
        JSON.parse(
          await readFile(join(sampleSixDir, "scene/scene.json"), "utf8"),
        ) as unknown,
      );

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
        await page.waitForFunction(
          ([w, h]) => window.innerWidth === w && window.innerHeight === h,
          [vp.width, vp.height] as const,
        );

        const gameBoxes = gameBoxesAt(sampleScene, vp.width, vp.height);
        await expect
          .poll(
            () =>
              page.evaluate(
                ({ insets, boxes }) => {
                  const vw = window.innerWidth;
                  const vh = window.innerHeight;
                  const barEl =
                    document.querySelector<HTMLElement>("#ds-rounds")!;
                  if (barEl.closest("#ds-info-pop")) {
                    return {
                      outOfSafe: [] as string[],
                      overlaps: [] as string[],
                    };
                  }
                  const bar = barEl.getBoundingClientRect();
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
                    outOfSafe.push(
                      `bottom ${bar.bottom} > ${vh - insets.bottom}`,
                    );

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
              ),
            {
              message: `rounds bar must fit safe area with no overlaps at ${vp.width}x${vp.height}`,
            },
          )
          .toEqual({ outOfSafe: [], overlaps: [] });
      }

      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("recorded-round buttons pay exact records, ignore clicks while running, and support keyboard", async ({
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
      const bigWinBtn = roundsBar.getByRole("button", { name: "Big win" });
      const specialBtn = roundsBar.getByRole("button", { name: "Special win" });
      await expect(bigWinBtn).toBeEnabled();
      await expect(specialBtn).toBeEnabled();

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
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("recorded-round quiet loss button renders plain text, pays 0, and triggers no celebration", async ({
    browser,
  }) => {
    const basePage = JSON.parse(
      await readFile(join(sampleSixDir, "page.json"), "utf8"),
    ) as Record<string, unknown>;
    const lossServer = await serveStatic(standaloneOut, {
      "game/page.json": JSON.stringify({
        ...basePage,
        recordedRounds: [{ round: "loss", label: "Quiet <loss>" }],
      }),
    });
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      await page.goto(lossServer.url);
      await expect(page.getByRole("button", { name: "Spin" })).toBeEnabled({
        timeout: 10_000,
      });
      await expect(page.locator(".sl")).toHaveCount(0);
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
      const afterLoss = await page.evaluate(() => {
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
      expect(afterLoss?.balance).toBe("99900");
      expect(afterLoss?.lastRound?.round?.total).toBe("0");
      await expect(
        page.locator('#ds-bg .ds-bg-layer[data-look="second"].ds-bg-active'),
      ).toHaveCount(0);
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await lossServer.stop();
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
          if (item.name === "standalone.json") {
            // Point 6a: after failure, loading animation loop must stop (0 mutations).
            const mutations = await page.evaluate(
              () =>
                new Promise<number>((resolve) => {
                  const root = document.querySelector(".sl")!;
                  let count = 0;
                  const obs = new MutationObserver((records) => {
                    count += records.length;
                  });
                  obs.observe(root, {
                    attributes: true,
                    subtree: true,
                  });
                  let frames = 0;
                  const step = () => {
                    frames += 1;
                    if (frames >= 12) {
                      obs.disconnect();
                      resolve(count);
                    } else {
                      requestAnimationFrame(step);
                    }
                  };
                  requestAnimationFrame(step);
                }),
            );
            expect(
              mutations,
              "failed loading screen must stop its animation loop (0 DOM changes)",
            ).toBe(0);
          }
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
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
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
    // Serve a 5-button standalone page with NO info field and loading: false (info window must still exist).
    const baseHtml = await readFile(join(standaloneOut, "index.html"), "utf8");
    const baseStandalone = JSON.parse(
      await readFile(join(standaloneOut, "game/standalone.json"), "utf8"),
    ) as { recordedRounds?: Record<string, unknown> };
    const [lineWin, smallWin] = await Promise.all([
      readFile(join(sampleSixDir, "math/rounds/line-win.json"), "utf8").then(
        (s) => JSON.parse(s) as unknown,
      ),
      readFile(join(sampleSixDir, "math/rounds/small-win.json"), "utf8").then(
        (s) => JSON.parse(s) as unknown,
      ),
    ]);
    const staticServer = await serveStatic(standaloneOut, {
      "index.html": baseHtml.replace(
        /<style id="mechanaria-page-boot"[^>]*>[\s\S]*?<\/style>/,
        "",
      ),
      "game/page.json": JSON.stringify({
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
      "game/standalone.json": JSON.stringify({
        ...baseStandalone,
        recordedRounds: {
          ...baseStandalone.recordedRounds,
          "line-win": lineWin,
          "small-win": smallWin,
        },
      }),
    });
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    const watcher = watchErrors(page);
    try {
      const sampleScene = readScene(
        JSON.parse(
          await readFile(join(sampleSixDir, "scene/scene.json"), "utf8"),
        ) as unknown,
      );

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

        const boxes = gameBoxesAt(sampleScene, vp.width, vp.height);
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

      // Keyboard workflow at 360x640: open info window -> focus "Big win" -> press Space.
      // Space must activate the focused recorded-round button (closing the window and
      // playing Big win), never steal Space to play an ordinary spin behind the open window.
      await page.setViewportSize({ width: 360, height: 640 });
      await page.waitForFunction(() =>
        Boolean(document.querySelector("#ds-info-pop #ds-rounds")),
      );
      const infoBtn = page.locator("#ds-info-btn");
      await infoBtn.focus();
      await page.keyboard.press("Space");
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      const bigWinInInfo = page.locator(
        '#ds-info-pop #ds-rounds button[data-round="big-win"]',
      );
      await bigWinInInfo.focus();
      await expect(bigWinInInfo).toBeFocused();
      await page.keyboard.press("Space");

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

      // Also verify Enter at 320x568 closes the window and runs the chosen round.
      await page.setViewportSize({ width: 320, height: 568 });
      await page.waitForFunction(() =>
        Boolean(document.querySelector("#ds-info-pop #ds-rounds")),
      );
      await infoBtn.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#ds-info-pop.ds-open")).toBeVisible();
      await bigWinInInfo.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#ds-info-pop")).toBeHidden();
      await expect(infoBtn).toBeFocused();
      await infoBtn.evaluate((el) => el.blur());
      await page.keyboard.press("Space");
      await expect(bigWinInInfo).toBeEnabled({ timeout: 15_000 });
      const stateAfterEnter = await page.evaluate(() => {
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
      expect(stateAfterEnter?.balance).toBe("101400");
      expect(stateAfterEnter?.lastRound?.round?.total).toBe("8000000");
      expect(watcher.problems).toEqual([]);
    } finally {
      watcher.stop();
      await ctx.close();
      await staticServer.stop();
    }
  });

  test("refusing sessionStorage logs one warning, zero console errors, and keeps playing in memory", async ({
    browser,
  }) => {
    const staticServer = await serveStatic(standaloneOut);
    const ctx = await browser.newContext({
      viewport: { width: 480, height: 270 },
    });
    const page = await ctx.newPage();
    const warnings: string[] = [];
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "warning") warnings.push(msg.text());
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    try {
      await page.addInitScript(() => {
        Storage.prototype.setItem = function () {
          throw new DOMException(
            "QuotaExceededError",
            "QuotaExceededError",
          );
        };
      });
      await page.clock.install();
      await page.goto(staticServer.url);
      await page.clock.runFor(4000);
      await expect(page.locator(".sl")).toHaveCount(0);
      const raise = page.getByRole("button", {
        name: "Raise the bet",
        exact: true,
      });
      await expect(raise).toBeEnabled();

      // Play two full spins cleanly in memory with throwing sessionStorage.
      for (let i = 0; i < 2; i += 1) {
        await page.keyboard.press("Space");
        await page.clock.runFor(100);
        await expect(raise).toBeDisabled();
        await page.keyboard.press("Space");
        for (let step = 0; step < 30; step += 1) {
          if (await raise.isEnabled()) break;
          await page.clock.runFor(200);
        }
        await expect(raise).toBeEnabled();
      }

      expect(
        errors,
        "refusing sessionStorage must produce zero console errors",
      ).toEqual([]);
      expect(
        warnings.length,
        `refusing sessionStorage must warn exactly once (got: ${warnings.join(" | ")})`,
      ).toBe(1);
    } finally {
      await ctx.close();
      await staticServer.stop();
    }
  });
});
