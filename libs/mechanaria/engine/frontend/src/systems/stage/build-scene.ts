import type { Matrix } from "@slotbench/scene";
import {
  reelBoxes,
  type SymbolClipHost,
  type SymbolWinCell,
  type SymbolWinState,
} from "mechanaria-engine-core/systems/frontend/stage";
import {
  Container,
  Graphics,
  Matrix as PixiMatrix,
  Rectangle,
  RenderLayer,
  Sprite,
  Texture,
} from "pixi.js";
import {
  reelStripPadding,
  restBoxes,
  symbolSmearRadius,
  type Scene,
  type SceneLayout,
  type SceneElement,
  type SceneSymbolImage,
} from "../../scene/index.ts";
import { boxThrough, identity, relative } from "../../scene/matrix.ts";
import {
  DrawnElement,
  DrawnReel,
  dimTint,
  scaleHexTint,
  type DrawnPartGpuHooks,
  type SymbolCellSlot,
  type SymbolImageLook,
  type SymbolLook,
} from "./drawn-part.ts";
import { createEdgeCut, createEdgeWarmup, type EdgeCut } from "./edge-fade.ts";
import { runSyncPreloadStep } from "./preload.ts";
import {
  fitInside,
  fitPair,
  gapIn,
  outlineOf,
  placeSolid,
  type Solid,
} from "../../scene/solid.ts";
import {
  pixelsOf,
  type CroppedMask,
  type Pixels,
  type SymbolBlur,
  type SymbolBlurSpec,
  type SymbolGlow,
} from "./textures.ts";

const pixiMatrix = ({ a, b, c, d, tx, ty }: Matrix) =>
  new PixiMatrix(a, b, c, d, tx, ty);

const sameMatrix = (a: PixiMatrix, b: PixiMatrix) =>
  a.a === b.a &&
  a.b === b.b &&
  a.c === b.c &&
  a.d === b.d &&
  a.tx === b.tx &&
  a.ty === b.ty;

const smoothstep = (u: number) => u * u * (3 - 2 * u);

function lerpHexTint(from: string, to: string, t: number): number {
  const a = Number.parseInt(from.slice(1), 16);
  const b = Number.parseInt(to.slice(1), 16);
  const r = Math.round(
    ((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * t,
  );
  const g = Math.round(
    ((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * t,
  );
  const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * t);
  return (r << 16) | (g << 8) | bl;
}

/** First two thirds fade the new picture in; last third fades the old one out below it. */
const lookFadeSplit = 2 / 3;

export function lookFadeAlphas(progress: number): readonly [number, number] {
  const u = Math.min(1, Math.max(0, progress));
  return [
    u <= lookFadeSplit
      ? 1
      : 1 - smoothstep((u - lookFadeSplit) / (1 - lookFadeSplit)),
    u >= lookFadeSplit ? 1 : smoothstep(u / lookFadeSplit),
  ];
}

// A hidden group hides its parts, whatever each part says of itself.
const isShown = (node: Container | undefined | null): boolean =>
  !!node && node.visible && (!node.parent || isShown(node.parent));

function invertible(m: Matrix) {
  const det = m.a * m.d - m.b * m.c;
  const norm = m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d;
  return Number.isFinite(det) && Math.abs(det) > 1e-12 * norm;
}

interface LocalBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function maskContentBox(texture: Texture): LocalBox {
  const { width, height } = texture;
  const resource: unknown = texture.source.resource;
  if (!(resource instanceof Uint8Array) || resource.length < width * height * 4)
    return { x: 0, y: 0, width, height };
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (resource[row + x * 4]! > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return { x: 0, y: 0, width, height };
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

function unionBox(a: LocalBox, b: LocalBox): LocalBox {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width);
  const y1 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

type LayoutName = "landscape" | "portrait";

export type BuiltStageScene = ReturnType<typeof buildScene>;

function offsetMatrix(
  m: Matrix,
  offset: { readonly x: number; readonly y: number },
): Matrix {
  if (offset.x === 0 && offset.y === 0) return m;
  return {
    a: m.a,
    b: m.b,
    c: m.c,
    d: m.d,
    tx: m.tx + m.a * offset.x + m.c * offset.y,
    ty: m.ty + m.b * offset.x + m.d * offset.y,
  };
}

/** Measures both layouts before making the parts that they share. */
export function buildScene(
  scene: Scene,
  textures: ReadonlyMap<string, Texture>,
  changed: () => void,
  reelMask?: Texture | CroppedMask,
  isPortrait = false,
  sceneId = scene.id,
  symbolHost: () => SymbolClipHost | undefined = () => undefined,
  gpuHooks?: DrawnPartGpuHooks,
  emptyImages?: ReadonlySet<string>,
  prepareSymbolGlows?: (
    imageIds: Iterable<string>,
  ) => ReadonlyMap<string, SymbolGlow>,
  prepareSymbolBlurs?: (
    specs: Iterable<SymbolBlurSpec>,
  ) => ReadonlyMap<string, SymbolBlur>,
  /** The pixels of a picture, for the solid parts of symbols that grow. */
  readPixels: (texture: Texture) => Pixels | undefined = pixelsOf,
) {
  const maskTexture =
    reelMask === undefined
      ? undefined
      : reelMask instanceof Texture
        ? reelMask
        : reelMask.texture;
  const maskOffset =
    reelMask === undefined || reelMask instanceof Texture
      ? { x: 0, y: 0 }
      : reelMask.offset;
  const paint = (layout: SceneLayout, id: string) => {
    const picture = layout.elementSprites.get(id);
    if (!picture || emptyImages?.has(picture.imageId)) return undefined;
    const texture = textures.get(picture.imageId);
    if (!texture) throw new Error(`"${picture.imageId}" was not decoded.`);
    const node = layout.nodes.get(id)!;
    return {
      texture,
      tint: picture.tint,
      matrix: pixiMatrix(relative(node.world, picture.transform)),
    };
  };
  function measure(layout: SceneLayout) {
    const boxes = restBoxes(layout);
    const full = {
      x: 0,
      y: 0,
      width: layout.size.width,
      height: layout.size.height,
    };
    const places = new Map(
      [...boxes].map(([id, box]) => {
        const node = layout.nodes.get(id);
        if (!node) throw new Error(`"${id}" was not drawn.`);
        const maskMatrix =
          layout.reelClip &&
          offsetMatrix(
            relative(node.world, layout.reelClip.transform),
            maskOffset,
          );
        return [
          id,
          {
            ...box,
            scene: boxThrough(relative(node.world, identity), full),
            node,
            mask: maskMatrix && pixiMatrix(maskMatrix),
            maskMatrix,
          },
        ] as const;
      }),
    );
    return {
      layout,
      place(id: string) {
        const place = places.get(id);
        if (!place) throw new Error(`"${id}" was not measured.`);
        return place;
      },
    };
  }

  const landscape = measure(scene);
  const portrait = scene.portrait && measure(scene.portrait);
  function prepareLook(wide: SceneLayout, tall?: SceneLayout) {
    const pictures = (layout: SceneLayout) => {
      const map = new Map<string, NonNullable<ReturnType<typeof paint>>>();
      for (const id of layout.elementSprites.keys()) {
        const painted = paint(layout, id);
        if (painted) map.set(id, painted);
      }
      return map;
    };
    const image = ({ id, tint, transform }: SceneSymbolImage) => {
      const texture = textures.get(id);
      if (!texture) throw new Error(`"${id}" was not decoded.`);
      return { texture, tint, matrix: pixiMatrix(transform) };
    };
    const prepareSymbols = (layout: SceneLayout, resized: boolean) => ({
      symbolSpecs: layout.symbols,
      smearRadius: symbolSmearRadius(
        layout.grid.opening.height / layout.grid.rows,
      ),
      resized,
      symbols: new Map<string, SymbolLook>(
        [...layout.symbols].map(([id, { symbol, shadow }]) => [
          id,
          {
            symbol: image(symbol),
            ...(shadow && { shadow: image(shadow) }),
          },
        ]),
      ),
    });
    const landscapeSymbols = prepareSymbols(wide, false);
    const portraitSymbols =
      tall && tall.symbols !== wide.symbols
        ? prepareSymbols(tall, true)
        : landscapeSymbols;
    return {
      landscape: pictures(wide),
      portrait: pictures(tall ?? wide),
      symbolLooks: { landscape: landscapeSymbols, portrait: portraitSymbols },
    };
  }
  const glowLookOf = (
    { id, width, height, transform }: SceneSymbolImage,
    glows: ReadonlyMap<string, SymbolGlow>,
  ): SymbolImageLook | undefined => {
    const glow = glows.get(id);
    if (!glow) return undefined;
    const kx = width / glow.coreWidth;
    const ky = height / glow.coreHeight;
    return {
      texture: glow.texture,
      tint: "#ffffff",
      matrix: new PixiMatrix(
        transform.a * kx,
        transform.b * kx,
        transform.c * ky,
        transform.d * ky,
        transform.tx -
          transform.a * glow.padX * kx -
          transform.c * glow.padY * ky,
        transform.ty -
          transform.b * glow.padX * kx -
          transform.d * glow.padY * ky,
      ),
    };
  };
  const normal = prepareLook(scene, scene.portrait);
  const looks = new Map(
    [...(scene.looks ?? [])].map(([id, { landscape, portrait }]) => [
      id,
      prepareLook(landscape, portrait),
    ]),
  );
  const allSymbolLooks = new Set(
    [normal, ...looks.values()].flatMap(({ symbolLooks }) =>
      Object.values(symbolLooks),
    ),
  );
  const cleanupCallbacks: (() => void)[] = [];
  let glowsAttempted = false;
  const ensureSymbolGlows = () => {
    if (glowsAttempted) return;
    glowsAttempted = true;
    if (!prepareSymbolGlows) return;
    runSyncPreloadStep("Symbol glow preload", () => {
      const imageIds = new Set<string>();
      for (const entry of allSymbolLooks) {
        for (const { symbol } of entry.symbolSpecs.values()) {
          if (!emptyImages?.has(symbol.id)) imageIds.add(symbol.id);
        }
      }
      if (imageIds.size === 0) return;
      const builtGlows = prepareSymbolGlows(imageIds);
      if (builtGlows.size === 0) return;
      for (const entry of allSymbolLooks) {
        for (const [symId, { symbol }] of entry.symbolSpecs) {
          const glow = glowLookOf(symbol, builtGlows);
          const existing = entry.symbols.get(symId);
          if (glow && existing) {
            entry.symbols.set(symId, { ...existing, glow });
          }
        }
      }
      const glowTextures = [
        ...new Set([...builtGlows.values()].map((g) => g.texture)),
      ];
      if (glowTextures.length > 0) {
        const unregister = gpuHooks?.registerTextures?.(() => glowTextures);
        if (unregister) cleanupCallbacks.push(unregister);
        gpuHooks?.uploadTextures?.(glowTextures);
      }
    });
  };
  // A picture's pixels are read once and not kept: a win places what was measured.
  const outlines = new Map<Texture, Solid | undefined>();
  const outlineFor = (texture: Texture) => {
    if (!outlines.has(texture)) {
      const pixels = readPixels(texture);
      outlines.set(texture, pixels && outlineOf(pixels));
    }
    return outlines.get(texture);
  };
  const solids = new Map<string, Solid>();
  const solidFor = (texture: Texture, matrix: PixiMatrix) => {
    const { a, d, tx, ty } = matrix;
    const key = `${texture.uid}:${a},${d},${tx},${ty}`;
    let solid = solids.get(key);
    const outline = solid ? undefined : outlineFor(texture);
    if (outline) {
      solid = placeSolid(outline, matrix);
      solids.set(key, solid);
    }
    return solid;
  };
  /** The elements that stand on open reels, whose pictures are read as the symbols'. */
  const tallElements = new Set<DrawnElement>();
  let solidsWanted = false;
  const measureTall = (element: DrawnElement) => {
    for (const texture of element.artTextures?.() ?? []) outlineFor(texture);
  };
  const ensureSymbolSolids = () => {
    if (solidsWanted) return;
    solidsWanted = true;
    runSyncPreloadStep("Symbol solid preload", () => {
      for (const entry of allSymbolLooks) {
        for (const [symId, symLook] of entry.symbols) {
          const { texture, matrix } = symLook.symbol;
          const solid = solidFor(texture, matrix);
          if (solid) entry.symbols.set(symId, { ...symLook, solid });
        }
      }
      for (const element of tallElements) measureTall(element);
    });
  };
  const { above, below, blurAbove, blurBelow } = reelStripPadding(scene);
  let blursBuilt = false;
  const ensureSymbolBlurs = () => {
    if (blursBuilt || !prepareSymbolBlurs) return;
    blursBuilt = true;
    runSyncPreloadStep("Symbol blur preload", () => {
      const specs: SymbolBlurSpec[] = [];
      for (const entry of allSymbolLooks) {
        const { smearRadius } = entry;
        for (const { symbol } of entry.symbolSpecs.values()) {
          if (emptyImages?.has(symbol.id)) continue;
          const shownBox = boxThrough(symbol.transform, {
            x: 0,
            y: 0,
            width: symbol.width,
            height: symbol.height,
          });
          specs.push({
            imageId: symbol.id,
            width: Math.max(1, Math.round(shownBox.width)),
            height: Math.max(1, Math.round(shownBox.height)),
            smearRadius,
          });
        }
      }
      if (specs.length === 0) return;
      const builtBlurs = prepareSymbolBlurs(specs);
      if (builtBlurs.size === 0) return;
      for (const entry of allSymbolLooks) {
        const { smearRadius } = entry;
        for (const [symId, { symbol }] of entry.symbolSpecs) {
          const shownBox = boxThrough(symbol.transform, {
            x: 0,
            y: 0,
            width: symbol.width,
            height: symbol.height,
          });
          const width = Math.max(1, Math.round(shownBox.width));
          const height = Math.max(1, Math.round(shownBox.height));
          const key = `${symbol.id}:${width}x${height}:${smearRadius}`;
          const blur = builtBlurs.get(key);
          const existing = entry.symbols.get(symId);
          if (blur && existing) {
            // The baked texture is centered and has whole pixels. Line it up with
            // the exact size and pivot of the sharp picture where the row changed.
            const sx = entry.resized ? shownBox.width / width : 1;
            const sy = entry.resized ? shownBox.height / height : 1;
            const cx = entry.resized ? shownBox.x + shownBox.width / 2 : 0;
            const cy = entry.resized ? shownBox.y + shownBox.height / 2 : 0;
            entry.symbols.set(symId, {
              ...existing,
              blur: {
                texture: blur.texture,
                tint: symbol.tint,
                matrix: new PixiMatrix(
                  sx,
                  0,
                  0,
                  sy,
                  cx + blur.offsetX * sx,
                  cy + blur.offsetY * sy,
                ),
              },
            });
          }
        }
      }
      const blurTextures = [
        ...new Set([...builtBlurs.values()].map((b) => b.texture)),
      ];
      if (blurTextures.length > 0) {
        const unregTex = gpuHooks?.registerTextures?.(() => blurTextures);
        if (unregTex) cleanupCallbacks.push(unregTex);
        const unregRestore = gpuHooks?.registerRestore?.(() => {
          gpuHooks?.uploadTextures?.(blurTextures);
        });
        if (unregRestore) cleanupCallbacks.push(unregRestore);
        gpuHooks?.uploadTextures?.(blurTextures);
      }
    });
  };
  let look = normal;
  type PreparedLook = typeof normal;
  type ArtPicture =
    PreparedLook["landscape"] extends Map<string, infer V> ? V : never;
  interface LookTransition {
    readonly base: PreparedLook;
    readonly top: PreparedLook;
    readonly startU: number;
    readonly endU: number;
    u: number;
    readonly legStart: number;
    readonly split?: number;
    readonly nextTarget?: PreparedLook;
    diffIds: readonly string[];
    readonly touchedIds: Set<string>;
  }
  let lookTransition: LookTransition | undefined;
  let instantLookIds: ReadonlySet<string> = new Set();
  const art = new Map<string, Sprite>();
  const elementShades = new Map<string, number>();
  const shadedHex = (id: string, hex: string | number) => {
    const shade = elementShades.get(id) ?? 1;
    if (shade >= 1) return hex;
    const str =
      typeof hex === "number" ? `#${hex.toString(16).padStart(6, "0")}` : hex;
    return scaleHexTint(str, shade);
  };
  const blendArt = new Map<string, Sprite>();
  const symbolLooks = () => look.symbolLooks[current ?? "landscape"].symbols;
  const elements = new Map<string, DrawnElement>();
  const symbolSlots = new Map<string, SymbolCellSlot>();
  const symbolSlotListeners = new Set<
    (
      next: SymbolCellSlot | undefined,
      previous: SymbolCellSlot | undefined,
      column: number,
      row: number,
    ) => void
  >();
  const hasReelClips = (() => {
    const doc = scene.motion?.document;
    if (!doc) return false;
    if (scene.motion?.clips.some((clip) => clip.subject.kind === "symbol"))
      return true;
    const byId = new Map(doc.clips.map((c) => [c.id, c]));
    const hitsReels = (
      c: (typeof doc.clips)[number] | undefined,
      place?: { readonly kind: string },
    ) => {
      if (!c) return false;
      if (c.kind === "movement") return c.target.kind === "symbol";
      if (
        c.kind === "effect" &&
        (c.recipe.kind === "glow" || c.recipe.kind === "sheen")
      ) {
        const p = place ?? c.place;
        return p.kind === "reel" || p.kind === "game";
      }
      return false;
    };
    return doc.clips.some((clip) =>
      clip.kind === "sequence"
        ? clip.blocks.some((b) => hitsReels(byId.get(b.clipId), b.place))
        : hitsReels(clip),
    );
  })();
  let liftedLayer: Container | undefined;
  let reelGlowLayer: RenderLayer | undefined;
  const detachedDisposables: Container[] = [];
  const slotKey = (column: number, row: number) => `${column}:${row}`;
  const updates = {
    landscape: [] as (() => void)[],
    portrait: [] as (() => void)[],
  };

  let reelsElement: DrawnElement | undefined;
  /** Set where soft edges widen what cuts the reels. */
  let redrawOpening: (() => void) | undefined;
  /** The frames and overlays of the scene, which lie over the edge of the reels. */
  const edgeElements: string[] = [];
  function build(
    element: SceneElement,
    portraitElement: SceneElement | undefined,
    parent: string | undefined,
  ): Container {
    const { id, kind, children } = element;
    if (kind === "frame" || kind === "overlay") edgeElements.push(id);
    const first = landscape.place(id);
    const portraitPlace = portrait && portraitElement && portrait.place(id);
    const scaledRows =
      kind === "reels" &&
      scene.portrait &&
      scene.portrait.grid.opening.height !== scene.grid.opening.height;
    const withPadding = (grid: typeof first.grid) =>
      kind === "reels" && grid.symbols.size > 0
        ? {
            ...grid,
            stripPadding: { above, below, blurAbove, blurBelow },
          }
        : grid;
    const reelGrid = withPadding(first.grid);
    const portraitGrid =
      scaledRows && portraitPlace ? withPadding(portraitPlace.grid) : reelGrid;
    const landscapeReelRests = kind === "reels" ? reelBoxes(reelGrid) : [];
    const portraitReelRests =
      portraitGrid === reelGrid ? landscapeReelRests : reelBoxes(portraitGrid);
    let activeReelGrid = reelGrid;
    let activeReelScale = { x: 1, y: 1 };
    const container = new Container();
    for (const child of children
      .map((child, i) => build(child, portraitElement?.children[i], id))
      .toReversed()) {
      container.addChild(child);
    }

    const hasArt =
      normal.landscape.has(id) ||
      normal.portrait.has(id) ||
      [...looks.values()].some(
        (candidate) =>
          candidate.landscape.has(id) || candidate.portrait.has(id),
      );
    if (hasArt) {
      const sprite = new Sprite();
      art.set(id, sprite);
      container.addChild(sprite);
    }

    const shadowLayer = new Container();
    const glowLayer =
      kind === "reels" && hasReelClips ? new RenderLayer() : undefined;
    if (glowLayer) reelGlowLayer = glowLayer;
    const reelLayer = new Container();
    const liftLayer =
      kind === "reels" && hasReelClips ? new Container() : undefined;
    if (liftLayer) liftedLayer = liftLayer;
    const registerCell = hasReelClips
      ? (slot: SymbolCellSlot) => {
          const key = slotKey(slot.column, slot.row);
          const previous = symbolSlots.get(key);
          symbolSlots.set(key, slot);
          if (previous !== slot) {
            for (const listener of symbolSlotListeners) {
              listener(slot, previous, slot.column, slot.row);
            }
          }
          return () => {
            if (symbolSlots.get(key) === slot) {
              symbolSlots.delete(key);
              for (const listener of symbolSlotListeners) {
                listener(undefined, slot, slot.column, slot.row);
              }
              symbolHost()?.stopSymbolClips(
                sceneId,
                { column: slot.column, row: slot.row },
                undefined,
                true,
              );
            }
          };
        }
      : undefined;
    const reels =
      kind === "reels"
        ? landscapeReelRests.map((rest, column) => {
            const shadows = new Container();
            const cells = new Container();
            shadowLayer.addChild(shadows);
            reelLayer.addChild(cells);
            return new DrawnReel(
              cells,
              rest,
              changed,
              symbolLooks,
              shadows,
              {
                sceneId,
                column,
                rows: first.grid.rows,
                symbolHost,
                ...(registerCell && { registerCell }),
                onBlur: ensureSymbolBlurs,
                onEdges: () => {
                  // Once for the scene, and only for a game that asks for soft edges.
                  if (!softEdges) {
                    // The shader measures in the render group: the reels' own
                    // coordinates, which no fit and no rotation changes.
                    container.enableRenderGroup();
                    const warm = () => gpuHooks?.warm?.(createEdgeWarmup());
                    warm();
                    const leave = gpuHooks?.registerRestore?.(() => {
                      warm();
                      for (const reel of reels) {
                        reel.rewarmEdges(first.grid.rows);
                      }
                    });
                    if (leave) cleanupCallbacks.push(leave);
                    prepareWinnerEdges?.();
                  }
                  softEdges = true;
                  redrawOpening = () => {
                    drawOpening(activeReelGrid);
                    drawWinSheetRect(activeReelGrid.opening);
                  };
                  redrawOpening();
                  changed();
                },
                warm: gpuHooks?.warm,
                onTall: (picture) => {
                  tallElements.add(picture);
                  if (solidsWanted) measureTall(picture);
                },
              },
              sceneId,
              symbolHost,
              rest,
              gpuHooks,
            );
          })
        : [];
    let softEdges = false;
    /** Makes what cuts a winner's pictures at the soft edge, while the game loads. */
    let prepareWinnerEdges: (() => void) | undefined;
    const mask =
      reels.length === 0
        ? undefined
        : maskTexture && first.mask
          ? new Sprite({ texture: maskTexture })
          : new Graphics()
              .rect(
                first.grid.opening.x,
                first.grid.opening.y,
                first.grid.opening.width,
                first.grid.opening.height,
              )
              .fill("#ffffff");
    const maskLocalBox =
      mask instanceof Sprite && maskTexture
        ? maskContentBox(maskTexture)
        : undefined;
    /**
     * The rectangle that cuts the reels. Soft edges cut their own pictures, and let the
     * reel's own rows a little past it. A frame or an overlay keeps it as it is.
     */
    const drawOpening = (grid: typeof first.grid) => {
      if (!(mask instanceof Graphics)) return;
      const { x, y, width, height } = grid.opening;
      const framed = edgeElements.some((id) =>
        isShown(elements.get(id)?.container),
      );
      const past = softEdges && !framed ? height / grid.rows : 0;
      mask
        .clear()
        .rect(x, y - past, width, height + past * 2)
        .fill("#ffffff");
    };
    let strips: Container | undefined;
    let winSheetLayer: Graphics | undefined;
    let symbolWinHooks:
      | {
          readonly setSymbolWin: (state: SymbolWinState | undefined) => void;
          readonly prepareSymbolGlows: () => void;
          readonly prepareSymbolSolids: () => void;
          readonly onLookChanged: () => void;
        }
      | undefined;
    const drawWinSheetRect = (rect: LocalBox) => {
      if (!winSheetLayer) return;
      // The opening's rectangle trims what reaches past it. With soft edges it is wider
      // above and below, so the sheet ends at the opening there by itself.
      const past = softEdges ? 0 : 2;
      winSheetLayer
        .clear()
        .rect(rect.x - 2, rect.y - past, rect.width + 4, rect.height + past * 2)
        .fill("#000000");
    };
    if (mask) {
      strips = new Container({ mask });
      if (mask instanceof Sprite) container.addChild(mask);
      else strips.addChild(mask);
      if (glowLayer) strips.addChild(shadowLayer, glowLayer, reelLayer);
      else strips.addChild(shadowLayer, reelLayer);
      winSheetLayer = new Graphics({ visible: false });
      drawWinSheetRect(first.grid.opening);
      const winWinnerLayer = new Container({ visible: false });
      const winGlowGroup = new Container();
      const winSymbolGroup = new Container();
      const winFallbackLayer = new RenderLayer();
      // The light that is added to a winner lies over all of them, so that it is drawn
      // in one go. Winners never overlap.
      const winLightGroup = new Container();
      winWinnerLayer.addChild(
        winGlowGroup,
        winSymbolGroup,
        winLightGroup,
        winFallbackLayer,
      );
      // Winners that reach past the opening, where nothing of the scene cuts them.
      const freeGlowGroup = new Container();
      const freeSymbolGroup = new Container();
      const freeLightGroup = new Container();
      const freeLayer = new Container({ visible: false });
      freeLayer.addChild(freeGlowGroup, freeSymbolGroup, freeLightGroup);
      detachedDisposables.push(winSheetLayer, winWinnerLayer, freeLayer);
      container.addChild(strips);

      const emptyHidden = new Set<number>();
      const glowPool: Sprite[] = [];
      const symbolPool: Sprite[] = [];
      const lightPool: Sprite[] = [];
      const lightSprite = () => {
        const sprite = new Sprite({ visible: false });
        sprite.blendMode = "add";
        return sprite;
      };
      const attachedFallbacks = new Set<Container>();
      /** The cell that each winner's picture stands for, and its own strength. */
      const cellOf = new Map<
        Sprite,
        { reel: number; slot: number; own: number }
      >();
      /** Draws a winner's picture as strong as its cell lets it be seen. */
      const strength = (
        sprite: Sprite,
        reel: number,
        slot: number,
        own: number,
      ) => {
        // One record for each picture of the pool, made at its first use.
        const cell = cellOf.get(sprite);
        if (cell) {
          cell.reel = reel;
          cell.slot = slot;
          cell.own = own;
        } else cellOf.set(sprite, { reel, slot, own });
        sprite.alpha = own * reels[reel]!.slotOpacity(slot);
      };
      for (const [index, reel] of reels.entries()) {
        cleanupCallbacks.push(
          reel.onFade((slot) => {
            for (const [sprite, cell] of cellOf) {
              if (cell.reel === index && cell.slot === slot) {
                sprite.alpha = cell.own * reel.slotOpacity(slot);
              }
            }
          }),
        );
      }
      /** What cuts a winner's pictures at the soft edge, as its reel leaves. */
      const winEdges = new Map<Sprite, EdgeCut>();
      const cutOf = (sprite: Sprite) => {
        const edge = createEdgeCut(sprite);
        edge.mesh.blendMode = sprite.blendMode;
        return edge;
      };
      const fadeWinner = (sprite: Sprite, reel: number, slot: number) => {
        if (!reels[reel]!.fadesEdges) return;
        let edge = winEdges.get(sprite);
        if (!edge) winEdges.set(sprite, (edge = cutOf(sprite)));
        reels[reel]!.cutAtEdges(edge, slot);
      };
      cleanupCallbacks.push(() => {
        for (const edge of winEdges.values()) edge.destroy();
      });
      prepareWinnerEdges = () => {
        const most = reels.length * activeReelGrid.rows;
        for (const [pool, group, make] of [
          [glowPool, winGlowGroup, () => new Sprite({ visible: false })],
          [symbolPool, winSymbolGroup, () => new Sprite({ visible: false })],
          [lightPool, winLightGroup, lightSprite],
        ] as const) {
          while (pool.length < most) {
            const sprite = make();
            pool.push(sprite);
            group.addChild(sprite);
            winEdges.set(sprite, cutOf(sprite));
          }
        }
      };
      const detachAllFallbacks = () => {
        for (const slot of attachedFallbacks) {
          if (!slot.destroyed) winFallbackLayer.detach(slot);
        }
        attachedFallbacks.clear();
      };
      cleanupCallbacks.push(detachAllFallbacks);
      const reelLive = reels.map(() => ({
        rolling: false,
        whole: 0,
        offsetX: 0,
        offsetY: 0,
      }));
      const stoppedDuringFade = reels.map(() => false);
      const capturedSymbols = new Map<string, string>();
      let activeSymbolWin: SymbolWinState | undefined;

      /** The winners that a clip has drawn: they keep their own size until the win is over. */
      const clipped = new Set<string>();

      const renderSymbolWin = () => {
        const state = activeSymbolWin;
        if (
          !state ||
          (state.sheetOpacity <= 0.001 &&
            state.winners.length === 0 &&
            (state.othersBrightness ?? 1) >= 0.999)
        ) {
          winSheetLayer!.visible = false;
          winWinnerLayer.visible = false;
          freeLayer.removeFromParent();
          winSheetLayer!.removeFromParent();
          winWinnerLayer.removeFromParent();
          detachAllFallbacks();
          capturedSymbols.clear();
          clipped.clear();
          stoppedDuringFade.fill(false);
          for (const edge of winEdges.values()) edge.whole();
          for (const sp of glowPool) sp.visible = false;
          for (const sp of symbolPool) sp.visible = false;
          for (const sp of lightPool) sp.visible = false;
          for (const reel of reels) {
            reel.setSymbolPresentation(1, emptyHidden);
            reel.liftTall(undefined);
          }
          changed();
          return;
        }

        if (!state.trackRoll) stoppedDuringFade.fill(false);
        if (winSheetLayer!.parent !== strips) strips!.addChild(winSheetLayer!);
        if (winWinnerLayer.parent !== strips) strips!.addChild(winWinnerLayer);
        winSheetLayer!.visible = state.sheetOpacity > 0.001;
        winSheetLayer!.alpha = state.sheetOpacity;

        const hiddenByReel = reels.map(() => new Set<number>());
        const promotedFallbacksByReel = reels.map(
          () =>
            new Map<
              number,
              { readonly scale: number; readonly tint: number }
            >(),
        );
        const nextFallbacks = new Set<Container>();
        // Without a sheet the winners' rows keep their own brightness on the strips too, for
        // their shadows and their clips.
        const { othersBrightness, dimColor } = state;
        const rowBrightness = reels.map(() => new Map<number, number>());
        const { opening, rows, cells } = activeReelGrid;
        const cellH = opening.height / Math.max(1, rows);
        const openingBottom = opening.y + opening.height;
        const looksMap = symbolLooks();
        let usedGlow = 0;
        let usedSym = 0;
        let usedLight = 0;
        // An open reel stands out as one picture, as bright as its brightest winner.
        const lifted = new Map<number, number>();

        const full = state.fullScale ?? 1;
        // A scene that cuts its reels itself, or frames them, keeps winners inside.
        const free =
          full > 1 &&
          !(mask instanceof Sprite) &&
          !edgeElements.some((id) => isShown(elements.get(id)?.container));
        if (free && freeLayer.parent !== container) {
          container.addChildAt(freeLayer, container.getChildIndex(strips!) + 1);
        }
        const idOf = (winner: SymbolWinCell) =>
          winner.symbol ??
          capturedSymbols.get(`${winner.reel}:${winner.row}`) ??
          reels[winner.reel]?.shownAt(winner.row);
        const sizes =
          full > 1
            ? fitting(state.winners, idOf, looksMap, full, free)
            : undefined;
        let usedFree = 0;
        for (const edge of winEdges.values()) edge.whole();

        for (const winner of state.winners) {
          if (reels[winner.reel]?.isOpen) {
            if (!(state.trackRoll && stoppedDuringFade[winner.reel])) {
              // A won reel fills itself already, and stays as bright as it is.
              lifted.set(
                winner.reel,
                othersBrightness === undefined
                  ? Math.max(winner.brightness, lifted.get(winner.reel) ?? 0)
                  : 1,
              );
            }
            continue;
          }
          const cell = cells[winner.reel]?.[winner.row];
          const live = reelLive[winner.reel];
          if (!cell || !live) continue;
          if (state.trackRoll && stoppedDuringFade[winner.reel]) continue;

          const whole = state.trackRoll ? live.whole : 0;
          const pose = reels[winner.reel]!.pose;
          const cx = cell.x + cell.width / 2 + (state.trackRoll ? pose.x : 0);
          const cy =
            cell.y +
            cell.height / 2 +
            whole * cellH +
            (state.trackRoll ? pose.y : 0);
          if (state.trackRoll && cy - cellH > openingBottom) continue;

          const key = `${winner.reel}:${winner.row}`;
          if (
            !state.trackRoll ||
            (!capturedSymbols.has(key) && !live.rolling)
          ) {
            const shown =
              winner.symbol ?? reels[winner.reel]?.shownAt(winner.row);
            if (shown !== undefined) capturedSymbols.set(key, shown);
          }

          const symbolId =
            winner.symbol ??
            capturedSymbols.get(key) ??
            (!live.rolling
              ? reels[winner.reel]?.shownAt(winner.row)
              : undefined);
          const symLook =
            symbolId !== undefined ? looksMap.get(symbolId) : undefined;
          // A clip that draws the symbol has its cell lifted out of the reel, and no still
          // picture is drawn beneath or over it. A clip moves beyond its picture, which the
          // room for growth is measured on, so such a winner keeps its own size.
          const slot = symbolSlots.get(
            slotKey(winner.reel, winner.row + whole),
          );
          const drawnByClip =
            liftedLayer !== undefined && slot?.cell.parent === liftedLayer;
          // Marked before the size is taken, so that the glow has it from the first picture.
          if (drawnByClip && symLook) clipped.add(key);
          let s = clipped.has(key) ? 1 : (winner.scale ?? 1);
          if (s > 1 && sizes) {
            const fits = sizes.get(`${winner.reel}:${winner.row}`) ?? 1;
            s = 1 + ((s - 1) * (fits - 1)) / (full - 1);
          }
          const outside = free && !live.rolling;
          if (outside) usedFree++;
          if (othersBrightness !== undefined) {
            rowBrightness[winner.reel]!.set(
              winner.row + whole,
              winner.brightness,
            );
          }

          if (!symLook) {
            const slotRow = winner.row + whole;
            const fallbackSlot = reels[winner.reel]?.fallbackSlotAt(slotRow);
            if (fallbackSlot && !fallbackSlot.destroyed) {
              nextFallbacks.add(fallbackSlot);
              promotedFallbacksByReel[winner.reel]!.set(slotRow, {
                scale: s,
                tint: dimTint("#ffffff", winner.brightness, dimColor),
              });
            }
            continue;
          }

          if (drawnByClip) {
            rowBrightness[winner.reel]!.set(
              winner.row + whole,
              winner.brightness,
            );
          } else {
            hiddenByReel[winner.reel]?.add(winner.row + whole);
          }

          if (symLook.glow && winner.glowOpacity > 0.001) {
            let glowSprite = glowPool[usedGlow];
            if (!glowSprite) {
              glowSprite = new Sprite();
              glowPool.push(glowSprite);
            }
            const glowHome = outside ? freeGlowGroup : winGlowGroup;
            if (glowSprite.parent !== glowHome) glowHome.addChild(glowSprite);
            const gm = symLook.glow.matrix;
            glowSprite.texture = symLook.glow.texture;
            glowSprite.tint = 0xffffff;
            strength(
              glowSprite,
              winner.reel,
              winner.row + whole,
              winner.glowOpacity,
            );
            glowSprite.setFromMatrix(
              new PixiMatrix(
                gm.a * s,
                gm.b * s,
                gm.c * s,
                gm.d * s,
                cx + gm.tx * s,
                cy + gm.ty * s,
              ),
            );
            glowSprite.visible = true;
            if (state.trackRoll && live.rolling) {
              fadeWinner(glowSprite, winner.reel, winner.row + whole);
            }
            usedGlow++;
          }

          if (drawnByClip) continue;

          let symSprite = symbolPool[usedSym];
          if (!symSprite) {
            symSprite = new Sprite();
            symbolPool.push(symSprite);
          }
          const home = outside ? freeSymbolGroup : winSymbolGroup;
          if (symSprite.parent !== home) home.addChild(symSprite);
          const sm = symLook.symbol.matrix;
          symSprite.texture = symLook.symbol.texture;
          symSprite.tint = dimTint(
            symLook.symbol.tint,
            winner.brightness,
            dimColor,
          );
          strength(symSprite, winner.reel, winner.row + whole, 1);
          symSprite.setFromMatrix(
            new PixiMatrix(
              sm.a * s,
              sm.b * s,
              sm.c * s,
              sm.d * s,
              cx + sm.tx * s,
              cy + sm.ty * s,
            ),
          );
          symSprite.visible = true;
          if (state.trackRoll && live.rolling) {
            fadeWinner(symSprite, winner.reel, winner.row + whole);
          }
          usedSym++;

          const light = clipped.has(key) ? 0 : (winner.light ?? 0);
          if (light > 0.001) {
            let lit = lightPool[usedLight];
            if (!lit) lightPool.push((lit = lightSprite()));
            const litHome = outside ? freeLightGroup : winLightGroup;
            if (lit.parent !== litHome) litHome.addChild(lit);
            lit.texture = symSprite.texture;
            lit.tint = symLook.symbol.tint;
            strength(lit, winner.reel, winner.row + whole, light);
            lit.setFromMatrix(
              new PixiMatrix(
                sm.a * s,
                sm.b * s,
                sm.c * s,
                sm.d * s,
                cx + sm.tx * s,
                cy + sm.ty * s,
              ),
            );
            lit.visible = true;
            if (state.trackRoll && live.rolling) {
              fadeWinner(lit, winner.reel, winner.row + whole);
            }
            usedLight++;
          }
        }

        for (const slot of attachedFallbacks) {
          if (!nextFallbacks.has(slot)) {
            if (!slot.destroyed) winFallbackLayer.detach(slot);
            attachedFallbacks.delete(slot);
          }
        }
        for (const slot of nextFallbacks) {
          if (!attachedFallbacks.has(slot)) {
            winFallbackLayer.attach(slot);
            attachedFallbacks.add(slot);
          }
        }

        for (let col = 0; col < reels.length; col++) {
          reels[col]!.setSymbolPresentation(
            state.nonWinnerScale,
            hiddenByReel[col]!,
            promotedFallbacksByReel[col],
            othersBrightness,
            rowBrightness[col],
            dimColor,
          );
        }

        for (const [column, reel] of reels.entries()) {
          const brightness = lifted.get(column);
          reel.liftTall(
            brightness !== undefined
              ? { layer: winFallbackLayer, brightness, color: dimColor }
              : othersBrightness === undefined
                ? undefined
                : { brightness: othersBrightness, color: dimColor },
          );
        }

        for (let i = usedGlow; i < glowPool.length; i++) {
          glowPool[i]!.visible = false;
        }
        for (let i = usedSym; i < symbolPool.length; i++) {
          symbolPool[i]!.visible = false;
        }
        for (let i = usedLight; i < lightPool.length; i++) {
          lightPool[i]!.visible = false;
        }
        winWinnerLayer.visible =
          usedGlow > 0 ||
          usedSym > 0 ||
          attachedFallbacks.size > 0 ||
          lifted.size > 0;
        freeLayer.visible = usedFree > 0;
        changed();
      };

      /** The size that each winner may reach, worked out when the winners change. */
      let fitted:
        | {
            key: string;
            looks: unknown;
            grid: unknown;
            placed: unknown;
            sizes: Map<string, number>;
          }
        | undefined;
      const fitting = (
        winners: readonly SymbolWinCell[],
        idOf: (winner: SymbolWinCell) => string | undefined,
        looksMap: ReadonlyMap<string, SymbolLook>,
        full: number,
        free: boolean,
      ) => {
        const { opening, cells } = activeReelGrid;
        const open = [
          ...new Set(
            winners.map((w) => w.reel).filter((reel) => reels[reel]?.isOpen),
          ),
        ];
        const closed = winners.filter((w) => !open.includes(w.reel));
        const gap = gapIn(cells[0]?.[0] ?? opening, activeReelScale);
        const key = JSON.stringify([
          full,
          free,
          open,
          closed.map((w) => [w.reel, w.row, idOf(w)]),
        ]);
        if (
          fitted?.key === key &&
          fitted.looks === looksMap &&
          fitted.grid === activeReelGrid &&
          // Each layout has its own, also where the rows are the same.
          fitted.placed === activeReelScale
        ) {
          return fitted.sizes;
        }
        const placed = closed.map((winner) => {
          const cell = cells[winner.reel]?.[winner.row];
          const id = idOf(winner);
          return {
            winner,
            at: cell && {
              x: cell.x + cell.width / 2,
              y: cell.y + cell.height / 2,
            },
            solid: id === undefined ? undefined : looksMap.get(id)?.solid,
          };
        });
        const standing = open.flatMap((reel) => {
          const picture = reels[reel]!.standingPicture();
          const column = cells[reel];
          if (!picture || !column?.length) return [];
          const at = {
            x: column[0]!.x + column[0]!.width / 2,
            y: opening.y + opening.height / 2,
          };
          const { a, b, c, d, tx, ty } = picture.matrix;
          const solid = solidFor(
            picture.texture,
            new PixiMatrix(a, b, c, d, tx - at.x, ty - at.y),
          );
          return [{ reel, at, solid }];
        });
        const sizes = new Map<string, number>();
        for (const { winner, at, solid } of placed) {
          // What cannot be measured keeps its size, and so does what stands beside it.
          let fits = at && solid ? full : 1;
          if (at && solid) {
            for (const other of placed) {
              const across = Math.abs(other.winner.reel - winner.reel);
              const down = Math.abs(other.winner.row - winner.row);
              if (other.winner === winner || across > 1 || down > 1) continue;
              fits = Math.min(
                fits,
                other.at && other.solid
                  ? fitPair(solid, at, other.solid, other.at, full, gap)
                  : 1,
              );
            }
            for (const tall of standing) {
              if (Math.abs(tall.reel - winner.reel) !== 1) continue;
              fits = Math.min(
                fits,
                tall.solid
                  ? fitPair(solid, at, tall.solid, tall.at, full, gap, true)
                  : 1,
              );
            }
            if (!free) {
              fits = Math.min(fits, fitInside(solid, at, opening, full));
            }
          }
          sizes.set(`${winner.reel}:${winner.row}`, fits);
        }
        fitted = {
          key,
          looks: looksMap,
          grid: activeReelGrid,
          placed: activeReelScale,
          sizes,
        };
        return sizes;
      };

      for (const [col, reel] of reels.entries()) {
        reel.onRoll((frame) => {
          const live = reelLive[col]!;
          const prevRolling = live.rolling;
          const prevWhole = live.whole;
          const prevOffsetX = live.offsetX;
          const prevOffsetY = live.offsetY;
          const prevStopped = stoppedDuringFade[col]!;

          if (frame && frame !== "move" && !frame.settled) {
            live.rolling = true;
            live.whole = Math.floor(frame.distance);
            live.offsetX = reel.pose.x;
            live.offsetY = reel.pose.y;
          } else if (frame === "move") {
            live.rolling = reel.pose.x !== 0 || reel.pose.y !== 0;
            live.whole = 0;
            live.offsetX = reel.pose.x;
            live.offsetY = reel.pose.y;
          } else {
            live.rolling = false;
            live.whole = 0;
            live.offsetX = reel.pose.x;
            live.offsetY = reel.pose.y;
            if (activeSymbolWin?.trackRoll) {
              stoppedDuringFade[col] = true;
            }
          }

          if (
            !activeSymbolWin?.trackRoll ||
            (live.rolling === prevRolling &&
              live.whole === prevWhole &&
              live.offsetX === prevOffsetX &&
              live.offsetY === prevOffsetY &&
              stoppedDuringFade[col] === prevStopped)
          ) {
            return;
          }
          renderSymbolWin();
        });
      }

      symbolWinHooks = {
        setSymbolWin(next) {
          activeSymbolWin = next;
          renderSymbolWin();
        },
        prepareSymbolSolids() {
          ensureSymbolSolids();
        },
        prepareSymbolGlows() {
          ensureSymbolGlows();
          if (activeSymbolWin) renderSymbolWin();
        },
        onLookChanged() {
          if (activeSymbolWin) renderSymbolWin();
        },
      };
    }

    const findPart = (name: string) => {
      let level: readonly SceneElement[] = children;
      while (level.length > 0) {
        const matches = level.filter((child) => child.name === name);
        if (matches.length === 1) return elements.get(matches[0]!.id);
        if (matches.length > 1) return undefined;
        level = level.flatMap((child) => child.children);
      }
      return undefined;
    };

    const layoutGrids =
      kind === "reels"
        ? portraitGrid === reelGrid
          ? [reelGrid]
          : [reelGrid, portraitGrid]
        : portraitPlace
          ? [first.grid, portraitPlace.grid]
          : [first.grid];
    const part = new DrawnElement(
      sceneId,
      id,
      container,
      first.own,
      changed,
      reelGrid,
      reels,
      kind !== "overlay",
      symbolLooks,
      symbolHost,
      findPart,
      layoutGrids,
      gpuHooks,
      symbolWinHooks,
      (brightness) => {
        elementShades.set(id, brightness);
        if (current) applyLook(current);
        changed();
      },
    );
    // An element has its own art, or a child of the kind `artwork` holds it.
    const artwork = children.find((child) => child.kind === "artwork")?.id;
    part.artTextures = () =>
      [normal, ...looks.values()].flatMap((one) =>
        [one.landscape, one.portrait].flatMap((pictures) => {
          const picture =
            pictures.get(id) ??
            (artwork === undefined ? undefined : pictures.get(artwork));
          return picture ? [picture.texture] : [];
        }),
      );
    part.art = () => {
      const from = look[current!].has(id) ? id : artwork;
      const picture = from === undefined ? undefined : look[current!].get(from);
      if (!picture) return undefined;
      const { nodes } = currentSceneLayout();
      const within = relative(nodes.get(id)!.world, nodes.get(from!)!.world);
      return {
        texture: picture.texture,
        tint: shadedHex(from!, picture.tint),
        matrix: pixiMatrix(within).append(picture.matrix),
      };
    };
    if (liftLayer) container.addChild(liftLayer);
    elements.set(id, part);
    if (kind === "reels") reelsElement = part;

    const prepare = (measured: typeof landscape, current: SceneElement) => {
      const {
        own,
        scene: sceneBox,
        grid,
        node,
        mask: matrix,
        maskMatrix,
      } = measured.place(id);
      const above =
        parent === undefined ? undefined : measured.place(parent).node;
      const local = relative(above?.world ?? identity, node.world);
      const scaleX = Math.hypot(local.a, local.b);
      const scaleY = (local.a * local.d - local.b * local.c) / scaleX;
      const rotation = Math.atan2(local.b, local.a);
      const parentOpacity = above?.opacity ?? 1;
      const rest = {
        x: local.tx,
        y: local.ty,
        opacity:
          parentOpacity > 0
            ? node.opacity / parentOpacity
            : current.placement.opacity,
        visible: current.placement.visible,
      };
      const reelRest = { x: 0, y: 0, opacity: 1, visible: true };
      // How large one of the element's own units is drawn, in scene pixels.
      const placed = {
        x: Math.hypot(node.world.a, node.world.b),
        y: Math.hypot(node.world.c, node.world.d),
      };
      const selectedGrid = measured === landscape ? reelGrid : portraitGrid;
      const reelRests =
        measured === landscape ? landscapeReelRests : portraitReelRests;
      return () => {
        container.scale.set(scaleX, scaleY);
        container.rotation = rotation;
        if (mask instanceof Sprite && matrix) {
          mask.setFromMatrix(matrix);
          if (strips && maskMatrix && maskLocalBox) {
            // Fix the AlphaMask filter surface to the reel mask's actual opening so lights
            // or moving symbols never grow the masked container and trigger a new surface.
            const box = unionBox(
              first.grid.opening,
              boxThrough(maskMatrix, maskLocalBox),
            );
            const x0 = Math.floor(box.x) - 1;
            const y0 = Math.floor(box.y) - 1;
            const bounds = new Rectangle(
              x0,
              y0,
              Math.ceil(box.x + box.width) - x0 + 1,
              Math.ceil(box.y + box.height) - y0 + 1,
            );
            strips.boundsArea = bounds;
            drawWinSheetRect(bounds);
          }
        }
        if (activeReelGrid !== selectedGrid) {
          activeReelGrid = selectedGrid;
          if (mask instanceof Graphics) {
            drawOpening(selectedGrid);
            drawWinSheetRect(selectedGrid.opening);
          }
        }
        if (kind === "reels") activeReelScale = placed;
        part.grid = kind === "reels" ? selectedGrid : grid;
        part.setTransform(
          local,
          parent === undefined ? undefined : elements.get(parent),
        );
        part.setRest(
          kind === "reels" ? selectedGrid.opening : own,
          rest,
          sceneBox,
        );
        for (const [column, reel] of reels.entries()) {
          reel.setRest(reelRests[column]!, reelRest, sceneBox);
        }
      };
    };
    updates.landscape.push(prepare(landscape, element));
    if (portrait && portraitElement)
      updates.portrait.push(prepare(portrait, portraitElement));
    return container;
  }

  const container = new Container();
  container.addChild(
    ...scene.elements
      .map((element, i) =>
        build(element, scene.portrait?.elements[i], undefined),
      )
      .toReversed(),
  );
  const fronts = new Map<string, Container>();
  let screenFront: Container | undefined;
  const rigParents = new Map<string, Container>();
  const currentSceneLayout = () =>
    current === "portrait" && portrait ? portrait.layout : scene;
  const syncFront = (id: string, front: Container) => {
    const node = currentSceneLayout().nodes.get(id);
    if (!node || !invertible(node.world)) {
      front.visible = false;
      return;
    }
    front.visible = true;
    front.setFromMatrix(pixiMatrix(node.world).invert());
  };
  const detachBlend = (id: string) => {
    const overlay = blendArt.get(id);
    if (!overlay) return;
    overlay.removeFromParent();
    overlay.texture = Texture.EMPTY;
  };
  const applySpritePicture = (
    id: string,
    sprite: Sprite,
    picture: ArtPicture | undefined,
  ) => {
    detachBlend(id);
    sprite.visible = picture !== undefined;
    sprite.alpha = 1;
    if (!picture) {
      sprite.texture = Texture.EMPTY;
      return;
    }
    sprite.texture = picture.texture;
    sprite.tint = shadedHex(id, picture.tint);
    sprite.setFromMatrix(picture.matrix);
  };
  const pictureDiffers = (
    a: ArtPicture | undefined,
    b: ArtPicture | undefined,
  ) => {
    if (!a && !b) return false;
    if (!a || !b) return true;
    return (
      a.texture !== b.texture ||
      a.tint !== b.tint ||
      !sameMatrix(a.matrix, b.matrix)
    );
  };
  const computeDiffIds = (
    base: PreparedLook,
    top: PreparedLook,
    layout: LayoutName,
  ): string[] => {
    const ids: string[] = [];
    for (const id of art.keys()) {
      if (instantLookIds.has(id)) continue;
      if (pictureDiffers(base[layout].get(id), top[layout].get(id))) {
        ids.push(id);
      }
    }
    return ids;
  };
  const clearTransition = () => {
    if (!lookTransition) return false;
    lookTransition = undefined;
    for (const id of blendArt.keys()) detachBlend(id);
    return true;
  };
  const applyTransition = (layout: LayoutName) => {
    const active = lookTransition;
    if (!active) return;
    const u = Math.min(1, Math.max(0, active.u));
    const [baseAlpha, topAlpha] = lookFadeAlphas(u);
    const tintShare = smoothstep(u);

    for (const id of active.diffIds) {
      const sprite = art.get(id);
      if (!sprite) continue;
      const basePic = active.base[layout].get(id);
      const topPic = active.top[layout].get(id);
      if (!basePic && !topPic) {
        sprite.texture = Texture.EMPTY;
        sprite.visible = false;
        sprite.alpha = 1;
        detachBlend(id);
        continue;
      }
      if (basePic && !topPic) {
        sprite.alpha = 1 - tintShare;
        sprite.visible = sprite.alpha > 0;
        if (sprite.visible) {
          sprite.texture = basePic.texture;
          sprite.tint = shadedHex(id, basePic.tint);
          sprite.setFromMatrix(basePic.matrix);
        } else {
          sprite.texture = Texture.EMPTY;
        }
        detachBlend(id);
        continue;
      }
      if (!basePic && topPic) {
        sprite.alpha = tintShare;
        sprite.visible = sprite.alpha > 0;
        if (sprite.visible) {
          sprite.texture = topPic.texture;
          sprite.tint = shadedHex(id, topPic.tint);
          sprite.setFromMatrix(topPic.matrix);
        } else {
          sprite.texture = Texture.EMPTY;
        }
        detachBlend(id);
        continue;
      }
      if (
        basePic!.texture === topPic!.texture &&
        sameMatrix(basePic!.matrix, topPic!.matrix)
      ) {
        sprite.texture = basePic!.texture;
        sprite.setFromMatrix(basePic!.matrix);
        sprite.alpha = 1;
        sprite.visible = true;
        sprite.tint = shadedHex(
          id,
          basePic!.tint === topPic!.tint
            ? basePic!.tint
            : lerpHexTint(
                String(basePic!.tint),
                String(topPic!.tint),
                tintShare,
              ),
        );
        detachBlend(id);
        continue;
      }
      sprite.texture = basePic!.texture;
      sprite.tint = shadedHex(id, basePic!.tint);
      sprite.setFromMatrix(basePic!.matrix);
      sprite.alpha = baseAlpha;
      sprite.visible = baseAlpha > 0;
      if (topAlpha <= 0) {
        detachBlend(id);
        continue;
      }
      let overlay = blendArt.get(id);
      if (!overlay) {
        overlay = new Sprite();
        blendArt.set(id, overlay);
      }
      const parent = sprite.parent;
      if (parent) {
        const at = parent.getChildIndex(sprite) + 1;
        if (overlay.parent !== parent) {
          parent.addChildAt(overlay, at);
        } else if (parent.getChildIndex(overlay) !== at) {
          parent.setChildIndex(overlay, at);
        }
      }
      overlay.texture = topPic!.texture;
      overlay.tint = shadedHex(id, topPic!.tint);
      overlay.setFromMatrix(topPic!.matrix);
      overlay.alpha = topAlpha;
      overlay.visible = true;
      overlay.renderable = sprite.renderable;
    }
  };
  const applyLook = (layout: LayoutName) => {
    const baseLook = lookTransition ? lookTransition.base : look;
    for (const [id, sprite] of art) {
      const source = instantLookIds.has(id) ? look : baseLook;
      applySpritePicture(id, sprite, source[layout].get(id));
    }
    if (lookTransition) {
      const nextDiff = computeDiffIds(
        lookTransition.base,
        lookTransition.top,
        layout,
      );
      lookTransition.diffIds = nextDiff;
      for (const id of nextDiff) lookTransition.touchedIds.add(id);
      applyTransition(layout);
    }
  };
  let current: LayoutName | undefined;
  let lookId: string | undefined;
  /** Gives every part its new rest, and returns whether anything changed. */
  const turn = (tall: boolean) => {
    const next = tall && portrait ? "portrait" : "landscape";
    if (current === next) return false;
    current = next;
    for (const apply of updates[next]) apply();
    // After all of them, for a frame that only one layout shows.
    redrawOpening?.();
    applyLook(next);
    // An active win is drawn again for this layout's rows, placement and pictures.
    reelsElement?.lookChanged();
    for (const [id, front] of fronts) syncFront(id, front);
    return true;
  };
  turn(isPortrait);
  return {
    container,
    elements,
    reelsElement,
    art,
    turn,
    setLook(id: string | undefined) {
      const next = id === undefined ? normal : looks.get(id);
      if (!next) return;
      const wasTransitioning = clearTransition();
      if (next === look && !wasTransitioning) return;
      look = next;
      lookId = id;
      applyLook(current!);
      for (const part of elements.values()) part.lookChanged();
      changed();
    },
    setInstantLookIds(ids: ReadonlySet<string>) {
      instantLookIds = ids;
    },
    startLook(id: string | undefined) {
      const target = id === undefined ? normal : looks.get(id);
      if (!target) return;
      const layout = current!;
      const prevLook = look;
      look = target;
      lookId = id;

      // Motion-driven pieces and their followers take their new picture, place, and tint at once.
      for (const artId of instantLookIds) {
        const sprite = art.get(artId);
        if (sprite) applySpritePicture(artId, sprite, look[layout].get(artId));
      }

      if (lookTransition) {
        const { base, top, u, diffIds, touchedIds } = lookTransition;
        if (target === base) {
          lookTransition = {
            base,
            top,
            startU: u,
            endU: 0,
            u,
            legStart: 0,
            diffIds,
            touchedIds,
          };
        } else if (target === top) {
          lookTransition = {
            base,
            top,
            startU: u,
            endU: 1,
            u,
            legStart: 0,
            diffIds,
            touchedIds,
          };
        } else {
          // Third (or fourth) look mid-change: finish to the nearer end first, then ease to target.
          const nearEndU = u < 0.5 ? 0 : 1;
          const remaining = nearEndU === 0 ? u : 1 - u;
          if (remaining <= 0) {
            const mid = nearEndU === 0 ? base : top;
            for (const artId of diffIds) {
              const sprite = art.get(artId);
              if (sprite)
                applySpritePicture(artId, sprite, mid[layout].get(artId));
            }
            const nextDiff = computeDiffIds(mid, target, layout);
            for (const artId of nextDiff) touchedIds.add(artId);
            lookTransition = {
              base: mid,
              top: target,
              startU: 0,
              endU: 1,
              u: 0,
              legStart: 0,
              diffIds: nextDiff,
              touchedIds,
            };
          } else {
            const split = remaining / (remaining + 1);
            lookTransition = {
              base,
              top,
              startU: u,
              endU: nearEndU,
              u,
              legStart: 0,
              split,
              nextTarget: target,
              diffIds,
              touchedIds,
            };
          }
        }
      } else if (target !== prevLook) {
        const diffIds = computeDiffIds(prevLook, target, layout);
        if (diffIds.length > 0) {
          lookTransition = {
            base: prevLook,
            top: target,
            startU: 0,
            endU: 1,
            u: 0,
            legStart: 0,
            diffIds,
            touchedIds: new Set(diffIds),
          };
        }
      }
      if (lookTransition) applyTransition(layout);
      for (const part of elements.values()) part.lookChanged();
      changed();
    },
    stepLook(progress: number) {
      if (!lookTransition) return;
      const layout = current!;
      if (progress >= 1) {
        const touched = new Set(lookTransition.touchedIds);
        if (lookTransition.nextTarget) {
          const mid =
            lookTransition.endU === 0
              ? lookTransition.base
              : lookTransition.top;
          for (const id of computeDiffIds(
            mid,
            lookTransition.nextTarget,
            layout,
          )) {
            touched.add(id);
          }
        }
        clearTransition();
        for (const id of touched) {
          const sprite = art.get(id);
          if (sprite) applySpritePicture(id, sprite, look[layout].get(id));
        }
        changed();
        return;
      }
      if (
        lookTransition.split !== undefined &&
        lookTransition.nextTarget !== undefined
      ) {
        if (progress < lookTransition.split) {
          const legProgress = progress / lookTransition.split;
          lookTransition.u =
            lookTransition.startU +
            (lookTransition.endU - lookTransition.startU) * legProgress;
        } else {
          const mid =
            lookTransition.endU === 0
              ? lookTransition.base
              : lookTransition.top;
          for (const id of lookTransition.diffIds) {
            const sprite = art.get(id);
            if (sprite) applySpritePicture(id, sprite, mid[layout].get(id));
          }
          const nextDiff = computeDiffIds(
            mid,
            lookTransition.nextTarget,
            layout,
          );
          for (const id of nextDiff) lookTransition.touchedIds.add(id);
          const legStart = lookTransition.split;
          const leg2Span = 1 - legStart;
          const leg2Progress =
            leg2Span > 0
              ? Math.min(1, Math.max(0, (progress - legStart) / leg2Span))
              : 1;
          lookTransition = {
            base: mid,
            top: lookTransition.nextTarget,
            startU: 0,
            endU: 1,
            u: leg2Progress,
            legStart,
            diffIds: nextDiff,
            touchedIds: lookTransition.touchedIds,
          };
        }
      } else {
        const span = 1 - lookTransition.legStart;
        const legProgress =
          span > 0
            ? Math.min(
                1,
                Math.max(0, (progress - lookTransition.legStart) / span),
              )
            : 1;
        lookTransition.u =
          lookTransition.startU +
          (lookTransition.endU - lookTransition.startU) * legProgress;
      }
      applyTransition(layout);
      changed();
    },
    activeBlendIds(): string[] {
      const ids: string[] = [];
      for (const [id, sprite] of blendArt) {
        if (sprite.parent !== null) ids.push(id);
      }
      return ids;
    },
    dispose() {
      clearTransition();
      for (const cleanup of cleanupCallbacks.splice(0)) cleanup();
      for (const sprite of blendArt.values()) {
        if (!sprite.destroyed) sprite.destroy();
      }
      blendArt.clear();
      for (const node of detachedDisposables) {
        if (!node.destroyed) node.destroy({ children: true });
      }
      detachedDisposables.length = 0;
      if (!container.destroyed) container.destroy({ children: true });
    },
    /** Restores an artwork sprite's local transform to its current look/layout rest matrix. */
    resetArtTransform(id: string) {
      const sprite = art.get(id);
      const picture = look[current!].get(id);
      if (sprite && picture) sprite.setFromMatrix(picture.matrix);
    },
    /** Tells who listens. Call it after a turn, once the scene also has its new size. */
    layoutChanged() {
      for (const part of elements.values()) part.layoutChanged();
    },
    get layout() {
      return currentSceneLayout();
    },
    get layoutName(): LayoutName {
      return current!;
    },
    get lookId(): string | undefined {
      return lookId;
    },
    symbolSlot(column: number, row: number): SymbolCellSlot | undefined {
      return symbolSlots.get(slotKey(column, row));
    },
    onSymbolSlotChange(
      listener: (
        next: SymbolCellSlot | undefined,
        previous: SymbolCellSlot | undefined,
        column: number,
        row: number,
      ) => void,
    ): () => void {
      symbolSlotListeners.add(listener);
      return () => {
        symbolSlotListeners.delete(listener);
      };
    },
    symbolLook(id: string): SymbolLook | undefined {
      return symbolLooks().get(id);
    },
    get liftedLayer(): Container | undefined {
      return liftedLayer;
    },
    get reelGlowLayer(): RenderLayer | undefined {
      return reelGlowLayer;
    },
    /** Lazily creates the effect slot directly in front of an element, or the screen. */
    frontContainer(elementId?: string): Container | undefined {
      if (elementId === undefined) {
        if (!screenFront) {
          screenFront = new Container();
          container.addChild(screenFront);
        }
        return screenFront;
      }
      const part = elements.get(elementId);
      if (!part) return undefined;
      let front = fronts.get(elementId);
      if (!front) {
        const node = currentSceneLayout().nodes.get(elementId);
        if (!node || !invertible(node.world)) return undefined;
        front = new Container();
        part.container.addChild(front);
        fronts.set(elementId, front);
        syncFront(elementId, front);
      }
      return front.visible ? front : undefined;
    },
    /** Lazily creates the rig parent directly behind attached nodes for an element. */
    rigParent(
      elementId: string,
      afterChild?: Container,
    ): Container | undefined {
      const part = elements.get(elementId);
      if (!part) return undefined;
      let parent = rigParents.get(elementId);
      if (!parent) {
        parent = new Container();
        const at = afterChild
          ? part.container.children.indexOf(afterChild)
          : -1;
        // Insert right after the element's own art / replaced children, behind `#attached`.
        const index =
          at >= 0 ? at + 1 : Math.max(0, part.container.children.length - 1);
        part.container.addChildAt(parent, index);
        rigParents.set(elementId, parent);
      }
      return parent;
    },
  };
}
