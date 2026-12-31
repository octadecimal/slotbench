import {
  clipSubject,
  targetKey,
  type Clip,
  type MotionDocument,
  type Rig,
} from "@slotbench/motion";
import type { BuiltScene } from "@slotbench/scene";
import { gzip } from "pako";
import {
  applyCommand,
  pruneAnimationPictures,
  shouldCollapseEmptyMotion,
} from "./commands.js";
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
  /** Marginal byte cost, or "not-known" when a picture referenced by this clip or its rig is missing. */
  readonly bytes: number | "not-known";
  /** Marginal gzipped motion JSON bytes of the clip alone, without its pictures. */
  readonly recipeBytes: number;
  /** True when this clip references a picture that is also used elsewhere. */
  readonly sharesPicture: boolean;
}

export interface ElementSizeEntry {
  readonly targetKey: string;
  /** Total marginal byte cost of this element's clips and rigs, or "not-known" if a referenced picture is missing. */
  readonly totalBytes: number | "not-known";
  /** Marginal byte cost of this element's rigs/meshes and rig pictures, or "not-known" if a rig picture is missing. */
  readonly meshBytes: number | "not-known";
  /** Total marginal byte cost of this element's clips, or "not-known" if a clip or rig picture is missing. */
  readonly clipsBytes: number | "not-known";
  /** Whether this element has at least one rig in the motion document. */
  readonly hasRig: boolean;
  /** Whether any rig on this element has extra named part pictures beyond its base rest picture. */
  readonly hasExtraRigPictures: boolean;
  /** True when this element holds all clips currently in the motion document. */
  readonly soleAnimation: boolean;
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
  /** Marginal byte size of all rigs and their extra pictures, or "not-known" while it is still being worked out. */
  readonly rigsBytes: number | "not-known";
  /** motionBytes + animationPictureBytes, or "not-known" if any animation picture is missing. */
  readonly animationBytes: number | "not-known";
  /** Real Mechanaria client bytes (base, plus motionPlayer when the scene has at least one clip), or "not-known". */
  readonly clientBytes: number | "not-known";
  /** Real Mechanaria motion player bytes from client-size.json, or "not-known". */
  readonly motionPlayerBytes: number | "not-known";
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

/** The parts that cost one compression of the motion document, so they are always up to date. */
export type SizeTotals = Omit<
  DocumentSizes,
  "rigsBytes" | "clips" | "elements"
>;

/** The parts that compress the whole motion document again for every rig, clip and element. */
export interface SizeCosts {
  readonly rigsBytes: number;
  readonly clips: readonly ClipSizeEntry[];
  readonly elements: Readonly<Record<string, ElementSizeEntry>>;
}

export interface SizeCostsInput {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly pictureFiles: Readonly<Record<string, PictureFile>>;
}

/** Works out `computeSizeCosts` away from the caller's thread. */
export interface SizeCostsCalculator {
  /** Resolves to undefined when a newer request has replaced this one. */
  calculate(input: SizeCostsInput): Promise<SizeCosts | undefined>;
  close(): void;
}

const gzipBytes = (json: string): number => gzip(json, { level: 9 }).byteLength;

/** Real gzip level-9 byte length of the compact motion document JSON. */
export function motionGzipBytes(motion: MotionDocument | undefined): number {
  if (!motion) return 0;
  return gzipBytes(JSON.stringify(motion));
}

/** How many motion documents keep their size, so that Undo and Redo find theirs. */
const REMEMBERED = 16;
const rememberedBytes = new Map<string, number>();

/**
 * `motionGzipBytes`, compressed once for each content. A save publishes the same
 * document again, and Undo returns to one that was measured before.
 */
function rememberedGzipBytes(motion: MotionDocument | undefined): number {
  if (!motion) return 0;
  const json = JSON.stringify(motion);
  const bytes = rememberedBytes.get(json) ?? gzipBytes(json);
  rememberedBytes.delete(json);
  rememberedBytes.set(json, bytes);
  const oldest = rememberedBytes.keys().next();
  if (rememberedBytes.size > REMEMBERED && !oldest.done) {
    rememberedBytes.delete(oldest.value);
  }
  return bytes;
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

function sceneAfterMotionChange(
  scene: BuiltScene,
  previousMotion: MotionDocument | undefined,
  nextMotion: MotionDocument | undefined,
  modifiesRigs: boolean,
): {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
} {
  const collapsed = shouldCollapseEmptyMotion(
    scene,
    previousMotion,
    nextMotion,
    modifiesRigs,
  )
    ? undefined
    : nextMotion;
  if (!collapsed) {
    const rest: BuiltScene = { ...scene };
    delete rest.animation;
    return { scene: rest, motion: undefined };
  }
  const pictures = pruneAnimationPictures(scene, previousMotion, collapsed);
  return {
    scene: {
      ...scene,
      animation: {
        motion: scene.animation?.motion ?? "",
        pictures,
        fitted: scene.animation?.fitted ?? [],
      },
    },
    motion: collapsed,
  };
}

function knownContentBytes(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  pictureFiles: Readonly<Record<string, PictureFile>>,
  artworkIds: ReadonlySet<string>,
  artworkFiles: ReadonlySet<string>,
  artworkBytes: number,
): {
  readonly bytes: number;
  readonly motionBytes: number;
  readonly animFiles: Set<string>;
  readonly animIds: Set<string>;
} {
  const animIds = animationPictureIdsFor(scene, motion);
  const animOnlyIds = [...animIds].filter((id) => !artworkIds.has(id));
  const animPics = uniqueDeliveryBytes(animOnlyIds, pictureFiles, artworkFiles);
  const motionBytes = motionGzipBytes(motion);
  return {
    bytes: artworkBytes + animPics.bytes + motionBytes,
    motionBytes,
    animFiles: animPics.files,
    animIds,
  };
}

function hasMissingPictures(
  ids: Iterable<string>,
  pictureFiles: Readonly<Record<string, PictureFile>>,
): boolean {
  for (const id of ids) {
    if (!Object.hasOwn(pictureFiles, id)) return true;
  }
  return false;
}

function deliveryBytes(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  pictureFiles: Readonly<Record<string, PictureFile>>,
) {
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
  return { artworkIds, artwork, animPics };
}

export function computeSizeTotals(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  pictureFiles: Readonly<Record<string, PictureFile>>,
  options?: {
    readonly clientSize?: ClientSize;
    readonly clientBytes?: number;
    readonly budgetBytes?: number;
    readonly motionError?: string;
  },
): SizeTotals {
  const budgetBytes = options?.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  const { artwork, animPics } = deliveryBytes(scene, motion, pictureFiles);

  const missingSet = new Set<string>([...artwork.missing, ...animPics.missing]);
  const missingPictures = [...missingSet].sort();

  const artworkBytes: number | "not-known" =
    artwork.missing.length > 0 ? "not-known" : artwork.bytes;
  const animationPictureBytes: number | "not-known" =
    animPics.missing.length > 0 ? "not-known" : animPics.bytes;

  const motionBytes = rememberedGzipBytes(motion);
  const animationBytes: number | "not-known" =
    options?.motionError !== undefined || animationPictureBytes === "not-known"
      ? "not-known"
      : motionBytes + animationPictureBytes;

  const hasAnimation = (motion?.clips.length ?? 0) > 0;
  const motionPlayerBytes: number | "not-known" =
    options?.clientSize !== undefined
      ? options.clientSize.motionPlayerBytes
      : "not-known";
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
  if (options?.motionError !== undefined) {
    incompleteReasons.push(options.motionError);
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
    animationBytes,
    clientBytes,
    motionPlayerBytes,
    knownTotalBytes,
    totalBytes,
    incomplete,
    incompleteReasons,
    missingPictures,
    budgetBytes,
    overBudgetBytes,
  };
}

function clipTargetOf(clip: Clip): string {
  const subject = clipSubject(clip);
  return subject.kind === "scene" ? "scene" : targetKey(subject);
}

/** What an element holds. It needs no compression, so it never lags behind. */
function elementFacts(motion: MotionDocument, key: string) {
  const clipCount = motion.clips.filter((c) => clipTargetOf(c) === key).length;
  const rigs =
    key === "scene"
      ? []
      : motion.rigs.filter((r) => targetKey(r.target) === key);
  return {
    hasRig: rigs.length > 0,
    hasExtraRigPictures: rigs.some((r) =>
      r.parts.some(
        (p) => p.pictures !== undefined && Object.keys(p.pictures).length > 0,
      ),
    ),
    soleAnimation: motion.clips.length > 0 && clipCount === motion.clips.length,
    clipCount,
  };
}

export function computeSizeCosts(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  pictureFiles: Readonly<Record<string, PictureFile>>,
): SizeCosts {
  const { artworkIds, artwork, animPics } = deliveryBytes(
    scene,
    motion,
    pictureFiles,
  );
  const motionBytes = motionGzipBytes(motion);
  const baseContentBytes = artwork.bytes + animPics.bytes + motionBytes;

  let rigsBytes = 0;
  if (motion && motion.rigs.length > 0) {
    let curScene = scene;
    let curMotion: MotionDocument | undefined = motion;
    for (const rig of motion.rigs) {
      const res = applyCommand(
        curMotion,
        { kind: "remove-rig", target: rig.target, variantId: rig.variant.id },
        { collapseEmptyToUndefined: false },
      );
      if (res.ok && res.changed) {
        const next = sceneAfterMotionChange(
          curScene,
          curMotion,
          res.motion,
          true,
        );
        curScene = next.scene;
        curMotion = next.motion;
      }
    }
    const withoutAllRigs = knownContentBytes(
      curScene,
      curMotion,
      pictureFiles,
      artworkIds,
      artwork.files,
      artwork.bytes,
    );
    rigsBytes = Math.max(0, baseContentBytes - withoutAllRigs.bytes);
  }

  const clips: ClipSizeEntry[] = [];
  const elements: Record<string, ElementSizeEntry> = {};

  if (motion) {
    const rigsByTarget = new Map<string, Rig[]>();
    const targetKeys = new Set<string>();
    for (const rig of motion.rigs) {
      const k = targetKey(rig.target);
      targetKeys.add(k);
      const list = rigsByTarget.get(k);
      if (list) list.push(rig);
      else rigsByTarget.set(k, [rig]);
    }
    for (const clip of motion.clips) {
      targetKeys.add(clipTargetOf(clip));
    }

    const rigMissingByTarget = new Map<string, boolean>();
    for (const [k, rigs] of rigsByTarget) {
      rigMissingByTarget.set(
        k,
        rigs.some((r) => hasMissingPictures(rigPictureIds(r), pictureFiles)),
      );
    }

    const sharesByClipId = new Map<string, boolean>();
    for (const clip of motion.clips) {
      const key = clipTargetOf(clip);
      const removeOut = applyCommand(
        motion,
        { kind: "remove-clip", clipId: clip.id },
        { collapseEmptyToUndefined: false },
      );
      const afterClip =
        removeOut.ok && removeOut.changed
          ? sceneAfterMotionChange(scene, motion, removeOut.motion, false)
          : { scene, motion };
      const afterMetrics = knownContentBytes(
        afterClip.scene,
        afterClip.motion,
        pictureFiles,
        artworkIds,
        artwork.files,
        artwork.bytes,
      );
      const clipDelta = Math.max(0, baseContentBytes - afterMetrics.bytes);
      const recipeDelta = Math.max(0, motionBytes - afterMetrics.motionBytes);

      const thisClipIds = clipPictureIds(clip);
      const clipPicMissing = hasMissingPictures(thisClipIds, pictureFiles);
      const targetRigMissing =
        clip.kind === "movement" && rigMissingByTarget.get(key) === true;

      let sharesPicture = false;
      for (const id of thisClipIds) {
        const info = pictureFiles[id];
        if (info) {
          if (
            artwork.files.has(info.file) ||
            afterMetrics.animFiles.has(info.file)
          ) {
            sharesPicture = true;
            break;
          }
        } else if (artworkIds.has(id) || afterMetrics.animIds.has(id)) {
          sharesPicture = true;
          break;
        }
      }
      sharesByClipId.set(clip.id, sharesPicture);

      clips.push({
        clipId: clip.id,
        targetKey: key,
        name: clip.name,
        kind: clip.kind,
        bytes: clipPicMissing || targetRigMissing ? "not-known" : clipDelta,
        recipeBytes: recipeDelta,
        sharesPicture,
      });
    }

    for (const key of targetKeys) {
      const targetClips = motion.clips.filter((c) => clipTargetOf(c) === key);
      const targetRigs = key === "scene" ? [] : (rigsByTarget.get(key) ?? []);

      // Step 1: remove all clips belonging to this element via the real remove-clip command.
      let noClipsScene = scene;
      let noClipsMotion: MotionDocument | undefined = motion;
      for (const clip of targetClips) {
        const res = applyCommand(
          noClipsMotion,
          { kind: "remove-clip", clipId: clip.id },
          { collapseEmptyToUndefined: false },
        );
        if (res.ok && res.changed) {
          const next = sceneAfterMotionChange(
            noClipsScene,
            noClipsMotion,
            res.motion,
            false,
          );
          noClipsScene = next.scene;
          noClipsMotion = next.motion;
        }
      }

      // Step 2: remove all rigs belonging to this element via the real remove-rig command.
      let noElemScene = noClipsScene;
      let noElemMotion = noClipsMotion;
      for (const rig of targetRigs) {
        const res = applyCommand(
          noElemMotion,
          { kind: "remove-rig", target: rig.target, variantId: rig.variant.id },
          { collapseEmptyToUndefined: false },
        );
        if (res.ok && res.changed) {
          const next = sceneAfterMotionChange(
            noElemScene,
            noElemMotion,
            res.motion,
            true,
          );
          noElemScene = next.scene;
          noElemMotion = next.motion;
        }
      }

      const bytesAfterNoClips = knownContentBytes(
        noClipsScene,
        noClipsMotion,
        pictureFiles,
        artworkIds,
        artwork.files,
        artwork.bytes,
      ).bytes;
      const bytesAfterNoElem = knownContentBytes(
        noElemScene,
        noElemMotion,
        pictureFiles,
        artworkIds,
        artwork.files,
        artwork.bytes,
      ).bytes;

      const totalDelta = Math.max(0, baseContentBytes - bytesAfterNoElem);
      const rawClipsDelta = Math.max(0, baseContentBytes - bytesAfterNoClips);
      const clipsDelta = Math.min(rawClipsDelta, totalDelta);
      const meshDelta = targetRigs.length === 0 ? 0 : totalDelta - clipsDelta;

      const anyRigMissing = rigMissingByTarget.get(key) === true;
      const anyClipMissing = targetClips.some((c) =>
        hasMissingPictures(clipPictureIds(c), pictureFiles),
      );
      const hasMovement = targetClips.some((c) => c.kind === "movement");

      const meshBytes: number | "not-known" = anyRigMissing
        ? "not-known"
        : meshDelta;
      const clipsBytes: number | "not-known" =
        anyClipMissing || (hasMovement && anyRigMissing)
          ? "not-known"
          : clipsDelta;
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
        ...elementFacts(motion, key),
        hasSharedPicture,
      };
    }
  }

  return { rigsBytes, clips, elements };
}

export function computeSizes(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  pictureFiles: Readonly<Record<string, PictureFile>>,
  options?: {
    readonly clientSize?: ClientSize;
    readonly clientBytes?: number;
    readonly budgetBytes?: number;
    readonly motionError?: string;
  },
): DocumentSizes {
  return {
    ...computeSizeTotals(scene, motion, pictureFiles, options),
    ...computeSizeCosts(scene, motion, pictureFiles),
  };
}

/**
 * Sizes with whatever costs are at hand. Settled costs belong to this very
 * document. Older ones keep their last numbers on the parts that still exist.
 */
export function mergeSizes(
  totals: SizeTotals,
  motion: MotionDocument | undefined,
  costs: SizeCosts | undefined,
  settled: boolean,
): DocumentSizes {
  if (costs && settled) return { ...totals, ...costs };
  const clips: ClipSizeEntry[] = [];
  const elements: Record<string, ElementSizeEntry> = {};
  const lastClips = new Map(costs?.clips.map((c) => [c.clipId, c]));
  for (const clip of motion?.clips ?? []) {
    const last = lastClips.get(clip.id);
    if (!last) continue;
    clips.push({
      ...last,
      targetKey: clipTargetOf(clip),
      name: clip.name,
      kind: clip.kind,
    });
  }
  if (motion) {
    const keys = new Set([
      ...motion.rigs.map((r) => targetKey(r.target)),
      ...motion.clips.map(clipTargetOf),
    ]);
    for (const key of keys) {
      const last = costs?.elements[key];
      const facts = elementFacts(motion, key);
      elements[key] = {
        ...(last ?? {
          targetKey: key,
          totalBytes: "not-known",
          meshBytes: "not-known",
          clipsBytes: "not-known",
          hasSharedPicture: false,
        }),
        ...facts,
        // The last 0 of a part that was not there yet would say it costs nothing.
        ...(facts.hasRig && last?.hasRig === false
          ? { meshBytes: "not-known" }
          : {}),
        ...(facts.clipCount > 0 && last?.clipCount === 0
          ? { clipsBytes: "not-known" }
          : {}),
      };
    }
  }
  const hadRigs = Object.values(costs?.elements ?? {}).some((e) => e.hasRig);
  const rigsBytes =
    (motion?.rigs.length ?? 0) === 0
      ? 0
      : costs && hadRigs
        ? costs.rigsBytes
        : "not-known";
  return { ...totals, rigsBytes, clips, elements };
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
  const before = computeSizeTotals(scene, motion, mergedFiles);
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
  const after = computeSizeTotals(scene, nextMotion, mergedFiles);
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
