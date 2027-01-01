import { isLamp, isSun } from '@slotbench/scene';
import type { BuiltScene } from '../contracts/index.ts';
import {
  applyEdit, canChangePicture, isWholeGameEdit, lookVariantIds, overlayVariantIds, portraitVariantIds, referencedVariants,
  SceneConflict, showSplit, shownSplit, snapshotOverlay, type Edit, type EditCommand,
} from '../scene/index.ts';
import { castEffects, ownEffects, pieceArtworkAssets, propSnapshot, readPicture, snapshotNodes } from '../scene/pieces.ts';
import { lightKindOf, readSceneLight, tieSceneLight } from '../scene/lights.ts';

export type Change = Pick<EditCommand, 'target' | 'edit' | 'expected'>;

export function structuralLight(scene: BuiltScene, { target, edit }: Change) {
  if (edit.type !== 'SetSceneLight') return false;
  const before = readSceneLight(scene, target);
  return !before || !edit.light || before.parent !== edit.light.parent
    || (edit.light.index ?? before.index) !== before.index;
}

function layoutOf(edit: Edit): 'landscape' | 'portrait' | undefined {
  switch (edit.type) {
    case 'MoveElement':
    case 'ResizeElement':
    case 'SetVisibility':
      return edit.layout ?? 'landscape';
    case 'AdjustEffect':
      return edit.opacity === undefined ? undefined : (edit.layout ?? 'landscape');
    default:
      return undefined;
  }
}

// Only commands with disjoint effects may cross an intervening edit.
// Check each intervening command, even when later edits cancelled it out.
export function independent(scene: BuiltScene, a: Change, b: Change) {
  const structural = (edit: Edit) => edit.type === 'SetLock' || edit.type === 'ReorderElement' || edit.type === 'SwapSplit'
    || edit.type === 'SetProp' || edit.type === 'SetPieceEffects';
  if (structural(a.edit) || structural(b.edit)) return false;

  const isPortraitEdit = (edit: Edit) => edit.type === 'SetPortraitLayout' || edit.type === 'RemovePortraitLayout';
  const isLookEdit = (edit: Edit) => edit.type === 'SetLook' || edit.type === 'RemoveLook';
  const isSymbolEdit = (edit: Edit) => edit.type === 'SetSymbols' || edit.type === 'SetSymbolPicture';
  const isWindowEdit = (edit: Edit) => edit.type === 'SetReelWindows' || edit.type === 'SetGridOpening';
  const lookIdOf = (edit: Edit) => edit.type === 'SetLook' ? edit.look.id : edit.type === 'RemoveLook' ? edit.lookId : undefined;
  const binding = (edit: Edit) => edit.type === 'SelectVariant' || edit.type === 'SetPivot';
  const parents = new Map<string, string>();
  const casters = new Map<string, string>();
  for (const e of scene.hierarchy.elements) {
    if ('children' in e) for (const child of e.children) parents.set(child, e.id);
    if ('castBy' in e && e.castBy) casters.set(e.id, e.castBy);
  }
  const props = new Set(scene.hierarchy.elements.filter(e => e.kind === 'prop').map(e => e.id));
  for (const e of scene.hierarchy.elements) {
    if (isLamp(e)) {
      const parent = parents.get(e.id);
      if (parent) casters.set(e.id, parent);
      continue;
    }
    if ((e.kind !== 'shadow' && e.kind !== 'glow') || !('variantId' in e)) continue;
    const parent = parents.get(e.id);
    if (parent && props.has(parent)) casters.set(e.id, parent);
  }
  function ancestor(id: string, child: string) {
    for (let p = parents.get(child); p; p = parents.get(p)) if (p === id) return true;
    return false;
  }
  function related(id: string, other: string) {
    return [...casters].some(([effect, caster]) => (effect === id || ancestor(id, effect))
      && (caster === other || ancestor(other, caster)));
  }
  const lights = scene.hierarchy.elements.filter(e => e.kind === 'light');
  const lightingTargets = ({ edit, target }: Change) => {
    if (edit.type === 'SetLightShadows') return edit.pieces.map(p => p.id);
    if (edit.type === 'SetSceneLight') return [target, ...lights.filter(e => lightKindOf(e) === edit.lightKind).map(e => e.id),
      ...(edit.light?.parent ? [edit.light.parent] : []), ...(edit.carrier ? [edit.carrier.id] : [])];
    if (edit.type === 'SetPiecePictures') return edit.pictures.map(p => p.id);
    if (edit.type === 'SetLook' || edit.type === 'RemoveLook') {
      const look = edit.type === 'SetLook' ? edit.look : undefined;
      const prior = scene.looks?.find(l => l.id === lookIdOf(edit));
      return [target, ...lights.filter(e => isSun(e) ? look?.sun || prior?.sun : look?.light || prior?.light).map(e => e.id)];
    }
    return [target];
  };
  if (a.edit.type === 'SetSceneNight' || b.edit.type === 'SetSceneNight') {
    return a.edit.type !== b.edit.type;
  }
  if (a.edit.type === 'SetSceneLight' || b.edit.type === 'SetSceneLight'
    || a.edit.type === 'SetLightShadows' || b.edit.type === 'SetLightShadows'
    || a.edit.type === 'SetSceneGround' || b.edit.type === 'SetSceneGround') {
    if (a.edit.type === 'SetSceneLight' && b.edit.type === 'SetSceneLight'
      && (a.edit.lightKind === b.edit.lightKind || structuralLight(scene, a) || structuralLight(scene, b))) return false;
    if (isPortraitEdit(a.edit) || isPortraitEdit(b.edit)) return false;
    if ((a.edit.type === 'SetSceneLight' && isLookEdit(b.edit)) || (b.edit.type === 'SetSceneLight' && isLookEdit(a.edit))) return false;
    if ((a.edit.type === 'SetLightShadows' && isLookEdit(b.edit)) || (b.edit.type === 'SetLightShadows' && isLookEdit(a.edit))) return false;
    if (a.edit.type === 'SetSceneGround' && b.edit.type === 'SetSceneGround') return a.edit.layout !== b.edit.layout;
    return !lightingTargets(a).some(x => lightingTargets(b).some(y =>
      x === y || ancestor(x, y) || ancestor(y, x) || related(x, y) || related(y, x)));
  }
  if (a.edit.type === 'SetPiecePictures' || b.edit.type === 'SetPiecePictures') {
    if (isPortraitEdit(a.edit) || isPortraitEdit(b.edit) || isLookEdit(a.edit) || isLookEdit(b.edit)) return false;
    const targets = (c: Change) => c.edit.type === 'SetPiecePictures' ? c.edit.pictures.map(p => p.id) : [c.target];
    return !targets(a).some(x => targets(b).some(y => x === y
      || related(x, y) || related(y, x) || ancestor(x, y) || ancestor(y, x)));
  }
  if (related(a.target, b.target) || related(b.target, a.target)) return false;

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
    if (layoutA && layoutA === layoutB && (isWholeGameEdit(a.edit) || isWholeGameEdit(b.edit))) return false;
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

function stagePieces(from: BuiltScene, target: BuiltScene) {
  let current = from;
  const changes: Change[] = [];
  // Stage added/removed pieces before the layout and look edits. Those edits
  // can then address exactly the elements present in the restored tree.
  const stagePiece = (id: string, edit: Edit) => {
    const withoutLocks = structuredClone(current);
    for (const e of withoutLocks.hierarchy.elements) delete e.lock;
    const next = applyEdit(withoutLocks, { target: id, edit, commandId: 'cmp', expectedRevision: current.revisionId },
      { actor: 'artist', revisionId: 'cmp-' + edit.type }).scene;
    next.revisionId = current.revisionId;
    const locks = new Map(current.hierarchy.elements.map(e => [e.id, e.lock]));
    for (const e of next.hierarchy.elements) {
      const lock = locks.get(e.id);
      if (lock !== undefined) e.lock = lock;
    }
    current = next;
    changes.push({ target: id, edit });
  };
  for (const e of from.hierarchy.elements) {
    if (e.kind === 'prop' && !target.hierarchy.elements.some(n => n.id === e.id)) {
      stagePiece(e.id, { type: 'SetProp', nodes: null });
    }
  }
  for (const e of target.hierarchy.elements) {
    if (e.kind !== 'prop' || current.hierarchy.elements.some(n => n.id === e.id)) continue;
    const nodes = propSnapshot(target, e.id);
    const assets = new Set(nodes.flatMap(n => 'variantId' in n.element ? [n.element.assetId] : []));
    const present = new Set([...current.hierarchy.elements.map(n => n.id), ...nodes.map(n => n.element.id)]);
    for (const node of nodes) {
      node.element = { ...node.element };
      delete node.element.lock;
      const group = target.hierarchy.elements.find(n => n.id === node.parent);
      const order = group && 'children' in group ? group.children : target.hierarchy.roots;
      node.index = order.slice(0, node.index).filter(id => present.has(id)).length;
      if (!current.layouts.portrait) {
        delete node.portrait;
        delete node.portraitPicture;
      } else {
        node.portrait ??= node.landscape;
      }
      if (node.looks) {
        node.looks = node.looks.filter(l => current.looks?.some(look => look.id === l.lookId));
        if (!current.layouts.portrait) for (const look of node.looks) delete look.portraitPicture;
      }
    }
    stagePiece(e.id, { type: 'SetProp', nodes, variants: target.variants.filter(v => assets.has(v.assetId)) });
  }

  const effectShape = (scene: BuiltScene, id: string) => snapshotNodes(scene, ownEffects(scene, id).map(e => e.id))
    .map(({ element, parent, landscape, portrait }) => ({
      id: element.id, name: element.name, kind: element.kind, parent, landscape,
      ...(current.layouts.portrait && target.layouts.portrait && { portrait }),
      tint: 'tint' in element ? element.tint : undefined,
      castBy: 'castBy' in element ? element.castBy : undefined,
      assetId: 'assetId' in element ? element.assetId : undefined,
    }));
  const effects: Extract<Edit, { type: 'SetPieceEffects' }>['pieces'] = [];
  for (const caster of target.hierarchy.elements) {
    if (!current.hierarchy.elements.some(e => e.id === caster.id)
      || sameJson(effectShape(current, caster.id), effectShape(target, caster.id))) continue;
    const nodes = snapshotNodes(target, ownEffects(target, caster.id).map(e => e.id));
    for (const node of nodes) {
      node.element = { ...node.element };
      delete node.element.lock;
      if (!current.layouts.portrait) {
        delete node.portrait;
        delete node.portraitPicture;
      } else node.portrait ??= node.landscape;
      if (node.looks) {
        node.looks = node.looks.filter(l => current.looks?.some(look => look.id === l.lookId));
        if (!current.layouts.portrait) for (const look of node.looks) delete look.portraitPicture;
      }
    }
    effects.push({ caster: caster.id, nodes });
  }
  if (effects.length) {
    const ids = new Set(effects.flatMap(p => p.nodes.map(n => n.element.id)));
    const leaving = new Set(effects.flatMap(p => ownEffects(current, p.caster).map(e => e.id)));
    const present = new Set([...current.hierarchy.elements.filter(e => !leaving.has(e.id)).map(e => e.id), ...ids]);
    for (const { nodes } of effects) {
      for (const node of nodes) {
        const group = target.hierarchy.elements.find(e => e.id === node.parent);
        const order = group && 'children' in group ? group.children : target.hierarchy.roots;
        node.index = order.slice(0, node.index).filter(id => present.has(id)).length;
      }
    }
    const assets = pieceArtworkAssets(effects.flatMap(p => p.nodes.map(n => n.element)));
    stagePiece(effects[0]!.caster, {
      type: 'SetPieceEffects', pieces: effects, variants: target.variants.filter(v => assets.has(v.assetId)),
    });
  }

  const oldElements = new Map(current.hierarchy.elements.map(e => [e.id, e]));
  const needsSet = target.hierarchy.elements.filter(e => {
    if (!('variantId' in e) || e.kind === 'overlay') return false;
    const old = oldElements.get(e.id);
    return old && 'variantId' in old && old.variantId !== e.variantId
      && (!canChangePicture(current, e.id) || !current.variants.some(v => v.id === e.variantId));
  });
  if (needsSet.length) {
    const ids = new Set(needsSet.map(e => e.id));
    for (const e of needsSet) {
      for (const effect of castEffects(current, e.id)) ids.add(effect.id);
      if (e.kind === 'prop') for (const id of e.children) {
        const child = oldElements.get(id);
        if (child && 'tint' in child && 'variantId' in child) ids.add(id);
      }
    }
    const assets = new Set<string>();
    const pictures = [...ids].map(id => {
      const element = target.hierarchy.elements.find(e => e.id === id);
      if (!element || !('variantId' in element)) incompatible();
      assets.add(element.assetId);
      const observed = readPicture(current, { id, variantId: element.variantId });
      const picture = readPicture(target, { id, variantId: element.variantId, looks: observed.looks });
      for (const entry of observed.looks ?? []) {
        if (!target.looks?.some(l => l.id === entry.lookId)) {
          (picture.looks ??= []).push({ lookId: entry.lookId, picture: null, portraitPicture: null });
        }
      }
      picture.looks = picture.looks?.filter(l => current.looks?.some(look => look.id === l.lookId))
        .map(l => current.layouts.portrait ? l : { ...l, portraitPicture: null });
      if (!current.layouts.portrait) picture.portraitPicture = null;
      return picture;
    });
    stagePiece(needsSet[0]!.id, {
      type: 'SetPiecePictures', pictures, variants: target.variants.filter(v => assets.has(v.assetId)),
    });
  }
  return { scene: current, changes };
}

export function checkLightRestore(from: BuiltScene, target: BuiltScene, equal: (a: unknown, b: unknown) => boolean) {
  if (!equal(from.layouts.landscape.ground, target.layouts.landscape.ground)
    || !equal(from.layouts.portrait?.ground, target.layouts.portrait?.ground)) {
    throw new SceneConflict('Cannot restore different ground');
  }
  if (!equal(from.night, target.night)) {
    throw new SceneConflict('Cannot restore different night');
  }
  const oldElements = new Map(from.hierarchy.elements.map(e => [e.id, e]));
  const newElements = new Map(target.hierarchy.elements.map(e => [e.id, e]));
  for (const id of new Set([...oldElements.keys(), ...newElements.keys()])) {
    const old = oldElements.get(id);
    const next = newElements.get(id);
    const dimensions = (e: typeof old) => e && isLamp(e) ? [e.reach, e.height] : undefined;
    const angles = (e: typeof old) => e && isSun(e) ? e.sun : undefined;
    const lit = (e: typeof old) => e?.kind === 'prop' || e?.kind === 'frame' ? e.lit : undefined;
    if (!equal(angles(old), angles(next))) {
      throw new SceneConflict(`Cannot restore different direction or rise on sun ${id}`);
    }
    if (!equal(dimensions(old), dimensions(next))) {
      throw new SceneConflict(`Cannot restore different reach or height on light ${id}`);
    }
    if (!equal(lit(old), lit(next))) throw new SceneConflict(`Cannot restore different lit setting on ${id}`);
  }
  const oldLooks = new Map((from.looks ?? []).map(l => [l.id, l.light]));
  const newLooks = new Map((target.looks ?? []).map(l => [l.id, l.light]));
  for (const id of new Set([...oldLooks.keys(), ...newLooks.keys()])) {
    if (!equal(oldLooks.get(id), newLooks.get(id))) throw new SceneConflict(`Cannot restore different light in look ${id}`);
  }
  const oldSun = new Map((from.looks ?? []).map(l => [l.id, l.sun]));
  const newSun = new Map((target.looks ?? []).map(l => [l.id, l.sun]));
  for (const id of new Set([...oldSun.keys(), ...newSun.keys()])) {
    if (!equal(oldSun.get(id), newSun.get(id))) throw new SceneConflict(`Cannot restore different sun in look ${id}`);
  }
}

// Comparison and restore preserve the artist's current locks. Only an
// explicit SetLock command can change them. applyEdit checks each edit.
export function changesBetween(from: BuiltScene, target: BuiltScene, equal: (a: unknown, b: unknown) => boolean,
  allowPieceEdits = false, allowLighting = false): Change[] {
  if (target.grid.opening.width < target.grid.columns || target.grid.opening.height < target.grid.rows) {
    throw new SceneConflict('Grid opening must have room for every column and row');
  }
  if (!target.layouts.portrait && target.looks?.some(l => Object.keys(l.portraitPictures ?? {}).length)) {
    throw new SceneConflict('Look pictures need a portrait layout');
  }
  if (!allowLighting) checkLightRestore(from, target, equal);
  let lightBase = from;
  const prep: Change[] = [];
  const stageLight = (change: Change) => {
    const copy = structuredClone(lightBase);
    for (const node of copy.hierarchy.elements) delete node.lock;
    const next = applyEdit(copy, { ...change, commandId: 'stage-light', expectedRevision: copy.revisionId },
      { actor: 'artist', revisionId: 'stage-light-' + prep.length }).scene;
    const oldLocks = new Map(lightBase.hierarchy.elements.map(e => [e.id, e.lock]));
    for (const node of next.hierarchy.elements) {
      const lock = oldLocks.get(node.id);
      if (lock) node.lock = lock;
    }
    lightBase = next;
    prep.push(change);
  };
  const bgId = from.hierarchy.elements.find(e => e.kind === 'background')!.id;
  if (allowLighting) {
    for (const node of from.hierarchy.elements) {
      const lightKind = lightKindOf(node);
      if (!lightKind) continue;
      const targetNode = target.hierarchy.elements.find(e => e.id === node.id);
      const targetParent = targetNode ? target.hierarchy.elements.find(e => 'children' in e && e.children.includes(node.id)) : undefined;
      const missingTargetCarrier = targetParent?.kind === 'prop' && !from.hierarchy.elements.some(e => e.id === targetParent.id);
      if (lightKindOf(targetNode) !== lightKind || missingTargetCarrier) {
        stageLight({ target: node.id, edit: { type: 'SetSceneLight', lightKind, light: null } });
      }
    }
    const ground = from.layouts.portrait?.ground;
    const portrait = target.layouts.portrait;
    if (ground && (!portrait || ground.top > portrait.size.height)) {
      stageLight({ target: bgId, edit: { type: 'SetSceneGround', layout: 'portrait', ground: null } });
    }
  }
  if (allowLighting && lightBase.grid.maskId !== target.grid.maskId && lightBase.night !== undefined) {
    stageLight({ target: bgId, edit: { type: 'SetSceneNight', night: null } });
  }
  const splitTarget = allowLighting && target.night !== undefined
    ? (() => {
        const copy = structuredClone(target);
        delete copy.night;
        return copy;
      })()
    : target;
  const swap = splitChange(lightBase, splitTarget);
  const base = swap?.scene ?? lightBase;
  const staged = allowPieceEdits ? stagePieces(base, target) : { scene: base, changes: [] };
  lightBase = staged.scene;
  prep.push(...(swap ? [swap.change] : []), ...staged.changes);
  if (allowLighting) {
    for (const node of target.hierarchy.elements) {
      const lightKind = lightKindOf(node);
      if (!lightKind) continue;
      const initialSaved = readSceneLight(lightBase, node.id);
      const wanted = readSceneLight(target, node.id)!;
      if (wanted.parent && lightBase.hierarchy.elements.some(e => e.id === wanted.parent && e.kind === 'prop' && e.lit)) {
        stageLight({ target: wanted.parent, edit: { type: 'SetLightShadows', pieces: [{ id: wanted.parent, amount: null }] } });
      }
      if (initialSaved && lightKind === 'lamp' && initialSaved.parent !== wanted.parent) {
        const reparent = tieSceneLight(lightBase, node.id, wanted.parent, { allowGroup: true });
        stageLight({ target: node.id, edit: reparent.ok ? reparent.edit : { type: 'SetSceneLight', lightKind, light: null } });
      }
      const saved = readSceneLight(lightBase, node.id);
      const sameParent = saved && saved.parent === wanted.parent;
      const rotationChanged = Boolean(sameParent && (saved.landscape.rotation !== wanted.landscape.rotation
        || (lightBase.layouts.portrait && saved.portrait?.rotation !== wanted.portrait?.rotation)));
      const portrait = lightBase.layouts.portrait
        && (sameParent && !rotationChanged && saved.portrait || wanted.portrait || wanted.landscape);
      const element = { ...wanted.element };
      if (saved?.element.lock) element.lock = saved.element.lock;
      else delete element.lock;
      const adjusted = { element, landscape: sameParent && !rotationChanged ? saved.landscape : wanted.landscape,
        ...(portrait && { portrait }), ...(wanted.parent && { parent: wanted.parent }),
        ...(sameParent && { index: saved.index }), ...(saved?.looks && { looks: saved.looks }) };
      if (!equal(saved, adjusted)) {
        stageLight({ target: node.id, edit: { type: 'SetSceneLight', lightKind, light: adjusted } });
      }
    }
  }
  const current = lightBase;
  const changes = prep;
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

  const targetSymbolsById = new Map((target.symbols ?? []).map(s => [s.id, s]));
  const currentSymbolsById = new Map((current.symbols ?? []).map(s => [s.id, s]));

  // Phase 1: remove portrait/looks that target drops or that block a SelectVariant or symbol removal.
  const oldP = current.layouts.portrait;
  const newP = target.layouts.portrait && { ...target.layouts.portrait };
  if (allowLighting && newP) {
    if (oldP?.ground) newP.ground = oldP.ground;
    else delete newP.ground;
  }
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
        x: 0, y: 0,
        width: Math.max(unblocked.grid.columns, target.grid.columns),
        height: Math.max(unblocked.grid.rows, target.grid.rows),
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
    if ('tint' in old && 'tint' in next && old.tint !== next.tint) {
      add({ type: 'AdjustEffect', tint: next.tint });
    }
    if (('tint' in old && 'tint' in next) || (isSun(old) && isSun(next))) {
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
      && equal(currentP.pictures, newP.pictures) && currentP.rowScale === newP.rowScale
      && target.hierarchy.elements.every(next => {
        const a = currentP.placements[next.id]!;
        const b = newP.placements[next.id]!;
        return a.rotation === b.rotation && (a.opacity === b.opacity || 'tint' in next || isSun(next));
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
  if (allowLighting) {
    if (!equal(current.night, target.night)) {
      changes.push({ target: bgId, edit: { type: 'SetSceneNight', night: target.night ?? null } });
    }
    for (const layout of ['landscape', 'portrait'] as const) {
      const old = current.layouts[layout]?.ground;
      const next = target.layouts[layout];
      if (next && !equal(old, next.ground)) {
        changes.push({ target: bgId, edit: { type: 'SetSceneGround', layout, ground: next.ground ?? null } });
      }
    }
    for (const next of target.hierarchy.elements) {
      if (next.kind !== 'prop' && next.kind !== 'frame') continue;
      const old = elements.get(next.id);
      if ((old?.kind === 'prop' || old?.kind === 'frame') && !equal(old.lit, next.lit)) {
        changes.push({ target: next.id, edit: { type: 'SetLightShadows', pieces: [{
          id: next.id, amount: next.lit?.amount ?? null, ...(next.kind === 'frame' && next.lit && { feet: next.lit.feet }),
        }] } });
      }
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
export function restorable(current: BuiltScene, target: BuiltScene, equal: (a: unknown, b: unknown) => boolean,
  allowPieceEdits = false, allowLighting = false) {
  try {
    const changes = changesBetween(current, target, equal, allowPieceEdits, allowLighting);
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
  commandId: string, nextRevision: () => string, allowPieceEdits = false, allowLighting = false) {
  const changes = changesBetween(current, target, equal, allowPieceEdits, allowLighting);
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
