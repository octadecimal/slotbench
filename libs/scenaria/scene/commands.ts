import { z } from 'zod';
import { drawScene, isLamp, isSun } from '@slotbench/scene';
import { provisionalSymbols } from './symbols.ts';
import {
  ApprovedBreakdown, BuiltScene, Color, GamePlan, Id, Lock, Look, PieceSource, Placement, Point, PortraitLayout,
  Region, SceneSymbol, SymbolId,
  UnbuiltScene, VariantRef, type Element, type SceneDocument,
} from '../contracts/index.ts';
import { bareSwap, leaving, showSplit, shownSplit, SwapSplit } from './swap.ts';
import { SceneConflict } from './conflict.ts';
import {
  lightKindOf, readLightShadows, readSceneLight, SetLightShadows, SetSceneGround, SetSceneLight, SetSceneNight,
  tieSceneLight, writeLightShadows, writeSceneLight,
} from './lights.ts';
import {
  castEffects, ownEffects, pictureEntry, pieceArtworkAssets, propMembers, propSnapshot, readPicture,
  SetPieceEffects, SetPiecePictures, SetProp, snapshotNodes, writeEffects, writePictures, writeProp,
} from './pieces.ts';
export { SceneConflict } from './conflict.ts';

// Supplied by the caller after authentication. The repository assigns a
// fresh revision and commits the result only against the same current head.
const context = z.strictObject({
  actor: z.enum(['artist', 'director']),
  revisionId: Id,
  confirmation: z.string().optional(),
  verifiedFrameFeet: z.record(Id, Point).optional(),
});
export type CommandContext = z.infer<typeof context>;

export const InitializeScene = z.strictObject({
  type: z.literal('InitializeScene'), commandId: Id, approvalId: Id, planRevision: z.int().positive(),
  document: BuiltScene,
});
export type InitializeScene = z.infer<typeof InitializeScene>;

export const InitializeFromPieces = z.strictObject({
  type: z.literal('InitializeFromPieces'),
  commandId: Id,
  conceptJobId: Id,
  plan: GamePlan,
  pieces: z.array(PieceSource).min(1),
  document: BuiltScene,
});
export type InitializeFromPieces = z.infer<typeof InitializeFromPieces>;

export const LayoutName = z.enum(['landscape', 'portrait']);
export type LayoutName = z.infer<typeof LayoutName>;

export const GridSymbolsUpdate = z.strictObject({
  columns: z.int().positive(),
  rows: z.int().positive(),
  symbols: z.array(SymbolId),
}).refine(g => g.symbols.length === g.columns * g.rows, 'Expected one symbol per cell');
export type GridSymbolsUpdate = z.infer<typeof GridSymbolsUpdate>;

export const SymbolLookPicture = z.strictObject({
  variantId: Id.nullable().optional(),
  shadowVariantId: Id.nullable().optional(),
}).refine(v => v.variantId !== undefined || v.shadowVariantId !== undefined,
  'Look symbol picture must specify variantId or shadowVariantId');
export type SymbolLookPicture = z.infer<typeof SymbolLookPicture>;

const symbolLookMap = z.custom<Record<string, z.infer<typeof SymbolLookPicture> | null>>(
  v => typeof v === 'object' && v !== null && !Object.hasOwn(v, '__proto__'),
  'Invalid key: __proto__',
).pipe(z.record(Id, SymbolLookPicture.nullable()));

export const OverlaySpec = z.strictObject({
  id: Id,
  name: z.string().trim().min(1),
  assetId: Id,
  variantId: Id,
  lock: Lock.optional(),
  pivots: z.record(Id, Point).optional(),
  placement: Placement,
  portraitPlacement: Placement.optional(),
  index: z.int().nonnegative().optional(),
  portraitPicture: Id.optional(),
  looks: z.array(z.strictObject({
    lookId: Id,
    picture: Id.optional(),
    portraitPicture: Id.optional(),
    tint: Color.optional(),
  }).refine(l => l.picture !== undefined || l.portraitPicture !== undefined || l.tint !== undefined,
    'Overlay look override must specify picture, portraitPicture, or tint'))
    .refine(looks => new Set(looks.map(l => l.lookId)).size === looks.length,
      'Overlay look overrides must not repeat a lookId').optional(),
});
export type OverlaySpec = z.infer<typeof OverlaySpec>;

export const Edit = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('MoveElement'), position: Point, layout: LayoutName.optional() }),
  z.strictObject({ type: z.literal('SetGridOpening'), opening: Region }),
  z.strictObject({
    type: z.literal('ResizeElement'), scaleX: Placement.shape.scaleX.optional(), scaleY: Placement.shape.scaleY.optional(),
    layout: LayoutName.optional(),
  }).refine(e => e.scaleX !== undefined || e.scaleY !== undefined),
  z.strictObject({ type: z.literal('SetVisibility'), visible: z.boolean(), layout: LayoutName.optional() }),
  z.strictObject({ type: z.literal('ReorderElement'), siblings: z.array(Id).min(1) }),
  z.strictObject({
    type: z.literal('AdjustEffect'), opacity: Placement.shape.opacity.optional(),
    tint: z.string().regex(/^#[\da-fA-F]{6}$/).optional(),
    layout: LayoutName.optional(),
  }).refine(e => (e.opacity !== undefined || e.tint !== undefined) && !(e.tint !== undefined && e.layout !== undefined)),
  z.strictObject({ type: z.literal('SetPivot'), variantId: Id, pivot: Point.nullable() }),
  z.strictObject({ type: z.literal('SelectVariant'), variantId: Id, variant: VariantRef.optional(),
    initialPivot: Point.nullable().optional() }),
  z.strictObject({ type: z.literal('SetLock'), lock: Lock.nullable() }),
  z.strictObject({ type: z.literal('SetPortraitLayout'), layout: PortraitLayout, variants: z.array(VariantRef).optional() }),
  z.strictObject({ type: z.literal('RemovePortraitLayout') }),
  z.strictObject({
    type: z.literal('SetLook'), look: Look, index: z.int().nonnegative().optional(), variants: z.array(VariantRef).optional(),
  }),
  z.strictObject({ type: z.literal('RemoveLook'), lookId: Id }),
  z.strictObject({
    type: z.literal('SetSymbols'),
    symbols: z.array(SceneSymbol).nullable().optional(),
    grid: GridSymbolsUpdate.optional(),
    symbolScale: z.number().positive().nullable().optional(),
    clearShadows: z.array(SymbolId).optional(),
    variants: z.array(VariantRef).optional(),
  }).refine(e => e.symbols !== undefined || e.grid !== undefined || e.symbolScale !== undefined,
    'SetSymbols must change symbols, grid, or symbolScale'),
  z.strictObject({
    type: z.literal('SetSymbolPicture'),
    symbolId: SymbolId,
    variantId: Id,
    shadow: z.strictObject({ assetId: Id, variantId: Id }).nullable().optional(),
    looks: symbolLookMap.optional(),
    variants: z.array(VariantRef).optional(),
  }),
  z.strictObject({
    type: z.literal('SetReelWindows'),
    maskId: Id.nullable().optional(),
    opening: Region.optional(),
    overlay: OverlaySpec.nullable().optional(),
    variants: z.array(VariantRef).optional(),
  }).refine(e => e.maskId !== undefined || e.opening !== undefined || e.overlay !== undefined,
    'SetReelWindows must change maskId, opening, or overlay'),
  SetPiecePictures,
  SetPieceEffects,
  SetProp,
  SetSceneLight,
  SetLightShadows,
  SetSceneGround,
  SetSceneNight,
  // Aimed at the reels, whose mask it changes with every layer.
  SwapSplit,
]);
export type Edit = z.infer<typeof Edit>;

export function isWholeGameEdit(edit: Edit): boolean {
  switch (edit.type) {
    case 'MoveElement':
    case 'ResizeElement':
    case 'SetVisibility':
    case 'AdjustEffect':
      return edit.layout !== undefined;
    case 'SetPortraitLayout':
    case 'RemovePortraitLayout':
    case 'SetLook':
    case 'RemoveLook':
    case 'SetSymbols':
    case 'SetSymbolPicture':
    case 'SetReelWindows':
    case 'SetPiecePictures':
    case 'SetPieceEffects':
    case 'SetProp':
    case 'SetSceneLight':
    case 'SetLightShadows':
    case 'SetSceneGround':
    case 'SetSceneNight':
      return true;
    default:
      return false;
  }
}

// Legacy commands keep their original edit-shaped expectations. New commands
// carry a named snapshot of each affected part, never an authorization token.
export const Expected = z.union([Edit, z.strictObject({
  type: z.literal('SceneParts'), parts: z.record(z.string(), z.string()),
})]);
export type Expected = z.infer<typeof Expected>;

export const EditCommand = z.strictObject({
  commandId: Id, expectedRevision: Id, target: Id, edit: Edit, expected: Expected.optional(),
});
export type EditCommand = z.infer<typeof EditCommand>;

/**
 * Whether one piece of the scene can get another picture on its own.
 * Refused for overlays, shadows and glows, for non-props in a split scene,
 * when the piece has another picture in the upright layout or a look, or when
 * it owns a shadow or glow with its own picture (as a child or via `castBy`).
 */
export function canChangePicture(scene: BuiltScene, elementId: string): boolean {
  const element = scene.hierarchy.elements.find(e => e.id === elementId);
  if (!element || !('variantId' in element)) return false;
  if (element.kind === 'overlay' || element.kind === 'shadow' || element.kind === 'glow') return false;
  if (scene.grid.maskId && element.kind !== 'prop') return false;
  if (scene.layouts.portrait?.pictures && Object.hasOwn(scene.layouts.portrait.pictures, elementId)) return false;
  if (scene.looks?.some(look =>
    (look.pictures && Object.hasOwn(look.pictures, elementId))
    || (look.portraitPictures && Object.hasOwn(look.portraitPictures, elementId)))) {
    return false;
  }
  const byId = new Map(scene.hierarchy.elements.map(e => [e.id, e]));
  if (element.kind === 'prop' && element.children.some(childId => {
    const child = byId.get(childId);
    return child !== undefined && (child.kind === 'shadow' || child.kind === 'glow') && 'variantId' in child;
  })) {
    return false;
  }
  if (castEffects(scene, elementId).length) {
    return false;
  }
  return true;
}

export class LockError extends Error {
  readonly confirmation: string | undefined;
  readonly locks: readonly { id: string; name: string; lock: string }[];

  constructor(confirmation?: string, locks: readonly { id: string; name: string; lock: string }[] = []) {
    super('Edit blocked by a scene lock');
    this.confirmation = confirmation;
    this.locks = locks;
  }
}

export function initializeScene(current: SceneDocument, approval: ApprovedBreakdown,
  input: InitializeScene, authority: CommandContext) {
  const identity = UnbuiltScene.parse(current);
  const plan = ApprovedBreakdown.parse(approval);
  const { document, commandId, approvalId, planRevision } = InitializeScene.parse(input);
  const { actor, revisionId } = context.parse(authority);
  const matches = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const elements = new Map(document.hierarchy.elements.map(e => [e.id, e]));
  // The build may add three registered sprites to each prop, and the reel mask to the
  // grid. Beside the reels in an approved group it may add the frame and the panel that
  // it separated, right in front of the symbols and right behind them.
  const grid = { ...document.grid };
  delete grid.maskId;
  const added = (kind: Element['kind']) => document.hierarchy.elements
    .filter(e => e.kind === kind && !plan.elements.some(subject => subject.id === e.id)).map(e => e.id);
  const reels = plan.elements.find(e => e.kind === 'reels')!.id;
  const built = (children: string[]) =>
    children.flatMap(id => id === reels ? [...added('frame'), id, ...added('panel')] : [id]);
  if ([plan, document].some(s => s.projectId !== identity.projectId || s.sceneId !== identity.sceneId)
    || plan.approvalId !== approvalId || plan.planRevision !== planRevision
    || plan.grid.symbols.some(id => !provisionalSymbols.includes(id))
    || !matches(plan.grid, grid) || !matches(plan.source, document.layouts.landscape.size)
    || !matches(plan.roots, document.hierarchy.roots)
    || plan.elements.some(subject => {
      const element = elements.get(subject.id);
      return element?.kind !== subject.kind || element.name !== subject.name
        || (subject.kind === 'group' && (element.kind !== 'group' || !matches(built(subject.children), element.children)));
    })) {
    throw new SceneConflict('Scene does not match the current approval');
  }
  document.revisionId = revisionId;
  return { scene: document, actor, commandId };
}

export function initializeFromPieces(current: SceneDocument, input: InitializeFromPieces, authority: CommandContext) {
  const identity = UnbuiltScene.parse(current);
  const { document, commandId, pieces } = InitializeFromPieces.parse(input);
  const { actor, revisionId } = context.parse(authority);
  if (document.projectId !== identity.projectId || document.sceneId !== identity.sceneId) {
    throw new SceneConflict('Scene does not match project');
  }
  const elements = new Map(document.hierarchy.elements.map(e => [e.id, e]));
  for (const piece of pieces) {
    const element = elements.get(piece.elementId);
    if (!element || !('variantId' in element) || element.variantId !== piece.variantId) {
      throw new SceneConflict('Piece does not match an element in the scene');
    }
    const checkEffect = (effect: typeof piece.shadow, expectedKind: 'shadow' | 'glow') => {
      if (!effect) return;
      const target = elements.get(effect.elementId);
      const isChild = 'children' in element && element.children.includes(effect.elementId);
      const casts = target !== undefined && 'castBy' in target && target.castBy === piece.elementId;
      if (!target || target.kind !== expectedKind || !('variantId' in target) || target.variantId !== effect.variantId
        || (!isChild && !casts)) {
        throw new SceneConflict('Piece effect does not match an element in the scene');
      }
    };
    checkEffect(piece.shadow, 'shadow');
    checkEffect(piece.light, 'glow');
  }
  document.revisionId = revisionId;
  return { scene: document, actor, commandId };
}

function closeNumber(a: number, b: number) {
  return Math.abs(a - b) <= 1e-5;
}

function sameWorldPlacement(
  scene: BuiltScene,
  layoutKey: 'landscape' | 'portrait',
  parentId: string | undefined,
  a: z.infer<typeof Placement>,
  b: z.infer<typeof Placement>,
) {
  const layout = scene.layouts[layoutKey]!;
  const parent = parentId
    ? drawScene(scene, 0, { lighting: false, layout: layoutKey }).nodes.get(parentId)!
    : { world: { a: 1, b: 0, c: 0, d: 1, tx: layout.safeArea.x, ty: layout.safeArea.y }, opacity: 1, visible: true };
  const world = (p: z.infer<typeof Placement>) => {
    const m = parent.world;
    const cos = Math.cos(p.rotation), sin = Math.sin(p.rotation);
    const ma = m.a * cos * p.scaleX + m.c * sin * p.scaleX;
    const mb = m.b * cos * p.scaleX + m.d * sin * p.scaleX;
    const mc = m.a * -sin * p.scaleY + m.c * cos * p.scaleY;
    const md = m.b * -sin * p.scaleY + m.d * cos * p.scaleY;
    return {
      visible: parent.visible && p.visible,
      opacity: parent.opacity * p.opacity,
      x: m.a * p.position.x + m.c * p.position.y + m.tx,
      y: m.b * p.position.x + m.d * p.position.y + m.ty,
      scale: (Math.hypot(ma, mb) + Math.hypot(mc, md)) / 2,
    };
  };
  const wa = world(a), wb = world(b);
  return wa.visible === wb.visible
    && closeNumber(wa.x, wb.x) && closeNumber(wa.y, wb.y)
    && closeNumber(wa.scale, wb.scale)
    && closeNumber(wa.opacity, wb.opacity);
}

function sameCompensatedLight(
  scene: BuiltScene,
  a: NonNullable<SetSceneLight['light']>,
  b: NonNullable<SetSceneLight['light']>,
) {
  const stripLock = (el: typeof a.element) => {
    const copy = { ...el };
    delete copy.lock;
    return copy;
  };
  if (canonical(stripLock(a.element)) !== canonical(stripLock(b.element))) return false;
  if (!sameWorldPlacement(scene, 'landscape', a.parent, a.landscape, b.landscape)) return false;
  if (Boolean(a.portrait) !== Boolean(b.portrait)) return false;
  if (a.portrait && b.portrait && !sameWorldPlacement(scene, 'portrait', a.parent, a.portrait, b.portrait)) return false;
  const parentOpacity = (layoutKey: 'landscape' | 'portrait', parentId: string | undefined) => {
    if (!parentId) return 1;
    return drawScene(scene, 0, { lighting: false, layout: layoutKey }).nodes.get(parentId)?.opacity ?? 1;
  };
  const la = a.looks ?? [], lb = b.looks ?? [];
  if (la.length !== lb.length) return false;
  return la.every((entry, i) => {
    const other = lb[i]!;
    if (entry.id !== other.id) return false;
    if (entry.light?.tint !== other.light?.tint) return false;
    if ((entry.light?.strength === undefined) !== (other.light?.strength === undefined)) return false;
    if (entry.light?.strength === undefined) return true;
    const sa = entry.light.strength, sb = other.light!.strength!;
    const pLand = parentOpacity('landscape', a.parent);
    if (!closeNumber(pLand * sa, pLand * sb)) return false;
    if (scene.layouts.portrait) {
      const pPort = parentOpacity('portrait', a.parent);
      if (!closeNumber(pPort * sa, pPort * sb)) return false;
    }
    return true;
  });
}

// Store artist inverses in the session. To undo, add a fresh commandId and
// the current expectedRevision. The returned inverse of that edit is redo.
export function applyEdit(current: BuiltScene, input: EditCommand, authority: CommandContext) {
  const scene = BuiltScene.parse(current);
  const command = EditCommand.parse(input);
  const { actor, revisionId, confirmation, verifiedFrameFeet } = context.parse(authority);
  const { commandId, target, edit } = command;
  if (command.expectedRevision !== scene.revisionId || scene.revisionId === revisionId) {
    throw new SceneConflict('Expected a current base and a fresh revision');
  }
  const elements = new Map(scene.hierarchy.elements.map(e => [e.id, e]));
  const parents = new Map<string, Element>();
  for (const node of elements.values()) {
    if ('children' in node) for (const id of node.children) parents.set(id, node);
  }
  const element = elements.get(target);
  if (!element && edit.type !== 'SetProp' && edit.type !== 'SetSceneLight') throw new SceneConflict('Missing target');
  const parent = parents.get(target);
  const siblings = parent && 'children' in parent ? parent.children : scene.hierarchy.roots;
  if (edit.type === 'SetLock' && actor !== 'artist') throw new LockError();

  if (edit.type === 'SwapSplit') {
    const lights = scene.hierarchy.elements.filter(e => e.kind === 'light');
    if (lights.length) throw new SceneConflict(`Cannot swap a split with scene light ${lights.map(e => e.id).join(', ')}`);
  }
  if (edit.type === 'SetPortraitLayout' || edit.type === 'RemovePortraitLayout') {
    const before = scene.layouts.portrait?.ground;
    const after = edit.type === 'SetPortraitLayout' ? edit.layout.ground : undefined;
    if (before?.top !== after?.top || before?.depth !== after?.depth) throw new SceneConflict('Cannot change ground');
  }

  const swapped = edit.type === 'SwapSplit' ? { left: leaving(scene, edit), layers: [...elements.values()] } : undefined;
  const beforePortrait = edit.type === 'SetPortraitLayout' || edit.type === 'RemovePortraitLayout'
    ? structuredClone(scene.layouts.portrait) : undefined;
  const beforeLook = edit.type === 'SetLook' || edit.type === 'RemoveLook'
    ? structuredClone(scene.looks?.find(l => l.id === (edit.type === 'SetLook' ? edit.look.id : edit.lookId)))
    : undefined;
  const beforeWindows = edit.type === 'SetReelWindows'
    ? {
      maskId: scene.grid.maskId ?? null,
      opening: structuredClone(scene.grid.opening),
      overlay: snapshotOverlay(scene),
      wasSplit: scene.hierarchy.elements.some(e => e.kind === 'foreground' || e.kind === 'panel'),
    }
    : undefined;
  const beforeSymbols = edit.type === 'SetSymbols'
    ? { symbols: structuredClone(scene.symbols), grid: structuredClone(scene.grid) }
    : undefined;
  // Validate on the private copy before offering to override any locks.
  const inverse = inverseFor(scene, command);
  const previous = inverse.edit;
  if (edit.type === 'SetPiecePictures') {
    if (shownSplit(scene, {})) throw new SceneConflict('Use SwapSplit to change pictures of a split scene');
    addVariants(scene, edit.variants);
    writePictures(scene, target, edit, command.expected?.type === 'SceneParts');
  } else if (edit.type === 'SetPieceEffects') {
    addVariants(scene, edit.variants);
    writeEffects(scene, target, edit, command.expected?.type === 'SceneParts');
    pruneUnusedVariants(scene);
  } else if (edit.type === 'SetProp') {
    addVariants(scene, edit.variants);
    writeProp(scene, target, edit, command.expected?.type === 'SceneParts');
    if (!edit.nodes) pruneUnusedVariants(scene);
  } else if (edit.type === 'SetSceneLight') {
    const beforeLight = readSceneLight(current, target);
    const sameParent = beforeLight?.parent === edit.light?.parent;
    const stripStrength = (entries: NonNullable<typeof beforeLight>['looks']) =>
      (entries ?? []).map(({ id, light, sun }) => ({
        id,
        ...(light && { light: { ...(light.tint !== undefined && { tint: light.tint }) } }),
        ...(sun && { sun }),
      }));
    if (edit.light && (sameParent || edit.lightKind !== 'lamp'
      ? (beforeLight || command.expected === undefined) && canonical(edit.light.looks ?? []) !== canonical(beforeLight?.looks ?? [])
      : command.expected === undefined && canonical(stripStrength(edit.light.looks)) !== canonical(stripStrength(beforeLight?.looks)))) {
      throw new SceneConflict('Use SetLook to change light settings in a look');
    }
    if (edit.light && beforeLight && edit.lightKind === 'lamp' && !sameParent) {
      const expectedTie = tieSceneLight(current, target, edit.light.parent, { allowGroup: true });
      if (!expectedTie.ok) throw new SceneConflict(expectedTie.reason);
      if (!sameCompensatedLight(current, edit.light, expectedTie.edit.light!)) {
        throw new SceneConflict('Lamp tie does not match the current scene');
      }
    }
    writeSceneLight(scene, target, edit);
  } else if (edit.type === 'SetLightShadows') {
    if (!edit.pieces.some(p => p.id === target)) throw new SceneConflict('Expected a shadow choice on the target');
    writeLightShadows(scene, verifiedFrameFeet === undefined ? edit : {
      ...edit, pieces: edit.pieces.map(piece =>
        elements.get(piece.id)?.kind === 'frame' ? { ...piece, feet: verifiedFrameFeet } : piece),
    });
  } else if (edit.type === 'SetSceneGround') {
    if (element?.kind !== 'background') throw new SceneConflict('Expected background');
    const layout = scene.layouts[edit.layout];
    if (!layout) throw new SceneConflict('Scene has no ' + edit.layout + ' layout');
    if (edit.ground) {
      if (edit.ground.top > layout.size.height) throw new SceneConflict('Ground top exceeds ' + edit.layout + ' height');
      layout.ground = edit.ground;
    } else delete layout.ground;
  } else if (edit.type === 'SetSceneNight') {
    if (element?.kind !== 'background') throw new SceneConflict('Expected background');
    if (edit.night) scene.night = edit.night;
    else delete scene.night;
  } else {
    write(scene, element!, siblings, command);
  }
  scene.revisionId = revisionId;
  const result = BuiltScene.safeParse(scene);
  if (!result.success) throw new SceneConflict('Invalid scene after ' + edit.type + ': ' + result.error.issues[0]?.message,
    { cause: result.error });

  const affected = new Set<Element>(swapped?.layers);
  if (previous.type === 'ReorderElement') {
    const oldIndex = new Map(previous.siblings.map((id, i) => [id, i]));
    let furthest = -1;
    for (const [i, id] of siblings.entries()) {
      // A sibling staying at i is crossed exactly when a later sibling
      // moved ahead of it. Swaps wholly on either side leave it alone.
      const before = oldIndex.get(id)!;
      if (before !== i || furthest > i) affected.add(elements.get(id)!);
      furthest = Math.max(furthest, before);
    }
  } else if (element) {
    affected.add(element);
  }
  // Iterating a Set visits newly added children too. Expand just the edited
  // subtrees before checking ancestors, so unrelated branches stay editable.
  // A swap already counts every layer the scene had, and a layer it adds has no lock to break.
  if (edit.type !== 'SetLock' && edit.type !== 'SetPieceEffects' && !swapped) {
    for (const node of affected) {
      if ('children' in node) for (const id of node.children) affected.add(elements.get(id)!);
    }
  }
  for (let ancestor = parent; ancestor; ancestor = parents.get(ancestor.id)) affected.add(ancestor);
  const blockedSet = new Set(
    beforePortrait || beforeLook || beforeWindows || beforeSymbols || edit.type === 'SetPortraitLayout' || edit.type === 'SetLook'
      || edit.type === 'SetPiecePictures' || edit.type === 'SetPieceEffects' || edit.type === 'SetProp'
      || edit.type === 'SetSceneLight' || edit.type === 'SetLightShadows' || edit.type === 'SetSceneGround' || edit.type === 'SetSceneNight'
      ? []
      : [...affected].filter(e => e.lock && (protects(e.lock, edit) || swapped?.left.includes(e))),
  );
  const addBlocked = (id: string, kind: 'layout' | 'artwork', descendantFilter?: (child: Element) => boolean) => {
    for (let node: Element | undefined = elements.get(id); node; node = parents.get(node.id)) {
      if (node.lock && (node.lock === 'all' || node.lock === kind)) blockedSet.add(node);
    }
    const checkCaster = (effect: Element | undefined) => {
      if (!effect || !('castBy' in effect) || !effect.castBy) return;
      for (let caster = elements.get(effect.castBy); caster; caster = parents.get(caster.id)) {
        if (caster.lock && (caster.lock === 'all' || caster.lock === kind)) blockedSet.add(caster);
      }
    };
    checkCaster(elements.get(id));
    if (!descendantFilter) return;
    const queue = [elements.get(id)];
    for (const node of queue) {
      if (!node || !('children' in node)) continue;
      for (const childId of node.children) {
        const child = elements.get(childId);
        if (!child) continue;
        if (descendantFilter(child)) {
          if (child.lock && (child.lock === 'all' || child.lock === kind)) blockedSet.add(child);
          checkCaster(child);
          queue.push(child);
        }
      }
    }
  };
  const allDescendants = () => true;
  const pictureDependentChild = (child: Element) =>
    child.kind === 'artwork' || ((child.kind === 'shadow' || child.kind === 'glow') && !('variantId' in child));
  const tintDependentChild = (child: Element) => child.kind === 'artwork';
  if (edit.type === 'SetSceneLight' && previous.type === 'SetSceneLight') {
    const before = previous.light, after = readSceneLight(result.data, target);
    if (!before && after?.element.lock && actor !== 'artist') throw new LockError();
    const position = (light: typeof before) =>
      light && [light.parent, light.index, light.landscape, light.portrait, light.looks?.flatMap(entry =>
        entry.light?.strength !== undefined || entry.sun ? [[entry.id, entry.light?.strength ?? entry.sun?.strength]] : []) ?? []];
    const artwork = (light: typeof before) => {
      if (!light) return null;
      const definition = { ...light.element };
      delete definition.lock;
      return [definition, light.looks?.flatMap(entry => entry.light?.tint ? [[entry.id, entry.light.tint]] : []) ?? []];
    };
    for (const kind of ['layout', 'artwork'] as const) {
      const part = kind === 'layout' ? position : artwork;
      if (canonical(part(before)) === canonical(part(after))) continue;
      addBlocked(target, kind);
      if (after?.parent) addBlocked(after.parent, kind);
    }
    if (edit.carrier?.amount !== undefined && edit.carrier.amount !== previous.carrier?.amount) {
      addBlocked(edit.carrier.id, 'artwork');
    }
    if (edit.carrier?.position !== undefined && canonical(edit.carrier.position) !== canonical(previous.carrier?.position)) {
      addBlocked(edit.carrier.id, 'layout', allDescendants);
    }
  } else if (edit.type === 'SetLightShadows') {
    for (const { id } of edit.pieces) addBlocked(id, 'artwork');
  } else if (edit.type === 'SetSceneGround') {
    addBlocked(target, 'layout');
  } else if (edit.type === 'SetSceneNight') {
    addBlocked(target, 'artwork');
  } else if (edit.type === 'SetPiecePictures') {
    for (const { id } of edit.pictures) {
      addBlocked(id, 'artwork', allDescendants);
    }
  } else if (edit.type === 'SetPieceEffects') {
    for (const { caster } of edit.pieces) {
      const before = snapshotNodes(current, ownEffects(current, caster).map(e => e.id));
      const after = snapshotNodes(result.data, ownEffects(result.data, caster).map(e => e.id));
      const ids = new Set([...before, ...after].map(n => n.element.id));
      for (const id of ids) {
        const old = before.find(n => n.element.id === id);
        const next = after.find(n => n.element.id === id);
        if (!old && next?.element.lock && actor !== 'artist') throw new LockError();
        const placement = (n: typeof old) => n && [n.parent, n.index, n.landscape, n.portrait,
          'pivots' in n.element ? n.element.pivots : undefined];
        const artwork = (n: typeof old) => {
          if (!n) return null;
          const node = { ...n.element };
          delete node.lock;
          if ('pivots' in node) delete node.pivots;
          return [node, n.portraitPicture, n.looks];
        };
        for (const kind of ['layout', 'artwork'] as const) {
          const value = kind === 'layout' ? placement : artwork;
          if (canonical(value(old)) === canonical(value(next))) continue;
          addBlocked(caster, kind);
          addBlocked(id, kind);
          if (old?.parent) addBlocked(old.parent, kind);
          if (next?.parent) addBlocked(next.parent, kind);
        }
      }
    }
  } else if (edit.type === 'SetProp') {
    if (edit.nodes) {
      for (const node of edit.nodes) {
        if (node.element.lock && actor !== 'artist') throw new LockError();
        if (node.parent) {
          addBlocked(node.parent, 'layout');
          addBlocked(node.parent, 'artwork');
        }
      }
    } else {
      for (const id of propMembers(current, target)) {
        addBlocked(id, 'layout');
        addBlocked(id, 'artwork');
      }
    }
  } else if (edit.type === 'SetPortraitLayout' || edit.type === 'RemovePortraitLayout') {
    const afterPortrait = result.data.layouts.portrait;
    if ((beforePortrait?.rowScale ?? 1) !== (afterPortrait?.rowScale ?? 1)) {
      const reels = [...elements.values()].find(e => e.kind === 'reels');
      if (reels) addBlocked(reels.id, 'layout', allDescendants);
    }
    const safeAreaChanged = JSON.stringify(beforePortrait?.safeArea) !== JSON.stringify(afterPortrait?.safeArea);
    for (const id of elements.keys()) {
      const a = beforePortrait?.placements[id], b = afterPortrait?.placements[id];
      if (safeAreaChanged || JSON.stringify(a) !== JSON.stringify(b)) addBlocked(id, 'layout', allDescendants);
      if (beforePortrait?.pictures?.[id] !== afterPortrait?.pictures?.[id]) addBlocked(id, 'artwork', pictureDependentChild);
    }
  } else if (edit.type === 'SetLook' || edit.type === 'RemoveLook') {
    const lookId = edit.type === 'SetLook' ? edit.look.id : edit.lookId;
    const afterLook = result.data.looks?.find(l => l.id === lookId);
    for (const id of elements.keys()) {
      if (beforeLook?.pictures?.[id] !== afterLook?.pictures?.[id]
        || beforeLook?.portraitPictures?.[id] !== afterLook?.portraitPictures?.[id]) {
        addBlocked(id, 'artwork', pictureDependentChild);
      }
      if (beforeLook?.tints?.[id] !== afterLook?.tints?.[id]) {
        addBlocked(id, 'artwork', tintDependentChild);
      }
    }
    for (const light of elements.values()) {
      if (isLamp(light)) {
        if (beforeLook?.light?.strength !== afterLook?.light?.strength) addBlocked(light.id, 'layout');
        if (beforeLook?.light?.tint !== afterLook?.light?.tint) addBlocked(light.id, 'artwork');
      }
      if (isSun(light) && beforeLook?.sun?.strength !== afterLook?.sun?.strength) addBlocked(light.id, 'layout');
    }
    if (JSON.stringify(beforeLook?.symbols) !== JSON.stringify(afterLook?.symbols)) {
      const reelsEl = [...elements.values()].find(e => e.kind === 'reels');
      if (reelsEl) addBlocked(reelsEl.id, 'artwork');
    }
  } else if (beforeWindows) {
    if (beforeWindows.wasSplit && edit.type === 'SetReelWindows'
      && edit.maskId !== undefined && edit.maskId !== beforeWindows.maskId) {
      throw new SceneConflict('Use SwapSplit to change a split scene mask');
    }
    const afterMaskId = result.data.grid.maskId ?? null;
    const afterOpening = result.data.grid.opening;
    if (beforeWindows.maskId !== afterMaskId) addBlocked(target, 'artwork');
    if (JSON.stringify(beforeWindows.opening) !== JSON.stringify(afterOpening)) addBlocked(target, 'layout');
    if (edit.type === 'SetReelWindows' && edit.overlay !== undefined) {
      const oldOverlay = beforeWindows.overlay;
      const afterOverlay = snapshotOverlay(result.data);
      if (oldOverlay) {
        if (!afterOverlay || oldOverlay.id !== afterOverlay.id) {
          if (afterOverlay?.lock !== undefined && actor !== 'artist') throw new LockError();
          addBlocked(oldOverlay.id, 'artwork');
          addBlocked(oldOverlay.id, 'layout');
        } else {
          if (oldOverlay.lock !== afterOverlay.lock) {
            if (actor !== 'artist') throw new LockError();
            if (oldOverlay.lock) {
              addBlocked(oldOverlay.id, oldOverlay.lock === 'all' ? 'layout' : oldOverlay.lock);
            }
          }
          if (oldOverlay.name !== afterOverlay.name || oldOverlay.assetId !== afterOverlay.assetId || oldOverlay.variantId !== afterOverlay.variantId
            || oldOverlay.portraitPicture !== afterOverlay.portraitPicture
            || JSON.stringify(oldOverlay.looks) !== JSON.stringify(afterOverlay.looks)) {
            addBlocked(oldOverlay.id, 'artwork');
          }
          if (JSON.stringify(oldOverlay.placement) !== JSON.stringify(afterOverlay.placement)
            || JSON.stringify(oldOverlay.portraitPlacement) !== JSON.stringify(afterOverlay.portraitPlacement)
            || oldOverlay.index !== afterOverlay.index
            || JSON.stringify(oldOverlay.pivots) !== JSON.stringify(afterOverlay.pivots)) {
            addBlocked(oldOverlay.id, 'layout');
          }
        }
        if (afterOverlay && oldOverlay.index !== undefined && afterOverlay.index !== undefined
          && oldOverlay.index !== afterOverlay.index && parent && 'children' in parent) {
          const lo = Math.min(oldOverlay.index, afterOverlay.index);
          const hi = Math.max(oldOverlay.index, afterOverlay.index);
          for (let i = lo; i <= hi; i++) {
            const sibId = parent.children[i];
            if (sibId && sibId !== oldOverlay.id && sibId !== afterOverlay.id) {
              addBlocked(sibId, 'layout', allDescendants);
            }
          }
        }
      } else if (afterOverlay) {
        if (afterOverlay.lock !== undefined && actor !== 'artist') throw new LockError();
        if (parent) {
          addBlocked(parent.id, 'layout');
          addBlocked(parent.id, 'artwork');
        }
      }
    }
  } else if (beforeSymbols) {
    const stripScale = (syms?: SceneSymbol[]) => syms?.map(s => {
      const copy = { ...s };
      delete copy.scale;
      return copy;
    });
    if (JSON.stringify(stripScale(beforeSymbols.symbols)) !== JSON.stringify(stripScale(result.data.symbols))) {
      addBlocked(target, 'artwork');
    }
    const scales = (syms?: SceneSymbol[]) => syms?.map(s => [s.id, s.scale ?? null]);
    if (JSON.stringify(beforeSymbols.grid) !== JSON.stringify(result.data.grid)
      || JSON.stringify(scales(beforeSymbols.symbols)) !== JSON.stringify(scales(result.data.symbols))) {
      addBlocked(target, 'layout');
    }
  }
  if (edit.type !== 'SetLock') {
    for (const node of affected) {
      if (!('castBy' in node) || !node.castBy) continue;
      for (let caster = elements.get(node.castBy); caster; caster = parents.get(caster.id)) {
        if (caster.lock && protects(caster.lock, edit)) blockedSet.add(caster);
      }
    }
  }
  const blocked = [...blockedSet];
  if (blocked.length) {
    // A confirmation is an explicit acknowledgement, not an authentication token.
    // Bind it to the reviewed command and base. Only a trusted artist can confirm.
    const proposal = JSON.stringify([scene.projectId, scene.sceneId, command, blocked.map(e => [e.id, e.lock])]);
    if (actor !== 'artist') throw new LockError();
    if (confirmation !== proposal) {
      throw new LockError(proposal, blocked.map(e => ({ id: e.id, name: e.name, lock: e.lock! })));
    }
  }
  return { scene: result.data, actor, commandId, inverse: inverse.finish(result.data) };
}

function protects(lock: z.infer<typeof Lock>, edit: Edit) {
  switch (edit.type) {
    case 'SetLock': return false;
    case 'SelectVariant':
    case 'SetLook':
    case 'RemoveLook':
    case 'SetSymbolPicture':
    case 'SetPiecePictures':
    case 'SwapSplit': return lock !== 'layout';
    case 'SetSymbols': return (edit.symbols !== undefined && lock !== 'layout')
      || ((edit.grid !== undefined || edit.symbolScale !== undefined) && lock !== 'artwork');
    case 'AdjustEffect': return (edit.tint !== undefined && lock !== 'layout')
      || (edit.opacity !== undefined && lock !== 'artwork');
    default: return lock !== 'artwork';
  }
}

export function portraitVariantIds(layout: PortraitLayout): string[] {
  return Object.values(layout.pictures ?? {});
}

export function lookVariantIds(look: Look): string[] {
  return [
    ...Object.values(look.pictures ?? {}),
    ...Object.values(look.portraitPictures ?? {}),
    ...(look.symbols ?? []).flatMap(s => [s.variantId, s.shadowVariantId].filter((id): id is string => id !== undefined)),
  ];
}

export function symbolListVariantIds(symbols: readonly SceneSymbol[]): string[] {
  return symbols.flatMap(s => [s.variantId, ...(s.shadow ? [s.shadow.variantId] : [])]);
}

export function overlayVariantIds(overlay: OverlaySpec): string[] {
  return [
    overlay.variantId,
    ...Object.keys(overlay.pivots ?? {}),
    ...(overlay.portraitPicture ? [overlay.portraitPicture] : []),
    ...(overlay.looks ?? []).flatMap(l => [l.picture, l.portraitPicture].filter((id): id is string => id !== undefined)),
  ];
}

export function editVariantIds(edit: Edit): string[] {
  switch (edit.type) {
    case 'SetPortraitLayout': return portraitVariantIds(edit.layout);
    case 'SetLook': return lookVariantIds(edit.look);
    case 'SetSymbols': return edit.symbols ? symbolListVariantIds(edit.symbols) : [];
    case 'SetSymbolPicture': return [
      edit.variantId,
      ...(edit.shadow ? [edit.shadow.variantId] : []),
      ...Object.values(edit.looks ?? {}).flatMap(l =>
        l ? [l.variantId, l.shadowVariantId].filter((id): id is string => typeof id === 'string') : []),
    ];
    case 'SetReelWindows': return edit.overlay ? overlayVariantIds(edit.overlay) : [];
    case 'SetPiecePictures': return edit.pictures.flatMap(p =>
      [p.variantId, p.portraitPicture, ...(p.looks?.flatMap(l => [l.picture, l.portraitPicture]) ?? [])]
        .filter((id): id is string => typeof id === 'string'));
    case 'SetPieceEffects':
    case 'SetProp': return (edit.type === 'SetProp' ? edit.nodes ?? [] : edit.pieces.flatMap(p => p.nodes)).flatMap(n =>
      [('variantId' in n.element ? n.element.variantId : undefined), n.portraitPicture,
        ...('pivots' in n.element ? Object.keys(n.element.pivots ?? {}) : []),
        ...(n.looks?.flatMap(l => [l.picture, l.portraitPicture]) ?? [])]
        .filter((id): id is string => typeof id === 'string'));
    default: return [];
  }
}

export function snapshotOverlay(scene: BuiltScene): OverlaySpec | null {
  const overlay = scene.hierarchy.elements.find(e => e.kind === 'overlay');
  if (!overlay || !('variantId' in overlay)) return null;
  const group = scene.hierarchy.elements.find(e => 'children' in e && e.children.includes(overlay.id));
  const index = group && 'children' in group ? group.children.indexOf(overlay.id) : 0;
  const placement = scene.layouts.landscape.placements[overlay.id]!;
  const portraitPlacement = scene.layouts.portrait?.placements[overlay.id];
  const portraitPicture = scene.layouts.portrait?.pictures?.[overlay.id];
  const looks = (scene.looks ?? []).flatMap(look => {
    const picture = look.pictures?.[overlay.id];
    const lookPortraitPicture = look.portraitPictures?.[overlay.id];
    const tint = look.tints?.[overlay.id];
    if (picture === undefined && lookPortraitPicture === undefined && tint === undefined) return [];
    return [{
      lookId: look.id,
      ...(picture !== undefined && { picture }),
      ...(lookPortraitPicture !== undefined && { portraitPicture: lookPortraitPicture }),
      ...(tint !== undefined && { tint }),
    }];
  });
  return {
    id: overlay.id,
    name: overlay.name,
    assetId: overlay.assetId,
    variantId: overlay.variantId,
    ...(overlay.lock !== undefined && { lock: overlay.lock }),
    ...(overlay.pivots !== undefined && { pivots: structuredClone(overlay.pivots) }),
    placement: structuredClone(placement),
    ...(portraitPlacement !== undefined && { portraitPlacement: structuredClone(portraitPlacement) }),
    index,
    ...(portraitPicture !== undefined && { portraitPicture }),
    ...(looks.length > 0 && { looks }),
  };
}

export function referencedVariants(scene: BuiltScene, ids: Iterable<string>): VariantRef[] {
  const wanted = new Set(ids);
  if (!wanted.size) return [];
  const byId = new Map(scene.variants.map(v => [v.id, v]));
  return [...wanted].map(id => byId.get(id)).filter((v): v is VariantRef => v !== undefined);
}

function addVariants(scene: BuiltScene, variants?: VariantRef[]) {
  if (!variants) return;
  for (const variant of variants) {
    const existing = scene.variants.find(v => v.id === variant.id);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(variant)) throw new SceneConflict('Conflicting variant');
    } else {
      scene.variants.push(variant);
    }
  }
}

function pruneUnusedVariants(scene: BuiltScene) {
  const assets = new Set<string>();
  for (const e of scene.hierarchy.elements) {
    if ('variantId' in e) assets.add(e.assetId);
  }
  for (const sym of scene.symbols ?? []) {
    assets.add(sym.assetId);
    if (sym.shadow) assets.add(sym.shadow.assetId);
  }
  scene.variants = scene.variants.filter(v => assets.has(v.assetId));
}

function layoutPlacement(scene: BuiltScene, elementId: string, layoutName?: LayoutName) {
  if (layoutName === 'portrait') {
    if (!scene.layouts.portrait) throw new SceneConflict('Scene has no portrait layout');
    return scene.layouts.portrait.placements[elementId]!;
  }
  return scene.layouts.landscape.placements[elementId]!;
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, Reflect.get(item, key)]))
      : item);
}

function legacyGuard(edit: Edit): Edit {
  if (edit.type === 'SelectVariant') return { type: edit.type, variantId: edit.variantId };
  if (edit.type === 'SwapSplit') return bareSwap(edit);
  return edit;
}

type Operation = Pick<EditCommand, 'target' | 'edit' | 'expected'>;

// Project from the scene, not the submitted values. The inverse can remove
// records the edit added, so include even inactive variants of those assets.
export function commandProjection(scene: BuiltScene, operation: Operation): Expected {
  return projection(scene, operation);
}

function projection(scene: BuiltScene, { target, edit }: Operation): Expected {
  const parts: Record<string, string> = {};
  const include = (name: string, value: unknown) => { parts[name] = canonical(value ?? null); };
  const elements = new Map(scene.hierarchy.elements.map(e => [e.id, e]));
  const parents = new Map<string, string>();
  for (const e of elements.values()) {
    if ('children' in e) for (const child of e.children) parents.set(child, e.id);
  }
  const affected = new Set<string>();
  const ancestors = new Set<string>();
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const byId = (a: { id: string }, b: { id: string }) => compare(a.id, b.id);
  const reels = scene.hierarchy.elements.find(e => e.kind === 'reels')!;
  const variants = (name: string, assets: Set<string>) => {
    include(name + ' artwork', scene.variants.filter(v => assets.has(v.assetId)).sort(byId));
  };
  const symbolLooks = (id?: string) => (scene.looks ?? []).flatMap(look => {
    const symbols = look.symbols?.filter(s => !id || s.id === id).sort(byId);
    return symbols?.length ? [{ id: look.id, symbols }] : [];
  }).sort(byId);
  switch (edit.type) {
    case 'SetSceneLight': {
      const saved = readSceneLight(scene, target);
      const element = saved && { ...saved.element };
      if (element) delete element.lock;
      include(edit.lightKind + ' ' + target, saved && { ...saved, element });
      include(edit.lightKind + ' in the scene', scene.hierarchy.elements.find(e => lightKindOf(e) === edit.lightKind)?.id);
      include('light portrait layout', Boolean(scene.layouts.portrait));
      affected.add(target);
      const reparenting = Boolean(saved && edit.light && saved.parent !== edit.light.parent);
      const guardCarrierAncestors = (id: string) => {
        if (!reparenting) return;
        for (let ancestorId = parents.get(id); ancestorId; ancestorId = parents.get(ancestorId)) {
          include('carrier ancestor ' + ancestorId, [
            scene.layouts.landscape.placements[ancestorId],
            scene.layouts.portrait?.placements[ancestorId],
          ]);
        }
      };
      for (const entry of [saved, edit.light]) {
        if (!entry) continue;
        if (!entry.parent) include('root draw order', scene.hierarchy.roots);
        else {
          ancestors.add(entry.parent);
          const carrier = elements.get(entry.parent);
          include('carrier ' + entry.parent, {
            children: carrier && 'children' in carrier ? carrier.children : undefined,
            lit: carrier?.kind === 'prop' ? carrier.lit : undefined,
            placements: [scene.layouts.landscape.placements[entry.parent], scene.layouts.portrait?.placements[entry.parent]],
          });
          guardCarrierAncestors(entry.parent);
        }
      }
      if (edit.carrier) {
        affected.add(edit.carrier.id);
        ancestors.add(edit.carrier.id);
        const carrier = elements.get(edit.carrier.id);
        include('carrier ' + edit.carrier.id, {
          children: carrier && 'children' in carrier ? carrier.children : undefined,
          lit: carrier?.kind === 'prop' ? carrier.lit : undefined,
          placements: [scene.layouts.landscape.placements[edit.carrier.id], scene.layouts.portrait?.placements[edit.carrier.id]],
        });
        guardCarrierAncestors(edit.carrier.id);
      }
      break;
    }
    case 'SetLightShadows':
      for (const { id } of edit.pieces) {
        const piece = elements.get(id);
        affected.add(id);
        include('shadow choice on ' + id, piece && {
          ...piece, lock: undefined, landscapePicture: 'variantId' in piece ? piece.variantId : undefined,
          portraitPicture: scene.layouts.portrait?.pictures?.[id],
          lookPictures: (scene.looks ?? []).flatMap(l => l.pictures?.[id] || l.portraitPictures?.[id]
            ? [[l.id, l.pictures?.[id], l.portraitPictures?.[id]]] : []).sort(),
        });
      }
      break;
    case 'SetSceneGround':
      affected.add(target);
      include(edit.layout + ' ground', scene.layouts[edit.layout]?.ground);
      include(edit.layout + ' ground layout', scene.layouts[edit.layout]?.size);
      break;
    case 'SetSceneNight':
      affected.add(target);
      include('night', scene.night);
      break;
    case 'MoveElement':
    case 'ResizeElement':
    case 'SetVisibility':
    case 'AdjustEffect': {
      const layout = edit.layout!;
      affected.add(target);
      include(layout + ' entry of ' + target, {
        placement: scene.layouts[layout]?.placements[target],
        picture: layout === 'portrait' ? scene.layouts.portrait?.pictures?.[target] : undefined,
      });
      break;
    }
    case 'SetPortraitLayout':
    case 'RemovePortraitLayout':
      for (const id of elements.keys()) affected.add(id);
      include('portrait layout', scene.layouts.portrait);
      include('portrait look pictures', (scene.looks ?? []).flatMap(l =>
        l.portraitPictures ? [{ id: l.id, pictures: l.portraitPictures }] : []).sort(byId));
      break;
    case 'SetLook':
    case 'RemoveLook': {
      const id = edit.type === 'SetLook' ? edit.look.id : edit.lookId;
      const look = scene.looks?.find(l => l.id === id);
      include('look ' + id, look && { ...look, symbols: look.symbols?.toSorted(byId) });
      for (const l of [look, edit.type === 'SetLook' ? edit.look : undefined]) {
        if (!l) continue;
        for (const map of [l.pictures, l.portraitPictures, l.tints]) {
          for (const key of Object.keys(map ?? {})) affected.add(key);
        }
        if (l.symbols?.length) affected.add(reels.id);
        for (const light of elements.values()) {
          if ((l.light && isLamp(light)) || (l.sun && isSun(light))) affected.add(light.id);
        }
      }
      break;
    }
    case 'SetSymbolPicture':
    case 'SetSymbols': {
      affected.add(reels.id);
      const id = edit.type === 'SetSymbolPicture' ? edit.symbolId : undefined;
      const name = id ? 'symbol ' + id : 'symbols';
      const { columns, rows, symbols: cells, symbolScale } = scene.grid;
      if (!id) include('symbol grid', { columns, rows, cells, symbolScale });
      if (id || (edit.type === 'SetSymbols' && edit.symbols !== undefined)) {
        const symbols = scene.symbols?.filter(s => !id || s.id === id) ?? [];
        include(name, symbols);
        include(name + ' looks', symbolLooks(id));
        variants(name, new Set(symbols.flatMap(s => [s.assetId, ...(s.shadow ? [s.shadow.assetId] : [])])));
      }
      break;
    }
    case 'SetReelWindows': {
      affected.add(reels.id);
      include('reel windows', { maskId: scene.grid.maskId, opening: scene.grid.opening });
      if (edit.overlay !== undefined) {
        const overlay = snapshotOverlay(scene);
        include('overlay portrait layout', Boolean(scene.layouts.portrait));
        if (overlay) {
          affected.add(overlay.id);
          delete overlay.lock; // Compared separately by name with every other lock.
          overlay.looks?.sort((a, b) => compare(a.lookId, b.lookId));
          variants('overlay', new Set([overlay.assetId]));
        }
        include('overlay', overlay);
        const group = elements.get(parents.get(reels.id) ?? '');
        if (group && 'children' in group) {
          include('overlay draw order', group.children);
          const from = overlay?.index, to = edit.overlay?.index;
          if (from !== undefined && to !== undefined) {
            for (const id of group.children.slice(Math.min(from, to), Math.max(from, to) + 1)) affected.add(id);
          }
        }
      }
      break;
    }
    case 'SetPiecePictures': {
      for (const { id } of edit.pictures) {
        affected.add(id);
        const node = elements.get(id);
        if (node && 'castBy' in node && node.castBy) affected.add(node.castBy);
        const parent = elements.get(parents.get(id) ?? '');
        if (parent?.kind === 'prop') affected.add(parent.id);
      }
      for (const id of affected) {
        const node = elements.get(id);
        if (node && 'children' in node) for (const child of node.children) affected.add(child);
        for (const effect of castEffects(scene, id)) affected.add(effect.id);
        const element = node && { ...node };
        if (element) delete element.lock;
        include('piece ' + id, node && {
          element,
          landscape: scene.layouts.landscape.placements[id],
          portrait: scene.layouts.portrait?.placements[id],
          portraitPicture: pictureEntry(scene.layouts.portrait, 'pictures', id),
          looks: (scene.looks ?? []).flatMap(l => {
            const values = [pictureEntry(l, 'pictures', id), pictureEntry(l, 'portraitPictures', id), pictureEntry(l, 'tints', id)];
            return values.some(v => v !== undefined) ? [{ id: l.id, values }] : [];
          }).sort(byId),
        });
        if (node && 'variantId' in node) variants('piece ' + id, new Set([node.assetId]));
      }
      break;
    }
    case 'SetPieceEffects': {
      include('effects portrait layout', Boolean(scene.layouts.portrait));
      for (const { caster, nodes } of edit.pieces) {
        affected.add(caster);
        const saved = snapshotNodes(scene, ownEffects(scene, caster).map(e => e.id));
        const casterNode = elements.get(caster);
        if (casterNode && 'variantId' in casterNode) {
          include('caster ' + caster, {
            variantId: casterNode.variantId,
            landscape: scene.layouts.landscape.placements[caster],
            portrait: scene.layouts.portrait?.placements[caster],
          });
        }
        include('effects of ' + caster, saved.map(({ element, ...entry }) => {
          const observed = { ...element };
          delete observed.lock;
          return { ...entry, element: observed };
        }));
        for (const { element, parent } of [...saved, ...nodes]) {
          affected.add(element.id);
          if (parent === undefined) include('root draw order', scene.hierarchy.roots);
          else {
            ancestors.add(parent);
            const group = elements.get(parent);
            include('draw order of ' + parent, group && 'children' in group ? group.children : null);
          }
        }
        variants('effects of ' + caster, pieceArtworkAssets([...saved, ...nodes].map(n => n.element)));
      }
      break;
    }
    case 'SetProp': {
      const current = propSnapshot(scene, target);
      const entries = edit.nodes ?? current;
      const known = new Map(current.map(n => [n.element.id, n]));
      const assets = new Set<string>();
      include('prop portrait layout', Boolean(scene.layouts.portrait));
      if (entries.some(n => isLamp(n.element))) include('lamp in the scene', scene.hierarchy.elements.find(isLamp)?.id);
      for (const { element, parent } of entries) {
        affected.add(element.id);
        const node = known.get(element.id);
        const existing = elements.get(element.id);
        const observed = existing && { ...existing };
        if (observed) delete observed.lock;
        include('piece ' + element.id, node ? { ...node, element: observed } : observed);
        if ('variantId' in element) assets.add(element.assetId);
        if (parent === undefined) include('root draw order', scene.hierarchy.roots);
        else if (!entries.some(n => n.element.id === parent)) {
          ancestors.add(parent);
          const group = elements.get(parent);
          include('draw order of ' + parent, group && 'children' in group ? group.children : null);
        }
      }
      variants('prop ' + target, assets);
      break;
    }
    default:
      throw new SceneConflict('Unexpected whole-game edit');
  }
  // Expand children before parents so a sibling's lock does not block this edit.
  for (const id of affected) {
    const e = elements.get(id);
    if (e && 'children' in e) for (const child of e.children) affected.add(child);
  }
  for (const id of ancestors) affected.add(id);
  for (const id of affected) {
    const parent = parents.get(id);
    if (parent) affected.add(parent);
    const e = elements.get(id);
    if (e && 'castBy' in e && e.castBy) affected.add(e.castBy);
  }
  for (const id of [...affected].sort()) include('lock on ' + id, elements.get(id)?.lock);
  return { type: 'SceneParts', parts };
}

function checkExpected(expected: Expected, actual: Expected) {
  if (actual.type === 'SceneParts') {
    if (expected.type !== 'SceneParts') throw new SceneConflict('Missing part or lock information for undo');
    for (const key of new Set([...Object.keys(actual.parts), ...Object.keys(expected.parts)])) {
      if (actual.parts[key] !== expected.parts[key]) throw new SceneConflict('A later change affected ' + key);
    }
  } else if (expected.type === 'SceneParts' || canonical(legacyGuard(expected)) !== canonical(actual)) {
    throw new SceneConflict('A later change overlaps this edit');
  }
}

// Live undo, redo and receipt recovery read the same before and after values.
// The returned command is checked against the newest scene on its next use.
export function inverseFor(before: BuiltScene, command: Operation) {
  const { target, edit, expected } = command;
  const whole = isWholeGameEdit(edit);
  if (whole && expected) checkExpected(expected, projection(before, command));
  const prior = previousValue(before, command);
  if (!prior) throw new SceneConflict('Missing part for ' + edit.type);
  if (!whole && expected) checkExpected(expected, legacyGuard(prior));
  const inverse = { target, edit: structuredClone(prior) };
  return {
    edit: inverse.edit,
    finish(after: BuiltScene) {
      return { ...inverse, expected: whole ? projection(after, inverse) : legacyGuard(edit) };
    },
  };
}

// Read only the fields the command would have saved for undo. In particular,
// partial resizes and effect adjustments leave the other fields untouched.
function previousValue(scene: BuiltScene, { target, edit }: Pick<EditCommand, 'target' | 'edit'>): Edit | undefined {
  if (edit.type === 'SetSceneLight') {
    const carrierEl = edit.carrier ? scene.hierarchy.elements.find(e => e.id === edit.carrier!.id) : undefined;
    const layoutName = edit.carrier?.layout ?? 'landscape';
    const carrierPlacement = edit.carrier?.position !== undefined
      ? (layoutName === 'portrait' ? scene.layouts.portrait?.placements[edit.carrier.id] : scene.layouts.landscape.placements[edit.carrier.id])
      : undefined;
    return {
      ...edit,
      light: readSceneLight(scene, target),
      ...(edit.carrier && carrierEl?.kind === 'prop' && {
        carrier: {
          id: carrierEl.id,
          ...(edit.carrier.amount !== undefined && { amount: carrierEl.lit?.amount ?? null }),
          ...(carrierPlacement && { position: carrierPlacement.position, ...(edit.carrier.layout !== undefined && { layout: edit.carrier.layout }) }),
        },
      }),
    };
  }
  if (edit.type === 'SetLightShadows') return readLightShadows(scene, edit);
  if (edit.type === 'SetSceneGround') return { ...edit, ground: scene.layouts[edit.layout]?.ground ?? null };
  if (edit.type === 'SetSceneNight') return { ...edit, night: scene.night ?? null };
  if (edit.type === 'SetPiecePictures') {
    const prior = edit.pictures.map(p => readPicture(scene, p));
    const variants = referencedVariants(scene, edit.dropVariants ?? []);
    const dropVariants = edit.variants?.filter(v => !scene.variants.some(old => old.id === v.id)).map(v => v.id);
    return { type: 'SetPiecePictures', pictures: prior,
      ...(variants.length && { variants }), ...(dropVariants?.length ? { dropVariants } : {}) };
  }
  if (edit.type === 'SetPieceEffects') {
    const pieces = edit.pieces.map(({ caster }) => ({ caster, nodes: snapshotNodes(scene, ownEffects(scene, caster).map(e => e.id)) }));
    const assets = pieceArtworkAssets(pieces.flatMap(p => p.nodes.map(n => n.element)));
    const dropped = new Set(edit.dropVariants);
    const variants = scene.variants.filter(v => assets.has(v.assetId) || dropped.has(v.id));
    const dropVariants = edit.variants?.filter(v => !scene.variants.some(old => old.id === v.id)).map(v => v.id);
    return { type: 'SetPieceEffects', pieces, ...(variants.length && { variants }),
      ...(dropVariants?.length ? { dropVariants } : {}) };
  }
  if (edit.type === 'SetProp') {
    if (edit.nodes) {
      const dropVariants = edit.variants?.filter(v => !scene.variants.some(old => old.id === v.id)).map(v => v.id);
      return { type: 'SetProp', nodes: null, ...(dropVariants?.length ? { dropVariants } : {}) };
    }
    const nodes = propSnapshot(scene, target);
    if (!nodes.length) return undefined;
    const assets = new Set(nodes.flatMap(({ element }) => 'variantId' in element ? [element.assetId] : []));
    const variants = scene.variants.filter(v => assets.has(v.assetId));
    return { type: 'SetProp', nodes, ...(variants.length && { variants }) };
  }
  const { elements, roots } = scene.hierarchy;
  const element = elements.find(e => e.id === target);
  if (!element) return;
  const layoutName = edit.type === 'MoveElement' || edit.type === 'ResizeElement'
    || edit.type === 'SetVisibility' || edit.type === 'AdjustEffect' ? edit.layout : undefined;
  const placement = layoutName === 'portrait'
    ? scene.layouts.portrait?.placements[target]
    : scene.layouts.landscape.placements[target];
  const { type } = edit;
  switch (type) {
    case 'SetGridOpening':
      if (element.kind === 'reels' && scene.grid.maskId) return { type, opening: scene.grid.opening };
      return;
    case 'MoveElement':
      return placement && { type, position: placement.position, ...(layoutName !== undefined && { layout: layoutName }) };
    case 'ResizeElement':
      return placement && { type,
        ...(edit.scaleX !== undefined && { scaleX: placement.scaleX }),
        ...(edit.scaleY !== undefined && { scaleY: placement.scaleY }),
        ...(layoutName !== undefined && { layout: layoutName }) };
    case 'SetVisibility':
      return placement && { type, visible: placement.visible, ...(layoutName !== undefined && { layout: layoutName }) };
    case 'ReorderElement': {
      const parent = elements.find(e => 'children' in e && e.children.includes(target));
      return { type, siblings: parent && 'children' in parent ? parent.children : roots };
    }
    case 'AdjustEffect':
      if (isSun(element) && edit.tint !== undefined) throw new SceneConflict(`Sun ${element.id} cannot have a color`);
      if ((!('tint' in element) && !isSun(element)) || !placement) return;
      return { type, ...(edit.tint !== undefined && 'tint' in element && { tint: element.tint }),
        ...(edit.opacity !== undefined && { opacity: placement.opacity }),
        ...(layoutName !== undefined && { layout: layoutName }) };
    case 'SetPivot': {
      if (!('variantId' in element)) return;
      const { variantId } = edit;
      const pivot = element.pivots && Object.hasOwn(element.pivots, variantId) ? element.pivots[variantId]! : null;
      return { type, variantId, pivot };
    }
    case 'SelectVariant':
      if ('variantId' in element) return { type, variantId: element.variantId };
      return;
    case 'SetLock': return { type, lock: element.lock ?? null };
    case 'SwapSplit': return shownSplit(scene, edit.layers);
    case 'SetPortraitLayout': {
      if (element.kind !== 'background') return;
      if (!scene.layouts.portrait) return { type: 'RemovePortraitLayout' };
      const variants = referencedVariants(scene, portraitVariantIds(scene.layouts.portrait));
      return { type: 'SetPortraitLayout', layout: scene.layouts.portrait, ...(variants.length && { variants }) };
    }
    case 'RemovePortraitLayout': {
      if (element.kind !== 'background' || !scene.layouts.portrait) return;
      const variants = referencedVariants(scene, portraitVariantIds(scene.layouts.portrait));
      return { type: 'SetPortraitLayout', layout: scene.layouts.portrait, ...(variants.length && { variants }) };
    }
    case 'SetLook': {
      if (element.kind !== 'background') return;
      const existing = scene.looks?.find(l => l.id === edit.look.id);
      if (!existing) return { type: 'RemoveLook', lookId: edit.look.id };
      const variants = referencedVariants(scene, lookVariantIds(existing));
      return { type: 'SetLook', look: existing, ...(variants.length && { variants }) };
    }
    case 'RemoveLook': {
      if (element.kind !== 'background') return;
      const idx = scene.looks?.findIndex(l => l.id === edit.lookId) ?? -1;
      const existing = idx >= 0 ? scene.looks![idx] : undefined;
      if (!existing) return;
      const variants = referencedVariants(scene, lookVariantIds(existing));
      return { type: 'SetLook', look: existing, index: idx, ...(variants.length && { variants }) };
    }
    case 'SetSymbols': {
      if (element.kind !== 'reels') return;
      const prior: typeof edit = { type };
      const oldIds: string[] = [];
      const priorClearedShadows: string[] = [];
      if (edit.symbols !== undefined) {
        prior.symbols = scene.symbols ? structuredClone(scene.symbols) : null;
        if (scene.symbols) {
          const symAssets = new Set(scene.symbols.flatMap(s => [s.assetId, ...(s.shadow ? [s.shadow.assetId] : [])]));
          oldIds.push(...symbolListVariantIds(scene.symbols),
            ...scene.variants.filter(v => symAssets.has(v.assetId)).map(v => v.id));
          if (edit.symbols !== null) {
            for (const oldSym of scene.symbols) {
              const newSym = edit.symbols.find(s => s.id === oldSym.id);
              if (newSym && !oldSym.shadow && newSym.shadow) priorClearedShadows.push(oldSym.id);
            }
          }
        }
      }
      if (edit.grid !== undefined) {
        prior.grid = { columns: scene.grid.columns, rows: scene.grid.rows, symbols: [...scene.grid.symbols] };
      }
      if (edit.symbolScale !== undefined) {
        prior.symbolScale = scene.grid.symbolScale ?? null;
      }
      if (priorClearedShadows.length) prior.clearShadows = priorClearedShadows;
      const variants = referencedVariants(scene, oldIds);
      if (variants.length) prior.variants = variants;
      return prior;
    }
    case 'SetSymbolPicture': {
      if (element.kind !== 'reels') return;
      const sym = scene.symbols?.find(s => s.id === edit.symbolId);
      if (!sym) return;
      const oldLooks: Record<string, SymbolLookPicture | null> = {};
      const oldIds = [
        sym.variantId,
        ...(sym.shadow ? [
          sym.shadow.variantId,
          ...(edit.shadow !== undefined && edit.shadow?.assetId !== sym.shadow.assetId ? scene.variants.filter(v => v.assetId === sym.shadow!.assetId).map(v => v.id) : []),
        ] : []),
      ];
      for (const look of scene.looks ?? []) {
        if (!edit.looks || !Object.hasOwn(edit.looks, look.id)) continue;
        const entry = look.symbols?.find(s => s.id === edit.symbolId);
        const spec = edit.looks[look.id];
        if (entry && (entry.variantId !== undefined || entry.shadowVariantId !== undefined)) {
          const addingPicture = entry.variantId === undefined && spec !== null && typeof spec?.variantId === 'string';
          const addingShadow = entry.shadowVariantId === undefined && spec !== null
            && edit.shadow !== null && typeof spec?.shadowVariantId === 'string';
          oldLooks[look.id] = {
            ...(entry.variantId !== undefined
              ? { variantId: entry.variantId }
              : addingPicture ? { variantId: null } : {}),
            ...(entry.shadowVariantId !== undefined
              ? { shadowVariantId: entry.shadowVariantId }
              : addingShadow ? { shadowVariantId: null } : {}),
          };
          if (entry.variantId !== undefined) oldIds.push(entry.variantId);
          if (entry.shadowVariantId !== undefined) oldIds.push(entry.shadowVariantId);
        } else {
          oldLooks[look.id] = null;
        }
      }
      const variants = referencedVariants(scene, oldIds);
      return {
        type,
        symbolId: edit.symbolId,
        variantId: sym.variantId,
        ...(edit.shadow !== undefined && { shadow: sym.shadow ? { ...sym.shadow } : null }),
        ...(Object.keys(oldLooks).length > 0 && { looks: oldLooks }),
        ...(variants.length && { variants }),
      };
    }
    case 'SetReelWindows': {
      if (element.kind !== 'reels') return;
      const prior: typeof edit = { type };
      const oldIds: string[] = [];
      if (edit.maskId !== undefined) prior.maskId = scene.grid.maskId ?? null;
      if (edit.opening !== undefined) prior.opening = scene.grid.opening;
      if (edit.overlay !== undefined) {
        const oldOverlay = snapshotOverlay(scene);
        prior.overlay = oldOverlay;
        if (oldOverlay) {
          oldIds.push(...overlayVariantIds(oldOverlay),
            ...scene.variants.filter(v => v.assetId === oldOverlay.assetId).map(v => v.id));
        }
      }
      const variants = referencedVariants(scene, oldIds);
      if (variants.length) prior.variants = variants;
      return prior;
    }
  }
}

function write(scene: BuiltScene, element: Element, siblings: string[], { edit, expected }: EditCommand) {
  const { type } = edit;
  switch (type) {
    case 'SetGridOpening': {
      if (element.kind !== 'reels' || !scene.grid.maskId) throw new SceneConflict('Expected reels with a mask');
      if (edit.opening.width < scene.grid.columns || edit.opening.height < scene.grid.rows) {
        throw new SceneConflict('Grid opening must have room for every column and row');
      }
      scene.grid.opening = edit.opening;
      return;
    }
    case 'MoveElement': {
      const placement = layoutPlacement(scene, element.id, edit.layout);
      placement.position = edit.position;
      return;
    }
    case 'ResizeElement': {
      const placement = layoutPlacement(scene, element.id, edit.layout);
      for (const axis of ['scaleX', 'scaleY'] as const) {
        if (edit[axis] !== undefined) {
          placement[axis] = edit[axis];
        }
      }
      return;
    }
    case 'SetVisibility': {
      const placement = layoutPlacement(scene, element.id, edit.layout);
      placement.visible = edit.visible;
      return;
    }
    case 'ReorderElement': {
      const ids = new Set(edit.siblings);
      if (siblings.length !== edit.siblings.length || siblings.some(id => !ids.has(id))) {
        throw new SceneConflict('Order must contain exactly the current siblings');
      }
      for (const [i, id] of edit.siblings.entries()) siblings[i] = id;
      return;
    }
    case 'AdjustEffect': {
      if (isSun(element) && edit.tint !== undefined) throw new SceneConflict(`Sun ${element.id} cannot have a color`);
      if (!('tint' in element) && !isSun(element)) throw new SceneConflict('Expected an effect sprite');
      const placement = layoutPlacement(scene, element.id, edit.layout);
      if (edit.opacity !== undefined) {
        placement.opacity = edit.opacity;
      }
      if (edit.tint !== undefined && 'tint' in element) {
        element.tint = edit.tint;
      }
      return;
    }
    case 'SetPivot': {
      const { variantId, pivot } = edit;
      // Only guarded edits may reach an inactive pivot. Compare its previous
      // value just like an active pivot and leave the selected art untouched.
      if (!('variantId' in element)) throw new SceneConflict('Expected an artwork instance');
      if (element.variantId !== variantId) {
        const guarded = expected?.type === type && expected.variantId === variantId;
        const bound = scene.variants.some(v => v.id === variantId && v.assetId === element.assetId);
        if (!guarded || !bound) throw new SceneConflict('Pivot belongs to a different variant');
      }
      const pivots = element.pivots ?? {};
      if (pivot) pivots[variantId] = pivot;
      else delete pivots[variantId];
      if (Object.keys(pivots).length) element.pivots = pivots;
      else delete element.pivots;
      return;
    }
    case 'SelectVariant': {
      if (!('variantId' in element)) throw new SceneConflict('Expected an artwork instance');
      if (!canChangePicture(scene, element.id)) {
        throw new SceneConflict('This piece cannot change its picture on its own');
      }
      const variantId = element.variantId;
      if (edit.variant) {
        if (edit.variant.id !== edit.variantId) throw new SceneConflict('Wrong candidate');
        scene.variants.push(edit.variant);
      } else if (edit.initialPivot !== undefined && (expected?.type !== type || expected.variantId !== variantId)) {
        throw new SceneConflict('Remapping a pivot requires the reviewed variant');
      }
      if (edit.initialPivot) (element.pivots ??= {})[edit.variantId] = edit.initialPivot;
      else if (edit.initialPivot === null && element.pivots) {
        delete element.pivots[edit.variantId];
        if (!Object.keys(element.pivots).length) delete element.pivots;
      }
      element.variantId = edit.variantId;
      return;
    }
    case 'SetLock': {
      if (edit.lock) element.lock = edit.lock;
      else delete element.lock;
      return;
    }
    case 'SwapSplit': {
      const previous = element.kind === 'reels' ? showSplit(scene, edit) : undefined;
      if (!previous) throw new SceneConflict('Expected the reels of a split scene');
      return;
    }
    case 'SetPortraitLayout': {
      if (element.kind !== 'background') throw new SceneConflict('Expected background');
      addVariants(scene, edit.variants);
      scene.layouts.portrait = edit.layout;
      return;
    }
    case 'RemovePortraitLayout': {
      if (element.kind !== 'background') throw new SceneConflict('Expected background');
      if (!scene.layouts.portrait) throw new SceneConflict('Scene has no portrait layout');
      const blockingLook = scene.looks?.find(l => l.portraitPictures && Object.keys(l.portraitPictures).length > 0);
      if (blockingLook) {
        throw new SceneConflict(`Look ${blockingLook.id} still has portraitPictures`);
      }
      delete scene.layouts.portrait;
      return;
    }
    case 'SetLook': {
      if (element.kind !== 'background') throw new SceneConflict('Expected background');
      addVariants(scene, edit.variants);
      if (!scene.layouts.portrait && edit.look.portraitPictures && Object.keys(edit.look.portraitPictures).length) {
        throw new SceneConflict(`Look ${edit.look.id} needs a portrait layout for its pictures`);
      }
      const looks = (scene.looks ??= []);
      const idx = looks.findIndex(l => l.id === edit.look.id);
      if (idx >= 0) {
        looks[idx] = edit.look;
        return;
      }
      if (edit.index !== undefined && edit.index <= looks.length) {
        looks.splice(edit.index, 0, edit.look);
      } else {
        if (expected && edit.index !== undefined) {
          throw new SceneConflict('Look order changed since removal');
        }
        looks.push(edit.look);
      }
      return;
    }
    case 'RemoveLook': {
      if (element.kind !== 'background') throw new SceneConflict('Expected background');
      const looks = scene.looks;
      const idx = looks?.findIndex(l => l.id === edit.lookId) ?? -1;
      if (!looks || idx < 0) throw new SceneConflict('Look not found');
      looks.splice(idx, 1);
      if (!looks.length) delete scene.looks;
      return;
    }
    case 'SetSymbols': {
      if (element.kind !== 'reels') throw new SceneConflict('Expected reels');
      addVariants(scene, edit.variants);
      const clearedShadows = new Set(edit.clearShadows ?? []);
      if (edit.symbols !== undefined && edit.symbols !== null && scene.symbols !== undefined) {
        for (const oldSym of scene.symbols) {
          const newSym = edit.symbols.find(s => s.id === oldSym.id);
          if (!newSym) continue;
          if (newSym.variantId === oldSym.variantId) continue;
          if (oldSym.shadow && !newSym.shadow && !clearedShadows.has(oldSym.id)) {
            throw new SceneConflict(`Symbol ${oldSym.id} has a shadow (${oldSym.shadow.variantId}) that must be replaced or kept`);
          }
          for (const look of scene.looks ?? []) {
            const entry = look.symbols?.find(s => s.id === oldSym.id);
            if (entry && (entry.variantId !== undefined || entry.shadowVariantId !== undefined)) {
              throw new SceneConflict(`Symbol ${oldSym.id} has a picture in look ${look.id} that must be replaced or cleared`);
            }
          }
        }
      }
      if (edit.symbols !== undefined) {
        if (edit.symbols === null) delete scene.symbols;
        else scene.symbols = edit.symbols;
      }
      if (edit.grid !== undefined) {
        if (scene.grid.opening.width < edit.grid.columns || scene.grid.opening.height < edit.grid.rows) {
          throw new SceneConflict('Grid opening must have room for every column and row');
        }
        scene.grid.columns = edit.grid.columns;
        scene.grid.rows = edit.grid.rows;
        scene.grid.symbols = edit.grid.symbols;
      }
      if (edit.symbolScale !== undefined) {
        if (edit.symbolScale === null) delete scene.grid.symbolScale;
        else scene.grid.symbolScale = edit.symbolScale;
      }
      if (scene.symbols === undefined) {
        const invalid = scene.grid.symbols.find(id => !provisionalSymbols.includes(id));
        if (invalid !== undefined) {
          throw new SceneConflict(`Grid symbol ${invalid} is not a built-in symbol`);
        }
      }
      if (edit.symbols !== undefined) pruneUnusedVariants(scene);
      return;
    }
    case 'SetSymbolPicture': {
      if (element.kind !== 'reels') throw new SceneConflict('Expected reels');
      const sym = scene.symbols?.find(s => s.id === edit.symbolId);
      if (!sym) throw new SceneConflict(`Symbol ${edit.symbolId} not found`);
      addVariants(scene, edit.variants);
      const sceneLooks = scene.looks ?? [];
      for (const lookId of Object.keys(edit.looks ?? {})) {
        if (!sceneLooks.some(l => l.id === lookId)) throw new SceneConflict(`Look ${lookId} not found`);
      }
      if (sym.shadow && edit.shadow === undefined) {
        throw new SceneConflict(`Symbol ${edit.symbolId} has a shadow (${sym.shadow.variantId}) that must be replaced or cleared`);
      }
      for (const look of sceneLooks) {
        const entry = look.symbols?.find(s => s.id === edit.symbolId);
        const hasPicture = entry !== undefined && (entry.variantId !== undefined || entry.shadowVariantId !== undefined);
        const hasSpec = edit.looks !== undefined && Object.hasOwn(edit.looks, look.id);
        if (hasPicture && !hasSpec) {
          throw new SceneConflict(`Symbol ${edit.symbolId} has a picture in look ${look.id} that must be replaced or cleared`);
        }
        if (!hasSpec) continue;
        const spec = edit.looks![look.id]!;
        if (edit.shadow === null && spec !== null && typeof spec.shadowVariantId === 'string') {
          throw new SceneConflict(`Cannot set a look shadow picture in look ${look.id} when clearing the symbol shadow`);
        }
        if (hasPicture) {
          if (spec !== null) {
            if (entry.variantId !== undefined && spec.variantId === undefined) {
              throw new SceneConflict(`Symbol ${edit.symbolId} picture in look ${look.id} must be replaced or cleared`);
            }
            if (entry.shadowVariantId !== undefined && edit.shadow !== null && spec.shadowVariantId === undefined) {
              throw new SceneConflict(`Symbol ${edit.symbolId} shadow picture in look ${look.id} must be replaced or cleared`);
            }
          }
        } else {
          if (spec !== null && entry?.tint !== undefined) {
            throw new SceneConflict(`Symbol ${edit.symbolId} in look ${look.id} has a tint and cannot also have a picture`);
          }
        }
      }
      sym.variantId = edit.variantId;
      if (edit.shadow === null) delete sym.shadow;
      else if (edit.shadow !== undefined) sym.shadow = edit.shadow;
      for (const look of sceneLooks) {
        if (!edit.looks || !Object.hasOwn(edit.looks, look.id)) continue;
        const spec = edit.looks[look.id]!;
        const idx = look.symbols?.findIndex(s => s.id === edit.symbolId) ?? -1;
        const oldEntry = idx >= 0 ? look.symbols![idx] : undefined;
        if (spec === null) {
          if (idx >= 0 && oldEntry && (oldEntry.variantId !== undefined || oldEntry.shadowVariantId !== undefined)) {
            look.symbols!.splice(idx, 1);
            if (!look.symbols!.length) delete look.symbols;
          }
        } else {
          const picVar = typeof spec.variantId === 'string' ? spec.variantId : undefined;
          const shadowVar = edit.shadow !== null && typeof spec.shadowVariantId === 'string'
            ? spec.shadowVariantId : undefined;
          const nextEntry = {
            id: edit.symbolId,
            ...(picVar !== undefined && { variantId: picVar }),
            ...(shadowVar !== undefined && { shadowVariantId: shadowVar }),
          };
          if (idx >= 0) look.symbols![idx] = nextEntry;
          else (look.symbols ??= []).push(nextEntry);
        }
      }
      if (edit.shadow !== undefined) pruneUnusedVariants(scene);
      return;
    }
    case 'SetReelWindows': {
      if (element.kind !== 'reels') throw new SceneConflict('Expected reels');
      addVariants(scene, edit.variants);
      if (edit.maskId !== undefined) {
        if (edit.maskId === null) delete scene.grid.maskId;
        else scene.grid.maskId = edit.maskId;
      }
      if (edit.opening !== undefined) {
        if (edit.opening.width < scene.grid.columns || edit.opening.height < scene.grid.rows) {
          throw new SceneConflict('Grid opening must have room for every column and row');
        }
        scene.grid.opening = edit.opening;
      }
      if (edit.overlay !== undefined) {
        const oldOverlay = snapshotOverlay(scene);
        if (oldOverlay) {
          const oldIdx = scene.hierarchy.elements.findIndex(e => e.id === oldOverlay.id);
          if (oldIdx >= 0) scene.hierarchy.elements.splice(oldIdx, 1);
          const group = scene.hierarchy.elements.find(e => 'children' in e && e.children.includes(oldOverlay.id));
          if (group && 'children' in group) {
            const ci = group.children.indexOf(oldOverlay.id);
            if (ci >= 0) group.children.splice(ci, 1);
          }
          delete scene.layouts.landscape.placements[oldOverlay.id];
          if (scene.layouts.portrait) {
            delete scene.layouts.portrait.placements[oldOverlay.id];
            if (scene.layouts.portrait.pictures) {
              delete scene.layouts.portrait.pictures[oldOverlay.id];
              if (!Object.keys(scene.layouts.portrait.pictures).length) delete scene.layouts.portrait.pictures;
            }
          }
          for (const look of scene.looks ?? []) {
            if (look.pictures) {
              delete look.pictures[oldOverlay.id];
              if (!Object.keys(look.pictures).length) delete look.pictures;
            }
            if (look.portraitPictures) {
              delete look.portraitPictures[oldOverlay.id];
              if (!Object.keys(look.portraitPictures).length) delete look.portraitPictures;
            }
            if (look.tints) {
              delete look.tints[oldOverlay.id];
              if (!Object.keys(look.tints).length) delete look.tints;
            }
          }
        }
        if (edit.overlay !== null) {
          const group = scene.hierarchy.elements.find(e => 'children' in e && e.children.includes(element.id));
          if (!group || !('children' in group)) {
            throw new SceneConflict('Reels must belong to a group to have an overlay');
          }
          const ov = edit.overlay;
          const reelsIdx = group.children.indexOf(element.id);
          if (ov.index !== undefined && ov.index > reelsIdx) {
            throw new SceneConflict('Overlay must come before reels');
          }
          const insertAt = ov.index ?? reelsIdx;
          group.children.splice(insertAt, 0, ov.id);
          scene.hierarchy.elements.push({
            id: ov.id,
            name: ov.name,
            kind: 'overlay',
            assetId: ov.assetId,
            variantId: ov.variantId,
            ...(ov.lock !== undefined && { lock: ov.lock }),
            ...(ov.pivots !== undefined && { pivots: ov.pivots }),
          });
          scene.layouts.landscape.placements[ov.id] = ov.placement;
          if (!scene.layouts.portrait && (ov.portraitPlacement !== undefined || ov.portraitPicture !== undefined
            || ov.looks?.some(l => l.portraitPicture !== undefined))) {
            throw new SceneConflict('Scene has no portrait layout');
          }
          if (scene.layouts.portrait) {
            scene.layouts.portrait.placements[ov.id] = ov.portraitPlacement ?? ov.placement;
            if (ov.portraitPicture !== undefined) {
              (scene.layouts.portrait.pictures ??= {})[ov.id] = ov.portraitPicture;
            }
          }
          for (const entry of ov.looks ?? []) {
            const look = scene.looks?.find(l => l.id === entry.lookId);
            if (!look) throw new SceneConflict(`Look ${entry.lookId} not found`);
            if (entry.picture !== undefined) (look.pictures ??= {})[ov.id] = entry.picture;
            if (entry.portraitPicture !== undefined) (look.portraitPictures ??= {})[ov.id] = entry.portraitPicture;
            if (entry.tint !== undefined) (look.tints ??= {})[ov.id] = entry.tint;
          }
        }
      }
      if (edit.overlay !== undefined) pruneUnusedVariants(scene);
      return;
    }
  }
}
