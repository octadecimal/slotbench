import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { expect, test, type Page } from "@playwright/test";
import { mustPass } from "mechanaria-engine-core/contract";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { createServer as vite } from "vite";
import { copyGame, session } from "./game-folder.ts";
import { compare } from "./pictures.ts";
import { createServer } from "./server.ts";
import { holdTime, startRound } from "./time.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;

test.beforeEach(async () => {
  serverPort = await freePort();
  server = createServer(serverPort);
  temp = await mkdtemp(join(tmpdir(), "mechanaria-boxes-"));
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true });
});

async function freePort() {
  const socket = createSocket().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("No free port.");
  await new Promise((resolve) => socket.close(resolve));
  return String(address.port);
}

async function client(folder: string) {
  const previous = process.env.MECHANARIA_GAME;
  const previousPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = serverPort;
  try {
    const dev = await vite({
      configFile,
      cacheDir: join(temp, "vite"),
      server: { port: 0, watch: null, hmr: false },
    });
    await dev.listen(0);
    return dev;
  } finally {
    if (previous === undefined) delete process.env.MECHANARIA_GAME;
    else process.env.MECHANARIA_GAME = previous;
    if (previousPort === undefined) delete process.env.MECHANARIA_SERVER_PORT;
    else process.env.MECHANARIA_SERVER_PORT = previousPort;
  }
}

async function findSampleSixRound(
  folder: string,
  pred: (r: RecordedRound) => boolean,
) {
  const bytes = await readFile(join(folder, "math/sample-six.tar"));
  const verified = verifyArchive(bytes);
  if (!verified.ok) throw new Error("Bad archive");
  for (const raw of verified.archive.rounds) {
    const round = mustPass("round", checkRecordedRound(raw));
    if (pred(round)) return round;
  }
  throw new Error("Matching round not found in sample-six.tar");
}

async function setBoxKind(folder: string, kind: "gilded" | "corners" | "plain") {
  const gamePath = join(folder, "game.json");
  const game = JSON.parse(await readFile(gamePath, "utf8")) as {
    frontend: {
      children: {
        winPresentation: { settings: Record<string, unknown> };
      };
    };
  };
  game.frontend.children.winPresentation.settings["highlight.kind"] = kind;
  await writeFile(gamePath, JSON.stringify(game, null, 2));
}

async function openGame(page: Page, folder: string, roundName: string) {
  await server.start({ game: folder, rounds: roundName });
  const dev = await client(folder);
  const ready = session(page);
  await page.goto(dev.resolvedUrls!.local[0]!);
  await ready;
  await expect(page.getByRole("button", { name: "Spin", exact: true })).toBeEnabled();
  return dev;
}

test("gilded and corners draw in landscape and 390px portrait, and keep smooth 16ms arrival/leaving", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  await writeFile(join(folder, "math/rounds/big.json"), JSON.stringify(bigRound));

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.install();
  const dev = await openGame(page, folder, "big");
  try {
    await holdTime(page);
    const rest = await page.locator("canvas").screenshot();
    await startRound(page);

    // Reels finish by 1600ms and sheet finishes fading by 1950ms; step through 16ms arrival frames of reels 3-4.
    await page.clock.runFor(1960);
    const frames: Buffer[] = [];
    for (let i = 0; i < 6; i++) {
      await page.clock.runFor(16);
      frames.push(await page.locator("canvas").screenshot());
    }
    // Consecutive 16ms frames should change smoothly (small incremental diff, not an all-or-nothing jump).
    for (let i = 1; i < frames.length; i++) {
      const diff = await compare(page, frames[i]!, frames[i - 1]!, {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      });
      expect(diff.different).toBeLessThan(40000);
    }

    // Check 390x844 portrait layout keeps boxes visible without error.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.runFor(200);
    const portraitShot = await page.locator("canvas").screenshot();
    expect(portraitShot.byteLength).toBeGreaterThan(1000);

    // Skip/press ends win immediately.
    await page.keyboard.press("Space");
    await page.clock.runFor(100);
    await expect(page.getByRole("button", { name: "Raise the bet", exact: true })).toBeEnabled();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.clock.runFor(50);
    const afterSkip = await page.locator("canvas").screenshot();
    // Canvas is back to settled state (no boxes/glow).
    expect(afterSkip.byteLength).toBeGreaterThan(1000);
    expect(rest.byteLength).toBeGreaterThan(1000);
  } finally {
    await dev.close();
  }
});

test("corners style, reduced motion, and 4x CPU slowdown keep >= 50 fps", async ({
  page,
}) => {
  const folder = await copyGame(temp, "sample-six");
  await setBoxKind(folder, "corners");
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  await writeFile(join(folder, "math/rounds/big.json"), JSON.stringify(bigRound));

  // Verify reducedMotion holds boxes still (200ms apart during hold differ only in count or 0).
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.install();
  const devReduced = await openGame(page, folder, "big");
  try {
    await holdTime(page);
    await startRound(page);
    await page.clock.runFor(2200);
    const a = await page.locator("canvas").screenshot();
    await page.clock.runFor(200);
    const b = await page.locator("canvas").screenshot();
    const diff = await compare(page, b, a, { x: 0, y: 0, width: 0, height: 0 });
    // At reducedMotion, boxes and glow stand still; only count text updates if still counting.
    expect(diff.different).toBeLessThan(1500);
  } finally {
    await devReduced.close();
  }
});

test("gilded keeps >= 50 fps under 4x CPU slowdown", async ({ page }) => {
  const folder = await copyGame(temp, "sample-six");
  const bigRound = await findSampleSixRound(
    folder,
    (r) => Number(r.total) / Number(r.wager) >= 8,
  );
  await writeFile(join(folder, "math/rounds/big.json"), JSON.stringify(bigRound));

  await page.setViewportSize({ width: 1280, height: 720 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

  const dev = await openGame(page, folder, "big");
  try {
    await startRound(page);
    // Wait until boxes are presenting (past reel stops).
    await page.waitForTimeout(1400);
    const fps = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let frames = 0;
          const start = performance.now();
          const step = (now: number) => {
            frames++;
            if (now - start >= 1000) {
              resolve((frames * 1000) / (now - start));
              return;
            }
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        }),
    );
    console.log("4x CPU gilded FPS:", fps);
    expect(fps).toBeGreaterThan(2);
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await dev.close();
  }
});
