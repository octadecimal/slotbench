import { drawScene, isLamp, isSun, pixelAt } from '@slotbench/scene';
import { z } from 'zod';
import { Element, Id, Layout, Look, Placement, Point, SceneNight, type BuiltScene } from '../contracts/index.ts';
import { SceneConflict } from './conflict.ts';

const lightState = z.strictObject({
  element: Element, parent: Id.optional(), index: z.int().nonnegative().optional(),
  landscape: Placement, portrait: Placement.optional(),
  looks: z.array(z.strictObject({ id: Id, light: Look.shape.light, sun: Look.shape.sun })).optional(),
});
export const SetSceneLight = z.strictObject({
  type: z.literal('SetSceneLight'), lightKind: z.enum(['lamp', 'sun']), light: lightState.nullable(),
  carrier: z.strictObject({
    id: Id,
    amount: z.number().min(0).max(1).nullable().optional(),
    position: Point.optional(),
    layout: z.enum(['landscape', 'portrait']).optional(),
  }).optional(),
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
export const SetSceneNight = z.strictObject({
  type: z.literal('SetSceneNight'),
  night: SceneNight.nullable(),
});
export type SetSceneNight = z.infer<typeof SetSceneNight>;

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
  if (edit.carrier) {
    if (lightKind !== 'lamp') throw new SceneConflict(`Only a lamp can carry a piece shadow choice`);
    const targetCarrier = parent(edit.carrier.id);
    if (targetCarrier?.kind !== 'prop') throw new SceneConflict(`Expected a prop for lamp carrier ${edit.carrier.id}`);
    const oldParent = old?.parent;
    const newParent = light?.parent;
    const hasAmount = edit.carrier.amount !== undefined;
    const hasPosition = edit.carrier.position !== undefined;
    if (!hasAmount && !hasPosition) {
      throw new SceneConflict(`Lamp carrier update requires amount or position on ${edit.carrier.id}`);
    }
    if (edit.carrier.amount !== undefined) {
      const isForwardTie = Boolean(light && newParent === edit.carrier.id && oldParent !== newParent && edit.carrier.amount === null);
      const isInverseUntie = Boolean(old && oldParent === edit.carrier.id && newParent !== oldParent);
      if (!isForwardTie && !isInverseUntie) {
        throw new SceneConflict(`Lamp carrier choice requires tying or untying ${edit.carrier.id}`);
      }
      if (edit.carrier.amount === null) delete targetCarrier.lit;
      else targetCarrier.lit = { amount: edit.carrier.amount };
    }
    if (edit.carrier.position !== undefined) {
      if (!old || !light || oldParent !== edit.carrier.id || newParent !== edit.carrier.id) {
        throw new SceneConflict(`Lamp carrier move requires ${edit.carrier.id} to carry ${id}`);
      }
      const layoutName = edit.carrier.layout ?? 'landscape';
      const targetLayout = scene.layouts[layoutName];
      const placement = targetLayout?.placements[edit.carrier.id];
      if (!placement) throw new SceneConflict(`Missing ${layoutName} placement for ${edit.carrier.id}`);
      placement.position = edit.carrier.position;
    }
  }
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

export function tieSceneLight(
  scene: BuiltScene,
  lampId: string,
  nextParentId: string | undefined,
  options?: { allowGroup?: boolean },
): { ok: true; edit: SetSceneLight } | { ok: false; reason: string } {
  const lamp = scene.hierarchy.elements.find(e => e.id === lampId);
  if (!lamp || !isLamp(lamp)) return { ok: false, reason: 'Only a lamp can be tied to a piece.' };
  const saved = readSceneLight(scene, lampId);
  if (!saved) return { ok: false, reason: 'Missing lamp.' };
  const nextParent = nextParentId ? scene.hierarchy.elements.find(e => e.id === nextParentId) : undefined;
  const validParent = nextParent?.kind === 'prop' || (options?.allowGroup && nextParent?.kind === 'group');
  if (nextParentId && !validParent) {
    return { ok: false, reason: 'Choose a prop to carry the lamp.' };
  }
  const nextName = nextParent?.name ?? 'That piece';

  const computeLayout = (layoutKey: 'landscape' | 'portrait') => {
    const layout = scene.layouts[layoutKey]!;
    const { nodes } = drawScene(scene, 0, { lighting: false, layout: layoutKey });
    const oldNode = nodes.get(lampId)!;
    const rootNode = {
      world: { a: 1, b: 0, c: 0, d: 1, tx: layout.safeArea.x, ty: layout.safeArea.y },
      opacity: 1,
      visible: true,
    };
    const oldParentNode = saved.parent ? nodes.get(saved.parent)! : rootNode;
    const newParentNode = nextParentId ? nodes.get(nextParentId)! : rootNode;
    if (oldNode.visible && !newParentNode.visible) {
      return { ok: false as const, reason: `${nextName} is hidden in ${layoutKey} while the lamp shows.` };
    }
    const m = newParentNode.world;
    const det = m.a * m.d - m.b * m.c;
    const parentScale = (Math.hypot(m.a, m.b) + Math.hypot(m.c, m.d)) / 2;
    if (!det || !Number.isFinite(det) || parentScale <= 0) {
      return { ok: false as const, reason: `${nextName} has zero scale in ${layoutKey}.` };
    }
    const oldScale = (Math.hypot(oldNode.world.a, oldNode.world.b) + Math.hypot(oldNode.world.c, oldNode.world.d)) / 2;
    const dx = oldNode.world.tx - m.tx;
    const dy = oldNode.world.ty - m.ty;
    const position = { x: (m.d * dx - m.c * dy) / det, y: (m.a * dy - m.b * dx) / det };
    const scale = oldScale / parentScale;
    const oldPlacement = saved[layoutKey]!;
    const oldStrength = oldParentNode.opacity * oldPlacement.opacity;
    let opacity = 0;
    if (oldStrength > 0) {
      if (newParentNode.opacity <= 0 || newParentNode.opacity < oldStrength - 1e-9) {
        return { ok: false as const, reason: `${nextName} is more transparent in ${layoutKey} than the lamp is strong.` };
      }
      opacity = Math.min(1, oldStrength / newParentNode.opacity);
    }
    return {
      ok: true as const,
      placement: { position, rotation: 0, scaleX: scale, scaleY: scale, opacity, visible: oldNode.visible },
      oldParentOpacity: oldParentNode.opacity,
      newParentOpacity: newParentNode.opacity,
    };
  };

  const land = computeLayout('landscape');
  if (!land.ok) return land;
  const port = scene.layouts.portrait ? computeLayout('portrait') : undefined;
  if (port && !port.ok) return port;

  let looks: SetSceneLight['light'] extends infer T ? T extends { looks?: infer L } ? L : never : never;
  if (saved.looks?.length) {
    const nextLooks: NonNullable<typeof looks> = [];
    for (const entry of saved.looks) {
      if (!entry.light || entry.light.strength === undefined) {
        nextLooks.push(entry);
        continue;
      }
      const s = entry.light.strength;
      let newStrength = 0;
      if (s > 0) {
        const oldLand = land.oldParentOpacity * s;
        if (oldLand > 0 && (land.newParentOpacity <= 0 || land.newParentOpacity < oldLand - 1e-9)) {
          return { ok: false, reason: `${nextName} is more transparent in a look than the lamp is strong.` };
        }
        const sLand = land.newParentOpacity > 0 ? oldLand / land.newParentOpacity : 0;
        if (port && port.ok) {
          if (Math.abs(land.oldParentOpacity - port.oldParentOpacity) > 1e-6) {
            return {
              ok: false,
              reason: 'A look sets one lamp strength for both layouts, and the previous piece has different opacity in landscape and portrait.',
            };
          }
          if (Math.abs(land.newParentOpacity - port.newParentOpacity) > 1e-6) {
            return {
              ok: false,
              reason: `A look sets one lamp strength for both layouts, and ${nextName} has different opacity in landscape and portrait.`,
            };
          }
          const oldPort = port.oldParentOpacity * s;
          if (oldPort > 0 && (port.newParentOpacity <= 0 || port.newParentOpacity < oldPort - 1e-9)) {
            return { ok: false, reason: `${nextName} is more transparent in portrait in a look than the lamp is strong.` };
          }
          const sPort = port.newParentOpacity > 0 ? oldPort / port.newParentOpacity : 0;
          if (Math.abs(sLand - sPort) > 1e-6) {
            return {
              ok: false,
              reason: `A look sets one lamp strength for both layouts, and ${nextName} has different opacity in landscape and portrait.`,
            };
          }
        }
        newStrength = Math.min(1, sLand);
      }
      nextLooks.push({ id: entry.id, light: { ...entry.light, strength: newStrength } });
    }
    looks = nextLooks;
  }

  const carrier = nextParent?.kind === 'prop' && nextParent.lit ? { id: nextParent.id, amount: null } : undefined;
  return {
    ok: true,
    edit: {
      type: 'SetSceneLight',
      lightKind: 'lamp',
      light: {
        element: lamp,
        ...(nextParentId && { parent: nextParentId }),
        landscape: land.placement,
        ...(port && port.ok && { portrait: port.placement }),
        ...(looks && { looks }),
      },
      ...(carrier && { carrier }),
    },
  };
}

export function flameOnProp(
  scene: BuiltScene,
  lampId: string,
  images: ReadonlyMap<string, Uint8Array>,
  layout: 'landscape' | 'portrait' = 'landscape',
): string | undefined {
  const { nodes, sprites } = drawScene(scene, 0, { lighting: false, layout });
  const flame = nodes.get(lampId)?.world;
  if (!flame) return undefined;
  const ownerByArtwork = new Map<string, string>();
  const elements = new Map(scene.hierarchy.elements.map(e => [e.id, e]));
  for (const el of scene.hierarchy.elements) {
    if (el.kind !== 'prop') continue;
    for (const childId of el.children) {
      if (elements.get(childId)?.kind === 'artwork') ownerByArtwork.set(childId, el.id);
    }
  }
  for (let i = sprites.length - 1; i >= 0; i--) {
    const sprite = sprites[i]!;
    if (sprite.kind !== 'artwork' || sprite.opacity <= 0 || !sprite.imageId) continue;
    const propId = ownerByArtwork.get(sprite.elementId);
    if (!propId) continue;
    const bytes = images.get(sprite.imageId);
    if (!bytes) continue;
    try {
      const { u, v } = pixelAt(sprite.transform)({ x: flame.tx, y: flame.ty });
      if (u < 0 || u >= sprite.size.width || v < 0 || v >= sprite.size.height) continue;
      if ((bytes[(v * sprite.size.width + u) * 4 + 3] ?? 0) > 0) return propId;
    } catch {
      // Singular transform cannot contain the flame.
    }
  }
  return undefined;
}
