import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { BuiltScene } from "@slotbench/scene";
import { fitScene } from "mechanaria-engine-frontend/scene";
import sharp from "sharp";
import { createServer as vite } from "vite";
import { createServer } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { holdTime } from "./time.ts";

const games = new URL("../../../../libs/mechanaria/games/", import.meta.url);
const configFile = fileURLToPath(
  new URL("../vite.config.mjs", import.meta.url),
);
let temp: string;
let server: ReturnType<typeof createServer>;

test.beforeEach(async () => {
  server = createServer();
  temp = await mkdtemp(join(tmpdir(), "mechanaria ü "));
});

test.afterEach(async () => {
  await server.end();
  await rm(temp, { recursive: true });
});

async function copy(source = "pocket-lines") {
  const folder = join(temp, source);
  await mkdir(folder);
  await Promise.all(
    ["game.json", "assets", "scene", "math"].map((name) =>
      cp(new URL(`${source}/${name}`, games), join(folder, name), {
        recursive: true,
      }),
    ),
  );
  return folder;
}

async function client(folder: string) {
  const previous = process.env.MECHANARIA_GAME;
  const previousPort = process.env.MECHANARIA_SERVER_PORT;
  process.env.MECHANARIA_GAME = folder;
  process.env.MECHANARIA_SERVER_PORT = process.env.MECHANARIA_SERVER_E2E_PORT;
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

function session(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/session" && response.ok(),
  );
}

test("a game from another folder waits for its server and plays its own recorded round", async ({
  page,
}) => {
  const folder = await copy();
  const game = join(folder, "game.json");
  const scene = join(folder, "scene/scene.json");
  const json = await readFile(game, "utf8");
  const title = "Another table";
  await writeFile(
    game,
    json
      .replace('"title": "Pocket Lines"', `"title": "${title}"`)
      .replaceAll("pocket-table", "another-table"),
  );
  await writeFile(
    scene,
    (await readFile(scene, "utf8")).replace(
      '"sceneId": "pocket-table"',
      '"sceneId": "another-table"',
    ),
  );
  const dev = await client(folder);
  try {
    const ready = session(page);
    const address = dev.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    await page.setViewportSize({ width: 800, height: 450 });
    await page.goto(address);
    await expect(page).toHaveTitle(title);
    await expect(page.locator("canvas")).toHaveAttribute("aria-label", title);
    await expect(page.getByRole("status")).toContainText("Trying again");
    await server.start({ game: folder, rounds: "win" });
    await ready;
    await expect(page.getByRole("status")).toBeEmpty();
    await page.keyboard.press("Space");
    await expect
      .poll(() => server.closed())
      .toEqual([
        { as: "settled", bet: "100", total: "3000000", balance: "100200" },
      ]);
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    await dev.close();
  }
});

for (const changed of ["title", "scene", "math"] as const) {
  test(`stops before making a session for different ${changed}`, async ({
    page,
  }) => {
    const folder = await copy(changed === "math" ? "sample-six" : undefined);
    if (changed === "title") {
      const path = join(folder, "game.json");
      await writeFile(
        path,
        (await readFile(path, "utf8")).replace(
          '"title": "Pocket Lines"',
          '"title": "Another title"',
        ),
      );
    } else if (changed === "scene") {
      const path = join(folder, "scene/scene.json");
      const scene = JSON.parse(await readFile(path, "utf8")) as {
        projectId: string;
      };
      await writeFile(
        path,
        JSON.stringify({ ...scene, projectId: "another-project" }),
      );
    }
    await server.start({ game: folder });
    let requests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/session") requests++;
    });
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("different games");
    await page.keyboard.press("Space");
    expect(requests).toBe(0);
    expect(server.entries()).toEqual(["server"]);
  });
}

test("rejects an old server before making a session", async ({ page }) => {
  let started = 0;
  await page.route("**/api/session", (route) => {
    started++;
    return route.abort();
  });
  await page.route("**/api/game", (route) => route.fulfill({ status: 404 }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("server is too old");
  expect(started).toBe(0);
});

for (const upright of [false, true]) {
  test(`Sample Six announces only its feature in ${upright ? "portrait" : "landscape"}`, async ({
    page,
  }, info) => {
    const folder = await copy("sample-six");
    const dev = await client(folder);
    const tall = { width: 390, height: 664 };
    const wide = { width: 640, height: 360 };
    const start = upright ? tall : wide;
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("The client did not start.");
      await listenToSpeakers(page);
      await page.setViewportSize(start);
      await page.clock.install();
      await server.start({
        game: folder,
        rounds: "loss,line-win,feature,feature,feature",
      });
      const ready = session(page);
      await page.goto(address);
      await ready;
      const spin = page.getByRole("button", { name: "Spin", exact: true });
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();
      await holdTime(page);
      const canvas = page.locator("canvas");
      const hasPlate = async (capture?: string) => {
        const picture = await canvas.screenshot(
          capture ? { path: info.outputPath(capture) } : {},
        );
        const {
          data,
          info: { channels },
        } = await sharp(picture).raw().toBuffer({ resolveWithObject: true });
        let pixels = 0;
        for (let i = 0; i < data.length; i += channels) {
          if (data[i] === 42 && data[i + 1] === 25 && data[i + 2] === 62)
            pixels++;
        }
        return pixels > 1_000;
      };
      const startRound = async () => {
        const response = page.waitForResponse(
          (answer) => new URL(answer.url()).pathname === "/api/spin",
        );
        await page.keyboard.press("Space");
        await response;
        await expect(up).toBeDisabled();
      };
      const finishAt = async (started: number) => {
        for (let i = 0; i < 160; i++) {
          if (await up.isEnabled())
            return (await page.evaluate(() => Date.now())) - started;
          await page.clock.runFor(50);
        }
        throw new Error("The round never reached idle.");
      };
      const soundCount = async (sound: string) =>
        (await soundsInOrder(page)).filter((id) => id === sound).length;
      const advanceUntil = async (sound: string, count: number) => {
        for (let i = 0; i < 70 && (await soundCount(sound)) < count; i++)
          await page.clock.runFor(100);
        expect(await soundCount(sound), sound).toBe(count);
      };
      expect(await hasPlate()).toBe(false);
      const lossStarted = await page.evaluate(() => Date.now());
      await startRound();
      const lossAt = await finishAt(lossStarted);
      expect(lossAt).toBeGreaterThanOrEqual(1100);
      expect(lossAt).toBeLessThanOrEqual(1200);
      expect(await hasPlate()).toBe(false);
      const lineStarted = await page.evaluate(() => Date.now());
      await startRound();
      await advanceUntil("line-win", 1);
      expect(await hasPlate("line.png")).toBe(false);
      const lineAt = await finishAt(lineStarted);
      expect(lineAt).toBeGreaterThanOrEqual(2900);
      expect(lineAt).toBeLessThanOrEqual(3050);
      expect(await soundCount("620 ms")).toBe(0);

      await startRound();
      await advanceUntil("620 ms", 1);
      expect(await hasPlate("feature.png")).toBe(true);
      await page.setViewportSize(upright ? wide : tall);
      expect(await hasPlate("turned.png")).toBe(true);
      await page.clock.runFor(2500);
      expect(await hasPlate()).toBe(true);
      await page.clock.runFor(800);
      await expect(up).toBeEnabled();
      expect(await hasPlate()).toBe(false);
      await page.setViewportSize(start);

      await startRound();
      await advanceUntil("620 ms", 2);
      expect(await hasPlate()).toBe(true);
      await expect(spin).toBeEnabled();
      await page.keyboard.press("Space");
      await expect(up).toBeEnabled();
      expect(await hasPlate()).toBe(false);

      await startRound();
      await advanceUntil("620 ms", 3);
      expect(await hasPlate()).toBe(true);
      const resumed = session(page);
      await page.reload();
      await resumed;
      await expect(up).toBeEnabled();
      expect(await hasPlate()).toBe(false);
      expect(server.closed().map(({ as, total }) => [as, total])).toEqual([
        ["settled", "0"],
        ["settled", "1000000"],
        ["settled", "4000000"],
        ["settled", "4000000"],
        ["settled", "4000000"],
      ]);
    } finally {
      await dev.close();
    }
  });
}

test("dev checks the frontend before serving the game", async () => {
  const folder = await copy();
  const path = join(folder, "game.json");
  const game = JSON.parse(await readFile(path, "utf8")) as {
    frontend: { orchestrations: Record<string, unknown> };
  };
  expect(Object.hasOwn(game.frontend.orchestrations, "drawn")).toBe(true);
  delete game.frontend.orchestrations["drawn"];
  await writeFile(path, JSON.stringify(game));
  await expect(client(folder)).rejects.toThrow(
    /game\.json frontend\/orchestrations:.*drawn/,
  );
});

for (const viewport of [
  { width: 640, height: 360 },
  { width: 390, height: 664 },
  { width: 360, height: 640 },
]) {
  test(`Sample Six plays with its buttons at ${viewport.width} × ${viewport.height}`, async ({
    page,
  }, info) => {
    const folder = await copy("sample-six");
    const dev = await client(folder);
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("The client did not start.");
      await server.start({
        game: folder,
        rounds: "line-win",
        balance: "1000000",
      });
      await page.setViewportSize(viewport);
      await page.clock.install();
      const ready = session(page);
      await page.goto(address);
      await ready;
      const spin = page.getByRole("button", { name: "Spin", exact: true });
      const up = page.getByRole("button", { name: "Raise the bet" });
      const down = page.getByRole("button", { name: "Lower the bet" });
      await expect(up).toBeEnabled();
      const scene = BuiltScene.parse(
        JSON.parse(await readFile(join(folder, "scene", "scene.json"), "utf8")),
      );
      const layout =
        scene.layouts[
          viewport.width > viewport.height ? "landscape" : "portrait"
        ]!;
      const fit = fitScene(viewport, layout.size, layout.safeArea);
      const position = (id: string) => {
        const at = layout.placements[id]!.position;
        return {
          x: fit.x + fit.scale * (layout.safeArea.x + at.x),
          y: fit.y + fit.scale * (layout.safeArea.y + at.y),
        };
      };
      const press = (id: string, dx = 0, dy = 0) => {
        const { x, y } = position(id);
        return page.mouse.click(x + dx, y + dy);
      };
      await page
        .locator("canvas")
        .screenshot({ path: info.outputPath("rest.png") });
      await press("bet-plus", 21.5);
      await expect(down).toBeEnabled();
      await press("bet-minus", 0, -21.5);
      await expect(down).toBeDisabled();
      await holdTime(page);
      const response = page.waitForResponse(
        (answer) => new URL(answer.url()).pathname === "/api/spin",
      );
      await expect(spin).toBeEnabled();
      await press("spin-button");
      await response;
      await page.clock.runFor(16_000);
      await expect(up).toBeEnabled();
      expect(server.closed()).toMatchObject([{ as: "settled", bet: "100" }]);
      const picture = await page
        .locator("canvas")
        .screenshot({ path: info.outputPath("win.png") });
      if (viewport.width !== 360) {
        const {
          data,
          info: { width, channels },
        } = await sharp(picture).raw().toBuffer({ resolveWithObject: true });
        const luminance = (x: number, y: number) => {
          const at = (y * width + x) * channels;
          const linear = (offset: number) => {
            const value = data[at + offset]! / 255;
            return value <= 0.04045
              ? value / 12.92
              : ((value + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * linear(0) + 0.7152 * linear(1) + 0.0722 * linear(2);
        };
        for (const [part, plateWidth] of [
          ["balance", viewport.width === 640 ? 98 : 116],
          ["bet", viewport.width === 640 ? 47 : 60],
          ["win", viewport.width === 640 ? 47 : 60],
        ] as const) {
          const { x, y } = position(part + "-readout");
          const left = Math.ceil(x - plateWidth / 2 + 3);
          const right = Math.floor(x + plateWidth / 2 - 3);
          const ground = luminance(Math.floor(x), Math.floor(y));
          expect(ground, part + " sits on a dark plate").toBeLessThan(0.035);
          for (const [index, center] of [y - 9, y + 9].entries()) {
            const rows: number[] = [];
            for (let yy = Math.ceil(center - 9); yy < center + 9; yy++) {
              for (let xx = left; xx <= right; xx++) {
                if ((luminance(xx, yy) + 0.05) / (ground + 0.05) >= 4.5) {
                  rows.push(yy);
                  break;
                }
              }
            }
            expect(
              rows.length,
              `${part} line ${index + 1} has 12 rows at 4.5:1`,
            ).toBeGreaterThanOrEqual(12);
          }
        }
      }
    } finally {
      await dev.close();
    }
  });
}

test("declines a press after a restart with different game files and the same journal", async ({
  page,
}) => {
  const ready = session(page);
  await server.start();
  await page.goto("/");
  await ready;
  const before = server.entries();
  expect(before).toContain("session");
  await server.kill();
  const folder = await copy();
  const path = join(folder, "game.json");
  await writeFile(
    path,
    (await readFile(path, "utf8")).replace(
      '"title": "Pocket Lines"',
      '"title": "Another title"',
    ),
  );
  await server.start({ game: folder });
  await page.keyboard.press("Space");
  await expect(page.getByRole("alert")).toContainText("different games");
  await expect(
    page.getByRole("button", { name: "Spin", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Space");
  expect(server.entries()).toEqual(before);
});
