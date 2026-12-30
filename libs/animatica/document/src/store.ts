import type { Clip, MotionDocument, Rig } from "@slotbench/motion";
import type { BuiltScene, SceneAnimation, VariantRef } from "@slotbench/scene";
import type { FramesKind, FramesSheetRecord } from "./frames-rules.js";

export type StoreRefusalReason =
  "changed-on-disk" | "picture-changed" | "refused";

export interface StoreRefused {
  readonly ok: false;
  readonly why: StoreRefusalReason;
  readonly message: string;
  /** Present only if a refused write changed disk revision and could not roll back. */
  readonly revision?: string;
}

export interface PictureFile {
  readonly file: string;
  readonly bytes: number;
  /** Real pixel dimensions of the stored picture when known (used for exact phone memory W × H × 4). */
  readonly width?: number;
  readonly height?: number;
}

export type PictureSubject =
  | { readonly kind: "element"; readonly id: string }
  | { readonly kind: "symbol"; readonly id: string }
  | { readonly kind: "scene" };

export type ReplaceTarget =
  | { readonly kind: "element"; readonly id: string }
  | { readonly kind: "symbol"; readonly id: string };

export interface NewFramesRecord {
  readonly kind: FramesKind;
  readonly subject: string;
  readonly art: { readonly style: string };
  readonly seed: number;
  readonly count: number;
  readonly size: number;
  /** Full lossless source PNG bytes (required on first write; omit when reusing an existing source file). */
  readonly sourcePng?: Uint8Array;
  readonly source: {
    readonly file?: string;
    readonly frames: number;
    readonly columns: number;
    readonly frameWidth: number;
    readonly frameHeight: number;
    readonly maxVisibleSide: number;
  };
}

export interface NewPicture {
  readonly subject: PictureSubject;
  readonly png: Uint8Array;
  readonly expectedSize?: { readonly width: number; readonly height: number };
  readonly deliveryFormat?: "png" | "webp";
  readonly framesRecord?: NewFramesRecord;
}

export type FittedEntry = SceneAnimation["fitted"][number];

export interface ClientSize {
  readonly baseBytes: number;
  readonly motionPlayerBytes: number;
}

export interface OpenedScene {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
  /** Readable error when the motion file exists on disk but cannot be decoded/parsed. */
  readonly motionError?: string;
  readonly revision: string;
  readonly pictureFiles: Readonly<Record<string, PictureFile>>;
  readonly framesRecords?: Readonly<Record<string, FramesSheetRecord>>;
  readonly clientSize?: ClientSize;
  readonly title?: string;
}

export interface SaveAnimationsRequest {
  readonly revision: string;
  readonly motion: MotionDocument | undefined;
  readonly pictures: readonly string[];
  readonly fitted: readonly FittedEntry[];
  readonly keepPictures?: readonly string[];
  readonly pageId?: string;
}

export type SaveAnimationsResult =
  | {
      readonly ok: true;
      readonly revision: string;
      readonly scene: BuiltScene;
      readonly motion: MotionDocument | undefined;
      readonly motionChecksum: string | undefined;
      readonly pictureFiles: Readonly<Record<string, PictureFile>>;
      readonly framesRecords?: Readonly<Record<string, FramesSheetRecord>>;
    }
  | StoreRefused;

export interface AddPicturesRequest {
  readonly revision: string;
  readonly pictures: readonly NewPicture[];
  readonly motion?: MotionDocument | undefined;
  readonly fitted?: readonly FittedEntry[];
  readonly keepPictures?: readonly string[];
  readonly pageId?: string;
}

export interface AddedPicture {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly deliveryFile: string;
  readonly deliveryBytes: number;
}

export type AddPicturesResult =
  | {
      readonly ok: true;
      readonly revision: string;
      readonly added: readonly AddedPicture[];
      readonly scene: BuiltScene;
      readonly motion: MotionDocument | undefined;
      readonly motionChecksum: string | undefined;
      readonly pictureFiles: Readonly<Record<string, PictureFile>>;
      readonly framesRecords?: Readonly<Record<string, FramesSheetRecord>>;
    }
  | StoreRefused;

export interface RestorePictureVariant {
  readonly variant: VariantRef;
  readonly png?: Uint8Array;
}

export interface ReplacePictureRequest {
  readonly revision: string;
  readonly target: ReplaceTarget;
  readonly expectedPictureId: string;
  readonly png?: Uint8Array;
  readonly restore?: RestorePictureVariant;
  readonly keepPictures?: readonly string[];
  readonly pageId?: string;
}

export type ReplacePictureResult =
  | {
      readonly ok: true;
      readonly revision: string;
      readonly pictureId: string;
      readonly variant: VariantRef;
      readonly scene: BuiltScene;
      readonly pictureFiles: Readonly<Record<string, PictureFile>>;
      readonly framesRecords?: Readonly<Record<string, FramesSheetRecord>>;
    }
  | StoreRefused;

export interface SceneStore {
  open(): Promise<OpenedScene>;
  readPicture(pictureId: string): Promise<Uint8Array>;
  saveAnimations(request: SaveAnimationsRequest): Promise<SaveAnimationsResult>;
  addPictures(request: AddPicturesRequest): Promise<AddPicturesResult>;
  replacePicture(request: ReplacePictureRequest): Promise<ReplacePictureResult>;
}

/** Fixed format for per-page keep-list identifiers (32 lowercase hex chars). */
export const KEEP_PAGE_ID_PATTERN = /^[0-9a-f]{32}$/;

export function isValidKeepPageId(id: string): boolean {
  return KEEP_PAGE_ID_PATTERN.test(id);
}

/** Generates a random 128-bit lowercase hex page identifier for per-page picture holds. */
export function makeKeepPageId(): string {
  const bytes = new Uint8Array(16);
  const cryptoObj: unknown = Reflect.get(globalThis, "crypto");
  if (
    typeof cryptoObj === "object" &&
    cryptoObj !== null &&
    "getRandomValues" in cryptoObj &&
    typeof cryptoObj.getRandomValues === "function"
  ) {
    Reflect.apply(cryptoObj.getRandomValues, cryptoObj, [bytes]);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

/** Pattern for picture IDs created by Animatica's game-folder store (8..64 hex chars). */
export const ANIMATICA_PICTURE_ID_PATTERN =
  /^animatica-[a-zA-Z0-9_-]+-[0-9a-f]{8,64}$/;

export function isAnimaticaPictureId(id: string): boolean {
  return ANIMATICA_PICTURE_ID_PATTERN.test(id);
}

/** Deterministic, valid scene Id built from the subject and the first `prefixLength` hex chars of SHA-256. */
export function makePictureId(
  subject: PictureSubject,
  checksumHex: string,
  prefixLength = 8,
): string {
  if (
    !Number.isInteger(prefixLength) ||
    prefixLength < 8 ||
    prefixLength > 64
  ) {
    throw new Error("Expected a checksum prefix length between 8 and 64.");
  }
  const shortHash = checksumHex.slice(0, prefixLength).toLowerCase();
  if (shortHash.length !== prefixLength || !/^[0-9a-f]+$/.test(shortHash)) {
    throw new Error("Expected a lowercase hex checksum prefix.");
  }
  const rawSlug = subject.kind === "scene" ? "scene" : subject.id;
  const cleaned = rawSlug
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 48);
  const slug = cleaned.length > 0 ? cleaned : subject.kind;
  return `animatica-${slug}-${shortHash}`;
}

/** All picture IDs owned by the scene itself (variants, masks, effects, reel grid mask). */
export function sceneArtworkPictureIds(scene: BuiltScene): Set<string> {
  const ids = new Set<string>();
  for (const variant of scene.variants) {
    ids.add(variant.id);
    if (variant.maskId !== undefined) ids.add(variant.maskId);
    if (variant.effects !== undefined) {
      ids.add(variant.effects.shadow);
      ids.add(variant.effects.glow);
    }
  }
  if (scene.grid.maskId !== undefined) ids.add(scene.grid.maskId);
  return ids;
}

/** Picture IDs directly referenced by a single clip. */
export function clipPictureIds(clip: Clip): Set<string> {
  const ids = new Set<string>();
  if (clip.kind === "frames") {
    ids.add(clip.sheet);
  } else if (clip.kind === "effect" && clip.recipe.kind === "particles") {
    if (clip.recipe.sprite.kind === "picture") {
      ids.add(clip.recipe.sprite.pictureId);
    } else if (clip.recipe.sprite.kind === "frames") {
      ids.add(clip.recipe.sprite.sheet);
    }
  }
  return ids;
}

/** Picture IDs referenced by a single rig. */
export function rigPictureIds(rig: Rig): Set<string> {
  const ids = new Set<string>();
  ids.add(rig.variant.id);
  if (rig.variant.maskId !== undefined) ids.add(rig.variant.maskId);
  if (rig.variant.effects !== undefined) {
    ids.add(rig.variant.effects.shadow);
    ids.add(rig.variant.effects.glow);
  }
  for (const part of rig.parts) {
    ids.add(part.pictureId);
    if (part.pictures !== undefined) {
      for (const alt of Object.values(part.pictures)) {
        ids.add(alt.pictureId);
      }
    }
    if (part.effects !== undefined) {
      ids.add(part.effects.shadow);
      ids.add(part.effects.glow);
    }
  }
  return ids;
}

/** All picture IDs referenced by a motion document (rigs, parts, effects, clips). */
export function motionPictureIds(
  motion: MotionDocument | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (!motion) return ids;
  for (const rig of motion.rigs) {
    for (const id of rigPictureIds(rig)) ids.add(id);
  }
  for (const clip of motion.clips) {
    for (const id of clipPictureIds(clip)) ids.add(id);
  }
  return ids;
}

/** All picture IDs referenced anywhere in the scene or its motion document. */
export function referencedPictureIds(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
): Set<string> {
  const ids = sceneArtworkPictureIds(scene);
  for (const id of scene.animation?.pictures ?? []) ids.add(id);
  for (const id of motionPictureIds(motion)) ids.add(id);
  return ids;
}

/** Finds the current variantId for a prop element or stored symbol target. */
export function currentTargetPictureId(
  scene: BuiltScene,
  target: ReplaceTarget,
): string | undefined {
  if (target.kind === "element") {
    const element = scene.hierarchy.elements.find((el) => el.id === target.id);
    if (!element || !("variantId" in element)) return undefined;
    return element.variantId;
  }
  const sym = scene.symbols?.find((s) => s.id === target.id);
  return sym?.variantId;
}

/** True if any element, symbol, portrait layout override, or look still references `variantId`. */
export function isVariantStillReferenced(
  scene: BuiltScene,
  variantId: string,
): boolean {
  for (const el of scene.hierarchy.elements) {
    if ("variantId" in el && el.variantId === variantId) return true;
  }
  for (const sym of scene.symbols ?? []) {
    if (sym.variantId === variantId || sym.shadow?.variantId === variantId) {
      return true;
    }
  }
  const portraitPics = scene.layouts.portrait?.pictures;
  if (portraitPics && Object.values(portraitPics).includes(variantId)) {
    return true;
  }
  for (const look of scene.looks ?? []) {
    if (look.pictures && Object.values(look.pictures).includes(variantId)) {
      return true;
    }
    if (
      look.portraitPictures &&
      Object.values(look.portraitPictures).includes(variantId)
    ) {
      return true;
    }
    for (const entry of look.symbols ?? []) {
      if (
        entry.variantId === variantId ||
        entry.shadowVariantId === variantId
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Replaces a single prop element or symbol target's variant in a scene,
 * keeping the old variant in `scene.variants` if anything else still references it.
 */
export function replaceTargetVariant(
  scene: BuiltScene,
  target: ReplaceTarget,
  nextVariant: VariantRef,
): BuiltScene {
  const oldVariantId = currentTargetPictureId(scene, target);
  let updated: BuiltScene;
  if (target.kind === "element") {
    updated = {
      ...scene,
      hierarchy: {
        ...scene.hierarchy,
        elements: scene.hierarchy.elements.map((el) =>
          el.id === target.id && "variantId" in el
            ? { ...el, variantId: nextVariant.id }
            : el,
        ),
      },
    };
  } else {
    updated = {
      ...scene,
      symbols: scene.symbols?.map((s) =>
        s.id === target.id ? { ...s, variantId: nextVariant.id } : s,
      ),
    };
  }

  const keepOld =
    oldVariantId !== undefined &&
    isVariantStillReferenced(updated, oldVariantId);
  const alreadyHasNext = scene.variants.some((v) => v.id === nextVariant.id);
  const nextVariants: VariantRef[] = [];
  for (const v of scene.variants) {
    if (v.id === oldVariantId) {
      if (keepOld) {
        nextVariants.push(v);
        if (!alreadyHasNext) nextVariants.push(nextVariant);
      } else if (!alreadyHasNext) {
        nextVariants.push(nextVariant);
      }
    } else if (v.id === nextVariant.id) {
      nextVariants.push(nextVariant);
    } else {
      nextVariants.push(v);
    }
  }
  if (!alreadyHasNext && !nextVariants.some((v) => v.id === nextVariant.id)) {
    nextVariants.push(nextVariant);
  }
  return { ...updated, variants: nextVariants };
}
