import {
  targetKey,
  type Clip,
  type MotionDocument,
  type Rig,
} from "@slotbench/motion";
import type { BuiltScene } from "@slotbench/scene";
import { gzip } from "pako";
import {
  clipPictureIds,
  motionPictureIds,
  rigPictureIds,
  sceneArtworkPictureIds,
  type ClientSize,
  type PictureFile,
} from "./store.js";

/** Default game download budget proposed by the plan (4.00 MB). */
export const DEFAULT_BUDGET_BYTES = 4_000_000;

export interface ClipSizeEntry {
  readonly clipId: string;
  readonly targetKey: string;
  readonly name: string;
  readonly kind: Clip["kind"];
  /** Marginal byte cost, or "not-known" when a picture referenced by this clip is missing. */
  readonly bytes: number | "not-known";
  /** True when this clip references a picture that is also used elsewhere. */
  readonly sharesPicture: boolean;
}

export interface ElementSizeEntry {
  readonly targetKey: string;
  /** Total marginal byte cost of this element's clips and rigs, or "not-known" if a referenced picture is missing. */
  readonly totalBytes: number | "not-known";
  /** Marginal byte cost of this element's rigs/meshes, or "not-known" if a rig picture is missing. */
  readonly meshBytes: number | "not-known";
  /** Total marginal byte cost of this element's clips, or "not-known" if a clip picture is missing. */
  readonly clipsBytes: number | "not-known";
  /** Whether this element has at least one rig in the motion document. */
  readonly hasRig: boolean;
  /** Number of clips belonging to this target. */
  readonly clipCount: number;
  /** True when any clip on this element shares a picture with another clip or scene artwork. */
  readonly hasSharedPicture: boolean;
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
  /** Real Mechanaria client bytes (base, plus motionPlayer when the scene has at least one clip), or "not-known". */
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
  /** Bytes strictly over `budgetBytes`, or 0 when within/on budget or totalBytes is not known. */
  readonly overBudgetBytes: number;
  /** Marginal byte cost of each clip currently in the motion document. */
  readonly clips: readonly ClipSizeEntry[];
  /** Per-element/symbol/scene download breakdown, keyed by targetKey ("scene", "element:<id>", "symbol:<id>"). */
  readonly elements: Readonly<Record<string, ElementSizeEntry>>;
}

/** Real gzip level-9 byte length of the compact motion document JSON. */
export function motionGzipBytes(motion: MotionDocument | undefined): number {
  if (!motion) return 0;
  return gzip(JSON.stringify(motion), { level: 9 }).byteLength;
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

/** Picture IDs required by a rig's rest pose (variant, effects, and each part's base picture). */
function rigRestPictureIds(rig: Rig): Set<string> {
  const ids = new Set<string>();
  ids.add(rig.variant.id);
  if (rig.variant.maskId !== undefined) ids.add(rig.variant.maskId);
  if (rig.variant.effects !== undefined) {
    ids.add(rig.variant.effects.shadow);
    ids.add(rig.variant.effects.glow);
  }
  for (const part of rig.parts) {
    ids.add(part.pictureId);
    if (part.effects !== undefined) {
      ids.add(part.effects.shadow);
      ids.add(part.effects.glow);
    }
  }
  return ids;
}

/** Picture IDs directly used by a clip, including named part pictures on matching rigs. */
function clipReferencedPictureIds(
  clip: Clip,
  rigs: readonly Rig[],
): Set<string> {
  const ids = clipPictureIds(clip);
  if (clip.kind === "movement" && clip.pictures && clip.pictures.length > 0) {
    const clipTarget = targetKey(clip.target);
    for (const rig of rigs) {
      if (targetKey(rig.target) !== clipTarget) continue;
      for (const entry of clip.pictures) {
        const part = rig.parts.find((p) => p.id === entry.partId);
        if (!part?.pictures) continue;
        for (const key of entry.keys) {
          if (key.picture === null) continue;
          const alt = part.pictures[key.picture];
          if (alt) ids.add(alt.pictureId);
        }
      }
    }
  }
  return ids;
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
    readonly clientSize?: ClientSize;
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
  const elements: Record<string, ElementSizeEntry> = {};

  if (motion) {
    const clipTargetOf = (clip: Clip): string =>
      clip.kind === "movement" ? targetKey(clip.target) : "scene";

    const targetKeys = new Set<string>();
    for (const rig of motion.rigs) {
      targetKeys.add(targetKey(rig.target));
    }
    for (const clip of motion.clips) {
      targetKeys.add(clipTargetOf(clip));
    }

    const sharesByClipId = new Map<string, boolean>();
    for (const clip of motion.clips) {
      const withoutClips = motion.clips.filter((c) => c.id !== clip.id);
      const withoutMotion: MotionDocument | undefined =
        withoutClips.length === 0 && motion.rigs.length === 0
          ? undefined
          : { ...motion, clips: withoutClips };
      const motionDelta = motionBytes - motionGzipBytes(withoutMotion);

      const otherAnimIds = new Set<string>();
      for (const other of withoutClips) {
        for (const id of clipReferencedPictureIds(other, motion.rigs)) {
          otherAnimIds.add(id);
        }
      }
      for (const rig of motion.rigs) {
        for (const id of rigRestPictureIds(rig)) otherAnimIds.add(id);
      }
      const thisClipIds = clipReferencedPictureIds(clip, motion.rigs);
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
      let sharesPicture = false;
      for (const id of thisClipIds) {
        const info = pictureFiles[id];
        if (info && excludeForClip.has(info.file)) {
          sharesPicture = true;
          break;
        }
        if (!info && otherAnimIds.has(id)) {
          sharesPicture = true;
          break;
        }
      }
      sharesByClipId.set(clip.id, sharesPicture);
      clips.push({
        clipId: clip.id,
        targetKey: clipTargetOf(clip),
        name: clip.name,
        kind: clip.kind,
        bytes:
          clipPics.missing.length > 0
            ? "not-known"
            : motionDelta + clipPics.bytes,
        sharesPicture,
      });
    }

    for (const key of targetKeys) {
      const targetClips = motion.clips.filter((c) => clipTargetOf(c) === key);
      const targetRigs =
        key === "scene"
          ? []
          : motion.rigs.filter((r) => targetKey(r.target) === key);
      const remainingClips = motion.clips.filter(
        (c) => clipTargetOf(c) !== key,
      );
      const remainingRigs =
        key === "scene"
          ? motion.rigs
          : motion.rigs.filter((r) => targetKey(r.target) !== key);

      const withoutRigsDoc: MotionDocument | undefined =
        motion.clips.length === 0 && remainingRigs.length === 0
          ? undefined
          : { ...motion, rigs: remainingRigs };
      const meshMotionDelta =
        targetRigs.length === 0
          ? 0
          : motionBytes - motionGzipBytes(withoutRigsDoc);

      const withoutTargetDoc: MotionDocument | undefined =
        remainingClips.length === 0 && remainingRigs.length === 0
          ? undefined
          : { ...motion, rigs: remainingRigs, clips: remainingClips };
      const totalMotionDelta = motionBytes - motionGzipBytes(withoutTargetDoc);
      const clipsMotionDelta = totalMotionDelta - meshMotionDelta;

      const otherPicIds = new Set<string>();
      for (const c of remainingClips) {
        for (const id of clipReferencedPictureIds(c, motion.rigs)) {
          otherPicIds.add(id);
        }
      }
      for (const r of remainingRigs) {
        for (const id of rigPictureIds(r)) otherPicIds.add(id);
      }
      const targetClipPicIds = new Set<string>();
      for (const c of targetClips) {
        for (const id of clipReferencedPictureIds(c, motion.rigs)) {
          targetClipPicIds.add(id);
        }
      }
      const targetRigPicIds = new Set<string>();
      for (const r of targetRigs) {
        for (const id of rigPictureIds(r)) {
          if (!targetClipPicIds.has(id) || rigRestPictureIds(r).has(id)) {
            targetRigPicIds.add(id);
          }
        }
      }

      const otherRigClipIds = new Set<string>(otherPicIds);
      for (const id of targetClipPicIds) otherRigClipIds.add(id);
      const otherRigPicFiles = uniqueDeliveryBytes(
        otherRigClipIds,
        pictureFiles,
        artwork.files,
      ).files;
      const rigPics = uniqueDeliveryBytes(
        targetRigPicIds,
        pictureFiles,
        new Set([...artwork.files, ...otherRigPicFiles]),
      );

      const otherClipPicFiles = uniqueDeliveryBytes(
        otherPicIds,
        pictureFiles,
        artwork.files,
      ).files;
      const clipPics = uniqueDeliveryBytes(
        targetClipPicIds,
        pictureFiles,
        new Set([...artwork.files, ...otherClipPicFiles, ...rigPics.files]),
      );

      const meshBytes: number | "not-known" =
        rigPics.missing.length > 0
          ? "not-known"
          : meshMotionDelta + rigPics.bytes;
      const clipsBytes: number | "not-known" =
        clipPics.missing.length > 0
          ? "not-known"
          : clipsMotionDelta + clipPics.bytes;
      const totalElementBytes: number | "not-known" =
        meshBytes === "not-known" || clipsBytes === "not-known"
          ? "not-known"
          : meshBytes + clipsBytes;
      const hasSharedPicture = targetClips.some(
        (c) => sharesByClipId.get(c.id) === true,
      );

      elements[key] = {
        targetKey: key,
        totalBytes: totalElementBytes,
        meshBytes,
        clipsBytes,
        hasRig: targetRigs.length > 0,
        clipCount: targetClips.length,
        hasSharedPicture,
      };
    }
  }

  const hasAnimation = (motion?.clips.length ?? 0) > 0;
  const clientBytes: number | "not-known" =
    options?.clientSize !== undefined
      ? hasAnimation
        ? options.clientSize.baseBytes + options.clientSize.motionPlayerBytes
        : options.clientSize.baseBytes
      : options?.clientBytes !== undefined
        ? options.clientBytes
        : "not-known";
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
  const overBudgetBytes =
    totalBytes !== "not-known" && totalBytes > budgetBytes
      ? totalBytes - budgetBytes
      : 0;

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
    overBudgetBytes,
    clips,
    elements,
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
