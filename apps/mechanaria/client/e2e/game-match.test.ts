import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { copyGame, session } from "./game-folder.ts";
import { test } from "./server.ts";

let temp: string;

test.beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "mechanaria ü "));
});

test.afterEach(async () => {
  await rm(temp, { recursive: true });
});

for (const changed of ["title", "scene", "math"] as const) {
  test(`stops before making a session for different ${changed}`, async ({
    page,
    server,
  }) => {
    const folder = await copyGame(
      temp,
      changed === "math" ? "sample-six" : undefined,
    );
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

test("Pocket Lines keeps the default Label pixels", async ({
  page,
  server,
}) => {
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

test("declines a press after a restart with different game files and the same journal", async ({
  page,
  server,
}) => {
  const ready = session(page);
  await server.start();
  await page.goto("/");
  await ready;
  const before = server.entries();
  expect(before).toContain("session");
  await server.kill();
  const folder = await copyGame(temp);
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
