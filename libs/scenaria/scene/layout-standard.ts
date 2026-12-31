import type { Matrix } from '@slotbench/scene';
import type { BuiltScene, Placement, PortraitLayout } from '../contracts/index.ts';

export type GuideReserve = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label: string;
  readonly kind?: 'credit';
};

/**
 * Single source of truth for the two-layout draft standard (v1).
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

function containsReels(scene: BuiltScene, rootId: string, reelsId: string): boolean {
  if (rootId === reelsId) return true;
  const byId = new Map(scene.hierarchy.elements.map(e => [e.id, e]));
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === reelsId) return true;
    const el = byId.get(id);
    if (el && 'children' in el) stack.push(...el.children);
  }
  return false;
}

/**
 * Computes a sensible, non-mutating first PortraitLayout for a scene that has
 * not yet authored one, plus the list of root piece IDs to mark Suggested in
 * the editor.
 */
export function suggestPortraitLayout(scene: BuiltScene): {
  layout: PortraitLayout;
  suggestedIds: string[];
} {
  const { view, topReserve, bottomReserve } = LAYOUT_STANDARD.portrait;
  const landscape = scene.layouts.landscape;
  const placements: Record<string, Placement> = structuredClone(landscape.placements);
  const byId = new Map(scene.hierarchy.elements.map(e => [e.id, e]));
  const variants = new Map(scene.variants.map(v => [v.id, v]));

  const reelsEl = scene.hierarchy.elements.find(e => e.kind === 'reels');
  const reelsRootId = reelsEl
    ? scene.hierarchy.roots.find(r => containsReels(scene, r, reelsEl.id))
    : undefined;
  const reelsLandY = reelsRootId ? (landscape.placements[reelsRootId]?.position.y ?? landscape.size.height / 2) : landscape.size.height / 2;

  const suggestedIds: string[] = [];
  const scaleFactor = Math.min(view.width / landscape.size.width, 1);

  for (const rootId of scene.hierarchy.roots) {
    const el = byId.get(rootId);
    const pose = placements[rootId];
    if (!el || !pose) continue;

    if (el.kind === 'background') {
      const variant = 'variantId' in el ? variants.get(el.variantId) : undefined;
      const outW = variant?.crop.output.width ?? landscape.size.width;
      const outH = variant?.crop.output.height ?? landscape.size.height;
      const coverScale = outW >= view.width && outH >= view.height
        ? 1
        : Math.max(view.width / Math.max(1, outW), view.height / Math.max(1, outH));
      const pivot = variant ? (el.pivots?.[variant.id] ?? variant.pivot) : { x: outW / 2, y: outH / 2 };
      const sx = pose.scaleX * coverScale;
      const sy = pose.scaleY * coverScale;
      // Center the background's safe square in the portrait view.
      pose.scaleX = sx;
      pose.scaleY = sy;
      pose.position = {
        x: Math.round(view.width / 2 - (outW / 2 - pivot.x) * sx),
        y: Math.round(view.height / 2 - (outH / 2 - pivot.y) * sy),
      };
      continue;
    }

    if (pose.visible) suggestedIds.push(rootId);

    if (rootId === reelsRootId) {
      const openingW = scene.grid.opening.width;
      const targetW = view.width * LAYOUT_STANDARD.portrait.targetWidthRatio;
      const minScaleForGrid = openingW > 0 ? targetW / (openingW * Math.max(0.01, pose.scaleX)) : 1;
      const reelsScale = Math.max(scaleFactor, minScaleForGrid);
      pose.scaleX = Math.ceil(pose.scaleX * reelsScale * 1000) / 1000;
      pose.scaleY = Math.ceil(pose.scaleY * reelsScale * 1000) / 1000;
      pose.position = {
        x: Math.round(view.width / 2),
        y: Math.round(topReserve + LAYOUT_STANDARD.featureBlock.height * 0.58),
      };
      continue;
    }

    if (el.kind === 'foreground') {
      pose.scaleX = Number((pose.scaleX * scaleFactor).toFixed(3));
      pose.scaleY = Number((pose.scaleY * scaleFactor).toFixed(3));
      pose.position = {
        x: Math.round(view.width / 2),
        y: Math.round(view.height / 2),
      };
      continue;
    }

    // Other root props (feature/drum above reels, host/golem below reels).
    const wasAbove = pose.position.y < reelsLandY - 120;
    pose.scaleX = Number((pose.scaleX * scaleFactor).toFixed(3));
    pose.scaleY = Number((pose.scaleY * scaleFactor).toFixed(3));
    pose.position = {
      x: Math.round(view.width / 2),
      y: wasAbove
        ? Math.round(topReserve + 330)
        : Math.round(view.height - bottomReserve - 60),
    };
  }

  const layout: PortraitLayout = {
    size: { ...view },
    safeArea: { x: 0, y: 0, width: view.width, height: view.height },
    placements,
    ...(landscape.ground && {
      ground: {
        top: Math.min(view.height, Math.max(0, Math.round((landscape.ground.top / landscape.size.height) * view.height))),
        depth: landscape.ground.depth,
      },
    }),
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
 * current layout's target axis: width in portrait (>=92%), height in landscape (>=60%).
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

  const { opening } = scene.grid;
  const landSafe = scene.layouts.landscape.safeArea;
  const rx = opening.x - landSafe.x;
  const ry = opening.y - landSafe.y;
  const m = node.world;
  const corners = [
    { x: rx, y: ry },
    { x: rx + opening.width, y: ry },
    { x: rx + opening.width, y: ry + opening.height },
    { x: rx, y: ry + opening.height },
  ].map(p => ({
    x: m.a * p.x + m.c * p.y + m.tx,
    y: m.b * p.x + m.d * p.y + m.ty,
  }));

  const xs = corners.map(p => p.x);
  const ys = corners.map(p => p.y);
  const span = layoutName === 'portrait'
    ? Math.max(...xs) - Math.min(...xs)
    : Math.max(...ys) - Math.min(...ys);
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
