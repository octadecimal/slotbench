import { z } from 'zod';
import { Color, Element, Id, Placement, VariantRef, type BuiltScene, type Look } from '../contracts/index.ts';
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
  looks: z.array(PictureLook.extend({ tint: Color.optional() })).optional(),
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
  return propMembers(scene, id).map(member => {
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
      return picture === undefined && upright === undefined && tint === undefined ? [] : [{
        lookId: look.id,
        ...(picture !== undefined && { picture }),
        ...(upright !== undefined && { portraitPicture: upright }),
        ...(tint !== undefined && { tint }),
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
    return;
  }

  const prop = edit.nodes.find(n => n.element.id === id)?.element;
  if (prop?.kind !== 'prop') throw new SceneConflict('Expected a prop on ' + id);
  if (edit.dropVariants?.length) throw new SceneConflict('An added prop cannot remove artwork');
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
    }
  }
  for (const { element, parent, index } of edit.nodes) {
    if (siblingsOf(scene, parent)[index] !== element.id) throw new SceneConflict('Conflicting draw position on ' + element.id);
  }
}
