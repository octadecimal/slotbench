// Swaps every layer and the reel mask of a split scene for those of another split.
import { z } from 'zod';
import { Id } from '../contracts/geometry.ts';
import { Lock, Placement, VariantRef, type BuiltScene, type Element } from '../contracts/scene.ts';
import { addedLayers, repairKind, SavedSplit, SplitRepair } from '../splits/saved.ts';

/** What the scene keeps about a Frame or Panel that it doesn't show, so that it comes back as it was. */
export const LayerSettings = z.strictObject({
  name: z.string().trim().min(1), lock: Lock.exactOptional(), pivot: VariantRef.shape.pivot.exactOptional(),
  placement: Placement,
  /** Its place in the reels' group, from the front. */
  index: z.int().nonnegative(),
});
export type LayerSettings = z.infer<typeof LayerSettings>;

const Added = z.strictObject({
  variant: VariantRef,
  /** Only for a layer the scene doesn't show. Without them it comes in right beside the symbols. */
  settings: LayerSettings.exactOptional(),
});
export const SplitLayers = z.strictObject({
  background: VariantRef, panel: Added.exactOptional(), frame: Added.exactOptional(), foreground: VariantRef,
});
export type SplitLayers = z.infer<typeof SplitLayers>;

export const SwapSplit = z.strictObject({ type: z.literal('SwapSplit'), maskId: Id, layers: SplitLayers });
export type SwapSplit = z.infer<typeof SwapSplit>;

const added = ['frame', 'panel'] as const;
type AddedName = typeof added[number];
type Bound = Extract<Element, { variantId: string }>;

function splitVariants({ background, panel, frame, foreground }: SplitLayers) {
  return [background, ...panel ? [panel.variant] : [], ...frame ? [frame.variant] : [], foreground];
}

/** The same swap without a returning layer's settings, which don't tell one split from another. */
export function bareSwap({ type, maskId, layers: { background, panel, frame, foreground } }: SwapSplit): SwapSplit {
  return { type, maskId, layers: { background, ...panel && { panel: { variant: panel.variant } },
    ...frame && { frame: { variant: frame.variant } }, foreground } };
}

function parts({ hierarchy: { elements } }: BuiltScene) {
  const bound = (kind: Element['kind']) => elements.find((e): e is Bound => e.kind === kind && 'variantId' in e);
  const reels = elements.find(e => e.kind === 'reels')!;
  const group = elements.find((e): e is Extract<Element, { kind: 'group' }> => e.kind === 'group' && e.children.includes(reels.id));
  return { reels, group, background: bound('background'), panel: bound('panel'), frame: bound('frame'), foreground: bound('foreground') };
}

function settingsOf(scene: BuiltScene, name: AddedName): LayerSettings | undefined {
  const { group, [name]: layer } = parts(scene);
  if (!group || !layer) return;
  const pivot = layer.pivots && Object.hasOwn(layer.pivots, layer.variantId) ? layer.pivots[layer.variantId] : undefined;
  return { name: layer.name, ...layer.lock && { lock: layer.lock }, ...pivot && { pivot },
    placement: scene.layouts.landscape.placements[layer.id]!, index: group.children.indexOf(layer.id) };
}

/**
 * The swap that shows this scene's own split again. A layer that `without` lacks keeps its settings in it.
 * Nothing for a scene that doesn't show a split.
 */
export function shownSplit(scene: BuiltScene, without: { [Name in AddedName]?: unknown }): SwapSplit | undefined {
  const { background, foreground, ...rest } = parts(scene);
  const { maskId } = scene.grid;
  const variant = (layer: Bound) => scene.variants.find(v => v.id === layer.variantId)!;
  if (!maskId || !rest.group || !background || !foreground
    || scene.layouts.landscape.ground !== undefined || scene.night !== undefined || scene.layouts.portrait !== undefined || Boolean(scene.looks?.length)
    || scene.hierarchy.elements.some(e =>
      e.kind === 'light' || e.kind === 'prop' || e.kind === 'overlay' || (e.kind === 'frame' && e.lit) ||
      ((e.kind === 'shadow' || e.kind === 'glow') && 'variantId' in e))) {
    return;
  }
  const optional = (name: AddedName) => {
    const layer = rest[name];
    const settings = without[name] ? undefined : settingsOf(scene, name);
    return layer && { variant: variant(layer), ...settings && { settings } };
  };
  const panel = optional('panel'), frame = optional('frame');
  return { type: 'SwapSplit', maskId, layers: { background: variant(background), ...panel && { panel },
    ...frame && { frame }, foreground: variant(foreground) } };
}

/** How a scene last showed a Frame or Panel, and the order of the reels' group then. */
export const LastShown = z.strictObject({ settings: LayerSettings, order: z.array(Id) });
export type LastShown = z.infer<typeof LastShown>;

export function lastShown(scene: BuiltScene, name: AddedName): LastShown | undefined {
  const settings = settingsOf(scene, name), order = parts(scene).group?.children;
  return settings && order && { settings, order };
}

/** What one finished split offers a scene. */
export const OfferedSplit = z.strictObject({
  maskId: Id,
  layers: z.strictObject({ background: VariantRef, panel: VariantRef.exactOptional(), frame: VariantRef.exactOptional(), foreground: VariantRef }),
});
export type OfferedSplit = z.infer<typeof OfferedSplit>;
export const LastLayers = z.strictObject({ frame: LastShown.exactOptional(), panel: LastShown.exactOptional() });
export type LastLayers = z.infer<typeof LastLayers>;

export const FinishedSplit = OfferedSplit.extend({
  id: SavedSplit.shape.id, method: SavedSplit.shape.method, createdAt: SavedSplit.shape.createdAt,
});
export type FinishedSplit = z.infer<typeof FinishedSplit>;
/** One of a split with a corrected edge or a filled area, which only a scene that shows the split `of` can use. */
export const FinishedRepair = FinishedSplit.extend({ of: SplitRepair.shape.of, ...repairKind });
/** Oldest first. */
export const FinishedSplits = z.strictObject({ splits: z.array(FinishedSplit), repairs: z.array(FinishedRepair), last: LastLayers });
export type FinishedSplits = z.infer<typeof FinishedSplits>;

/** The swap to a finished split. A Frame or Panel that comes back is as the scene last showed it. */
export function swapTo(scene: BuiltScene, { maskId, layers }: OfferedSplit, last: LastLayers): SwapSplit {
  const shown = parts(scene);
  const layer = (name: AddedName) => {
    const variant = layers[name], known = shown[name] ? undefined : last[name];
    if (!variant) return;
    if (!known) return { variant };
    // Its place counts only the layers that are there again.
    const { settings, order } = known;
    const index = order.slice(0, settings.index).filter(id => id === shown.reels.id || added.some(other => id === addedLayers[other] && layers[other])).length;
    return { variant, settings: { ...settings, index } };
  };
  const panel = layer('panel'), frame = layer('frame');
  return { type: 'SwapSplit', maskId, layers: { background: layers.background, ...panel && { panel }, ...frame && { frame }, foreground: layers.foreground } };
}

/** The Frame and Panel that a swap takes out of the scene. */
export function leaving(scene: BuiltScene, { layers }: SwapSplit): Element[] {
  const shown = parts(scene);
  return added.flatMap(name => shown[name] && !layers[name] ? [shown[name]] : []);
}

/**
 * Shows the swap's split in the scene, in place, and returns the swap back. Nothing on a scene it doesn't fit.
 * Names, places, sizes, order, visibility and locks stay, and a pivot moves to the layer's new picture.
 */
export function showSplit(scene: BuiltScene, { maskId, layers }: SwapSplit): SwapSplit | undefined {
  const previous = shownSplit(scene, layers);
  const { reels, group, ...shown } = parts(scene);
  if (!previous || !group || added.some(name => shown[name] && layers[name]?.settings)) return;
  const { elements } = scene.hierarchy;
  const { placements } = scene.layouts.landscape;

  for (const element of leaving(scene, { type: 'SwapSplit', maskId, layers })) {
    group.children.splice(group.children.indexOf(element.id), 1);
    elements.splice(elements.indexOf(element), 1);
    delete placements[element.id];
  }
  for (const [name, variant] of [['background', layers.background], ['panel', layers.panel?.variant],
    ['frame', layers.frame?.variant], ['foreground', layers.foreground]] as const) {
    const element = shown[name];
    if (!element || !variant) continue;
    const pivot = element.pivots && Object.hasOwn(element.pivots, element.variantId) ? element.pivots[element.variantId] : undefined;
    element.variantId = variant.id;
    if (pivot) element.pivots = { [variant.id]: pivot };
    else delete element.pivots;
  }
  // Known places from the front, because each counts the ones before it. The others then go right beside the reels.
  const coming = added.flatMap(name => {
    const layer = layers[name];
    return layer && !shown[name] ? [{ name, ...layer }] : [];
  }).sort((a, b) => (a.settings?.index ?? Number.MAX_SAFE_INTEGER) - (b.settings?.index ?? Number.MAX_SAFE_INTEGER));
  for (const { name, variant, settings } of coming) {
    const id = addedLayers[name];
    const { name: title, lock, pivot, placement, index } = settings ?? {
      name: { frame: 'Frame', panel: 'Panel' }[name],
      placement: { position: { ...variant.pivot }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
      index: group.children.indexOf(reels.id) + (name === 'panel' ? 1 : 0),
    };
    if (index > group.children.length) return;
    group.children.splice(index, 0, id);
    placements[id] = structuredClone(placement);
    const element: Element = { id, name: title, ...lock && { lock }, kind: name, assetId: variant.assetId, variantId: variant.id,
      ...pivot && { pivots: { [variant.id]: pivot } } };
    const panel = name === 'frame' ? elements.findIndex(e => e.kind === 'panel') : -1;
    elements.splice(panel < 0 ? elements.length : panel, 0, element);
  }
  const symbolAssets = new Set(
    (scene.symbols ?? []).flatMap(s => s.shadow ? [s.assetId, s.shadow.assetId] : [s.assetId]),
  );
  const seen = new Set<string>();
  scene.variants = [...splitVariants(layers), ...scene.variants.filter(v => symbolAssets.has(v.assetId))]
    .filter(v => !seen.has(v.id) && seen.add(v.id));
  scene.grid.maskId = maskId;
  return previous;
}
