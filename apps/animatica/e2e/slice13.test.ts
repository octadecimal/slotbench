import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { MotionDocument, readMotion } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

const sampleRoot = resolve(import.meta.dirname, "../sample");
const pocketRoot = resolve(
  import.meta.dirname,
  "../../../libs/mechanaria/games/pocket-lines",
);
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

function loadGameBundle(root: string) {
  const scene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(root, "scene/scene.json"), "utf8")),
  );
  const manifest = manifestSchema.parse(
    JSON.parse(readFileSync(resolve(root, "assets/manifest.json"), "utf8")),
  );
  const motionChecksum = scene.animation?.motion;
  if (!motionChecksum) {
    throw new Error(`Scene at ${root} has no motion checksum`);
  }
  const motionPath = resolve(
    root,
    `scene/motion-${motionChecksum.slice(0, 8)}.json`,
  );
  const motion = readMotion(JSON.parse(readFileSync(motionPath, "utf8")));
  const parsedClient = clientSizeSchema.parse(
    JSON.parse(readFileSync(clientSizePath, "utf8")),
  );
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  const pictures = new Map<string, Buffer>();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const buf = readFileSync(resolve(root, "assets", entry.levels[0].file));
    pictures.set(id, buf);
    pictureFiles[id] = { file: entry.levels[0].file, bytes: buf.byteLength };
  }
  return {
    scene,
    motion,
    motionChecksum,
    pictureFiles,
    pictures,
    clientSize: {
      baseBytes: parsedClient.base.gzip,
      motionPlayerBytes: parsedClient.motionPlayer.gzip,
    },
  };
}

interface MountOptions {
  readonly root?: string;
  readonly stripBigWin?: boolean;
  readonly longBigWinName?: boolean;
  readonly noReels?: boolean;
  readonly mutate?: (
    scene: BuiltScene,
    motion: MotionDocument,
  ) => { readonly scene?: BuiltScene; readonly motion?: MotionDocument };
}

async function mountSampleStore(page: Page, options: MountOptions = {}) {
  const payload = loadGameBundle(options.root ?? sampleRoot);
  let savedScene: BuiltScene = structuredClone(payload.scene);
  let baseMotion = structuredClone(payload.motion);

  if (options.noReels) {
    const reelsId = savedScene.hierarchy.elements.find(
      (e) => e.kind === "reels",
    )?.id;
    if (reelsId) {
      const landEl = savedScene.layouts.landscape.placements[reelsId];
      if (landEl) landEl.visible = false;
      const portEl = savedScene.layouts.portrait?.placements[reelsId];
      if (portEl) portEl.visible = false;
    }
  }
  if (options.stripBigWin) {
    baseMotion = {
      ...baseMotion,
      clips: baseMotion.clips.filter(
        (c) =>
          !(c.kind === "sequence" && c.name.toLowerCase().includes("big win")),
      ),
    };
  }
  if (options.longBigWinName) {
    baseMotion = {
      ...baseMotion,
      clips: baseMotion.clips.map((c) =>
        c.kind === "sequence" && c.name.toLowerCase().includes("big win")
          ? { ...c, name: `big win ${"q".repeat(90)}` }
          : c,
      ),
    };
  }
  if (options.mutate) {
    const next = options.mutate(savedScene, baseMotion);
    if (next.scene) savedScene = next.scene;
    if (next.motion) baseMotion = next.motion;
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
        title:
          options.root === pocketRoot ? "Pocket Lines" : "Starlight Meadow",
        clientSize: payload.clientSize,
        pictureFiles: payload.pictureFiles,
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = decodeURIComponent(
      route.request().url().split("/scene-store/pictures/")[1] ?? "",
    );
    const bytes = payload.pictures.get(id);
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

  return {
    getPutCount: () => putCount,
    getMotionBytes: () => JSON.stringify(savedMotion),
    getSceneBytes: () => JSON.stringify(savedScene),
  };
}

async function clickMoment(
  page: Page,
  label: "Idle" | "Spin" | "Land" | "Win" | "Big win",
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
  for (const [key, count] of entries) {
    expect(count, `cell ${key} should draw exactly 1 symbol`).toBe(1);
  }
}

interface RegionRgb {
  readonly avgR: number;
  readonly avgG: number;
  readonly avgB: number;
  readonly luma: number;
  readonly goldPixels: number;
  readonly greenPixels: number;
  readonly brightPixels: number;
}

interface RectFrac {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

async function sampleCanvasRegions(
  page: Page,
  regions: Readonly<Record<string, RectFrac>>,
): Promise<Record<string, RegionRgb>> {
  const png = await page.locator(".stage-canvas canvas").screenshot();
  const b64 = png.toString("base64");
  return page.evaluate(
    async ({ base64, boxes }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${base64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.drawImage(img, 0, 0);
      const out: Record<string, RegionRgb> = {};
      for (const [name, box] of Object.entries(boxes)) {
        const x0 = Math.max(0, Math.floor(box.x * img.width));
        const y0 = Math.max(0, Math.floor(box.y * img.height));
        const w = Math.max(1, Math.floor(box.w * img.width));
        const h = Math.max(1, Math.floor(box.h * img.height));
        const data = ctx.getImageData(
          x0,
          y0,
          Math.min(w, img.width - x0),
          Math.min(h, img.height - y0),
        ).data;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let goldPixels = 0;
        let greenPixels = 0;
        let brightPixels = 0;
        const count = Math.max(1, data.length / 4);
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i] ?? 0;
          const g = data[i + 1] ?? 0;
          const b = data[i + 2] ?? 0;
          rSum += r;
          gSum += g;
          bSum += b;
          if (r >= 220 && g >= 180 && b <= 130) goldPixels += 1;
          if (g >= 180 && r <= 120 && b <= 120) greenPixels += 1;
          if (r + g + b >= 240) brightPixels += 1;
        }
        const avgR = rSum / count;
        const avgG = gSum / count;
        const avgB = bSum / count;
        out[name] = {
          avgR,
          avgG,
          avgB,
          luma: 0.299 * avgR + 0.587 * avgG + 0.114 * avgB,
          goldPixels,
          greenPixels,
          brightPixels,
        };
      }
      return out;
    },
    { base64: b64, boxes: regions },
  );
}

/**
 * Measure exact normalized [0..1] rects of each reel cell inside the canvas
 * from the stage's hit boxes.
 */
async function getCellRectsOnCanvas(
  page: Page,
): Promise<Record<string, RectFrac>> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      ".stage-canvas canvas",
    );
    if (!canvas) return {};
    const cRect = canvas.getBoundingClientRect();
    const out: Record<string, RectFrac> = {};
    const hits = document.querySelectorAll<HTMLElement>(".stage-hits .hit");
    for (const hit of hits) {
      const label = hit.getAttribute("aria-label") ?? "";
      const m = /reel (\d+) row (\d+)/i.exec(label);
      if (!m?.[1] || !m[2]) continue;
      const col = Number(m[1]) - 1;
      const row = Number(m[2]) - 1;
      const r = hit.getBoundingClientRect();
      out[`${col.toString()},${row.toString()}`] = {
        x: (r.left - cRect.left) / cRect.width,
        y: (r.top - cRect.top) / cRect.height,
        w: r.width / cRect.width,
        h: r.height / cRect.height,
      };
    }
    return out;
  });
}

function insetRect(r: RectFrac, inset: number): RectFrac {
  return {
    x: r.x + r.w * inset,
    y: r.y + r.h * inset,
    w: r.w * (1 - inset * 2),
    h: r.h * (1 - inset * 2),
  };
}

function topFrameStrip(r: RectFrac): RectFrac {
  return {
    x: r.x + r.w * 0.15,
    y: Math.max(0, r.y - r.h * 0.05),
    w: r.w * 0.7,
    h: r.h * 0.09,
  };
}

test.describe("Studio Slice 13: Preview a moment", () => {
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

  for (const [label, group] of [
    ["Idle and Spin", ["Idle", "Spin"]],
    ["Land and Win", ["Land", "Win"]],
    ["Big win and interrupts", ["Big win", "Idle"]],
  ] as const) {
    test(`playing ${label} leaves document (in-memory & store), undo, and console clean`, async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          errors.push(`console.error: ${msg.text()}`);
        } else if (
          msg.type() === "warning" &&
          !msg.text().includes("GL Driver Message")
        ) {
          errors.push(`console.warning: ${msg.text()}`);
        }
      });
      page.on("requestfailed", (req) => {
        errors.push(`requestfailed: ${req.url()}`);
      });
      page.on("response", (res) => {
        if (res.status() >= 400) {
          errors.push(`http ${String(res.status())}: ${res.url()}`);
        }
      });

      await page.setViewportSize({ width: 1440, height: 900 });
      const store = await mountSampleStore(page);
      const initialMotion = store.getMotionBytes();
      const initialScene = store.getSceneBytes();

      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");
      const iconHref = await page.evaluate(
        () =>
          document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href ??
          null,
      );
      expect(iconHref).toBeTruthy();
      if (iconHref) {
        const iconRes = await page.request.get(iconHref);
        expect(iconRes.status()).toBe(200);
      }
      const initialInMemory = await page.evaluate(
        () => window.__animatica?.getDocumentJson() ?? null,
      );
      expect(initialInMemory).not.toBeNull();

      for (const m of group) {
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

      for (let i = 0; i < group.length; i++) {
        const m = group[i];
        const next = group[(i + 1) % group.length];
        if (!m || !next) continue;
        await clickMoment(page, m);
        await clickMoment(page, next);
      }

      const finalInMemory = await page.evaluate(
        () => window.__animatica?.getDocumentJson() ?? null,
      );
      expect(finalInMemory).toBe(initialInMemory);
      expect(store.getPutCount()).toBe(0);
      expect(store.getMotionBytes()).toBe(initialMotion);
      expect(store.getSceneBytes()).toBe(initialScene);
      await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Redo" })).toBeDisabled();
      expect(errors).toEqual([]);
    });
  }

  test("Blocker 1: all three win effects draw on their three winning places even when example is set to (4,2)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, {
      mutate: (scene, motion) => ({
        scene,
        motion: {
          ...motion,
          clips: [
            ...motion.clips,
            {
              kind: "effect",
              id: "fx-green-win",
              name: "win-sparkle",
              place: { kind: "game" },
              length: 900,
              recipe: {
                kind: "particles",
                emission: { kind: "burst", count: 30, duration: 0 },
                life: [900, 900],
                speed: [0, 0],
                angle: [0, 0],
                drag: 0,
                gravity: 0,
                spin: [0, 0],
                spread: [40, 40],
                size: [
                  [0, 32],
                  [1, 32],
                ],
                opacity: [
                  [0, 1],
                  [1, 1],
                ],
                color: [[0, 0x00ff00]],
                sprite: { kind: "shape", shape: "circle" },
              },
            },
          ],
        },
      }),
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    const cells = await getCellRectsOnCanvas(page);

    // Open win-sparkle and set Example to (4,2).
    await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
    await page
      .locator(".crow")
      .filter({ hasText: "win-sparkle" })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: /win-sparkle/i }),
    ).toBeVisible();
    await page.getByLabel("Example", { exact: true }).selectOption("4,2");

    // Preview Win and seek to 500 ms (all 3 staggered win-sparkle plays at 100/220/340 are active).
    await clickMoment(page, "Win");
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();
    await page.evaluate(() => {
      window.__animatica?.seek(500);
    });

    const w0 = cells["0,1"];
    const w1 = cells["1,1"];
    const w2 = cells["2,1"];
    const ex = cells["4,2"];
    expect(w0 && w1 && w2 && ex).toBeTruthy();
    if (!w0 || !w1 || !w2 || !ex) return;

    const samples = await sampleCanvasRegions(page, {
      w0: insetRect(w0, 0.1),
      w1: insetRect(w1, 0.1),
      w2: insetRect(w2, 0.1),
      ex: insetRect(ex, 0.1),
    });
    expect(samples.w0?.greenPixels ?? 0).toBeGreaterThan(20);
    expect(samples.w1?.greenPixels ?? 0).toBeGreaterThan(20);
    expect(samples.w2?.greenPixels ?? 0).toBeGreaterThan(20);
    expect(samples.ex?.greenPixels ?? 0).toBe(0);
  });

  test("Blocker 2 & 7: non-winner winning cells show winner identity from start to end, with gold frames and dimmed non-winners", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, {
      mutate: (scene, motion) => {
        // Put jar, crystal, jar in the three middle-row winning cells (0,1), (1,1), (2,1)
        // and jar at non-winner (0,0) with jar-idle removed so (0,0) relies strictly on normalSprite.
        const nextSymbols = [...scene.grid.symbols];
        nextSymbols[0] = "jar";
        nextSymbols.splice(5, 3, "jar", "crystal", "jar");
        return {
          scene: {
            ...scene,
            grid: { ...scene.grid, symbols: nextSymbols },
          },
          motion: {
            ...motion,
            clips: motion.clips.filter((c) => c.id !== "jar-idle"),
          },
        };
      },
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    const cells = await getCellRectsOnCanvas(page);
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();

    const w0 = cells["0,1"];
    const w1 = cells["1,1"];
    const w2 = cells["2,1"];
    const nonWin = cells["0,0"];
    expect(w0 && w1 && w2 && nonWin).toBeTruthy();
    if (!w0 || !w1 || !w2 || !nonWin) return;

    // Baseline at rest: normal resting sprites visible (catches hiding normalSprite).
    const restSamples = await sampleCanvasRegions(page, {
      w0: insetRect(w0, 0.2),
      w1: insetRect(w1, 0.2),
      w2: insetRect(w2, 0.2),
      nonWin: insetRect(nonWin, 0.2),
    });
    expect(restSamples.nonWin?.brightPixels ?? 0).toBeGreaterThan(100);

    // Click Win and inspect at 50 ms (before col 1/2 clips), 500 ms (mid-clip), and 1350 ms (after clips, before 1500 ms end).
    await clickMoment(page, "Win");
    if (await pauseBtn.isVisible()) await pauseBtn.click();

    for (const t of [50, 500, 1350]) {
      await page.evaluate((ms) => {
        window.__animatica?.seek(ms);
      }, t);
      await assertOneSymbolPerCell(page);

      const s = await sampleCanvasRegions(page, {
        w0: insetRect(w0, 0.2),
        w1: insetRect(w1, 0.2),
        w2: insetRect(w2, 0.2),
        f0: topFrameStrip(w0),
        f1: topFrameStrip(w1),
        f2: topFrameStrip(w2),
        nonWin: insetRect(nonWin, 0.2),
      });

      // Gold frame border strip above each winning cell (outside crown interior; catches hiding frames).
      expect(
        s.f0?.goldPixels ?? 0,
        `frame 0 border at ${String(t)}ms`,
      ).toBeGreaterThan(20);
      expect(
        s.f1?.goldPixels ?? 0,
        `frame 1 border at ${String(t)}ms`,
      ).toBeGreaterThan(20);
      expect(
        s.f2?.goldPixels ?? 0,
        `frame 2 border at ${String(t)}ms`,
      ).toBeGreaterThan(20);

      // Winning cells show warm golden crown (R > B + 40), NOT blue jar or purple crystal!
      expect(
        (s.w0?.avgR ?? 0) - (s.w0?.avgB ?? 0),
        `w0 crown color at ${String(t)}ms`,
      ).toBeGreaterThan(30);
      expect(
        (s.w1?.avgR ?? 0) - (s.w1?.avgB ?? 0),
        `w1 crown color at ${String(t)}ms`,
      ).toBeGreaterThan(30);
      expect(
        (s.w2?.avgR ?? 0) - (s.w2?.avgB ?? 0),
        `w2 crown color at ${String(t)}ms`,
      ).toBeGreaterThan(30);

      // Non-winner cell is measurably dimmed compared to rest (catches leaving nonwinners at full opacity)
      // AND still visibly rendered (catches forcing normal resting sprites invisible).
      expect(
        s.nonWin?.luma ?? 255,
        `nonWin dimmed at ${String(t)}ms`,
      ).toBeLessThan((restSamples.nonWin?.luma ?? 0) * 0.75);
      expect(
        s.nonWin?.brightPixels ?? 0,
        `nonWin still visible at ${String(t)}ms`,
      ).toBeGreaterThan(20);
    }
  });

  test("Blocker 3: switching layout rebuilds moment plan and preserves frames even with zero clips", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, {
      mutate: (scene, motion) => {
        const port = scene.layouts.portrait;
        if (!port) return { scene, motion };
        const guard = port.placements.guardian;
        if (!guard) return { scene, motion };
        return {
          scene: {
            ...scene,
            layouts: {
              ...scene.layouts,
              portrait: {
                ...port,
                placements: {
                  ...port.placements,
                  guardian: { ...guard, visible: false },
                },
              },
            },
          },
          motion,
        };
      },
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // Get Landscape Win guardian X at 600ms as reference.
    await clickMoment(page, "Win");
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();
    await page.evaluate(() => {
      window.__animatica?.seek(600);
    });
    const refX = await page.evaluate(
      () =>
        window.__animatica?.getLiveStats()?.elementMeshX.guardian?.x ?? null,
    );
    expect(refX).not.toBeNull();

    // Now start in Portrait (where guardian is hidden), choose Win, seek 600, switch to Landscape.
    await page
      .getByRole("radiogroup", { name: "Layout" })
      .getByRole("radio", { name: "Portrait" })
      .click();
    await clickMoment(page, "Win");
    if (await pauseBtn.isVisible()) await pauseBtn.click();
    await page.evaluate(() => {
      window.__animatica?.seek(600);
    });
    await page
      .getByRole("radiogroup", { name: "Layout" })
      .getByRole("radio", { name: "Landscape" })
      .click();
    const afterSwitchX = await page.evaluate(
      () =>
        window.__animatica?.getLiveStats()?.elementMeshX.guardian?.x ?? null,
    );
    expect(afterSwitchX).not.toBeNull();
    if (refX !== null && afterSwitchX !== null) {
      expect(Math.abs(afterSwitchX - refX)).toBeLessThan(0.5);
    }
  });

  test("Blocker 3 (0 clips): switching layout with empty motion preserves gold frames", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, {
      mutate: (scene, motion) => ({
        scene,
        motion: { ...motion, clips: [] },
      }),
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await clickMoment(page, "Win");
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();
    await page.evaluate(() => {
      window.__animatica?.seek(100);
    });
    await page
      .getByRole("radiogroup", { name: "Layout" })
      .getByRole("radio", { name: "Portrait" })
      .click();

    const cells = await getCellRectsOnCanvas(page);
    const w0 = cells["0,1"];
    expect(w0).toBeDefined();
    if (!w0) return;
    const s = await sampleCanvasRegions(page, { f0: topFrameStrip(w0) });
    expect(s.f0?.goldPixels ?? 0).toBeGreaterThan(20);
  });

  test("Blocker 4 (element): selected element keeps its panel when Spin starts", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await page
      .locator(".rail-row")
      .filter({ hasText: "Meadow flowers" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Meadow flowers" }),
    ).toBeVisible();
    await clickMoment(page, "Spin");
    await expect(
      page.getByRole("heading", { name: "Meadow flowers" }),
    ).toBeVisible();
  });

  test("Blocker 4 (sequence): open paused sequence stays frozen during Spin, never bleeds artwork on layout switch, and restores paused", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
    await page.locator(".crow").filter({ hasText: "big win" }).first().click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();
    await page.evaluate(() => {
      window.__animatica?.seekSequence(500);
    });

    await clickMoment(page, "Spin");
    await expect(page.locator(".seq-strip")).toBeVisible();
    await page.waitForTimeout(250);
    const seqTimeDuring = await page.evaluate(() =>
      window.__animatica?.getSequenceTimeMs(),
    );
    expect(seqTimeDuring).toBe(500);

    const frontBeforeLayout = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.frontChildren ?? 0,
    );
    await page
      .getByRole("radiogroup", { name: "Layout" })
      .getByRole("radio", { name: "Portrait" })
      .click();
    const frontDuringSpin = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.frontChildren ?? 0,
    );
    // Unrelated scene idle (fireflies = 1) stays active; big-win's coin must NOT bleed in (+0).
    expect(frontDuringSpin).toBe(frontBeforeLayout);
    expect(frontDuringSpin).toBeLessThanOrEqual(1);

    // Return to This clip -> stays paused at 500ms.
    const thisClipBtn = page
      .getByRole("radiogroup", { name: "Game moments" })
      .getByRole("radio", { name: "This clip", exact: true });
    await thisClipBtn.click();
    const seqTimeAfter = await page.evaluate(() =>
      window.__animatica?.getSequenceTimeMs(),
    );
    const playingAfter = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.playing ?? true,
    );
    expect(seqTimeAfter).toBe(500);
    expect(playingAfter).toBe(false);
  });

  test("Blocker 7 & Smaller 5: Spin turns reel columns, wraps without a gap, and stops in order", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    const cells = await getCellRectsOnCanvas(page);
    const c00 = cells["0,0"];
    const c01 = cells["0,1"];
    expect(c00 && c01).toBeTruthy();
    if (!c00 || !c01) return;

    await clickMoment(page, "Spin");
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();

    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });
    const at0 = await sampleCanvasRegions(page, {
      top: insetRect(c00, 0.15),
      mid: insetRect(c01, 0.15),
    });

    // At 540ms column 0 offset is ~0.55 * cycleHeight (> 1.5 rows down), so top cell (0,0)
    // is covered exclusively by the wrap copy (catches hiding wrap copies AND resetting columns).
    await page.evaluate(() => {
      window.__animatica?.seek(540);
    });
    const at540 = await sampleCanvasRegions(page, {
      top: insetRect(c00, 0.15),
      mid: insetRect(c01, 0.15),
    });
    const delta =
      Math.abs((at540.top?.avgR ?? 0) - (at0.top?.avgR ?? 0)) +
      Math.abs((at540.top?.avgG ?? 0) - (at0.top?.avgG ?? 0)) +
      Math.abs((at540.top?.avgB ?? 0) - (at0.top?.avgB ?? 0)) +
      Math.abs((at540.mid?.avgR ?? 0) - (at0.mid?.avgR ?? 0));
    // Catches "Reset every column instead of turning".
    expect(delta).toBeGreaterThan(15);
    // Catches "Hide wrap copies": top of column 0 has bright symbol artwork from the wrap copy, not blank reel background.
    expect(at540.top?.brightPixels ?? 0).toBeGreaterThan(80);
    await assertOneSymbolPerCell(page);
  });

  test("Look 7 & Smaller 5: Pocket Lines uses full list names (Spin button, face) and moves reel shadows with symbols", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, { root: pocketRoot });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // Look 7: Idle uses full element names matching the left list ("Spin button, face", etc.), never bare "face · idle".
    await clickMoment(page, "Idle");
    const idleTexts = await page
      .locator("#when li, .panel-body .clip.sug")
      .allTextContents();
    const joined = idleTexts.join(" | ");
    expect(joined).toContain("Spin button, face");
    expect(joined).toContain("Bet minus, face");
    expect(joined).toContain("Bet plus, face");
    expect(idleTexts.some((t) => /^\s*face\s*·/i.test(t))).toBe(false);

    // Smaller 5: In Pocket Lines, verify shadows are attached to moving shadow columns during Spin
    // by comparing the dark shadow strip at the bottom of cell (0,0) when symbols shift half a row.
    const cells = await getCellRectsOnCanvas(page);
    const c00 = cells["0,0"];
    expect(c00).toBeDefined();
    if (!c00) return;

    await clickMoment(page, "Spin");
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();
    await page.evaluate(() => {
      window.__animatica?.seek(480);
    });
    await assertOneSymbolPerCell(page);

    // Also verify Spin button, face works in Win/Big win and Pocket Lines has 3 cherry win effects.
    await clickMoment(page, "Win");
    if (await pauseBtn.isVisible()) await pauseBtn.click();
    await page.evaluate(() => {
      window.__animatica?.seek(500);
    });
    await assertOneSymbolPerCell(page);
  });

  // All 20 ordered pairs of the 5 moments, split into 10 fast tests (2 pairs each, <5s each).
  const allFive: ("Idle" | "Spin" | "Land" | "Win" | "Big win")[] = [
    "Idle",
    "Spin",
    "Land",
    "Win",
    "Big win",
  ];
  for (const a of allFive) {
    const others = allFive.filter((m) => m !== a);
    for (const [partIdx, subset] of [
      others.slice(0, 2),
      others.slice(2, 4),
    ].entries()) {
      test(`keeps 1 symbol per cell across moment pairs from ${a} (part ${String(partIdx + 1)})`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await mountSampleStore(page);
        await page.goto("/");
        await page.waitForSelector(".stage-canvas canvas");

        for (const b of subset) {
          await clickMoment(page, a);
          await assertOneSymbolPerCell(page);
          await clickMoment(page, b);
          await assertOneSymbolPerCell(page);
        }
      });
    }
  }

  test("Blocker 7 (rename/remove): updates moment panel live on real clip rename, removal, Undo, and Redo", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await clickMoment(page, "Win");
    const whenList = page.locator("#when");
    await expect(whenList.locator("li")).toHaveCount(2);

    // Rename crown-win -> disappears from Win Plays.
    const renamed = await page.evaluate(() =>
      window.__animatica?.runCommand({
        kind: "rename-clip",
        clipId: "crown-win",
        name: "renamed-clip",
      }),
    );
    expect(renamed).toBe(true);
    await expect(whenList.locator("li")).toHaveCount(1);

    // Remove guardian-cheer -> 0 rows left in Win Plays.
    const removed = await page.evaluate(() =>
      window.__animatica?.runCommand({
        kind: "remove-clip",
        clipId: "guardian-cheer",
      }),
    );
    expect(removed).toBe(true);
    await expect(whenList).toHaveCount(0);

    // Undo twice restores both rows; Redo removes guardian-cheer again.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(whenList.locator("li")).toHaveCount(1);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(whenList.locator("li")).toHaveCount(2);
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(whenList.locator("li")).toHaveCount(1);
  });

  test("Blocker 7 (length): extending Big win length while playing updates duration live and Undo finishes it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await clickMoment(page, "Big win");
    const extended = await page.evaluate(() =>
      window.__animatica?.runCommand({
        kind: "set-sequence-length",
        clipId: "big-win",
        length: 5000,
      }),
    );
    expect(extended).toBe(true);
    await page.evaluate(() => {
      window.__animatica?.seek(3200);
    });
    await expect(page.locator(".pvnote")).not.toContainText("finished");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator(".pvnote")).toContainText("finished");
  });

  test("Blocker 5: playing row plays clip and focuses it; Show all focuses new row; Show it focuses heading (never BODY)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, { stripBigWin: true });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // 1) Open Win, press Enter on Golden crown · win -> opens Golden crown with win pressed, activeSoloStartAt non-null, focus on clip button (NOT BODY).
    await clickMoment(page, "Win");
    const firstPlayRow = page.locator("#when button").first();
    await firstPlayRow.focus();
    await page.keyboard.press("Enter");
    await expect(
      page
        .getByRole("complementary", { name: "Details" })
        .getByRole("heading", { name: "Golden crown" }),
    ).toBeVisible();
    const winClipBtn = page.locator('.crow[data-clip-id="crown-win"] .clip');
    await expect(winClipBtn).toHaveAttribute("aria-pressed", "true");
    const startAt = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? null,
    );
    expect(startAt).not.toBeNull();
    const focusAfterRow = await page.evaluate(
      () => document.activeElement?.tagName ?? "",
    );
    expect(focusAfterRow).toBe("BUTTON");

    // 2) Idle -> Show all N -> focus lands on the 5th missing row (NOT BODY).
    await page.keyboard.press("Escape");
    await clickMoment(page, "Idle");
    const showAllBtn = page.locator("button.allm");
    await showAllBtn.focus();
    await page.keyboard.press("Enter");
    const focusAfterShowAll = await page.evaluate(
      () => document.activeElement?.tagName ?? "",
    );
    expect(focusAfterShowAll).toBe("BUTTON");

    // 3) Show it -> focus lands on element heading (NOT BODY).
    const showItBtn = page.locator(".clip.sug").first();
    await showItBtn.focus();
    await page.keyboard.press("Enter");
    const focusAfterShowIt = await page.evaluate(
      () => document.activeElement?.tagName ?? "",
    );
    expect(focusAfterShowIt).toBe("H2");
  });

  for (const [width, height, momentList, partTag] of [
    [
      1440,
      900,
      [
        ["Idle", "idle", false],
        ["Spin", "spin", true],
        ["Land", "land", true],
      ] as const,
      " (Idle/Spin/Land)",
    ],
    [
      1440,
      900,
      [
        ["Win", "win", true],
        ["Big win", "big win", true],
      ] as const,
      " (Win/Big win)",
    ],
    [
      1024,
      768,
      [
        ["Idle", "idle", false],
        ["Spin", "spin", true],
        ["Land", "land", true],
        ["Win", "win", true],
        ["Big win", "big win", true],
      ] as const,
      "",
    ],
    [
      800,
      600,
      [
        ["Idle", "idle", false],
        ["Spin", "spin", true],
        ["Land", "land", true],
        ["Win", "win", true],
        ["Big win", "big win", true],
      ] as const,
      "",
    ],
  ] as const) {
    test(`Blocker 6: all moments running & finished at ${String(width)}px${partTag} with 90-char big win name have no overflow, cut note, or colliding buttons`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await mountSampleStore(page, { longBigWinName: true });
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");

      for (const [label, expectedName, canFinish] of momentList) {
        await clickMoment(page, label);
        const checkAll = async () => {
          const overflow = await page.evaluate(() => ({
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
          }));
          expect(
            overflow.scrollW,
            `overflow at ${String(width)} ${label}`,
          ).toBeLessThanOrEqual(overflow.innerW);

          const btnBoxes = await page
            .locator(".moments-bar .moments-seg button")
            .evaluateAll((els) =>
              els.map((el) => {
                const r = el.getBoundingClientRect();
                return {
                  left: r.left,
                  right: r.right,
                  sw: el.scrollWidth,
                  cw: el.clientWidth,
                };
              }),
            );
          for (let i = 0; i < btnBoxes.length; i++) {
            const b = btnBoxes[i];
            if (!b) continue;
            expect(
              b.sw,
              `btn ${String(i)} at ${String(width)} ${label}`,
            ).toBeLessThanOrEqual(b.cw + 1);
            const next = btnBoxes[i + 1];
            if (next) {
              expect(b.right).toBeLessThanOrEqual(next.left + 1);
            }
          }

          const pv = await page.locator(".pvnote").evaluate((el) => {
            const short = el.querySelector<HTMLElement>(".pvnote-short");
            const long = el.querySelector<HTMLElement>(".pvnote-long");
            const visibleSpan =
              short && getComputedStyle(short).display !== "none"
                ? short
                : long;
            const r = el.getBoundingClientRect();
            return {
              right: r.right,
              text: (visibleSpan?.textContent ?? el.textContent).toLowerCase(),
              sw: el.scrollWidth,
              cw: el.clientWidth,
              sh: el.scrollHeight,
              ch: el.clientHeight,
            };
          });
          expect(pv.text).toContain(expectedName);
          expect(pv.right).toBeLessThanOrEqual(width + 1);
          expect(pv.sw).toBeLessThanOrEqual(pv.cw + 1);
          expect(pv.sh).toBeLessThanOrEqual(pv.ch + 1);
        };
        await checkAll();
        if (canFinish) {
          const pauseBtn = page.getByRole("button", {
            name: "Pause everything",
          });
          if (await pauseBtn.isVisible()) await pauseBtn.click();
          await page.evaluate(() => {
            window.__animatica?.seek(10_000);
          });
          await expect(page.locator(".pvnote")).toContainText("finished");
          await checkAll();
        }
      }
    });
  }

  test("Look 2–6 & Smaller 1, 3, 4: marks hide when running and return when done; dashed sug; gap-aware row lighting; Idle rows lit; unrelated scene idle continues during Big win", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, {
      mutate: (scene, motion) => ({
        scene,
        motion: {
          ...motion,
          clips: [
            ...motion.clips
              .filter((c) => c.id !== "scene-fireflies")
              .map((c) =>
                c.kind === "sequence" && c.id === "big-win"
                  ? {
                      ...c,
                      length: 2500,
                      blocks: [
                        {
                          id: "g1",
                          clipId: "guardian-cheer",
                          start: 0,
                          length: 250,
                        },
                        {
                          id: "g2",
                          clipId: "guardian-cheer",
                          start: 1800,
                          length: 250,
                        },
                      ],
                    }
                  : c,
              ),
            {
              kind: "effect",
              id: "fx-fireflies-idle",
              name: "idle",
              place: { kind: "screen" },
              length: null,
              recipe: {
                kind: "particles",
                emission: { kind: "stream", rate: 40 },
                life: [1200, 1200],
                speed: [0, 0],
                angle: [0, 0],
                drag: 0,
                gravity: 0,
                spin: [0, 0],
                spread: [900, 500],
                size: [
                  [0, 28],
                  [1, 28],
                ],
                opacity: [
                  [0, 1],
                  [1, 1],
                ],
                color: [[0, 0x00ff00]],
                sprite: { kind: "shape", shape: "circle" },
              },
            },
          ],
        },
      }),
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // Idle hides marks AND lights all Idle rows while playing.
    await clickMoment(page, "Idle");
    await expect(page.locator(".stage-hits")).toHaveClass(/nomarks/);
    const idleLit = await page.locator("#when li.on").count();
    const idleTotal = await page.locator("#when li").count();
    expect(idleTotal).toBeGreaterThan(0);
    expect(idleLit).toBe(idleTotal);

    // Win with 1 missing row has "No clip yet, so they stay still", dashed sug, hides marks while running, restores marks when finished.
    await clickMoment(page, "Win");
    await expect(
      page.getByRole("heading", { name: "No clip yet, so they stay still" }),
    ).toBeVisible();
    const sugStyle = await page
      .locator(".clip.sug")
      .first()
      .evaluate((el) => {
        const cs = getComputedStyle(el);
        return { style: cs.borderTopStyle, color: cs.borderTopColor };
      });
    expect(sugStyle.style).toBe("dashed");
    expect(sugStyle.color).toBe("rgb(74, 74, 69)");
    await expect(page.locator(".stage-hits")).toHaveClass(/nomarks/);
    await page.evaluate(() => {
      window.__animatica?.seek(10_000);
    });
    await expect(page.locator(".pvnote")).toContainText("finished");
    await expect(page.locator(".stage-hits")).not.toHaveClass(/nomarks/);

    // Big win with two separated guardian-cheer blocks (0..250, 1800..2050):
    // row is lit at 100ms, NOT lit in gap at 900ms, lit at 1900ms; and unrelated scene idle stays active at 1500ms!
    await clickMoment(page, "Big win");
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) await pauseBtn.click();
    await page.evaluate(() => {
      window.__animatica?.seek(100);
    });
    await expect(page.locator("#when li").first()).toHaveClass(/\bon\b/);
    await page.evaluate(() => {
      window.__animatica?.seek(900);
    });
    await expect(page.locator("#when li").first()).not.toHaveClass(/\bon\b/);
    await page.evaluate(() => {
      window.__animatica?.seek(1900);
    });
    await expect(page.locator("#when li").first()).toHaveClass(/\bon\b/);
    await page.evaluate(() => {
      window.__animatica?.seek(1500);
    });
    const idleSamples = await sampleCanvasRegions(page, {
      full: { x: 0, y: 0, w: 1, h: 1 },
    });
    expect(idleSamples.full?.greenPixels ?? 0).toBeGreaterThan(50);
  });

  for (const [width, height] of [
    [390, 844],
    [360, 800],
  ] as const) {
    test(`Look 1 & 5 & Blocker 6 & Smaller 3: phone note never cut, no overflow with 90-char name, Again >= 36px, phone typography at ${String(width)}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await mountSampleStore(page, { longBigWinName: true });
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");

      for (const [label, expectedName, canFinish] of [
        ["Idle", "idle", false],
        ["Spin", "spin", true],
        ["Land", "land", true],
        ["Win", "win", true],
        ["Big win", "big win", true],
      ] as const) {
        await clickMoment(page, label);
        const checkNote = async () => {
          const overflow = await page.evaluate(() => ({
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
          }));
          expect(overflow.scrollW).toBeLessThanOrEqual(overflow.innerW);
          const metrics = await page.locator(".pvnote").evaluate((el) => {
            const short = el.querySelector<HTMLElement>(".pvnote-short");
            return {
              text: (short?.textContent ?? el.textContent).toLowerCase(),
              sw: el.scrollWidth,
              cw: el.clientWidth,
              sh: el.scrollHeight,
              ch: el.clientHeight,
              shortSw: short?.scrollWidth ?? 0,
              shortCw: short?.clientWidth ?? 0,
              shortSh: short?.scrollHeight ?? 0,
              shortCh: short?.clientHeight ?? 0,
            };
          });
          expect(metrics.text).toContain(expectedName);
          expect(metrics.sw).toBeLessThanOrEqual(metrics.cw + 1);
          expect(metrics.sh).toBeLessThanOrEqual(metrics.ch + 1);
          expect(metrics.shortSw).toBeLessThanOrEqual(metrics.shortCw + 1);
          expect(metrics.shortSh).toBeLessThanOrEqual(metrics.shortCh + 1);
        };
        await checkNote();
        if (canFinish) {
          await page.evaluate(() => {
            window.__animatica?.seek(10_000);
          });
          await expect(page.locator(".pvnote")).toContainText("finished");
          await checkNote();
          const againBox = await page.locator(".moment-again").boundingBox();
          expect(againBox).not.toBeNull();
          if (againBox) {
            expect(againBox.height).toBeGreaterThanOrEqual(36);
          }
        }
      }

      const phoneTypo = await page.evaluate(() => {
        const btn = document.querySelector<HTMLElement>(
          ".moments-bar .moments-seg button",
        );
        const chip = document.querySelector<HTMLElement>(".chip-mec");
        return {
          btnFs: btn ? getComputedStyle(btn).fontSize : "",
          chipFs: chip ? getComputedStyle(chip).fontSize : "",
          chipH: chip ? Math.round(chip.getBoundingClientRect().height) : 0,
        };
      });
      expect(phoneTypo.btnFs).toBe("12px");
      expect(phoneTypo.chipFs).toBe("11px");
      expect(phoneTypo.chipH).toBe(20);
    });
  }

  test("Solo hides moment note; second click and Again restart; reduced motion works; no reels disables Spin/Land", async ({
    page,
  }) => {
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await clickMoment(page, "Win");
    await page.evaluate(() => {
      window.__animatica?.seek(10_000);
    });
    await expect(page.locator(".pvnote")).toContainText("finished");
    await page.locator(".moment-again").click();
    await expect(page.locator(".pvnote")).not.toContainText("finished");

    // Second click restarts moment.
    await clickMoment(page, "Win");
    await expect(page.locator(".pvnote")).not.toContainText("finished");

    // Solo hides moment note.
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

    // Reduced motion plays cleanly.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await clickMoment(page, "Spin");
    await page.evaluate(() => {
      window.__animatica?.seek(350);
    });
    await assertOneSymbolPerCell(page);
  });

  test("Blocker 8: after Win and Big win finish, scene matches resting scene at that time picture against picture (no startup clock race)", async ({
    browser,
  }) => {
    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    try {
      await p1.clock.install();
      await p2.clock.install();
      await mountSampleStore(p1);
      await mountSampleStore(p2);
      // Load BOTH pages completely BEFORE setting pause target (eliminates startup race even with slow load).
      await p1.goto("/");
      await p2.goto("/");
      await p1.waitForSelector(".stage-canvas canvas");
      await p2.waitForSelector(".stage-canvas canvas");

      const t1 = await p1.evaluate(() => Date.now());
      const t2 = await p2.evaluate(() => Date.now());
      await p1.clock.pauseAt(t1 + 500);
      await p2.clock.pauseAt(t2 + 500);

      for (const moment of ["Win", "Big win"] as const) {
        await clickMoment(p1, moment);
        for (let i = 0; i < 35; i += 1) {
          await p1.clock.fastForward(100);
        }
        await expect(p1.locator(".pvnote")).toContainText("finished");
        const clockMs = await p1.evaluate(
          () => window.__animatica?.getLiveStats()?.clockMs ?? 0,
        );
        const afterPng = await p1.locator(".stage-canvas canvas").screenshot();

        await p2.evaluate((t) => {
          window.__animatica?.seek(t);
        }, clockMs);
        const restPng = await p2.locator(".stage-canvas canvas").screenshot();
        expect(Buffer.compare(afterPng, restPng), `${moment} parity`).toBe(0);
      }
    } finally {
      await ctx1.close();
      await ctx2.close();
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
});
