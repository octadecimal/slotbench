import type { ApprovedBreakdown, BuiltScene, Element, Placement, UnbuiltScene, VariantRef } from '../contracts/index.ts';

export const unbuilt: UnbuiltScene = { projectId: 'demo', sceneId: 'garden', state: 'unbuilt' };
const source = { width: 320, height: 180 };
const opening = { x: 60, y: 30, width: 200, height: 120 };
const grid = {
  opening, columns: 5, rows: 3,
  symbols: ['sun', 'moon', 'star', 'sun', 'star', 'moon', 'sun', 'moon', 'star', 'moon', 'star', 'moon', 'sun', 'moon', 'sun'],
};
const subjects = [
  { id: 'left', name: 'Left lantern', kind: 'prop', region: { x: 6, y: 84, width: 40, height: 80 } },
  { id: 'right', name: 'Right lantern', kind: 'prop', region: { x: 274, y: 84, width: 40, height: 80 } },
  { id: 'frame', name: 'Gilded frame', kind: 'frame', region: { x: 52, y: 22, width: 216, height: 136 } },
  { id: 'plate', name: 'Garden', kind: 'background', region: { x: 0, y: 0, ...source } },
] as const;
const reels = { id: 'reels', name: 'Runtime reels', kind: 'reels' } as const;
const roots = ['left', 'right', 'frame', 'reels', 'plate'];

export const approval: ApprovedBreakdown = {
  projectId: 'demo', sceneId: 'garden', approvalId: 'draft-1', planRevision: 1,
  conceptId: 'painting', source, grid, roots, elements: [...subjects, reels],
};

function placement(x = 0, y = 0): Placement {
  return { position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 };
}

export function scene(nested = false): BuiltScene {
  const elements: Element[] = [reels];
  const placements: Record<string, Placement> = { reels: placement() };
  const variants: VariantRef[] = [];
  for (const { id, name, kind, region } of subjects) {
    const { x, y, width, height } = region;
    const binding = { id, name, assetId: id, variantId: id + '-1' };
    const pivot = { x: width / 2, y: kind === 'prop' ? height : height / 2 };
    placements[id] = placement(x + pivot.x, y + pivot.y);
    const variant = {
      id: binding.variantId, assetId: id, sourceId: 'painting',
      pivot, crop: { source: { ...source }, region, output: { width, height } },
    };
    if (kind !== 'prop') {
      elements.push({ ...binding, kind });
      variants.push(variant);
      continue;
    }
    const art = id + '-art';
    const glow = id + '-glow';
    const shadow = id + '-shadow';
    elements.push(
      { ...binding, kind, children: [art, glow, shadow] },
      { id: art, name: 'Artwork', kind: 'artwork' },
      { id: glow, name: 'Glow', kind: 'glow', tint: '#ffb445' },
      { id: shadow, name: 'Shadow', kind: 'shadow', tint: '#191226' },
    );
    placements[art] = placement();
    placements[glow] = { ...placement(), opacity: 0.75 };
    placements[shadow] = { ...placement(), opacity: 0.6 };
    variants.push({ ...variant, maskId: id + '-cutout', effects: { shadow: shadow + '-1', glow: glow + '-1' } });
  }
  if (nested) {
    elements.push({ id: 'pair', kind: 'group', name: 'Lantern pair', children: ['left', 'right'] });
    placements.pair = placement();
  }
  return structuredClone({
    ...unbuilt, state: 'built', schemaVersion: 1, revisionId: 'v1', grid, variants,
    hierarchy: { roots: nested ? ['pair', 'frame', 'reels', 'plate'] : roots, elements },
    layouts: { landscape: { size: source, safeArea: { x: 0, y: 0, ...source }, placements } },
  });
}
