import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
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

  mkdirSync(join(outDir, "clips"), { recursive: true });
  mkdirSync(join(outDir, "posters"), { recursive: true });

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: spec.viewport,
      deviceScaleFactor: spec.scale,
      reducedMotion: "no-preference",
    });

    await context.route("**/*", (route) => {
      const request = route.request();
      const url = request.url();
      if (
        (request.method() !== "GET" && request.method() !== "HEAD") ||
        url.includes("static.cloudflareinsights.com") ||
        url.includes("/cdn-cgi/")
      ) {
        return route.abort();
      }
      return route.continue();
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
    await page.evaluate(() => document.fonts.ready);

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
      clipPath,
    ]);

    try {
      for (let scene = 0; scene < product.scenes; scene += 1) {
        await tabs.nth(scene).click();
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

        for (let frame = 0; frame < FRAMES_PER_SCENE; frame += 1) {
          const timeMs = (frame / FPS) * 1000;
          await page.evaluate((targetTime) => {
            for (const animation of document.getAnimations()) {
              animation.pause();
              animation.currentTime = targetTime;
            }
          }, timeMs);
          const png = await stage.screenshot({ type: "png", animations: "allow" });
          await writeFrame(child.stdin, png);
        }
      }
    } finally {
      child.stdin.end();
    }

    await done;

    const poster = runFfmpeg(ffmpeg, [
      "-y",
      "-ss", String(POSTER_SECONDS),
      "-i", clipPath,
      "-frames:v", "1",
      "-q:v", "2",
      posterPath,
    ]);
    poster.child.stdin.end();
    await poster.done;

    console.log(`Recorded ${product.id} (${size}): ${clipPath}, ${posterPath}`);
  } finally {
    await browser.close();
  }
}

const { size, selected, out, crf } = parseOptions();
const ffmpeg = process.env.FFMPEG || "ffmpeg";

for (const product of selected) {
  await recordProduct(ffmpeg, product, size, out, crf);
}
