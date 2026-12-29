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
  if (rounds[188]) {
    await writeFile(
      join(folder, "math/rounds/r188.json"),
      JSON.stringify(rounds[188]),
    );
  }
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
      await holdTime(page);
      for (const [roundName, expectedMs] of [
        ["small", 1300],
        ["medium", 2200],
        ["big", 2700],
        ["multi2", 2800],
      ] as const) {
        const atRest = await page.screenshot({
          clip: { x: 240, y: 80, width: 700, height: 420 },
        });
        await startRound(page);
        await page.clock.runFor(spinEndMs);
        await expect(up).toBeDisabled();

        // Sample the reel area at 360 ms to confirm sheet/boxes are visible.
        await page.clock.runFor(360);
        const atSettled = await page.screenshot({
          clip: { x: 240, y: 80, width: 700, height: 420 },
        });
        const diff = await compare(page, atRest, atSettled, {
          x: 0,
          y: 0,
          width: 0,
          height: 0,
        });
        expect(diff.different, roundName).toBeGreaterThan(0);

        // Within 1-2 frames of expectedMs: still presenting before, idle after.
        await page.clock.runFor(expectedMs - 360 - 16);
        await expect(up).toBeDisabled();
        await page.clock.runFor(64);
        await expect(up).toBeEnabled();
      }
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
      await drawLess(page);

      // Skip during big win.
      await holdTime(page);
      await startRound(page);
      await page.clock.runFor(spinEndMs + 400);
      await page.keyboard.press("Space");
      await page.clock.runFor(100);
      await expect(up).toBeEnabled();

      // Turn during big win.
      await startRound(page);
      await page.clock.runFor(spinEndMs + 400);
      await page.setViewportSize({ width: 480, height: 800 });
      await page.clock.runFor(2600);
      await expect(up).toBeEnabled();

      // Round 188.
      await page.setViewportSize({ width: 1200, height: 675 });
      await startRound(page);
      await page.clock.runFor(spinEndMs + 3000);
      await expect(up).toBeEnabled();

      // Reload during big win.
      await startRound(page);
      await page.clock.runFor(spinEndMs + 400);
      const reloaded = session(page);
      await page.reload();
      await reloaded;
      await expect(up).toBeEnabled();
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
      await startRound(page);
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
    } finally {
      await dev.close();
    }
  });

  test("figure change never goes see-through in either direction, and skip restores resting figure", async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await prepareSampleSixRounds(folder);
    const dev = await client(folder);
    try {
      await server.start({ game: folder, rounds: "small,small,small" });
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
      await startRound(page);
      await page.clock.runFor(spinEndMs + 600);
      // Forward change (0..320 ms in 16 ms steps): shirt remains solid orange (never background teal).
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

      // Skip during pose change restores resting figure at full strength.
      await startRound(page);
      await page.clock.runFor(spinEndMs + 650);
      await page.keyboard.press("Space");
      await page.clock.runFor(32);
      await expect(up).toBeEnabled();
      expect(await shirtColor()).toEqual(restShirt);

      // Spin started 50 ms into way-back restores resting figure immediately.
      await startRound(page);
      await page.clock.runFor(spinEndMs + 1350);
      await startRound(page);
      await page.clock.runFor(100);
      const afterSpin = await shirtColor();
      expect(Math.abs(afterSpin[0] - restShirt[0])).toBeLessThanOrEqual(4);
      expect(Math.abs(afterSpin[1] - restShirt[1])).toBeLessThanOrEqual(4);
      expect(Math.abs(afterSpin[2] - restShirt[2])).toBeLessThanOrEqual(4);
    } finally {
      await dev.close();
    }
  });

  test("amount grows in portrait 390x844 and stays inside its readout at smallest windows", async ({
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
      await expect(up).toBeEnabled();
      await holdTime(page);

      const measureAmountHeight = async (
        viewport: { width: number; height: number },
        raiseBet: number,
      ) => {
        await page.setViewportSize(viewport);
        for (let i = 0; i < raiseBet; i++) await up.click({ force: true });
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

        await startRound(page);
        await page.clock.runFor(spinEndMs + 900);
        const buf = await page.screenshot({ clip });
        const { data, info } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        let minY = info.height;
        let maxY = 0;
        for (let y = 0; y < info.height; y++) {
          for (let x = 0; x < info.width; x++) {
            const i = (y * info.width + x) * info.channels;
            const changed =
              Math.abs(data[i]! - restRaw.data[i]!) > 40 &&
              data[i]! > 150 &&
              data[i + 1]! > 150 &&
              data[i + 2]! > 150;
            if (changed) {
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        expect(maxY).toBeGreaterThan(minY);
        await page.clock.runFor(2000);
        await expect(up).toBeEnabled();
        return maxY - minY;
      };

      const smallH = await measureAmountHeight({ width: 390, height: 844 }, 0);
      const medH = await measureAmountHeight({ width: 390, height: 844 }, 0);
      const bigH = await measureAmountHeight({ width: 390, height: 844 }, 0);
      expect(medH).toBeGreaterThan(smallH);
      expect(bigH).toBeGreaterThan(medH);

      await measureAmountHeight({ width: 640, height: 360 }, 3);
      await measureAmountHeight({ width: 360, height: 640 }, 0);
    } finally {
      await dev.close();
    }
  });

  if (process.env["CAPTURES_OUT"]) {
    test("captures three sizes and 16ms frame strip when CAPTURES_OUT is set", async ({
      page,
    }) => {
      const out = process.env["CAPTURES_OUT"]!;
      await mkdir(out, { recursive: true });

      const s6 = await copyGame(temp, "sample-six");
      await prepareSampleSixRounds(s6);
      for (const [gameName, folder, sizes] of [
        ["sample-six", s6, ["small", "medium", "big"] as const],
        [
          "pocket-lines",
          await copyGame(temp, "pocket-lines"),
          ["small", "medium"] as const,
        ],
      ] as const) {
        if (gameName === "pocket-lines") {
          const bytes = await readFile(join(folder, "math/pocket-lines.tar"));
          const verified = verifyArchive(bytes);
          if (!verified.ok) throw new Error("Bad pocket-lines archive");
          const rounds = verified.archive.rounds.map((r) =>
            mustPass("round", checkRecordedRound(r)),
          );
          const small = rounds.find(
            (r) => Number(r.total) > 0 && Number(r.total) / Number(r.wager) < 3,
          );
          const medium = rounds.find(
            (r) => Number(r.total) / Number(r.wager) >= 3,
          );
          if (small)
            await writeFile(
              join(folder, "math/rounds/small.json"),
              JSON.stringify(small),
            );
          if (medium)
            await writeFile(
              join(folder, "math/rounds/medium.json"),
              JSON.stringify(medium),
            );
        }
        for (const sizeName of sizes) {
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
              await page.clock.runFor(spinEndMs + 900);
              await page.locator("canvas").screenshot({
                path: join(out, `${gameName}-${sizeName}-${layout}.png`),
              });
              if (
                gameName === "sample-six" &&
                sizeName === "big" &&
                layout === "landscape"
              ) {
                const frames: Buffer[] = [];
                for (let i = 0; i < 8; i++) {
                  await page.clock.runFor(16);
                  frames.push(await page.locator("canvas").screenshot());
                }
                const w = 300;
                const h = 169;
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
                  .toFile(join(out, "strip-big-landscape.png"));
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
