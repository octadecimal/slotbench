import { isLamp } from '@slotbench/scene';
import { z } from 'zod';
import { Color, Element, Id, Placement, VariantRef, type BuiltScene, Look } from '../contracts/index.ts';
import { SceneConflict } from './conflict.ts';

const PictureLook = z.strictObject({
  lookId: Id,
  picture: Id.nullable().optional(),
  portraitPicture: Id.nullable().optional(),
});
const Picture = z.strictObject({
  id: Id,
  variantId: Id,
  portraitPicture: Id.nullable().optional(),
  looks: z.array(PictureLook).optional(),
});
type Picture = z.infer<typeof Picture>;

const PropNode = z.strictObject({
  element: Element,
  parent: Id.optional(),
  index: z.int().nonnegative(),
  landscape: Placement,
  portrait: Placement.optional(),
  portraitPicture: Id.optional(),
  looks: z.array(PictureLook.extend({ tint: Color.optional(), light: Look.shape.light })).optional(),
});
type PropNode = z.infer<typeof PropNode>;

export const SetPiecePictures = z.strictObject({
  type: z.literal('SetPiecePictures'),
  pictures: z.array(Picture).min(1),
  variants: z.array(VariantRef).optional(),
  dropVariants: z.array(Id).optional(),
});
export type SetPiecePictures = z.infer<typeof SetPiecePictures>;

export const SetProp = z.strictObject({
  type: z.literal('SetProp'),
  nodes: z.array(PropNode).min(1).nullable(),
  variants: z.array(VariantRef).optional(),
  dropVariants: z.array(Id).optional(),
});
export type SetProp = z.infer<typeof SetProp>;

export const SetPieceEffects = z.strictObject({
  type: z.literal('SetPieceEffects'),
  pieces: z.array(z.strictObject({ caster: Id, nodes: z.array(PropNode.extend({ looks: z.array(PictureLook).optional() })) })).min(1),
  variants: z.array(VariantRef).optional(),
  dropVariants: z.array(Id).optional(),
});
export type SetPieceEffects = z.infer<typeof SetPieceEffects>;

export function ownEffects(scene: BuiltScene, caster: string) {
  const piece = scene.hierarchy.elements.find(e => e.id === caster);
  return scene.hierarchy.elements.filter(e => (e.kind === 'shadow' || e.kind === 'glow') && 'variantId' in e
    && (piece?.kind === 'prop' && piece.children.includes(e.id) || 'castBy' in e && e.castBy === caster));
}

export function pieceArtworkAssets(elements: Iterable<Element>) {
  return new Set(Array.from(elements).flatMap(e => 'variantId' in e ? [e.assetId] : []));
}

export function checkPieceArtwork(assets: ReadonlySet<string>, variants?: VariantRef[]) {
  if (variants?.some(v => !assets.has(v.assetId))) throw new SceneConflict('Edit supplies artwork of another piece');
}

export function castEffects(scene: BuiltScene, caster: string) {
  return scene.hierarchy.elements.filter(e => 'castBy' in e && e.castBy === caster);
}

export function propMembers(scene: BuiltScene, id: string) {
  const prop = scene.hierarchy.elements.find(e => e.id === id && e.kind === 'prop');
  if (prop?.kind !== 'prop') return [];
  return [id, ...prop.children, ...castEffects(scene, id).map(e => e.id)];
}

export function pictureElement(scene: BuiltScene, id: string) {
  const node = scene.hierarchy.elements.find(e => e.id === id);
  if (!node || !('variantId' in node) || node.kind === 'overlay') {
    throw new SceneConflict('Expected a piece or effect picture on ' + id);
  }
  return node;
}

export function readPicture(scene: BuiltScene, { id, looks: editedLooks }: Picture): Picture {
  const { variantId } = pictureElement(scene, id);
  const looks = (scene.looks ?? []).map(look => ({
    lookId: look.id,
    picture: pictureEntry(look, 'pictures', id) ?? null,
    portraitPicture: pictureEntry(look, 'portraitPictures', id) ?? null,
  })).filter(l => l.picture !== null || l.portraitPicture !== null
    || editedLooks?.some(edit => edit.lookId === l.lookId)).sort((a, b) => a.lookId.localeCompare(b.lookId));
  return { id, variantId, portraitPicture: pictureEntry(scene.layouts.portrait, 'pictures', id) ?? null, looks };
}

type PictureKey = 'pictures' | 'portraitPictures' | 'tints';
type PictureEntries = Partial<Record<PictureKey, Record<string, string> | undefined>>;

export function pictureEntry(container: PictureEntries | undefined, key: PictureKey, id: string) {
  const entries = container?.[key];
  return entries && Object.hasOwn(entries, id) ? entries[id] : undefined;
}

function writeEntry(container: PictureEntries, key: PictureKey,
  id: string, value: string | null | undefined) {
  if (value === undefined) return;
  if (value !== null) {
    (container[key] ??= {})[id] = value;
  } else if (container[key] && Object.hasOwn(container[key], id)) {
    delete container[key][id];
    if (!Object.keys(container[key]).length) delete container[key];
  }
}

function writePortraitPicture(scene: BuiltScene, id: string, picture?: string | null) {
  if (scene.layouts.portrait) writeEntry(scene.layouts.portrait, 'pictures', id, picture);
  else if (picture != null) throw new SceneConflict('Portrait picture needs a portrait layout on ' + id);
}

function writeLookPictures(scene: BuiltScene, id: string, entry: z.infer<typeof PictureLook>) {
  const look = scene.looks?.find(l => l.id === entry.lookId);
  if (!look) throw new SceneConflict('Missing look ' + entry.lookId);
  if (entry.portraitPicture != null && !scene.layouts.portrait) {
    throw new SceneConflict('Look ' + look.id + ' needs a portrait layout for ' + id);
  }
  writeEntry(look, 'pictures', id, entry.picture);
  writeEntry(look, 'portraitPictures', id, entry.portraitPicture);
  return look;
}

function checkDistinct(ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new SceneConflict('Repeated piece or look in edit');
}

export function writePictures(scene: BuiltScene, target: string, edit: SetPiecePictures, restoring: boolean) {
  const ids = edit.pictures.map(p => p.id);
  checkDistinct(ids);
  if (!ids.includes(target)) throw new SceneConflict('Picture set must include ' + target);
  for (const picture of edit.pictures) {
    const { id } = picture;
    const node = pictureElement(scene, id);
    const effects = [...castEffects(scene, id), ...(node.kind === 'prop'
      ? scene.hierarchy.elements.filter(e => node.children.includes(e.id) && 'tint' in e && 'variantId' in e) : [])];
    for (const effect of effects) {
      if (!ids.includes(effect.id)) throw new SceneConflict('Picture set is missing ' + effect.id);
    }
    if (pictureEntry(scene.layouts.portrait, 'pictures', id) !== undefined && picture.portraitPicture === undefined) {
      throw new SceneConflict('Picture set is missing the portrait picture of ' + id);
    }
    const looks = picture.looks ?? [];
    checkDistinct(looks.map(l => l.lookId));
    for (const look of scene.looks ?? []) {
      const entry = looks.find(l => l.lookId === look.id);
      if ((pictureEntry(look, 'pictures', id) !== undefined && entry?.picture === undefined)
        || (pictureEntry(look, 'portraitPictures', id) !== undefined && entry?.portraitPicture === undefined)) {
        throw new SceneConflict('Picture set is missing look ' + look.id + ' on ' + id);
      }
    }
    node.variantId = picture.variantId;
    writePortraitPicture(scene, id, picture.portraitPicture);
    for (const entry of looks) writeLookPictures(scene, id, entry);
  }
  checkPieceArtwork(pieceArtworkAssets(ids.map(id => pictureElement(scene, id))), edit.variants);
  if (edit.dropVariants?.length) {
    if (!restoring) throw new SceneConflict('Removing variants requires a guarded picture set');
    const assets = new Set(edit.pictures.map(p => pictureElement(scene, p.id).assetId));
    const drop = new Set(edit.dropVariants);
    if (scene.variants.some(v => drop.has(v.id) && !assets.has(v.assetId))) {
      throw new SceneConflict('Picture set cannot remove artwork of another piece');
    }
    scene.variants = scene.variants.filter(v => !drop.has(v.id));
  }
}

export function parentOf(scene: BuiltScene, id: string) {
  return scene.hierarchy.elements.find(e => 'children' in e && e.children.includes(id));
}

function siblingsOf(scene: BuiltScene, parent?: string) {
  if (parent === undefined) return scene.hierarchy.roots;
  const node = scene.hierarchy.elements.find(e => e.id === parent);
  if (node && 'children' in node) return node.children;
  throw new SceneConflict('Missing group ' + parent);
}

export function propSnapshot(scene: BuiltScene, id: string): PropNode[] {
  return snapshotNodes(scene, propMembers(scene, id));
}

export function snapshotNodes(scene: BuiltScene, ids: string[]): PropNode[] {
  return ids.map(member => {
    const element = scene.hierarchy.elements.find(e => e.id === member)!;
    const parent = parentOf(scene, member)?.id;
    const landscape = scene.layouts.landscape.placements[member];
    if (!landscape) throw new SceneConflict('Missing landscape placement on ' + member);
    const portrait = scene.layouts.portrait?.placements[member];
    const portraitPicture = pictureEntry(scene.layouts.portrait, 'pictures', member);
    const looks = (scene.looks ?? []).flatMap((look: Look) => {
      const picture = pictureEntry(look, 'pictures', member);
      const upright = pictureEntry(look, 'portraitPictures', member);
      const tint = pictureEntry(look, 'tints', member);
      const light = isLamp(element) ? look.light : undefined;
      return picture === undefined && upright === undefined && tint === undefined && light === undefined ? [] : [{
        lookId: look.id,
        ...(picture !== undefined && { picture }),
        ...(upright !== undefined && { portraitPicture: upright }),
        ...(tint !== undefined && { tint }),
        ...(light !== undefined && { light }),
      }];
    }).sort((a, b) => a.lookId.localeCompare(b.lookId));
    return {
      element, ...(parent !== undefined && { parent }), index: siblingsOf(scene, parent).indexOf(member),
      landscape,
      ...(portrait !== undefined && { portrait }), ...(portraitPicture !== undefined && { portraitPicture }),
      ...(looks.length && { looks }),
    };
  }).sort((a, b) => a.element.id.localeCompare(b.element.id));
}

export function writeProp(scene: BuiltScene, id: string, edit: SetProp, guarded: boolean) {
  if (!edit.nodes) {
    const ids = new Set(propMembers(scene, id));
    if (!ids.size) throw new SceneConflict('Missing prop ' + id);
    if (edit.variants?.length) throw new SceneConflict('A removed prop cannot supply artwork');
    if (edit.dropVariants?.length) {
      if (!guarded) throw new SceneConflict('Removing variants requires a guarded prop edit');
      const assets = new Set(scene.hierarchy.elements.flatMap(e =>
        ids.has(e.id) && 'variantId' in e ? [e.assetId] : []));
      const drop = new Set(edit.dropVariants);
      if (scene.variants.some(v => drop.has(v.id) && !assets.has(v.assetId))) {
        throw new SceneConflict('A prop cannot remove artwork of another piece');
      }
      scene.variants = scene.variants.filter(v => !drop.has(v.id));
    }
    if (scene.hierarchy.elements.some(e => isLamp(e) && ids.has(e.id))) {
      for (const look of scene.looks ?? []) delete look.light;
    }
    removeNodes(scene, ids);
    return;
  }

  const prop = edit.nodes.find(n => n.element.id === id)?.element;
  if (prop?.kind !== 'prop') throw new SceneConflict('Expected a prop on ' + id);
  if (edit.dropVariants?.length) throw new SceneConflict('An added prop cannot remove artwork');
  checkPieceArtwork(pieceArtworkAssets(edit.nodes.map(n => n.element)), edit.variants);
  checkDistinct(edit.nodes.map(n => n.element.id));
  const existing = new Set(scene.hierarchy.elements.map(e => e.id));
  for (const { element, parent, index, landscape, portrait, portraitPicture, looks } of edit.nodes.toSorted((a, b) => a.index - b.index)) {
    const key = element.id;
    if (existing.has(key)) throw new SceneConflict('This piece already exists: ' + key);
    if (prop.children.includes(key)) {
      if (parent !== id || prop.children[index] !== key) throw new SceneConflict('Wrong prop parent or position on ' + key);
    } else {
      if (key !== id && (!('castBy' in element) || element.castBy !== id)) {
        throw new SceneConflict('Unrelated piece in prop: ' + key);
      }
      const siblings = siblingsOf(scene, parent);
      if (index > siblings.length) throw new SceneConflict('Invalid draw position on ' + key);
      siblings.splice(index, 0, key);
    }
    scene.hierarchy.elements.push(element);
    scene.layouts.landscape.placements[key] = landscape;
    if (scene.layouts.portrait && portrait) scene.layouts.portrait.placements[key] = portrait;
    else if (scene.layouts.portrait || portrait) throw new SceneConflict('Missing or unexpected portrait placement on ' + key);
    writePortraitPicture(scene, key, portraitPicture);
    checkDistinct((looks ?? []).map(l => l.lookId));
    for (const entry of looks ?? []) {
      const look = writeLookPictures(scene, key, entry);
      writeEntry(look, 'tints', key, entry.tint);
      if (entry.light) {
        if (!isLamp(element)) throw new SceneConflict('Look light must belong to a lamp: ' + key);
        look.light = entry.light;
      }
    }
  }
  for (const { element, parent, index } of edit.nodes) {
    if (siblingsOf(scene, parent)[index] !== element.id) throw new SceneConflict('Conflicting draw position on ' + element.id);
  }
}

function removeNodes(scene: BuiltScene, ids: ReadonlySet<string>) {
  scene.hierarchy.elements = scene.hierarchy.elements.filter(e => !ids.has(e.id));
  scene.hierarchy.roots = scene.hierarchy.roots.filter(child => !ids.has(child));
  for (const e of scene.hierarchy.elements) {
    if ('children' in e) e.children = e.children.filter(child => !ids.has(child));
  }
  for (const key of ids) {
    delete scene.layouts.landscape.placements[key];
    if (scene.layouts.portrait) delete scene.layouts.portrait.placements[key];
    writePortraitPicture(scene, key, null);
    for (const look of scene.looks ?? []) {
      writeEntry(look, 'pictures', key, null);
      writeEntry(look, 'portraitPictures', key, null);
      writeEntry(look, 'tints', key, null);
    }
  }
}

export function writeEffects(scene: BuiltScene, target: string, edit: SetPieceEffects, guarded: boolean) {
  checkDistinct(edit.pieces.map(p => p.caster));
  if (!edit.pieces.some(p => p.caster === target)) throw new SceneConflict('Effect edit must include ' + target);
  const nodes = edit.pieces.flatMap(p => p.nodes);
  checkDistinct(nodes.map(n => n.element.id));
  const original = new Map<string, Element>();
  const originalCasters = new Map<string, string>();
  for (const { caster, nodes: effects } of edit.pieces) {
    const owner = scene.hierarchy.elements.find(e => e.id === caster);
    if (!owner || !['prop', 'background', 'frame', 'foreground', 'panel'].includes(owner.kind)) {
      throw new SceneConflict('Expected an effect caster on ' + caster);
    }
    for (const e of ownEffects(scene, caster)) {
      original.set(e.id, e);
      originalCasters.set(e.id, caster);
    }
    for (const { element, parent } of effects) {
      if ((element.kind !== 'shadow' && element.kind !== 'glow') || !('variantId' in element)
        || (parent === caster
          ? owner.kind !== 'prop' || 'castBy' in element && element.castBy !== undefined
          : !('castBy' in element) || element.castBy !== caster)) {
        throw new SceneConflict('Unrelated effect on ' + caster + ': ' + element.id);
      }
    }
  }
  for (const { caster, nodes: effects } of edit.pieces) {
    for (const { element } of effects) {
      const previousCaster = originalCasters.get(element.id);
      if (previousCaster && previousCaster !== caster) throw new SceneConflict('Effect belongs to ' + previousCaster);
    }
  }
  const assets = pieceArtworkAssets(nodes.map(n => n.element));
  for (const asset of pieceArtworkAssets(original.values())) assets.add(asset);
  checkPieceArtwork(assets, edit.variants);
  if (edit.dropVariants?.length) {
    if (!guarded) throw new SceneConflict('Removing variants requires a guarded effect edit');
    const drop = new Set(edit.dropVariants);
    checkPieceArtwork(assets, scene.variants.filter(v => drop.has(v.id)));
    scene.variants = scene.variants.filter(v => !drop.has(v.id));
  }
  removeNodes(scene, new Set(original.keys()));
  const existing = new Set(scene.hierarchy.elements.map(e => e.id));
  for (const { element, parent, index, landscape, portrait, portraitPicture, looks } of nodes.toSorted((a, b) => a.index - b.index)) {
    const id = element.id;
    if (existing.has(id)) throw new SceneConflict('This piece already exists: ' + id);
    if (original.has(id)) {
      const lock = original.get(id)?.lock;
      if (lock) element.lock = lock;
      else delete element.lock;
    }
    const siblings = siblingsOf(scene, parent);
    if (index > siblings.length) throw new SceneConflict('Invalid draw position on ' + id);
    siblings.splice(index, 0, id);
    scene.hierarchy.elements.push(element);
    scene.layouts.landscape.placements[id] = landscape;
    if (scene.layouts.portrait && portrait) scene.layouts.portrait.placements[id] = portrait;
    else if (scene.layouts.portrait || portrait) throw new SceneConflict('Missing or unexpected portrait placement on ' + id);
    writePortraitPicture(scene, id, portraitPicture);
    checkDistinct((looks ?? []).map(l => l.lookId));
    for (const entry of looks ?? []) writeLookPictures(scene, id, entry);
  }
  for (const { element, parent, index } of nodes) {
    if (siblingsOf(scene, parent)[index] !== element.id) throw new SceneConflict('Conflicting draw position on ' + element.id);
  }
}
