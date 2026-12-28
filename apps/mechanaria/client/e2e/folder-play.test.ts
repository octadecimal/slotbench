import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createServer as vite } from "vite";
import { createServer } from "./server.ts";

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
