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
  const verified = await verifyArchive(bytes);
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
}

const spinEndMs = 1100;
const nothing = { x: 0, y: 0, width: 0, height: 0 };

test.describe("wins in three sizes", () => {
  for (const [roundName, expectedMs] of [
    ["small", 1300],
    ["medium", 2200],
    ["big", 2700],
    ["multi2", 2800],
  ] as const) {
    test(`${roundName} win lasts ${expectedMs} ms after reels rest and eases in/out smoothly`, async ({
      page,
    }) => {
      const folder = await copyGame(temp, "sample-six");
      await prepareSampleSixRounds(folder);
      const dev = await client(folder);
      try {
        await server.start({ game: folder, rounds: roundName });
        await page.setViewportSize({ width: 1200, height: 675 });
        await page.clock.install();
        const ready = session(page);
        await page.goto(dev.resolvedUrls!.local[0]!);
        await ready;
        const up = page.getByRole("button", { name: "Raise the bet" });
        await expect(up).toBeEnabled();

        await holdTime(page);
        await startRound(page);
        // Advance to when reels rest.
        await page.clock.runFor(spinEndMs);
        await expect(up).toBeDisabled();

        // Step through the first 400 ms of arrival in 16 ms frames and verify no abrupt jump in the sheet.
        let prev = await page.locator("canvas").screenshot();
        for (let t = 0; t < 400; t += 16) {
          await page.clock.runFor(16);
          const next = await page.locator("canvas").screenshot();
          const diff = await compare(page, next, prev, {
            x: 220,
            y: 0,
            width: 980,
            height: 675,
          });
          expect(diff.largest).toBeLessThan(35);
          prev = next;
        }

        // Just before expectedMs - 100 ms, still presenting.
        await page.clock.runFor(expectedMs - 400 - 100);
        await expect(up).toBeDisabled();

        // After expectedMs + 100 ms, round is idle and bet button is enabled.
        await page.clock.runFor(200);
        await expect(up).toBeEnabled();
      } finally {
        await dev.close();
      }
    });
  }

  test("skip, turn, and reload during a big win settle cleanly", async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await prepareSampleSixRounds(folder);
    const dev = await client(folder);
    try {
      await server.start({ game: folder, rounds: "big" });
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
      await page.clock.runFor(100);
      await page.clock.runFor(2500);
      await expect(up).toBeEnabled();

      // Reload during big win.
      await page.setViewportSize({ width: 1200, height: 675 });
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
      await page.clock.runFor(spinEndMs + 900);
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
      await server.start({ game: folder, rounds: "small" });
      await page.setViewportSize({ width: 1200, height: 675 });
      await page.clock.install();
      const ready = session(page);
      await page.goto(dev.resolvedUrls!.local[0]!);
      await ready;
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();

      // Sample a pixel in the middle of the figure's orange shirt (scene ~ 964, 370).
      const shirtColor = async () => {
        const buf = await page.locator("canvas").screenshot();
        const { data, info } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        const x = Math.round((964 / 1200) * info.width);
        const y = Math.round((370 / 675) * info.height);
        const i = (y * info.width + x) * info.channels;
        return [data[i]!, data[i + 1]!, data[i + 2]!] as const;
      };
      const restShirt = await shirtColor();

      await holdTime(page);
      await startRound(page);
      await page.clock.runFor(spinEndMs + 600);
      // Forward change (0..180 ms in 16 ms steps): shirt remains solid orange (never background teal).
      for (let t = 0; t <= 180; t += 16) {
        const [r, g, b] = await shirtColor();
        expect(r).toBeGreaterThan(200);
        expect(b).toBeLessThan(110);
        expect(Math.abs(g - restShirt[1])).toBeLessThan(30);
        await page.clock.runFor(16);
      }

      // Advance past round end (700 ms count) and step through restorePose (0..180 ms).
      await page.clock.runFor(520);
      for (let t = 0; t <= 180; t += 16) {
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
    } finally {
      await dev.close();
    }
  });

  test("amount grows in portrait 390x844 and stays inside its readout at smallest windows", async ({
    page,
  }) => {
    const folder = await copyGame(temp, "sample-six");
    await prepareSampleSixRounds(folder);

    const measureAmountHeight = async (
      viewport: { width: number; height: number },
      roundName: string,
      raiseBet: number,
    ) => {
      await server.end();
      server = createServer(serverPort);
      await server.start({ game: folder, rounds: roundName });
      const dev = await client(folder);
      try {
        await page.setViewportSize(viewport);
        await page.clock.install();
        const ready = session(page);
        await page.goto(dev.resolvedUrls!.local[0]!);
        await ready;
        const up = page.getByRole("button", { name: "Raise the bet" });
        await expect(up).toBeEnabled();
        for (let i = 0; i < raiseBet; i++) await up.click({ force: true });
        await holdTime(page);
        const restBuf = await page.locator("canvas").screenshot();
        const restRaw = await sharp(restBuf)
          .raw()
          .toBuffer({ resolveWithObject: true });

        await startRound(page);
        await page.clock.runFor(spinEndMs + 900);
        const buf = await page.locator("canvas").screenshot();
        const { data, info } = await sharp(buf)
          .raw()
          .toBuffer({ resolveWithObject: true });
        const isLandscape = viewport.width > viewport.height;
        // Scan the lower half of the Win readout area for the amount's rendered pixels.
        const x0 = Math.round((isLandscape ? 0.56 : 0.7) * info.width);
        const x1 = Math.round((isLandscape ? 0.76 : 0.99) * info.width);
        const y0 = Math.round((isLandscape ? 0.8 : 0.7) * info.height);
        const y1 = Math.round((isLandscape ? 0.99 : 0.9) * info.height);
        let minY = info.height;
        let maxY = 0;
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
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
        return maxY - minY;
      } finally {
        await dev.close();
      }
    };

    const smallH = await measureAmountHeight(
      { width: 390, height: 844 },
      "small",
      0,
    );
    const medH = await measureAmountHeight(
      { width: 390, height: 844 },
      "medium",
      0,
    );
    const bigH = await measureAmountHeight(
      { width: 390, height: 844 },
      "big",
      0,
    );
    expect(medH).toBeGreaterThan(smallH);
    expect(bigH).toBeGreaterThan(medH);

    await measureAmountHeight({ width: 640, height: 360 }, "highest", 3);
    await measureAmountHeight({ width: 360, height: 640 }, "highest", 3);
  });

  test("captures three sizes and 16ms frame strip when CAPTURES_OUT is set", async ({
    page,
  }) => {
    const out = process.env["CAPTURES_OUT"];
    test.skip(!out, "Set CAPTURES_OUT to generate captures");
    await mkdir(out!, { recursive: true });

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
        const verified = await verifyArchive(bytes);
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
              path: join(out!, `${gameName}-${sizeName}-${layout}.png`),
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
                .toFile(join(out!, "strip-big-landscape.png"));
            }
          } finally {
            await dev.close();
          }
        }
      }
    }
  });
});
