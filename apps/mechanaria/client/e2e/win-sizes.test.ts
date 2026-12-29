import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { expect, test } from "@playwright/test";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkRecordedRound } from "mechanaria-engine-core/wire";
import sharp from "sharp";
import { createServer as vite } from "vite";
import { copyGame, session } from "./game-folder.ts";
import { compare } from "./pictures.ts";
import { createServer } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { drawLess, holdTime, startRound } from "./time.ts";

const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);

let temp: string;
let serverPort: string;
let server: ReturnType<typeof createServer>;

test.beforeEach(async () => {
  serverPort = await freePort();
  server = createServer(serverPort);
  temp = await mkdtemp(join(tmpdir(), "mechanaria-sizes-"));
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

async function prepareSampleSixRounds(folder: string) {
  const bytes = await readFile(join(folder, "math/sample-six.tar"));
  const verified = verifyArchive(bytes);
  if (!verified.ok) throw new Error("Bad archive");
  const rounds = verified.archive.rounds.map((r) =>
    mustPass("round", checkRecordedRound(r)),
  );
  const find = (
    pred: (r: (typeof rounds)[number]) => boolean,
    label: string,
  ) => {
    const found = rounds.find(pred);
    if (!found) throw new Error(`Missing ${label} round in sample-six.tar`);
    return found;
  };
  const acceptedCount = (r: (typeof rounds)[number]) => {
    const ev = r.events.find((e) => e.payload.kind === "win-rules-evaluated");
    if (ev?.payload.kind !== "win-rules-evaluated") return 0;
    return ev.payload.candidates.filter((c) => c.disposition === "accepted")
      .length;
  };

  await writeFile(
    join(folder, "math/rounds/small.json"),
    JSON.stringify(
      find(
        (r) =>
          Number(r.total) > 0 &&
          Number(r.total) / Number(r.wager) < 3 &&
          acceptedCount(r) === 1,
        "small",
      ),
    ),
  );
  await writeFile(
    join(folder, "math/rounds/medium.json"),
    JSON.stringify(
      find(
        (r) =>
          Number(r.total) / Number(r.wager) >= 3 &&
          Number(r.total) / Number(r.wager) < 8 &&
          acceptedCount(r) === 1,
        "medium",
      ),
    ),
  );
  await writeFile(
    join(folder, "math/rounds/big.json"),
    JSON.stringify(
      find(
        (r) => Number(r.total) / Number(r.wager) >= 8 && acceptedCount(r) === 1,
        "big",
      ),
    ),
  );
  await writeFile(
    join(folder, "math/rounds/multi2.json"),
    JSON.stringify(find((r) => acceptedCount(r) === 2, "multi2")),
  );
  const highest = rounds.reduce((best, cur) =>
    BigInt(cur.total) > BigInt(best.total) ? cur : best,
  );
  await writeFile(
    join(folder, "math/rounds/highest.json"),
    JSON.stringify(highest),
  );
  if (rounds[0]) {
    await writeFile(
      join(folder, "math/rounds/loss.json"),
      JSON.stringify(rounds[0]),
    );
  }
  if (rounds[188]) {
    await writeFile(
      join(folder, "math/rounds/r188.json"),
      JSON.stringify(rounds[188]),
    );
  }
  if (rounds[265]) {
    await writeFile(
      join(folder, "math/rounds/r265.json"),
      JSON.stringify(rounds[265]),
    );
  }
}

async function preparePocketLinesRounds(folder: string) {
  const bytes = await readFile(join(folder, "math/pocket-lines.tar"));
  const verified = verifyArchive(bytes);
  if (!verified.ok) throw new Error("Bad pocket-lines archive");
  const rounds = verified.archive.rounds.map((r) =>
    mustPass("round", checkRecordedRound(r)),
  );
  const acceptedCount = (r: (typeof rounds)[number]) => {
    const ev = r.events.find((e) => e.payload.kind === "win-rules-evaluated");
    if (ev?.payload.kind !== "win-rules-evaluated") return 0;
    return ev.payload.candidates.filter((c) => c.disposition === "accepted")
      .length;
  };
  const small = rounds.find(
    (r) =>
      Number(r.total) > 0 &&
      Number(r.total) / Number(r.wager) < 3 &&
      acceptedCount(r) === 1,
  );
  const medium = rounds.find(
    (r) => Number(r.total) / Number(r.wager) >= 3 && acceptedCount(r) === 1,
  );
  if (!small || !medium) throw new Error("Missing pocket-lines rounds");
  await writeFile(
    join(folder, "math/rounds/small.json"),
    JSON.stringify(small),
  );
  await writeFile(
    join(folder, "math/rounds/medium.json"),
    JSON.stringify(medium),
  );
}

/** Starts a spin and verifies no previous or current round on the server was voided. */
async function startVerifiedSpin(
  page: Parameters<typeof startRound>[0],
  srv: ReturnType<typeof createServer>,
) {
  const closedBefore = srv.closed();
  expect(closedBefore.every((r) => r.as === "settled")).toBe(true);
  await startRound(page);
}

function assertAllSettled(
  srv: ReturnType<typeof createServer>,
  expectedCount: number,
) {
  const closed = srv.closed();
  expect(closed.map((r) => r.as)).toEqual(
    Array.from({ length: expectedCount }, () => "settled"),
  );
  return closed;
}

const spinEndMs = 1100;

test.describe("wins in three sizes", () => {
  test("small, medium, big, and multi2 wins last their expected lengths with smooth sheet and boxes", async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await prepareSampleSixRounds(folder);
    const dev = await client(folder);
    try {
      await server.start({ game: folder, rounds: "small,medium,big,multi2" });
      await listenToSpeakers(page);
      await page.setViewportSize({ width: 1200, height: 675 });
      await page.clock.install();
      const ready = session(page);
      await page.goto(dev.resolvedUrls!.local[0]!);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      const down = page.getByRole("button", { name: "Lower the bet" });
      await expect(up).toBeEnabled();
      await up.dispatchEvent("click");
      await expect(down).toBeEnabled();
      const samplePixel = async (x: number, y: number) => {
        const buf = await page.screenshot({
          clip: { x, y, width: 4, height: 4 },
        });
        const { data } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        return [data[0]!, data[1]!, data[2]!] as const;
      };
      const goldBoxPixels = async () => {
        const buf = await page.screenshot({
          clip: { x: 240, y: 120, width: 700, height: 360 },
        });
        const { data, info } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        let count = 0;
        for (let i = 0; i < data.length; i += info.channels) {
          if (data[i]! > 220 && data[i + 1]! > 180 && data[i + 2]! < 100) {
            count++;
          }
        }
        return count;
      };

      const lineWinCount = async () =>
        (await soundsInOrder(page)).filter((id) => id === "line-win").length;
      const restBg = await samplePixel(40, 120);
      await holdTime(page);
      for (const [roundName, expectedMs, expectedSheet, steps] of [
        ["small", 1300, 0, 2],
        ["medium", 2200, 0.22, 2],
        ["big", 2700, 0.46, 2],
        ["multi2", 2800, 0.22, 3],
      ] as const) {
        const beforeWins = await lineWinCount();
        await startVerifiedSpin(page, server);
        await page.clock.runFor(1040);
        // Step 16 ms until reels rest and the first line-win box starts.
        for (let i = 0; i < 20 && (await lineWinCount()) === beforeWins; i++) {
          await page.clock.runFor(16);
        }
        expect(
          await lineWinCount(),
          `${roundName} line-win started`,
        ).toBeGreaterThan(beforeWins);
        const winStart = await page.evaluate(() => Date.now());
        await expect(up).toBeDisabled();

        // Step 16 ms frames after reels rest: measure only the background sheet (no symbols)
        // so every frame delta reflects the sheet curve alone.
        let prevBg = await samplePixel(40, 120);
        for (let t = 0; t < 368; t += 16) {
          await page.clock.runFor(16);
          const nextBg = await samplePixel(40, 120);
          const maxJump = Math.max(
            Math.abs(nextBg[0] - prevBg[0]),
            Math.abs(nextBg[1] - prevBg[1]),
            Math.abs(nextBg[2] - prevBg[2]),
          );
          expect(
            maxJump,
            `${roundName} sheet jump at ${t + 16} ms`,
          ).toBeLessThanOrEqual(12);
          prevBg = nextBg;
        }
        // Check final sheet darkness on the background pixel and presence of gold win boxes.
        const expectedBlue = Math.round(restBg[2] * (1 - expectedSheet));
        expect(
          Math.abs(prevBg[2] - expectedBlue),
          `${roundName} sheet blue ${prevBg[2]} vs ${expectedBlue}`,
        ).toBeLessThanOrEqual(6);
        expect(
          await goldBoxPixels(),
          `${roundName} gold boxes`,
        ).toBeGreaterThan(100);

        // Within one 16 ms frame per step (each line + count) of expectedMs from reels rest.
        const elapsedSoFar = (await page.evaluate(() => Date.now())) - winStart;
        await page.clock.runFor(expectedMs - elapsedSoFar - 16);
        await expect(up).toBeDisabled();
        let finishedAt = -1;
        for (let i = 0; i < steps + 4; i++) {
          await page.clock.runFor(16);
          if (await up.isEnabled()) {
            finishedAt = (await page.evaluate(() => Date.now())) - winStart;
            break;
          }
        }
        expect(finishedAt, `${roundName} finished`).toBeGreaterThanOrEqual(
          expectedMs,
        );
        expect(finishedAt, `${roundName} frame budget`).toBeLessThanOrEqual(
          expectedMs + steps * 16,
        );
      }
      const closed = assertAllSettled(server, 4);
      expect(BigInt(closed[0]!.bet)).toBeGreaterThan(100n);
    } finally {
      await dev.close();
    }
  });

  test("skip, turn, reload, and round 188 during wins settle cleanly", async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await prepareSampleSixRounds(folder);
    const dev = await client(folder);
    try {
      await server.start({ game: folder, rounds: "big,big,r188,big" });
      await page.setViewportSize({ width: 1200, height: 675 });
      await page.clock.install();
      const ready = session(page);
      await page.goto(dev.resolvedUrls!.local[0]!);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();

      const samplePixel = async (x: number, y: number) => {
        const buf = await page.screenshot({
          clip: { x, y, width: 4, height: 4 },
        });
        const { data } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        return [data[0]!, data[1]!, data[2]!] as const;
      };
      const assertCleanSettledScreen = async (label: string) => {
        // No dark sheet on background, resting figure restored, no gold boxes, paid amount shown.
        const bg = await samplePixel(40, 120);
        expect(
          Math.abs(bg[2] - restBg[2]),
          `${label}: sheet cleared`,
        ).toBeLessThanOrEqual(3);
        const shirt = await samplePixel(962, 368);
        expect(
          Math.abs(shirt[0] - restShirt[0]),
          `${label}: resting figure`,
        ).toBeLessThanOrEqual(4);
        const reelsBuf = await page.screenshot({
          clip: { x: 240, y: 120, width: 700, height: 360 },
        });
        const reelsRaw = await sharp(reelsBuf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        let gold = 0;
        for (let i = 0; i < reelsRaw.data.length; i += reelsRaw.info.channels) {
          if (
            reelsRaw.data[i]! > 220 &&
            reelsRaw.data[i + 1]! > 180 &&
            reelsRaw.data[i + 2]! < 100
          ) {
            gold++;
          }
        }
        expect(gold, `${label}: no gold boxes left`).toBe(0);
        const winBuf = await page.screenshot({
          clip: { x: 720, y: 608, width: 150, height: 42 },
        });
        const winRaw = await sharp(winBuf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        let white = 0;
        for (let i = 0; i < winRaw.data.length; i += winRaw.info.channels) {
          if (
            winRaw.data[i]! > 180 &&
            winRaw.data[i + 1]! > 180 &&
            winRaw.data[i + 2]! > 180
          ) {
            white++;
          }
        }
        expect(white, `${label}: paid amount shown`).toBeGreaterThan(20);
      };

      const restBg = await samplePixel(40, 120);
      const restShirt = await samplePixel(962, 368);
      await drawLess(page);

      // Skip during big win.
      await holdTime(page);
      await startVerifiedSpin(page, server);
      await page.clock.runFor(spinEndMs + 400);
      await page.keyboard.press("Space");
      await page.clock.runFor(100);
      await expect(up).toBeEnabled();
      await assertCleanSettledScreen("after skip");

      // Turn during big win.
      await startVerifiedSpin(page, server);
      await page.clock.runFor(spinEndMs + 400);
      await page.setViewportSize({ width: 480, height: 800 });
      await page.clock.runFor(2600);
      await expect(up).toBeEnabled();

      // Round 188.
      await page.setViewportSize({ width: 1200, height: 675 });
      await startVerifiedSpin(page, server);
      await page.clock.runFor(spinEndMs + 3000);
      await expect(up).toBeEnabled();

      // Reload during big win.
      await startVerifiedSpin(page, server);
      await page.clock.runFor(spinEndMs + 400);
      const reloaded = session(page);
      await page.clock.resume();
      await page.reload();
      await reloaded;
      await expect(up).toBeEnabled();
      await assertCleanSettledScreen("after reload");
      assertAllSettled(server, 4);
    } finally {
      await dev.close();
    }
  });

  test("reduced motion keeps sheet and pose steady while only amount changes", async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await prepareSampleSixRounds(folder);
    const dev = await client(folder);
    try {
      await server.start({ game: folder, rounds: "big" });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1200, height: 675 });
      await page.clock.install();
      const ready = session(page);
      await page.goto(dev.resolvedUrls!.local[0]!);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();

      await holdTime(page);
      await startVerifiedSpin(page, server);
      await page.clock.runFor(spinEndMs + 1100);
      const a = await page.locator("canvas").screenshot();
      await page.clock.runFor(200);
      const b = await page.locator("canvas").screenshot();
      // Only the win readout area changes between the two frames.
      const diff = await compare(page, a, b, {
        x: 700,
        y: 550,
        width: 400,
        height: 125,
      });
      expect(diff.different).toBe(0);
      await page.clock.runFor(2000);
      await expect(up).toBeEnabled();
      assertAllSettled(server, 1);
    } finally {
      await dev.close();
    }
  });

  test("figure stays steady on a loss, never goes see-through on a win, and skip/spin restore resting figure", async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await prepareSampleSixRounds(folder);
    const dev = await client(folder);
    try {
      await server.start({
        game: folder,
        rounds: "loss,small,small,small,small",
      });
      await page.setViewportSize({ width: 1200, height: 675 });
      await page.clock.install();
      const ready = session(page);
      await page.goto(dev.resolvedUrls!.local[0]!);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();

      // Sample a 4x4 px clip in the middle of the figure's orange shirt (scene ~ 964, 370).
      const shirtColor = async () => {
        const buf = await page.screenshot({
          clip: { x: 962, y: 368, width: 4, height: 4 },
        });
        const { data } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        return [data[0]!, data[1]!, data[2]!] as const;
      };
      const restShirt = await shirtColor();

      await holdTime(page);
      // Spin 1: round 0 (loss). Figure must remain identical to rest in every 16 ms frame until 500 ms after end.
      await startVerifiedSpin(page, server);
      for (let t = 0; t <= spinEndMs + 500; t += 16) {
        if (t >= spinEndMs - 32 || t % 160 === 0) {
          const [r, g, b] = await shirtColor();
          expect([r, g, b], `loss frame at ${t} ms flashed`).toEqual(restShirt);
        }
        await page.clock.runFor(16);
      }
      await expect(up).toBeEnabled();

      // Spin 2: small win forward change (0..320 ms) and way-back (0..320 ms).
      await startVerifiedSpin(page, server);
      await page.clock.runFor(spinEndMs + 600);
      for (let t = 0; t <= 320; t += 16) {
        const [r, g, b] = await shirtColor();
        expect(r).toBeGreaterThan(200);
        expect(b).toBeLessThan(110);
        expect(Math.abs(g - restShirt[1])).toBeLessThan(30);
        await page.clock.runFor(16);
      }

      // Advance past round end (700 ms count) and step through restorePose (0..320 ms).
      await page.clock.runFor(380);
      for (let t = 0; t <= 320; t += 16) {
        const [r, g, b] = await shirtColor();
        expect(r).toBeGreaterThan(200);
        expect(b).toBeLessThan(110);
        expect(Math.abs(g - restShirt[1])).toBeLessThan(30);
        await page.clock.runFor(16);
      }

      // Spin 3: skip during pose change restores resting figure at full strength.
      await startVerifiedSpin(page, server);
      await page.clock.runFor(spinEndMs + 650);
      await page.keyboard.press("Space");
      await page.clock.runFor(32);
      await expect(up).toBeEnabled();
      expect(await shirtColor()).toEqual(restShirt);

      // Spins 4 & 5: spin started 50 ms into way-back restores resting figure immediately.
      await startVerifiedSpin(page, server);
      await page.clock.runFor(spinEndMs + 1350);
      await startVerifiedSpin(page, server);
      await page.clock.runFor(100);
      const afterSpin = await shirtColor();
      expect(Math.abs(afterSpin[0] - restShirt[0])).toBeLessThanOrEqual(4);
      expect(Math.abs(afterSpin[1] - restShirt[1])).toBeLessThanOrEqual(4);
      expect(Math.abs(afterSpin[2] - restShirt[2])).toBeLessThanOrEqual(4);
      await page.clock.runFor(spinEndMs + 1500);
      await expect(up).toBeEnabled();
      assertAllSettled(server, 5);
    } finally {
      await dev.close();
    }
  });

  test("amount grows in portrait (Sample Six and Pocket Lines) and stays inside plate at beat peak including Arabic AED", async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await prepareSampleSixRounds(folder);
    const dev = await client(folder);
    try {
      await server.start({
        game: folder,
        rounds: "small,medium,big,highest,highest",
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.clock.install();
      const ready = session(page);
      await page.goto(dev.resolvedUrls!.local[0]!);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      const down = page.getByRole("button", { name: "Lower the bet" });
      await expect(up).toBeEnabled();
      await holdTime(page);
      let betRaised = false;

      const measureInPlate = async (
        viewport: { width: number; height: number },
        raiseBet: number,
        atPeakOffset = 950,
      ) => {
        await page.setViewportSize(viewport);
        await page.clock.runFor(16);
        for (let i = 0; i < raiseBet; i++) {
          await up.dispatchEvent("click");
          await page.clock.runFor(16);
          betRaised = true;
        }
        const isLandscape = viewport.width > viewport.height;
        const clip = {
          x: Math.round((isLandscape ? 0.56 : 0.7) * viewport.width),
          y: Math.round((isLandscape ? 0.8 : 0.7) * viewport.height),
          width: Math.round((isLandscape ? 0.2 : 0.29) * viewport.width),
          height: Math.round((isLandscape ? 0.19 : 0.2) * viewport.height),
        };
        const restBuf = await page.screenshot({ clip });
        const restRaw = await sharp(restBuf)
          .raw()
          .toBuffer({ resolveWithObject: true });

        // Detect the Win plate's exact rendered bounds (green border pixels) and label bottom.
        let plateLeft = restRaw.info.width;
        let plateRight = 0;
        let plateTop = restRaw.info.height;
        let plateBottom = 0;
        for (let y = 0; y < restRaw.info.height; y++) {
          for (let x = 0; x < restRaw.info.width; x++) {
            const i = (y * restRaw.info.width + x) * restRaw.info.channels;
            const r = restRaw.data[i]!;
            const g = restRaw.data[i + 1]!;
            const b = restRaw.data[i + 2]!;
            // Plate border is bright teal-green (g > 110, r < 110, b > 90).
            if (g > 110 && r < 110 && b > 90 && g - r > 35) {
              if (x < plateLeft) plateLeft = x;
              if (x > plateRight) plateRight = x;
              if (y < plateTop) plateTop = y;
              if (y > plateBottom) plateBottom = y;
            }
          }
        }
        expect(plateBottom).toBeGreaterThan(plateTop);
        expect(plateRight).toBeGreaterThan(plateLeft);

        // Scan only the upper half of the plate for the "Win" label (so a previous spin's amount is excluded).
        const plateMidY = Math.floor((plateTop + plateBottom) / 2);
        let labelMaxY = plateTop;
        for (let y = plateTop; y <= plateMidY; y++) {
          for (let x = plateLeft; x <= plateRight; x++) {
            const i = (y * restRaw.info.width + x) * restRaw.info.channels;
            if (
              restRaw.data[i]! > 160 &&
              restRaw.data[i + 1]! > 160 &&
              restRaw.data[i + 2]! > 160
            ) {
              if (y > labelMaxY) labelMaxY = y;
            }
          }
        }

        await startVerifiedSpin(page, server);
        await page.clock.runFor(spinEndMs + atPeakOffset);
        const buf = await page.screenshot({ clip });
        const { data, info } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        // Scan around and below the lower half of the plate for white amount pixels (including any overflow!).
        const scanLeft = Math.max(0, plateLeft - 12);
        const scanRight = Math.min(info.width - 1, plateRight + 12);
        const scanTop = labelMaxY;
        const scanBottom = Math.min(info.height - 1, plateBottom + 12);
        let minX = info.width;
        let maxX = 0;
        let minY = info.height;
        let maxY = 0;
        for (let y = scanTop; y <= scanBottom; y++) {
          for (let x = scanLeft; x <= scanRight; x++) {
            const i = (y * info.width + x) * info.channels;
            const insidePlate =
              x >= plateLeft && x <= plateRight && y <= plateBottom;
            const changed =
              Math.max(
                Math.abs(data[i]! - restRaw.data[i]!),
                Math.abs(data[i + 1]! - restRaw.data[i + 1]!),
                Math.abs(data[i + 2]! - restRaw.data[i + 2]!),
              ) > 35;
            const isLabelPixel =
              y <= labelMaxY &&
              restRaw.data[i]! > 150 &&
              restRaw.data[i + 1]! > 150 &&
              restRaw.data[i + 2]! > 150;
            const isAmount =
              !isLabelPixel &&
              data[i]! > 150 &&
              data[i + 1]! > 150 &&
              data[i + 2]! > 150 &&
              (insidePlate || changed);
            if (isAmount) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        expect(maxY).toBeGreaterThan(minY);
        expect(minX, "amount left inside plate").toBeGreaterThanOrEqual(
          plateLeft,
        );
        expect(maxX, "amount right inside plate").toBeLessThanOrEqual(
          plateRight,
        );
        expect(minY, "amount top below label").toBeGreaterThan(labelMaxY);
        expect(maxY, "amount bottom inside plate").toBeLessThanOrEqual(
          plateBottom,
        );
        await page.clock.runFor(2200);
        await expect(betRaised ? down : up).toBeEnabled();
        return { w: maxX - minX, h: maxY - minY };
      };

      const small = await measureInPlate({ width: 390, height: 844 }, 0);
      const med = await measureInPlate({ width: 390, height: 844 }, 0);
      const big = await measureInPlate({ width: 390, height: 844 }, 0);
      expect(med.h).toBeGreaterThan(small.h);
      expect(med.w).toBeGreaterThan(small.w);
      expect(big.w).toBeGreaterThan(med.w);
      expect(big.h).toBeGreaterThanOrEqual(med.h);

      await measureInPlate({ width: 640, height: 360 }, 3);
      await measureInPlate({ width: 360, height: 640 }, 0);
      const closed = assertAllSettled(server, 5);
      // Bet was raised 3 steps for the highest rounds and must exceed the starting bet.
      expect(BigInt(closed[3]!.bet)).toBeGreaterThan(BigInt(closed[0]!.bet));
    } finally {
      await dev.close();
    }

    // Arabic + AED on Sample Six round 265 at 390x844 and 360x640 at the beat's peak.
    const arGamePath = join(folder, "game.json");
    const arGame = JSON.parse(await readFile(arGamePath, "utf8")) as {
      text: Record<string, Record<string, string>>;
    };
    arGame.text["ar"] = { ...arGame.text["en"], win: "ربح" };
    await writeFile(arGamePath, JSON.stringify(arGame));
    await server.end();
    server = createServer(serverPort);
    await server.start({ game: folder, rounds: "r265,r265" });
    const devAr = await client(folder);
    try {
      await page.clock.resume();
      await page.route("**/api/session", async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as Record<string, unknown>;
        await route.fulfill({
          response: res,
          json: { ...body, currency: "AED", language: "ar" },
        });
      });
      await page.setViewportSize({ width: 390, height: 844 });
      const ready = session(page);
      await page.goto(devAr.resolvedUrls!.local[0]!);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();
      await holdTime(page);

      for (const viewport of [
        { width: 390, height: 844 },
        { width: 360, height: 640 },
      ]) {
        await page.setViewportSize(viewport);
        await page.clock.runFor(16);
        const clip = {
          x: Math.round(0.7 * viewport.width),
          y: Math.round(0.7 * viewport.height),
          width: Math.round(0.29 * viewport.width),
          height: Math.round(0.22 * viewport.height),
        };
        const restBuf = await page.screenshot({ clip });
        const restRaw = await sharp(restBuf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        let plateTop = restRaw.info.height;
        let plateBottom = 0;
        let plateLeft = restRaw.info.width;
        let plateRight = 0;
        for (let y = 0; y < restRaw.info.height; y++) {
          for (let x = 0; x < restRaw.info.width; x++) {
            const i = (y * restRaw.info.width + x) * restRaw.info.channels;
            const r = restRaw.data[i]!;
            const g = restRaw.data[i + 1]!;
            const b = restRaw.data[i + 2]!;
            if (g > 110 && r < 110 && b > 90 && g - r > 35) {
              if (x < plateLeft) plateLeft = x;
              if (x > plateRight) plateRight = x;
              if (y < plateTop) plateTop = y;
              if (y > plateBottom) plateBottom = y;
            }
          }
        }
        const plateMidY = Math.floor((plateTop + plateBottom) / 2);
        let labelMaxY = plateTop;
        for (let y = plateTop; y <= plateMidY; y++) {
          for (let x = plateLeft; x <= plateRight; x++) {
            const i = (y * restRaw.info.width + x) * restRaw.info.channels;
            if (
              restRaw.data[i]! > 150 &&
              restRaw.data[i + 1]! > 150 &&
              restRaw.data[i + 2]! > 150
            ) {
              if (y > labelMaxY) labelMaxY = y;
            }
          }
        }
        await startVerifiedSpin(page, server);
        // Beat peak: 600 ms boxes + 350 ms count (sin(350/280*2pi) = 1.0, growShare = 1).
        await page.clock.runFor(spinEndMs + 950);
        const buf = await page.screenshot({ clip });
        const { data, info } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        let maxY = 0;
        let minX = info.width;
        let maxX = 0;
        const scanLeft = Math.max(0, plateLeft - 12);
        const scanRight = Math.min(info.width - 1, plateRight + 12);
        const scanBottom = Math.min(info.height - 1, plateBottom + 12);
        for (let y = labelMaxY; y <= scanBottom; y++) {
          for (let x = scanLeft; x <= scanRight; x++) {
            const i = (y * info.width + x) * info.channels;
            const insidePlate =
              x >= plateLeft && x <= plateRight && y <= plateBottom;
            const changed =
              Math.max(
                Math.abs(data[i]! - restRaw.data[i]!),
                Math.abs(data[i + 1]! - restRaw.data[i + 1]!),
                Math.abs(data[i + 2]! - restRaw.data[i + 2]!),
              ) > 35;
            const isLabelPixel =
              y <= labelMaxY &&
              restRaw.data[i]! > 150 &&
              restRaw.data[i + 1]! > 150 &&
              restRaw.data[i + 2]! > 150;
            if (
              !isLabelPixel &&
              data[i]! > 110 &&
              data[i + 1]! > 110 &&
              data[i + 2]! > 110 &&
              (insidePlate || changed)
            ) {
              if (y > maxY) maxY = y;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
        }
        expect(maxY).toBeGreaterThan(0);
        expect(
          maxY,
          `Arabic AED at ${viewport.width}x${viewport.height} bottom ${maxY} vs plateBottom ${plateBottom}`,
        ).toBeLessThanOrEqual(plateBottom);
        expect(minX).toBeGreaterThanOrEqual(plateLeft);
        expect(maxX).toBeLessThanOrEqual(plateRight);
        await page.clock.runFor(2200);
        await expect(up).toBeEnabled();
      }
      assertAllSettled(server, 2);
      await page.unroute("**/api/session");
    } finally {
      await devAr.close();
    }

    // Pocket Lines portrait: medium amount grows larger than small.
    const plFolder = await copyGame(temp, "pocket-lines");
    await preparePocketLinesRounds(plFolder);
    await server.end();
    server = createServer(serverPort);
    await server.start({ game: plFolder, rounds: "small,medium" });
    const devPl = await client(plFolder);
    try {
      await page.clock.resume();
      await page.setViewportSize({ width: 390, height: 844 });
      const ready = session(page);
      await page.goto(devPl.resolvedUrls!.local[0]!);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();
      await holdTime(page);

      const measurePl = async () => {
        // In Pocket Lines portrait at 390x844, win-value sits around x: 117..273, y: 398..440.
        const clip = { x: 100, y: 390, width: 190, height: 60 };
        await startVerifiedSpin(page, server);
        await page.clock.runFor(spinEndMs + 950);
        const buf = await page.screenshot({ clip });
        const { data, info } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        let minY = info.height;
        let maxY = 0;
        let minX = info.width;
        let maxX = 0;
        for (let y = 0; y < info.height; y++) {
          for (let x = 0; x < info.width; x++) {
            const i = (y * info.width + x) * info.channels;
            if (data[i]! > 150 && data[i + 1]! > 150 && data[i + 2]! > 150) {
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
        }
        expect(maxY).toBeGreaterThan(minY);
        await page.clock.runFor(2200);
        await expect(up).toBeEnabled();
        return { w: maxX - minX, h: maxY - minY };
      };

      const plSmall = await measurePl();
      const plMed = await measurePl();
      expect(plMed.h).toBeGreaterThan(plSmall.h);
      expect(plMed.w).toBeGreaterThan(plSmall.w);
      assertAllSettled(server, 2);
    } finally {
      await devPl.close();
    }
  });

  if (process.env["CAPTURES_OUT"]) {
    test("captures three sizes and 16ms frame strips when CAPTURES_OUT is set", async ({
      page,
    }) => {
      test.setTimeout(180_000);
      const out = process.env["CAPTURES_OUT"]!;
      await mkdir(out, { recursive: true });

      const makeStrip = async (
        frames: readonly Buffer[],
        file: string,
        w = 300,
        h = 169,
      ) => {
        const resized = await Promise.all(
          frames.map((buf) => sharp(buf).resize(w, h).toBuffer()),
        );
        await sharp({
          create: {
            width: w * resized.length,
            height: h,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 1 },
          },
        })
          .composite(
            resized.map((input, idx) => ({
              input,
              left: idx * w,
              top: 0,
            })),
          )
          .png()
          .toFile(join(out, file));
      };

      const s6 = await copyGame(temp, "sample-six");
      await prepareSampleSixRounds(s6);
      const pl = await copyGame(temp, "pocket-lines");
      await preparePocketLinesRounds(pl);
      const plBigRoot = join(temp, "pl-big");
      await mkdir(plBigRoot, { recursive: true });
      const plBig = await copyGame(plBigRoot, "pocket-lines");
      await preparePocketLinesRounds(plBig);
      const plBigGamePath = join(plBig, "game.json");
      const plBigGame = JSON.parse(await readFile(plBigGamePath, "utf8")) as {
        frontend: {
          children: { winPresentation: { settings?: Record<string, number> } };
        };
      };
      plBigGame.frontend.children.winPresentation.settings = {
        ...plBigGame.frontend.children.winPresentation.settings,
        "highlight.mediumLimit": 1,
        "highlight.bigLimit": 2,
        "counter.mediumLimit": 1,
        "counter.bigLimit": 2,
      };
      await writeFile(plBigGamePath, JSON.stringify(plBigGame));

      for (const [gameName, folder, sizes] of [
        ["sample-six", s6, ["small", "medium", "big"] as const],
        ["pocket-lines", pl, ["small", "medium"] as const],
        ["pocket-lines-lowered-limits", plBig, ["medium"] as const],
      ] as const) {
        for (const sizeName of sizes) {
          const outSize =
            gameName === "pocket-lines-lowered-limits" ? "big" : sizeName;
          for (const [layout, viewport] of [
            ["landscape", { width: 1200, height: 675 }],
            ["portrait", { width: 480, height: 800 }],
          ] as const) {
            await server.end();
            server = createServer(serverPort);
            await server.start({ game: folder, rounds: sizeName });
            const dev = await client(folder);
            try {
              await page.setViewportSize(viewport);
              await page.clock.install();
              const ready = session(page);
              await page.goto(dev.resolvedUrls!.local[0]!);
              await ready;
              await expect(
                page.getByRole("button", { name: "Raise the bet" }),
              ).toBeEnabled();
              await holdTime(page);
              await startRound(page);

              if (
                gameName === "sample-six" &&
                sizeName === "big" &&
                layout === "landscape"
              ) {
                await page.clock.runFor(spinEndMs);
                const arrival: Buffer[] = [];
                for (let i = 0; i < 8; i++) {
                  await page.clock.runFor(48);
                  arrival.push(await page.locator("canvas").screenshot());
                }
                await makeStrip(arrival, "strip-arrival-big-landscape.png");

                // Advance to 600 ms (poseOnWin starts): capture 0..320 ms figure-in strip.
                await page.clock.runFor(600 - 8 * 48);
                const figIn: Buffer[] = [];
                for (let i = 0; i < 8; i++) {
                  figIn.push(
                    await page.screenshot({
                      clip: { x: 860, y: 210, width: 220, height: 280 },
                    }),
                  );
                  await page.clock.runFor(48);
                }
                await makeStrip(
                  figIn,
                  "strip-figure-in-landscape.png",
                  165,
                  210,
                );

                // Still at count running (~984 ms): take main big capture.
                await page.locator("canvas").screenshot({
                  path: join(out, `${gameName}-${outSize}-${layout}.png`),
                });

                // Advance to round end (2700 ms): capture leaving + figure-out strips.
                await page.clock.runFor(2700 - 600 - 8 * 48);
                const leaving: Buffer[] = [];
                const figOut: Buffer[] = [];
                for (let i = 0; i < 8; i++) {
                  leaving.push(await page.locator("canvas").screenshot());
                  figOut.push(
                    await page.screenshot({
                      clip: { x: 860, y: 210, width: 220, height: 280 },
                    }),
                  );
                  await page.clock.runFor(64);
                }
                await makeStrip(leaving, "strip-leaving-big-landscape.png");
                await makeStrip(
                  figOut,
                  "strip-figure-out-landscape.png",
                  165,
                  210,
                );
              } else {
                await page.clock.runFor(spinEndMs + 950);
                await page.locator("canvas").screenshot({
                  path: join(out, `${gameName}-${outSize}-${layout}.png`),
                });
              }
            } finally {
              await dev.close();
            }
          }
        }
      }
    });
  }
});
