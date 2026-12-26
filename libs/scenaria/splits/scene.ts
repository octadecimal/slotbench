// The scene a split build opens. The worker and a tour's sample both make theirs here.
import { BuiltScene, type ApprovedBreakdown, type Element, type Placement, type VariantRef } from '../contracts/index.ts';
import { addedLayers } from './saved.ts';

function placement(x = 0, y = 0): Placement {
  return { position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 };
}

const layerNames = { background: 'Background', panel: 'Panel', frame: 'Frame', foreground: 'Foreground' } as const;
type LayerName = keyof typeof layerNames;

/** The layer's element: the approved one, or the one the build adds beside the reels. */
export function layerElement(plan: ApprovedBreakdown, name: LayerName) {
  return name === 'frame' || name === 'panel' ? addedLayers[name] : plan.elements.find(e => e.kind === name)!.id;
}

/** The three-layer scene. Every layer is a full picture at the concept's size, so they agree at rest. */
export function assembleSplitScene(plan: ApprovedBreakdown, variants: VariantRef[], maskId: string) {
  const { projectId, sceneId, roots, grid, source } = plan;
  const has = (id: string) => variants.some(v => v.assetId === id);
  const placements: Record<string, Placement> = {};
  const bound = (id: string, name: string, kind: LayerName): Element => {
    const variant = variants.find(v => v.assetId === id)!;
    placements[id] = placement(variant.pivot.x, variant.pivot.y);
    return { id, name, kind, assetId: id, variantId: variant.id };
  };
  const elements = plan.elements.flatMap((node): Element[] => {
    if ('region' in node) return node.kind === 'prop' ? [] : [bound(node.id, node.name, node.kind)];
    placements[node.id] = placement();
    if (node.kind === 'group') {
      return [{ ...node, children: [...has(addedLayers.frame) ? [addedLayers.frame] : [], ...node.children,
        ...has(addedLayers.panel) ? [addedLayers.panel] : []] }];
    }
    return [node];
  });
  for (const name of ['frame', 'panel'] as const) {
    if (has(addedLayers[name])) elements.push(bound(addedLayers[name], layerNames[name], name));
  }
  return BuiltScene.parse({ projectId, sceneId, state: 'built', schemaVersion: 1, revisionId: crypto.randomUUID(),
    hierarchy: { roots, elements }, variants, grid: { ...grid, maskId },
    layouts: { landscape: { size: source, safeArea: { x: 0, y: 0, ...source }, placements } } });
}
