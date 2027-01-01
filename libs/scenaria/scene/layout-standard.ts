import { gridForLayout, type Matrix } from '@slotbench/scene';
import type { BuiltScene, Placement, PortraitLayout } from '../contracts/index.ts';
import { drawScene, type Sprite } from './drawing.ts';

export type GuideReserve = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label: string;
  readonly kind?: 'credit';
};

/**
 * Single source of truth for the two-layout draft standard (v1.2).
 * Used for both canvas guides and initial layout suggestions.
 */
export const LAYOUT_STANDARD = {
  painting: 3000,
  safe: 1350,
  featureBlock: { width: 1350, height: 1250 },
  portrait: {
    view: { width: 1350, height: 2400 },
    topReserve: 200,
    bottomReserve: 450,
    targetWidthRatio: 0.85,
    stressReserves: { top: 380, bottom: 510 },
    reserves: [
      { x: 0, y: 0, width: 1350, height: 200, label: 'Buttons, corners only' },
      { x: 0, y: 2400 - 450, width: 1350, height: 450, label: 'Buttons' },
    ],
  },
  landscape: {
    view: { width: 2400, height: 1350 },
    rightReserve: 570,
    targetHeightRatio: 0.6,
    stressReserves: { right: 700 },
    reserves: [
      { x: 2400 - 570, y: 0, width: 570, height: 1350, label: 'Buttons' },
      { x: 18, y: 33, width: 280, height: 22, label: 'Credit', kind: 'credit' },
    ],
  },
} as const;

export type LayoutViewName = 'portrait' | 'landscape';

function subtreeIds(scene: BuiltScene, rootId: string): Set<string> {
  const byId = new Map(scene.hierarchy.elements.map(e => [e.id, e]));
  const ids = new Set<string>();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    if (ids.has(id)) continue;
    ids.add(id);
    const el = byId.get(id);
    if (el && 'children' in el) stack.push(...el.children);
  }
  return ids;
}

type WorldBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  tx: number;
  ty: number;
};

function transformBox(m: Matrix, x: number, y: number, w: number, h: number) {
  const corners = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ].map(p => ({
    x: m.a * p.x + m.c * p.y + m.tx,
    y: m.b * p.x + m.d * p.y + m.ty,
  }));
  const xs = corners.map(p => p.x);
  const ys = corners.map(p => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function rootWorldBounds(
  scene: BuiltScene,
  rootId: string,
  nodes: ReadonlyMap<string, { world: Matrix }>,
  sprites: readonly Sprite[],
): WorldBounds | undefined {
  const ids = subtreeIds(scene, rootId);
  const node = nodes.get(rootId);
  if (!node) return undefined;
  const matching = sprites.filter(s => s.kind !== 'lightEffect' && ids.has(s.elementId));
  if (!matching.length) return undefined;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of matching) {
    const b = transformBox(s.transform, 0, 0, s.size.width, s.size.height);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    tx: node.world.tx,
    ty: node.world.ty,
  };
}

function placeWithBounds(
  pose: Placement,
  b: WorldBounds,
  targetCenterX: number,
  targetCenterY: number,
  scaleFactor: number,
) {
  const roundScale = (n: number) => Math.max(Number.MIN_VALUE, Number(n.toPrecision(6)));
  pose.scaleX = roundScale(pose.scaleX * scaleFactor);
  pose.scaleY = roundScale(pose.scaleY * scaleFactor);
  pose.position = {
    x: Math.round(targetCenterX - (b.centerX - b.tx) * scaleFactor),
    y: Math.round(targetCenterY - (b.centerY - b.ty) * scaleFactor),
  };
}

/**
 * Computes a sensible, non-mutating first PortraitLayout from actual landscape
 * world bounds (respecting nested transforms and non-center pivots), plus the
 * list of root piece IDs to mark Suggested in the editor.
 */
export function suggestPortraitLayout(scene: BuiltScene): {
  layout: PortraitLayout;
  suggestedIds: string[];
} {
  const { view, topReserve, bottomReserve, targetWidthRatio } = LAYOUT_STANDARD.portrait;
  const landscape = scene.layouts.landscape;
  const placements: Record<string, Placement> = structuredClone(landscape.placements);
  const visiblePlacements: Record<string, Placement> = structuredClone(landscape.placements);
  for (const pose of Object.values(visiblePlacements)) pose.visible = true;
  const visibleScene = {
    ...scene,
    layouts: { ...scene.layouts, landscape: { ...landscape, placements: visiblePlacements } },
  };
  const byId = new Map(scene.hierarchy.elements.map(e => [e.id, e]));
  const { nodes, sprites } = drawScene(visibleScene, 0, { layout: 'landscape' });

  const reelsEl = scene.hierarchy.elements.find(e => e.kind === 'reels');
  const reelsRootId = reelsEl
    ? scene.hierarchy.roots.find(r => subtreeIds(scene, r).has(reelsEl.id))
    : undefined;
  const frameEl = scene.hierarchy.elements.find(e => e.kind === 'frame');
  const frameRootId = frameEl
    ? scene.hierarchy.roots.find(r => subtreeIds(scene, r).has(frameEl.id))
    : undefined;
  const boardRootIds = [reelsRootId, ...(frameRootId && frameRootId !== reelsRootId ? [frameRootId] : [])]
    .filter((id): id is string => id !== undefined);
  const boardBoundsList = boardRootIds
    .map(id => ({ id, bounds: rootWorldBounds(scene, id, nodes, sprites) }))
    .filter((item): item is { id: string; bounds: WorldBounds } => item.bounds !== undefined);
  const reelsBounds: WorldBounds | undefined = boardBoundsList.length
    ? (() => {
        const minX = Math.min(...boardBoundsList.map(b => b.bounds.minX));
        const minY = Math.min(...boardBoundsList.map(b => b.bounds.minY));
        const maxX = Math.max(...boardBoundsList.map(b => b.bounds.maxX));
        const maxY = Math.max(...boardBoundsList.map(b => b.bounds.maxY));
        return {
          minX, minY, maxX, maxY,
          width: maxX - minX, height: maxY - minY,
          centerX: (minX + maxX) / 2, centerY: (minY + maxY) / 2,
          tx: boardBoundsList[0]!.bounds.tx, ty: boardBoundsList[0]!.bounds.ty,
        };
      })()
    : undefined;
  const reelsNode = reelsEl ? nodes.get(reelsEl.id) : undefined;
  const openingBounds = reelsNode
    ? transformBox(
        reelsNode.world,
        scene.grid.opening.x - landscape.safeArea.x,
        scene.grid.opening.y - landscape.safeArea.y,
        scene.grid.opening.width,
        scene.grid.opening.height,
      )
    : undefined;

  const suggestedIds: string[] = [];
  const aboveRoots: { id: string; bounds: WorldBounds }[] = [];
  const belowRoots: { id: string; bounds: WorldBounds }[] = [];

  for (const rootId of scene.hierarchy.roots) {
    const el = byId.get(rootId);
    const pose = placements[rootId];
    if (!el || !pose) continue;

    if (el.kind === 'background') {
      const bgBounds = rootWorldBounds(scene, rootId, nodes, sprites);
      if (bgBounds && bgBounds.width > 0 && bgBounds.height > 0) {
        const coverScale = bgBounds.width >= view.width && bgBounds.height >= view.height
          ? 1
          : Math.max(view.width / bgBounds.width, view.height / bgBounds.height);
        placeWithBounds(pose, bgBounds, view.width / 2, view.height / 2, coverScale);
      } else {
        pose.position = { x: Math.round(view.width / 2), y: Math.round(view.height / 2) };
      }
      continue;
    }

    if (pose.visible) suggestedIds.push(rootId);

    if (boardRootIds.includes(rootId) || el.kind === 'foreground') continue;

    const b = rootWorldBounds(scene, rootId, nodes, sprites);
    if (!b) continue;
    if (reelsBounds && b.maxY <= reelsBounds.minY + 40) {
      aboveRoots.push({ id: rootId, bounds: b });
    } else {
      belowRoots.push({ id: rootId, bounds: b });
    }
  }

  const usableTop = topReserve + 16;
  const usableBottom = view.height - bottomReserve - 16;
  const gap = 20;
  const maxContentWidth = view.width - 24;

  // Stack any feature/logo roots above the reels, preserving aspect and avoiding clipping.
  let cursorY = usableTop;
  for (const item of aboveRoots) {
    const fitScale = Math.min(1, maxContentWidth / Math.max(1, item.bounds.width), 360 / Math.max(1, item.bounds.height));
    const h = item.bounds.height * fitScale;
    placeWithBounds(placements[item.id]!, item.bounds, view.width / 2, cursorY + h / 2, fitScale);
    cursorY += h + gap;
  }

  // Fit the reels/board block (including sibling frame if separate): target >= 85% portrait width for the reel grid while keeping whole frame unclipped.
  if (boardBoundsList.length && reelsBounds) {
    const maxWScale = maxContentWidth / Math.max(1, reelsBounds.width);
    const maxHForReels = Math.max(300, usableBottom - cursorY - (belowRoots.length ? 220 : 0));
    const maxHScale = maxHForReels / Math.max(1, reelsBounds.height);
    const desiredGridScale = openingBounds && openingBounds.width > 0
      ? (view.width * targetWidthRatio) / openingBounds.width
      : 1;
    const reelsScale = Math.min(maxWScale, maxHScale, Math.max(1, desiredGridScale));
    const h = reelsBounds.height * reelsScale;
    const targetCenterY = cursorY + h / 2;
    for (const { id, bounds: b } of boardBoundsList) {
      const partCenterX = view.width / 2 + (b.centerX - reelsBounds.centerX) * reelsScale;
      const partCenterY = targetCenterY + (b.centerY - reelsBounds.centerY) * reelsScale;
      placeWithBounds(placements[id]!, b, partCenterX, partCenterY, reelsScale);
    }
    cursorY += h + gap;
  }

  // Place foreground centered on the view if present.
  for (const rootId of scene.hierarchy.roots) {
    const el = byId.get(rootId);
    if (el?.kind !== 'foreground') continue;
    const b = rootWorldBounds(scene, rootId, nodes, sprites);
    if (!b) continue;
    const fitScale = Math.min(1, view.width / Math.max(1, b.width));
    placeWithBounds(placements[rootId]!, b, view.width / 2, view.height / 2, fitScale);
  }

  // Fit remaining roots (e.g., host/golem) below the reels and above the bottom reserve.
  if (belowRoots.length) {
    const remainingH = Math.max(120, usableBottom - cursorY);
    const totalNaturalH = belowRoots.reduce((sum, r) => sum + r.bounds.height, 0) + gap * (belowRoots.length - 1);
    const groupScale = Math.min(1, remainingH / Math.max(1, totalNaturalH));
    for (const item of belowRoots) {
      const wScale = Math.min(groupScale, maxContentWidth / Math.max(1, item.bounds.width));
      const h = item.bounds.height * wScale;
      placeWithBounds(placements[item.id]!, item.bounds, view.width / 2, cursorY + h / 2, wScale);
      cursorY += h + gap;
    }
  }

  const layout: PortraitLayout = {
    size: { ...view },
    safeArea: { x: 0, y: 0, width: view.width, height: view.height },
    placements,
  };

  return { layout, suggestedIds };
}

export type ReelGridSpan = {
  readonly percent: number;
  readonly targetPercent: number;
  readonly belowTarget: boolean;
  readonly label: string;
  readonly hint?: string;
};

/**
 * Measures the transformed reel grid opening (not the frame) against the
 * current layout's target axis: width in portrait (>=85%), height in landscape (>=60%).
 */
export function reelGridSpan(
  scene: BuiltScene,
  layoutName: LayoutViewName,
  nodes: ReadonlyMap<string, { world: Matrix }>,
): ReelGridSpan | undefined {
  const reelsEl = scene.hierarchy.elements.find(e => e.kind === 'reels');
  const node = reelsEl && nodes.get(reelsEl.id);
  const layout = layoutName === 'portrait' ? scene.layouts.portrait : scene.layouts.landscape;
  if (!node || !layout) return undefined;

  const { opening } = gridForLayout(scene, layoutName);
  const landSafe = scene.layouts.landscape.safeArea;
  const box = transformBox(
    node.world,
    opening.x - landSafe.x,
    opening.y - landSafe.y,
    opening.width,
    opening.height,
  );
  const span = layoutName === 'portrait' ? box.width : box.height;
  const total = layoutName === 'portrait' ? layout.size.width : layout.size.height;
  const ratio = total > 0 ? span / total : 0;
  const targetRatio = layoutName === 'portrait'
    ? LAYOUT_STANDARD.portrait.targetWidthRatio
    : LAYOUT_STANDARD.landscape.targetHeightRatio;
  const percent = Math.round(ratio * 100);
  const targetPercent = Math.round(targetRatio * 100);
  const axis = layoutName === 'portrait' ? 'width' : 'height';
  const belowTarget = ratio < targetRatio;
  return {
    percent,
    targetPercent,
    belowTarget,
    label: `Reels ${percent}% of ${axis}`,
    ...(belowTarget && { hint: `Target ${targetPercent}%+ of ${axis}` }),
  };
}
