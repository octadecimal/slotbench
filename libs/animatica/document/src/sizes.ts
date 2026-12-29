import type { Clip, MotionDocument } from "@slotbench/motion";
import type { BuiltScene } from "@slotbench/scene";
import { gzip } from "pako";
import { utf8Bytes } from "./hash.js";
import {
  clipPictureIds,
  sceneArtworkPictureIds,
  type PictureFile,
} from "./store.js";

/** Default game download budget proposed by the plan (4.00 MB). */
export const DEFAULT_BUDGET_BYTES = 4_000_000;

export interface ClipSizeEntry {
  readonly clipId: string;
  readonly name: string;
  readonly kind: Clip["kind"];
  readonly bytes: number;
}

export interface ClipDifference {
  readonly deltaBytes: number;
  readonly motionDeltaBytes: number;
  readonly pictureDeltaBytes: number;
}

export interface DocumentSizes {
  /** Real bytes of the scene's own delivery pictures, each delivery file counted once. */
  readonly artworkBytes: number;
  /** Real bytes of delivery pictures in animation.pictures not already in artwork. */
  readonly animationPictureBytes: number;
  /** Gzip (level 9) byte size of the compact motion document JSON, or 0 if none. */
  readonly motionBytes: number;
  /** Marginal gzip byte size of rigs in the motion document. */
  readonly rigsBytes: number;
  /** motionBytes + animationPictureBytes. */
  readonly animationBytes: number;
  /** Real Mechanaria client bytes from foundation Slice 12, or "not-known" until then. */
  readonly clientBytes: number | "not-known";
  /** Sum of all known byte parts (never includes an invented client size). */
  readonly knownTotalBytes: number;
  /** Total download bytes when clientBytes is known, otherwise "not-known". */
  readonly totalBytes: number | "not-known";
  readonly budgetBytes: number;
  /** Marginal byte cost of each clip currently in the motion document. */
  readonly clips: readonly ClipSizeEntry[];
}

/** Real gzip level-9 byte length of the compact motion document JSON. */
export function motionGzipBytes(motion: MotionDocument | undefined): number {
  if (!motion) return 0;
  const compact = JSON.stringify(motion);
  return gzip(utf8Bytes(compact), { level: 9 }).byteLength;
}

function uniqueDeliveryBytes(
  pictureIds: Iterable<string>,
  pictureFiles: Readonly<Record<string, PictureFile>>,
  excludeFiles?: ReadonlySet<string>,
): { readonly bytes: number; readonly files: Set<string> } {
  const files = new Set<string>();
  let bytes = 0;
  for (const id of pictureIds) {
    const info = pictureFiles[id];
    if (!info) continue;
    if (excludeFiles?.has(info.file) || files.has(info.file)) continue;
    files.add(info.file);
    bytes += info.bytes;
  }
  return { bytes, files };
}

function animationPictureIdsFor(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const id of scene.animation?.pictures ?? []) ids.add(id);
  if (motion) {
    for (const clip of motion.clips) {
      for (const id of clipPictureIds(clip)) ids.add(id);
    }
  }
  return ids;
}

export function computeSizes(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  pictureFiles: Readonly<Record<string, PictureFile>>,
  options?: {
    readonly clientBytes?: number;
    readonly budgetBytes?: number;
  },
): DocumentSizes {
  const budgetBytes = options?.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  const artworkIds = sceneArtworkPictureIds(scene);
  const artwork = uniqueDeliveryBytes(artworkIds, pictureFiles);

  const animPicIds = animationPictureIdsFor(scene, motion);
  const animPics = uniqueDeliveryBytes(animPicIds, pictureFiles, artwork.files);

  const motionBytes = motionGzipBytes(motion);
  const rigsBytes =
    motion && motion.rigs.length > 0
      ? Math.max(0, motionBytes - motionGzipBytes({ ...motion, rigs: [] }))
      : 0;
  const animationBytes = motionBytes + animPics.bytes;

  const clips: ClipSizeEntry[] = [];
  if (motion) {
    for (const clip of motion.clips) {
      const withoutClips = motion.clips.filter((c) => c.id !== clip.id);
      const withoutMotion: MotionDocument | undefined =
        withoutClips.length === 0 && motion.rigs.length === 0
          ? undefined
          : { ...motion, clips: withoutClips };
      const motionDelta = motionBytes - motionGzipBytes(withoutMotion);

      // Delivery files used by other animation pictures (excluding this clip's own unique ones).
      const otherAnimIds = new Set<string>();
      for (const other of withoutClips) {
        for (const id of clipPictureIds(other)) otherAnimIds.add(id);
      }
      // Pictures listed in scene.animation.pictures that are not exclusively referenced by this clip.
      const thisClipIds = clipPictureIds(clip);
      for (const id of scene.animation?.pictures ?? []) {
        if (!thisClipIds.has(id)) otherAnimIds.add(id);
      }
      const otherAnim = uniqueDeliveryBytes(
        otherAnimIds,
        pictureFiles,
        artwork.files,
      );
      const excludeForClip = new Set<string>([
        ...artwork.files,
        ...otherAnim.files,
      ]);
      const clipPics = uniqueDeliveryBytes(
        thisClipIds,
        pictureFiles,
        excludeForClip,
      );
      clips.push({
        clipId: clip.id,
        name: clip.name,
        kind: clip.kind,
        bytes: motionDelta + clipPics.bytes,
      });
    }
  }

  const clientBytes: number | "not-known" =
    options?.clientBytes !== undefined ? options.clientBytes : "not-known";
  const knownTotalBytes =
    artwork.bytes +
    animationBytes +
    (clientBytes === "not-known" ? 0 : clientBytes);
  const totalBytes: number | "not-known" =
    clientBytes === "not-known" ? "not-known" : knownTotalBytes;

  return {
    artworkBytes: artwork.bytes,
    animationPictureBytes: animPics.bytes,
    motionBytes,
    rigsBytes,
    animationBytes,
    clientBytes,
    knownTotalBytes,
    totalBytes,
    budgetBytes,
    clips,
  };
}

/** Exact real byte difference that adding (or updating) a clip makes to the download. */
export function addedClipDifference(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  pictureFiles: Readonly<Record<string, PictureFile>>,
  clip: Clip,
  extraPictureFiles?: Readonly<Record<string, PictureFile>>,
): ClipDifference {
  const mergedFiles: Readonly<Record<string, PictureFile>> = extraPictureFiles
    ? { ...pictureFiles, ...extraPictureFiles }
    : pictureFiles;
  const before = computeSizes(scene, motion, mergedFiles);
  const base: MotionDocument = motion ?? {
    schemaVersion: 1,
    rigs: [],
    clips: [],
  };
  const existingIndex = base.clips.findIndex((c) => c.id === clip.id);
  const nextClips =
    existingIndex === -1
      ? [...base.clips, clip]
      : base.clips.map((c, idx) => (idx === existingIndex ? clip : c));
  const nextMotion: MotionDocument = { ...base, clips: nextClips };
  const after = computeSizes(scene, nextMotion, mergedFiles);
  const motionDeltaBytes = after.motionBytes - before.motionBytes;
  const pictureDeltaBytes =
    after.animationPictureBytes - before.animationPictureBytes;
  return {
    deltaBytes: motionDeltaBytes + pictureDeltaBytes,
    motionDeltaBytes,
    pictureDeltaBytes,
  };
}
