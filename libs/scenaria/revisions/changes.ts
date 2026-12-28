import type { BuiltScene } from '../contracts/index.ts';
import {
  applyEdit, canChangePicture, lookVariantIds, overlayVariantIds, portraitVariantIds, referencedVariants,
  SceneConflict, showSplit, shownSplit, snapshotOverlay, symbolListVariantIds, type Edit, type EditCommand,
  type SymbolLookPicture,
} from '../scene/index.ts';

export type Change = Pick<EditCommand, 'target' | 'edit' | 'expected'>;

// Read only the fields the command would have saved for undo. In particular,
// partial resizes and effect adjustments leave the other fields untouched.
export function previousValue(scene: BuiltScene, { target, edit }: Change): Edit | undefined {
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
      if (!('tint' in element) || !placement) return;
      return { type, ...(edit.tint !== undefined && { tint: element.tint }),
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
          ...(edit.shadow === null ? scene.variants.filter(v => v.assetId === sym.shadow!.assetId).map(v => v.id) : []),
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

function layoutOf(edit: Edit): 'landscape' | 'portrait' | undefined {
  switch (edit.type) {
    case 'MoveElement':
    case 'ResizeElement':
    case 'SetVisibility':
      return edit.layout ?? 'landscape';
    case 'AdjustEffect':
      return edit.tint !== undefined ? undefined : (edit.layout ?? 'landscape');
    default:
      return undefined;
  }
}

// Only commands with disjoint effects may cross an intervening edit.
// Check each intervening command, even when later edits cancelled it out.
export function independent(scene: BuiltScene, a: Change, b: Change) {
  const structural = (edit: Edit) => edit.type === 'SetLock' || edit.type === 'ReorderElement' || edit.type === 'SwapSplit';
  if (structural(a.edit) || structural(b.edit)) return false;

  const isPortraitEdit = (edit: Edit) => edit.type === 'SetPortraitLayout' || edit.type === 'RemovePortraitLayout';
  const isLookEdit = (edit: Edit) => edit.type === 'SetLook' || edit.type === 'RemoveLook';
  const isSymbolEdit = (edit: Edit) => edit.type === 'SetSymbols' || edit.type === 'SetSymbolPicture';
  const isWindowEdit = (edit: Edit) => edit.type === 'SetReelWindows' || edit.type === 'SetGridOpening';
  const lookIdOf = (edit: Edit) => edit.type === 'SetLook' ? edit.look.id : edit.type === 'RemoveLook' ? edit.lookId : undefined;
  const binding = (edit: Edit) => edit.type === 'SelectVariant' || edit.type === 'SetPivot';

  if (isPortraitEdit(a.edit) || isPortraitEdit(b.edit)) {
    const other = isPortraitEdit(a.edit) ? b.edit : a.edit;
    if (isPortraitEdit(a.edit) && isPortraitEdit(b.edit)) return false;
    if (other.type === 'SetReelWindows' && other.overlay !== undefined) return false;
    return !binding(other) && layoutOf(other) !== 'portrait';
  }
  if (isLookEdit(a.edit) || isLookEdit(b.edit)) {
    if (isLookEdit(a.edit) && isLookEdit(b.edit)) return lookIdOf(a.edit) !== lookIdOf(b.edit);
    const other = isLookEdit(a.edit) ? b.edit : a.edit;
    if (isSymbolEdit(other) || (other.type === 'SetReelWindows' && other.overlay !== undefined)) return false;
    return !binding(other) && !(other.type === 'AdjustEffect' && other.tint !== undefined);
  }
  if (a.edit.type === 'SetSymbolPicture' && b.edit.type === 'SetSymbolPicture') {
    return a.edit.symbolId !== b.edit.symbolId;
  }
  if ((isSymbolEdit(a.edit) && isSymbolEdit(b.edit))
    || (isWindowEdit(a.edit) && isWindowEdit(b.edit))
    || (a.edit.type === 'SetSymbols' && isWindowEdit(b.edit))
    || (b.edit.type === 'SetSymbols' && isWindowEdit(a.edit))) {
    return false;
  }
  if (a.edit.type === 'SetReelWindows' || b.edit.type === 'SetReelWindows') {
    const [win, other] = a.edit.type === 'SetReelWindows' ? [a, b] : [b, a];
    if (win.edit.type === 'SetReelWindows' && win.edit.overlay !== undefined) {
      const overlay = scene.hierarchy.elements.find(e => e.kind === 'overlay');
      if (overlay && other.target === overlay.id) return false;
    }
  }

  const layoutA = layoutOf(a.edit);
  const layoutB = layoutOf(b.edit);
  if (layoutA && layoutB && layoutA !== layoutB) return true;
  // A portrait-only edit never conflicts with a landscape tint+opacity adjustment.
  if (layoutA === 'portrait' && b.edit.type === 'AdjustEffect' && b.edit.layout !== 'portrait') return true;
  if (layoutB === 'portrait' && a.edit.type === 'AdjustEffect' && a.edit.layout !== 'portrait') return true;

  if (a.target === b.target) {
    if (a.edit.type === 'ResizeElement' && b.edit.type === 'ResizeElement') {
      return !(a.edit.scaleX !== undefined && b.edit.scaleX !== undefined)
        && !(a.edit.scaleY !== undefined && b.edit.scaleY !== undefined);
    }
    if (a.edit.type === 'AdjustEffect' && b.edit.type === 'AdjustEffect') {
      return !(a.edit.tint !== undefined && b.edit.tint !== undefined)
        && !(a.edit.opacity !== undefined && b.edit.opacity !== undefined);
    }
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
  const currentSplit = shownSplit(current, {});
  if (!currentSplit) return;
  if (!target.grid.maskId) incompatible();
  if (current.grid.maskId === target.grid.maskId) return;
  const { frame, panel } = currentSplit.layers;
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
  const oldOverlay = snapshotOverlay(current);
  const newOverlay = snapshotOverlay(target);
  const overlayChanged = (oldOverlay === null) !== (newOverlay === null)
    || (oldOverlay !== null && newOverlay !== null && (
      oldOverlay.id !== newOverlay.id
      || oldOverlay.name !== newOverlay.name
      || oldOverlay.assetId !== newOverlay.assetId
      || oldOverlay.variantId !== newOverlay.variantId
      || oldOverlay.placement.rotation !== newOverlay.placement.rotation
      || oldOverlay.placement.opacity !== newOverlay.placement.opacity
      || (oldOverlay.portraitPlacement !== undefined && newOverlay.portraitPlacement !== undefined && (
        oldOverlay.portraitPlacement.rotation !== newOverlay.portraitPlacement.rotation
        || oldOverlay.portraitPlacement.opacity !== newOverlay.portraitPlacement.opacity
      ))
    ));
  const elements = new Map(current.hierarchy.elements.map(e => [e.id, e]));
  if (!equal(before.size, after.size) || !equal(before.safeArea, after.safeArea)) incompatible();
  if (!overlayChanged && elements.size !== target.hierarchy.elements.length) incompatible();

  let unblocked = structuredClone(current);
  for (const el of unblocked.hierarchy.elements) delete el.lock;
  const supplied = new Set<string>();
  const missingVariants = (ids: Iterable<string>) => {
    const missing = referencedVariants(target, ids).filter(
      v => !supplied.has(v.id) && !unblocked.variants.some(c => equal(c, v)),
    );
    for (const v of missing) supplied.add(v.id);
    return missing;
  };

  const selectIds = new Set<string>();
  for (const next of target.hierarchy.elements) {
    const old = elements.get(next.id);
    if (old && 'variantId' in old && 'variantId' in next && old.variantId !== next.variantId) {
      selectIds.add(next.id);
    }
  }

  const bgId = current.hierarchy.elements.find(e => e.kind === 'background')!.id;
  const targetSymbolsById = new Map((target.symbols ?? []).map(s => [s.id, s]));
  const currentSymbolsById = new Map((current.symbols ?? []).map(s => [s.id, s]));

  // Phase 1: remove portrait/looks that target drops or that block a SelectVariant or symbol removal.
  const oldP = current.layouts.portrait;
  const newP = target.layouts.portrait;
  if (oldP && newP && oldP.pictures && [...selectIds].some(id => Object.hasOwn(oldP.pictures!, id))) {
    const kept = Object.fromEntries(Object.entries(oldP.pictures).filter(([id]) => !selectIds.has(id)));
    const nextLayout = { ...structuredClone(oldP), ...(Object.keys(kept).length ? { pictures: kept } : {}) };
    if (!Object.keys(kept).length) delete nextLayout.pictures;
    changes.push({ target: bgId, edit: { type: 'SetPortraitLayout', layout: nextLayout } });
    unblocked.layouts.portrait = nextLayout;
  }

  const oldLooks = current.looks ?? [];
  const newLooks = target.looks ?? [];
  const newById = new Map(newLooks.map((l, i) => [l.id, { look: l, index: i }]));
  const removedLookIds = new Set<string>();
  // Keep only looks that stay in the same relative order and don't block SelectVariant or symbol removal.
  let lastTargetIdx = -1;
  for (const oldLook of oldLooks) {
    const targetEntry = newById.get(oldLook.id);
    const blocksPortraitRemoval = Boolean(oldP && !newP && oldLook.portraitPictures && Object.keys(oldLook.portraitPictures).length > 0);
    const blocksSelect = [...selectIds].some(id =>
      (oldLook.pictures && Object.hasOwn(oldLook.pictures, id))
      || (oldLook.portraitPictures && Object.hasOwn(oldLook.portraitPictures, id)));
    const blocksSymbolChange = oldLook.symbols?.some(s => {
      const nextSym = targetSymbolsById.get(s.id);
      const prevSym = currentSymbolsById.get(s.id);
      if (!nextSym) return true;
      if (s.shadowVariantId !== undefined && !nextSym.shadow) return true;
      if (prevSym && nextSym.variantId !== prevSym.variantId
        && (s.variantId !== undefined || s.shadowVariantId !== undefined)) {
        return true;
      }
      return false;
    }) ?? false;
    if (!targetEntry || blocksSelect || blocksSymbolChange || blocksPortraitRemoval || targetEntry.index < lastTargetIdx) {
      changes.push({ target: bgId, edit: { type: 'RemoveLook', lookId: oldLook.id } });
      removedLookIds.add(oldLook.id);
    } else {
      lastTargetIdx = targetEntry.index;
    }
  }
  if (removedLookIds.size && unblocked.looks) {
    unblocked.looks = unblocked.looks.filter(l => !removedLookIds.has(l.id));
    if (!unblocked.looks.length) delete unblocked.looks;
  }
  if (oldP && !newP) {
    changes.push({ target: bgId, edit: { type: 'RemovePortraitLayout' } });
    delete unblocked.layouts.portrait;
  }

  const reels = target.hierarchy.elements.find(element => element.kind === 'reels');
  const simulate = (edit: Edit) => {
    const next = applyEdit(unblocked, { target: reels!.id, edit, commandId: 'cmp', expectedRevision: unblocked.revisionId },
      { actor: 'artist', revisionId: 'cmp-' + edit.type }).scene;
    next.revisionId = unblocked.revisionId;
    unblocked = next;
  };
  if (unblocked.symbols && target.symbols) {
    for (const oldSym of unblocked.symbols) {
      const nextSym = target.symbols.find(s => s.id === oldSym.id);
      if (nextSym && nextSym.variantId !== oldSym.variantId && oldSym.shadow && !nextSym.shadow) {
        if (!reels) incompatible();
        const picVariants = missingVariants([nextSym.variantId]);
        const picEdit: Edit = {
          type: 'SetSymbolPicture',
          symbolId: oldSym.id,
          variantId: nextSym.variantId,
          shadow: null,
          ...(picVariants.length && { variants: picVariants }),
        };
        changes.push({ target: reels.id, edit: picEdit });
        simulate(picEdit);
      }
    }
  }
  if (!equal(unblocked.symbols, target.symbols)
    || unblocked.grid.columns !== target.grid.columns
    || unblocked.grid.rows !== target.grid.rows
    || !equal(unblocked.grid.symbols, target.grid.symbols)
    || unblocked.grid.symbolScale !== target.grid.symbolScale) {
    if (opening.width < target.grid.columns || opening.height < target.grid.rows) {
      if (!reels) incompatible();
      const safeOpening = {
        ...nextOpening,
        width: Math.max(opening.width, nextOpening.width),
        height: Math.max(opening.height, nextOpening.height),
      };
      const openEdit: Edit = grid.maskId
        ? { type: 'SetGridOpening', opening: safeOpening }
        : { type: 'SetReelWindows', opening: safeOpening };
      changes.push({ target: reels.id, edit: openEdit });
      simulate(openEdit);
    }
    const symbolsChanged = !equal(unblocked.symbols, target.symbols);
    const gridChanged = unblocked.grid.columns !== target.grid.columns
      || unblocked.grid.rows !== target.grid.rows
      || !equal(unblocked.grid.symbols, target.grid.symbols);
    const scaleChanged = unblocked.grid.symbolScale !== target.grid.symbolScale;
    if (!reels) incompatible();
    const targetSymbolAssets = new Set((target.symbols ?? []).flatMap(s => [s.assetId, ...(s.shadow ? [s.shadow.assetId] : [])]));
    const symAssetVarIds = target.variants.filter(v => targetSymbolAssets.has(v.assetId)).map(v => v.id);
    const variants = symbolsChanged && target.symbols ? missingVariants(symAssetVarIds) : [];
    const symEdit: Edit = {
      type: 'SetSymbols',
      ...(symbolsChanged && { symbols: target.symbols ? structuredClone(target.symbols) : null }),
      ...(gridChanged && { grid: { columns: target.grid.columns, rows: target.grid.rows, symbols: [...target.grid.symbols] } }),
      ...(scaleChanged && { symbolScale: target.grid.symbolScale ?? null }),
      ...(variants.length && { variants }),
    };
    changes.push({ target: reels.id, edit: symEdit });
    simulate(symEdit);
  }

  if (grid.maskId !== nextGrid.maskId || overlayChanged) {
    if (!reels) incompatible();
    const maskChanged = grid.maskId !== nextGrid.maskId;
    const openingChanged = !equal(opening, nextOpening);
    const knownLookIds = new Set((unblocked.looks ?? []).map(l => l.id));
    const stagedOverlay = newOverlay ? structuredClone(newOverlay) : null;
    if (stagedOverlay) {
      if (oldOverlay && oldOverlay.id === stagedOverlay.id && oldOverlay.lock !== undefined) {
        stagedOverlay.lock = oldOverlay.lock;
      } else {
        delete stagedOverlay.lock;
      }
      if (stagedOverlay.looks) {
        stagedOverlay.looks = stagedOverlay.looks.filter(l => knownLookIds.has(l.lookId));
        if (!stagedOverlay.looks.length) delete stagedOverlay.looks;
      }
      if (!unblocked.layouts.portrait) {
        delete stagedOverlay.portraitPlacement;
        delete stagedOverlay.portraitPicture;
        if (stagedOverlay.looks) {
          for (const l of stagedOverlay.looks) delete l.portraitPicture;
          stagedOverlay.looks = stagedOverlay.looks.filter(l => l.picture !== undefined || l.tint !== undefined);
          if (!stagedOverlay.looks.length) delete stagedOverlay.looks;
        }
      }
    }
    const ovAssetVarIds = stagedOverlay
      ? target.variants.filter(v => v.assetId === stagedOverlay.assetId).map(v => v.id)
      : [];
    const variants = overlayChanged && stagedOverlay ? missingVariants([...overlayVariantIds(stagedOverlay), ...ovAssetVarIds]) : [];
    const winEdit: Edit = {
      type: 'SetReelWindows',
      ...(maskChanged && { maskId: nextGrid.maskId ?? null }),
      ...(openingChanged && { opening: nextOpening }),
      ...(overlayChanged && { overlay: stagedOverlay }),
      ...(variants.length && { variants }),
    };
    changes.push({ target: reels.id, edit: winEdit });
    simulate(winEdit);
  } else if (!equal(opening, nextOpening)) {
    if (!reels) incompatible();
    if (grid.maskId) {
      changes.push({ target: reels.id, edit: { type: 'SetGridOpening', opening: nextOpening } });
    } else {
      changes.push({ target: reels.id, edit: { type: 'SetReelWindows', opening: nextOpening } });
    }
  }

  const unblockedBefore = unblocked.layouts.landscape;
  const unblockedElements = new Map(unblocked.hierarchy.elements.map(e => [e.id, e]));
  if (unblockedElements.size !== target.hierarchy.elements.length) incompatible();

  function order(from: string[], to: string[]) {
    if (!equal(from.toSorted(), to.toSorted())) incompatible();
    const moved = from.find((id, i) => id !== to[i]);
    if (moved) changes.push({ target: moved, edit: { type: 'ReorderElement', siblings: to } });
  }
  order(unblocked.hierarchy.roots, target.hierarchy.roots);
  for (const next of target.hierarchy.elements) {
    const id = next.id;
    const old = unblockedElements.get(id);
    if (!old || old.kind !== next.kind || old.name !== next.name) incompatible();
    const add = (edit: Edit) => changes.push({ target: id, edit });
    if ('children' in old && 'children' in next) order(old.children, next.children);
    const a = unblockedBefore.placements[id]!;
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
        if (!canChangePicture(unblocked, id)) incompatible();
        add({ type: 'SelectVariant', variantId: next.variantId });
      }
    }
  }

  // Phase 3: set target portrait layout and looks (with any required variants).
  const currentP = unblocked.layouts.portrait;
  if (newP && !equal(currentP, newP)) {
    const canGranular = currentP && equal(currentP.size, newP.size) && equal(currentP.safeArea, newP.safeArea)
      && equal(currentP.pictures, newP.pictures)
      && target.hierarchy.elements.every(next => {
        const a = currentP.placements[next.id]!;
        const b = newP.placements[next.id]!;
        return a.rotation === b.rotation && (a.opacity === b.opacity || 'tint' in next);
      });
    if (!canGranular) {
      const variants = missingVariants(portraitVariantIds(newP));
      changes.push({ target: bgId, edit: { type: 'SetPortraitLayout', layout: newP, ...(variants.length && { variants }) } });
    } else {
      for (const next of target.hierarchy.elements) {
        const a = currentP.placements[next.id]!;
        const b = newP.placements[next.id]!;
        const addP = (edit: Edit) => changes.push({ target: next.id, edit });
        if (!equal(a.position, b.position)) addP({ type: 'MoveElement', position: b.position, layout: 'portrait' });
        if (a.scaleX !== b.scaleX || a.scaleY !== b.scaleY) {
          addP({ type: 'ResizeElement',
            ...(a.scaleX !== b.scaleX && { scaleX: b.scaleX }),
            ...(a.scaleY !== b.scaleY && { scaleY: b.scaleY }),
            layout: 'portrait' });
        }
        if (a.visible !== b.visible) addP({ type: 'SetVisibility', visible: b.visible, layout: 'portrait' });
        if (a.opacity !== b.opacity) addP({ type: 'AdjustEffect', opacity: b.opacity, layout: 'portrait' });
      }
    }
  }

  const remainingOldLooks = new Map((unblocked.looks ?? []).map(l => [l.id, l]));
  for (const [index, newLook] of newLooks.entries()) {
    const oldLook = remainingOldLooks.get(newLook.id);
    if (!oldLook || !equal(oldLook, newLook)) {
      const variants = missingVariants(lookVariantIds(newLook));
      changes.push({
        target: bgId,
        edit: { type: 'SetLook', look: newLook, ...(!oldLook && { index }), ...(variants.length && { variants }) },
      });
    }
  }

  if (target.variants.some(v => !supplied.has(v.id) && !current.variants.some(candidate => equal(candidate, v)))) {
    incompatible();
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
    const changes = changesBetween(current, target, equal);
    let sim = structuredClone(current);
    for (const el of sim.hierarchy.elements) delete el.lock;
    let step = 0;
    for (const change of changes) {
      sim = applyEdit(sim, { ...change, commandId: 'check', expectedRevision: sim.revisionId },
        { actor: 'artist', revisionId: `check-${++step}` }).scene;
    }
    return changes;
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
