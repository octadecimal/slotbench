import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import type { Scene, SceneLayout } from "mechanaria-engine-frontend/scene";

export const BORDERS_CSS = `
html.ds-has-borders{background:#0b0f14}
body.game.ds-has-borders{background:transparent;position:relative;z-index:0}
#ds-bg{position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;overflow:hidden;background:#0b0f14}
.ds-bg-layer{position:absolute;inset:0;width:100%;height:100%;display:block;object-fit:fill;opacity:0;z-index:1;transition:opacity 600ms ease-in-out}
.ds-bg-layer[data-look="normal"]{opacity:1;z-index:0;transition:none}
.ds-bg-layer.ds-bg-active{opacity:1}
@media (prefers-reduced-motion:reduce){.ds-bg-layer{transition:none}}
`;

const NORMAL_LOOK = "";
const MAX_BORDER_DPR = 1.5;
const MAX_CACHED_SIZES = 4;

interface BackgroundSource {
  readonly imageId: string;
  readonly tint: string;
}

export interface PageBorders {
  /** Updates which scene look's pre-baked border layer is shown (crossfades smoothly). */
  readonly setLook: (look: string | null | undefined) => void;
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
}: {
  readonly page: Document;
  readonly scene: Scene;
  readonly assets: Assets;
}): Promise<PageBorders> {
  injectBordersStyle(page);
  page.documentElement.classList.add("ds-has-borders");
  page.body.classList.add("ds-has-borders");

  const win = page.defaultView;
  const container = page.createElement("div");
  container.id = "ds-bg";
  container.setAttribute("aria-hidden", "true");
  page.body.insertBefore(container, page.body.firstChild);

  // Allocate scratch canvases once during load so resize/turns create zero canvases.
  const bakeCanvas = page.createElement("canvas");
  const bakeCtx = bakeCanvas.getContext("2d");
  if (!bakeCtx) throw new Error("Could not create 2D context for borders.");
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

  // Decode each distinct background image once so resizing never re-decodes bytes.
  const bitmaps = new Map<string, ImageBitmap>();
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
      bitmaps.set(imageId, bitmap);
    }),
  );

  const layers = new Map<string, HTMLImageElement>();
  const cache = new Map<string, ReadonlyMap<string, string>>();
  let activeLook = NORMAL_LOOK;
  let lastBakeKey = "";
  let bakeToken = 0;
  let stopped = false;

  for (const lookId of lookLayouts.keys()) {
    const img = page.createElement("img");
    img.className =
      lookId === NORMAL_LOOK ? "ds-bg-layer ds-bg-active" : "ds-bg-layer";
    img.alt = "";
    img.dataset["look"] = lookId || "normal";
    container.append(img);
    layers.set(lookId, img);
  }

  const revokeSet = (urls: ReadonlyMap<string, string>) => {
    const seen = new Set<string>();
    for (const url of urls.values()) {
      if (url.startsWith("blob:") && !seen.has(url)) {
        seen.add(url);
        URL.revokeObjectURL(url);
      }
    }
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
    const scale = Math.max(bw / iw, bh / ih) * 1.14;
    const dw = iw * scale;
    const dh = ih * scale;
    const dx = (bw - dw) * 0.5;
    const dy = (bh - dh) * 0.5;

    bakeCtx.save();
    bakeCtx.setTransform(1, 0, 0, 1, 0, 0);
    bakeCtx.fillStyle = "#0b0f14";
    bakeCtx.fillRect(0, 0, bw, bh);
    bakeCtx.filter = "blur(26px) brightness(0.68) saturate(1.15)";
    bakeCtx.drawImage(source, dx, dy, dw, dh);
    bakeCtx.restore();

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

  const bakeAllLooks = async () => {
    if (stopped) return;
    const vw = Math.max(
      1,
      win?.innerWidth || page.documentElement.clientWidth || 1,
    );
    const vh = Math.max(
      1,
      win?.innerHeight || page.documentElement.clientHeight || 1,
    );
    const dpr = win?.devicePixelRatio || 1;
    const bdpr = Math.min(dpr, MAX_BORDER_DPR);
    const bw = Math.max(1, Math.round(vw * bdpr));
    const bh = Math.max(1, Math.round(vh * bdpr));
    const layoutName = vh > vw ? "portrait" : "landscape";
    const bakeKey = `${bw}x${bh}:${layoutName}`;
    if (bakeKey === lastBakeKey) return;
    lastBakeKey = bakeKey;

    const cached = cache.get(bakeKey);
    if (cached) {
      cache.delete(bakeKey);
      cache.set(bakeKey, cached);
      applyUrls(cached);
      return;
    }

    const token = ++bakeToken;
    const bakedBySource = new Map<string, string>();
    const urls = new Map<string, string>();

    for (const [lookId, pair] of lookLayouts) {
      if (stopped || token !== bakeToken) {
        revokeSet(urls);
        return;
      }
      const src = findBackground(pair[layoutName]);
      if (!src) continue;
      const sourceKey = `${src.imageId}|${src.tint}`;
      let url = bakedBySource.get(sourceKey);
      if (url === undefined) {
        const bitmap = bitmaps.get(src.imageId);
        url = bitmap ? await bakeOne(bitmap, src.tint, bw, bh) : "";
        bakedBySource.set(sourceKey, url);
      }
      if (url) urls.set(lookId, url);
    }

    if (stopped || token !== bakeToken) {
      revokeSet(urls);
      return;
    }

    cache.set(bakeKey, urls);
    while (cache.size > MAX_CACHED_SIZES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined || oldestKey === bakeKey) break;
      const evicted = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (evicted) revokeSet(evicted);
    }
    applyUrls(urls);
  };

  await bakeAllLooks();

  const onResize = () => {
    void bakeAllLooks();
  };
  win?.addEventListener("resize", onResize);
  win?.addEventListener("orientationchange", onResize);
  page.addEventListener("fullscreenchange", onResize);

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
    resize: bakeAllLooks,
    stop() {
      if (stopped) return;
      stopped = true;
      win?.removeEventListener("resize", onResize);
      win?.removeEventListener("orientationchange", onResize);
      page.removeEventListener("fullscreenchange", onResize);
      for (const urls of cache.values()) revokeSet(urls);
      cache.clear();
      for (const bitmap of bitmaps.values()) bitmap.close();
      bitmaps.clear();
      container.remove();
      page.documentElement.classList.remove("ds-has-borders");
      page.body.classList.remove("ds-has-borders");
    },
  };
}
