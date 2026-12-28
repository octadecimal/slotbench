import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { expect, test, type Page } from "@playwright/test";
import { BuiltScene } from "@slotbench/scene";
import { fitScene } from "mechanaria-engine-frontend/scene";
import sharp from "sharp";
import { createServer as vite } from "vite";
import {
  compareRestPicture,
  cutPicture,
  measureReelPicture,
  tileReels,
} from "./made-edge.test-support.ts";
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

test("Pocket Lines keeps the default Label pixels", async ({ page }) => {
  await server.start();
  await page.setViewportSize({ width: 640, height: 360 });
  const up = page.getByRole("button", { name: "Raise the bet" });
  const open = async () => {
    const ready = session(page);
    await page.goto("/");
    await ready;
    await expect(up).toBeEnabled();
    return page.locator("canvas").screenshot();
  };
  const actual = await open();
  let restored = false;
  await page.route(
    (url) => url.pathname.endsWith("/label/frontend/src/index.ts"),
    async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      expect(source).toContain("look(wordLook)");
      expect(source).toContain("...look(valueLook)");
      restored = true;
      await route.fulfill({
        response,
        body: source
          .replace("look(wordLook)", '{ size: 24, color: "#a9c6c0" }')
          .replace("...look(valueLook)", 'size: 34, color: "#ffffff"'),
      });
    },
  );
  const original = await open();
  expect(restored).toBe(true);
  expect(actual.equals(original)).toBe(true);
});

for (const layout of ["landscape", "portrait"] as const) {
  const size =
    layout === "landscape"
      ? { width: 1200, height: 675 }
      : { width: 480, height: 800 };
  test(`Sample Six shows the original pictures and grid at rest in ${layout}`, async ({
    page,
  }) => {
    const folder = await copy("sample-six");
    const dev = await client(folder);
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("The client did not start.");
      await server.start({ game: folder });
      await page.setViewportSize(size);
      const ready = session(page);
      await page.goto(address);
      await ready;
      await expect(
        page.getByRole("button", { name: "Raise the bet" }),
      ).toBeEnabled();
      const { compared, differences } = await compareRestPicture(
        page,
        folder,
        layout,
      );
      expect(compared).toBeGreaterThan(40);
      expect(differences).toEqual([]);
      expect(server.opened()).toBe(0);
    } finally {
      await dev.close();
    }
  });
  for (const tiles of ["cell", "shadow"] as const)
    test(`Sample Six painted edges during the first spin in ${layout} with ${tiles} tiles`, async ({
      page,
    }) => {
      const folder = await copy("sample-six");
      await tileReels(folder, tiles);
      const dev = await client(folder);
      try {
        const address = dev.resolvedUrls?.local[0];
        if (!address) throw new Error("The client did not start.");
        await server.start({ game: folder, rounds: "loss" });
        await page.setViewportSize(size);
        await page.clock.install();
        const ready = session(page);
        await page.goto(address);
        await ready;
        const up = page.getByRole("button", { name: "Raise the bet" });
        await expect(up).toBeEnabled();
        const measure = await measureReelPicture(page, layout);
        const checked = new Set<string>();
        const check = async (step: number) => {
          const { lip, gap, covered, stripe } = await measure();
          expect(covered).toBeGreaterThan(60_000);
          expect(lip, `step ${step}: symbols outside the painted opening`).toBe(
            0,
          );
          expect(gap, `step ${step}: uncovered opening`).toBe(0);
          checked.add(stripe);
        };
        await check(0);
        await holdTime(page);
        const response = page.waitForResponse(
          (answer) => new URL(answer.url()).pathname === "/api/spin",
        );
        await page.keyboard.press("Space");
        await response;
        await expect(up).toBeDisabled();
        for (let step = 1; step <= 10; step++) {
          await page.clock.runFor(33);
          await check(step);
        }
        expect(checked.size).toBeGreaterThan(5);
        await page.clock.runFor(16_000);
        await expect(up).toBeEnabled();
        expect(server.closed().map(({ total }) => total)).toEqual(["0"]);
      } finally {
        await dev.close();
      }
    });
}

test.describe("spin captures", () => {
  for (const [game, layout, size, round, film] of [
    ["pocket-lines", "portrait", { width: 480, height: 800 }, "win", true],
    [
      "sample-six",
      "landscape",
      { width: 1200, height: 675 },
      "line-win",
      false,
    ],
    ["sample-six", "portrait", { width: 480, height: 800 }, "line-win", true],
  ] as const) {
    test(`${game} reuses decoded art while spinning in ${layout}`, async ({
      browser,
    }, info) => {
      const folder = await copy(game);
      const dev = await client(folder);
      const context = await browser.newContext({
        viewport: size,
        ...(film && { recordVideo: { dir: info.outputPath(), size } }),
      });
      try {
        const page = await context.newPage();
        const address = dev.resolvedUrls?.local[0];
        if (!address) throw new Error("The client did not start.");
        await page.addInitScript(() => {
          let decodes = 0;
          document.addEventListener("DOMContentLoaded", () => {
            document.documentElement.dataset["decodes"] = String(decodes);
          });
          window.createImageBitmap = new Proxy(
            window.createImageBitmap.bind(window),
            {
              apply(target, receiver, args): Promise<ImageBitmap> {
                document.documentElement.dataset["decodes"] = String(++decodes);
                return Reflect.apply(
                  target,
                  receiver,
                  args,
                ) as Promise<ImageBitmap>;
              },
            },
          );
        });
        await server.start({ game: folder, rounds: round });
        const ready = session(page);
        await page.goto(address);
        await ready;
        const up = page.getByRole("button", { name: "Raise the bet" });
        await expect(up).toBeEnabled();
        const decodes = await page.locator("html").getAttribute("data-decodes");
        expect(Number(decodes)).toBeGreaterThan(0);
        // Record a moment of rest before the spin, and leave the browser clock running.
        if (film) await page.waitForTimeout(400);
        const answer = page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/spin",
        );
        await page.keyboard.press("Space");
        await answer;
        await expect(up).toBeDisabled();
        await page.waitForTimeout(225);
        await page
          .locator("canvas")
          .screenshot({ path: info.outputPath(`${game}-${layout}.png`) });
        await expect(up).toBeEnabled();
        await expect
          .poll(() => Number(server.closed()[0]?.total))
          .toBeGreaterThan(0);
        if (film) await page.waitForTimeout(700);
        await expect(page.locator("html")).toHaveAttribute(
          "data-decodes",
          decodes ?? "",
        );
      } finally {
        await context.close();
        await dev.close();
      }
    });
  }
});

test("the browser measurements catch broken frame, mask, spinning tile and resting symbol layers", async ({
  page,
}) => {
  const folder = await copy("sample-six");
  const normal = await client(folder);
  const viewport = { width: 1200, height: 675 };
  await page.setViewportSize(viewport);
  await page.clock.install();
  async function open(address: string) {
    const ready = session(page);
    await page.goto(address);
    await ready;
    await expect(
      page.getByRole("button", { name: "Raise the bet" }),
    ).toBeEnabled();
  }
  async function cut(
    file: string,
    x: number,
    y: number,
    width: number,
    height: number,
  ) {
    const body = await cutPicture(
      join(folder, "assets", file),
      { x, y, width, height },
      file === "images/reel-mask.png",
    );
    await page.route("**/game/assets/" + file, (route) =>
      route.fulfill({ contentType: "image/png", body }),
    );
  }
  try {
    const address = normal.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    await server.start({ game: folder });
    await cut("images/pictures/low-2.png", 45, 20, 41, 58);
    await open(address);
    const rest = await compareRestPicture(page, folder, "landscape");
    expect(rest.differences.length).toBeGreaterThan(0);
    expect(new Set(rest.differences.map(({ file }) => file))).toEqual(
      new Set(["low-2"]),
    );
    await page.unroute("**/game/assets/images/pictures/low-2.png");
  } finally {
    await normal.close();
    await server.kill();
  }
  await tileReels(folder, "shadow");
  const tiled = await client(folder);
  try {
    const address = tiled.resolvedUrls?.local[0];
    if (!address) throw new Error("The client did not start.");
    await server.start({ game: folder, rounds: "loss,loss" });
    const measure = await measureReelPicture(page, "landscape");

    await cut("images/pictures/frame.png", 300, 67, 380, 18);
    await open(address);
    expect((await measure()).lip).toBeGreaterThan(0);
    await page.unroute("**/game/assets/images/pictures/frame.png");

    await cut("images/reel-mask.png", 385, 170, 20, 20);
    await open(address);
    expect((await measure()).gap).toBeGreaterThan(300);
    await page.unroute("**/game/assets/images/reel-mask.png");

    await cut("images/proof-low-3.png", 45, 44, 22, 22);
    await open(address);
    const up = page.getByRole("button", { name: "Raise the bet" });
    await holdTime(page);
    const spin = async () => {
      const response = page.waitForResponse(
        (answer) => new URL(answer.url()).pathname === "/api/spin",
      );
      await page.keyboard.press("Space");
      await response;
      await expect(up).toBeDisabled();
    };
    await spin();
    await page.clock.runFor(16_000);
    await expect(up).toBeEnabled();
    await spin();
    await page.clock.runFor(190);
    expect((await measure()).gap).toBeGreaterThan(100);
  } finally {
    await tiled.close();
  }
});

for (const start of [
  { width: 640, height: 360 },
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
  { width: 360, height: 640 },
]) {
  test(`Sample Six announces only its feature at ${start.width} × ${start.height}`, async ({
    page,
  }, info) => {
    // Seven rounds with a picture at each step take longer where the browser draws in software.
    test.setTimeout(240_000);
    const folder = await copy("sample-six");
    const dev = await client(folder);
    const tall = { width: 390, height: 844 };
    const wide = { width: 640, height: 360 };
    const upright = start.height > start.width;
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("The client did not start.");
      await listenToSpeakers(page);
      await page.setViewportSize(start);
      await page.clock.install();
      await server.start({
        game: folder,
        rounds: "loss,line-win,feature,line-win,feature,feature,feature",
      });
      await page.route(/\/src\/open-game\.ts(?:\?|$)/, async (route) => {
        const response = await route.fetch();
        const source = await response.text();
        const listener = "input.running.listen(";
        expect(source).toContain(listener);
        await route.fulfill({
          response,
          body: source.replace(
            listener,
            "window.jumpInRound = (step) => engine.jumpTo(step); " + listener,
          ),
        });
      });
      const ready = session(page);
      await page.goto(address);
      await ready;
      const spin = page.getByRole("button", { name: "Spin", exact: true });
      const up = page.getByRole("button", { name: "Raise the bet" });
      await expect(up).toBeEnabled();
      await holdTime(page);
      const canvas = page.locator("canvas");
      const picture = async (capture?: string) =>
        canvas.screenshot(capture ? { path: info.outputPath(capture) } : {});
      const hasPlate = async (capture?: string) => {
        const {
          data,
          info: { channels },
        } = await sharp(await picture(capture))
          .raw()
          .toBuffer({ resolveWithObject: true });
        let pixels = 0;
        for (let i = 0; i < data.length; i += channels) {
          if (data[i] === 42 && data[i + 1] === 25 && data[i + 2] === 62)
            pixels++;
        }
        return pixels > 1_000;
      };
      const hasSecondBackground = async () => {
        const {
          data,
          info: { channels },
        } = await sharp(await picture())
          .raw()
          .toBuffer({ resolveWithObject: true });
        let pixels = 0;
        for (let i = 0; i < data.length; i += channels) {
          if (data[i] === 46 && data[i + 1] === 64 && data[i + 2] === 94)
            pixels++;
        }
        return pixels > 1_000;
      };
      const figure = async (shot: Buffer) => {
        const { width, height } = start;
        const landmark = upright
          ? {
              x: 0.018,
              y:
                (height - (width * 800) / 448) / 2 / height +
                (490 * width) / 448 / height,
              width: 0.24,
              height: (132 * width) / 448 / height,
            }
          : { x: 0.75, y: 0.36, width: 0.109, height: 0.3 };
        return sharp(shot)
          .extract({
            left: Math.round(landmark.x * width),
            top: Math.round(landmark.y * height),
            width: Math.round(landmark.width * width),
            height: Math.round(landmark.height * height),
          })
          .raw()
          .toBuffer();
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
      expect(await hasPlate("rest.png")).toBe(false);
      expect(await hasSecondBackground()).toBe(false);
      const restingFigure = await figure(await picture());
      const lossStarted = await page.evaluate(() => Date.now());
      await startRound();
      await page.clock.runFor(300);
      await picture("spin.png");
      const lossAt = await finishAt(lossStarted);
      expect(lossAt).toBeGreaterThanOrEqual(1100);
      expect(lossAt).toBeLessThanOrEqual(1200);
      expect(await hasPlate()).toBe(false);
      const lineStarted = await page.evaluate(() => Date.now());
      await startRound();
      await advanceUntil("line-win", 1);
      expect(await hasPlate()).toBe(false);
      expect(await hasSecondBackground()).toBe(false);
      await advanceUntil("count-up-tick", 1);
      expect(
        (await figure(await picture("line.png"))).equals(restingFigure),
      ).toBe(false);
      const lineAt = await finishAt(lineStarted);
      expect(lineAt).toBeGreaterThanOrEqual(2900);
      expect(lineAt).toBeLessThanOrEqual(3050);
      expect(await soundCount("620 ms")).toBe(0);
      expect(await figure(await picture())).toEqual(restingFigure);

      await startRound();
      await advanceUntil("620 ms", 1);
      await page.clock.runFor(650);
      expect(await hasPlate("feature.png")).toBe(true);
      expect(await hasSecondBackground()).toBe(true);
      await page.setViewportSize(upright ? wide : tall);
      expect(await hasPlate("turned.png")).toBe(true);
      expect(await hasSecondBackground()).toBe(true);
      await page.clock.runFor(1850);
      expect(await hasPlate()).toBe(true);
      await page.clock.runFor(800);
      await expect(up).toBeEnabled();
      expect(await hasPlate()).toBe(false);
      expect(await hasSecondBackground()).toBe(false);
      await page.setViewportSize(start);
      const nextLineSound = (await soundCount("line-win")) + 1;
      await startRound();
      await advanceUntil("line-win", nextLineSound);
      expect(await hasPlate()).toBe(false);
      await page.clock.runFor(16_000);
      await expect(up).toBeEnabled();
      expect(await hasPlate()).toBe(false);
      expect(await soundCount("620 ms")).toBe(1);

      await startRound();
      await advanceUntil("620 ms", 2);
      expect(await hasPlate()).toBe(true);
      await expect(spin).toBeEnabled();
      await page.keyboard.press("Space");
      await expect(up).toBeEnabled();
      expect(await hasPlate()).toBe(false);
      expect(await hasSecondBackground()).toBe(false);

      await startRound();
      await advanceUntil("620 ms", 3);
      expect(await hasPlate()).toBe(true);
      const resumed = session(page);
      await page.reload();
      await resumed;
      await expect(up).toBeEnabled();
      expect(await hasPlate()).toBe(false);
      expect(await hasSecondBackground()).toBe(false);

      await startRound();
      await advanceUntil("620 ms", 1);
      expect(await hasPlate()).toBe(true);
      await page.evaluate(() => {
        const jump = Reflect.get(window, "jumpInRound") as (
          step: number,
        ) => void;
        jump(9);
      });
      expect(await hasPlate()).toBe(false);
      expect(await hasSecondBackground()).toBe(true);
      await page.keyboard.press("Space");
      await expect(up).toBeEnabled();
      expect(await hasSecondBackground()).toBe(false);
      expect(server.closed().map(({ as, total }) => [as, total])).toEqual([
        ["settled", "0"],
        ["settled", "1000000"],
        ["settled", "4000000"],
        ["settled", "1000000"],
        ["settled", "4000000"],
        ["settled", "4000000"],
        ["settled", "4000000"],
      ]);

      if (start.width === 390 && process.env.MECHANARIA_3A_CLIP === "1") {
        await server.kill();
        server.forget();
        await server.start({ game: folder, rounds: "feature" });
        const fresh = session(page);
        await page.reload();
        await fresh;
        await expect(up).toBeEnabled();
        await startRound();
        for (let frame = 0; frame < 54; frame++) {
          await picture(`clip/${String(frame).padStart(3, "0")}.png`);
          await page.clock.runFor(100);
        }
      }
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
    const checked = verifyArchive(
      await readFile(join(folder, "math", "sample-six.tar")),
    );
    if (!checked.ok || checked.archive.kind !== "run-package")
      throw new Error("Sample Six has no usable archive");
    const hundred = checked.archive.rounds.find(
      ({ total }) => total === "10000000",
    );
    if (!hundred)
      throw new Error("Sample Six has no round paying ten times the bet");
    await writeFile(
      join(folder, "math", "rounds", "ten-times.json"),
      JSON.stringify(hundred),
    );
    const dev = await client(folder);
    try {
      const address = dev.resolvedUrls?.local[0];
      if (!address) throw new Error("The client did not start.");
      await server.start({
        game: folder,
        rounds: "ten-times",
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
      for (let level = 0; level < 3; level++) await press("bet-plus");
      await expect(up).toBeDisabled();
      await holdTime(page);
      const response = page.waitForResponse(
        (answer) => new URL(answer.url()).pathname === "/api/spin",
      );
      await expect(spin).toBeEnabled();
      await press("spin-button");
      await response;
      await page.clock.runFor(16_000);
      await expect(down).toBeEnabled();
      expect(server.closed()).toMatchObject([
        { as: "settled", bet: "1000", total: "10000000" },
      ]);
      const picture = await page
        .locator("canvas")
        .screenshot({ path: info.outputPath("win.png") });
      {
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
        // The 360px view is 8% narrower than the smallest portrait view in the plan.
        const fullRows = viewport.width === 360 ? 11 : 12;
        // The boxes give each digit 10px at 17px. A system font with wider digits is drawn smaller to fit.
        const digitWidth = await page.evaluate(() => {
          const context = document.createElement("canvas").getContext("2d")!;
          context.font = "bold 17px system-ui, sans-serif";
          return context.measureText("0").width;
        });
        const minimumRows = Math.floor(fullRows * Math.min(1, 10 / digitWidth));
        info.annotations.push({
          type: "digits",
          description: `${digitWidth}px wide, at least ${minimumRows} rows`,
        });
        for (const part of ["balance", "bet", "win"] as const) {
          const mode =
            viewport.width > viewport.height ? "landscape" : "portrait";
          const plate = scene.variants.find(
            ({ id }) => id === `${part}-plate-${mode}`,
          )!;
          const scale =
            fit.scale * layout.placements[part + "-readout"]!.scaleX;
          const plateWidth = plate.crop.output.width * scale;
          const { x, y } = position(part + "-readout");
          const left = Math.ceil(x - plateWidth / 2 + 3);
          const right = Math.floor(x + plateWidth / 2 - 3);
          const ground = luminance(Math.floor(x), Math.floor(y));
          expect(ground, part + " sits on a dark plate").toBeLessThan(0.035);
          for (const [index, center] of [
            y - 18 * scale,
            y + 18 * scale,
          ].entries()) {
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
              `${part} line ${index + 1} has ${minimumRows} rows at 4.5:1`,
            ).toBeGreaterThanOrEqual(minimumRows);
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
