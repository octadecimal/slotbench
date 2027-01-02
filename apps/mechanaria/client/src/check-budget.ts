import type { Library } from "mechanaria-engine-core/contract";
import type { Game } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { resolveGraph, type ResolvedGroup } from "mechanaria-engine-core/graph";
import { clock } from "mechanaria-engine-core/systems/clock";
import { assets } from "mechanaria-engine-core/systems/frontend/assets";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import { input } from "mechanaria-engine-core/systems/frontend/input";
import { network } from "mechanaria-engine-core/systems/frontend/network";
import {
  restingReelSymbol,
  stage,
  symbolGlowDimensions,
  trailRise,
  type Box,
  type Shape,
  type StageSnapshot,
} from "mechanaria-engine-core/systems/frontend/stage";
import { toMinorUnits, type RecordedRound } from "mechanaria-engine-core/wire";
import type { Matrix } from "@slotbench/scene";
import { fitFrameBox, momentAt } from "mechanaria-engine-frontend/motion";
import {
  reelStripPadding,
  restBoxes,
  symbolSmearRadius,
  type Scene,
  type SceneLayout,
  type SceneElement,
} from "mechanaria-engine-frontend/scene";

function multiplyMatrix(a: Matrix, b: Matrix): Matrix {
  return {
    a: a.a * b.a + a.c * b.b,
    b: a.b * b.a + a.d * b.b,
    c: a.a * b.c + a.c * b.d,
    d: a.b * b.c + a.d * b.d,
    tx: a.a * b.tx + a.c * b.ty + a.tx,
    ty: a.b * b.tx + a.d * b.ty + a.ty,
  };
}

function scaleBoxAround(
  box: Box,
  center: { readonly x: number; readonly y: number },
  scale: number,
): Box {
  if (scale === 1) return box;
  const x0 = center.x + (box.x - center.x) * scale;
  const y0 = center.y + (box.y - center.y) * scale;
  const x1 = center.x + (box.x + box.width - center.x) * scale;
  const y1 = center.y + (box.y + box.height - center.y) * scale;
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0),
  };
}

function boxThrough(m: Matrix, box: Box): Box {
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.width;
  const y1 = box.y + box.height;
  const xs = [
    m.a * x0 + m.c * y0 + m.tx,
    m.a * x1 + m.c * y0 + m.tx,
    m.a * x0 + m.c * y1 + m.tx,
    m.a * x1 + m.c * y1 + m.tx,
  ];
  const ys = [
    m.b * x0 + m.d * y0 + m.ty,
    m.b * x1 + m.d * y0 + m.ty,
    m.b * x0 + m.d * y1 + m.ty,
    m.b * x1 + m.d * y1 + m.ty,
  ];
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return {
    x: minX,
    y: minY,
    width: Math.max(...xs) - minX,
    height: Math.max(...ys) - minY,
  };
}
import { scenesOf } from "./game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "./headless-game.ts";
import { registry } from "./registry.ts";

/** Pixel metadata for a decoded image, supplied by Node callers (or tests). */
export interface ImagePixelInfo {
  readonly width: number;
  readonly height: number;
  /** Number of pixels with alpha > 0. Zero means a completely transparent stand-in. */
  readonly opaquePixels: number;
  /** Tight bounding box of pixels with alpha > 0, in image pixels. */
  readonly contentBox?: Box | undefined;
  /** Tight bounding box of non-zero luminance/coverage pixels (for grayscale reel masks). */
  readonly maskBox?: Box | undefined;
}

export type LayerKind =
  | "sprite"
  | "symbol"
  | "symbol-shadow"
  | "mask"
  | "filter"
  | "shape"
  | "text"
  | "glow"
  | "particles"
  | "frames"
  | "look-blend";

export interface LayerEntry {
  readonly name: string;
  readonly kind: LayerKind;
  /** Clamped rectangle on the canvas, in scene pixels. */
  readonly box: Box;
  /** Fraction of canvas area covered by this layer (`0..1`). */
  readonly coverage: number;
  /** `2` when drawn through an intermediate surface (filter or image mask); `1` otherwise. */
  readonly multiplier: 1 | 2;
  /** Effective canvas-coverage cost (`coverage * multiplier`). */
  readonly cost: number;
  readonly note?: string | undefined;
}

export interface MomentBudgetReport {
  readonly layout: "landscape" | "portrait";
  readonly look: string;
  readonly moment: string;
  readonly limit: number;
  readonly totalCost: number;
  readonly layers: readonly LayerEntry[];
}

export interface BudgetCheckInput {
  readonly game: Game;
  readonly scene: Scene;
  readonly rounds: ReadonlyMap<string, RecordedRound>;
  readonly math?: { readonly rounds: readonly RecordedRound[] } | undefined;
  readonly imageInfo?: ReadonlyMap<string, ImagePixelInfo> | undefined;
  readonly extraLibraries?: readonly Library[] | undefined;
}

export interface BudgetCheckOptions {
  /** Whether the stage skips drawing empty transparent stand-in textures. */
  readonly skipEmptyStandIns?: boolean | undefined;
  /** Whether the stage crops soft image masks to their non-empty content box. */
  readonly cropReelMask?: boolean | undefined;
  /** Maximum total canvas-coverage multiplier at rest (default `4`). */
  readonly restLimit?: number | undefined;
  /** Maximum total canvas-coverage multiplier at any moment (default `6`). */
  readonly peakLimit?: number | undefined;
  /** Maximum allowed source-to-drawn pixel ratio per axis (default `2.5`). */
  readonly maxOverscale?: number | undefined;
}

interface ResolvedBudgetOptions {
  readonly skipEmptyStandIns: boolean;
  readonly cropReelMask: boolean;
  readonly restLimit: number;
  readonly peakLimit: number;
  readonly maxOverscale: number;
}

export interface BudgetCheckResult {
  readonly moments: readonly MomentBudgetReport[];
  readonly problems: readonly string[];
}

function clampToCanvas(box: Box, width: number, height: number): Box {
  const x0 = Math.max(0, Math.min(width, box.x));
  const y0 = Math.max(0, Math.min(height, box.y));
  const x1 = Math.max(x0, Math.min(width, box.x + box.width));
  const y1 = Math.max(y0, Math.min(height, box.y + box.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function makeLayer(
  name: string,
  kind: LayerKind,
  rawBox: Box,
  canvasWidth: number,
  canvasHeight: number,
  multiplier: 1 | 2 = 1,
  note?: string,
): LayerEntry | undefined {
  const box = clampToCanvas(rawBox, canvasWidth, canvasHeight);
  const canvasArea = canvasWidth * canvasHeight;
  if (canvasArea <= 0 || box.width <= 0 || box.height <= 0) return undefined;
  const coverage = (box.width * box.height) / canvasArea;
  return {
    name,
    kind,
    box,
    coverage,
    multiplier,
    cost: coverage * multiplier,
    ...(note !== undefined && { note }),
  };
}

function shapeLocalBox(shape: Shape): Box {
  switch (shape.shape) {
    case "rectangle":
    case "ellipse":
    case "corners":
      return {
        x: shape.x,
        y: shape.y,
        width: shape.width,
        height: shape.height,
      };
    case "stamp": {
      const sx = shape.scaleX ?? 1;
      const sy = shape.scaleY ?? 1;
      const raw: Box = {
        x: shape.x + shape.bounds.x * sx,
        y: shape.y + shape.bounds.y * sy,
        width: shape.bounds.width * sx,
        height: shape.bounds.height * sy,
      };
      if (!shape.clip) return raw;
      const x0 = Math.max(raw.x, shape.clip.x);
      const y0 = Math.max(raw.y, shape.clip.y);
      const x1 = Math.min(raw.x + raw.width, shape.clip.x + shape.clip.width);
      const y1 = Math.min(raw.y + raw.height, shape.clip.y + shape.clip.height);
      return {
        x: x0,
        y: y0,
        width: Math.max(0, x1 - x0),
        height: Math.max(0, y1 - y0),
      };
    }
    case "polygon": {
      if (shape.points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of shape.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      return {
        x: minX,
        y: minY,
        width: Math.max(0, maxX - minX),
        height: Math.max(0, maxY - minY),
      };
    }
  }
}

function isPrebakedRunningLight(shape: Shape): boolean {
  return (
    shape.shape === "rectangle" &&
    shape.blend === "add" &&
    shape.dash !== undefined &&
    shape.shadow !== undefined &&
    typeof shape.line === "string"
  );
}

function isPrebakedSheen(shape: Shape): boolean {
  return (
    shape.shape === "rectangle" &&
    shape.blend === "add" &&
    typeof shape.fill === "object" &&
    shape.fill.kind === "linear"
  );
}

function walkElements(
  elements: readonly SceneElement[],
  visit: (element: SceneElement, parentVisible: boolean) => void,
  parentVisible = true,
) {
  for (const el of elements) {
    const visible = parentVisible && el.placement.visible;
    visit(el, visible);
    walkElements(el.children, visit, visible);
  }
}

function layoutFor(
  scene: Scene,
  layoutName: "landscape" | "portrait",
  lookId?: string,
): SceneLayout {
  if (lookId && scene.looks?.has(lookId)) {
    const entry = scene.looks.get(lookId)!;
    return layoutName === "portrait" && entry.portrait
      ? entry.portrait
      : entry.landscape;
  }
  return layoutName === "portrait" && scene.portrait ? scene.portrait : scene;
}

function isEmptyImage(
  imageId: string,
  imageInfo?: ReadonlyMap<string, ImagePixelInfo>,
): boolean {
  const info = imageInfo?.get(imageId);
  return info !== undefined && info.opaquePixels === 0;
}

function snapshotElementVisible(
  layout: SceneLayout,
  snapshot: StageSnapshot | undefined,
  sceneId: string,
  id: string,
  parentMap: ReadonlyMap<string, string>,
): boolean {
  let cur: string | undefined = id;
  while (cur !== undefined) {
    const snapEl = snapshot?.scenes[sceneId]?.elements[cur];
    if (snapEl) {
      if (!snapEl.pose.visible || snapEl.pose.opacity <= 0.001) return false;
    } else {
      const node = layout.nodes.get(cur);
      if (!node || !node.visible || node.opacity <= 0.001) return false;
    }
    cur = parentMap.get(cur);
  }
  return true;
}

function buildParentMap(
  elements: readonly SceneElement[],
): Map<string, string> {
  const map = new Map<string, string>();
  const walk = (list: readonly SceneElement[], parent?: string) => {
    for (const el of list) {
      if (parent !== undefined) map.set(el.id, parent);
      walk(el.children, el.id);
    }
  };
  walk(elements);
  return map;
}

interface DrawnSizeTracker {
  readonly layerName: string;
  readonly srcW: number;
  readonly srcH: number;
  maxW: number;
  maxH: number;
}

export function measureMomentLayers(args: {
  readonly scene: Scene;
  readonly layoutName: "landscape" | "portrait";
  readonly lookId: string | undefined;
  readonly transitionBaseLookId?: string | undefined;
  readonly snapshot?: StageSnapshot | undefined;
  readonly imageInfo?: ReadonlyMap<string, ImagePixelInfo> | undefined;
  readonly options: ResolvedBudgetOptions;
  readonly moment: string;
  readonly activeMotionClips?: readonly {
    readonly clipName: string;
    readonly elapsed?: number;
    readonly position?: { readonly column: number; readonly row: number };
  }[];
  readonly problems: Set<string>;
  readonly drawnSizes?: Map<string, DrawnSizeTracker> | undefined;
}): MomentBudgetReport {
  const {
    scene,
    layoutName,
    lookId,
    transitionBaseLookId,
    snapshot,
    imageInfo,
    options,
    moment,
    activeMotionClips = [],
    problems,
    drawnSizes,
  } = args;
  const recordDrawnSize = (
    imageId: string,
    layerName: string,
    srcW: number,
    srcH: number,
    drawnW: number,
    drawnH: number,
  ) => {
    if (!drawnSizes) return;
    const prev = drawnSizes.get(imageId);
    if (!prev) {
      drawnSizes.set(imageId, {
        layerName,
        srcW,
        srcH,
        maxW: drawnW,
        maxH: drawnH,
      });
    } else {
      if (drawnW > prev.maxW) prev.maxW = drawnW;
      if (drawnH > prev.maxH) prev.maxH = drawnH;
    }
  };
  const layout = layoutFor(scene, layoutName, lookId);
  const scaledRows =
    scene.portrait !== undefined &&
    scene.portrait.grid.opening.height !== scene.grid.opening.height;
  const { width: canvasW, height: canvasH } = layout.size;
  const parentMap = buildParentMap(layout.elements);
  const layers: LayerEntry[] = [];

  const pushLayer = (entry: LayerEntry | undefined) => {
    if (entry) layers.push(entry);
  };

  /** How large an open reel draws the art of this element. */
  const recordTall = (id: string, reel: Box) => {
    walkElements(layout.elements, (el) => {
      if (el.id !== id) return;
      walkElements([el], (part) => {
        const sprite = layout.elementSprites.get(part.id);
        if (!sprite || isEmptyImage(sprite.imageId, imageInfo)) return;
        const box = boxThrough(sprite.transform, {
          x: 0,
          y: 0,
          width: sprite.size.width,
          height: sprite.size.height,
        });
        const scale = Math.min(
          reel.width / box.width,
          reel.height / box.height,
        );
        const info = imageInfo?.get(sprite.imageId);
        recordDrawnSize(
          sprite.imageId,
          `tall:${id} (${sprite.imageId})`,
          info?.width ?? sprite.size.width,
          info?.height ?? sprite.size.height,
          box.width * scale,
          box.height * scale,
        );
      });
    });
  };

  // 1. Element artwork sprites (and look-transition blend overlays)
  const baseLayout =
    transitionBaseLookId !== undefined
      ? layoutFor(
          scene,
          layoutName,
          transitionBaseLookId === "normal" ? undefined : transitionBaseLookId,
        )
      : undefined;

  walkElements(layout.elements, (el) => {
    const visible = snapshotElementVisible(
      layout,
      snapshot,
      scene.id,
      el.id,
      parentMap,
    );
    if (!visible) return;
    const sprite = layout.elementSprites.get(el.id);
    if (sprite) {
      const empty = isEmptyImage(sprite.imageId, imageInfo);
      if (!(empty && options.skipEmptyStandIns)) {
        const worldBox = boxThrough(sprite.transform, {
          x: 0,
          y: 0,
          width: sprite.size.width,
          height: sprite.size.height,
        });
        pushLayer(
          makeLayer(
            `element:${el.id} (${sprite.imageId})`,
            "sprite",
            worldBox,
            canvasW,
            canvasH,
            1,
            empty ? "empty stand-in" : undefined,
          ),
        );

        // Track largest drawn size per image across layouts (overscale checked once across all layouts).
        const info = imageInfo?.get(sprite.imageId);
        const srcW = info?.width ?? sprite.size.width;
        const srcH = info?.height ?? sprite.size.height;
        if (
          !empty &&
          srcW > 1 &&
          srcH > 1 &&
          worldBox.width > 0 &&
          worldBox.height > 0
        ) {
          recordDrawnSize(
            sprite.imageId,
            `element:${el.id} (${sprite.imageId})`,
            srcW,
            srcH,
            worldBox.width,
            worldBox.height,
          );
        }

        // Look-transition overlay when image differs from base look.
        if (baseLayout) {
          const baseSprite = baseLayout.elementSprites.get(el.id);
          if (baseSprite && baseSprite.imageId !== sprite.imageId) {
            pushLayer(
              makeLayer(
                `look-blend:${el.id} (${baseSprite.imageId}->${sprite.imageId})`,
                "look-blend",
                worldBox,
                canvasW,
                canvasH,
                1,
              ),
            );
          }
        }
      }
    }

    // 2. Reels + reel mask
    if (el.kind === "reels") {
      const reelsNode = layout.nodes.get(el.id);
      const cellWorldBoxes = layout.cells.map((cell) =>
        boxThrough(cell.transform, {
          x: 0,
          y: 0,
          width: cell.size.width,
          height: cell.size.height,
        }),
      );
      const openingWorld: Box =
        cellWorldBoxes.length > 0
          ? (() => {
              let minX = Infinity;
              let minY = Infinity;
              let maxX = -Infinity;
              let maxY = -Infinity;
              for (const b of cellWorldBoxes) {
                if (b.x < minX) minX = b.x;
                if (b.y < minY) minY = b.y;
                if (b.x + b.width > maxX) maxX = b.x + b.width;
                if (b.y + b.height > maxY) maxY = b.y + b.height;
              }
              return {
                x: minX,
                y: minY,
                width: maxX - minX,
                height: maxY - minY,
              };
            })()
          : layout.grid.opening;
      let maskMultiplier: 1 | 2 = 1;
      if (layout.reelClip?.imageId) {
        maskMultiplier = 2;
        const maskId = layout.reelClip.imageId;
        const maskInfo = imageInfo?.get(maskId);
        const maskBounds = maskInfo?.maskBox ?? maskInfo?.contentBox;
        const localMaskBox: Box =
          options.cropReelMask && maskBounds
            ? maskBounds
            : {
                x: 0,
                y: 0,
                width: layout.reelClip.size.width,
                height: layout.reelClip.size.height,
              };
        const maskWorld = boxThrough(layout.reelClip.transform, localMaskBox);
        const maskLayer = makeLayer(
          `reel-mask:${maskId}`,
          "mask",
          maskWorld,
          canvasW,
          canvasH,
          1,
          options.cropReelMask && maskBounds
            ? "cropped image mask intermediate"
            : "uncropped image mask intermediate",
        );
        pushLayer(maskLayer);
        // Check if reel mask covers the whole screen (much larger than the reel opening).
        const openingArea = Math.max(
          1,
          openingWorld.width * openingWorld.height,
        );
        const maskClamped = clampToCanvas(maskWorld, canvasW, canvasH);
        const maskArea = maskClamped.width * maskClamped.height;
        if (
          maskArea > openingArea * 1.8 &&
          maskArea / (canvasW * canvasH) > 0.5
        ) {
          problems.add(
            `${layoutName}/${moment}: layer reel-mask:${maskId} masks ${((maskArea / (canvasW * canvasH)) * 100).toFixed(0)}% of the canvas (${(maskArea / openingArea).toFixed(1)}x the reel opening).`,
          );
        }
      }

      // Symbols & symbol shadows inside the reel opening
      const reelSnap = snapshot?.scenes[scene.id]?.elements[el.id];
      const sw = reelSnap?.symbolWin;
      const winnerByIdx = new Map<
        number,
        NonNullable<typeof sw>["winners"][number]
      >();
      if (sw) {
        for (const winner of sw.winners) {
          winnerByIdx.set(
            winner.row * layout.grid.columns + winner.reel,
            winner,
          );
        }
      }
      const localGrid = restBoxes(scaledRows ? layout : scene).get(el.id)?.grid;
      const strip = scaledRows ? [...layout.symbols.keys()] : [];
      const clipToOpening = (rawBox: Box): Box => ({
        x: Math.max(rawBox.x, openingWorld.x),
        y: Math.max(rawBox.y, openingWorld.y),
        width: Math.max(
          0,
          Math.min(
            rawBox.x + rawBox.width,
            openingWorld.x + openingWorld.width,
          ) - Math.max(rawBox.x, openingWorld.x),
        ),
        height: Math.max(
          0,
          Math.min(
            rawBox.y + rawBox.height,
            openingWorld.y + openingWorld.height,
          ) - Math.max(rawBox.y, openingWorld.y),
        ),
      });
      const mapSnapBoxToLocal = (
        snapBox: Box,
        snapCell: Box,
        cellLocal: Box,
      ): Box => ({
        x:
          cellLocal.x +
          ((snapBox.x - snapCell.x) / Math.max(1e-6, snapCell.width)) *
            cellLocal.width,
        y:
          cellLocal.y +
          ((snapBox.y - snapCell.y) / Math.max(1e-6, snapCell.height)) *
            cellLocal.height,
        width:
          (snapBox.width / Math.max(1e-6, snapCell.width)) * cellLocal.width,
        height:
          (snapBox.height / Math.max(1e-6, snapCell.height)) * cellLocal.height,
      });
      const insideCell = (cell: Box, share: number): Box => ({
        x: cell.x + (cell.width * (1 - share)) / 2,
        y: cell.y + (cell.height * (1 - share)) / 2,
        width: cell.width * share,
        height: cell.height * share,
      });
      const liveCellAt = (
        col: number,
        row: number,
        cellLocal: Box | undefined,
      ): {
        readonly hasLiveSnap: boolean;
        readonly symbol: string | undefined;
        readonly shapes: readonly {
          readonly shape: Shape;
          readonly box: Box;
        }[];
        readonly texts: readonly {
          readonly text: string;
          readonly box: Box;
        }[];
      } => {
        const snapReel = reelSnap?.reels[col];
        if (snapReel && layout.grid.rows > 0) {
          const cellH = snapReel.rest.height / layout.grid.rows;
          const snapCell: Box = {
            x: snapReel.rest.x,
            y: snapReel.rest.y + row * cellH,
            width: snapReel.rest.width,
            height: cellH,
          };
          const expectedY = snapCell.y + cellH * 0.5;
          let foundSlot = false;
          let symbol: string | undefined;
          const shapes: { readonly shape: Shape; readonly box: Box }[] = [];
          const texts: { readonly text: string; readonly box: Box }[] = [];
          for (const att of snapReel.attached) {
            if ("center" in att) {
              if (Math.abs(att.center.y - expectedY) < cellH * 0.25) {
                foundSlot = true;
                symbol = att.symbol;
              }
            } else if ("shapes" in att) {
              if (!cellLocal) continue;
              for (const shape of att.shapes) {
                const sb = shapeLocalBox(shape);
                const cy = sb.y + sb.height / 2;
                if (cy >= snapCell.y && cy < snapCell.y + snapCell.height) {
                  shapes.push({
                    shape,
                    box: mapSnapBoxToLocal(sb, snapCell, cellLocal),
                  });
                }
              }
            } else if ("text" in att && att.text !== "") {
              if (!cellLocal) continue;
              const within =
                typeof att.look.within === "object"
                  ? att.look.within
                  : undefined;
              const matchesRow =
                att.look.slot !== undefined
                  ? att.look.slot.row === row
                  : within !== undefined &&
                    within.y + within.height / 2 >= snapCell.y &&
                    within.y + within.height / 2 < snapCell.y + snapCell.height;
              if (matchesRow) {
                texts.push({
                  text: att.text,
                  box: mapSnapBoxToLocal(
                    within ?? snapCell,
                    snapCell,
                    cellLocal,
                  ),
                });
              }
            }
          }
          if (foundSlot || shapes.length > 0 || texts.length > 0) {
            return { hasLiveSnap: true, symbol, shapes, texts };
          }
        }
        return {
          hasLiveSnap: false,
          symbol:
            strip.length > 0
              ? (restingReelSymbol(
                  layout.grid.rest[col] ?? [],
                  layout.grid.rows,
                  strip,
                  row,
                ) ?? undefined)
              : layout.grid.rest[col]?.[row],
          shapes: [],
          texts: [],
        };
      };
      const cellCenterAt = (idx: number, fallback: Box) => {
        const ref = cellWorldBoxes[idx] ?? fallback;
        return { x: ref.x + ref.width / 2, y: ref.y + ref.height / 2 };
      };
      const cellCount = layout.grid.columns * layout.grid.rows;
      const hasLiveGrid =
        localGrid !== undefined && reelsNode !== undefined && cellCount > 0;
      if (hasLiveGrid) {
        const shadowJobs: {
          readonly imageId: string;
          readonly width: number;
          readonly height: number;
          readonly rawBox: Box;
        }[] = [];
        const stripPadding = reelStripPadding(scene);
        const cellHeightLocal =
          localGrid.opening.height / Math.max(1, layout.grid.rows);
        const smearRadius =
          symbolSmearRadius(
            layout.grid.opening.height / Math.max(1, layout.grid.rows),
          ) * Math.hypot(reelsNode.world.b, reelsNode.world.d);
        const resized = scaledRows && layoutName === "portrait";
        const reelMetrics = Array.from(
          { length: layout.grid.columns },
          (_, col) => {
            const snapReel = reelSnap?.reels[col];
            const localOffsetY =
              snapReel && snapReel.rest.height > 0
                ? (snapReel.pose.y / snapReel.rest.height) *
                  localGrid.opening.height
                : 0;
            const blur = snapReel?.blur ?? 0;
            const trail = snapReel?.trail ?? 0;
            return {
              localOffsetY,
              blur,
              trail,
              maxAbove:
                blur > 0
                  ? stripPadding.blurAbove
                  : localOffsetY > 1e-3
                    ? stripPadding.above
                    : scaledRows
                      ? stripPadding.above - 1
                      : 0,
              maxBelow:
                blur > 0
                  ? stripPadding.blurBelow
                  : localOffsetY < -1e-3 || trail > 0
                    ? stripPadding.below
                    : scaledRows
                      ? stripPadding.below
                      : 0,
            };
          },
        );
        const rowOrder = [
          ...Array.from({ length: layout.grid.rows }, (_, r) => r),
          ...Array.from({ length: stripPadding.blurAbove }, (_, i) => -(i + 1)),
          ...Array.from(
            { length: stripPadding.blurBelow },
            (_, i) => layout.grid.rows + i,
          ),
        ];
        for (const row of rowOrder) {
          const inGrid = row >= 0 && row < layout.grid.rows;
          for (let col = 0; col < layout.grid.columns; col++) {
            const { localOffsetY, blur, trail, maxAbove, maxBelow } =
              reelMetrics[col]!;
            if (row < 0 && -row > maxAbove) continue;
            if (
              row >= layout.grid.rows &&
              row - layout.grid.rows + 1 > maxBelow
            )
              continue;
            const idx = row * layout.grid.columns + col;
            const winner = inGrid ? winnerByIdx.get(idx) : undefined;
            const topCell = localGrid.cells[col]?.[0];
            const baseCell = inGrid
              ? localGrid.cells[col]?.[row]
              : topCell
                ? { ...topCell, y: topCell.y + row * cellHeightLocal }
                : undefined;
            const cellLocal = baseCell
              ? { ...baseCell, y: baseCell.y + localOffsetY }
              : undefined;
            const live = liveCellAt(col, row, cellLocal);
            const symbolId = winner?.symbol ?? live.symbol;
            const symLook =
              symbolId !== undefined ? layout.symbols.get(symbolId) : undefined;
            const symbolScale = sw
              ? winner
                ? (winner.scale ?? 1)
                : sw.nonWinnerScale
              : 1;
            if (symLook && cellLocal) {
              const cxLocal = cellLocal.x + cellLocal.width / 2;
              const cyLocal = cellLocal.y + cellLocal.height / 2;
              const sm = symLook.symbol.transform;
              const worldMatrix = multiplyMatrix(reelsNode.world, {
                a: sm.a * symbolScale,
                b: sm.b * symbolScale,
                c: sm.c * symbolScale,
                d: sm.d * symbolScale,
                tx: cxLocal + sm.tx * symbolScale,
                ty: cyLocal + sm.ty * symbolScale,
              });
              const rawBox = boxThrough(worldMatrix, {
                x: 0,
                y: 0,
                width: symLook.symbol.width,
                height: symLook.symbol.height,
              });
              if (blur < 1) {
                const clipped = clipToOpening(rawBox);
                if (clipped.width > 0 && clipped.height > 0) {
                  pushLayer(
                    makeLayer(
                      `symbol:${symLook.symbol.id}`,
                      "symbol",
                      clipped,
                      canvasW,
                      canvasH,
                      maskMultiplier,
                    ),
                  );
                }
              }
              if (trail > 0) {
                // The faint copy is a second picture of the symbol, higher up.
                const raised = clipToOpening(
                  boxThrough(
                    {
                      ...worldMatrix,
                      tx:
                        worldMatrix.tx -
                        reelsNode.world.c * trailRise * cellHeightLocal,
                      ty:
                        worldMatrix.ty -
                        reelsNode.world.d * trailRise * cellHeightLocal,
                    },
                    {
                      x: 0,
                      y: 0,
                      width: symLook.symbol.width,
                      height: symLook.symbol.height,
                    },
                  ),
                );
                if (raised.width > 0 && raised.height > 0) {
                  pushLayer(
                    makeLayer(
                      `symbol-trail:${symLook.symbol.id}`,
                      "symbol",
                      raised,
                      canvasW,
                      canvasH,
                      maskMultiplier,
                    ),
                  );
                }
              }
              if (blur > 0) {
                const symbolHeight = symLook.symbol.height * sm.d;
                const smear = resized
                  ? smearRadius *
                    symbolScale *
                    (symbolHeight / Math.max(1, Math.round(symbolHeight)))
                  : smearRadius;
                const clippedBlur = clipToOpening({
                  x: rawBox.x,
                  y: rawBox.y - smear,
                  width: rawBox.width,
                  height: rawBox.height + smear * 2,
                });
                if (clippedBlur.width > 0 && clippedBlur.height > 0) {
                  pushLayer(
                    makeLayer(
                      `symbol-blur:${symLook.symbol.id}`,
                      "symbol",
                      clippedBlur,
                      canvasW,
                      canvasH,
                      maskMultiplier,
                    ),
                  );
                }
              }
              const info = imageInfo?.get(symLook.symbol.id);
              const srcW = info?.width ?? symLook.symbol.width;
              const srcH = info?.height ?? symLook.symbol.height;
              if (
                srcW > 1 &&
                srcH > 1 &&
                rawBox.width > 0 &&
                rawBox.height > 0
              ) {
                recordDrawnSize(
                  symLook.symbol.id,
                  `symbol:${symLook.symbol.id}`,
                  srcW,
                  srcH,
                  rawBox.width,
                  rawBox.height,
                );
              }
              if (symLook.shadow) {
                const shScale = sw ? sw.nonWinnerScale : 1;
                const shm = symLook.shadow.transform;
                const shWorld = multiplyMatrix(reelsNode.world, {
                  a: shm.a * shScale,
                  b: shm.b * shScale,
                  c: shm.c * shScale,
                  d: shm.d * shScale,
                  tx: cxLocal + shm.tx * shScale,
                  ty: cyLocal + shm.ty * shScale,
                });
                const shBox = boxThrough(shWorld, {
                  x: 0,
                  y: 0,
                  width: symLook.shadow.width,
                  height: symLook.shadow.height,
                });
                const shClipped = clipToOpening(shBox);
                if (shClipped.width > 0 && shClipped.height > 0) {
                  shadowJobs.push({
                    imageId: symLook.shadow.id,
                    width: symLook.shadow.width,
                    height: symLook.shadow.height,
                    rawBox: shBox,
                  });
                }
              }
            } else if (cellLocal && inGrid) {
              const centerLocal = {
                x: cellLocal.x + cellLocal.width / 2,
                y: cellLocal.y + cellLocal.height / 2,
              };
              if (live.hasLiveSnap) {
                for (const entry of live.shapes) {
                  const scaled = scaleBoxAround(
                    entry.box,
                    centerLocal,
                    symbolScale,
                  );
                  pushLayer(
                    makeLayer(
                      `symbol-shape:${el.id}:${entry.shape.shape}`,
                      "shape",
                      clipToOpening(boxThrough(reelsNode.world, scaled)),
                      canvasW,
                      canvasH,
                      maskMultiplier,
                    ),
                  );
                }
                for (const entry of live.texts) {
                  const scaled = scaleBoxAround(
                    entry.box,
                    centerLocal,
                    symbolScale,
                  );
                  pushLayer(
                    makeLayer(
                      `symbol-text:${el.id}`,
                      "text",
                      clipToOpening(boxThrough(reelsNode.world, scaled)),
                      canvasW,
                      canvasH,
                      maskMultiplier,
                      entry.text,
                    ),
                  );
                }
              } else if (symbolId !== undefined) {
                const shapeBox = scaleBoxAround(
                  insideCell(cellLocal, 0.8),
                  centerLocal,
                  symbolScale,
                );
                pushLayer(
                  makeLayer(
                    `symbol-shape:${el.id}:fallback`,
                    "shape",
                    clipToOpening(boxThrough(reelsNode.world, shapeBox)),
                    canvasW,
                    canvasH,
                    maskMultiplier,
                  ),
                );
                const textBox = scaleBoxAround(
                  insideCell(cellLocal, 0.66),
                  centerLocal,
                  symbolScale,
                );
                pushLayer(
                  makeLayer(
                    `symbol-text:${el.id}`,
                    "text",
                    clipToOpening(boxThrough(reelsNode.world, textBox)),
                    canvasW,
                    canvasH,
                    maskMultiplier,
                    symbolId,
                  ),
                );
              }
            }
          }
        }
        for (const sh of shadowJobs) {
          pushLayer(
            makeLayer(
              `symbol-shadow:${sh.imageId}`,
              "symbol-shadow",
              clipToOpening(sh.rawBox),
              canvasW,
              canvasH,
              maskMultiplier,
            ),
          );
          const shInfo = imageInfo?.get(sh.imageId);
          const shSrcW = shInfo?.width ?? sh.width;
          const shSrcH = shInfo?.height ?? sh.height;
          if (
            !isEmptyImage(sh.imageId, imageInfo) &&
            shSrcW > 1 &&
            shSrcH > 1 &&
            sh.rawBox.width > 0 &&
            sh.rawBox.height > 0
          ) {
            recordDrawnSize(
              sh.imageId,
              `symbol-shadow:${sh.imageId}`,
              shSrcW,
              shSrcH,
              sh.rawBox.width,
              sh.rawBox.height,
            );
          }
        }
      } else {
        for (const [idx, cellSprite] of layout.reelSprites.entries()) {
          const baseBox = boxThrough(cellSprite.transform, {
            x: 0,
            y: 0,
            width: cellSprite.size.width,
            height: cellSprite.size.height,
          });
          const winner = winnerByIdx.get(idx);
          const symbolScale = sw
            ? winner
              ? (winner.scale ?? 1)
              : sw.nonWinnerScale
            : 1;
          const rawBox = scaleBoxAround(
            baseBox,
            cellCenterAt(idx, baseBox),
            symbolScale,
          );
          pushLayer(
            makeLayer(
              `symbol:${cellSprite.imageId}`,
              "symbol",
              clipToOpening(rawBox),
              canvasW,
              canvasH,
              maskMultiplier,
            ),
          );
          const info = imageInfo?.get(cellSprite.imageId);
          const srcW = info?.width ?? cellSprite.size.width;
          const srcH = info?.height ?? cellSprite.size.height;
          if (srcW > 1 && srcH > 1 && rawBox.width > 0 && rawBox.height > 0) {
            recordDrawnSize(
              cellSprite.imageId,
              `symbol:${cellSprite.imageId}`,
              srcW,
              srcH,
              rawBox.width,
              rawBox.height,
            );
          }
        }
        const shadowSprites = layout.sprites.filter(
          (s) => s.kind === "symbolShadow" && !s.extra,
        );
        const shadowHasCellIndex = shadowSprites.length === layout.cells.length;
        for (const [idx, sh] of shadowSprites.entries()) {
          const baseBox = boxThrough(sh.transform, {
            x: 0,
            y: 0,
            width: sh.size.width,
            height: sh.size.height,
          });
          const rawBox = sw
            ? scaleBoxAround(
                baseBox,
                shadowHasCellIndex
                  ? cellCenterAt(idx, baseBox)
                  : {
                      x: baseBox.x + baseBox.width / 2,
                      y: baseBox.y + baseBox.height / 2,
                    },
                sw.nonWinnerScale,
              )
            : baseBox;
          pushLayer(
            makeLayer(
              `symbol-shadow:${sh.imageId}`,
              "symbol-shadow",
              clipToOpening(rawBox),
              canvasW,
              canvasH,
              maskMultiplier,
            ),
          );
          const shInfo = imageInfo?.get(sh.imageId);
          const shSrcW = shInfo?.width ?? sh.size.width;
          const shSrcH = shInfo?.height ?? sh.size.height;
          if (
            !isEmptyImage(sh.imageId, imageInfo) &&
            shSrcW > 1 &&
            shSrcH > 1 &&
            rawBox.width > 0 &&
            rawBox.height > 0
          ) {
            recordDrawnSize(
              sh.imageId,
              `symbol-shadow:${sh.imageId}`,
              shSrcW,
              shSrcH,
              rawBox.width,
              rawBox.height,
            );
          }
        }
      }

      // The tall pictures of open reels, each fitted into its reel and under its mask.
      for (const [column, reel] of (reelSnap?.reels ?? []).entries()) {
        const cells = cellWorldBoxes.filter(
          (_, i) => i % layout.grid.columns === column,
        );
        for (const entry of reel.attached) {
          if (!("tall" in entry) || !entry.state || !cells.length) continue;
          const left = Math.min(...cells.map((b) => b.x));
          const top = Math.min(...cells.map((b) => b.y));
          const reelBox = {
            x: left,
            y: top,
            width: Math.max(...cells.map((b) => b.x + b.width)) - left,
            height: Math.max(...cells.map((b) => b.y + b.height)) - top,
          };
          for (const [id, opacity] of [
            [entry.beneath, entry.state.beneath],
            [entry.tall, entry.state.opacity],
          ] as const) {
            if (id === undefined || opacity <= 0.001) continue;
            pushLayer(
              makeLayer(
                `tall:${id} reel ${column}`,
                "sprite",
                reelBox,
                canvasW,
                canvasH,
                maskMultiplier,
              ),
            );
            recordTall(id, reelBox);
          }
        }
      }

      // Symbol-win dark sheet, the light added to each winner and its glow, inside the masked
      // reel opening.
      if (sw) {
        for (const winner of sw.winners) {
          if ((winner.light ?? 0) <= 0.001) continue;
          const cellLocal = localGrid?.cells[winner.reel]?.[winner.row];
          const live = liveCellAt(winner.reel, winner.row, cellLocal);
          const symbolId = winner.symbol ?? live.symbol;
          const symLook =
            symbolId !== undefined ? layout.symbols.get(symbolId) : undefined;
          if (!symLook || !cellLocal || !reelsNode) continue;
          const m = symLook.symbol.transform;
          const s = winner.scale ?? 1;
          const worldMatrix = multiplyMatrix(reelsNode.world, {
            a: m.a * s,
            b: m.b * s,
            c: m.c * s,
            d: m.d * s,
            tx: cellLocal.x + cellLocal.width / 2 + m.tx * s,
            ty: cellLocal.y + cellLocal.height / 2 + m.ty * s,
          });
          pushLayer(
            makeLayer(
              `symbol-win-light:${el.id}`,
              "sprite",
              clipToOpening(
                boxThrough(worldMatrix, {
                  x: 0,
                  y: 0,
                  width: symLook.symbol.width,
                  height: symLook.symbol.height,
                }),
              ),
              canvasW,
              canvasH,
              maskMultiplier,
            ),
          );
        }
        if (sw.sheetOpacity > 0.001) {
          pushLayer(
            makeLayer(
              `symbol-win-sheet:${el.id}`,
              "shape",
              openingWorld,
              canvasW,
              canvasH,
              maskMultiplier,
            ),
          );
        }
        for (const winner of sw.winners) {
          if (winner.glowOpacity <= 0.001) continue;
          const cellLocal = localGrid?.cells[winner.reel]?.[winner.row];
          const live = liveCellAt(winner.reel, winner.row, cellLocal);
          const symbolId = winner.symbol ?? live.symbol;
          const symLook =
            symbolId !== undefined ? layout.symbols.get(symbolId) : undefined;
          if (!symLook || !cellLocal || !reelsNode) continue;
          const info = imageInfo?.get(symLook.symbol.id);
          const dims = symbolGlowDimensions(
            info?.width ?? symLook.symbol.width,
            info?.height ?? symLook.symbol.height,
          );
          const kx = symLook.symbol.width / dims.coreWidth;
          const ky = symLook.symbol.height / dims.coreHeight;
          const m = symLook.symbol.transform;
          const s = winner.scale ?? 1;
          const cxLocal = cellLocal.x + cellLocal.width / 2;
          const cyLocal = cellLocal.y + cellLocal.height / 2;
          const gm = {
            a: m.a * kx,
            b: m.b * kx,
            c: m.c * ky,
            d: m.d * ky,
            tx: m.tx - m.a * dims.padX * kx - m.c * dims.padY * ky,
            ty: m.ty - m.b * dims.padX * kx - m.d * dims.padY * ky,
          };
          const worldMatrix = multiplyMatrix(reelsNode.world, {
            a: gm.a * s,
            b: gm.b * s,
            c: gm.c * s,
            d: gm.d * s,
            tx: cxLocal + gm.tx * s,
            ty: cyLocal + gm.ty * s,
          });
          const rawBox = boxThrough(worldMatrix, {
            x: 0,
            y: 0,
            width: dims.width,
            height: dims.height,
          });
          pushLayer(
            makeLayer(
              `symbol-win-glow:${el.id}`,
              "glow",
              clipToOpening(rawBox),
              canvasW,
              canvasH,
              maskMultiplier,
            ),
          );
        }
      }
    }

    // 3. Attached drawings & text from headless snapshot
    const snapEl = snapshot?.scenes[scene.id]?.elements[el.id];
    const node = layout.nodes.get(el.id);
    if (snapEl && node) {
      for (const att of snapEl.attached) {
        if ("text" in att && att.text !== "") {
          const textBox = el.image?.box ?? snapEl.rest;
          const worldText = boxThrough(node.world, textBox);
          pushLayer(
            makeLayer(
              `text:${el.id}`,
              "text",
              worldText,
              canvasW,
              canvasH,
              1,
              att.text,
            ),
          );
        } else if ("shapes" in att) {
          for (let i = 0; i < att.shapes.length; i++) {
            const shape = att.shapes[i]!;
            const isDarkSheet =
              shape.shape === "rectangle" && Boolean(shape.openings?.length);
            const world = isDarkSheet
              ? { x: 0, y: 0, width: canvasW, height: canvasH }
              : boxThrough(node.world, shapeLocalBox(shape));
            const shapeTag =
              shape.shape === "stamp"
                ? `shape:${el.id}:${shape.key.split(":")[0]}`
                : isDarkSheet
                  ? `shape:${el.id}:dark-sheet`
                  : isPrebakedRunningLight(shape)
                    ? `shape:${el.id}:running-light`
                    : isPrebakedSheen(shape)
                      ? `shape:${el.id}:sheen`
                      : `shape:${el.id}:${shape.shape}#${i}`;
            pushLayer(makeLayer(shapeTag, "shape", world, canvasW, canvasH, 1));

            // Flag live soft shadow / blur on non-stamp shapes outside pre-baked running light.
            if (
              shape.shape !== "stamp" &&
              shape.shadow &&
              shape.shadow.blur > 0 &&
              !isPrebakedRunningLight(shape)
            ) {
              problems.add(
                `${layoutName}/${moment}: layer ${shapeTag} runs a live soft shadow (blur ${shape.shadow.blur}) during a round.`,
              );
            }
          }
        }
      }
    }
  });

  // 4. Active motion clips (glows, sheens/filters, particles, frames, multi-part AlphaFilter rigs)
  const motion = scene.motion?.document;
  if (motion) {
    // Check multi-part AlphaFilter rigs (opacity < 1 on a rig with > 1 part)
    for (const rig of motion.rigs) {
      if (rig.target.kind === "element") {
        let rigEl: SceneElement | undefined;
        walkElements(layout.elements, (el) => {
          if (el.id === rig.target.id) rigEl = el;
        });
        const sprite =
          layout.elementSprites.get(rig.target.id) ??
          rigEl?.children
            ?.map((child) => layout.elementSprites.get(child.id))
            .find((s) => s !== undefined);
        if (sprite && sprite.imageId === rig.variant.id) {
          const baseBox = boxThrough(sprite.transform, {
            x: 0,
            y: 0,
            width: sprite.size.width,
            height: sprite.size.height,
          });
          // If an active movement clip scales this rig, count its largest extent.
          let maxScaleX = 1;
          let maxScaleY = 1;
          let maxRise = 0;
          const activeOnRig = activeMotionClips?.filter((c) => {
            const clip = motion.clips.find((m) => m.name === c.clipName);
            return (
              clip?.kind === "movement" &&
              clip.target.kind === "element" &&
              clip.target.id === rig.target.id
            );
          });
          if (activeOnRig?.length) {
            for (const c of activeOnRig) {
              const clip = motion.clips.find((m) => m.name === c.clipName);
              if (clip?.kind !== "movement") continue;
              let sampleElapsed = c.elapsed;
              if (sampleElapsed !== undefined && clip.loop) {
                const loopEnd = Math.min(
                  clip.loop.end,
                  clip.length + clip.hold,
                );
                if (sampleElapsed >= loopEnd && loopEnd > clip.loop.start) {
                  sampleElapsed =
                    clip.loop.start +
                    ((sampleElapsed - loopEnd) % (loopEnd - clip.loop.start));
                }
              }
              const u =
                sampleElapsed !== undefined && clip.length > 0
                  ? Math.max(0, Math.min(1, sampleElapsed / clip.length))
                  : undefined;
              for (const track of clip.bones) {
                if (u !== undefined && track.keys.length > 0) {
                  let prevKey = track.keys[0]!;
                  let nextKey = track.keys.at(-1)!;
                  for (const key of track.keys) {
                    if (key.at <= u) prevKey = key;
                    if (key.at >= u) {
                      nextKey = key;
                      break;
                    }
                  }
                  const span = nextKey.at - prevKey.at;
                  const frac = span > 0 ? (u - prevKey.at) / span : 0;
                  const poseY =
                    prevKey.pose[1] +
                    (nextKey.pose[1] - prevKey.pose[1]) * frac;
                  const poseSX =
                    prevKey.pose[3] +
                    (nextKey.pose[3] - prevKey.pose[3]) * frac;
                  const poseSY =
                    prevKey.pose[4] +
                    (nextKey.pose[4] - prevKey.pose[4]) * frac;
                  maxScaleX = Math.max(maxScaleX, poseSX);
                  maxScaleY = Math.max(maxScaleY, poseSY);
                  maxRise = Math.max(maxRise, -poseY);
                } else {
                  for (const key of track.keys) {
                    maxScaleX = Math.max(maxScaleX, key.pose[3]);
                    maxScaleY = Math.max(maxScaleY, key.pose[4]);
                    maxRise = Math.max(maxRise, -key.pose[1]);
                  }
                }
              }
            }
            const scaledW = baseBox.width * maxScaleX;
            const scaledH =
              baseBox.height * maxScaleY +
              (maxRise * baseBox.height) / Math.max(1, sprite.size.height);
            const extraArea =
              scaledW * scaledH - baseBox.width * baseBox.height;
            if (extraArea > 0) {
              const side = Math.sqrt(extraArea);
              pushLayer(
                makeLayer(
                  `motion:${rig.target.id}`,
                  "sprite",
                  {
                    x: baseBox.x + (baseBox.width - side) / 2,
                    y: Math.max(0, baseBox.y - side),
                    width: side,
                    height: side,
                  },
                  canvasW,
                  canvasH,
                  1,
                  "active movement extent",
                ),
              );
            }
          }
          for (const part of rig.parts) {
            if (!part.pictures) continue;
            for (const alt of Object.values(part.pictures)) {
              const info = imageInfo?.get(alt.pictureId);
              if (
                info &&
                info.width > 1 &&
                info.height > 1 &&
                baseBox.width > 0 &&
                baseBox.height > 0
              ) {
                recordDrawnSize(
                  alt.pictureId,
                  `element:${rig.target.id} (${alt.pictureId})`,
                  info.width,
                  info.height,
                  baseBox.width,
                  baseBox.height,
                );
              }
            }
          }
        }
      }
      if (rig.parts.length > 1 && rig.target.kind === "element") {
        const node = layout.nodes.get(rig.target.id);
        const sprite = layout.elementSprites.get(rig.target.id);
        if (
          node &&
          sprite &&
          node.visible &&
          node.opacity > 0 &&
          node.opacity < 1
        ) {
          const box = boxThrough(sprite.transform, {
            x: 0,
            y: 0,
            width: sprite.size.width,
            height: sprite.size.height,
          });
          const filterLayer = makeLayer(
            `filter:rig-alpha:${rig.target.id}`,
            "filter",
            box,
            canvasW,
            canvasH,
            1,
            "multi-part rig alpha filter intermediate",
          );
          pushLayer(filterLayer);
          if (filterLayer && filterLayer.coverage > 0.75) {
            problems.add(
              `${layoutName}/${moment}: layer ${filterLayer.name} applies a filter over ${(filterLayer.coverage * 100).toFixed(0)}% of the screen.`,
            );
          }
        }
      }
    }

    const clipsById = new Map(motion.clips.map((c) => [c.id, c]));
    const resolveClipBox = (
      place: Extract<
        (typeof motion.clips)[number],
        { kind: "effect" | "frames" }
      >["place"],
      pos?: { readonly column: number; readonly row: number },
    ): Box | undefined => {
      if (place.kind === "element") {
        const sp = layout.elementSprites.get(place.id);
        if (sp) {
          return boxThrough(sp.transform, {
            x: 0,
            y: 0,
            width: sp.size.width,
            height: sp.size.height,
          });
        }
        return undefined;
      }
      if (place.kind === "reel" || (place.kind === "game" && pos)) {
        const col = place.kind === "reel" ? place.column : pos!.column;
        const row = place.kind === "reel" ? place.row : pos!.row;
        const cell = layout.cells[row * layout.grid.columns + col];
        if (cell) {
          return boxThrough(cell.transform, {
            x: 0,
            y: 0,
            width: cell.size.width,
            height: cell.size.height,
          });
        }
      }
      if (place.kind === "game") return undefined;
      return { x: 0, y: 0, width: canvasW, height: canvasH };
    };

    const countEffectClip = (
      clip: (typeof motion.clips)[number],
      pos?: { readonly column: number; readonly row: number },
      elapsed?: number,
      preSampled?: ReturnType<typeof momentAt>,
    ) => {
      if (clip.kind === "sequence") {
        const seqMoment =
          elapsed !== undefined
            ? momentAt(
                motion,
                clip,
                elapsed,
                pos ? { position: pos } : undefined,
              )
            : undefined;
        const sampledByBlock = new Map(
          seqMoment?.kind === "sequence"
            ? seqMoment.blocks.map((b) => [b.id, b.moment] as const)
            : [],
        );
        for (const block of clip.blocks) {
          if (
            elapsed !== undefined &&
            (elapsed < block.start || elapsed >= block.start + block.length)
          ) {
            continue;
          }
          const child = clipsById.get(block.clipId);
          if (child) {
            countEffectClip(
              child,
              pos,
              elapsed !== undefined ? elapsed - block.start : undefined,
              sampledByBlock.get(block.id),
            );
          }
        }
        return;
      }
      if (clip.kind === "frames") {
        const box = resolveClipBox(clip.place, pos);
        if (!box) return;
        const sheetInfo = imageInfo?.get(clip.sheet);
        const drawnBox =
          sheetInfo && sheetInfo.width > 0 && sheetInfo.height > 0
            ? fitFrameBox(
                box,
                sheetInfo.width / clip.columns,
                sheetInfo.height / Math.ceil(clip.count / clip.columns),
              )
            : box;
        pushLayer(
          makeLayer(
            `frames:${clip.name}`,
            "frames",
            drawnBox,
            canvasW,
            canvasH,
            1,
          ),
        );
        return;
      }
      if (clip.kind !== "effect") return;
      const resolveArtBox = () => resolveClipBox(clip.place, pos);

      if (clip.recipe.kind === "glow") {
        const artBox = resolveArtBox();
        if (!artBox) return;
        const r = clip.recipe.radius;
        // A lit place costs its picture's rectangle plus the reach on each side.
        const glowBox: Box = {
          x: artBox.x - r,
          y: artBox.y - r,
          width: artBox.width + 2 * r,
          height: artBox.height + 2 * r,
        };
        pushLayer(
          makeLayer(
            `glow:${clip.name}`,
            "glow",
            glowBox,
            canvasW,
            canvasH,
            1,
            `radius=${r}`,
          ),
        );
      } else if (clip.recipe.kind === "sheen") {
        const artBox = resolveArtBox();
        if (!artBox) return;
        // Sheen uses a Pixi Filter (intermediate surface) -> adds an extra pass of the target box.
        const filterLayer = makeLayer(
          `filter:sheen:${clip.name}`,
          "filter",
          artBox,
          canvasW,
          canvasH,
          1,
          "sheen filter intermediate",
        );
        pushLayer(filterLayer);
        if (filterLayer && filterLayer.coverage > 0.75) {
          problems.add(
            `${layoutName}/${moment}: layer ${filterLayer.name} applies a filter over ${(filterLayer.coverage * 100).toFixed(0)}% of the screen.`,
          );
        }
      } else if (clip.recipe.kind === "particles") {
        let count: number;
        if (elapsed !== undefined) {
          const sampled =
            preSampled ??
            momentAt(
              motion,
              clip,
              elapsed,
              pos ? { position: pos } : undefined,
            );
          count =
            sampled &&
            sampled.kind === "effect" &&
            sampled.recipe.kind === "particles"
              ? sampled.recipe.particles.length
              : 0;
        } else {
          count =
            clip.recipe.emission.kind === "burst"
              ? clip.recipe.emission.count
              : Math.ceil(
                  (clip.recipe.emission.rate *
                    (clip.recipe.life[1] ?? clip.length)) /
                    1000,
                );
        }
        if (count <= 0) return;
        const maxSize = Math.max(...clip.recipe.size.map(([, s]) => s), 1);
        // Each particle draws a square of `maxSize x maxSize`.
        const artBox = resolveArtBox();
        if (!artBox) return;
        const cx = artBox.x + artBox.width / 2;
        const cy = artBox.y + artBox.height / 2;
        const totalArea = count * maxSize * maxSize;
        const side = Math.sqrt(totalArea);
        pushLayer(
          makeLayer(
            `particles:${clip.name} (x${count})`,
            "particles",
            { x: cx - side / 2, y: cy - side / 2, width: side, height: side },
            canvasW,
            canvasH,
            1,
          ),
        );
      }
    };

    for (const active of activeMotionClips) {
      const clip = motion.clips.find((c) => c.name === active.clipName);
      if (clip) countEffectClip(clip, active.position, active.elapsed);
    }
    // Also check any declared full-screen filter effect (e.g. a sheen placed on the
    // whole screen or a background element) even if not active at this specific frame.
    // A `place.kind === "game"` clip is bound to a single reel cell when given a position.
    if (moment === "rest") {
      for (const clip of motion.clips) {
        if (clip.kind !== "effect" || clip.recipe.kind !== "sheen") continue;
        if (clip.place.kind === "screen") {
          problems.add(
            `${layoutName}/rest: layer filter:sheen:${clip.name} applies a filter over 100% of the screen.`,
          );
        } else if (clip.place.kind === "element") {
          const sp = layout.elementSprites.get(clip.place.id);
          if (sp) {
            const box = boxThrough(sp.transform, {
              x: 0,
              y: 0,
              width: sp.size.width,
              height: sp.size.height,
            });
            const clamped = clampToCanvas(box, canvasW, canvasH);
            const cov = (clamped.width * clamped.height) / (canvasW * canvasH);
            if (cov > 0.75) {
              problems.add(
                `${layoutName}/rest: layer filter:sheen:${clip.name} (${clip.place.id}) applies a filter over ${(cov * 100).toFixed(0)}% of the screen.`,
              );
            }
          }
        }
      }
    }
  }

  const totalCost = layers.reduce((sum, l) => sum + l.cost, 0);
  const limit =
    moment === "rest" || moment.startsWith("look:")
      ? options.restLimit
      : options.peakLimit;
  if (totalCost > limit) {
    const top = [...layers]
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 6)
      .map((l) => `${l.name}=${l.cost.toFixed(2)}x`)
      .join(", ");
    problems.add(
      `${layoutName}/${lookId ?? "normal"}/${moment}: layer coverage ${totalCost.toFixed(2)}x exceeds ${limit.toFixed(2)}x limit (largest: ${top}).`,
    );
  }

  return {
    layout: layoutName,
    look: lookId ?? "normal",
    moment,
    limit,
    totalCost,
    layers,
  };
}

function inspectSpinButton(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  libraries: readonly Library[],
) {
  const systems = [stage, assets, audio, input, network, clock].map(
    (s) => s.descriptor,
  );
  const { top } = resolveGraph(
    game,
    "frontend",
    { libraries, systems, engineFields },
    scenes,
  );
  const reelsCellsByScene = new Map<string, string>();
  let spinButton: { scene: string; element: string } | undefined;
  const walk = (group: ResolvedGroup) => {
    for (const child of Object.values(group.children)) {
      if (!("library" in child)) {
        walk(child);
        continue;
      }
      const lib = child.library.descriptor.name;
      if (lib === "mechanaria-reels-frontend") {
        const ref = child.references["cells"] ?? child.references["root"];
        if (ref && "scene" in ref)
          reelsCellsByScene.set(ref.scene, ref.element);
      } else if (
        lib === "mechanaria-button-frontend" &&
        child.settings["step"] === "none" &&
        !spinButton
      ) {
        const ref = child.references["root"];
        if (ref && "scene" in ref) {
          spinButton = { scene: ref.scene, element: ref.element };
        }
      }
    }
  };
  walk(top);
  const firstScene = game.stage[0] ?? Object.keys(scenes)[0] ?? "";
  return {
    reelsCellsByScene,
    spinButton: spinButton ?? { scene: firstScene, element: "spin-button" },
  };
}

function pickRepresentativeRounds(
  rounds: ReadonlyMap<string, RecordedRound>,
  mathRounds?: readonly RecordedRound[],
): readonly { readonly label: string; readonly round: RecordedRound }[] {
  const pool = [...rounds.values(), ...(mathRounds ?? [])];
  const result: { readonly label: string; readonly round: RecordedRound }[] =
    [];
  const add = (label: string, found: RecordedRound | undefined) => {
    if (found && !result.some((r) => r.label === label)) {
      result.push({ label, round: found });
    }
  };
  const multipleOf = (r: RecordedRound) => {
    const w = Number(r.wager);
    return w > 0 ? Number(r.total) / w : 0;
  };
  const hasFeature = (r: RecordedRound) =>
    r.events.some(
      (e) =>
        e.payload.kind === "win-rules-evaluated" &&
        e.payload.candidates.some(
          (c) => c.ruleId === "feature" && c.disposition === "accepted",
        ),
    );

  add("loss", rounds.get("loss") ?? pool.find((r) => BigInt(r.total) === 0n));
  add("tension", rounds.get("tension-miss"));
  add(
    "small-win",
    rounds.get("small-win") ??
      pool.find((r) => {
        const m = multipleOf(r);
        return m > 1 && m < 3 && !hasFeature(r);
      }),
  );
  add(
    "medium-win",
    rounds.get("largest-win") ??
      pool.find((r) => {
        const m = multipleOf(r);
        return m >= 3 && m < 8 && !hasFeature(r);
      }),
  );
  add(
    "big-win",
    rounds.get("big-win") ??
      pool.find((r) => multipleOf(r) >= 8 && !hasFeature(r)),
  );
  add("special-win", rounds.get("feature") ?? pool.find(hasFeature));
  return result;
}

/**
 * Counts every layer, coverage multiple, and picture-cost rule across rest, spin,
 * every win size, special win, and alternate look (including transitions in and out),
 * in both landscape and portrait layouts, without needing a browser.
 */
export async function checkBudget(
  inputData: BudgetCheckInput,
  rawOptions: BudgetCheckOptions = {},
): Promise<BudgetCheckResult> {
  const options: ResolvedBudgetOptions = {
    skipEmptyStandIns: rawOptions.skipEmptyStandIns ?? true,
    cropReelMask: rawOptions.cropReelMask ?? true,
    restLimit: rawOptions.restLimit ?? 4,
    peakLimit: rawOptions.peakLimit ?? 6,
    maxOverscale: rawOptions.maxOverscale ?? 2.5,
  };
  const libraries = [...registry, ...(inputData.extraLibraries ?? [])];
  const scenes = scenesOf({ scene: inputData.scene });
  const { reelsCellsByScene, spinButton } = inspectSpinButton(
    inputData.game,
    scenes,
    libraries,
  );
  const layouts: readonly ("landscape" | "portrait")[] = inputData.scene
    .portrait
    ? ["landscape", "portrait"]
    : ["landscape"];
  const lookIds = [...(inputData.scene.looks?.keys() ?? [])];
  const selectedRounds = pickRepresentativeRounds(
    inputData.rounds,
    inputData.math?.rounds,
  );

  const moments: MomentBudgetReport[] = [];
  const problems = new Set<string>();
  const drawnSizes = new Map<string, DrawnSizeTracker>();

  // 1. Static rest & alternate looks (including look transition in & out).
  for (const layoutName of layouts) {
    moments.push(
      measureMomentLayers({
        scene: inputData.scene,
        layoutName,
        lookId: undefined,
        imageInfo: inputData.imageInfo,
        options,
        moment: "rest",
        problems,
        drawnSizes,
      }),
    );
    for (const lookId of lookIds) {
      moments.push(
        measureMomentLayers({
          scene: inputData.scene,
          layoutName,
          lookId,
          imageInfo: inputData.imageInfo,
          options,
          moment: `look:${lookId}`,
          problems,
          drawnSizes,
        }),
      );
      moments.push(
        measureMomentLayers({
          scene: inputData.scene,
          layoutName,
          lookId,
          transitionBaseLookId: "normal",
          imageInfo: inputData.imageInfo,
          options,
          moment: `look-transition-in:${lookId}`,
          problems,
          drawnSizes,
        }),
      );
      moments.push(
        measureMomentLayers({
          scene: inputData.scene,
          layoutName,
          lookId: undefined,
          transitionBaseLookId: lookId,
          imageInfo: inputData.imageInfo,
          options,
          moment: `look-transition-out:${lookId}`,
          problems,
          drawnSizes,
        }),
      );
    }
  }

  // 2. Simulate each representative round headlessly and measure worst frame per moment.
  const portraitGrid = inputData.scene.portrait?.grid;
  const scaledRows =
    portraitGrid &&
    portraitGrid.opening.height !== inputData.scene.grid.opening.height;
  const runs = selectedRounds.flatMap((record) =>
    scaledRows
      ? layouts.map((layout) => ({
          ...record,
          measureIn: [layout],
          portrait: layout === "portrait",
        }))
      : [{ ...record, measureIn: layouts, portrait: false }],
  );
  for (const { label, round, measureIn, portrait } of runs) {
    const betLevels = ["100", "200", "500", "1000"];
    let balance = 100_000n;
    const { network, engine, input, stage, clock, read } = openHeadlessGame({
      game: inputData.game,
      scenes,
      libraries,
      reelsCellsByScene,
      post: (path, message) => {
        if (path === "/api/session") {
          return Promise.resolve({
            sessionId: "b".repeat(32),
            balance: String(balance),
            currency: "EUR",
            language: "en",
            rules: {
              betLevels,
              minimumSpinMs: 0,
              autoplay: false,
              quickStop: false,
              turbo: false,
            },
          });
        }
        const req = message as Readonly<Record<string, unknown>>;
        const bet = typeof req["bet"] === "string" ? req["bet"] : "100";
        const win = toMinorUnits(round.total, bet, round.wager) ?? "0";
        balance = balance - BigInt(bet) + BigInt(win);
        return Promise.resolve({
          outcome: "settled",
          requestId:
            typeof req["requestId"] === "string" ? req["requestId"] : "",
          bet,
          balance: String(balance),
          round,
        });
      },
    });

    if (portrait) stage.turn(true);
    network.start(engine);
    for (let i = 0; i < 60; i++) {
      await settleMicrotasks(20);
      if (read("lifecycle") === "idle") break;
      clock.advance(16);
    }

    const worstByLayout = new Map<
      string,
      { report: MomentBudgetReport; peakCost: number; sheetOpacity: number }
    >();
    const stampKeysPerElement = new Map<string, Set<string>>();
    const nonDigitTextChanges = new Map<
      string,
      { last: string; changes: number }
    >();
    const playStarts = new Map<number, number>();
    let lastLook: string | undefined;
    let transitionBase: string | undefined;
    let transitionUntilStep = -1;
    let prevMinShade = 1;
    let tensionStartStep = -1;
    let tensionEndStep = -1;

    input.press(spinButton);
    for (let step = 0; step < 500; step++) {
      await settleMicrotasks(20);
      const snap = stage.snapshot();
      const lifecycle = read("lifecycle");
      const sceneElements = snap.scenes[inputData.scene.id]?.elements ?? {};
      let minShade = 1;
      for (const elSnap of Object.values(sceneElements)) {
        const s = elSnap.shade ?? 1;
        if (s < minShade) minShade = s;
      }
      if (tensionStartStep === -1 && minShade < 0.999) {
        tensionStartStep = step;
      } else if (
        tensionStartStep !== -1 &&
        tensionEndStep === -1 &&
        minShade > prevMinShade + 1e-4
      ) {
        tensionEndStep = step;
      }
      prevMinShade = minShade;
      const currentLook = snap.scenes[inputData.scene.id]?.look ?? undefined;
      if (currentLook !== lastLook) {
        transitionBase = lastLook ?? "normal";
        // Timed look transitions take 600 ms (~38 steps of 16 ms).
        transitionUntilStep = step + 38;
        lastLook = currentLook;
      }
      const activeTransitionBase =
        step <= transitionUntilStep ? transitionBase : undefined;

      // Track dynamic per-frame stamp keys (catch live blur made in a round)
      // and repeated non-digit text updates (catch amount drawn anew at each step).
      for (const [elId, elSnap] of Object.entries(
        snap.scenes[inputData.scene.id]?.elements ?? {},
      )) {
        for (const att of elSnap.attached) {
          if ("shapes" in att) {
            for (const shape of att.shapes) {
              if (shape.shape === "stamp") {
                let keys = stampKeysPerElement.get(elId);
                if (!keys) {
                  keys = new Set();
                  stampKeysPerElement.set(elId, keys);
                }
                keys.add(shape.key);
              }
            }
          } else if (
            "text" in att &&
            !(
              "digits" in att.look &&
              (att.look as { readonly digits?: boolean }).digits === true
            )
          ) {
            const prev = nonDigitTextChanges.get(elId);
            if (!prev) {
              nonDigitTextChanges.set(elId, { last: att.text, changes: 0 });
            } else if (prev.last !== att.text) {
              prev.last = att.text;
              prev.changes++;
            }
          }
        }
      }

      // Collect active motion clips at this frame.
      const nowMs = step * 16;
      const activeClips = Array.isArray(snap.playing)
        ? (
            snap.playing as readonly {
              readonly play?: number;
              readonly clip?: string;
              readonly position?: {
                readonly column?: number;
                readonly row?: number;
              };
            }[]
          )
            .filter((p) => typeof p.clip === "string")
            .map((p) => {
              let elapsed: number | undefined;
              if (typeof p.play === "number") {
                let start = playStarts.get(p.play);
                if (start === undefined) {
                  start = nowMs;
                  playStarts.set(p.play, start);
                }
                elapsed = Math.max(0, nowMs - start);
              }
              return {
                clipName: p.clip!,
                ...(elapsed !== undefined && { elapsed }),
                ...(p.position &&
                  typeof p.position.column === "number" &&
                  typeof p.position.row === "number" && {
                    position: {
                      column: p.position.column,
                      row: p.position.row,
                    },
                  }),
              };
            })
        : [];

      // Check every drawn 16 ms frame during spin/win so single-frame faults and
      // round-only pictures (like win poses) are always measured.
      const momentName = label === "loss" && step < 170 ? "spin" : label;
      const extraMoments: string[] = [];
      if (
        label === "tension" &&
        tensionStartStep !== -1 &&
        step >= tensionStartStep &&
        step <= tensionStartStep + 30
      ) {
        extraMoments.push("tension-start");
      }
      if (
        label === "tension" &&
        tensionEndStep !== -1 &&
        step >= tensionEndStep &&
        step <= tensionEndStep + 25
      ) {
        extraMoments.push("tension-end");
      }
      for (const layoutName of measureIn) {
        const stepProblems = new Set<string>();
        const report = measureMomentLayers({
          scene: inputData.scene,
          layoutName,
          lookId: currentLook,
          ...(activeTransitionBase !== undefined && {
            transitionBaseLookId: activeTransitionBase,
          }),
          snapshot: snap,
          imageInfo: inputData.imageInfo,
          options,
          moment: momentName,
          activeMotionClips: activeClips,
          problems: stepProblems,
          drawnSizes,
        });
        for (const p of stepProblems) problems.add(p);
        const key = `${layoutName}:${momentName}`;
        const prev = worstByLayout.get(key);
        const sheetOpacity =
          Object.values(snap.scenes[inputData.scene.id]?.elements ?? {}).find(
            (e) => e.symbolWin !== undefined,
          )?.symbolWin?.sheetOpacity ?? 0;
        if (
          !prev ||
          report.totalCost > prev.peakCost ||
          (report.totalCost === prev.peakCost &&
            sheetOpacity > prev.sheetOpacity)
        ) {
          worstByLayout.set(key, {
            report,
            peakCost: report.totalCost,
            sheetOpacity,
          });
        }
        for (const extra of extraMoments) {
          const extraKey = `${layoutName}:${extra}`;
          const prevExtra = worstByLayout.get(extraKey);
          if (!prevExtra || report.totalCost > prevExtra.peakCost) {
            worstByLayout.set(extraKey, {
              report: { ...report, moment: extra },
              peakCost: report.totalCost,
              sheetOpacity,
            });
          }
        }
      }

      if (step > 5 && lifecycle === "idle") {
        // Step a bit further to cover soft leaving too.
        if (step > 120) break;
      }
      clock.advance(16);
    }

    for (const { report } of worstByLayout.values()) {
      moments.push(report);
    }
    for (const [elId, keys] of stampKeysPerElement) {
      // A stamp key should depend only on size/color/kind, never frame time (more than 12 distinct keys in one round = per-frame blur/stamp creation!).
      if (keys.size > 12) {
        problems.add(
          `${label}: layer ${elId} generated ${keys.size} distinct stamp/blur textures during one round.`,
        );
      }
    }
    const maxNonDigitChanges =
      3 +
      round.events.filter((e) => e.payload.kind === "grid-transformed").length;
    for (const [elId, info] of nonDigitTextChanges) {
      if (info.changes > maxNonDigitChanges) {
        problems.add(
          `${label}: layer text:${elId} redrew non-digit text ${info.changes} times during one round (draw counting amounts from ready digits).`,
        );
      }
    }
    engine.stop();
    network.stop();
  }

  // Check overscale against each image's largest displayed size across all layouts and looks.
  for (const entry of drawnSizes.values()) {
    const ratio = Math.max(entry.srcW / entry.maxW, entry.srcH / entry.maxH);
    if (ratio > options.maxOverscale) {
      problems.add(
        `overscale: layer ${entry.layerName} draws ${entry.srcW}x${entry.srcH} into at most ${entry.maxW.toFixed(0)}x${entry.maxH.toFixed(0)} (${ratio.toFixed(2)}x > ${options.maxOverscale}x limit).`,
      );
    }
  }

  return { moments, problems: [...problems] };
}

/** Formats a readable summary table of every measured moment for pull requests and reports. */
export function formatBudgetReport(result: BudgetCheckResult): string {
  const lines: string[] = [];
  for (const m of result.moments) {
    lines.push(
      `[${m.layout} / ${m.look} / ${m.moment}] total=${m.totalCost.toFixed(2)}x (limit ${m.limit.toFixed(2)}x, ${m.layers.length} layers)`,
    );
    const byName = new Map<
      string,
      { count: number; cost: number; mult: number; note?: string }
    >();
    for (const l of m.layers) {
      const prev = byName.get(l.name);
      if (prev) {
        prev.count++;
        prev.cost += l.cost;
      } else {
        byName.set(l.name, {
          count: 1,
          cost: l.cost,
          mult: l.multiplier,
          ...(l.note !== undefined && { note: l.note }),
        });
      }
    }
    const sorted = [...byName.entries()].sort((a, b) => b[1].cost - a[1].cost);
    for (const [name, info] of sorted) {
      lines.push(
        `  - ${name}${info.count > 1 ? ` x${info.count}` : ""}: ${info.cost.toFixed(3)}x${info.mult === 2 ? " (2x intermediate)" : ""}${info.note ? ` [${info.note}]` : ""}`,
      );
    }
  }
  if (result.problems.length > 0) {
    lines.push("\nProblems:");
    for (const p of result.problems) lines.push(`  ! ${p}`);
  }
  return lines.join("\n");
}
