import type { Clip, MotionDocument } from "@slotbench/motion";
import type { BuiltScene } from "@slotbench/scene";
import { gzip } from "pako";
import { utf8Bytes } from "./hash.js";
import {
  clipPictureIds,
  motionPictureIds,
  sceneArtworkPictureIds,
  type PictureFile,
} from "./store.js";

/** Default game download budget proposed by the plan (4.00 MB). */
export const DEFAULT_BUDGET_BYTES = 4_000_000;

export interface ClipSizeEntry {
  readonly clipId: string;
  readonly name: string;
  readonly kind: Clip["kind"];
  /** Marginal byte cost, or "not-known" when a picture referenced by this clip is missing. */
  readonly bytes: number | "not-known";
}

export interface ClipDifference {
  readonly deltaBytes: number | "not-known";
  readonly motionDeltaBytes: number;
  readonly pictureDeltaBytes: number | "not-known";
  readonly missingPictures: readonly string[];
}

export interface DocumentSizes {
  /** Real bytes of the scene's own delivery pictures, or "not-known" if any is missing. */
  readonly artworkBytes: number | "not-known";
  /** Real bytes of delivery pictures in animation.pictures not already in artwork, or "not-known" if any is missing. */
  readonly animationPictureBytes: number | "not-known";
  /** Gzip (level 9) byte size of the compact motion document JSON, or 0 if none. */
  readonly motionBytes: number;
  /** Marginal gzip byte size of rigs in the motion document. */
  readonly rigsBytes: number;
  /** motionBytes + animationPictureBytes, or "not-known" if any animation picture is missing. */
  readonly animationBytes: number | "not-known";
  /** Real Mechanaria client bytes from foundation Slice 12, or "not-known" until then. */
  readonly clientBytes: number | "not-known";
  /** Sum of all known byte parts (never counts a missing picture or unknown client as 0 in totalBytes). */
  readonly knownTotalBytes: number;
  /** Total download bytes when every part is known, otherwise "not-known". */
  readonly totalBytes: number | "not-known";
  /** True whenever any picture is missing or clientBytes is not known. */
  readonly incomplete: boolean;
  /** Human-readable reasons why the total is incomplete. */
  readonly incompleteReasons: readonly string[];
  /** Sorted picture IDs referenced by the scene or animations whose delivery files are missing. */
  readonly missingPictures: readonly string[];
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
): {
  readonly bytes: number;
  readonly files: Set<string>;
  readonly missing: string[];
} {
  const files = new Set<string>();
  const missingSet = new Set<string>();
  let bytes = 0;
  for (const id of pictureIds) {
    const info = pictureFiles[id];
    if (!info) {
      missingSet.add(id);
      continue;
    }
    if (excludeFiles?.has(info.file) || files.has(info.file)) continue;
    files.add(info.file);
    bytes += info.bytes;
  }
  return { bytes, files, missing: [...missingSet].sort() };
}

function animationPictureIdsFor(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const id of scene.animation?.pictures ?? []) ids.add(id);
  for (const id of motionPictureIds(motion)) ids.add(id);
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
  // Exclude scene artwork IDs already accounted for in artwork (whether present or missing).
  const animOnlyIds = [...animPicIds].filter((id) => !artworkIds.has(id));
  const animPics = uniqueDeliveryBytes(
    animOnlyIds,
    pictureFiles,
    artwork.files,
  );

  const missingSet = new Set<string>([...artwork.missing, ...animPics.missing]);
  const missingPictures = [...missingSet].sort();

  const artworkBytes: number | "not-known" =
    artwork.missing.length > 0 ? "not-known" : artwork.bytes;
  const animationPictureBytes: number | "not-known" =
    animPics.missing.length > 0 ? "not-known" : animPics.bytes;

  const motionBytes = motionGzipBytes(motion);
  const rigsBytes =
    motion && motion.rigs.length > 0
      ? Math.max(0, motionBytes - motionGzipBytes({ ...motion, rigs: [] }))
      : 0;
  const animationBytes: number | "not-known" =
    animationPictureBytes === "not-known"
      ? "not-known"
      : motionBytes + animationPictureBytes;

  const clips: ClipSizeEntry[] = [];
  if (motion) {
    for (const clip of motion.clips) {
      const withoutClips = motion.clips.filter((c) => c.id !== clip.id);
      const withoutMotion: MotionDocument | undefined =
        withoutClips.length === 0 && motion.rigs.length === 0
          ? undefined
          : { ...motion, clips: withoutClips };
      const motionDelta = motionBytes - motionGzipBytes(withoutMotion);

      const otherAnimIds = new Set<string>();
      for (const other of withoutClips) {
        for (const id of clipPictureIds(other)) otherAnimIds.add(id);
      }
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
        bytes:
          clipPics.missing.length > 0
            ? "not-known"
            : motionDelta + clipPics.bytes,
      });
    }
  }

  const clientBytes: number | "not-known" =
    options?.clientBytes !== undefined ? options.clientBytes : "not-known";
  const incompleteReasons: string[] = [];
  for (const id of missingPictures) {
    incompleteReasons.push(`Picture "${id}" is missing.`);
  }
  if (clientBytes === "not-known") {
    incompleteReasons.push("Mechanaria client size is not known yet.");
  }
  const incomplete = incompleteReasons.length > 0;

  const knownTotalBytes =
    artwork.bytes +
    animPics.bytes +
    motionBytes +
    (clientBytes === "not-known" ? 0 : clientBytes);
  const totalBytes: number | "not-known" = incomplete
    ? "not-known"
    : knownTotalBytes;

  return {
    artworkBytes,
    animationPictureBytes,
    motionBytes,
    rigsBytes,
    animationBytes,
    clientBytes,
    knownTotalBytes,
    totalBytes,
    incomplete,
    incompleteReasons,
    missingPictures,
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

  const newMissing = [...clipPictureIds(clip)]
    .filter((id) => !Object.hasOwn(mergedFiles, id))
    .sort();
  if (
    newMissing.length > 0 ||
    before.animationPictureBytes === "not-known" ||
    after.animationPictureBytes === "not-known"
  ) {
    return {
      deltaBytes: "not-known",
      motionDeltaBytes,
      pictureDeltaBytes: "not-known",
      missingPictures: newMissing,
    };
  }
  const pictureDeltaBytes =
    after.animationPictureBytes - before.animationPictureBytes;
  return {
    deltaBytes: motionDeltaBytes + pictureDeltaBytes,
    motionDeltaBytes,
    pictureDeltaBytes,
    missingPictures: [],
  };
}
