import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
import {
  createServer as createHttpServer,
  request as httpRequest,
  type Server,
} from "node:http";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import {
  framesColumnsForCount,
  makePictureId,
} from "@slotbench/animatica-document";
import type { Frames, MotionDocument } from "@slotbench/motion";
import type { PixelPicture } from "@slotbench/pictures";
import sharp from "sharp";
import {
  buildSheetFromSource,
  packTurnSource,
} from "../server/frames-sheet.ts";
import { sha256Buffer } from "../server/json-file.ts";
import { openSceneFolder } from "../server/scene-folder.ts";

const execFileAsync = promisify(execFile);

const repoRoot = resolve(import.meta.dirname, "../../..");
const pocketLinesDir = join(
  repoRoot,
  "libs",
  "mechanaria",
  "games",
  "pocket-lines",
);
const buildGameScript = join(
  repoRoot,
  "apps",
  "mechanaria",
  "client",
  "build-game.mjs",
);
const mechanariaServerProgram = join(
  repoRoot,
  "apps",
  "mechanaria",
  "server",
  "src",
  "played.test-support.ts",
);

const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".wav": "audio/wav",
};

function makeDistinctCoinCutout(side: number): PixelPicture {
  const data = new Uint8Array(side * side * 4);
  const cx = side / 2;
  const cy = side / 2;
  const r = side * 0.4;
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d = Math.hypot(dx, dy);
      if (d <= r) {
        const idx = (y * side + x) * 4;
        // High-contrast magenta + cyan coin so its drawn pixels stand out clearly on Pocket Lines' dark teal reels.
        const inner = d < r * 0.55;
        data[idx] = inner ? 20 : 250;
        data[idx + 1] = inner ? 245 : 30;
        data[idx + 2] = inner ? 255 : 225;
        data[idx + 3] = 255;
      }
    }
  }
  return { width: side, height: side, data };
}

async function listFilesRecursive(
  dir: string,
  prefix = "",
): Promise<readonly string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(join(dir, entry.name), rel)));
    } else {
      out.push(rel);
    }
  }
  return out;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const sock = createSocket();
    sock.once("error", reject);
    sock.listen(0, "127.0.0.1", () => {
      const addr = sock.address();
      if (!addr || typeof addr === "string") {
        sock.close(() => {
          reject(new Error("Could not pick a free port."));
        });
        return;
      }
      const { port } = addr;
      sock.close(() => {
        resolvePort(port);
      });
    });
  });
}

async function startMechanariaGameServer(
  gameFolder: string,
  dataDir: string,
  port: number,
): Promise<{ readonly close: () => Promise<void> }> {
  let output = "";
  const child: ChildProcess = spawn(process.execPath, [
    mechanariaServerProgram,
    "--data",
    dataDir,
    "--port",
    port.toString(),
    "--game",
    gameFolder,
    "--rounds",
    "win",
  ]);
  await new Promise<void>((resolveReady, rejectReady) => {
    const onData = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (
        output.includes("http://") ||
        output.includes("listening") ||
        output.includes(port.toString())
      ) {
        cleanup();
        resolveReady();
      }
    };
    const onExit = (code: number | null) => {
      cleanup();
      rejectReady(
        new Error(
          `Mechanaria game server exited early (${String(code)}): ${output}`,
        ),
      );
    };
    const cleanup = () => {
      child.stdout?.off("data", onData);
      child.stderr?.off("data", onData);
      child.off("exit", onExit);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
  });

  return {
    async close() {
      if (child.exitCode === null) {
        const closed = once(child, "close");
        child.kill("SIGKILL");
        await closed;
      }
    },
  };
}

async function startPublishedStaticServer(
  rootDir: string,
  apiPort: number,
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> {
  const server: Server = createHttpServer((req, res) => {
    const rawUrl = req.url ?? "/";
    if (rawUrl.startsWith("/api")) {
      const upstream = httpRequest(
        {
          host: "127.0.0.1",
          port: apiPort,
          method: req.method ?? "GET",
          path: rawUrl,
          headers: { ...req.headers, host: `127.0.0.1:${apiPort.toString()}` },
        },
        (upRes) => {
          res.writeHead(upRes.statusCode ?? 502, upRes.headers);
          upRes.pipe(res);
        },
      );
      upstream.on("error", (err) => {
        res.writeHead(502, { "content-type": "text/plain" });
        res.end(err.message);
      });
      req.pipe(upstream);
      return;
    }

    const cleanPath = rawUrl.split("?")[0] ?? "/";
    const rel =
      cleanPath === "/" ? "index.html" : cleanPath.replace(/^\/+/, "");
    const full = resolve(rootDir, rel);
    if (!full.startsWith(resolve(rootDir))) {
      res.writeHead(403).end();
      return;
    }
    void (async () => {
      try {
        const info = await stat(full);
        if (!info.isFile()) {
          res.writeHead(404).end();
          return;
        }
        const bytes = await readFile(full);
        res.writeHead(200, {
          "content-type": MIME[extname(full)] ?? "application/octet-stream",
          "cache-control": "no-store",
        });
        res.end(bytes);
      } catch {
        res.writeHead(404).end();
      }
    })();
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      resolveListen();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Static server failed to bind.");
  }
  return {
    url: `http://127.0.0.1:${addr.port.toString()}/`,
    async close() {
      await new Promise<void>((resolveClose) => {
        server.close(() => {
          resolveClose();
        });
      });
    },
  };
}

async function prepareGameWithFramesSheet(
  tempRoot: string,
  tag: "webp" | "png",
  sheetPng: Buffer,
  sourcePng: Buffer,
  sourceMeta: {
    readonly frames: number;
    readonly columns: number;
    readonly frameWidth: number;
    readonly frameHeight: number;
    readonly maxVisibleSide: number;
  },
): Promise<{
  readonly gameFolder: string;
  readonly publishedDir: string;
  readonly sheetId: string;
  readonly sourceFile: string;
}> {
  const repoDir = join(tempRoot, `repo-${tag}`);
  const gameFolder = join(repoDir, "games", "pocket-lines");
  await mkdir(gameFolder, { recursive: true });
  for (const entry of ["game.json", "scene", "assets", "math"]) {
    await cp(join(pocketLinesDir, entry), join(gameFolder, entry), {
      recursive: true,
    });
  }

  const store = await openSceneFolder(repoDir, gameFolder);
  const opened = await store.open();
  const sheetId = makePictureId({ kind: "scene" }, sha256Buffer(sheetPng));

  const framesWinClip: Frames = {
    kind: "frames",
    id: "win-sparkle",
    name: "win-sparkle",
    place: { kind: "game" },
    length: 3000,
    sheet: sheetId,
    count: 8,
    columns: framesColumnsForCount(8),
    fps: 16,
    repeat: true,
  };

  const baseMotion: MotionDocument = opened.motion ?? {
    schemaVersion: 1,
    rigs: [],
    clips: [],
  };
  const nextMotion: MotionDocument = {
    ...baseMotion,
    clips: [
      ...baseMotion.clips.filter((c) => c.id !== "win-sparkle"),
      framesWinClip,
    ],
  };

  const added = await store.addPictures({
    revision: opened.revision,
    pictures: [
      {
        subject: { kind: "scene" },
        png: sheetPng,
        deliveryFormat: tag,
        framesRecord: {
          kind: "turn",
          subject: "A gold coin with a bright mark",
          art: { style: "Flat shapes without outlines." },
          seed: 452101,
          count: 8,
          size: 160,
          sourcePng,
          source: sourceMeta,
        },
      },
    ],
    motion: nextMotion,
  });
  if (!added.ok) {
    throw new Error(`Failed to add ${tag} frames sheet: ${added.message}`);
  }
  const sourceFile = added.framesRecords?.[sheetId]?.source.file ?? "";

  const publishedDir = join(tempRoot, `published-${tag}`);
  await execFileAsync(process.execPath, [buildGameScript], {
    cwd: repoRoot,
    env: {
      ...process.env,
      MECHANARIA_GAME: gameFolder,
      MECHANARIA_OUT: publishedDir,
    },
  });

  return { gameFolder, publishedDir, sheetId, sourceFile };
}

async function captureMechanariaWinFrame(
  page: Page,
  url: string,
  expectedSheetPath: string,
  expectedContentType: "image/webp" | "image/png",
): Promise<{
  readonly restCanvas: Buffer;
  readonly winCanvas: Buffer;
  readonly errors: readonly string[];
  readonly failedRequests: readonly string[];
  readonly sheetStatus: number;
  readonly sheetContentType: string;
}> {
  const errors: string[] = [];
  const failedRequests: string[] = [];
  let sheetStatus = 0;
  let sheetContentType = "";

  const onConsole = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() === "error") errors.push(msg.text());
  };
  const onPageError = (err: Error) => errors.push(err.message);
  const onResponse = (res: {
    url: () => string;
    status: () => number;
    headers: () => Record<string, string>;
  }) => {
    if (res.url().includes(expectedSheetPath)) {
      sheetStatus = res.status();
      sheetContentType = res.headers()["content-type"] ?? "";
    }
    if (res.status() >= 400) {
      failedRequests.push(`${res.status().toString()} ${res.url()}`);
    }
  };

  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("response", onResponse);

  try {
    await page.setViewportSize({ width: 800, height: 450 });
    await page.clock.install();
    const sessionReady = page.waitForResponse(
      (res) => res.url().includes("/api/") && res.status() === 200,
    );
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await expect(page.locator("canvas")).toBeVisible();
    await sessionReady;
    await expect(page.getByRole("status")).toBeEmpty();
    await expect(
      page.getByRole("button", { name: "Spin", exact: true }),
    ).toBeEnabled();

    // Hold time AFTER boot and BEFORE Space so both WebP and PNG advance from the exact same tick.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
    const restCanvas = await page.locator("canvas").screenshot();

    await page.keyboard.press("Space");
    await expect(
      page.getByRole("button", { name: "Raise the bet", exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Spin", exact: true }),
    ).toBeEnabled();

    const restRgba = await decodeCanvasRgba(restCanvas);
    // Advance in fixed 100 ms steps until the win frames sheet actually paints on the
    // canvas, so both WebP and PNG land on the exact same animation tick regardless of
    // spin duration.
    let winCanvas = restCanvas;
    let painted = false;
    for (let step = 0; step < 80; step += 1) {
      await page.clock.runFor(100);
      const shot = await page.locator("canvas").screenshot();
      const rgba = await decodeCanvasRgba(shot);
      let drawnMagentaOrCyan = 0;
      for (let i = 0; i < rgba.data.length; i += 4) {
        const r = rgba.data[i] ?? 0;
        const g = rgba.data[i + 1] ?? 0;
        const b = rgba.data[i + 2] ?? 0;
        const rr = restRgba.data[i] ?? 0;
        const rg = restRgba.data[i + 1] ?? 0;
        const rb = restRgba.data[i + 2] ?? 0;
        const changed =
          Math.abs(r - rr) + Math.abs(g - rg) + Math.abs(b - rb) > 60;
        const isCoinColor =
          (r > 180 && b > 150 && g < 110) || (b > 180 && g > 180 && r < 110);
        if (changed && isCoinColor) drawnMagentaOrCyan += 1;
      }
      if (drawnMagentaOrCyan > 200) {
        winCanvas = shot;
        painted = true;
        break;
      }
    }
    expect(painted, "frames sheet must paint once the win starts").toBe(true);

    expect(sheetStatus).toBe(200);
    expect(sheetContentType).toContain(expectedContentType);
    return {
      restCanvas,
      winCanvas,
      errors,
      failedRequests,
      sheetStatus,
      sheetContentType,
    };
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    page.off("response", onResponse);
  }
}

async function decodeCanvasRgba(png: Buffer): Promise<{
  readonly width: number;
  readonly height: number;
  readonly data: Buffer;
}> {
  const res = await sharp(png).ensureAlpha().raw().toBuffer({
    resolveWithObject: true,
  });
  return { width: res.info.width, height: res.info.height, data: res.data };
}

test.describe("Mechanaria real-client WebP frames proof & publish exclusion", () => {
  let tempRoot = "";
  let webpPrep: Awaited<ReturnType<typeof prepareGameWithFramesSheet>>;
  let pngPrep: Awaited<ReturnType<typeof prepareGameWithFramesSheet>>;

  test.beforeAll(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "animatica-mec-webp-"));
    const cutout = makeDistinctCoinCutout(192);
    const { sourcePng, sourceMeta } = await packTurnSource(cutout);
    const built = await buildSheetFromSource({
      kind: "turn",
      sourcePng,
      sourceMeta,
      count: 8,
      size: 160,
      fps: 16,
    });

    [webpPrep, pngPrep] = await Promise.all([
      prepareGameWithFramesSheet(
        tempRoot,
        "webp",
        built.storedPng,
        sourcePng,
        sourceMeta,
      ),
      prepareGameWithFramesSheet(
        tempRoot,
        "png",
        built.storedPng,
        sourcePng,
        sourceMeta,
      ),
    ]);
  });

  test.afterAll(async () => {
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  test("publishing a game includes the WebP sheet and leaves out source PNG and JSON record", async () => {
    const publishedFiles = await listFilesRecursive(webpPrep.publishedDir);
    expect(
      publishedFiles.some((f) => f.endsWith(`${webpPrep.sheetId}.webp`)),
    ).toBe(true);
    expect(publishedFiles.some((f) => f.includes("scene/art"))).toBe(false);
    expect(publishedFiles.some((f) => f.includes("animatica-source"))).toBe(
      false,
    );
    expect(
      publishedFiles.some((f) => f.includes(`${webpPrep.sheetId}.json`)),
    ).toBe(false);
    expect(webpPrep.sourceFile).toMatch(/^animatica-source-/);
    expect(publishedFiles.some((f) => f.includes(webpPrep.sourceFile))).toBe(
      false,
    );
  });

  test("draws WebP frames sheet identically to PNG in Mechanaria's real client", async ({
    browser,
  }) => {
    const webpApiPort = await findFreePort();
    const pngApiPort = await findFreePort();
    const webpData = join(tempRoot, "data-webp");
    const pngData = join(tempRoot, "data-png");
    await mkdir(webpData, { recursive: true });
    await mkdir(pngData, { recursive: true });

    const [webpApi, pngApi] = await Promise.all([
      startMechanariaGameServer(webpPrep.gameFolder, webpData, webpApiPort),
      startMechanariaGameServer(pngPrep.gameFolder, pngData, pngApiPort),
    ]);
    const [webpHttp, pngHttp] = await Promise.all([
      startPublishedStaticServer(webpPrep.publishedDir, webpApiPort),
      startPublishedStaticServer(pngPrep.publishedDir, pngApiPort),
    ]);

    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    try {
      const [page1, page2] = await Promise.all([
        ctx1.newPage(),
        ctx2.newPage(),
      ]);
      const [webpRun, pngRun] = await Promise.all([
        captureMechanariaWinFrame(
          page1,
          webpHttp.url,
          `${webpPrep.sheetId}.webp`,
          "image/webp",
        ),
        captureMechanariaWinFrame(
          page2,
          pngHttp.url,
          `${pngPrep.sheetId}.png`,
          "image/png",
        ),
      ]);

      expect(webpRun.errors).toEqual([]);
      expect(webpRun.failedRequests).toEqual([]);
      expect(pngRun.errors).toEqual([]);
      expect(pngRun.failedRequests).toEqual([]);

      const webpRest = await decodeCanvasRgba(webpRun.restCanvas);
      const webpWin = await decodeCanvasRgba(webpRun.winCanvas);
      const pngWin = await decodeCanvasRgba(pngRun.winCanvas);

      expect(webpWin.width).toBe(pngWin.width);
      expect(webpWin.height).toBe(pngWin.height);

      // Verify the bright magenta/cyan frames sheet actually painted on the winning frame (vs rest)!
      let drawnMagentaOrCyan = 0;
      for (let i = 0; i < webpWin.data.length; i += 4) {
        const r = webpWin.data[i] ?? 0;
        const g = webpWin.data[i + 1] ?? 0;
        const b = webpWin.data[i + 2] ?? 0;
        const rr = webpRest.data[i] ?? 0;
        const rg = webpRest.data[i + 1] ?? 0;
        const rb = webpRest.data[i + 2] ?? 0;
        const changed =
          Math.abs(r - rr) + Math.abs(g - rg) + Math.abs(b - rb) > 60;
        const isCoinColor =
          (r > 180 && b > 150 && g < 110) || (b > 180 && g > 180 && r < 110);
        if (changed && isCoinColor) drawnMagentaOrCyan += 1;
      }
      expect(drawnMagentaOrCyan).toBeGreaterThan(200);

      // Compare WebP rendered frame against PNG rendered frame pixel-for-pixel.
      let totalAbsDiff = 0;
      let closePixels = 0;
      const pixelCount = webpWin.width * webpWin.height;
      for (let i = 0; i < webpWin.data.length; i += 4) {
        const dr = Math.abs((webpWin.data[i] ?? 0) - (pngWin.data[i] ?? 0));
        const dg = Math.abs(
          (webpWin.data[i + 1] ?? 0) - (pngWin.data[i + 1] ?? 0),
        );
        const db = Math.abs(
          (webpWin.data[i + 2] ?? 0) - (pngWin.data[i + 2] ?? 0),
        );
        totalAbsDiff += (dr + dg + db) / 3;
        if (Math.max(dr, dg, db) <= 20) closePixels += 1;
      }
      const meanChannelDiff = totalAbsDiff / pixelCount;
      const closeShare = closePixels / pixelCount;
      expect(meanChannelDiff).toBeLessThan(3);
      expect(closeShare).toBeGreaterThan(0.98);
    } finally {
      await ctx1.close();
      await ctx2.close();
      await webpHttp.close();
      await pngHttp.close();
      await webpApi.close();
      await pngApi.close();
    }
  });
});
