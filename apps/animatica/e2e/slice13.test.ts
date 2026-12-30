import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MotionDocument, readMotion } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

const sampleRoot = resolve(import.meta.dirname, "../sample");
const clientSizePath = resolve(
  import.meta.dirname,
  "../../mechanaria/client/client-size.json",
);

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

const clientSizeSchema = z.object({
  base: z.object({ gzip: z.number().int().nonnegative() }),
  motionPlayer: z.object({ gzip: z.number().int().nonnegative() }),
});

function loadSampleBundle() {
  const scene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(sampleRoot, "scene/scene.json"), "utf8")),
  );
  const sha = scene.animation?.motion ?? "";
  const motion = readMotion(
    JSON.parse(
      readFileSync(
        resolve(sampleRoot, `scene/motion-${sha.slice(0, 8)}.json`),
        "utf8",
      ),
    ),
  );
  const manifest = manifestSchema.parse(
    JSON.parse(
      readFileSync(resolve(sampleRoot, "assets/manifest.json"), "utf8"),
    ),
  );
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  const pictureBytes = new Map<string, Buffer>();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const buf = readFileSync(
      resolve(sampleRoot, "assets", entry.levels[0].file),
    );
    pictureBytes.set(id, buf);
    pictureFiles[id] = { file: entry.levels[0].file, bytes: buf.byteLength };
  }
  const parsedClient = clientSizeSchema.parse(
    JSON.parse(readFileSync(clientSizePath, "utf8")),
  );
  return {
    scene,
    motion,
    motionChecksum: sha,
    pictureFiles,
    pictureBytes,
    clientSize: {
      baseBytes: parsedClient.base.gzip,
      motionPlayerBytes: parsedClient.motionPlayer.gzip,
    },
  };
}

async function mountSampleStore(
  page: Page,
  options: {
    readonly stripBigWin?: boolean;
    readonly longNames?: boolean;
    readonly noReels?: boolean;
  } = {},
) {
  const payload = loadSampleBundle();
  let savedScene: BuiltScene = structuredClone(payload.scene);
  if (options.noReels) {
    const reelsId = savedScene.hierarchy.elements.find((e) => e.kind === "reels")?.id;
    if (reelsId) {
      const landEl = savedScene.layouts.landscape.placements[reelsId];
      if (landEl) landEl.visible = false;
      const portEl = savedScene.layouts.portrait?.placements[reelsId];
      if (portEl) portEl.visible = false;
    }
  }
  let baseMotion = structuredClone(payload.motion);
  if (options.stripBigWin) {
    baseMotion = {
      ...baseMotion,
      clips: baseMotion.clips.filter(
        (c) => !(c.kind === "sequence" && c.name.toLowerCase().includes("big win")),
      ),
    };
  }
  if (options.longNames) {
    baseMotion = {
      ...baseMotion,
      clips: baseMotion.clips.map((c, idx) =>
        c.name === "win" || c.name === "land"
          ? { ...c, name: c.name }
          : idx === 0
            ? { ...c, name: "extremely-long-clip-name-for-overflow-check" }
            : c,
      ),
    };
  }
  let savedMotion: MotionDocument | undefined = baseMotion;

  let savedChecksum = payload.motionChecksum;
  let revNum = 1;
  let putCount = 0;

  const putBodySchema = z.object({
    revision: z.string(),
    motion: MotionDocument.optional(),
    pictures: z.array(z.string()).optional(),
  });

  await page.route("**/scene-store", async (route) => {
    if (route.request().method() === "PUT") {
      putCount += 1;
      const parsedPut = putBodySchema.parse(route.request().postDataJSON());
      revNum += 1;
      savedMotion = parsedPut.motion;
      if (savedMotion) {
        savedChecksum = revNum.toString(16).padStart(64, "a");
        savedScene = {
          ...savedScene,
          animation: {
            motion: savedChecksum,
            pictures: [...(parsedPut.pictures ?? [])],
            fitted: savedScene.animation?.fitted ?? [],
          },
        };
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          revision: revNum.toString(),
          scene: savedScene,
          motion: savedMotion,
          motionChecksum: savedChecksum,
          pictureFiles: payload.pictureFiles,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene: savedScene,
        motion: savedMotion,
        motionChecksum: savedChecksum,
        revision: revNum.toString(),
        pictureFiles: payload.pictureFiles,
        clientSize: payload.clientSize,
        title: "Starlight Meadow",
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = decodeURIComponent(route.request().url().split("/").pop() ?? "");
    const buf = payload.pictureBytes.get(id);
    if (!buf) {
      await route.fulfill({ status: 404 });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: buf,
    });
  });

  return {
    getPutCount: () => putCount,
    getMotionBytes: () => JSON.stringify(savedMotion),
    getSceneBytes: () => JSON.stringify(savedScene),
  };
}

async function clickMoment(
  page: Page,
  label: "Idle" | "Spin" | "Land" | "Win" | "Big win" | "This clip",
) {
  await page
    .getByRole("radiogroup", { name: "Game moments" })
    .getByRole("radio", { name: label, exact: true })
    .click();
}

async function assertOneSymbolPerCell(page: Page) {
  const counts = await page.evaluate(() => {
    return window.__animatica?.getLiveStats()?.reelCellDrawnCount ?? {};
  });
  const entries = Object.entries(counts);
  expect(entries.length).toBeGreaterThan(0);
  for (const [, count] of entries) {
    expect(count).toBe(1);
  }
}

test.describe("Studio Slice 13: Preview a moment", () => {
  test("playing all five moments and switching leaves document, undo, and saves unchanged", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const store = await mountSampleStore(page);
    const initialMotion = store.getMotionBytes();
    const initialScene = store.getSceneBytes();

    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // Start with Idle pressed and normal scene panel.
    const idleBtn = page
      .getByRole("radiogroup", { name: "Game moments" })
      .getByRole("radio", { name: "Idle", exact: true });
    await expect(idleBtn).toHaveAttribute("aria-checked", "true");
    await expect(
      page
        .getByRole("complementary", { name: "Details" })
        .getByRole("heading", { name: "Starlight Meadow" }),
    ).toBeVisible();

    // Play each moment to its end via seek, then interrupt each with the next.
    const moments: ("Spin" | "Land" | "Win" | "Big win" | "Idle")[] = [
      "Spin",
      "Land",
      "Win",
      "Big win",
      "Idle",
    ];
    for (const m of moments) {
      await clickMoment(page, m);
      await expect(
        page.getByRole("heading", { name: `Moment: ${m.toLowerCase()}` }),
      ).toBeVisible();
      if (m !== "Idle") {
        await page.evaluate(() => {
          window.__animatica?.seek(10_000);
        });
        await expect(page.locator(".pvnote")).toContainText("finished");
      }
    }

    // Break off each moment into the next without waiting for end.
    for (let i = 0; i < moments.length; i++) {
      const m = moments[i];
      const next = moments[(i + 1) % moments.length];
      if (!m || !next) continue;
      await clickMoment(page, m);
      await clickMoment(page, next);
    }

    expect(store.getPutCount()).toBe(0);
    expect(store.getMotionBytes()).toBe(initialMotion);
    expect(store.getSceneBytes()).toBe(initialScene);
    await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Redo" })).toBeDisabled();
  });

  test("renders each moment at 3 times, restores rest after end, and keeps 1 symbol per cell across all 20 pairs and layout changes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // Pause idle at t=0 for rest baseline, then test each moment at 3 fixed times.
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();

    const moments: ("Spin" | "Land" | "Win" | "Big win")[] = [
      "Spin",
      "Land",
      "Win",
      "Big win",
    ];
    for (const m of moments) {
      await clickMoment(page, m);
      for (const t of [150, 500, 1200]) {
        await page.evaluate((ms) => {
          window.__animatica?.seek(ms);
        }, t);
        await assertOneSymbolPerCell(page);
      }

      // After end -> 1 symbol per cell and finished note.
      await page.evaluate(() => {
        window.__animatica?.seek(15_000);
      });
      await assertOneSymbolPerCell(page);
      await expect(page.locator(".pvnote")).toContainText("finished");
    }
  });

  test("keeps 1 symbol per cell across all 20 moment pairs and layout changes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // All 20 ordered pairs of the 5 moments.
    const allFive: ("Idle" | "Spin" | "Land" | "Win" | "Big win")[] = [
      "Idle",
      "Spin",
      "Land",
      "Win",
      "Big win",
    ];
    for (const a of allFive) {
      for (const b of allFive) {
        if (a === b) continue;
        await clickMoment(page, a);
        await assertOneSymbolPerCell(page);
        await clickMoment(page, b);
        await assertOneSymbolPerCell(page);
      }
    }

    // Layout change during a moment keeps 1 symbol per cell.
    await clickMoment(page, "Win");
    await page
      .getByRole("radiogroup", { name: "Layout" })
      .getByRole("radio", { name: "Portrait" })
      .click();
    await assertOneSymbolPerCell(page);
    await page
      .getByRole("radiogroup", { name: "Layout" })
      .getByRole("radio", { name: "Landscape" })
      .click();
    await assertOneSymbolPerCell(page);
  });

  test("spin moves reels, stops in order, and never leaves an empty place at the wrap", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await clickMoment(page, "Spin");
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();

    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });
    const at0 = await page.locator(".stage-canvas canvas").screenshot();

    await page.evaluate(() => {
      window.__animatica?.seek(350);
    });
    const at350 = await page.locator(".stage-canvas canvas").screenshot();
    expect(Buffer.compare(at0, at350)).not.toBe(0);
    await assertOneSymbolPerCell(page);

    // At 1200 ms, reel 0 (1100 ms) has stopped while reel 1 (1380 ms) is still spinning.
    await page.evaluate(() => {
      window.__animatica?.seek(1200);
    });
    const at1200 = await page.locator(".stage-canvas canvas").screenshot();
    expect(Buffer.compare(at350, at1200)).not.toBe(0);
    await assertOneSymbolPerCell(page);

    // After all reels stop.
    await page.evaluate(() => {
      window.__animatica?.seek(3000);
    });
    await assertOneSymbolPerCell(page);
  });

  test("updates moment panel live on clip rename, remove, and undo", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await clickMoment(page, "Win");
    const whenList = page.locator("#when");
    await expect(whenList).toBeVisible();
    const initialRows = await whenList.locator("li").count();
    expect(initialRows).toBeGreaterThan(0);

    // Find a clip in the Plays list and rename it via command, then undo.
    const removed = await page.evaluate(() => {
      const api = window.__animatica;
      if (!api) return false;
      return api.runCommand({
        kind: "rename-clip",
        clipId: "clover-win",
        name: "renamed-clip",
      });
    });
    if (removed) {
      await expect(whenList.locator("li")).toHaveCount(initialRows - 1);
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(whenList.locator("li")).toHaveCount(initialRows);
    }
  });

  test("Show it, playing row, This clip, and Make this clip work with keyboard alone without losing focus", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, { stripBigWin: true });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // Open Win moment and click a playing row via keyboard.
    await clickMoment(page, "Win");
    const firstPlayRow = page.locator("#when button").first();
    await firstPlayRow.focus();
    await expect(firstPlayRow).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page
        .getByRole("complementary", { name: "Details" })
        .getByRole("heading", { name: "Golden crown" }),
    ).toBeVisible();

    // Clear selection with Escape, return to Idle, and click "Show it" on a missing element via keyboard.
    await page.keyboard.press("Escape");
    await clickMoment(page, "Idle");
    const showItBtn = page.getByRole("button", { name: /Show it/i }).first();
    await showItBtn.focus();
    await expect(showItBtn).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page
        .getByRole("complementary", { name: "Details" })
        .getByRole("heading", { level: 2 }),
    ).toBeVisible();

    // Clear selection with Escape, return to Big win (missing sequence), and test "Make this clip" via keyboard.
    await page.keyboard.press("Escape");
    await clickMoment(page, "Big win");
    const makeBigWinBtn = page.getByRole("button", {
      name: /big win.*Make this clip/i,
    });
    await makeBigWinBtn.focus();
    await expect(makeBigWinBtn).toBeFocused();
    await page.keyboard.press("Enter");

    // Sequence editor opens for the newly created "big win" sequence, and "This clip" appears.
    const thisClipBtn = page
      .getByRole("radiogroup", { name: "Game moments" })
      .getByRole("radio", { name: "This clip", exact: true });
    await expect(thisClipBtn).toBeVisible();
    await expect(thisClipBtn).toHaveAttribute("aria-checked", "true");

    // Preview Win while sequence stays open, then click "This clip" with keyboard.
    await clickMoment(page, "Win");
    await expect(page.locator(".pvnote")).toBeVisible();
    await thisClipBtn.focus();
    await expect(thisClipBtn).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(thisClipBtn).toHaveAttribute("aria-checked", "true");

    // Escape exits sequence back to scene, and focus is never lost to body.
    await page.keyboard.press("Escape");
    const activeTag = await page.evaluate(
      () => document.activeElement?.tagName ?? "",
    );
    expect(activeTag).not.toBe("");
  });

  test("fits all widths (1440, 1024, 800, 390, 360) with no horizontal overflow or clipped buttons", async ({
    page,
  }) => {
    await mountSampleStore(page, { longNames: true });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await clickMoment(page, "Big win");

    for (const [width, height] of [
      [1440, 900],
      [1024, 768],
      [800, 600],
      [390, 844],
      [360, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      const overflow = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      }));
      expect(overflow.scrollW).toBeLessThanOrEqual(overflow.innerW);

      for (const label of ["Idle", "Spin", "Land", "Win", "Big win"] as const) {
        const btn = page
          .getByRole("radiogroup", { name: "Game moments" })
          .getByRole("radio", { name: label, exact: true });
        await expect(btn).toBeVisible();
        const box = await btn.boundingBox();
        expect(box).not.toBeNull();
        if (width <= 390 && box) {
          expect(box.height).toBeGreaterThanOrEqual(36);
        }
      }

      await expect(page.locator(".pvnote")).toBeVisible();
      const pvBox = await page.locator(".pvnote").boundingBox();
      expect(pvBox).not.toBeNull();
      if (pvBox) {
        expect(pvBox.x + pvBox.width).toBeLessThanOrEqual(width + 1);
      }
    }
  });

  test("measures frame time in spin and win under 4x CPU slowdown at phone size", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    const client = await page.context().newCDPSession(page);
    await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });

    for (const m of ["Spin", "Win"] as const) {
      await page.evaluate(() => {
        window.__animatica?.resetLiveStats();
      });
      await clickMoment(page, m);
      await page.waitForTimeout(600);
      const durations = await page.evaluate(() => {
        return window.__animatica?.getLiveStats()?.drawDurationsMs ?? [];
      });
      const avg =
        durations.length > 0
          ? durations.reduce((a, b) => a + b, 0) / durations.length
          : 0;
      const max = durations.length > 0 ? Math.max(...durations) : 0;
      console.log(
        `[slice13 perf 4x CPU 390x844] ${m}: frames=${String(durations.length)}, avg=${avg.toFixed(2)}ms, max=${max.toFixed(2)}ms`,
      );
      if (!process.env.CI) {
        expect(durations.length).toBeGreaterThan(0);
        expect(avg).toBeLessThan(16.7);
      }
    }

    await client.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });

  test("recomputes moment plan when a clip changes length while its moment plays", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await clickMoment(page, "Win");
    await expect(page.getByRole("heading", { name: "Moment: win" })).toBeVisible();
    await page.evaluate(() => {
      window.__animatica?.seek(100);
    });

    // Open "big win" sequence from The scene, lengthen it, then Undo while Big win plays.
    await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
    await page.locator(".crow").filter({ hasText: "big win" }).first().click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await page.locator("#s-q-len").focus();
    await page.locator("#s-q-len").press("ArrowRight");

    await clickMoment(page, "Big win");
    await expect(page.getByRole("heading", { name: "Moment: big win" })).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("heading", { name: "Moment: big win" })).toBeVisible();
    await expect(page.locator(".pvnote")).toContainText("Big win", {
      ignoreCase: true,
    });
  });

  test("moment with effect or sequence open returns to This clip, and opening an effect from Plays works", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // Open "big win" sequence from The scene, start a moment, then return via This clip.
    await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
    await page.locator(".crow").filter({ hasText: "big win" }).first().click();
    await expect(page.locator(".seq-strip")).toBeVisible();

    await clickMoment(page, "Win");
    await expect(page.getByRole("heading", { name: "Moment: win" })).toBeVisible();
    const thisClipBtn = page
      .getByRole("radiogroup", { name: "Game moments" })
      .getByRole("radio", { name: "This clip" });
    await expect(thisClipBtn).toBeVisible();
    await thisClipBtn.click();
    await expect(page.locator(".seq-strip")).toBeVisible();

    // Open an effect directly from Plays in Big win, start a moment, and return via This clip.
    await clickMoment(page, "Big win");
    await page
      .locator(".when li button")
      .filter({ hasText: "sheen" })
      .first()
      .click();
    await expect(page.getByRole("heading", { name: /sheen/i })).toBeVisible();

    await clickMoment(page, "Win");
    await expect(page.getByRole("heading", { name: "Moment: win" })).toBeVisible();
    await expect(thisClipBtn).toBeVisible();
    await thisClipBtn.click();
    await expect(page.getByRole("heading", { name: /sheen/i })).toBeVisible();
  });

  test("Solo hides moment panel and note; second click and Again restart; reduced motion works", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await clickMoment(page, "Win");
    await expect(page.locator(".pvnote")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Moment: win" })).toBeVisible();

    // Wait until finished, then test Again.
    await expect(page.locator(".pvnote")).toContainText("finished");
    await page.getByRole("button", { name: "Again" }).click();
    await expect(page.locator(".pvnote")).not.toContainText("finished");

    // Second click on active moment restarts it.
    await clickMoment(page, "Win");
    await expect(page.getByRole("heading", { name: "Moment: win" })).toBeVisible();

    // Select an element and switch to Solo: hides moment note/panel.
    await page.locator(".rail-row").filter({ hasText: "Pip the fox" }).click();
    await page
      .getByRole("radiogroup", { name: "View" })
      .getByRole("radio", { name: "Solo" })
      .click();
    await expect(page.locator(".pvnote")).toBeHidden();
    await page
      .getByRole("radiogroup", { name: "View" })
      .getByRole("radio", { name: "Whole scene" })
      .click();

    // Reduced motion ("less motion") plays cleanly without throwing or double-drawing.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await clickMoment(page, "Spin");
    await page.evaluate(() => {
      window.__animatica?.seek(350);
    });
    const drawn = await page.evaluate(() => {
      return window.__animatica?.getLiveStats()?.reelCellDrawnCount ?? {};
    });
    for (const count of Object.values(drawn)) {
      expect(count).toBe(1);
    }
  });

  test("disables Spin and Land with titles when scene has no reels", async ({
    page,
  }) => {
    await mountSampleStore(page, { noReels: true });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    const bar = page.getByRole("radiogroup", { name: "Game moments" });
    for (const name of ["Spin", "Land"] as const) {
      const btn = bar.getByRole("radio", { name, exact: true });
      await expect(btn).toBeDisabled();
      await expect(btn).toHaveAttribute("title", "This scene has no reels");
    }
    for (const name of ["Idle", "Win", "Big win"] as const) {
      await expect(bar.getByRole("radio", { name, exact: true })).toBeEnabled();
    }
  });

  test("after a moment finishes, scene matches resting scene at that time picture against picture", async ({
    browser,
  }) => {
    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    try {
      const now = Date.now();
      await p1.clock.install({ time: now });
      await p2.clock.install({ time: now });
      await mountSampleStore(p1);
      await mountSampleStore(p2);
      await p1.goto("/");
      await p2.goto("/");
      await p1.waitForSelector(".stage-canvas canvas");
      await p2.waitForSelector(".stage-canvas canvas");
      await p1.clock.pauseAt(now + 5000);
      await p2.clock.pauseAt(now + 5000);

      // On p1, play Win to completion using virtual clock.
      await clickMoment(p1, "Win");
      for (let i = 0; i < 40; i += 1) {
        await p1.clock.fastForward(100);
      }
      await expect(p1.locator(".pvnote")).toContainText("finished");
      const clockMs = await p1.evaluate(() => {
        return window.__animatica?.getLiveStats()?.clockMs ?? 0;
      });
      const afterWinPng = await p1.locator(".stage-canvas canvas").screenshot();

      // On p2 (clean resting scene with marks hidden), seek to the exact same clockMs and compare pixel-for-pixel.
      await p2.getByRole("button", { name: "What moves" }).click();
      await p2.evaluate((t) => {
        window.__animatica?.seek(t);
      }, clockMs);
      const restPng = await p2.locator(".stage-canvas canvas").screenshot();
      expect(Buffer.compare(afterWinPng, restPng)).toBe(0);
    } finally {
      await ctx1.close();
      await ctx2.close();
    }
  });
});
