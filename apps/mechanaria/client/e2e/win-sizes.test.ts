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
  const find = (pred: (r: (typeof rounds)[number]) => boolean, label: string) => {
    const found = rounds.find(pred);
    if (!found) throw new Error(`Missing ${label} round in sample-six.tar`);
    return found;
  };
  const acceptedCount = (r: (typeof rounds)[number]) => {
    const ev = r.events.find((e) => e.payload.kind === "win-rules-evaluated");
    if (ev?.payload.kind !== "win-rules-evaluated") return 0;
    return ev.payload.candidates.filter((c) => c.disposition === "accepted").length;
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
        (r) =>
          Number(r.total) / Number(r.wager) >= 8 && acceptedCount(r) === 1,
        "big",
      ),
    ),
  );
  await writeFile(
    join(folder, "math/rounds/multi2.json"),
    JSON.stringify(find((r) => acceptedCount(r) === 2, "multi2")),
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

        // Step through the first 400 ms of arrival in 16 ms frames and verify no abrupt jump.
        let prev = await page.locator("canvas").screenshot();
        for (let t = 0; t < 400; t += 16) {
          await page.clock.runFor(16);
          const next = await page.locator("canvas").screenshot();
          const diff = await compare(page, next, prev, nothing);
          expect(diff.different).toBeLessThan(120_000);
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
            await page
              .locator("canvas")
              .screenshot({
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
                  resized.map((input, idx) => ({ input, left: idx * w, top: 0 })),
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
