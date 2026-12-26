// The plan's walk through tuning, step by step, with real clicks and keys. It has servers
// of its own, so it shares no game file with the other tests: `dev` under another mode,
// which gives it its own cache, and `edit` on a copy of the sample that it deletes.
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { join, relative } from "node:path";
import process from "node:process";
import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

const app = join(import.meta.dirname, "..");
const sample = join(app, "sample", "pocket-lines.json");

async function freePort(): Promise<number> {
  const server = createNetServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (!address || typeof address === "string") throw new Error("No port");
  return address.port;
}

/** Whether a server could not start because something else had taken its port. */
const portTaken = (error: unknown) =>
  error instanceof Error &&
  (("code" in error && error.code === "EADDRINUSE") ||
    error.message.includes("already in use"));

/** A studio of this test's own. A mode other than `edit` opens a fresh copy. */
async function studio(mode: "walk" | "edit", file: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await start(mode, file, await freePort());
    } catch (error) {
      // Another process may take a port between finding it free and listening.
      if (attempt === 5 || !portTaken(error)) throw error;
    }
  }
}

async function start(mode: "walk" | "edit", file: string, port: number) {
  const settings = {
    MECHANARIA_STUDIO_PORT: undefined,
    MECHANARIA_STUDIO_EDIT_PORT: undefined,
    MECHANARIA_STUDIO_TRY_PORT: undefined,
    MECHANARIA_STUDIO_FILE: file,
    [mode === "edit"
      ? "MECHANARIA_STUDIO_EDIT_PORT"
      : "MECHANARIA_STUDIO_PORT"]: String(port),
  };
  const before = Object.keys(settings).map((key) => [key, process.env[key]]);
  const set = (entries: [string, string | undefined][]) => {
    for (const [key, value] of entries) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  // Where this server's copy of the game and its cache are.
  const copy = join(app, ".copy", String(port));
  const cacheDir = join(app, "node_modules/.vite", `walk-${mode}-${port}`);
  let server: ViteDevServer | undefined;
  const remove = async (withCopy: boolean) => {
    await server?.close();
    await rm(cacheDir, { recursive: true, force: true });
    if (withCopy) await rm(copy, { recursive: true, force: true });
  };
  set(Object.entries(settings));
  try {
    server = await createServer({
      root: app,
      mode,
      cacheDir,
      logLevel: "warn",
    });
    await server.listen();
    return {
      url: `http://127.0.0.1:${port}/`,
      close: () => remove(mode !== "edit"),
    };
  } catch (error) {
    // A port that was taken before the copy was made has another server's copy.
    const others = !server && portTaken(error);
    await remove(mode !== "edit" && !others);
    throw error;
  } finally {
    set(
      before.map(([key, value]): [string, string | undefined] => [
        String(key),
        value,
      ]),
    );
  }
}

const inspector = (page: Page) =>
  page.getByRole("complementary", { name: "Inspector" });
const module = (page: Page, name: string | RegExp) =>
  page
    .getByRole("tree", { name: "Module graph" })
    .getByRole("treeitem", { name, exact: typeof name === "string" });
const speed = (page: Page) =>
  inspector(page).getByRole("spinbutton", { name: "Spin speed" });
const topButton = (page: Page, name: string) =>
  page.locator(".studio-header").getByRole("button", { name, exact: true });
const canvas = (page: Page) =>
  page
    .getByLabel("Live preview of the game at this step")
    .locator("canvas:visible");
/** The outline that the preview draws around the selected module's root. */
const outline = (page: Page) =>
  page.locator(".studio-preview").getByText("root", { exact: true });

/**
 * Makes a change that builds the preview again, and waits until the new picture has taken
 * the old one's place. Otherwise a slow machine would count the building as playing.
 */
async function rebuilt(page: Page, change: () => Promise<void>) {
  const old = await canvas(page).elementHandle();
  if (!old) throw new Error("The preview has no canvas");
  await change();
  await expect.poll(() => old.evaluate((node) => node.isConnected)).toBe(false);
  await expect(
    page.getByLabel("Live preview of the game at this step").locator("canvas"),
  ).toHaveCount(1);
}

async function setSpeed(page: Page, value: string) {
  await speed(page).click();
  await speed(page).press("Control+a");
  await page.keyboard.type(value);
  await page.keyboard.press("Enter");
  await expect(speed(page)).toHaveValue(value);
  await expect(
    inspector(page).getByRole("button", { name: "Revert Spin speed" }),
  ).toBeVisible();
}

/**
 * How long the round takes on the page's own clock, which the test moves by hand, so
 * that a slow machine changes nothing.
 */
async function playRound(page: Page) {
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
  await topButton(page, "Play round").click();
  await expect(topButton(page, "Pause")).toBeVisible();
  let ms = 0;
  while (!(await topButton(page, "Play round").isVisible())) {
    expect(ms).toBeLessThan(120_000);
    await page.clock.runFor(50);
    ms += 50;
  }
  await page.clock.resume();
  await expect(page.getByText("Step 12 of 12")).toBeVisible();
  return ms;
}

async function values(page: Page, row: "Settled" | "Shown") {
  const cells = await page
    .getByRole("table", { name: "Game model" })
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: row }) })
    .getByRole("cell")
    .allTextContents();
  return cells.map((text) => text.replace(", behind settled", ""));
}

test("the walk through tuning, from opening to a saved change", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const dev = await studio("walk", "");
  const folder = testInfo.outputPath("edit");
  try {
    await test.step("1. Pocket Lines shows in the frame", async () => {
      await page.clock.install();
      await page.goto(dev.url);
      await expect(
        page.getByRole("heading", { level: 1, name: "Pocket Lines" }),
      ).toBeVisible();
      for (const name of ["Game structure", "Inspector"])
        await expect(page.getByRole("complementary", { name })).toBeVisible();
      await expect(page.getByRole("region", { name: "Centre" })).toBeVisible();
      await expect(page.getByRole("tabpanel", { name: "Round" })).toBeVisible();
      await expect(canvas(page)).toBeVisible();
      await expect(page.getByText("Step 0 of 12")).toBeVisible();
    });

    await test.step("2. The reels crawl at Spin speed 5", async () => {
      await module(page, /^Reel set/).click();
      const standard = await speed(page).inputValue();
      expect(standard).not.toBe("5");
      await rebuilt(page, () => setSpeed(page, "5"));
      const slow = await playRound(page);
      await rebuilt(page, () => topButton(page, "Undo").click());
      await expect(speed(page)).toHaveValue(standard);
      const usual = await playRound(page);
      // A reel lands after at least one turn of its strip, which takes over five
      // times as long at 5.
      expect(slow - usual).toBeGreaterThan(400);
    });

    await test.step("3. The counter's root moves to the balance readout", async () => {
      await module(page, /^Win presentation/).press("ArrowRight");
      await module(page, "Counter").click();
      await expect(
        inspector(page).getByRole("heading", { name: "Counter" }),
      ).toBeVisible();
      const before = await outline(page).boundingBox();
      expect(before).not.toBeNull();
      await inspector(page)
        .getByRole("button", { name: "Pick another element for Root" })
        .click();
      await expect(inspector(page).getByRole("status")).toContainText(
        "Counter",
      );
      const box = await canvas(page).boundingBox();
      if (!box) throw new Error("The preview has no canvas");
      // The balance readout, at the left of the bar under the reels.
      await canvas(page).click({
        position: { x: box.width * 0.16, y: box.height * 0.855 },
      });
      await expect(inspector(page).getByRole("status")).toHaveCount(0);
      await expect(
        inspector(page).getByRole("button", { name: /balance readout/i }),
      ).toBeVisible();
      await expect
        .poll(async () => (await outline(page).boundingBox())?.x)
        .toBeLessThan((before?.x ?? 0) - 100);
      await topButton(page, "Undo").click();
      await expect.poll(() => outline(page).boundingBox()).toEqual(before);
    });

    await test.step("4. A cleared root warns until it is undone", async () => {
      const row = module(page, /^Counter/);
      await expect(row).not.toHaveAccessibleName(/has problems/i);
      await inspector(page)
        .getByRole("button", { name: "Clear root", exact: true })
        .click();
      await expect(
        inspector(page).getByText("Not set", { exact: true }),
      ).toBeVisible();
      await expect(row).toHaveAccessibleName(/has problems/i);
      await topButton(page, "Undo").click();
      await expect(
        inspector(page).getByText("Not set", { exact: true }),
      ).toHaveCount(0);
      await expect(row).not.toHaveAccessibleName(/has problems/i);
    });

    await test.step("5. Settled and shown values meet at the end", async () => {
      await page
        .getByRole("combobox", { name: "Recorded round" })
        .selectOption({ label: "Two lines win" });
      const scrubber = page.getByRole("slider", {
        name: "Scrub through the recorded round",
      });
      const box = await scrubber.boundingBox();
      if (!box) throw new Error("The scrubber is not on the page.");
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + 1, y);
      await page.mouse.down();
      // Part of the way, where the win is known and not yet shown.
      await page.mouse.move(box.x + box.width * 0.75, y, { steps: 20 });
      const settled = await values(page, "Settled");
      expect(settled.length).toBeGreaterThan(0);
      await expect.poll(() => values(page, "Shown")).not.toEqual(settled);
      await page.mouse.move(box.x + box.width - 1, y, { steps: 20 });
      await page.mouse.up();
      await expect(page.getByText("Step 12 of 12")).toBeVisible();
      await expect
        .poll(async () => values(page, "Shown"))
        .toEqual(await values(page, "Settled"));
    });

    await test.step("6. A saved change is still there after a reload", async () => {
      await module(page, /^Reel set/).click();
      await setSpeed(page, "5");
      await topButton(page, "Save").click();
      await expect(
        page.getByRole("status").filter({ hasText: /^Saved$/ }),
      ).toBeVisible();
      await page.reload();
      await module(page, /^Reel set/).click();
      await expect(speed(page)).toHaveValue("5");
    });

    await test.step("6. With edit, git diff shows only the changed values", async () => {
      await mkdir(folder, { recursive: true });
      const copy = join(folder, "pocket-lines.json");
      await copyFile(sample, copy);
      const repository = join(app, "../../..");
      const edit = await studio("edit", relative(repository, copy));
      try {
        await page.goto(edit.url);
        await module(page, /^Reel set/).click();
        await setSpeed(page, "5");
        await page.keyboard.press("Control+s");
        await expect(
          page.getByRole("status").filter({ hasText: /^Saved$/ }),
        ).toBeVisible();
      } finally {
        await edit.close();
      }
      const diff = spawnSync(
        "git",
        ["diff", "--no-index", "--unified=0", "--", sample, copy],
        { cwd: repository, encoding: "utf8" },
      );
      expect(diff.status).toBe(1);
      const changed = diff.stdout
        .split("\n")
        .filter((line) => /^[-+](?![-+])/.test(line))
        .map((line) => line.replaceAll(/\s/g, ""));
      // The comma comes with the entry that follows it.
      expect(changed).toEqual([
        '-"stagger":140',
        '+"stagger":140,',
        '+"speed":5',
      ]);
    });

    expect(errors).toEqual([]);
  } finally {
    await dev.close();
    await rm(folder, { recursive: true, force: true });
  }
});
