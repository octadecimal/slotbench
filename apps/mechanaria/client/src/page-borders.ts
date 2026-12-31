import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import type { Scene, SceneLayout } from "mechanaria-engine-frontend/scene";

export const BORDERS_CSS = `
html.ds-has-borders{background:#0b0f14}
body.game.ds-has-borders{background:transparent;position:relative;z-index:0}
#ds-bg{position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;overflow:hidden;background:#0b0f14}
.ds-bg-layer{position:absolute;inset:0;width:100%;height:100%;display:block;object-fit:fill;opacity:0;visibility:hidden;z-index:1;transition:opacity 600ms ease-in-out,visibility 0s linear 600ms}
.ds-bg-layer[data-look="normal"]{opacity:1;visibility:visible;z-index:0;transition:none}
.ds-bg-layer.ds-bg-active{opacity:1;visibility:visible;transition:opacity 600ms ease-in-out,visibility 0s}
@media (prefers-reduced-motion:reduce){.ds-bg-layer{transition:none}}
`;

const NORMAL_LOOK = "";
const MAX_BORDER_DPR = 1.5;
const MAX_CACHED_SIZES = 8;
const ADDRESS_BAR_TOLERANCE_PX = 120;
const MAX_INITIAL_BAKE_TRIES = 6;

interface BackgroundSource {
  readonly imageId: string;
  readonly tint: string;
}

interface CachedBorderSet {
  readonly layout: "landscape" | "portrait";
  readonly bw: number;
  readonly bh: number;
  readonly urls: ReadonlyMap<string, string>;
}

export interface PageBorders {
  /** Updates which scene look's pre-baked border layer is shown (crossfades smoothly). */
  readonly setLook: (look: string | null | undefined) => void;
  /** Marks whether a round is running so uncached resizes defer baking until idle. */
  readonly setRoundActive: (active: boolean) => void;
  /** Re-bakes borders if viewport size, layout, or DPR changed. */
  readonly resize: () => Promise<void>;
  /** Stops listeners and releases all object URLs and decoded bitmaps. */
  readonly stop: () => void;
}

function findBackground(layout: SceneLayout): BackgroundSource | undefined {
  for (const element of layout.elements) {
    if (element.kind === "background" && element.image) {
      return { imageId: element.image.id, tint: element.image.tint };
    }
  }
  const sprite = layout.elementSprites.get("game-background");
  return sprite ? { imageId: sprite.imageId, tint: sprite.tint } : undefined;
}

function injectBordersStyle(page: Document) {
  if (page.getElementById("ds-bg-style")) return;
  const style = page.createElement("style");
  style.id = "ds-bg-style";
  style.textContent = BORDERS_CSS;
  page.head.append(style);
}

/**
 * Draws blurred darker borders from the scene's own background image behind the canvas.
 * Baked once per size, layout, and look at density <= 1.5, never during a round. Look
 * transitions smoothly crossfade pre-baked layers via opacity with zero per-frame blur.
 */
export async function startPageBorders({
  page,
  scene,
  assets,
  signal: outerSignal,
}: {
  readonly page: Document;
  readonly scene: Scene;
  readonly assets: Assets;
  readonly signal?: AbortSignal;
}): Promise<PageBorders> {
  injectBordersStyle(page);
  page.documentElement.classList.add("ds-has-borders");
  page.body.classList.add("ds-has-borders");

  const win = page.defaultView;
  const container = page.createElement("div");
  container.id = "ds-bg";
  container.setAttribute("aria-hidden", "true");
  page.body.insertBefore(container, page.body.firstChild);

  const listening = new AbortController();
  const { signal } = listening;
  const bitmaps = new Map<string, ImageBitmap>();
  const cache = new Map<string, CachedBorderSet>();
  let bakeToken = 0;
  let stopped = false;

  const revokeSet = (urls: ReadonlyMap<string, string>) => {
    const seen = new Set<string>();
    for (const url of urls.values()) {
      if (url.startsWith("blob:") && !seen.has(url)) {
        seen.add(url);
        URL.revokeObjectURL(url);
      }
    }
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    bakeToken += 1;
    listening.abort();
    outerSignal?.removeEventListener("abort", stop);
    for (const entry of cache.values()) revokeSet(entry.urls);
    cache.clear();
    for (const bitmap of bitmaps.values()) bitmap.close();
    bitmaps.clear();
    container.remove();
    page.documentElement.classList.remove("ds-has-borders");
    page.body.classList.remove("ds-has-borders");
  };

  // Register cleanup before any step that can fail so listeners and DOM never leak.
  if (outerSignal) {
    if (outerSignal.aborted) {
      stop();
    } else {
      outerSignal.addEventListener("abort", stop, { once: true });
    }
  }

  let bitmapsReady = false;
  let activeApply: Promise<void> | undefined;
  let activeLook = NORMAL_LOOK;
  let lastAppliedKey = "";
  let lastAppliedW = 0;
  let lastAppliedH = 0;
  let lastAppliedLayout: "landscape" | "portrait" | undefined;
  let roundActive = false;
  let pendingBake = false;
  const layers = new Map<string, HTMLImageElement>();

  let bakeAllLooks!: () => Promise<void>;

  try {
    // Allocate scratch canvases once during load so resize/turns create zero canvases.
    const bakeCanvas = page.createElement("canvas");
    const bakeCtx = bakeCanvas.getContext("2d");
    if (!bakeCtx) throw new Error("Could not create 2D context for borders.");
    const stepACanvas = page.createElement("canvas");
    const stepACtx = stepACanvas.getContext("2d");
    const stepBCanvas = page.createElement("canvas");
    const stepBCtx = stepBCanvas.getContext("2d", { willReadFrequently: true });
    const tintCanvas = page.createElement("canvas");
    const tintCtx = tintCanvas.getContext("2d");

    const lookLayouts = new Map<
      string,
      { readonly landscape: SceneLayout; readonly portrait: SceneLayout }
    >();
    lookLayouts.set(NORMAL_LOOK, {
      landscape: scene,
      portrait: scene.portrait ?? scene,
    });
    for (const [id, entry] of scene.looks ?? []) {
      lookLayouts.set(id, {
        landscape: entry.landscape,
        portrait: entry.portrait ?? entry.landscape,
      });
    }

    const currentViewport = () => ({
      vw: Math.max(1, win?.innerWidth || page.documentElement.clientWidth || 1),
      vh: Math.max(
        1,
        win?.innerHeight || page.documentElement.clientHeight || 1,
      ),
      dpr: win?.devicePixelRatio || 1,
    });

    // Register listeners before any async load/bake work so a turn while loading is never missed.
    const onResize = () => {
      if (stopped || !bitmapsReady) return;
      void bakeAllLooks();
    };
    win?.addEventListener("resize", onResize, { signal });
    win?.addEventListener("orientationchange", onResize, { signal });
    page.addEventListener("fullscreenchange", onResize, { signal });

    // Decode each distinct background image once so resizing never re-decodes bytes.
    const neededIds = new Set<string>();
    for (const pair of lookLayouts.values()) {
      const landBg = findBackground(pair.landscape);
      const portBg = findBackground(pair.portrait);
      if (landBg) neededIds.add(landBg.imageId);
      if (portBg) neededIds.add(portBg.imageId);
    }
    await Promise.all(
      [...neededIds].map(async (imageId) => {
        const bytes = assets.image(imageId);
        const bitmap = await createImageBitmap(new Blob([bytes]));
        if (stopped) {
          bitmap.close();
          return;
        }
        bitmaps.set(imageId, bitmap);
      }),
    );
    bitmapsReady = true;

    for (const lookId of lookLayouts.keys()) {
      const img = page.createElement("img");
      img.className =
        lookId === NORMAL_LOOK ? "ds-bg-layer ds-bg-active" : "ds-bg-layer";
      img.alt = "";
      img.dataset["look"] = lookId || "normal";
      container.append(img);
      layers.set(lookId, img);
    }

    /**
     * Separable [1, 2, 1]/4 blur + 1.15x saturation in-place on a tiny RGBA buffer so
     * borders blur identically on every browser (including Safari without ctx.filter).
     */
    const blurAndSaturateSmall = (
      ctx: CanvasRenderingContext2D,
      w: number,
      h: number,
    ) => {
      const image = ctx.getImageData(0, 0, w, h);
      const src = image.data;
      const tmp = new Uint8ClampedArray(src.length);

      for (let pass = 0; pass < 4; pass += 1) {
        // Horizontal [1, 2, 1] / 4
        for (let y = 0; y < h; y += 1) {
          const row = y * w;
          for (let x = 0; x < w; x += 1) {
            const x0 = x > 0 ? x - 1 : 0;
            const x2 = x + 1 < w ? x + 1 : w - 1;
            const i0 = (row + x0) * 4;
            const i1 = (row + x) * 4;
            const i2 = (row + x2) * 4;
            tmp[i1] = (src[i0]! + (src[i1]! << 1) + src[i2]! + 2) >> 2;
            tmp[i1 + 1] =
              (src[i0 + 1]! + (src[i1 + 1]! << 1) + src[i2 + 1]! + 2) >> 2;
            tmp[i1 + 2] =
              (src[i0 + 2]! + (src[i1 + 2]! << 1) + src[i2 + 2]! + 2) >> 2;
            tmp[i1 + 3] = 255;
          }
        }
        // Vertical [1, 2, 1] / 4
        for (let y = 0; y < h; y += 1) {
          const y0 = y > 0 ? y - 1 : 0;
          const y2 = y + 1 < h ? y + 1 : h - 1;
          const r0 = y0 * w;
          const r1 = y * w;
          const r2 = y2 * w;
          for (let x = 0; x < w; x += 1) {
            const i0 = (r0 + x) * 4;
            const i1 = (r1 + x) * 4;
            const i2 = (r2 + x) * 4;
            src[i1] = (tmp[i0]! + (tmp[i1]! << 1) + tmp[i2]! + 2) >> 2;
            src[i1 + 1] =
              (tmp[i0 + 1]! + (tmp[i1 + 1]! << 1) + tmp[i2 + 1]! + 2) >> 2;
            src[i1 + 2] =
              (tmp[i0 + 2]! + (tmp[i1 + 2]! << 1) + tmp[i2 + 2]! + 2) >> 2;
            src[i1 + 3] = 255;
          }
        }
      }

      // Match the demo's subtle 1.15x saturation boost before darkening.
      for (let i = 0; i < src.length; i += 4) {
        const r = src[i]!;
        const g = src[i + 1]!;
        const b = src[i + 2]!;
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        src[i] = Math.round(luma + (r - luma) * 1.15);
        src[i + 1] = Math.round(luma + (g - luma) * 1.15);
        src[i + 2] = Math.round(luma + (b - luma) * 1.15);
      }
      ctx.putImageData(image, 0, 0);
    };

    const bakeOne = async (
      bitmap: ImageBitmap,
      tint: string,
      bw: number,
      bh: number,
    ): Promise<string> => {
      const iw = bitmap.width;
      const ih = bitmap.height;
      let source: CanvasImageSource = bitmap;
      if (tint.toLowerCase() !== "#ffffff" && tintCtx) {
        tintCanvas.width = iw;
        tintCanvas.height = ih;
        tintCtx.globalCompositeOperation = "source-over";
        tintCtx.clearRect(0, 0, iw, ih);
        tintCtx.drawImage(bitmap, 0, 0);
        tintCtx.globalCompositeOperation = "multiply";
        tintCtx.fillStyle = tint;
        tintCtx.fillRect(0, 0, iw, ih);
        tintCtx.globalCompositeOperation = "destination-in";
        tintCtx.drawImage(bitmap, 0, 0);
        tintCtx.globalCompositeOperation = "source-over";
        source = tintCanvas;
      }

      bakeCanvas.width = bw;
      bakeCanvas.height = bh;

      if (stepACtx && stepBCtx) {
        // Multi-step downscale -> small separable blur -> multi-step upscale -> plain dark fill.
        const q1w = Math.max(48, Math.round(bw / 4));
        const q1h = Math.max(48, Math.round(bh / 4));
        const sw = Math.max(18, Math.round(bw / 14));
        const sh = Math.max(18, Math.round(bh / 14));

        const scale = Math.max(q1w / iw, q1h / ih) * 1.14;
        const dw = iw * scale;
        const dh = ih * scale;
        const dx = (q1w - dw) * 0.5;
        const dy = (q1h - dh) * 0.5;

        stepACanvas.width = q1w;
        stepACanvas.height = q1h;
        stepACtx.imageSmoothingEnabled = true;
        stepACtx.fillStyle = "#0b0f14";
        stepACtx.fillRect(0, 0, q1w, q1h);
        stepACtx.drawImage(source, dx, dy, dw, dh);

        stepBCanvas.width = sw;
        stepBCanvas.height = sh;
        stepBCtx.imageSmoothingEnabled = true;
        stepBCtx.drawImage(stepACanvas, 0, 0, sw, sh);
        blurAndSaturateSmall(stepBCtx, sw, sh);

        // Step back up smoothly in two stages so edges stay soft with zero blockiness.
        stepACtx.drawImage(stepBCanvas, 0, 0, q1w, q1h);
        bakeCtx.imageSmoothingEnabled = true;
        bakeCtx.drawImage(stepACanvas, 0, 0, bw, bh);
      } else {
        const scale = Math.max(bw / iw, bh / ih) * 1.14;
        const dw = iw * scale;
        const dh = ih * scale;
        bakeCtx.fillStyle = "#0b0f14";
        bakeCtx.fillRect(0, 0, bw, bh);
        bakeCtx.drawImage(source, (bw - dw) * 0.5, (bh - dh) * 0.5, dw, dh);
      }

      // Plain dark fill matching brightness(0.68) across every browser.
      bakeCtx.fillStyle = "rgba(0, 0, 0, 0.32)";
      bakeCtx.fillRect(0, 0, bw, bh);

      const blob = await new Promise<Blob | null>((resolve) =>
        bakeCanvas.toBlob(resolve, "image/png"),
      );
      if (blob) return URL.createObjectURL(blob);
      return bakeCanvas.toDataURL("image/png");
    };

    const applyUrls = (urls: ReadonlyMap<string, string>) => {
      for (const [lookId, url] of urls) {
        const img = layers.get(lookId);
        if (img && url) img.src = url;
      }
    };

    const findCached = (
      bakeKey: string,
      layoutName: "landscape" | "portrait",
      bw: number,
      bh: number,
      bdpr: number,
    ):
      { readonly key: string; readonly entry: CachedBorderSet } | undefined => {
      const exact = cache.get(bakeKey);
      if (exact) return { key: bakeKey, entry: exact };
      const tol = Math.round(ADDRESS_BAR_TOLERANCE_PX * bdpr);
      for (const [key, entry] of cache) {
        if (
          entry.layout === layoutName &&
          entry.bw === bw &&
          Math.abs(entry.bh - bh) <= tol
        ) {
          return { key, entry };
        }
      }
      return undefined;
    };

    const cacheUrls = (
      bakeKey: string,
      layout: "landscape" | "portrait",
      bw: number,
      bh: number,
      urls: ReadonlyMap<string, string>,
    ) => {
      cache.set(bakeKey, { layout, bw, bh, urls });
      while (cache.size > MAX_CACHED_SIZES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined || oldestKey === bakeKey) break;
        const evicted = cache.get(oldestKey);
        cache.delete(oldestKey);
        if (evicted) revokeSet(evicted.urls);
      }
    };

    const bordersFitViewport = (vw: number, vh: number): boolean => {
      const layoutName: "landscape" | "portrait" =
        vh > vw ? "portrait" : "landscape";
      return (
        lastAppliedLayout === layoutName &&
        lastAppliedW === vw &&
        Math.abs(vh - lastAppliedH) <= ADDRESS_BAR_TOLERANCE_PX
      );
    };

    const bakeForDimensions = async (
      vw: number,
      vh: number,
      dpr: number,
      applyNow: boolean,
    ) => {
      if (stopped) return;
      const bdpr = Math.min(dpr, MAX_BORDER_DPR);
      const bw = Math.max(1, Math.round(vw * bdpr));
      const bh = Math.max(1, Math.round(vh * bdpr));
      const layoutName: "landscape" | "portrait" =
        vh > vw ? "portrait" : "landscape";
      const bakeKey = `${bw}x${bh}:${layoutName}`;

      if (applyNow) {
        // Ignore phone address-bar height changes (same width & orientation, <= 120 px height),
        // while still advancing bakeToken so any in-flight bake from another size is cancelled.
        if (bordersFitViewport(vw, vh)) {
          bakeToken += 1;
          pendingBake = false;
          return;
        }

        const cached = findCached(bakeKey, layoutName, bw, bh, bdpr);
        if (cached) {
          // Advance bakeToken even on a cache hit so any older in-flight bake cannot overwrite it.
          bakeToken += 1;
          cache.delete(cached.key);
          cache.set(cached.key, cached.entry);
          lastAppliedKey = cached.key;
          lastAppliedW = vw;
          lastAppliedH = vh;
          lastAppliedLayout = layoutName;
          pendingBake = false;
          applyUrls(cached.entry.urls);
          return;
        }

        if (roundActive) {
          // Defer uncached bakes while a round is running; existing layer stretches smoothly.
          pendingBake = true;
          return;
        }
        if (bakeKey === lastAppliedKey) return;
      } else if (cache.has(bakeKey)) {
        return;
      }

      const token = applyNow ? ++bakeToken : bakeToken;
      const bakedBySource = new Map<string, string>();
      const urls = new Map<string, string>();
      const isStaleOrInterrupted = () =>
        stopped || roundActive || (applyNow && token !== bakeToken);
      const abortPartial = () => {
        if (!stopped && roundActive && applyNow && token === bakeToken) {
          pendingBake = true;
        }
        revokeSet(urls);
        revokeSet(bakedBySource);
      };

      try {
        for (const [lookId, pair] of lookLayouts) {
          if (isStaleOrInterrupted()) {
            abortPartial();
            return;
          }
          const src = findBackground(pair[layoutName]);
          if (!src) continue;
          const sourceKey = `${src.imageId}|${src.tint}`;
          let url = bakedBySource.get(sourceKey);
          if (url === undefined) {
            const bitmap = bitmaps.get(src.imageId);
            url = bitmap ? await bakeOne(bitmap, src.tint, bw, bh) : "";
            if (url) bakedBySource.set(sourceKey, url);
            if (isStaleOrInterrupted()) {
              abortPartial();
              return;
            }
          }
          if (url) urls.set(lookId, url);
        }
      } catch (error) {
        abortPartial();
        throw error;
      }

      if (isStaleOrInterrupted()) {
        abortPartial();
        return;
      }

      cacheUrls(bakeKey, layoutName, bw, bh, urls);
      if (applyNow) {
        lastAppliedKey = bakeKey;
        lastAppliedW = vw;
        lastAppliedH = vh;
        lastAppliedLayout = layoutName;
        pendingBake = false;
        applyUrls(urls);
      }
    };

    bakeAllLooks = () => {
      const { vw, vh, dpr } = currentViewport();
      const run = bakeForDimensions(vw, vh, dpr, true);
      activeApply = run;
      return run;
    };

    // Pre-bake both the current viewport and its turned orientation while loading so
    // turning a phone during a round needs zero bakes. Re-check with the same fit check
    // as address-bar tolerance, and bound retries so loading can never freeze.
    for (
      let attempt = 0;
      !stopped && attempt < MAX_INITIAL_BAKE_TRIES;
      attempt += 1
    ) {
      await bakeAllLooks();
      if (activeApply) await activeApply;
      const after = currentViewport();
      if (bordersFitViewport(after.vw, after.vh)) {
        if (after.vw !== after.vh) {
          await bakeForDimensions(after.vh, after.vw, after.dpr, false);
        }
        const finalVp = currentViewport();
        if (bordersFitViewport(finalVp.vw, finalVp.vh)) break;
      }
    }
  } catch (error) {
    stop();
    throw error;
  }

  return {
    setLook(look) {
      if (stopped) return;
      const target = look && layers.has(look) ? look : NORMAL_LOOK;
      if (target === activeLook) return;
      activeLook = target;
      for (const [lookId, img] of layers) {
        img.classList.toggle("ds-bg-active", lookId === activeLook);
      }
    },
    setRoundActive(active) {
      if (stopped) return;
      roundActive = active;
      if (!active && pendingBake) {
        pendingBake = false;
        void bakeAllLooks();
      }
    },
    resize: bakeAllLooks,
    stop,
  };
}
