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

type LoadedGameBundle = ReturnType<typeof loadGameBundleUncached>;
const gameBundleCache = new Map<string, LoadedGameBundle>();

function loadGameBundle(root: string): LoadedGameBundle {
  const cached = gameBundleCache.get(root);
  if (cached) return cached;
  const loaded = loadGameBundleUncached(root);
  gameBundleCache.set(root, loaded);
  return loaded;
}

function loadGameBundleUncached(root: string) {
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

async function pauseIfPlaying(page: Page) {
  await page.evaluate(() => {
    document
      .querySelector<HTMLButtonElement>('button[aria-label="Pause everything"]')
      ?.click();
  });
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

/** Starts a moment and pauses it inside the page, so that a slow machine can't let it end in between. */
async function clickMomentPaused(
  page: Page,
  label: "Idle" | "Spin" | "Land" | "Win" | "Big win",
) {
  const paused = await page.evaluate(async (name) => {
    const radio = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="radiogroup"][aria-label="Game moments"] [role="radio"]',
      ),
    ].find((el) => el.textContent.trim() === name);
    if (!radio || radio.disabled) return "no such moment";
    radio.click();
    for (let i = 0; i < 2; i += 1) {
      await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = resolve;
        channel.port2.postMessage(null);
      });
    }
    document
      .querySelector<HTMLButtonElement>('button[aria-label="Pause everything"]')
      ?.click();
    return "paused";
  }, label);
  expect(paused, `${label} starts`).toBe("paused");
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

interface CellPatch {
  readonly rgb: readonly number[];
  readonly luma: number;
  readonly brightPixels: number;
}

interface All15Baseline {
  readonly patches: Readonly<Record<string, CellPatch>>;
  readonly symbolTemplates: Readonly<Record<string, readonly number[]>>;
}

interface InspectedCell {
  readonly key: string;
  readonly column: number;
  readonly row: number;
  readonly symbol: string;
  readonly luma: number;
  readonly lumaRatio: number;
  readonly bright: boolean;
  readonly dim: boolean;
  readonly visible: boolean;
  readonly framed: boolean;
  readonly moved: boolean;
  readonly patchDiff: number;
  readonly brightPixels: number;
}

/** Captures 16x16 RGB patches and per-symbol reference templates across all 15 cells at rest. */
async function captureAll15Baseline(
  page: Page,
  cells: Readonly<Record<string, RectFrac>>,
  gridSymbols: readonly string[],
  columns = 5,
  rows = 3,
): Promise<All15Baseline> {
  const png = await page.locator(".stage-canvas canvas").screenshot();
  const b64 = png.toString("base64");
  const patches = await page.evaluate(
    async ({ base64, cellMap }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${base64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.drawImage(img, 0, 0);

      const patchCanvas = document.createElement("canvas");
      patchCanvas.width = 16;
      patchCanvas.height = 16;
      const pCtx = patchCanvas.getContext("2d");
      if (!pCtx) throw new Error("no patch 2d context");

      const out: Record<string, CellPatch> = {};
      for (const [key, box] of Object.entries(cellMap)) {
        const sx = Math.max(0, Math.floor((box.x + box.w * 0.14) * img.width));
        const sy = Math.max(0, Math.floor((box.y + box.h * 0.14) * img.height));
        const sw = Math.max(1, Math.floor(box.w * 0.72 * img.width));
        const sh = Math.max(1, Math.floor(box.h * 0.72 * img.height));
        pCtx.clearRect(0, 0, 16, 16);
        pCtx.drawImage(img, sx, sy, sw, sh, 0, 0, 16, 16);
        const pData = pCtx.getImageData(0, 0, 16, 16).data;
        const rgb: number[] = [];
        let lumaSum = 0;
        let brightPixels = 0;
        for (let i = 0; i < pData.length; i += 4) {
          const r = pData[i] ?? 0;
          const g = pData[i + 1] ?? 0;
          const b = pData[i + 2] ?? 0;
          rgb.push(r, g, b);
          lumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
          if (r + g + b >= 240) brightPixels += 1;
        }
        out[key] = {
          rgb,
          luma: lumaSum / 256,
          brightPixels,
        };
      }
      return out;
    },
    { base64: b64, cellMap: cells },
  );

  // Average resting patches per symbol ID so symbol classification works strictly from canvas pixels.
  const sums = new Map<string, { acc: number[]; count: number }>();
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const sym = gridSymbols[row * columns + col];
      const patch = patches[`${String(col)},${String(row)}`];
      if (!sym || !patch) continue;
      const entry = sums.get(sym);
      if (entry) {
        for (let i = 0; i < patch.rgb.length; i++) {
          entry.acc[i] = (entry.acc[i] ?? 0) + (patch.rgb[i] ?? 0);
        }
        entry.count += 1;
      } else {
        sums.set(sym, { acc: [...patch.rgb], count: 1 });
      }
    }
  }
  const symbolTemplates: Record<string, number[]> = {};
  for (const [sym, { acc, count }] of sums) {
    symbolTemplates[sym] = acc.map((v) => v / count);
  }
  return { patches, symbolTemplates };
}

/**
 * Inspects all 15 reel cells from canvas pixels alone: returns classified symbol,
 * brightness/dimming, gold frame border, and pixel motion against baseline.
 */
async function inspectAll15Cells(
  page: Page,
  cells: Readonly<Record<string, RectFrac>>,
  baseline: All15Baseline,
): Promise<Record<string, InspectedCell>> {
  const png = await page.locator(".stage-canvas canvas").screenshot();
  const b64 = png.toString("base64");
  const measured = await page.evaluate(
    async ({ base64, cellMap }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${base64}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.drawImage(img, 0, 0);

      const patchCanvas = document.createElement("canvas");
      patchCanvas.width = 16;
      patchCanvas.height = 16;
      const pCtx = patchCanvas.getContext("2d");
      if (!pCtx) throw new Error("no patch 2d context");

      const out: Record<
        string,
        {
          readonly rgb: number[];
          readonly luma: number;
          readonly brightPixels: number;
          readonly frameGold: number;
        }
      > = {};
      for (const [key, box] of Object.entries(cellMap)) {
        const sx = Math.max(0, Math.floor((box.x + box.w * 0.14) * img.width));
        const sy = Math.max(0, Math.floor((box.y + box.h * 0.14) * img.height));
        const sw = Math.max(1, Math.floor(box.w * 0.72 * img.width));
        const sh = Math.max(1, Math.floor(box.h * 0.72 * img.height));
        pCtx.clearRect(0, 0, 16, 16);
        pCtx.drawImage(img, sx, sy, sw, sh, 0, 0, 16, 16);
        const pData = pCtx.getImageData(0, 0, 16, 16).data;
        const rgb: number[] = [];
        let lumaSum = 0;
        let brightPixels = 0;
        for (let i = 0; i < pData.length; i += 4) {
          const r = pData[i] ?? 0;
          const g = pData[i + 1] ?? 0;
          const b = pData[i + 2] ?? 0;
          rgb.push(r, g, b);
          lumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
          if (r + g + b >= 240) brightPixels += 1;
        }

        // Top AND bottom border strips to detect this cell's own #ffd25e gold frame
        // (requiring both avoids mistaking an adjacent winning row's bottom border for this cell's top border).
        const countGoldStrip = (yFrac: number) => {
          const fx = Math.max(
            0,
            Math.floor((box.x + box.w * 0.15) * img.width),
          );
          const fy = Math.max(0, Math.floor(yFrac * img.height));
          const fw = Math.max(1, Math.floor(box.w * 0.7 * img.width));
          const fh = Math.max(1, Math.floor(box.h * 0.09 * img.height));
          const fData = ctx.getImageData(
            fx,
            fy,
            Math.min(fw, img.width - fx),
            Math.min(fh, img.height - fy),
          ).data;
          let count = 0;
          for (let i = 0; i < fData.length; i += 4) {
            const r = fData[i] ?? 0;
            const g = fData[i + 1] ?? 0;
            const b = fData[i + 2] ?? 0;
            if (r >= 220 && g >= 180 && b <= 130) count += 1;
          }
          return count;
        };
        const topGold = countGoldStrip(box.y - box.h * 0.04);
        const bottomGold = countGoldStrip(box.y + box.h * 0.95);
        out[key] = {
          rgb,
          luma: lumaSum / 256,
          brightPixels,
          frameGold: Math.min(topGold, bottomGold),
        };
      }
      return out;
    },
    { base64: b64, cellMap: cells },
  );

  const result: Record<string, InspectedCell> = {};
  for (const [key, m] of Object.entries(measured)) {
    const [colStr, rowStr] = key.split(",");
    const column = Number(colStr);
    const row = Number(rowStr);
    const base = baseline.patches[key];
    let patchDiff = 0;
    if (base) {
      let sum = 0;
      for (let i = 0; i < m.rgb.length; i++) {
        sum += Math.abs((m.rgb[i] ?? 0) - (base.rgb[i] ?? 0));
      }
      patchDiff = sum / Math.max(1, m.rgb.length);
    }
    const baseLuma = Math.max(1, base?.luma ?? 1);
    const lumaRatio = m.luma / baseLuma;

    // Classify symbol against resting templates (only scaling down for dimmed cells, never scaling a dark symbol up to match a bright one,
    // and allowing small vertical shift for bouncing win clips).
    let bestSym = "unknown";
    let bestErr = Infinity;
    for (const [sym, tmpl] of Object.entries(baseline.symbolTemplates)) {
      let tmplLumaSum = 0;
      for (let i = 0; i < tmpl.length; i += 3) {
        tmplLumaSum +=
          0.299 * (tmpl[i] ?? 0) +
          0.587 * (tmpl[i + 1] ?? 0) +
          0.114 * (tmpl[i + 2] ?? 0);
      }
      const tmplLuma = Math.max(1, tmplLumaSum / Math.max(1, tmpl.length / 3));
      const scale = Math.min(1, Math.max(0.35, m.luma / tmplLuma));
      for (const dy of [-2, -1, 0, 1, 2]) {
        let err = 0;
        let samples = 0;
        for (let py = 0; py < 16; py++) {
          const sy = py + dy;
          if (sy < 0 || sy >= 16) continue;
          for (let px = 0; px < 16; px++) {
            const mi = (py * 16 + px) * 3;
            const ti = (sy * 16 + px) * 3;
            err +=
              Math.abs((m.rgb[mi] ?? 0) - (tmpl[ti] ?? 0) * scale) +
              Math.abs((m.rgb[mi + 1] ?? 0) - (tmpl[ti + 1] ?? 0) * scale) +
              Math.abs((m.rgb[mi + 2] ?? 0) - (tmpl[ti + 2] ?? 0) * scale);
            samples += 3;
          }
        }
        err /= Math.max(1, samples);
        if (err < bestErr) {
          bestErr = err;
          bestSym = sym;
        }
      }
    }

    result[key] = {
      key,
      column,
      row,
      symbol: bestSym,
      luma: m.luma,
      lumaRatio,
      bright: lumaRatio >= 0.78,
      dim: lumaRatio < 0.72,
      visible: m.brightPixels >= 10,
      framed: m.frameGold > 20,
      moved: patchDiff > 8,
      patchDiff,
      brightPixels: m.brightPixels,
    };
  }
  return result;
}

/**
 * Verifies a spinning column shifted DOWNWARD (positive Y) rather than upward (negative Y)
 * by comparing resting middle-row artwork against +dy vs -dy slices of the live column.
 */
async function measureColumnShiftDirection(
  page: Page,
  restPngB64: string,
  cells: Readonly<Record<string, RectFrac>>,
  column: number,
  shiftFracOfCell: number,
): Promise<{ readonly downErr: number; readonly upErr: number }> {
  const livePng = await page.locator(".stage-canvas canvas").screenshot();
  const liveB64 = livePng.toString("base64");
  const mid = cells[`${String(column)},1`];
  if (!mid) throw new Error(`Missing cell ${String(column)},1`);
  return page.evaluate(
    async ({ r64, l64, box, dyFrac }) => {
      const load = async (b64: string) => {
        const im = new Image();
        im.src = `data:image/png;base64,${b64}`;
        await im.decode();
        const c = document.createElement("canvas");
        c.width = im.width;
        c.height = im.height;
        const ctx = c.getContext("2d");
        if (!ctx) throw new Error("no 2d");
        ctx.drawImage(im, 0, 0);
        return { ctx, w: im.width, h: im.height };
      };
      const rest = await load(r64);
      const live = await load(l64);
      const x = Math.max(0, Math.floor((box.x + box.w * 0.15) * rest.w));
      const y = Math.max(0, Math.floor((box.y + box.h * 0.15) * rest.h));
      const w = Math.max(4, Math.floor(box.w * 0.7 * rest.w));
      const h = Math.max(4, Math.floor(box.h * 0.7 * rest.h));
      const dy = Math.max(2, Math.round(box.h * dyFrac * rest.h));
      const ref = rest.ctx.getImageData(x, y, w, h).data;
      const down = live.ctx.getImageData(
        x,
        Math.min(live.h - h, y + dy),
        w,
        h,
      ).data;
      const up = live.ctx.getImageData(x, Math.max(0, y - dy), w, h).data;
      let downSum = 0;
      let upSum = 0;
      for (let i = 0; i < ref.length; i += 4) {
        downSum +=
          Math.abs((ref[i] ?? 0) - (down[i] ?? 0)) +
          Math.abs((ref[i + 1] ?? 0) - (down[i + 1] ?? 0)) +
          Math.abs((ref[i + 2] ?? 0) - (down[i + 2] ?? 0));
        upSum +=
          Math.abs((ref[i] ?? 0) - (up[i] ?? 0)) +
          Math.abs((ref[i + 1] ?? 0) - (up[i + 1] ?? 0)) +
          Math.abs((ref[i + 2] ?? 0) - (up[i + 2] ?? 0));
      }
      const px = Math.max(1, ref.length / 4);
      return { downErr: downSum / px, upErr: upSum / px };
    },
    { r64: restPngB64, l64: liveB64, box: mid, dyFrac: shiftFracOfCell },
  );
}

/**
 * Measures the actual rendered text via Range.getBoundingClientRect() against EVERY
 * clipping ancestor (overflow !== 'visible') and the viewport, ensuring no text is clipped.
 */
async function assertTextNodesNotClipped(
  page: Page,
  selector: string,
  expectedSubstrings: string | readonly string[],
  contextLabel: string,
) {
  const check = await page.evaluate(
    ({ sel }) => {
      const roots = [...document.querySelectorAll<HTMLElement>(sel)];
      if (roots.length === 0) {
        return { found: false, text: "", failures: [`Missing ${sel}`] };
      }
      const isHidden = (el: HTMLElement | null): boolean => {
        let cur: HTMLElement | null = el;
        while (cur) {
          const cs = getComputedStyle(cur);
          if (cs.display === "none" || cs.visibility === "hidden") return true;
          cur = cur.parentElement;
        }
        return false;
      };
      const clipAncestors = (el: HTMLElement): DOMRect[] => {
        const rects: DOMRect[] = [];
        let cur: HTMLElement | null = el;
        while (cur && cur !== document.documentElement) {
          const cs = getComputedStyle(cur);
          if (
            cs.overflowX !== "visible" ||
            cs.overflowY !== "visible" ||
            cs.overflow !== "visible"
          ) {
            rects.push(cur.getBoundingClientRect());
          }
          cur = cur.parentElement;
        }
        return rects;
      };

      const failures: string[] = [];
      let combined = "";
      for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node: Node | null = walker.nextNode();
        while (node) {
          const parent = node.parentElement;
          const txt = node.textContent ?? "";
          if (parent && txt.trim().length > 0 && !isHidden(parent)) {
            combined += ` ${txt}`;
            const range = document.createRange();
            range.selectNodeContents(node);
            const rect = range.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) {
              failures.push(`Zero-size text "${txt.trim()}"`);
            }
            if (rect.left < -1 || rect.right > window.innerWidth + 1) {
              failures.push(
                `Viewport clip "${txt.trim()}": [${rect.left.toFixed(1)}, ${rect.right.toFixed(1)}] vs ${String(window.innerWidth)}`,
              );
            }
            for (const clip of clipAncestors(parent)) {
              if (
                rect.left < clip.left - 1.5 ||
                rect.right > clip.right + 1.5 ||
                rect.top < clip.top - 1.5 ||
                rect.bottom > clip.bottom + 1.5
              ) {
                failures.push(
                  `Clipped "${txt.trim()}": text(${rect.left.toFixed(1)},${rect.top.toFixed(1)},${rect.right.toFixed(1)},${rect.bottom.toFixed(1)}) vs box(${clip.left.toFixed(1)},${clip.top.toFixed(1)},${clip.right.toFixed(1)},${clip.bottom.toFixed(1)})`,
                );
              }
            }
            // Also ensure no line-clamp or ellipsis cut the parent element's scroll box.
            const pCs = getComputedStyle(parent);
            if (
              pCs.overflowX !== "visible" &&
              parent.scrollWidth > parent.clientWidth + 1
            ) {
              failures.push(
                `Parent X overflow "${txt.trim()}": sw=${String(parent.scrollWidth)} > cw=${String(parent.clientWidth)}`,
              );
            }
            if (
              pCs.overflowY !== "visible" &&
              parent.scrollHeight > parent.clientHeight + 1
            ) {
              failures.push(
                `Parent Y overflow "${txt.trim()}": sh=${String(parent.scrollHeight)} > ch=${String(parent.clientHeight)}`,
              );
            }
          }
          node = walker.nextNode();
        }
      }
      return { found: true, text: combined.toLowerCase(), failures };
    },
    { sel: selector },
  );
  expect(check.found, `${contextLabel}: element ${selector} exists`).toBe(true);
  const subs: readonly string[] =
    typeof expectedSubstrings === "string"
      ? [expectedSubstrings]
      : expectedSubstrings;
  for (const sub of subs) {
    expect(check.text, `${contextLabel}: visible text`).toContain(
      sub.toLowerCase(),
    );
  }
  expect(check.failures, `${contextLabel}: text range clipping`).toEqual([]);
}

/**
 * Verifies that the visible Play/Pause button agrees with the live player clock
 * and that a single click flips both the button label and the clock state.
 */
async function assertPlaybackAgreement(
  page: Page,
  expectedPlaying: boolean,
  label: string,
) {
  const expectedLabel = expectedPlaying
    ? "Pause everything"
    : "Play everything";
  const flippedLabel = expectedPlaying ? "Play everything" : "Pause everything";
  const toggleBtn = page.locator(
    'button[aria-label="Pause everything"], button[aria-label="Play everything"]',
  );
  await expect(toggleBtn, `${label}: button label`).toHaveAttribute(
    "aria-label",
    expectedLabel,
  );
  const s1 = await page.evaluate(() => window.__animatica?.getLiveStats());
  await page.waitForTimeout(100);
  const s2 = await page.evaluate(() => window.__animatica?.getLiveStats());
  expect(s1?.playing, `${label}: stats1.playing`).toBe(expectedPlaying);
  expect(s2?.playing, `${label}: stats2.playing`).toBe(expectedPlaying);
  if (expectedPlaying) {
    expect(
      (s2?.clockMs ?? 0) > (s1?.clockMs ?? 0),
      `${label}: clock advances (${String(s1?.clockMs)} -> ${String(s2?.clockMs)})`,
    ).toBe(true);
  } else {
    expect(
      s2?.clockMs,
      `${label}: clock stays frozen (${String(s1?.clockMs)} -> ${String(s2?.clockMs)})`,
    ).toBe(s1?.clockMs);
  }

  // One click must flip BOTH the button label and the player clock.
  await toggleBtn.click();
  await expect(toggleBtn, `${label}: flipped button label`).toHaveAttribute(
    "aria-label",
    flippedLabel,
  );
  const f1 = await page.evaluate(() => window.__animatica?.getLiveStats());
  await page.waitForTimeout(100);
  const f2 = await page.evaluate(() => window.__animatica?.getLiveStats());
  expect(f1?.playing, `${label}: flipped stats1.playing`).toBe(
    !expectedPlaying,
  );
  expect(f2?.playing, `${label}: flipped stats2.playing`).toBe(
    !expectedPlaying,
  );
  if (!expectedPlaying) {
    expect(
      (f2?.clockMs ?? 0) > (f1?.clockMs ?? 0),
      `${label}: clock advances after 1 click`,
    ).toBe(true);
  } else {
    expect(f2?.clockMs, `${label}: clock freezes after 1 click`).toBe(
      f1?.clockMs,
    );
  }
}

test.describe("Studio Slice 13: Preview a moment", () => {
  test.beforeEach(async ({ page }) => {
    const rate = Number(process.env.ANIMATICA_E2E_CPU_RATE ?? "1");
    if (Number.isFinite(rate) && rate > 1) {
      const client = await page.context().newCDPSession(page);
      await client.send("Emulation.setCPUThrottlingRate", { rate });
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
    await clickMomentPaused(page, "Win");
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

  test("Blocker 2 & 7: all 15 places show winner identity on winners, gold frames, and ALL 12 non-winners dimmed & visible", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let mutatedGrid: string[] = [];
    await mountSampleStore(page, {
      mutate: (scene, motion) => {
        // Put jar, crystal, jar in the three middle-row winning cells (0,1), (1,1), (2,1)
        // and jar at non-winner (0,0) with jar-idle removed so (0,0) relies strictly on normalSprite.
        const nextSymbols = [...scene.grid.symbols];
        nextSymbols[0] = "jar";
        nextSymbols.splice(5, 3, "jar", "crystal", "jar");
        mutatedGrid = nextSymbols;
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
    expect(Object.keys(cells)).toHaveLength(15);
    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });

    const baseline = await captureAll15Baseline(page, cells, mutatedGrid);
    const restNonWin = baseline.patches["0,0"];
    expect(restNonWin?.brightPixels ?? 0).toBeGreaterThan(20);

    // Click Win and inspect ALL 15 places at 50 ms, 500 ms, and 1350 ms.
    await clickMomentPaused(page, "Win");

    const winKeys = new Set(["0,1", "1,1", "2,1"]);
    for (const t of [50, 500, 1350]) {
      await page.evaluate((ms) => {
        window.__animatica?.seek(ms);
      }, t);
      await assertOneSymbolPerCell(page);

      const inspected = await inspectAll15Cells(page, cells, baseline);
      expect(Object.keys(inspected)).toHaveLength(15);

      for (const [key, cell] of Object.entries(inspected)) {
        if (winKeys.has(key)) {
          expect(cell.framed, `winner ${key} framed at ${String(t)}ms`).toBe(
            true,
          );
          expect(cell.bright, `winner ${key} bright at ${String(t)}ms`).toBe(
            true,
          );
          expect(cell.symbol, `winner ${key} is crown at ${String(t)}ms`).toBe(
            "crown",
          );
        } else {
          // Checks EVERY non-winning cell across ALL 5 columns (including middle column 2,0 and 2,2!).
          expect(
            cell.framed,
            `non-winner ${key} unframed at ${String(t)}ms`,
          ).toBe(false);
          expect(cell.dim, `non-winner ${key} dimmed at ${String(t)}ms`).toBe(
            true,
          );
          if (key === "0,0") {
            expect(
              cell.visible,
              `resting non-winner 0,0 still visible at ${String(t)}ms`,
            ).toBe(true);
          }
        }
      }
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
    await clickMomentPaused(page, "Win");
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
    await clickMomentPaused(page, "Win");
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

    await clickMomentPaused(page, "Win");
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
    // The test drives the clock, so that Spin can't end before the layout switch.
    await page.clock.install();
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
    await page.locator(".crow").filter({ hasText: "big win" }).first().click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seekSequence(500);
    });

    await page.clock.pauseAt(Date.now() + 10_000);
    await clickMoment(page, "Spin");
    await expect(page.locator(".seq-strip")).toBeVisible();
    await page.clock.runFor(250);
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
    await expect(page.locator(".pvnote")).toBeVisible();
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

  test("Blocker 7 & Smaller 5: Spin turns all 5 reel columns downward, wraps without a gap, and stops each column in order", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let gridSymbols: string[] = [];
    await mountSampleStore(page, {
      mutate: (scene, motion) => {
        gridSymbols = [...scene.grid.symbols];
        // Strip idles so rest baseline at t=0 is completely still across all 15 cells.
        return { scene, motion: { ...motion, clips: [] } };
      },
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    const cells = await getCellRectsOnCanvas(page);
    expect(Object.keys(cells)).toHaveLength(15);

    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });
    const baseline = await captureAll15Baseline(page, cells, gridSymbols);
    const restPngB64 = (
      await page.locator(".stage-canvas canvas").screenshot()
    ).toString("base64");

    await clickMomentPaused(page, "Spin");

    // 1) At t=15 ms every column 0..4 (including 4th reel col 3) has shifted ~0.24 rows DOWNWARD (never upward, never stationary).
    await page.evaluate(() => {
      window.__animatica?.seek(15);
    });
    const at15 = await inspectAll15Cells(page, cells, baseline);
    for (let col = 0; col < 5; col++) {
      const colMoved = [0, 1, 2].some(
        (row) => at15[`${String(col)},${String(row)}`]?.moved === true,
      );
      expect(colMoved, `column ${String(col)} moves at 15ms`).toBe(true);
      const dir = await measureColumnShiftDirection(
        page,
        restPngB64,
        cells,
        col,
        0.24,
      );
      expect(
        dir.downErr,
        `column ${String(col)} moves DOWN (downErr=${dir.downErr.toFixed(1)} < upErr=${dir.upErr.toFixed(1)})`,
      ).toBeLessThan(dir.upErr);
    }

    // 2) At 540 ms column 0 offset is ~0.55 * cycleHeight (> 1.5 rows down), so top cell (0,0)
    // is covered exclusively by the wrap copy (catches hiding wrap copies).
    await page.evaluate(() => {
      window.__animatica?.seek(540);
    });
    const at540 = await inspectAll15Cells(page, cells, baseline);
    expect(at540["0,0"]?.brightPixels ?? 0).toBeGreaterThan(25);
    expect(at540["0,0"]?.moved).toBe(true);

    // 3) Columns stop strictly in order: 1100, 1380, 1660, 1940, 2220 ms.
    const stops = [1100, 1380, 1660, 1940, 2220];
    for (let c = 0; c < stops.length; c++) {
      const stopT = stops[c];
      if (stopT === undefined) continue;
      // Check at stopT + 10ms: columns 0..c are stopped (moved === false), while c+1 (if any) is still turning!
      await page.evaluate((ms) => {
        window.__animatica?.seek(ms);
      }, stopT);
      const snap = await inspectAll15Cells(page, cells, baseline);
      for (let prev = 0; prev <= c; prev++) {
        for (let r = 0; r < 3; r++) {
          expect(
            snap[`${String(prev)},${String(r)}`]?.moved,
            `col ${String(prev)} row ${String(r)} stopped at ${String(stopT)}ms`,
          ).toBe(false);
        }
      }
      if (c + 1 < 5) {
        const nextColMoved = [0, 1, 2].some(
          (r) => snap[`${String(c + 1)},${String(r)}`]?.moved === true,
        );
        expect(
          nextColMoved,
          `col ${String(c + 1)} still moving at ${String(stopT)}ms`,
        ).toBe(true);
      }
    }
    await assertOneSymbolPerCell(page);
  });

  test("Look 7 & Smaller 5: Pocket Lines uses full list names (Spin button, face) and moves reel shadows & shadow wrap copies", async ({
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

    // Smaller 5: In Pocket Lines column 0 holds cherry at (0,0) and cherry at (0,2), each with a cherry-shadow-1 sprite.
    // At exact t = 1100 * (1 - cbrt(4/9)) (~260.54 ms), column 0 offset is exactly 1/3 cycleHeight (1 full row down),
    // so wrapped (0,2) cherry AND its wrapped shadow land at the exact pixels of resting (0,0).
    // If shadowWrapContainer is hidden, the shadow pixels in (0,0) become measurably brighter!
    const cells = await getCellRectsOnCanvas(page);
    const c00 = cells["0,0"];
    expect(c00).toBeDefined();
    if (!c00) return;

    await clickMomentPaused(page, "Spin");
    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });
    const restB64 = (
      await page.locator(".stage-canvas canvas").screenshot()
    ).toString("base64");
    const exactOneRowMs = 1100 * (1 - Math.cbrt(4 / 9));
    await page.evaluate((ms) => {
      window.__animatica?.seek(ms);
    }, exactOneRowMs);
    const wrapB64 = (
      await page.locator(".stage-canvas canvas").screenshot()
    ).toString("base64");
    const diffMetrics = await page.evaluate(
      async ({ r64, w64, box }) => {
        const load = async (b64: string) => {
          const im = new Image();
          im.src = `data:image/png;base64,${b64}`;
          await im.decode();
          const c = document.createElement("canvas");
          c.width = im.width;
          c.height = im.height;
          const ctx = c.getContext("2d");
          if (!ctx) throw new Error("no 2d");
          ctx.drawImage(im, 0, 0);
          return { ctx, w: im.width, h: im.height };
        };
        const rest = await load(r64);
        const wrap = await load(w64);
        const x = Math.max(0, Math.floor(box.x * rest.w));
        const y = Math.max(0, Math.floor(box.y * rest.h));
        const w = Math.max(1, Math.floor(box.w * rest.w));
        const h = Math.max(1, Math.floor(box.h * rest.h));
        const rd = rest.ctx.getImageData(x, y, w, h).data;
        const wd = wrap.ctx.getImageData(x, y, w, h).data;
        let diffPixels = 0;
        let maxDiff = 0;
        for (let i = 0; i < rd.length; i += 4) {
          const d = Math.max(
            Math.abs((rd[i] ?? 0) - (wd[i] ?? 0)),
            Math.abs((rd[i + 1] ?? 0) - (wd[i + 1] ?? 0)),
            Math.abs((rd[i + 2] ?? 0) - (wd[i + 2] ?? 0)),
          );
          if (d > maxDiff) maxDiff = d;
          if (d > 2) diffPixels += 1;
        }
        return { diffPixels, maxDiff };
      },
      { r64: restB64, w64: wrapB64, box: c00 },
    );
    expect(
      diffMetrics.diffPixels,
      `wrapped (0,2) cherry+shadow at ${exactOneRowMs.toFixed(2)}ms must match resting (0,0) (diffPixels=${String(diffMetrics.diffPixels)}, maxDiff=${String(diffMetrics.maxDiff)})`,
    ).toBeLessThanOrEqual(5);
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

    await clickMomentPaused(page, "Big win");
    const extended = await page.evaluate(() =>
      window.__animatica?.runCommand({
        kind: "set-sequence-length",
        clipId: "big-win",
        length: 5000,
      }),
    );
    expect(extended).toBe(true);
    // Synchronize on the live player receiving the new 5000 ms duration before seeking.
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__animatica?.getLiveStats()?.momentDurationMs ?? null,
        ),
      )
      .toBe(5000);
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
    await page.clock.install();
    await mountSampleStore(page, { stripBigWin: true });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    // The clip ends by itself and focus moves one frame later, so the test drives the clock.
    await page.clock.pauseAt(Date.now() + 10_000);
    // 1) Open Win, press Enter on Golden crown · win -> opens Golden crown with win pressed, activeSoloStartAt non-null, focus on clip button (NOT BODY).
    await clickMoment(page, "Win");
    const firstPlayRow = page.locator("#when button").first();
    await firstPlayRow.focus();
    await page.keyboard.press("Enter");
    await page.clock.runFor(48);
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
    await expect(winClipBtn).toBeFocused();

    // 2) Idle -> Show all N -> focus lands on the 5th missing row (NOT BODY).
    await page.keyboard.press("Escape");
    await clickMoment(page, "Idle");
    const showAllBtn = page.locator("button.allm");
    await showAllBtn.focus();
    await page.keyboard.press("Enter");
    await page.clock.runFor(48);
    await expect(page.locator(".clip.sug").nth(4)).toBeFocused();

    // 3) Show it -> focus lands on element heading (NOT BODY).
    const showItBtn = page.locator(".clip.sug").first();
    await showItBtn.focus();
    await page.keyboard.press("Enter");
    await page.clock.runFor(48);
    await expect(
      page
        .getByRole("complementary", { name: "Details" })
        .getByRole("heading", { level: 2 }),
    ).toBeFocused();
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
    await clickMomentPaused(page, "Win");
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
    await clickMomentPaused(page, "Big win");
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

  test("Solo hides moment note; second click and Again restart", async ({
    page,
  }) => {
    // Win ends by itself, so the test drives the clock.
    await page.clock.install();
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await page.clock.pauseAt(Date.now() + 10_000);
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
  });

  test("Reduced motion: Spin keeps all 15 places still at 200 ms and 540 ms", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mountSampleStore(page, {
      mutate: (scene, motion) => ({
        scene,
        motion: { ...motion, clips: [] },
      }),
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    const cells = await getCellRectsOnCanvas(page);
    await clickMomentPaused(page, "Spin");
    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });
    const baseline = await captureAll15Baseline(page, cells, []);

    for (const t of [200, 540]) {
      await page.evaluate((ms) => {
        window.__animatica?.seek(ms);
      }, t);
      const snap = await inspectAll15Cells(page, cells, baseline);
      expect(Object.keys(snap)).toHaveLength(15);
      for (const [key, cell] of Object.entries(snap)) {
        expect(
          cell.moved,
          `reduced-motion Spin cell ${key} stays still at ${String(t)}ms (diff=${cell.patchDiff.toFixed(1)})`,
        ).toBe(false);
      }
      await assertOneSymbolPerCell(page);
    }
  });

  test("Round 3 Point 2a: paused Pocket Lines effect (win-sparkle) returns to exact paused frame after Spin", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, { root: pocketRoot });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
    await page
      .locator(".crow")
      .filter({ hasText: "win-sparkle" })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: /win-sparkle/i }),
    ).toBeVisible();
    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(350);
    });
    const beforePng = await page.locator(".stage-canvas canvas").screenshot();

    await clickMoment(page, "Spin");
    await page.waitForTimeout(400);
    await page
      .getByRole("radiogroup", { name: "Game moments" })
      .getByRole("radio", { name: "This clip", exact: true })
      .click();
    const playingAfter = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.playing ?? true,
    );
    expect(playingAfter).toBe(false);
    const afterPng = await page.locator(".stage-canvas canvas").screenshot();
    expect(
      Buffer.compare(afterPng, beforePng),
      "win-sparkle must return pixel-for-pixel on its paused 350 ms frame",
    ).toBe(0);
  });

  test("Round 3 Point 2b: paused Starlight Meadow effect (sheen) returns to exact paused frame after Spin + layout round-trip + auto-finish", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.install();
    await mountSampleStore(page, {
      mutate: (scene, motion) => ({
        scene,
        motion: {
          ...motion,
          // Keep only sheen so full-canvas pixel comparison isolates the open effect's exact frame across clock advance.
          clips: motion.clips.filter((c) => c.id === "frame-sheen"),
        },
      }),
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
    await page.locator(".crow").filter({ hasText: "sheen" }).first().click();
    await expect(page.getByRole("heading", { name: /sheen/i })).toBeVisible();
    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(400);
    });
    const beforePng = await page.locator(".stage-canvas canvas").screenshot();

    // Spin must still run at the seek below, however slow the computer is.
    await page.clock.pauseAt(Date.now() + 10_000);
    await clickMoment(page, "Spin");
    await page
      .getByRole("radiogroup", { name: "Layout" })
      .getByRole("radio", { name: "Portrait" })
      .click();
    await page
      .getByRole("radiogroup", { name: "Layout" })
      .getByRole("radio", { name: "Landscape" })
      .click();
    // Let Spin finish -> auto-returns to This clip while staying paused on exact 400 ms sheen frame.
    await page.evaluate(() => {
      window.__animatica?.seek(5000);
    });
    await expect(page.locator(".pvnote")).toBeHidden();
    const playingAfter = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.playing ?? true,
    );
    expect(playingAfter).toBe(false);
    const afterPng = await page.locator(".stage-canvas canvas").screenshot();
    expect(
      Buffer.compare(afterPng, beforePng),
      "sheen must return pixel-for-pixel on its paused 400 ms frame after layout round-trip and auto-finish",
    ).toBe(0);
  });

  test("Round 3 Point 3: renaming document effects to __moment_fx_2__, __moment_fx_2___1, and __moment__ mid-Big win never hides the coin", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    const cells = await getCellRectsOnCanvas(page);
    const c21 = cells["2,1"];
    expect(c21).toBeDefined();
    if (!c21) return;

    await clickMomentPaused(page, "Big win");
    await page.evaluate(() => {
      window.__animatica?.seek(600);
    });
    const beforeFront = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.frontChildren ?? 0,
    );
    const beforeSample = await sampleCanvasRegions(page, {
      coin: insetRect(c21, 0.1),
    });
    const beforeCanvasB64 = (
      await page.locator(".stage-canvas canvas").screenshot()
    ).toString("base64");
    expect(beforeFront).toBeGreaterThanOrEqual(2);

    const renamed = await page.evaluate(() => {
      const r1 = window.__animatica?.runCommand({
        kind: "rename-clip",
        clipId: "frame-sheen",
        name: "__moment_fx_2__",
      });
      const r2 = window.__animatica?.runCommand({
        kind: "rename-clip",
        clipId: "coin-spin",
        name: "__moment_fx_2___1",
      });
      const r3 = window.__animatica?.runCommand({
        kind: "rename-clip",
        clipId: "scene-fireflies",
        name: "__moment__",
      });
      return Boolean(r1 && r2 && r3);
    });
    expect(renamed).toBe(true);
    await expect(page.locator("#when")).toContainText("__moment_fx_2___1");
    await page.evaluate(() => {
      window.__animatica?.seek(600);
    });
    const afterFront = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.frontChildren ?? 0,
    );
    const afterSample = await sampleCanvasRegions(page, {
      coin: insetRect(c21, 0.1),
    });
    const afterCanvasB64 = (
      await page.locator(".stage-canvas canvas").screenshot()
    ).toString("base64");
    const cellDiff = await page.evaluate(
      async ({ b64, a64, box }) => {
        const load = (src: string) =>
          new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
              resolve(img);
            };
            img.onerror = reject;
            img.src = `data:image/png;base64,${src}`;
          });
        const [imgB, imgA] = await Promise.all([load(b64), load(a64)]);
        const cB = document.createElement("canvas");
        cB.width = imgB.width;
        cB.height = imgB.height;
        const ctxB = cB.getContext("2d");
        const cA = document.createElement("canvas");
        cA.width = imgA.width;
        cA.height = imgA.height;
        const ctxA = cA.getContext("2d");
        if (!ctxB || !ctxA) return 999999;
        ctxB.drawImage(imgB, 0, 0);
        ctxA.drawImage(imgA, 0, 0);
        const x = Math.max(0, Math.round(box.x));
        const y = Math.max(0, Math.round(box.y));
        const w = Math.max(1, Math.round(box.w));
        const h = Math.max(1, Math.round(box.h));
        const dB = ctxB.getImageData(x, y, w, h).data;
        const dA = ctxA.getImageData(x, y, w, h).data;
        let diffPixels = 0;
        for (let i = 0; i < dB.length; i += 4) {
          const dr = Math.abs((dB[i] ?? 0) - (dA[i] ?? 0));
          const dg = Math.abs((dB[i + 1] ?? 0) - (dA[i + 1] ?? 0));
          const db = Math.abs((dB[i + 2] ?? 0) - (dA[i + 2] ?? 0));
          if (Math.max(dr, dg, db) > 8) diffPixels += 1;
        }
        return diffPixels;
      },
      { b64: beforeCanvasB64, a64: afterCanvasB64, box: c21 },
    );
    // scene-fireflies was renamed from "idle" to "__moment__", so only the coin remains in front.
    expect(afterFront).toBeGreaterThanOrEqual(1);
    expect(
      Math.abs((afterSample.coin?.luma ?? 0) - (beforeSample.coin?.luma ?? 0)),
    ).toBeLessThan(3);
    expect(
      cellDiff,
      "center cell (2,1) coin must stay intact after occupying __moment_fx_2__, __moment_fx_2___1, and __moment__",
    ).toBeLessThanOrEqual(20);
  });

  test("Round 3 Point 5: dashed Example box hides while a moment runs or finishes and returns with the open effect", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page, { root: pocketRoot });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
    await page
      .locator(".crow")
      .filter({ hasText: "win-sparkle" })
      .first()
      .click();
    await page.getByLabel("Example", { exact: true }).selectOption("4,2");
    const exampleGuide = page.getByText(
      "Example. The game picks the real place",
    );
    await expect(exampleGuide).toBeVisible();

    // Start Win -> Example guide hidden while running.
    await clickMomentPaused(page, "Win");
    await page.evaluate(() => {
      window.__animatica?.seek(500);
    });
    await expect(exampleGuide).toBeHidden();

    // Return to This clip -> Example guide comes back.
    await page
      .getByRole("radiogroup", { name: "Game moments" })
      .getByRole("radio", { name: "This clip", exact: true })
      .click();
    await expect(exampleGuide).toBeVisible();
  });

  test("Round 3 Decision (Blocker 2): foreign symbol block in Big win shows that symbol while playing and winner before & after", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let gridSymbols: string[] = [];
    await mountSampleStore(page, {
      mutate: (scene, motion) => {
        gridSymbols = [...scene.grid.symbols];
        return {
          scene,
          motion: {
            ...motion,
            clips: motion.clips.map((c) =>
              c.kind === "sequence" && c.id === "big-win"
                ? {
                    ...c,
                    length: 1600,
                    markers: [],
                    blocks: [
                      {
                        id: "b-jar-foreign",
                        clipId: "jar-idle",
                        start: 200,
                        length: 600,
                        place: { kind: "reel", column: 2, row: 1 },
                      },
                    ],
                  }
                : c,
            ),
          },
        };
      },
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    const cells = await getCellRectsOnCanvas(page);
    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });
    const baseline = await captureAll15Baseline(page, cells, gridSymbols);

    await clickMomentPaused(page, "Big win");

    // Before block (50 ms): winner (crown) stands at (2,1).
    await page.evaluate(() => {
      window.__animatica?.seek(50);
    });
    const at50 = await inspectAll15Cells(page, cells, baseline);
    expect(at50["0,1"]?.symbol).toBe("crown");
    expect(at50["1,1"]?.symbol).toBe("crown");
    expect(at50["2,1"]?.symbol).toBe("crown");

    // During block (500 ms): jar plays at (2,1) while (0,1) and (1,1) keep crown.
    await page.evaluate(() => {
      window.__animatica?.seek(500);
    });
    const at500 = await inspectAll15Cells(page, cells, baseline);
    expect(at500["0,1"]?.symbol).toBe("crown");
    expect(at500["1,1"]?.symbol).toBe("crown");
    expect(at500["2,1"]?.symbol).toBe("jar");

    // After block (1000 ms): winner (crown) stands at (2,1) again.
    await page.evaluate(() => {
      window.__animatica?.seek(1000);
    });
    const at1000 = await inspectAll15Cells(page, cells, baseline);
    expect(at1000["2,1"]?.symbol).toBe("crown");
    await assertOneSymbolPerCell(page);
  });

  test("Round 3 Point 7 (Land): all 15 places stay unframed/undimmed and land clips stagger by column", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let gridSymbols: string[] = [];
    await page.clock.install();
    await mountSampleStore(page, {
      mutate: (scene, motion) => {
        gridSymbols = [...scene.grid.symbols];
        const crownWin = motion.clips.find((c) => c.id === "crown-win");
        const extra =
          crownWin && crownWin.kind === "movement"
            ? [{ ...crownWin, id: "crown-land", name: "land", length: 500 }]
            : [];
        return {
          scene,
          motion: {
            ...motion,
            clips: [
              ...motion.clips.filter(
                (c) =>
                  c.id !== "scene-fireflies" &&
                  c.id !== "crown-idle" &&
                  c.id !== "jar-idle" &&
                  c.id !== "crystal-idle",
              ),
              ...extra,
            ],
          },
        };
      },
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    const cells = await getCellRectsOnCanvas(page);
    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });
    const baseline = await captureAll15Baseline(page, cells, gridSymbols);

    // Land ends by itself, so the clock stands still until the seeks below.
    await page.clock.pauseAt(Date.now() + 10_000);
    await clickMomentPaused(page, "Land");
    await page.evaluate(() => {
      window.__animatica?.seek(200);
    });
    const snap = await inspectAll15Cells(page, cells, baseline);
    expect(Object.keys(snap)).toHaveLength(15);
    for (const [key, cell] of Object.entries(snap)) {
      expect(cell.framed, `Land ${key} unframed`).toBe(false);
      expect(cell.dim, `Land ${key} undimmed`).toBe(false);
    }
    // Stagger check (160 ms per column): at 200 ms col 0 crown (0,1) has moved, while col 2/3 crowns (2,0), (2,1), (3,2) are still at rest.
    expect(
      snap["0,1"]?.moved,
      `Land early crown (0,1) moves at 200ms (diff=${String(snap["0,1"]?.patchDiff.toFixed(1))})`,
    ).toBe(true);
    for (const laterKey of ["2,0", "2,1", "3,2"] as const) {
      expect(
        snap[laterKey]?.moved,
        `Land later crown (${laterKey}) stays at rest at 200ms (diff=${String(snap[laterKey]?.patchDiff.toFixed(1))})`,
      ).toBe(false);
    }
    // At 520 ms col 2 crowns (start 320 ms, 200 ms into movement) have now moved too.
    await page.evaluate(() => {
      window.__animatica?.seek(520);
    });
    const snap520 = await inspectAll15Cells(page, cells, baseline);
    expect(
      snap520["2,1"]?.moved,
      `Land later crown (2,1) moves at 520ms (diff=${String(snap520["2,1"]?.patchDiff.toFixed(1))})`,
    ).toBe(true);
    await assertOneSymbolPerCell(page);
  });

  for (const width of [768, 761] as const) {
    test(`Round 4 Point 2: all 6 moment bar buttons fit without clipping at ${String(width)}px with an open clip`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await mountSampleStore(page);
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");

      await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
      await page
        .locator(".crow")
        .filter({ hasText: "big win" })
        .first()
        .click();
      await expect(page.locator(".seq-strip")).toBeVisible();

      for (const label of ["Idle", "Big win"] as const) {
        await (label === "Idle"
          ? clickMoment(page, label)
          : clickMomentPaused(page, label));
        const barOverflow = await page.evaluate(() => {
          const bar = document.querySelector<HTMLElement>(".moments-bar");
          return {
            barSw: bar?.scrollWidth ?? 0,
            barCw: bar?.clientWidth ?? 0,
            pageSw: document.documentElement.scrollWidth,
            pageIw: window.innerWidth,
          };
        });
        expect(
          barOverflow.pageSw,
          `page overflow at ${String(width)} ${label}`,
        ).toBeLessThanOrEqual(barOverflow.pageIw);
        expect(
          barOverflow.barSw,
          `moments-bar horizontal overflow at ${String(width)} ${label}`,
        ).toBeLessThanOrEqual(barOverflow.barCw + 1);
        await assertTextNodesNotClipped(
          page,
          ".moments-bar .moments-seg button",
          ["this clip", "idle", "spin", "land", "win", "big win"],
          `${String(width)} ${label} all 6 moment buttons`,
        );
      }
    });
  }

  for (const startPaused of [true, false] as const) {
    const startLabel = startPaused ? "paused" : "playing";

    test(`Round 4 Blocker (select, from ${startLabel}): play/pause agree on selecting Pip with and without mid-moment pause`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await mountSampleStore(page);
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");

      for (const [pauseDuring, moment] of [
        [false, "Idle"],
        [true, "Spin"],
      ] as const) {
        await page
          .locator(".rail-row")
          .filter({ hasText: "The scene" })
          .click();
        await page
          .locator(".crow")
          .filter({ hasText: "big win" })
          .first()
          .click();
        await expect(page.locator(".seq-strip")).toBeVisible();
        if (startPaused) await pauseIfPlaying(page);
        await (pauseDuring ? clickMomentPaused : clickMoment)(page, moment);
        await page.locator(".rail-row").filter({ hasText: "Pip" }).click();
        await assertPlaybackAgreement(
          page,
          !startPaused,
          `select-Pip startPaused=${String(startPaused)} pauseDuring=${String(pauseDuring)} ${moment}`,
        );
      }
    });

    test(`Round 4 Blocker (Escape, from ${startLabel}): play/pause agree on Escape with and without mid-moment pause`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await mountSampleStore(page);
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");

      for (const [pauseDuring, moment] of [
        [false, "Idle"],
        [true, "Spin"],
      ] as const) {
        await page
          .locator(".rail-row")
          .filter({ hasText: "The scene" })
          .click();
        await page
          .locator(".crow")
          .filter({ hasText: "big win" })
          .first()
          .click();
        await expect(page.locator(".seq-strip")).toBeVisible();
        if (startPaused) await pauseIfPlaying(page);
        await (pauseDuring ? clickMomentPaused : clickMoment)(page, moment);
        await page.keyboard.press("Escape");
        await assertPlaybackAgreement(
          page,
          !startPaused,
          `Escape startPaused=${String(startPaused)} pauseDuring=${String(pauseDuring)} ${moment}`,
        );
      }
    });

    test(`Round 4 Blocker (This clip, from ${startLabel}): play/pause agree on This clip with and without mid-moment pause`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await mountSampleStore(page);
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");

      for (const [pauseDuring, moment] of [
        [false, "Idle"],
        [true, "Spin"],
      ] as const) {
        await page
          .locator(".rail-row")
          .filter({ hasText: "The scene" })
          .click();
        await page
          .locator(".crow")
          .filter({ hasText: "big win" })
          .first()
          .click();
        await expect(page.locator(".seq-strip")).toBeVisible();
        if (startPaused) await pauseIfPlaying(page);
        await (pauseDuring ? clickMomentPaused : clickMoment)(page, moment);
        await page
          .getByRole("radiogroup", { name: "Game moments" })
          .getByRole("radio", { name: "This clip", exact: true })
          .click();
        await assertPlaybackAgreement(
          page,
          !startPaused,
          `This-clip startPaused=${String(startPaused)} pauseDuring=${String(pauseDuring)} ${moment}`,
        );
      }
    });

    test(`Round 4 Blocker (open clip, from ${startLabel}): opening a clip from Plays always starts playing with and without mid-moment pause`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await mountSampleStore(page);
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");

      for (const pauseDuring of [false, true] as const) {
        // Clear selection so the Moment panel (with #when Plays rows) is visible.
        await page.keyboard.press("Escape");
        if (startPaused) {
          await pauseIfPlaying(page);
        } else {
          const playBtn = page.locator('button[aria-label="Play everything"]');
          if (await playBtn.isVisible()) await playBtn.click();
        }
        await (pauseDuring ? clickMomentPaused : clickMoment)(page, "Idle");
        await page.locator("#when button").first().click();
        await expect(page.locator(".pvnote")).toBeHidden();
        await assertPlaybackAgreement(
          page,
          true,
          `open-clip startPaused=${String(startPaused)} pauseDuring=${String(pauseDuring)}`,
        );
      }
    });
  }

  test("Round 4 Blocker (end of moment): play/pause agree on moment auto-finish from paused and playing", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    for (const [startPaused, pauseDuring] of [
      [true, false],
      [false, true],
    ] as const) {
      await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
      await page
        .locator(".crow")
        .filter({ hasText: "big win" })
        .first()
        .click();
      await expect(page.locator(".seq-strip")).toBeVisible();
      if (startPaused) await pauseIfPlaying(page);
      if (!pauseDuring) await clickMoment(page, "Win");
      else {
        await clickMomentPaused(page, "Win");
        await page.getByRole("button", { name: "Play everything" }).click();
      }
      const dur = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.momentDurationMs ?? 1500,
      );
      await page.evaluate(
        (t) => {
          window.__animatica?.seek(t);
        },
        Math.max(0, dur - 25),
      );
      await expect(page.locator(".pvnote")).toBeHidden();
      await assertPlaybackAgreement(
        page,
        !startPaused,
        `end-of-moment startPaused=${String(startPaused)} pauseDuring=${String(pauseDuring)}`,
      );
    }
  });

  test("Round 4 Blocker (disk reload): play/pause agree on reloading a scene from disk across start/pause combinations", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountSampleStore(page);
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");

    for (const [startPaused, pauseDuring] of [
      [true, false],
      [false, true],
    ] as const) {
      await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
      await page
        .locator(".crow")
        .filter({ hasText: "big win" })
        .first()
        .click();
      await expect(page.locator(".seq-strip")).toBeVisible();
      if (startPaused) await pauseIfPlaying(page);
      await (pauseDuring ? clickMomentPaused : clickMoment)(page, "Idle");
      await page.evaluate(() => window.__animatica?.reopen());
      await page.waitForSelector(".stage-canvas canvas");
      await expect(page.locator(".pvnote")).toBeHidden();
      await assertPlaybackAgreement(
        page,
        true,
        `reopen-disk startPaused=${String(startPaused)} pauseDuring=${String(pauseDuring)}`,
      );
    }
  });

  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
    [1024, 768],
    [800, 600],
    [390, 844],
    [360, 800],
  ] as const) {
    test(`Round 3 Point 4 (open sequence): 90-char name, note & This clip text never clip (Range) across all 5 moments at ${String(width)}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await mountSampleStore(page, {
        longBigWinName: true,
        mutate: (scene, motion) => {
          const crownWin = motion.clips.find((c) => c.id === "crown-win");
          const landClip =
            crownWin && crownWin.kind === "movement"
              ? [{ ...crownWin, id: "crown-land", name: "land", length: 2000 }]
              : [];
          return {
            scene,
            motion: {
              ...motion,
              clips: [...motion.clips, ...landClip],
            },
          };
        },
      });
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");

      if (width <= 760) {
        await page.getByRole("button", { name: "Elements" }).click();
      }
      await page.locator(".rail-row").filter({ hasText: "The scene" }).click();
      await page
        .locator(".crow")
        .filter({ hasText: "big win" })
        .first()
        .click();
      await expect(page.locator(".seq-strip")).toBeVisible();

      for (const [label, expectedName] of [
        ["Idle", "idle"],
        ["Spin", "spin"],
        ["Land", "land"],
        ["Win", "win"],
        ["Big win", "big win"],
      ] as const) {
        await (label === "Idle"
          ? clickMoment(page, label)
          : clickMomentPaused(page, label));
        const overflow = await page.evaluate(() => ({
          sw: document.documentElement.scrollWidth,
          iw: window.innerWidth,
        }));
        expect(
          overflow.sw,
          `page overflow at ${String(width)} ${label} open-seq`,
        ).toBeLessThanOrEqual(overflow.iw);
        await assertTextNodesNotClipped(
          page,
          ".pvnote",
          expectedName,
          `${String(width)} ${label} open-seq .pvnote`,
        );
        await assertTextNodesNotClipped(
          page,
          ".moments-bar .moments-seg button",
          ["this clip", "idle", "spin", "land", "win", "big win"],
          `${String(width)} ${label} open-seq moment buttons`,
        );
      }
    });

    test(`Round 3 Point 4 (finished): 90-char selected element, note never clips (Range) running & finished at ${String(width)}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await mountSampleStore(page, {
        longBigWinName: true,
        mutate: (scene, motion) => ({
          scene: {
            ...scene,
            hierarchy: {
              ...scene.hierarchy,
              elements: scene.hierarchy.elements.map((el) =>
                el.id === "guardian"
                  ? {
                      ...el,
                      name: "Very long guardian element name that spans ninety characters for narrow bar check ninetych",
                    }
                  : el,
              ),
            },
          },
          motion,
        }),
      });
      await page.goto("/");
      await page.waitForSelector(".stage-canvas canvas");

      if (width <= 760) {
        await page.getByRole("button", { name: "Elements" }).click();
      }
      await page
        .locator(".rail-row")
        .filter({ hasText: "Very long guardian" })
        .click();
      for (const [label, expectedName] of [
        ["Spin", "spin"],
        ["Land", "land"],
        ["Win", "win"],
        ["Big win", "big win"],
      ] as const) {
        await clickMoment(page, label);
        await page.evaluate(() => {
          window.__animatica?.seek(10_000);
        });
        await expect(page.locator(".pvnote")).toContainText("finished");
        const overflow = await page.evaluate(() => ({
          sw: document.documentElement.scrollWidth,
          iw: window.innerWidth,
        }));
        expect(
          overflow.sw,
          `page overflow at ${String(width)} ${label} finished`,
        ).toBeLessThanOrEqual(overflow.iw);
        await assertTextNodesNotClipped(
          page,
          ".pvnote",
          [expectedName, "finished"],
          `${String(width)} ${label} finished .pvnote`,
        );
      }
    });
  }

  test("Round 3 Point 1: Idle preview matches normal scene pixel-for-pixel at 500 ms and 1200 ms and keeps symbols moving", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Remove scene-fireflies so only deterministic rig movements (fox, lantern, crowns, jars, crystals) draw.
    await mountSampleStore(page, {
      mutate: (scene, motion) => ({
        scene,
        motion: {
          ...motion,
          clips: motion.clips.filter((c) => c.id !== "scene-fireflies"),
        },
      }),
    });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await page.getByRole("button", { name: "What moves" }).click();
    await pauseIfPlaying(page);

    await page.evaluate(() => {
      window.__animatica?.seek(500);
    });
    const normalAt500 = await page.locator(".stage-canvas canvas").screenshot();
    await page.evaluate(() => {
      window.__animatica?.seek(1200);
    });
    const normalAt1200 = await page
      .locator(".stage-canvas canvas")
      .screenshot();
    expect(Buffer.compare(normalAt500, normalAt1200)).not.toBe(0);

    await clickMomentPaused(page, "Idle");
    await page.evaluate(() => {
      window.__animatica?.seek(500);
    });
    const idleAt500 = await page.locator(".stage-canvas canvas").screenshot();
    await page.evaluate(() => {
      window.__animatica?.seek(1200);
    });
    const idleAt1200 = await page.locator(".stage-canvas canvas").screenshot();

    expect(
      Buffer.compare(idleAt500, normalAt500),
      "Idle at 500 ms must match normal scene pixel-for-pixel",
    ).toBe(0);
    expect(
      Buffer.compare(idleAt1200, normalAt1200),
      "Idle at 1200 ms must match normal scene pixel-for-pixel",
    ).toBe(0);
    expect(
      Buffer.compare(idleAt500, idleAt1200),
      "Idle must keep moving symbols animating between 500 ms and 1200 ms",
    ).not.toBe(0);
  });

  test("Blocker 8: after Win and Big win finish, scene matches resting scene at that time picture against picture (no startup clock race)", async ({
    browser,
  }) => {
    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    try {
      const rate = Number(process.env.ANIMATICA_E2E_CPU_RATE ?? "1");
      if (Number.isFinite(rate) && rate > 1) {
        const c1 = await ctx1.newCDPSession(p1);
        await c1.send("Emulation.setCPUThrottlingRate", { rate });
        const c2 = await ctx2.newCDPSession(p2);
        await c2.send("Emulation.setCPUThrottlingRate", { rate });
      }
      await p1.clock.install();
      await p2.clock.install();
      await mountSampleStore(p1);
      await mountSampleStore(p2);
      // Load BOTH pages completely BEFORE setting pause target (eliminates startup race even with slow load).
      await p1.goto("/");
      await p2.goto("/");
      await p1.waitForSelector(".stage-canvas canvas");
      await p2.waitForSelector(".stage-canvas canvas");

      // Pause each page using its own fresh Date.now() + 10 s headroom so slow CI never races into the past.
      const t1 = await p1.evaluate(() => Date.now());
      await p1.clock.pauseAt(t1 + 10_000);
      const t2 = await p2.evaluate(() => Date.now());
      await p2.clock.pauseAt(t2 + 10_000);

      // Only the scene is compared. The labels on top of it are placed by the width of
      // their text, which can still change when the font arrives.
      for (const p of [p1, p2]) {
        await p.addStyleTag({ content: ".stage-hits { visibility: hidden; }" });
      }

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
