import { colorTarget, colorWorkflow } from './color.ts';

export const materialWorkflow = { id: 'flux-control', version: 'v1' } as const;
export const defaultWorkflow = { id: 'flux-variant', version: 'v4' } as const;

// The redrawn outline (D41). The artist draws the change before it runs.
export const outlineWorkflow = { id: 'flux-outline', version: 'v1' } as const;

// A shape request that can't run says why: no Structure Control (hosted), or no room.
export type DefaultRouteReason = 'pattern' | 'structural' | 'figure' | 'unclassified' | 'shape-hosted' | 'shape-room';

export type RefinementRoute =
  | { kind: 'color'; hex: string; method: 'Offline color'; workflow: typeof colorWorkflow }
  | { kind: 'material'; method: 'Structure Control'; workflow: typeof materialWorkflow }
  | { kind: 'shape'; method: 'Structure Control'; workflow: typeof outlineWorkflow; tool: 'stretch' | 'brush' }
  | { kind: 'default'; method: 'Standard variant'; workflow: typeof defaultWorkflow; reason: DefaultRouteReason };

const figurePrompt = /\b(?:gown|dress|robe|cloak|tunic|cape|coat|jacket|shirt|blouse|skirt|pants|trousers|garment|outfit|costume|clothing|cloth|sleeves?|collar|bodice|hair|face|eyes|skin|hands?|pose|posture|figure|character|sorceress|person|woman|man|knight|wizard|girl|boy)\b/;
const figureName = /\b(?:figure|character|sorceress|person|woman|man|knight|wizard|hero|heroine)\b/;
const structuralPrompt = /\b(?:add|adding|attach|remove|removing|delete|replace|replacing|swap|flip|mirror|rotate|reorient|tilt|taller|shorter|wider|narrower|bigger|smaller|larger|resize|reshape|ornate|finial|handle|wings?|horns?|spires?|spikes?|flames?|fire|smoke|flowers?|vines?|moss|ivy|grow|sprout)\b/;
const patternPrompt = /\b(?:stripe[ds]?|striping|band(?:ed|s)?|checker(?:ed|board)?|plaid|tartan|polka\s*dots?|dotted|spotted|chevron|herringbone|paisley|damask|floral|pattern(?:ed|s)?|motif|zig-?zag|swirls?|spirals?|alternating)\b/;
// Words that name a material or a material surface. A route needs at least one.
const materials = new Set(('bronze brass copper iron steel silver gold golden pewter chrome tin titanium aluminum '
  + 'aluminium metal metallic patina patinated verdigris rust rusted rusty gilded forged stone marble granite sandstone '
  + 'limestone slate obsidian jade alabaster basalt quartz terracotta clay ceramic porcelain ivory bone concrete brick '
  + 'stucco plaster travertine onyx soapstone wood wooden oak walnut mahogany driftwood bamboo bark leather suede '
  + 'parchment woven wicker rattan glass crystal enamel enameled lacquer lacquered').split(' '));
// Everything else a material-only instruction may say.
const phrasing = new Set(('please give make turn change convert transform render recast refinish resurface redo replace '
  + 'swap coat coating cover covered cast carve carved apply look looks like appear it its this that the a an my whole '
  + 'entire selected prop object item element asset surface surfaces finish finished material texture to into from in of '
  + 'with and as be so some subtle heavy rich fine slightly highly natural antique vintage old '
  + 'worn aged weathered polished brushed burnished hammered tarnished oxidized oxidised oxidizing veined veins veining '
  + 'matte glossy smooth rough').split(' '));
// A color or shade is part of the material only when it names one or its patina or veins.
const shades = new Set(('red blue green yellow orange purple violet pink black white grey gray brown cream teal cyan amber '
  + 'tan beige dark light pale deep').split(' '));

// The tested shape changes: widen a base or add steps to one, and add leaves or handles.
const bases = new Set(['base', 'pedestal', 'plinth']);
const widening = new Set(['wide', 'wider', 'widen', 'widened', 'broad', 'broader', 'broaden']);
const stepping = new Set(['step', 'steps', 'stepped']);
const additions = new Set(['leaf', 'leaves', 'handle', 'handles']);
// Everything else a shape-only instruction may say: how to add it, how many and where.
const shaping = new Set(('please give make add adding attach put it its this that the a an my prop object item to on onto of '
  + 'with and as so at in out from each either both side sides top stem one two three four 1 2 3 4 pair single new another '
  + 'growing much far lot bit little slightly pointing sticking left right up down upward upwards outward outwards').split(' '));
// How big or what form. These count only right before the part they describe: "a large
// curved handle". On their own they resize or reshape the whole prop, which is untested.
const describing = new Set(('large larger big bigger small long short thin thick huge tiny curved curving curly round '
  + 'rounded looping sweeping pointed').split(' '));
// "Make the handles curved" changes a part that is already there. An added part is new.
const existing = new Set(['the', 'its', 'this', 'that', 'both', 'each', 'either']);

function words(text: string, label: string) {
  const split = (value: string) => value.replace(/['’]s\b/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  // The prop's name counts only as a whole, with or without its side, or as its
  // last noun. Its words are not a requested material, part or direction on their own.
  const name = split(label);
  const unsided = /^(left|right)$/.test(name[0] ?? '') ? name.slice(1) : name;
  const phrases = [name, unsided, name.slice(-1)].filter(phrase => phrase.length);
  const result = split(text);
  for (let i = 0; i < result.length; i++) {
    const phrase = phrases.find(value => value.every((word, j) => result[i + j] === word));
    if (phrase) result.splice(i, phrase.length, 'prop');
  }
  return result;
}

// Match the entire instruction, as materials do. One unknown word can be a second
// or untested change (a turn, a taller prop, a color), so it keeps the variant.
function shapeOnly(text: string, label: string): 'stretch' | 'brush' | undefined {
  // "The same seated stone lion, with a wider base" first describes what stays.
  // That description asks for nothing, up to the "with", "on", "and" or "but" that follows it.
  // Only at the very start: anywhere else "same" could hide a second change. The description
  // also ends where it starts to say how the prop should now be ("in bronze", "as a lion").
  const request = text.replace(/^(?:the |this )?same\b[^,.;:]*?(?=\b(?:with|on|and|but|plus|in|as|of|made|now|only|except|while)\b|[,.;:]|$)/, 'prop ');
  // A pattern is a surface request, whatever else the words say.
  if (patternPrompt.test(text)) return;
  const all = words(request, label);
  const part = (word: string) => bases.has(word) || stepping.has(word) || additions.has(word);
  const adjective = (word: string) => describing.has(word) || widening.has(word) || shades.has(word) || materials.has(word);
  if (!all.every((word, i) => {
    if (part(word) || widening.has(word) || shaping.has(word)) return true;
    // The noun these adjectives lead to.
    const noun = all.slice(i + 1).find(value => !adjective(value)) ?? '';
    if (describing.has(word)) return part(noun);
    // A color or material right before a part describes that part: the artist paints an
    // added part in its own color, and a stretched base keeps the material it has.
    return (shades.has(word) && additions.has(noun)) || (materials.has(word) && bases.has(noun));
  })) return;
  // Widening and steps are tested on a base only, never on a whole prop or an added part.
  const base = all.some(word => bases.has(word));
  const stretch = all.some(word => widening.has(word) || stepping.has(word));
  const added = all.findIndex(word => additions.has(word));
  if (added >= 0) {
    // The first mention must introduce the part, not point at one the prop already has.
    let before = added - 1;
    while (before >= 0 && adjective(all[before]!)) before--;
    if (existing.has(all[before] ?? '')) return;
  }
  if (stretch) return base ? 'stretch' : undefined;
  return added >= 0 ? 'brush' : undefined;
}

function normalize(text: string) {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

// Match the entire instruction, like offline color does. An unknown word can be
// a second change (a color, light, turn or addition), so it keeps the variant.
function materialOnly(text: string, label: string) {
  const all = words(text, label);
  if (!all.some(word => materials.has(word))) return false;
  // Swapping is a material change only when it swaps a surface.
  if (all.some(word => word === 'replace' || word === 'swap')
    && !all.some(word => /^(finish|surface|surfaces|material|texture)$/.test(word))) return false;
  return all.every((word, i) => {
    if (materials.has(word) || phrasing.has(word)) return true;
    if (!shades.has(word)) return false;
    const next = all.slice(i + 1).find(value => !shades.has(value));
    return !!next && (materials.has(next) || /^(veins|veining)$/.test(next));
  });
}

/**
 * Classify a prop refinement prompt according to D41:
 * 1. Exact whole-prop color -> offline guided-color/v1.
 * 2. Figure props -> flux-variant/v4.
 * 3. Instructions that only change the material -> local Structure Control (flux-control/v1).
 * 4. Instructions that only widen a base, add steps to one, or add leaves or handles
 *    -> the redrawn outline (flux-outline/v1), from the artist's drawing.
 * 5. Everything else -> flux-variant/v4, with the reason when one is recognized.
 */
export function classifyRefinement(prompt: string, elementName: string): RefinementRoute {
  const hex = colorTarget(prompt, elementName);
  if (hex) return { kind: 'color', hex, method: 'Offline color', workflow: colorWorkflow };
  const text = normalize(prompt);
  const label = normalize(elementName);
  if (!figureName.test(label) && materialOnly(text, label)) {
    return { kind: 'material', method: 'Structure Control', workflow: materialWorkflow };
  }
  if (figurePrompt.test(text) || figureName.test(label)) {
    return { kind: 'default', method: 'Standard variant', workflow: defaultWorkflow, reason: 'figure' };
  }
  const tool = shapeOnly(text, label);
  if (tool) return { kind: 'shape', method: 'Structure Control', workflow: outlineWorkflow, tool };
  if (structuralPrompt.test(text)) {
    return { kind: 'default', method: 'Standard variant', workflow: defaultWorkflow, reason: 'structural' };
  }
  if (patternPrompt.test(text)) {
    return { kind: 'default', method: 'Standard variant', workflow: defaultWorkflow, reason: 'pattern' };
  }
  return { kind: 'default', method: 'Standard variant', workflow: defaultWorkflow, reason: 'unclassified' };
}

export type RouteTarget = {
  maskId?: string | undefined;
  effects?: unknown;
  crop: {
    region: { width: number; height: number };
    output: { width: number; height: number };
  };
};

/**
 * Resolve the actual workflow that will run for a prop refinement given
 * the selected variant's registration and whether local material routing is active.
 */
export function planRefinementRoute(
  prompt: string,
  elementName: string,
  target: RouteTarget,
  localMaterialRouting: boolean,
  room = false,
): RefinementRoute {
  const route = classifyRefinement(prompt, elementName);
  if (route.kind === 'color') {
    const canColor = !!target.maskId && !!target.effects
      && target.crop.region.width === target.crop.output.width
      && target.crop.region.height === target.crop.output.height;
    return canColor ? route : { kind: 'default', method: 'Standard variant', workflow: defaultWorkflow, reason: 'unclassified' };
  }
  if (route.kind === 'material') {
    const canControl = localMaterialRouting && !!target.maskId && !!target.effects;
    return canControl ? route : { kind: 'default', method: 'Standard variant', workflow: defaultWorkflow, reason: 'unclassified' };
  }
  if (route.kind === 'shape') {
    const fallback = (reason: DefaultRouteReason) =>
      ({ kind: 'default', method: 'Standard variant', workflow: defaultWorkflow, reason }) as const;
    if (!localMaterialRouting) return fallback('shape-hosted');
    // The drawing alters the prop's registered mask, so an unregistered prop has nothing to redraw.
    if (!target.maskId || !target.effects) return fallback('structural');
    return room ? route : fallback('shape-room');
  }
  return route;
}

export function workflowMethodLabel(workflowId: string): string | undefined {
  switch (workflowId) {
    case 'flux-control': case 'flux-outline': return 'Structure Control';
    case 'flux-kontext': return 'Kontext';
    case 'guided-color': return 'Offline color';
    case 'flux-variant': return 'Standard variant';
    default: return undefined;
  }
}
