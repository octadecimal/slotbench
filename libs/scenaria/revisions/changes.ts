import type { BuiltScene } from '../contracts/index.ts';
import { applyEdit, canChangePicture, SceneConflict, showSplit, shownSplit, type Edit, type EditCommand } from '../scene/index.ts';

export type Change = Pick<EditCommand, 'target' | 'edit' | 'expected'>;

// Read only the fields the command would have saved for undo. In particular,
// partial resizes and effect adjustments leave the other fields untouched.
export function previousValue(scene: BuiltScene, { target, edit }: Change): Edit | undefined {
  const { elements, roots } = scene.hierarchy;
  const element = elements.find(e => e.id === target);
  const placement = scene.layouts.landscape.placements[target];
  if (!element || !placement) return;
  const { type } = edit;
  switch (type) {
    case 'SetGridOpening':
      if (element.kind === 'reels' && scene.grid.maskId) return { type, opening: scene.grid.opening };
      return;
    case 'MoveElement': return { type, position: placement.position };
    case 'ResizeElement': return { type,
      ...(edit.scaleX !== undefined && { scaleX: placement.scaleX }),
      ...(edit.scaleY !== undefined && { scaleY: placement.scaleY }) };
    case 'SetVisibility': return { type, visible: placement.visible };
    case 'ReorderElement': {
      const parent = elements.find(e => 'children' in e && e.children.includes(target));
      return { type, siblings: parent && 'children' in parent ? parent.children : roots };
    }
    case 'AdjustEffect':
      if (!('tint' in element)) return;
      return { type, ...(edit.tint !== undefined && { tint: element.tint }),
        ...(edit.opacity !== undefined && { opacity: placement.opacity }) };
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
  }
}

// Only commands with disjoint effects may cross an intervening edit.
// Check each intervening command, even when later edits cancelled it out.
export function independent(scene: BuiltScene, a: Change, b: Change) {
  const structural = (edit: Edit) => edit.type === 'SetLock' || edit.type === 'ReorderElement' || edit.type === 'SwapSplit';
  if (structural(a.edit) || structural(b.edit)) return false;
  if (a.target === b.target) {
    if (a.edit.type === 'ResizeElement' && b.edit.type === 'ResizeElement') {
      return !(a.edit.scaleX !== undefined && b.edit.scaleX !== undefined)
        && !(a.edit.scaleY !== undefined && b.edit.scaleY !== undefined);
    }
    if (a.edit.type === 'AdjustEffect' && b.edit.type === 'AdjustEffect') {
      return !(a.edit.tint !== undefined && b.edit.tint !== undefined)
        && !(a.edit.opacity !== undefined && b.edit.opacity !== undefined);
    }
    const binding = (edit: Edit) => edit.type === 'SelectVariant' || edit.type === 'SetPivot';
    return a.edit.type !== b.edit.type && !(binding(a.edit) && binding(b.edit));
  }
  const parents = new Map<string, string>();
  for (const e of scene.hierarchy.elements) {
    if ('children' in e) for (const child of e.children) parents.set(child, e.id);
  }
  function ancestor(id: string, child: string) {
    for (let p = parents.get(child); p; p = parents.get(p)) if (p === id) return true;
    return false;
  }
  return !ancestor(a.target, b.target) && !ancestor(b.target, a.target);
}

function incompatible(): never {
  throw new SceneConflict('This revision has a different scene structure');
}

/** The swap to the target's split and the scene after it, when the two scenes show different splits. */
function splitChange(current: BuiltScene, target: BuiltScene) {
  if (!current.grid.maskId || !target.grid.maskId || current.grid.maskId === target.grid.maskId) return;
  const { frame, panel } = shownSplit(current, {})?.layers ?? {};
  const edit = shownSplit(target, { frame, panel });
  const scene = structuredClone(current);
  // Locks stay as they are now, and a layer that isn't there has none.
  for (const layer of [edit?.layers.frame, edit?.layers.panel]) if (layer?.settings) delete layer.settings.lock;
  if (!edit || !showSplit(scene, edit)) incompatible();
  return { scene, change: { target: scene.hierarchy.elements.find(e => e.kind === 'reels')!.id, edit } };
}

// Comparison and restore preserve the artist's current locks. Only an
// explicit SetLock command can change them. applyEdit checks each edit.
export function changesBetween(from: BuiltScene, target: BuiltScene, equal: (a: unknown, b: unknown) => boolean): Change[] {
  const swap = splitChange(from, target);
  const current = swap?.scene ?? from;
  const changes: Change[] = swap ? [swap.change] : [];
  const before = current.layouts.landscape;
  const after = target.layouts.landscape;
  const { opening, ...grid } = current.grid;
  const { opening: nextOpening, ...nextGrid } = target.grid;
  const elements = new Map(current.hierarchy.elements.map(e => [e.id, e]));
  if (!equal(grid, nextGrid) || !equal(before.size, after.size)
    || !equal(before.safeArea, after.safeArea) || !equal(current.layouts.portrait, target.layouts.portrait)
    || !equal(current.symbols, target.symbols) || !equal(current.looks, target.looks)
    || elements.size !== target.hierarchy.elements.length
    || target.variants.some(v => !current.variants.some(candidate => equal(candidate, v)))) incompatible();

  if (!equal(opening, nextOpening)) {
    const reels = target.hierarchy.elements.find(element => element.kind === 'reels');
    if (!reels || !grid.maskId) incompatible();
    changes.push({ target: reels.id, edit: { type: 'SetGridOpening', opening: nextOpening } });
  }

  function order(from: string[], to: string[]) {
    if (!equal(from.toSorted(), to.toSorted())) incompatible();
    const moved = from.find((id, i) => id !== to[i]);
    if (moved) changes.push({ target: moved, edit: { type: 'ReorderElement', siblings: to } });
  }
  order(current.hierarchy.roots, target.hierarchy.roots);
  for (const next of target.hierarchy.elements) {
    const id = next.id;
    const old = elements.get(id);
    if (!old || old.kind !== next.kind || old.name !== next.name) incompatible();
    const add = (edit: Edit) => changes.push({ target: id, edit });
    if ('children' in old && 'children' in next) order(old.children, next.children);
    const a = before.placements[id]!;
    const b = after.placements[id]!;
    if (a.rotation !== b.rotation) incompatible();
    if (!equal(a.position, b.position)) add({ type: 'MoveElement', position: b.position });
    if (a.scaleX !== b.scaleX || a.scaleY !== b.scaleY) {
      add({ type: 'ResizeElement', ...(a.scaleX !== b.scaleX && { scaleX: b.scaleX }),
        ...(a.scaleY !== b.scaleY && { scaleY: b.scaleY }) });
    }
    if (a.visible !== b.visible) add({ type: 'SetVisibility', visible: b.visible });
    if ('tint' in old && 'tint' in next) {
      if (old.tint !== next.tint) add({ type: 'AdjustEffect', tint: next.tint });
      if (a.opacity !== b.opacity) add({ type: 'AdjustEffect', opacity: b.opacity });
    } else if (a.opacity !== b.opacity) incompatible();
    if (('variantId' in old) !== ('variantId' in next)) incompatible();
    if ('variantId' in old && 'variantId' in next) {
      if (old.assetId !== next.assetId) incompatible();
      if (('castBy' in old ? old.castBy : undefined) !== ('castBy' in next ? next.castBy : undefined)) incompatible();
      // Guard inactive registrations so restoring a pivot never selects art.
      for (const variantId of new Set([...Object.keys(old.pivots ?? {}), ...Object.keys(next.pivots ?? {})])) {
        const previous = old.pivots && Object.hasOwn(old.pivots, variantId) ? old.pivots[variantId]! : null;
        const pivot = next.pivots && Object.hasOwn(next.pivots, variantId) ? next.pivots[variantId]! : null;
        if (!equal(previous, pivot)) {
          changes.push({ target: id, edit: { type: 'SetPivot', variantId, pivot },
            expected: { type: 'SetPivot', variantId, pivot: previous } });
        }
      }
      if (old.variantId !== next.variantId) {
        if (!canChangePicture(current, id)) incompatible();
        add({ type: 'SelectVariant', variantId: next.variantId });
      }
    }
  }
  return changes;
}

// Comparing and restoring follow these wherever a history is kept: on the server
// and in a tour's sample.

// Saved scenes are JSON, so this compares them as the server does, whatever order their keys are in.
const ordered = (_: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;
export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a, ordered) === JSON.stringify(b, ordered);

/** What a restore would change, or null when the current edit commands can't represent it. */
export function restorable(current: BuiltScene, target: BuiltScene, equal: (a: unknown, b: unknown) => boolean) {
  try {
    return changesBetween(current, target, equal);
  } catch (error) {
    if (!(error instanceof SceneConflict)) throw error;
    return null;
  }
}

/** Apply each change to reach the target. A lock on anything that would change throws a LockError. */
export function restoreScene(current: BuiltScene, target: BuiltScene, equal: (a: unknown, b: unknown) => boolean,
  commandId: string, nextRevision: () => string) {
  const changes = changesBetween(current, target, equal);
  let scene = current;
  for (const change of changes) {
    scene = applyEdit(scene, { ...change, commandId, expectedRevision: scene.revisionId },
      { actor: 'artist', revisionId: nextRevision() }).scene;
  }
  if (!changes.length) scene = { ...current, revisionId: nextRevision() };
  return { scene, changes };
}

export const manualIdleMs = 30_000;

type Point = { kind: 'manual' | 'prompt' | 'named' | 'restore'; at: number; commandId: string; revisionId: string;
  changes: Change[] };

/**
 * The entries History lists, newest first, from every commit, oldest first. Manual edits close into one entry
 * after 30 seconds idle, and until then aren't listed. Prompt, named and restore points close a group at once.
 */
export function historyEntries<T extends Point>(points: Iterable<T>, now: number) {
  const entries: T[] = [];
  for (const entry of points) {
    const last = entries.at(-1);
    if (entry.kind === 'manual' && last?.kind === 'manual' && entry.at - last.at < manualIdleMs) {
      last.at = entry.at;
      last.commandId = entry.commandId;
      last.revisionId = entry.revisionId;
      last.changes.push(...entry.changes);
      continue;
    }
    entries.push({ ...entry, changes: [...entry.changes] });
  }
  const last = entries.at(-1);
  if (last?.kind === 'manual' && now - last.at < manualIdleMs) entries.pop();
  return entries.reverse();
}
