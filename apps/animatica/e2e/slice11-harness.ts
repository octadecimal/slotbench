import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import {
  createReadyEffect,
  FRAMES_DEFAULTS,
  framesLengthMs,
  makePictureId,
  type FramesKind,
} from "@slotbench/animatica-document";
import type { Frames, LiveEffect, MotionDocument } from "@slotbench/motion";
import type { PixelPicture } from "@slotbench/pictures";
import sharp from "sharp";
import { endpoint } from "../server/endpoint.ts";

// Keep libvips thread pools bounded when multiple Playwright workers run in parallel.
sharp.concurrency(2);
import {
  startFakePictureMaker,
  type FakePictureMakerHandle,
  type FakePictureMakerOptions,
} from "../server/fake-picture-maker.ts";
import {
  buildSheetFromSource,
  packBurstSource,
  packTurnSource,
} from "../server/frames-sheet.ts";
import { sha256Buffer } from "../server/json-file.ts";
import {
  createPictureMakerService,
  type PictureMakerService,
  type PictureMakerServiceOptions,
} from "../server/picture-maker.ts";
import { openSceneFolder } from "../server/scene-folder.ts";

const distDir = resolve(import.meta.dirname, "../dist");
const sampleDir = resolve(import.meta.dirname, "../sample");
const pocketLinesDir = resolve(
  import.meta.dirname,
  "../../../libs/mechanaria/games/pocket-lines",
);

const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

export interface Slice11ServerHandle {
  readonly url: string;
  readonly port: number;
  readonly tempRoot: string;
  readonly gameFolder: string;
  readonly fakeMaker: FakePictureMakerHandle | undefined;
  readonly serverErrors: string[];
  restartServer(): Promise<void>;
  close(): Promise<void>;
}

function makeSeedCoinCutout(side = 96): PixelPicture {
  const data = new Uint8Array(side * side * 4);
  const cx = side / 2;
  const cy = side / 2;
  const r = side * 0.36;
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d <= r) {
        const idx = (y * side + x) * 4;
        data[idx] = 250;
        data[idx + 1] = d < r * 0.55 ? 235 : 190;
        data[idx + 2] = d < r * 0.55 ? 150 : 40;
        data[idx + 3] = 255;
      }
    }
  }
  return { width: side, height: side, data };
}

function makeSeedBurstFrames(side = 96): PixelPicture[] {
  return Array.from({ length: 12 }, (_, f) => {
    const data = new Uint8Array(side * side * 4);
    const cx = side / 2;
    const cy = side / 2;
    const r = side * (0.08 + (f / 11) * 0.36);
    for (let y = 0; y < side; y += 1) {
      for (let x = 0; x < side; x += 1) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (Math.abs(d - r) < 5) {
          const idx = (y * side + x) * 4;
          data[idx] = 255;
          data[idx + 1] = 195;
          data[idx + 2] = 60;
          data[idx + 3] = 255;
        }
      }
    }
    return { width: side, height: side, data };
  });
}

const seedCache = new Map<
  FramesKind,
  Promise<{
    readonly sourcePng: Buffer;
    readonly sourceMeta: Awaited<
      ReturnType<typeof packTurnSource>
    >["sourceMeta"];
    readonly built: Awaited<ReturnType<typeof buildSheetFromSource>>;
  }>
>();

function getSeedAssets(kind: FramesKind) {
  let cached = seedCache.get(kind);
  if (!cached) {
    const defaults = FRAMES_DEFAULTS[kind];
    cached = (async () => {
      const packed =
        kind === "turn"
          ? await packTurnSource(makeSeedCoinCutout(96))
          : await packBurstSource(makeSeedBurstFrames(96));
      const built = await buildSheetFromSource({
        kind,
        sourcePng: packed.sourcePng,
        sourceMeta: packed.sourceMeta,
        count: defaults.count,
        size: Math.min(defaults.size, packed.sourceMeta.maxVisibleSide),
        fps: defaults.fps,
      });
      return {
        sourcePng: packed.sourcePng,
        sourceMeta: packed.sourceMeta,
        built,
      };
    })();
    seedCache.set(kind, cached);
  }
  return cached;
}

export interface SeedFramesSpec {
  readonly id: string;
  readonly name: string;
  readonly kind: FramesKind;
  readonly size?: number;
}

export interface SeedEffectSpec {
  readonly id: string;
  readonly name: string;
  readonly framesClipId?: string;
}

export async function startSlice11Studio(options?: {
  readonly game?: "pocket-lines" | "sample";
  readonly withPictureMaker?: boolean;
  readonly fakeMakerOptions?: FakePictureMakerOptions;
  readonly pictureMakerOptions?: Omit<
    PictureMakerServiceOptions,
    "store" | "origin"
  >;
  readonly seedFrames?: readonly SeedFramesSpec[];
  readonly seedEffects?: readonly SeedEffectSpec[];
}): Promise<Slice11ServerHandle> {
  const tempRoot = await mkdtemp(join(tmpdir(), "animatica-s11-e2e-"));
  const gameFolder = join(tempRoot, "game");
  await mkdir(gameFolder, { recursive: true });
  const sourceDir = options?.game === "sample" ? sampleDir : pocketLinesDir;
  for (const entry of ["game.json", "scene", "assets", "math"]) {
    const src = join(sourceDir, entry);
    try {
      await stat(src);
      await cp(src, join(gameFolder, entry), { recursive: true });
    } catch {
      // Sample omits math/ and game.json; skip absent entries.
    }
  }

  let fakeMaker: FakePictureMakerHandle | undefined;
  if (options?.withPictureMaker !== false) {
    fakeMaker = await startFakePictureMaker({
      delayMs: 5,
      ...options?.fakeMakerOptions,
    });
  }

  const serverErrors: string[] = [];
  const inFlightRequests = new Set<Promise<void>>();
  let server: Server | undefined;
  let pictureMaker: PictureMakerService | undefined;
  let boundPort = 0;

  const drainServer = async () => {
    if (!server) return;
    const s = server;
    server = undefined;
    const closed = once(s, "close");
    s.close();
    // Wait for active HTTP handlers (e.g. an in-flight save) to finish before closing sockets or deleting tempRoot.
    if (inFlightRequests.size > 0) {
      await Promise.race([
        Promise.allSettled([...inFlightRequests]),
        new Promise<void>((resolve) => setTimeout(resolve, 5000)),
      ]);
    }
    s.closeIdleConnections();
    s.closeAllConnections();
    await closed;
  };

  const startHttp = async (requestedPort: number) => {
    const store = await openSceneFolder(tempRoot, gameFolder);
    if (requestedPort === 0 && options?.seedFrames?.length) {
      for (const spec of options.seedFrames) {
        const opened = await store.open();
        const defaults = FRAMES_DEFAULTS[spec.kind];
        const {
          sourcePng,
          sourceMeta,
          built: defaultBuilt,
        } = await getSeedAssets(spec.kind);
        const built =
          spec.size !== undefined && spec.size !== defaultBuilt.effectiveSize
            ? await buildSheetFromSource({
                kind: spec.kind,
                sourcePng,
                sourceMeta,
                count: defaults.count,
                size: spec.size,
                fps: defaults.fps,
              })
            : defaultBuilt;
        const sheetId = makePictureId(
          { kind: "scene" },
          sha256Buffer(built.storedPng),
        );
        const clip: Frames = {
          kind: "frames",
          id: spec.id,
          name: spec.name,
          place: { kind: "reel", column: 1, row: 1 },
          length: framesLengthMs(built.count, defaults.fps),
          sheet: sheetId,
          count: built.count,
          columns: built.columns,
          fps: defaults.fps,
          repeat: defaults.repeat,
        };
        const nextMotion: MotionDocument = {
          schemaVersion: 1,
          rigs: opened.motion?.rigs ?? [],
          clips: [...(opened.motion?.clips ?? []), clip],
        };
        const added = await store.addPictures({
          revision: opened.revision,
          pictures: [
            {
              subject: { kind: "scene" },
              png: built.storedPng,
              deliveryFormat: "webp",
              framesRecord: {
                kind: spec.kind,
                subject: spec.name,
                art: { style: "Flat shapes without outlines." },
                seed: 1001,
                count: built.count,
                size: built.effectiveSize,
                sourcePng,
                source: sourceMeta,
              },
            },
          ],
          motion: nextMotion,
          fitted: opened.scene.animation?.fitted ?? [],
        });
        if (!added.ok) {
          throw new Error(`Failed to seed frames clip: ${added.message}`);
        }
      }
    }
    if (requestedPort === 0 && options?.seedEffects?.length) {
      const opened = await store.open();
      const existingClips = [...(opened.motion?.clips ?? [])];
      const addedEffects: LiveEffect[] = [];
      for (const spec of options.seedEffects) {
        const base = createReadyEffect(
          "coins",
          spec.id,
          spec.name,
          opened.scene.layouts.landscape.size,
        );
        let effect: LiveEffect = base;
        if (spec.framesClipId) {
          const target = existingClips.find(
            (c): c is Frames =>
              c.kind === "frames" && c.id === spec.framesClipId,
          );
          if (!target) {
            throw new Error(
              `Seeded effect "${spec.id}" references missing frames clip "${spec.framesClipId}".`,
            );
          }
          if (base.recipe.kind === "particles") {
            effect = {
              ...base,
              recipe: {
                ...base.recipe,
                sprite: {
                  kind: "frames",
                  sheet: target.sheet,
                  count: target.count,
                  columns: target.columns,
                  fps: target.fps,
                },
              },
            };
          }
        }
        addedEffects.push(effect);
      }
      const nextMotion: MotionDocument = {
        schemaVersion: 1,
        rigs: opened.motion?.rigs ?? [],
        clips: [...existingClips, ...addedEffects],
      };
      const saved = await store.saveAnimations({
        revision: opened.revision,
        motion: nextMotion,
        pictures: opened.scene.animation?.pictures ?? [],
        fitted: opened.scene.animation?.fitted ?? [],
      });
      if (!saved.ok) {
        throw new Error(`Failed to seed effects: ${saved.message}`);
      }
    }
    pictureMaker = createPictureMakerService({
      store,
      origin: fakeMaker?.origin,
      turnGenSize: { width: 48, height: 48 },
      burstGenSize: { width: 48, height: 48 },
      pollQueueMs: 15,
      ...options?.pictureMakerOptions,
    });
    const mw = endpoint(
      store,
      (err) => {
        serverErrors.push(err.message);
      },
      pictureMaker,
    );

    const nextServer = createServer(
      (req: IncomingMessage, res: ServerResponse) => {
        let done!: () => void;
        const p = new Promise<void>((resolve) => {
          done = resolve;
        });
        inFlightRequests.add(p);
        const finish = () => {
          inFlightRequests.delete(p);
          done();
        };
        res.once("finish", finish);
        res.once("close", finish);
        mw(req, res, () => {
          void serveDist(req, res);
        });
      },
    );
    nextServer.listen(requestedPort, "127.0.0.1");
    await once(nextServer, "listening");
    const addr = nextServer.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Could not bind Slice 11 test server.");
    }
    boundPort = addr.port;
    server = nextServer;
  };

  await startHttp(0);

  return {
    get url() {
      return `http://127.0.0.1:${boundPort.toString()}`;
    },
    get port() {
      return boundPort;
    },
    tempRoot,
    gameFolder,
    fakeMaker,
    serverErrors,
    async restartServer() {
      pictureMaker?.dispose();
      pictureMaker = undefined;
      await drainServer();
      await startHttp(boundPort);
    },
    async close() {
      pictureMaker?.dispose();
      pictureMaker = undefined;
      await drainServer();
      if (fakeMaker) {
        await fakeMaker.close();
      }
      await rm(tempRoot, { recursive: true, force: true });
    },
  };
}

async function serveDist(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const rel = reqUrl.pathname === "/" ? "/index.html" : reqUrl.pathname;
    const full = resolve(distDir, `.${rel}`);
    if (!full.startsWith(distDir)) {
      res.writeHead(403).end();
      return;
    }
    const bytes = await readFile(full);
    res
      .writeHead(200, {
        "content-type": MIME[extname(full)] ?? "application/octet-stream",
        "cache-control": "no-store",
      })
      .end(bytes);
  } catch {
    res.writeHead(404).end();
  }
}

export interface ConsoleGuard {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly failedRequests: string[];
  assertClean(): void;
}

export function attachConsoleGuard(page: Page): ConsoleGuard {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      failedRequests.push(`${res.status().toString()} ${res.url()}`);
    }
  });
  page.on("requestfailed", (req) => {
    failedRequests.push(
      `requestfailed ${req.method()} ${req.url()} (${req.failure()?.errorText ?? "failed"})`,
    );
  });

  return {
    consoleErrors,
    pageErrors,
    failedRequests,
    assertClean() {
      expect(consoleErrors, "console errors").toEqual([]);
      expect(pageErrors, "page errors").toEqual([]);
      expect(failedRequests, "failed HTTP requests").toEqual([]);
    },
  };
}

export async function openScenePanel(page: Page): Promise<void> {
  await expect(page.locator(".stage-canvas canvas")).toBeVisible();
  const railToggle = page.getByRole("button", { name: /^Elements/ });
  if (await railToggle.isVisible()) {
    const expanded = await railToggle.getAttribute("aria-expanded");
    if (expanded !== "true") {
      await railToggle.click();
    }
  }
  await page
    .getByRole("navigation", { name: "Scene elements" })
    .getByRole("button", { name: /^The scene/ })
    .click();
  await expect(page.locator(".details .panel-title h2")).toHaveText(
    "The scene",
  );
}
