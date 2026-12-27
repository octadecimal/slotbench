import { spawn } from "node:child_process";
import { mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";

type Size = "wide" | "phone";

type ProductConfig = {
  id: string;
  url: string;
  scenes: number;
};

const PRODUCTS: ProductConfig[] = [
  { id: "emotiona", url: "https://emotiona.app/", scenes: 5 },
  { id: "scenaria", url: "https://www.scenaria.app/", scenes: 5 },
  { id: "animatica", url: "https://animatica.app/", scenes: 5 },
  { id: "mechanaria", url: "https://mechanaria.app/", scenes: 4 },
];

const SIZES: Record<Size, { viewport: { width: number; height: number }; scale: number; stage: { width: number; height: number }; crf: number }> = {
  wide: { viewport: { width: 1280, height: 800 }, scale: 2, stage: { width: 550, height: 236 }, crf: 22 },
  phone: { viewport: { width: 444, height: 900 }, scale: 3, stage: { width: 382, height: 164 }, crf: 26 },
};

const FPS = 25;
const SCENE_SECONDS = 5.2;
const FRAMES_PER_SCENE = Math.round(FPS * SCENE_SECONDS);
const POSTER_SECONDS = 3;

function parseOptions() {
  const { values } = parseArgs({
    options: {
      product: { type: "string", multiple: true },
      size: { type: "string", default: "phone" },
      out: { type: "string", default: ".preview/recorded" },
      crf: { type: "string" },
    },
  });

  if (values.size !== "wide" && values.size !== "phone") {
    throw new Error(`Invalid --size "${values.size}". Expected "wide" or "phone".`);
  }
  const size: Size = values.size;

  const requested = values.product?.flatMap((item) => item.split(",")).filter(Boolean) ?? [];
  const selected = requested.length
    ? requested.map((id) => {
        const match = PRODUCTS.find((product) => product.id === id);
        if (!match) throw new Error(`Unknown product "${id}". Expected one of: ${PRODUCTS.map((p) => p.id).join(", ")}.`);
        return match;
      })
    : PRODUCTS;

  const crf = values.crf ? Number(values.crf) : SIZES[size].crf;
  if (!Number.isFinite(crf) || crf < 0 || crf > 51) {
    throw new Error(`Invalid --crf "${values.crf}". Expected a number between 0 and 51.`);
  }

  return { size, selected, out: values.out, crf };
}

function runFfmpeg(ffmpeg: string, args: string[]) {
  const child = spawn(ffmpeg, args, { stdio: ["pipe", "inherit", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}:\n${stderr.slice(-1500)}`));
    });
  });
  return { child, done };
}

async function writeFrame(stream: NodeJS.WritableStream, buffer: Buffer) {
  if (stream.write(buffer)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      stream.off("drain", onDrain);
      stream.off("error", onError);
    };
    stream.once("drain", onDrain);
    stream.once("error", onError);
  });
}

function isBlockedRequest(request: { method: () => string; url: () => string }) {
  const method = request.method();
  const url = request.url();
  return (
    (method !== "GET" && method !== "HEAD") ||
    url.includes("static.cloudflareinsights.com") ||
    url.includes("/cdn-cgi/")
  );
}

async function recordProduct(
  ffmpeg: string,
  product: ProductConfig,
  size: Size,
  outDir: string,
  crf: number,
) {
  const spec = SIZES[size];
  const suffix = size === "phone" ? "-phone" : "";
  const clipPath = join(outDir, "clips", `${product.id}${suffix}.mp4`);
  const posterPath = join(outDir, "posters", `${product.id}${suffix}.jpg`);
  const tmpClipPath = `${clipPath}.tmp.mp4`;
  const tmpPosterPath = `${posterPath}.tmp.jpg`;

  mkdirSync(join(outDir, "clips"), { recursive: true });
  mkdirSync(join(outDir, "posters"), { recursive: true });
  rmSync(tmpClipPath, { force: true });
  rmSync(tmpPosterPath, { force: true });

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: spec.viewport,
      deviceScaleFactor: spec.scale,
      reducedMotion: "no-preference",
      serviceWorkers: "block",
    });

    await context.routeWebSocket("**/*", (ws) => ws.close());
    await context.route("**/*", (route) => {
      if (isBlockedRequest(route.request())) {
        return route.abort();
      }
      return route.continue();
    });

    const state: { ffmpegFailure: Error | null; leakedRequest: string | null } = {
      ffmpegFailure: null,
      leakedRequest: null,
    };
    context.on("request", (request) => {
      if (request.redirectedFrom() !== null && isBlockedRequest(request)) {
        state.leakedRequest ??= `redirect ${request.method()} ${request.url()}`;
      }
    });
    context.on("requestfinished", (request) => {
      if (isBlockedRequest(request)) {
        state.leakedRequest ??= `${request.method()} ${request.url()}`;
      }
    });

    // Prevent the carousel's 5.2 s auto-advance timer from switching scenes mid-capture.
    await context.addInitScript(() => {
      const nativeSetTimeout = window.setTimeout.bind(window);
      const nativeSetInterval = window.setInterval.bind(window);
      Object.defineProperty(window, "setTimeout", {
        value: (handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
          typeof timeout === "number" && timeout >= 4800 ? 0 : nativeSetTimeout(handler, timeout, ...args),
      });
      Object.defineProperty(window, "setInterval", {
        value: (handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
          typeof timeout === "number" && timeout >= 4800 ? 0 : nativeSetInterval(handler, timeout, ...args),
      });
    });

    const page = await context.newPage();
    const response = await page.goto(product.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (!response || !response.ok()) {
      throw new Error(`Failed to load ${product.url}: HTTP ${response?.status() ?? "none"}`);
    }

    await page.waitForSelector(".sign-in-carousel [role=tab]", { timeout: 15_000 });
    const fontErrors = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].filter((font) => font.status === "error").map((font) => font.family);
    });
    if (fontErrors.length) {
      throw new Error(`${product.id}: failed to load fonts: ${fontErrors.join(", ")}`);
    }

    const tabs = page.locator(".sign-in-carousel [role=tab]");
    const tabCount = await tabs.count();
    const slideCount = await page.locator(".car-stage .car-slide").count();
    if (tabCount !== product.scenes || slideCount !== product.scenes) {
      throw new Error(
        `${product.id}: expected ${product.scenes} scenes, found ${tabCount} tabs and ${slideCount} slides at ${product.url}`,
      );
    }

    const stage = page.locator(".car-stage");
    const box = await stage.boundingBox();
    if (!box) throw new Error(`${product.id}: missing .car-stage bounding box`);
    if (Math.abs(box.width - spec.stage.width) > 1 || Math.abs(box.height - spec.stage.height) > 1) {
      throw new Error(
        `${product.id} (${size}): expected .car-stage ${spec.stage.width}x${spec.stage.height}, got ${box.width}x${box.height}`,
      );
    }

    const { child, done } = runFfmpeg(ffmpeg, [
      "-y",
      "-f", "image2pipe",
      "-vcodec", "png",
      "-r", String(FPS),
      "-i", "-",
      "-c:v", "libx264",
      "-profile:v", "high",
      "-level:v", "3.1",
      "-pix_fmt", "yuv420p",
      "-crf", String(crf),
      "-preset", "slow",
      "-movflags", "+faststart",
      "-an",
      tmpClipPath,
    ]);

    void done.catch((error: unknown) => {
      state.ffmpegFailure = error instanceof Error ? error : new Error(String(error));
    });

    const sceneMs = SCENE_SECONDS * 1000;
    const expectedFrames = product.scenes * FRAMES_PER_SCENE;
    let writtenFrames = 0;

    const assertActiveScene = async (sceneIndex: number) => {
      const selected = await tabs.nth(sceneIndex).getAttribute("aria-selected");
      if (selected !== "true") {
        throw new Error(`${product.id}: tab ${sceneIndex} was not selected after click`);
      }
      const slideLocator = page.locator(".car-stage .car-slide").nth(sceneIndex);
      const activeSlide = await slideLocator.evaluate((element) => element.classList.contains("on"));
      if (!activeSlide) {
        throw new Error(`${product.id}: slide ${sceneIndex} did not become active`);
      }
      const animationCount = await slideLocator.evaluate((slide) =>
        slide
          .getAnimations({ subtree: true })
          .filter((animation) => !(animation.effect instanceof KeyframeEffect && animation.effect.target === slide))
          .length,
      );
      if (animationCount === 0) {
        throw new Error(`${product.id}: no animations found on slide ${sceneIndex}`);
      }
    };

    try {
      // Prime the last scene at its end so scene 0 arrives from the finished last scene (loop).
      await tabs.nth(product.scenes - 1).click();
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      await assertActiveScene(product.scenes - 1);
      await page.evaluate((endTime) => {
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = endTime;
        }
      }, sceneMs);

      for (let scene = 0; scene < product.scenes; scene += 1) {
        await page.evaluate(() => {
          const prior = new Set(document.getAnimations());
          Reflect.set(window, "__priorAnimations", prior);
        });
        await tabs.nth(scene).click();
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
        await assertActiveScene(scene);

        for (let frame = 0; frame < FRAMES_PER_SCENE; frame += 1) {
          if (state.ffmpegFailure) throw state.ffmpegFailure;
          if (state.leakedRequest) throw new Error(`${product.id}: blocked request escaped: ${state.leakedRequest}`);
          const timeMs = (frame / FPS) * 1000;
          await page.evaluate(
            ({ targetTime, offsetMs }) => {
              const prior: unknown = Reflect.get(window, "__priorAnimations");
              const previous = prior instanceof Set ? prior : null;
              for (const animation of document.getAnimations()) {
                animation.pause();
                animation.currentTime = previous?.has(animation) ? offsetMs + targetTime : targetTime;
              }
            },
            { targetTime: timeMs, offsetMs: sceneMs },
          );
          const png = await stage.screenshot({ type: "png", animations: "allow" });
          await Promise.race([writeFrame(child.stdin, png), done]);
          writtenFrames += 1;
        }
      }
    } finally {
      child.stdin.end();
    }

    await done;
    await context.close();
    if (state.leakedRequest) throw new Error(`${product.id}: blocked request escaped: ${state.leakedRequest}`);
    if (writtenFrames !== expectedFrames) {
      throw new Error(`${product.id}: expected ${expectedFrames} frames, wrote ${writtenFrames}`);
    }

    const poster = runFfmpeg(ffmpeg, [
      "-y",
      "-ss", String(POSTER_SECONDS),
      "-i", tmpClipPath,
      "-frames:v", "1",
      "-q:v", "2",
      tmpPosterPath,
    ]);
    poster.child.stdin.end();
    await poster.done;

    if (statSync(tmpClipPath).size === 0 || statSync(tmpPosterPath).size === 0) {
      throw new Error(`${product.id}: empty output file`);
    }
    renameSync(tmpClipPath, clipPath);
    renameSync(tmpPosterPath, posterPath);

    console.log(`Recorded ${product.id} (${size}): ${clipPath}, ${posterPath}`);
  } finally {
    rmSync(tmpClipPath, { force: true });
    rmSync(tmpPosterPath, { force: true });
    await browser.close();
  }
}

const { size, selected, out, crf } = parseOptions();
const ffmpeg = process.env.FFMPEG || "ffmpeg";

for (const product of selected) {
  await recordProduct(ffmpeg, product, size, out, crf);
}
