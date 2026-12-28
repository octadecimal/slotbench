import { z } from 'zod';
import { provisionalSymbols } from './symbols.ts';
import {
  ApprovedBreakdown, BuiltScene, GamePlan, Id, Lock, Look, PieceSource, Placement, Point, PortraitLayout, Region,
  UnbuiltScene, VariantRef, type Element, type SceneDocument,
} from '../contracts/index.ts';
import { bareSwap, leaving, showSplit, SwapSplit } from './swap.ts';

// Supplied by the caller after authentication. The repository assigns a
// fresh revision and commits the result only against the same current head.
const context = z.strictObject({
  actor: z.enum(['artist', 'director']),
  revisionId: Id,
  confirmation: z.string().optional(),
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
      return true;
    default:
      return false;
  }
}

export const EditCommand = z.strictObject({
  commandId: Id, expectedRevision: Id, target: Id, edit: Edit, expected: Edit.optional(),
});
export type EditCommand = z.infer<typeof EditCommand>;

/** What undo compares to see that nothing changed since. The edit itself, without what doesn't identify it. */
export function undoGuard(edit: Edit): Edit {
  switch (edit.type) {
    case 'SelectVariant': return { type: edit.type, variantId: edit.variantId };
    case 'SetPortraitLayout': return { type: edit.type, layout: edit.layout };
    case 'SetLook': return { type: edit.type, look: edit.look };
    case 'SwapSplit': return bareSwap(edit);
    default: return edit;
  }
}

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
  if (scene.hierarchy.elements.some(e =>
    (e.kind === 'shadow' || e.kind === 'glow') && 'variantId' in e && e.castBy === elementId)) {
    return false;
  }
  return true;
}

export class SceneConflict extends Error {}
export class LockError extends Error {
  readonly confirmation: string | undefined;

  constructor(confirmation?: string) {
    super('Edit blocked by a scene lock');
    this.confirmation = confirmation;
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

// Store artist inverses in the session. To undo, add a fresh commandId and
// the current expectedRevision. The returned inverse of that edit is redo.
export function applyEdit(current: BuiltScene, input: EditCommand, authority: CommandContext) {
  const scene = BuiltScene.parse(current);
  const command = EditCommand.parse(input);
  const { actor, revisionId, confirmation } = context.parse(authority);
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
  if (!element) throw new SceneConflict('Missing target');
  const parent = parents.get(target);
  const siblings = parent && 'children' in parent ? parent.children : scene.hierarchy.roots;
  if (edit.type === 'SetLock' && actor !== 'artist') throw new LockError();

  const swapped = edit.type === 'SwapSplit' ? { left: leaving(scene, edit), layers: [...elements.values()] } : undefined;
  const beforePortrait = edit.type === 'SetPortraitLayout' || edit.type === 'RemovePortraitLayout'
    ? structuredClone(scene.layouts.portrait) : undefined;
  const beforeLook = edit.type === 'SetLook' || edit.type === 'RemoveLook'
    ? structuredClone(scene.looks?.find(l => l.id === (edit.type === 'SetLook' ? edit.look.id : edit.lookId)))
    : undefined;
  // Validate on the private copy before offering to override any locks.
  const previous = write(scene, element, siblings, command);
  const canonical = (value: unknown): unknown => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]))
    : Array.isArray(value) ? value.map(canonical) : value;
  if (command.expected && JSON.stringify(canonical(undoGuard(command.expected))) !== JSON.stringify(canonical(undoGuard(previous)))) {
    throw new SceneConflict('A later change overlaps this edit');
  }
  scene.revisionId = revisionId;
  const result = BuiltScene.safeParse(scene);
  if (!result.success) throw new SceneConflict('Invalid scene after ' + edit.type, { cause: result.error });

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
  } else {
    affected.add(element);
  }
  // Iterating a Set visits newly added children too. Expand just the edited
  // subtrees before checking ancestors, so unrelated branches stay editable.
  // A swap already counts every layer the scene had, and a layer it adds has no lock to break.
  if (edit.type !== 'SetLock' && !swapped) {
    for (const node of affected) {
      if ('children' in node) for (const id of node.children) affected.add(elements.get(id)!);
    }
  }
  for (let ancestor = parent; ancestor; ancestor = parents.get(ancestor.id)) affected.add(ancestor);
  const blockedSet = new Set(
    beforePortrait || beforeLook || edit.type === 'SetPortraitLayout' || edit.type === 'SetLook'
      ? []
      : [...affected].filter(e => e.lock && (protects(e.lock, edit) || swapped?.left.includes(e))),
  );
  const addBlocked = (id: string, kind: 'layout' | 'artwork', descendantFilter?: (child: Element) => boolean) => {
    for (let node: Element | undefined = elements.get(id); node; node = parents.get(node.id)) {
      if (node.lock && (node.lock === 'all' || node.lock === kind)) blockedSet.add(node);
    }
    if (!descendantFilter) return;
    const queue = [elements.get(id)];
    for (const node of queue) {
      if (!node || !('children' in node)) continue;
      for (const childId of node.children) {
        const child = elements.get(childId);
        if (!child) continue;
        if (descendantFilter(child)) {
          if (child.lock && (child.lock === 'all' || child.lock === kind)) blockedSet.add(child);
          queue.push(child);
        }
      }
    }
  };
  const allDescendants = () => true;
  const pictureDependentChild = (child: Element) =>
    child.kind === 'artwork' || ((child.kind === 'shadow' || child.kind === 'glow') && !('variantId' in child));
  const tintDependentChild = (child: Element) => child.kind === 'artwork';
  if (edit.type === 'SetPortraitLayout' || edit.type === 'RemovePortraitLayout') {
    const afterPortrait = result.data.layouts.portrait;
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
    if (JSON.stringify(beforeLook?.symbols) !== JSON.stringify(afterLook?.symbols)) {
      const reelsEl = [...elements.values()].find(e => e.kind === 'reels');
      if (reelsEl) addBlocked(reelsEl.id, 'artwork');
    }
  }
  const blocked = [...blockedSet];
  if (blocked.length) {
    // A confirmation is an explicit acknowledgement, not an authentication token.
    // Bind it to the reviewed command and base. Only a trusted artist can confirm.
    const proposal = JSON.stringify([scene.projectId, scene.sceneId, command, blocked.map(e => [e.id, e.lock])]);
    if (actor !== 'artist') throw new LockError();
    if (confirmation !== proposal) throw new LockError(proposal);
  }
  return { scene: result.data, actor, commandId, inverse: { target, edit: previous, expected: undoGuard(edit) } };
}

function protects(lock: z.infer<typeof Lock>, edit: Edit) {
  switch (edit.type) {
    case 'SetLock': return false;
    case 'SelectVariant':
    case 'SetLook':
    case 'RemoveLook':
    case 'SwapSplit': return lock !== 'layout';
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

function layoutPlacement(scene: BuiltScene, elementId: string, layoutName?: LayoutName) {
  if (layoutName === 'portrait') {
    if (!scene.layouts.portrait) throw new SceneConflict('Scene has no portrait layout');
    return scene.layouts.portrait.placements[elementId]!;
  }
  return scene.layouts.landscape.placements[elementId]!;
}

function write(scene: BuiltScene, element: Element, siblings: string[], { edit, expected }: EditCommand): Edit {
  const { type } = edit;
  switch (type) {
    case 'SetGridOpening': {
      if (element.kind !== 'reels' || !scene.grid.maskId) throw new SceneConflict('Expected reels with a mask');
      if (edit.opening.width < scene.grid.columns || edit.opening.height < scene.grid.rows) {
        throw new SceneConflict('Grid opening must have room for every column and row');
      }
      const { opening } = scene.grid;
      scene.grid.opening = edit.opening;
      return { type, opening };
    }
    case 'MoveElement': {
      const placement = layoutPlacement(scene, element.id, edit.layout);
      const position = placement.position;
      placement.position = edit.position;
      return { type, position, ...(edit.layout !== undefined && { layout: edit.layout }) };
    }
    case 'ResizeElement': {
      const placement = layoutPlacement(scene, element.id, edit.layout);
      const prior: typeof edit = { type };
      for (const axis of ['scaleX', 'scaleY'] as const) {
        if (edit[axis] !== undefined) {
          prior[axis] = placement[axis];
          placement[axis] = edit[axis];
        }
      }
      if (edit.layout !== undefined) prior.layout = edit.layout;
      return prior;
    }
    case 'SetVisibility': {
      const placement = layoutPlacement(scene, element.id, edit.layout);
      const visible = placement.visible;
      placement.visible = edit.visible;
      return { type, visible, ...(edit.layout !== undefined && { layout: edit.layout }) };
    }
    case 'ReorderElement': {
      const ids = new Set(edit.siblings);
      if (siblings.length !== edit.siblings.length || siblings.some(id => !ids.has(id))) {
        throw new SceneConflict('Order must contain exactly the current siblings');
      }
      const previous = siblings.slice();
      for (const [i, id] of edit.siblings.entries()) siblings[i] = id;
      return { type, siblings: previous };
    }
    case 'AdjustEffect': {
      if (!('tint' in element)) throw new SceneConflict('Expected an effect sprite');
      const placement = layoutPlacement(scene, element.id, edit.layout);
      const prior: typeof edit = { type };
      if (edit.opacity !== undefined) {
        prior.opacity = placement.opacity;
        placement.opacity = edit.opacity;
      }
      if (edit.tint !== undefined) {
        prior.tint = element.tint;
        element.tint = edit.tint;
      }
      if (edit.layout !== undefined) prior.layout = edit.layout;
      return prior;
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
      const old = Object.hasOwn(pivots, variantId) ? pivots[variantId]! : null;
      if (pivot) pivots[variantId] = pivot;
      else delete pivots[variantId];
      if (Object.keys(pivots).length) element.pivots = pivots;
      else delete element.pivots;
      return { type, variantId, pivot: old };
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
      return { type, variantId };
    }
    case 'SetLock': {
      const lock = element.lock ?? null;
      if (edit.lock) element.lock = edit.lock;
      else delete element.lock;
      return { type, lock };
    }
    case 'SwapSplit': {
      const previous = element.kind === 'reels' ? showSplit(scene, edit) : undefined;
      if (!previous) throw new SceneConflict('Expected the reels of a split scene');
      return previous;
    }
    case 'SetPortraitLayout': {
      if (element.kind !== 'background') throw new SceneConflict('Expected background');
      addVariants(scene, edit.variants);
      const previous = scene.layouts.portrait;
      scene.layouts.portrait = edit.layout;
      if (!previous) return { type: 'RemovePortraitLayout' };
      const variants = referencedVariants(scene, portraitVariantIds(previous));
      return { type, layout: previous, ...(variants.length && { variants }) };
    }
    case 'RemovePortraitLayout': {
      if (element.kind !== 'background') throw new SceneConflict('Expected background');
      const previous = scene.layouts.portrait;
      if (!previous) throw new SceneConflict('Scene has no portrait layout');
      delete scene.layouts.portrait;
      const variants = referencedVariants(scene, portraitVariantIds(previous));
      return { type: 'SetPortraitLayout', layout: previous, ...(variants.length && { variants }) };
    }
    case 'SetLook': {
      if (element.kind !== 'background') throw new SceneConflict('Expected background');
      addVariants(scene, edit.variants);
      const looks = (scene.looks ??= []);
      const idx = looks.findIndex(l => l.id === edit.look.id);
      if (idx >= 0) {
        const previous = looks[idx]!;
        looks[idx] = edit.look;
        const variants = referencedVariants(scene, lookVariantIds(previous));
        return { type, look: previous, ...(variants.length && { variants }) };
      }
      if (edit.index !== undefined && edit.index <= looks.length) {
        looks.splice(edit.index, 0, edit.look);
      } else {
        looks.push(edit.look);
      }
      return { type: 'RemoveLook', lookId: edit.look.id };
    }
    case 'RemoveLook': {
      if (element.kind !== 'background') throw new SceneConflict('Expected background');
      const looks = scene.looks;
      const idx = looks?.findIndex(l => l.id === edit.lookId) ?? -1;
      if (!looks || idx < 0) throw new SceneConflict('Look not found');
      const [removed] = looks.splice(idx, 1);
      if (!looks.length) delete scene.looks;
      const variants = referencedVariants(scene, lookVariantIds(removed!));
      return { type: 'SetLook', look: removed!, index: idx, ...(variants.length && { variants }) };
    }
  }
}
