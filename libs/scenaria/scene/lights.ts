import { isLamp, isSun } from '@slotbench/scene';
import { z } from 'zod';
import { Element, Id, Layout, Look, Placement, Point, type BuiltScene } from '../contracts/index.ts';
import { SceneConflict } from './conflict.ts';

const lightState = z.strictObject({
  element: Element, parent: Id.optional(), index: z.int().nonnegative().optional(),
  landscape: Placement, portrait: Placement.optional(),
  looks: z.array(z.strictObject({ id: Id, light: Look.shape.light, sun: Look.shape.sun })).optional(),
});
export const SetSceneLight = z.strictObject({
  type: z.literal('SetSceneLight'), lightKind: z.enum(['lamp', 'sun']), light: lightState.nullable(),
});
export type SetSceneLight = z.infer<typeof SetSceneLight>;
export const SetLightShadows = z.strictObject({
  type: z.literal('SetLightShadows'),
  pieces: z.array(z.strictObject({
    id: Id, amount: z.number().min(0).max(1).nullable(), feet: z.record(Id, Point).optional(),
  })).min(1),
});
export type SetLightShadows = z.infer<typeof SetLightShadows>;
export const SetSceneGround = z.strictObject({
  type: z.literal('SetSceneGround'), layout: z.enum(['landscape', 'portrait']),
  ground: Layout.shape.ground.unwrap().nullable(),
});

export function lightKindOf(element: Element | undefined) {
  return !element ? undefined : isLamp(element) ? 'lamp' : isSun(element) ? 'sun' : undefined;
}

export function readSceneLight(scene: BuiltScene, id: string): SetSceneLight['light'] {
  const element = scene.hierarchy.elements.find(e => e.id === id && e.kind === 'light');
  if (!element) return null;
  const parent = scene.hierarchy.elements.find(e => 'children' in e && e.children.includes(id));
  const siblings = parent && 'children' in parent ? parent.children : scene.hierarchy.roots;
  const portrait = scene.layouts.portrait?.placements[id];
  const looks: NonNullable<z.infer<typeof lightState>['looks']> = [];
  for (const look of scene.looks ?? []) {
    if (isLamp(element) && look.light) looks.push({ id: look.id, light: look.light });
    if (isSun(element) && look.sun) looks.push({ id: look.id, sun: look.sun });
  }
  return { element, ...(parent && { parent: parent.id }), index: siblings.indexOf(id),
    landscape: scene.layouts.landscape.placements[id]!, ...(portrait && { portrait }),
    ...(looks.length && { looks: looks.sort((a, b) => a.id.localeCompare(b.id)) }) };
}

export function writeSceneLight(scene: BuiltScene, id: string, edit: SetSceneLight) {
  const { light, lightKind } = edit;
  const elements = scene.hierarchy.elements;
  const old = readSceneLight(scene, id);
  const duplicate = elements.find(e => e.id !== id && lightKindOf(e) === lightKind);
  if (duplicate) throw new SceneConflict(`Scene already has a ${lightKind}: ${duplicate.name}`);
  if (old && lightKindOf(old.element) !== lightKind) throw new SceneConflict(`Wrong kind for ${id}`);
  if (!light && !old) throw new SceneConflict(`Missing ${lightKind} ${id}`);
  if (light && (light.element.id !== id || lightKindOf(light.element) !== lightKind
    || (!old && elements.some(e => e.id === id)))) throw new SceneConflict(`Invalid ${lightKind} ${id}`);

  const parent = (key?: string) => elements.find(e => e.id === key);
  const carrier = parent(light?.parent);
  if (light?.parent && carrier?.kind !== 'group' && (carrier?.kind !== 'prop' || lightKind !== 'lamp')) {
    throw new SceneConflict(`Invalid parent for ${lightKind} ${id}`);
  }
  if (carrier?.kind === 'prop' && carrier.lit) throw new SceneConflict(`Lamp cannot belong to lit piece ${carrier.name}`);
  if (light && Boolean(light.portrait) !== Boolean(scene.layouts.portrait)) {
    throw new SceneConflict(`Missing or unexpected portrait placement on ${id}`);
  }
  const siblings = (key?: string) => {
    const node = parent(key);
    return node && 'children' in node ? node.children : scene.hierarchy.roots;
  };
  if (old) siblings(old.parent).splice(old.index!, 1);
  if (light) {
    const next = siblings(light.parent);
    const index = light.index ?? (old && old.parent === light.parent ? old.index : undefined) ?? next.length;
    if (index > next.length) throw new SceneConflict(`Draw position changed on ${id}`);
    next.splice(index, 0, id);
    const stored = { ...light.element };
    if (old?.element.lock) stored.lock = old.element.lock;
    else if (old) delete stored.lock;
    if (old) elements[elements.findIndex(e => e.id === id)] = stored;
    else elements.push(stored);
    scene.layouts.landscape.placements[id] = light.landscape;
    if (light.portrait) scene.layouts.portrait!.placements[id] = light.portrait;
  } else {
    elements.splice(elements.findIndex(e => e.id === id), 1);
    delete scene.layouts.landscape.placements[id];
    if (scene.layouts.portrait) delete scene.layouts.portrait.placements[id];
  }
  const byLook = new Map((light?.looks ?? []).map(entry => [entry.id, entry]));
  if (byLook.size !== (light?.looks?.length ?? 0)) throw new SceneConflict(`Repeated look on ${id}`);
  for (const look of scene.looks ?? []) {
    const entry = byLook.get(look.id);
    if (lightKind === 'lamp') {
      if (entry?.sun) throw new SceneConflict(`Sun setting on lamp ${id}`);
      if (entry?.light) look.light = entry.light;
      else delete look.light;
    } else {
      if (entry?.light) throw new SceneConflict(`Lamp setting on sun ${id}`);
      if (entry?.sun) look.sun = entry.sun;
      else delete look.sun;
    }
    byLook.delete(look.id);
  }
  if (byLook.size) throw new SceneConflict(`Missing look on ${id}`);
}

export function readLightShadows(scene: BuiltScene, edit: SetLightShadows): SetLightShadows {
  const seen = new Set<string>();
  return { type: edit.type, pieces: edit.pieces.map(({ id }) => {
    const element = scene.hierarchy.elements.find(e => e.id === id);
    if (seen.has(id)) throw new SceneConflict(`Repeated shadow choice on ${id}`);
    seen.add(id);
    if (element?.kind !== 'prop' && element?.kind !== 'frame') {
      throw new SceneConflict(`Expected a prop or frame for shadow choice on ${id}`);
    }
    return { id, amount: element.lit?.amount ?? null,
      ...(element.kind === 'frame' && element.lit && { feet: element.lit.feet }) };
  }) };
}

export function writeLightShadows(scene: BuiltScene, edit: SetLightShadows) {
  for (const { id, amount, feet } of edit.pieces) {
    const element = scene.hierarchy.elements.find(e => e.id === id);
    if (element?.kind === 'prop') {
      if (feet) throw new SceneConflict(`Only frames have shadow feet: ${id}`);
      if (amount === null) delete element.lit;
      else {
        if (element.children.some(child => lightKindOf(scene.hierarchy.elements.find(e => e.id === child)) === 'lamp')) {
          throw new SceneConflict(`Piece carries a lamp: ${element.name}`);
        }
        element.lit = { amount };
      }
    } else if (element?.kind === 'frame') {
      if (amount === null) delete element.lit;
      else element.lit = { amount, feet: feet ?? element.lit?.feet ?? {} };
    }
  }
}
