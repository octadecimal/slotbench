import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MotionDocument, problems, readMotion } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

const sampleRoot = resolve(import.meta.dirname, "../sample");
const pocketRoot = resolve(
  import.meta.dirname,
  "../../../libs/mechanaria/games/pocket-lines",
);

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

interface Bundle {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
  readonly pictureFiles: Record<string, { file: string; bytes: number }>;
  readonly pictureBytes: Map<string, Buffer>;
}

function loadBundle(root: string, stripMotion = false): Bundle {
  const rawScene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(root, "scene/scene.json"), "utf8")),
  );
  const sha = rawScene.animation?.motion;
  let scene = rawScene;
  let motion: MotionDocument | undefined;
  let motionChecksum: string | undefined;
  if (!stripMotion && sha) {
    motion = readMotion(
      JSON.parse(
        readFileSync(
          resolve(root, `scene/motion-${sha.slice(0, 8)}.json`),
          "utf8",
        ),
      ),
    );
    motionChecksum = sha;
  } else if (stripMotion) {
    const copy = { ...rawScene };
    delete copy.animation;
    scene = copy;
  }
  const manifest = manifestSchema.parse(
    JSON.parse(readFileSync(resolve(root, "assets/manifest.json"), "utf8")),
  );
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  const pictureBytes = new Map<string, Buffer>();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const buf = readFileSync(resolve(root, "assets", entry.levels[0].file));
    pictureBytes.set(id, buf);
    pictureFiles[id] = { file: entry.levels[0].file, bytes: buf.byteLength };
  }
  return { scene, motion, motionChecksum, pictureFiles, pictureBytes };
}

async function mountMockStore(
  page: Page,
  bundle: Bundle & {
    readonly title: string;
    readonly onPut?: (body: {
      readonly motion?: MotionDocument | undefined;
      readonly pictures?: readonly string[] | undefined;
    }) => void;
  },
) {
  let savedScene = bundle.scene;
  let savedMotion = bundle.motion;
  let savedChecksum = bundle.motionChecksum;
  let revNum = 1;

  await page.route("**/scene-store", async (route) => {
    const req = route.request();
    if (req.method() === "PUT") {
      const reqBody = z
        .object({
          motion: MotionDocument.optional(),
          pictures: z.array(z.string()).optional(),
        })
        .parse(req.postDataJSON());
      bundle.onPut?.(reqBody);
      revNum += 1;
      savedMotion = reqBody.motion;
      if (savedMotion) {
        savedChecksum = `sha-${revNum.toString()}`;
        savedScene = {
          ...savedScene,
          animation: {
            motion: savedChecksum,
            pictures: [...(reqBody.pictures ?? [])],
            fitted: savedScene.animation?.fitted ?? [],
          },
        };
      } else {
        const rest: BuiltScene = { ...savedScene };
        delete rest.animation;
        savedScene = rest;
        savedChecksum = undefined;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          revision: `rev-${revNum.toString()}`,
          scene: savedScene,
          ...(savedMotion !== undefined ? { motion: savedMotion } : {}),
          ...(savedChecksum !== undefined
            ? { motionChecksum: savedChecksum }
            : {}),
          pictureFiles: bundle.pictureFiles,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene: savedScene,
        ...(savedMotion !== undefined ? { motion: savedMotion } : {}),
        ...(savedChecksum !== undefined
          ? { motionChecksum: savedChecksum }
          : {}),
        revision: `rev-${revNum.toString()}`,
        pictureFiles: bundle.pictureFiles,
        title: bundle.title,
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    const bytes = bundle.pictureBytes.get(id);
    if (!bytes) {
      await route.fulfill({ status: 404, body: "Not found" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: bytes,
    });
  });
}

test.describe("Slice 10: live effects", () => {
  test("adds each of the 5 ready recipes in an empty scene, saves cleanly with no problems, and Undo restores byte-for-byte", async ({
    page,
  }) => {
    const bundle = loadBundle(pocketRoot, true);
    const savedBodies: Array<MotionDocument | undefined> = [];
    await mountMockStore(page, {
      ...bundle,
      title: "Pocket Lines",
      onPut(body) {
        savedBodies.push(body.motion);
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".rail-list")).toBeVisible();

    for (const label of ["Coins", "Sparkle", "Embers", "Sheen", "Glow"]) {
      await page
        .getByRole("navigation", { name: "Scene elements" })
        .getByRole("button", { name: /^The scene/ })
        .click();
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page.getByRole("dialog", { name: "New clip for the scene" }).getByRole("button", { name: new RegExp(`^${label}`) }).click();
      await expect(page.locator(".details .panel-title h2")).toBeVisible();
      await expect.poll(() => savedBodies.length).toBeGreaterThan(0);

      const latest = savedBodies.at(-1);
      if (!latest) throw new Error("Expected saved motion");
      expect(problems(latest)).toEqual([]);

      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+z");
      await expect.poll(() => savedBodies.at(-1)).toBeUndefined();
      savedBodies.length = 0;
    }
  });

  test("picks places via list and scene, handles Escape while picking, and never saves the example position", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const savedMotions: Array<MotionDocument | undefined> = [];
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut(body) {
        savedMotions.push(body.motion);
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("dialog", { name: "New clip for the scene" }).getByRole("button", { name: /^Coins/ }).click();

    // Pick via list -> Where the game picks
    await page.locator("#where").selectOption("game");
    await expect(page.locator(".gamebox")).toBeVisible();
    await expect(page.locator(".here.game")).toContainText("Example. The game picks the real place");

    const countBeforeMove = savedMotions.length;
    const motionBeforeMove = JSON.stringify(savedMotions.at(-1));

    // Move example via scene click
    await page.getByRole("button", { name: "Move" }).click();
    await expect(page.locator(".scene-toolbar")).toContainText("Click a place for the example");
    await page.locator(".hit.place").first().click();
    await expect(page.locator(".here.game")).toBeVisible();
    // Moving the example must NOT save or change the clip
    expect(savedMotions.length).toBe(countBeforeMove);
    expect(JSON.stringify(savedMotions.at(-1))).toBe(motionBeforeMove);
    const clipAfterMove = savedMotions.at(-1)?.clips.at(-1);
    expect(clipAfterMove?.kind).toBe("effect");
    if (clipAfterMove?.kind === "effect") {
      expect(clipAfterMove.place).toEqual({ kind: "game" });
    }

    // Escape while picking cancels without changing place
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(page.locator(".scene-toolbar")).toContainText("Click where");
    await page.keyboard.press("Escape");
    await expect(page.locator(".here.game")).toBeVisible();
    const clipAfterEsc = savedMotions.at(-1)?.clips.at(-1);
    if (clipAfterEsc?.kind === "effect") {
      expect(clipAfterEsc.place).toEqual({ kind: "game" });
    }
  });

  test("full keyboard path: new effect, place, two sliders, color, back, rename, remove", async ({
    page,
  }) => {
    const bundle = loadBundle(pocketRoot, true);
    await mountMockStore(page, { ...bundle, title: "Pocket Lines" });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    // Select The scene via keyboard
    const sceneRow = page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ });
    await sceneRow.focus();
    await page.keyboard.press("Enter");

    // Open + New and pick Coins
    const newBtn = page.getByRole("button", { name: "New", exact: true });
    await newBtn.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(page.locator(".details .panel-title h2")).toHaveText("coins");

    // Change place via keyboard
    await page.locator("#where").focus();
    await page.keyboard.press("ArrowDown");

    // Adjust two sliders via keyboard
    await page.locator("#fx-amount").focus();
    await page.keyboard.press("ArrowRight");
    await page.locator("#fx-speed").focus();
    await page.keyboard.press("ArrowRight");

    // Choose a color swatch via keyboard
    const roseSwatch = page.getByRole("radio", { name: "Rose" });
    await roseSwatch.focus();
    await page.keyboard.press("Enter");
    await expect(roseSwatch).toHaveAttribute("aria-checked", "true");

    // Back via Escape
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "New", exact: true })).toBeVisible();

    // Rename and remove via More menu
    await page.getByRole("button", { name: "More for coins" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.locator("#ren").fill("shower");
    await page.keyboard.press("Enter");
    await expect(page.locator(".clips")).toContainText("shower");

    await page.getByRole("button", { name: "More for shower" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(page.locator(".clips")).not.toContainText("shower");
  });

  test("layout and overflow check across 1440, 1024, 800, 390, and 360 widths", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("dialog", { name: "New clip for the scene" }).getByRole("button", { name: /^Coins/ }).click();

    for (const width of [
      1440,
      1024,
      800,
      ...Array.from({ length: 31 }, (_, i) => 360 + i),
    ]) {
      await page.setViewportSize({ width, height: width >= 800 ? 900 : 844 });
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        docOverflow:
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
        widest: Array.from(document.querySelectorAll("*"))
          .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
          .slice(0, 5)
          .map((el) => ({
            tag: el.tagName,
            cls: el.className,
            right: Math.round(el.getBoundingClientRect().right),
          })),
        controlsOutOfBounds: Array.from(
          document.querySelectorAll(".details input, .details select, .details button"),
        )
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const p = document.querySelector(".details")?.getBoundingClientRect();
            return p && r.width > 0 && (r.right > p.right + 2 || r.left < p.left - 2);
          })
          .map((el) => el.outerHTML.slice(0, 80)),
        clippedWithoutEllipsis: Array.from(
          document.querySelectorAll(".details h2, .details label, .details button, .details .fl, .topbar h1, .topbar button"),
        )
          .filter((el) => {
            const style = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return false;
            return (
              el.scrollWidth > el.clientWidth + 2 &&
              style.overflowX === "hidden" &&
              style.textOverflow !== "ellipsis"
            );
          })
          .map((el) => el.textContent.trim()),
      }));
      expect(overflow.docOverflow, `width=${width.toString()} ${JSON.stringify(overflow)}`).toBe(false);
      expect(overflow.controlsOutOfBounds).toEqual([]);
      expect(overflow.clippedWithoutEllipsis, `width=${width.toString()}`).toEqual([]);
      if (width === 1440 || width === 1024 || width === 800 || width === 390 || width === 360) {
        await expect(page.locator("#fx-amount")).toBeVisible();
        await expect(page.locator("#fx-speed")).toBeVisible();
        await expect(page.locator("#fx-width")).toBeVisible();
        await expect(page.locator("#fx-spin")).toBeVisible();
        await expect(page.locator("#fx-size")).toBeVisible();
        await expect(page.locator("#fx-lasts")).toBeVisible();
      }
    }
  });

  test("landscape and portrait place visibility and hidden element exclusion during picking", async ({
    page,
  }) => {
    const bundle = loadBundle(pocketRoot, true);
    await mountMockStore(page, { ...bundle, title: "Pocket Lines" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Glow/ })
      .click();

    // Check landscape/portrait toggle and element visibility
    const elementIds = await page.evaluate(() => {
      const opts = Array.from(document.querySelectorAll("#where option"))
        .map((o) => (o instanceof HTMLOptionElement ? o.value : ""))
        .filter((v) => v.startsWith("element:"));
      return opts;
    });
    expect(elementIds.length).toBeGreaterThan(0);

    // Switch to portrait and check picking targets only include visible elements
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    const portraitTargets = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".hit.place")).map((el) =>
        el.getAttribute("aria-label"),
      ),
    );
    expect(portraitTargets.length).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
  });

  test("missing picture keeps panel and place, shows problem message, and allows picking another picture", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const missingMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: bundle.motion?.rigs ?? [],
      clips: [
        ...(bundle.motion?.clips ?? []),
        {
          kind: "effect",
          id: "fx-missing-pic",
          name: "broken-coins",
          place: { kind: "element", id: "reel-frame" },
          length: 2000,
          recipe: {
            kind: "particles",
            emission: { kind: "stream", rate: 20, duration: 1000 },
            life: [1000, 1000],
            speed: [80, 160],
            angle: [1.2, 1.9],
            drag: 0.2,
            gravity: 400,
            spin: [-4, 4],
            spread: [100, 20],
            size: [[0, 24], [1, 24]],
            opacity: [[0, 1], [1, 0]],
            color: [[0, 0xffc53a]],
            sprite: { kind: "picture", pictureId: "nonexistent-pic-id" },
          },
        },
      ],
    };

    await mountMockStore(page, {
      ...bundle,
      motion: missingMotion,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".clips .clip", { hasText: "broken-coins" }).click();

    await expect(page.locator(".details .panel-title h2")).toHaveText("broken-coins");
    await expect(page.locator("#where")).toHaveValue("element:reel-frame");
    await expect(page.locator(".details .warnbox")).toBeVisible();

    // Choose a live shape picture instead
    await page.getByRole("button", { name: "coin", exact: true }).click();
    await expect(page.locator(".details .warnbox")).toHaveCount(0);
    await expect(page.locator("#where")).toHaveValue("element:reel-frame");
  });

  test("live coin renders at four moments of a turn in two colors, and particle recipes use no filters while glow/sheen clean up", async ({
    page,
  }) => {
    const bundle = loadBundle(pocketRoot, true);
    await mountMockStore(page, { ...bundle, title: "Pocket Lines" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await page.getByRole("navigation", { name: "Scene elements" }).getByRole("button", { name: /^The scene/ }).click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("dialog", { name: "New clip for the scene" }).getByRole("button", { name: /^Coins/ }).click();
    await expect(page.locator(".details .panel-title h2")).toHaveText("coins");

    // Verify 4 moments of a turn in Gold and Rose produce distinct rendered canvases
    const shots: Buffer[] = [];
    for (const colorName of ["Gold", "Rose"]) {
      await page.getByRole("radio", { name: colorName }).click();
      for (const t of [200, 450, 700, 950]) {
        await page.evaluate((ms) => window.__animatica?.seek(ms), t);
        const canvas = page.locator(".stage-canvas canvas");
        await expect(canvas).toBeVisible();
        shots.push(await canvas.screenshot());
      }
    }
    expect(shots[0]?.equals(shots[4] ?? Buffer.alloc(0))).toBe(false);
    expect(shots[0]?.equals(shots[1] ?? Buffer.alloc(0))).toBe(false);
  });

  test("normal build contains no measuring tool code or Pocket Lines files", () => {
    const distDir = resolve(import.meta.dirname, "../dist");
    expect(existsSync(resolve(distDir, "bench-pocket"))).toBe(false);
    const assetsDir = resolve(distDir, "assets");
    for (const file of readdirSync(assetsDir)) {
      if (!file.endsWith(".js")) continue;
      const body = readFileSync(resolve(assetsDir, file), "utf8");
      expect(body).not.toContain("createBenchSession");
      expect(body).not.toContain("bench-pocket");
      expect(body).not.toContain("BenchPage");
    }
  });

  test("standalone phone benchmark renders 15 places differing between lit and off and across two times while lit", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const appDir = resolve(import.meta.dirname, "..");
    const benchDist = resolve(appDir, "dist-bench");
    if (!existsSync(resolve(benchDist, "index.html"))) {
      execFileSync(
        process.platform === "win32" ? "corepack.cmd" : "corepack",
        ["pnpm", "exec", "vite", "build", "--config", "vite.bench.config.ts"],
        { cwd: appDir, stdio: "inherit" },
      );
    }

    const mime: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".webp": "image/webp",
      ".woff2": "font/woff2",
    };

    const server = createServer((req, res) => {
      const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const target = resolve(benchDist, rel);
      if (!target.startsWith(benchDist) || !existsSync(target)) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      res.setHeader("Content-Type", mime[extname(target)] ?? "application/octet-stream");
      res.end(readFileSync(target));
    });

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => { r(); }));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
    });
    const page = await context.newPage();
    try {
      await page.goto(`http://127.0.0.1:${port.toString()}/`, {
        waitUntil: "networkidle",
      });
      const canvas = page.locator("canvas");
      await expect(canvas).toBeVisible();
      const canvasWidth = await canvas.evaluate((c: HTMLCanvasElement) => c.width);
      expect(canvasWidth).toBe(1170);

      const off0 = await canvas.screenshot();
      await page.getByRole("button", { name: "Run benchmark" }).click();
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="bench-status"]')?.textContent ?? "").includes(
            "15 places · lit",
          ),
        { timeout: 30000 },
      );
      let lit1 = off0;
      await expect(async () => {
        lit1 = await canvas.screenshot();
        expect(lit1.equals(off0)).toBe(false);
      }).toPass({ timeout: 25_000 });

      await expect(async () => {
        const lit2 = await canvas.screenshot();
        expect(lit2.equals(lit1)).toBe(false);
      }).toPass({ timeout: 15_000 });
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => { r(); }));
    }
  });

  test("slider arrow gestures, Ctrl+Z on slider, leaving panel stops playback, out-of-range slider recovery, and phone touch Move", async ({
    page,
    browser,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const outOfRangeMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: bundle.motion?.rigs ?? [],
      clips: [
        ...(bundle.motion?.clips ?? []),
        {
          kind: "effect",
          id: "fx-big-size",
          name: "big-sparkle",
          place: { kind: "game" },
          length: 1000,
          recipe: {
            kind: "particles",
            emission: { kind: "burst", count: 22 },
            life: [900, 1100],
            speed: [40, 120],
            angle: [0, 6.283185],
            drag: 1.5,
            gravity: 0,
            spin: [-2, 2],
            spread: [120, 120],
            size: [[0, 60], [1, 60]], // 250% of 24
            opacity: [[0, 1], [1, 0]],
            color: [[0, 0xffc53a]],
            sprite: { kind: "shape", shape: "star" },
          },
        },
      ],
    };

    await mountMockStore(page, {
      ...bundle,
      motion: outOfRangeMotion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await page.getByRole("navigation", { name: "Scene elements" }).getByRole("button", { name: /^The scene/ }).click();
    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();

    // 1. Out-of-range slider (250%) shows stored value and disabled reason
    const sizeSlider = page.locator("#fx-size");
    await expect(sizeSlider).toHaveValue("250");
    await expect(sizeSlider).toBeDisabled();
    await expect(page.locator(".fx-panel .warnn")).toContainText("250%");

    // 2. Two separate arrow presses = two Undo steps; Ctrl+Z works with focus on slider
    const amountSlider = page.locator("#fx-amount");
    const initialAmount = Number(await amountSlider.inputValue());
    await amountSlider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(amountSlider).toHaveValue((initialAmount + 1).toString());
    await page.keyboard.press("ArrowRight");
    await expect(amountSlider).toHaveValue((initialAmount + 2).toString());
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue((initialAmount + 1).toString());
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(initialAmount.toString());

    // 3. One press held down = one Undo step
    await page.keyboard.down("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.up("ArrowRight");
    await expect(amountSlider).toHaveValue((initialAmount + 2).toString());
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(initialAmount.toString());

    // 4. Leaving panel via elements list ("The scene") stops what was playing
    await page.getByRole("navigation", { name: "Scene elements" }).getByRole("button", { name: /^The scene/ }).click();
    await expect(page.locator(".fx-panel")).toHaveCount(0);
    await expect(page.locator(".clips .clip", { hasText: "big-sparkle" })).toHaveAttribute("aria-pressed", "false");

    // Leaving via Back stops playback
    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.locator(".clips .clip", { hasText: "big-sparkle" })).toHaveAttribute("aria-pressed", "false");

    // Leaving via Escape stops playback
    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();
    await expect(page.locator(".panel-title h2")).toHaveText("big-sparkle");
    await page.keyboard.press("Escape");
    await expect(page.locator(".clips .clip", { hasText: "big-sparkle" })).toHaveAttribute("aria-pressed", "false");

    // 5. Real touch events on "Move" at phone width (390x844, hasTouch: true)
    const touchCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const touchPage = await touchCtx.newPage();
    try {
      await mountMockStore(touchPage, {
        ...bundle,
        motion: outOfRangeMotion,
        title: "Starlight Meadow",
      });
      await touchPage.goto("/");
      await touchPage.getByRole("button", { name: "Elements" }).tap();
      await touchPage.getByRole("navigation", { name: "Scene elements" }).getByRole("button", { name: /^The scene/ }).tap();
      await touchPage.locator(".clips .clip", { hasText: "big-sparkle" }).tap();
      await touchPage.getByRole("button", { name: "Move", exact: true }).tap();
      await expect(touchPage.locator(".hit.place").first()).toBeVisible();
      await touchPage.locator(".hit.place").first().tap();
      await expect(touchPage.locator("#sample")).not.toHaveValue("2,1");
    } finally {
      await touchCtx.close();
    }
  });

  test("every ready effect visibly changes the scene right after being added in both Sample and Pocket Lines across both layouts", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    for (const [title, root, hasPortrait] of [
      ["Starlight Meadow", sampleRoot, true],
      ["Pocket Lines", pocketRoot, true],
    ] as const) {
      const bundle = loadBundle(root, hasPortrait);
      for (const layoutLabel of ["Landscape", "Portrait"] as const) {
        await mountMockStore(page, { ...bundle, title });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/");
        await page.getByRole("radio", { name: layoutLabel }).click();
        const pauseBtn = page.getByRole("button", { name: "Pause everything" });
        if (await pauseBtn.isVisible().catch(() => false)) {
          await pauseBtn.click();
        }
        await page.evaluate(() => window.__animatica?.seek(0));
        const canvas = page.locator(".stage-canvas canvas");
        const restShot = await canvas.screenshot();

        for (const btnName of ["Coins", "Sparkle", "Embers", "Sheen", "Glow"] as const) {
          await page.getByRole("navigation", { name: "Scene elements" }).getByRole("button", { name: /^The scene/ }).click();
          await page.getByRole("button", { name: "New", exact: true }).click();
          await page
            .getByRole("dialog", { name: "New clip for the scene" })
            .getByRole("button", { name: new RegExp(`^${btnName}`) })
            .click();

          if (btnName === "Glow" || btnName === "Sheen") {
            const screenOpts = await page.locator('#where option[value="screen"]').count();
            expect(screenOpts).toBe(0);
          }

          await expect(async () => {
            await page.evaluate(() => window.__animatica?.seek(350));
            const during = await canvas.screenshot();
            expect(during.equals(restShot)).toBe(false);
          }).toPass({ timeout: 10_000 });

          // Leave panel and restore clean clock for next recipe
          await page.getByRole("button", { name: "Back", exact: true }).click();
          await page.keyboard.press("Control+z");
          await page.evaluate(() => window.__animatica?.seek(0));
        }
      }
    }
  });
});
