import {
  Clip,
  Frames,
  MotionDocument,
  Movement,
  problems as motionProblems,
  Rig,
  rigPictureKey,
  Sequence,
  type Place,
} from "@slotbench/motion";
import type { BuiltScene } from "@slotbench/scene";
import { syncSheetInMotion } from "./frames-rules.js";
import {
  MOVEMENT_LOOP_MIN_GAP_MS,
  fixMovementLoop,
  movementHoldSliderRange,
  movementLengthSliderRange,
} from "./movement-rules.js";
import {
  BLOCK_MIN_LENGTH_MS,
  BLOCK_MIN_START_FROM_END_MS,
  SEQUENCE_DEFAULT_LENGTH_MS,
  SEQUENCE_MIN_LENGTH_MS,
  blockLengthSliderRange,
  blockStartSliderRange,
  defaultNewBlockLengthMs,
  freeMarkerName,
  freeSequenceBlockId,
  freeSequenceClipId,
  freeSequenceName,
  sequenceLengthSliderRange,
} from "./sequence-rules.js";
import {
  clipPictureIds,
  motionPictureIds,
  rigPictureIds,
  type PictureFile,
} from "./store.js";

export type DocumentCommand =
  | { readonly kind: "add-clip"; readonly clip: Clip; readonly rig?: Rig }
  | {
      readonly kind: "rename-clip";
      readonly clipId: string;
      readonly name: string;
    }
  | {
      readonly kind: "change-clip";
      readonly clipId: string;
      readonly clip: Clip;
    }
  | { readonly kind: "remove-clip"; readonly clipId: string }
  | { readonly kind: "set-rig"; readonly rig: Rig }
  | {
      readonly kind: "remove-rig";
      readonly target: Rig["target"];
      readonly variantId: string;
    }
  | {
      readonly kind: "create-sequence";
      readonly clipId?: string;
      readonly name?: string;
      readonly length?: number;
    }
  | {
      readonly kind: "set-sequence-length";
      readonly clipId: string;
      readonly length: number;
    }
  | {
      readonly kind: "add-sequence-block";
      readonly clipId: string;
      readonly blockId?: string;
      readonly targetClipId: string;
      readonly start: number;
      readonly length?: number;
      readonly place?: Place;
    }
  | {
      readonly kind: "move-sequence-block";
      readonly clipId: string;
      readonly blockId: string;
      readonly start: number;
    }
  | {
      readonly kind: "resize-sequence-block";
      readonly clipId: string;
      readonly blockId: string;
      readonly length: number;
    }
  | {
      readonly kind: "set-sequence-block-place";
      readonly clipId: string;
      readonly blockId: string;
      readonly place: Place | undefined;
    }
  | {
      readonly kind: "remove-sequence-block";
      readonly clipId: string;
      readonly blockId: string;
    }
  | {
      readonly kind: "add-sequence-marker";
      readonly clipId: string;
      readonly at: number;
      readonly name?: string;
    }
  | {
      readonly kind: "move-sequence-marker";
      readonly clipId: string;
      readonly markerIndex: number;
      readonly at: number;
    }
  | {
      readonly kind: "rename-sequence-marker";
      readonly clipId: string;
      readonly markerIndex: number;
      readonly name: string;
    }
  | {
      readonly kind: "remove-sequence-marker";
      readonly clipId: string;
      readonly markerIndex: number;
    }
  | {
      readonly kind: "set-movement-length";
      readonly clipId: string;
      readonly length: number;
    }
  | {
      readonly kind: "set-movement-strength";
      readonly clipId: string;
      readonly strength: number;
    }
  | {
      readonly kind: "set-movement-hold";
      readonly clipId: string;
      readonly hold: number;
    }
  | {
      readonly kind: "set-movement-easing";
      readonly clipId: string;
      readonly easing: Movement["easing"];
    }
  | {
      readonly kind: "set-movement-loop";
      readonly clipId: string;
      readonly loop: Movement["loop"] | undefined;
    }
  | {
      readonly kind: "update-frames-clip";
      readonly clipId: string;
      readonly sheet?: string;
      readonly count?: number;
      readonly columns?: number;
      readonly fps?: number;
      readonly length?: number;
    };

export type CommandResult =
  | { readonly ok: true; readonly changed: boolean }
  | { readonly ok: false; readonly message: string };

export type ApplyOutcome =
  | {
      readonly ok: true;
      readonly changed: boolean;
      readonly motion: MotionDocument | undefined;
    }
  | { readonly ok: false; readonly message: string };

function emptyMotion(): MotionDocument {
  return { schemaVersion: 1, rigs: [], clips: [] };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface SequenceUsage {
  readonly sequenceId: string;
  readonly sequenceName: string;
  readonly count: number;
}

/**
 * Computes the remaining `scene.animation.pictures` after moving from `previousMotion`
 * to `nextMotion`: any picture ID referenced by `previousMotion` that is no longer
 * referenced by `nextMotion` is removed in the same edit step (and restored by Undo).
 */
export function pruneAnimationPictures(
  scene: BuiltScene,
  previousMotion: MotionDocument | undefined,
  nextMotion: MotionDocument | undefined,
): string[] {
  const existing = scene.animation?.pictures ?? [];
  if (existing.length === 0) return [];
  const prevIds = motionPictureIds(previousMotion);
  const nextIds = motionPictureIds(nextMotion);
  return existing.filter((id) => nextIds.has(id) || !prevIds.has(id));
}

export function shouldCollapseEmptyMotion(
  scene: BuiltScene,
  previousMotion: MotionDocument | undefined,
  nextMotion: MotionDocument | undefined,
  modifiesRigs: boolean,
): boolean {
  if (nextMotion === undefined) return true;
  if (nextMotion.clips.length > 0 || nextMotion.rigs.length > 0) return false;
  if (scene.animation === undefined) return true;
  const remainingPictures = pruneAnimationPictures(
    scene,
    previousMotion,
    nextMotion,
  );
  return (
    remainingPictures.length === 0 &&
    (modifiesRigs || scene.animation.fitted.length === 0)
  );
}

/** Lists every sequence in `motion` that plays `clipId`, with how many blocks use it. */
export function sequencesUsingClip(
  motion: MotionDocument | undefined,
  clipId: string,
): readonly SequenceUsage[] {
  if (!motion) return [];
  const usages: SequenceUsage[] = [];
  for (const clip of motion.clips) {
    if (clip.kind !== "sequence") continue;
    const count = clip.blocks.filter((b) => b.clipId === clipId).length;
    if (count > 0) {
      usages.push({ sequenceId: clip.id, sequenceName: clip.name, count });
    }
  }
  return usages;
}

/** Delegates duplicate clip ID and clip name checks to @slotbench/motion's problems(). */
function clipIdentityProblem(
  candidate: MotionDocument,
): { readonly code: string; readonly message: string } | undefined {
  const issue = motionProblems(candidate).find(
    (p) => p.code === "duplicate-clip" || p.code === "duplicate-clip-name",
  );
  return issue ? { code: issue.code, message: issue.message } : undefined;
}

function formatZodIssue(error: {
  readonly issues: readonly { readonly message: string }[];
}): string {
  return error.issues.map((issue) => issue.message).join("; ");
}

function checkPicturesExist(
  ids: Iterable<string>,
  pictureFiles: Readonly<Record<string, PictureFile>> | undefined,
): string | undefined {
  if (!pictureFiles) return undefined;
  for (const id of ids) {
    if (!Object.hasOwn(pictureFiles, id)) {
      return `Picture "${id}" does not exist.`;
    }
  }
  return undefined;
}

/**
 * Applies a single command to the motion document, validating every clip and rig
 * through @slotbench/motion schemas and shared problems() rules.
 */
export function applyCommand(
  current: MotionDocument | undefined,
  command: DocumentCommand,
  options?: {
    readonly collapseEmptyToUndefined?: boolean;
    readonly pictureFiles?: Readonly<Record<string, PictureFile>>;
    readonly subjectName?: string;
    readonly grid?: { readonly columns: number; readonly rows: number };
    readonly committedMotion?: MotionDocument | undefined;
  },
): ApplyOutcome {
  const base = current ?? emptyMotion();

  switch (command.kind) {
    case "add-clip": {
      const parsedClip = Clip.safeParse(command.clip);
      if (!parsedClip.success) {
        return { ok: false, message: formatZodIssue(parsedClip.error) };
      }
      const clip = parsedClip.data;
      const missingClipPic = checkPicturesExist(
        clipPictureIds(clip),
        options?.pictureFiles,
      );
      if (missingClipPic !== undefined) {
        return { ok: false, message: missingClipPic };
      }
      let rigs = base.rigs;
      if (command.rig !== undefined) {
        const parsedRig = Rig.safeParse(command.rig);
        if (!parsedRig.success) {
          return { ok: false, message: formatZodIssue(parsedRig.error) };
        }
        const rig = parsedRig.data;
        const missingRigPic = checkPicturesExist(
          rigPictureIds(rig),
          options?.pictureFiles,
        );
        if (missingRigPic !== undefined) {
          return { ok: false, message: missingRigPic };
        }
        const key = rigPictureKey(rig.target, rig.variant.id);
        const existingIndex = rigs.findIndex(
          (item) => rigPictureKey(item.target, item.variant.id) === key,
        );
        rigs =
          existingIndex === -1
            ? [...rigs, rig]
            : rigs.map((item, idx) => (idx === existingIndex ? rig : item));
      }
      const next: MotionDocument = MotionDocument.parse({
        ...base,
        rigs,
        clips: [...base.clips, clip],
      });
      const conflict = clipIdentityProblem(next);
      if (conflict !== undefined) {
        return { ok: false, message: conflict.message };
      }
      return { ok: true, changed: true, motion: next };
    }

    case "rename-clip": {
      const trimmed = command.name.trim();
      if (trimmed.length === 0) {
        return { ok: false, message: "A clip needs a name." };
      }
      const index = base.clips.findIndex((c) => c.id === command.clipId);
      if (index === -1) {
        return {
          ok: false,
          message: `Clip "${command.clipId}" was not found.`,
        };
      }
      const existing = base.clips[index];
      if (!existing) {
        return {
          ok: false,
          message: `Clip "${command.clipId}" was not found.`,
        };
      }
      const parsed = Clip.safeParse({ ...existing, name: trimmed });
      if (!parsed.success) {
        return { ok: false, message: formatZodIssue(parsed.error) };
      }
      const updated = parsed.data;
      if (sameJson(existing, updated)) {
        return { ok: true, changed: false, motion: current };
      }
      const next: MotionDocument = MotionDocument.parse({
        ...base,
        clips: base.clips.map((c, idx) => (idx === index ? updated : c)),
      });
      const conflict = clipIdentityProblem(next);
      if (conflict !== undefined) {
        if (conflict.code === "duplicate-clip-name") {
          const subject = options?.subjectName ?? "This subject";
          return {
            ok: false,
            message: `${subject} already has a clip named “${trimmed}”.`,
          };
        }
        return { ok: false, message: conflict.message };
      }
      return { ok: true, changed: true, motion: next };
    }

    case "change-clip": {
      const index = base.clips.findIndex((c) => c.id === command.clipId);
      if (index === -1) {
        return {
          ok: false,
          message: `Clip "${command.clipId}" was not found.`,
        };
      }
      const existing = base.clips[index];
      if (!existing) {
        return {
          ok: false,
          message: `Clip "${command.clipId}" was not found.`,
        };
      }
      const parsed = Clip.safeParse(command.clip);
      if (!parsed.success) {
        return { ok: false, message: formatZodIssue(parsed.error) };
      }
      const updated = parsed.data;
      if (updated.id !== command.clipId) {
        return {
          ok: false,
          message: `Changed clip id "${updated.id}" must match "${command.clipId}".`,
        };
      }
      const missingPic = checkPicturesExist(
        clipPictureIds(updated),
        options?.pictureFiles,
      );
      if (missingPic !== undefined) {
        return { ok: false, message: missingPic };
      }
      if (sameJson(existing, updated)) {
        return { ok: true, changed: false, motion: current };
      }
      const next: MotionDocument = MotionDocument.parse({
        ...base,
        clips: base.clips.map((c, idx) => (idx === index ? updated : c)),
      });
      const conflict = clipIdentityProblem(next);
      if (conflict !== undefined) {
        return { ok: false, message: conflict.message };
      }
      return { ok: true, changed: true, motion: next };
    }

    case "remove-clip": {
      const index = base.clips.findIndex((c) => c.id === command.clipId);
      if (index === -1) {
        return {
          ok: false,
          message: `Clip "${command.clipId}" was not found.`,
        };
      }
      const nextClips = base.clips
        .filter((_, idx) => idx !== index)
        .map((c) =>
          c.kind === "sequence" &&
          c.blocks.some((b) => b.clipId === command.clipId)
            ? {
                ...c,
                blocks: c.blocks.filter((b) => b.clipId !== command.clipId),
              }
            : c,
        );
      if (
        options?.collapseEmptyToUndefined &&
        nextClips.length === 0 &&
        base.rigs.length === 0
      ) {
        return { ok: true, changed: true, motion: undefined };
      }
      const next: MotionDocument = MotionDocument.parse({
        ...base,
        clips: nextClips,
      });
      return { ok: true, changed: true, motion: next };
    }

    case "set-rig": {
      const parsed = Rig.safeParse(command.rig);
      if (!parsed.success) {
        return { ok: false, message: formatZodIssue(parsed.error) };
      }
      const rig = parsed.data;
      const missingRigPic = checkPicturesExist(
        rigPictureIds(rig),
        options?.pictureFiles,
      );
      if (missingRigPic !== undefined) {
        return { ok: false, message: missingRigPic };
      }
      const key = rigPictureKey(rig.target, rig.variant.id);
      const index = base.rigs.findIndex(
        (item) => rigPictureKey(item.target, item.variant.id) === key,
      );
      if (index !== -1 && sameJson(base.rigs[index], rig)) {
        return { ok: true, changed: false, motion: current };
      }
      const rigs =
        index === -1
          ? [...base.rigs, rig]
          : base.rigs.map((item, idx) => (idx === index ? rig : item));
      const next: MotionDocument = MotionDocument.parse({
        ...base,
        rigs,
      });
      return { ok: true, changed: true, motion: next };
    }

    case "remove-rig": {
      const key = rigPictureKey(command.target, command.variantId);
      const index = base.rigs.findIndex(
        (item) => rigPictureKey(item.target, item.variant.id) === key,
      );
      if (index === -1) {
        return { ok: false, message: "Rig was not found." };
      }
      const nextRigs = base.rigs.filter((_, idx) => idx !== index);
      if (
        options?.collapseEmptyToUndefined &&
        nextRigs.length === 0 &&
        base.clips.length === 0
      ) {
        return { ok: true, changed: true, motion: undefined };
      }
      const next: MotionDocument = MotionDocument.parse({
        ...base,
        rigs: nextRigs,
      });
      return { ok: true, changed: true, motion: next };
    }

    case "create-sequence": {
      const id = command.clipId ?? freeSequenceClipId(base);
      const name = (command.name ?? freeSequenceName(base)).trim();
      if (name.length === 0) {
        return { ok: false, message: "A clip needs a name." };
      }
      const length = command.length ?? SEQUENCE_DEFAULT_LENGTH_MS;
      if (!Number.isInteger(length) || length < SEQUENCE_MIN_LENGTH_MS) {
        return {
          ok: false,
          message: !Number.isInteger(length)
            ? "Sequence length must be whole milliseconds."
            : "A sequence lasts at least 1.0 s.",
        };
      }
      const parsed = Sequence.safeParse({
        kind: "sequence",
        id,
        name,
        length,
        blocks: [],
        markers: [],
      });
      if (!parsed.success) {
        return { ok: false, message: formatZodIssue(parsed.error) };
      }
      const next: MotionDocument = MotionDocument.parse({
        ...base,
        clips: [...base.clips, parsed.data],
      });
      const conflict = clipIdentityProblem(next);
      if (conflict !== undefined) {
        return { ok: false, message: conflict.message };
      }
      return { ok: true, changed: true, motion: next };
    }

    case "set-sequence-length": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      if (!Number.isInteger(command.length)) {
        return {
          ok: false,
          message: "Sequence length must be whole milliseconds.",
        };
      }
      const committedSeq = findSequence(
        options?.committedMotion ?? base,
        command.clipId,
      );
      const rangeSeq = committedSeq.ok ? committedSeq.seq : seq;
      const range = sequenceLengthSliderRange(rangeSeq);
      if (command.length < range.min) {
        const contentFloor = Math.max(
          0,
          ...rangeSeq.blocks.map((b) => b.start + BLOCK_MIN_START_FROM_END_MS),
          ...rangeSeq.markers.map((m) => m.at),
        );
        return {
          ok: false,
          message:
            command.length < contentFloor
              ? "The sequence can’t be shorter than its blocks or markers."
              : "A sequence lasts at least 1.0 s.",
        };
      }
      if (command.length > range.max) {
        return {
          ok: false,
          message: `A sequence lasts at most ${(range.max / 1000).toFixed(1)} s.`,
        };
      }
      const updated = { ...seq, length: command.length };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "add-sequence-block": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      const targetClip = base.clips.find((c) => c.id === command.targetClipId);
      if (!targetClip) {
        return {
          ok: false,
          message: `Clip "${command.targetClipId}" was not found.`,
        };
      }
      if (targetClip.kind === "sequence") {
        return {
          ok: false,
          message: "A sequence cannot contain another sequence.",
        };
      }
      const maxStart = seq.length - BLOCK_MIN_START_FROM_END_MS;
      if (!Number.isInteger(command.start)) {
        return {
          ok: false,
          message: "Block start must be whole milliseconds.",
        };
      }
      if (command.start < 0 || command.start > maxStart) {
        return {
          ok: false,
          message:
            "A block must start at least 0.1 s before the end of the sequence.",
        };
      }
      const length =
        command.length ??
        defaultNewBlockLengthMs(targetClip, command.start, seq.length);
      if (!Number.isInteger(length)) {
        return {
          ok: false,
          message: "Block length must be whole milliseconds.",
        };
      }
      const maxLength = seq.length - command.start;
      if (length < BLOCK_MIN_LENGTH_MS || length > maxLength) {
        return {
          ok: false,
          message:
            "A block must last at least 0.1 s and at most to the end of the sequence.",
        };
      }
      const placeError = validateBlockPlace(
        targetClip,
        command.place,
        options?.grid,
      );
      if (placeError !== undefined) {
        return { ok: false, message: placeError };
      }
      const blockId = command.blockId ?? freeSequenceBlockId(seq);
      const newBlock = {
        id: blockId,
        clipId: targetClip.id,
        start: command.start,
        length,
        ...(command.place !== undefined ? { place: command.place } : {}),
      };
      const updated = {
        ...seq,
        blocks: [...seq.blocks, newBlock],
      };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "move-sequence-block": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      const blockIndex = seq.blocks.findIndex((b) => b.id === command.blockId);
      const block = seq.blocks[blockIndex];
      if (blockIndex === -1 || !block) {
        return {
          ok: false,
          message: `Block "${command.blockId}" was not found.`,
        };
      }
      const committedSeq = findSequence(
        options?.committedMotion ?? base,
        command.clipId,
      );
      const rangeSeq = committedSeq.ok ? committedSeq.seq : seq;
      const rangeBlock =
        rangeSeq.blocks.find((b) => b.id === command.blockId) ?? block;
      const startRange = blockStartSliderRange(rangeSeq, rangeBlock);
      if (!Number.isInteger(command.start)) {
        return {
          ok: false,
          message: "Block start must be whole milliseconds.",
        };
      }
      if (command.start < startRange.min || command.start > startRange.max) {
        return {
          ok: false,
          message:
            "A block must start at least 0.1 s before the end of the sequence.",
        };
      }
      const updated = {
        ...seq,
        blocks: seq.blocks.map((b, idx) =>
          idx === blockIndex ? { ...b, start: command.start } : b,
        ),
      };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "resize-sequence-block": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      const blockIndex = seq.blocks.findIndex((b) => b.id === command.blockId);
      const block = seq.blocks[blockIndex];
      if (blockIndex === -1 || !block) {
        return {
          ok: false,
          message: `Block "${command.blockId}" was not found.`,
        };
      }
      const committedSeq = findSequence(
        options?.committedMotion ?? base,
        command.clipId,
      );
      const rangeSeq = committedSeq.ok ? committedSeq.seq : seq;
      const rangeBlock =
        rangeSeq.blocks.find((b) => b.id === command.blockId) ?? block;
      const lenRange = blockLengthSliderRange(rangeSeq, rangeBlock);
      const maxLength = Math.min(lenRange.max, seq.length - block.start);
      if (!Number.isInteger(command.length)) {
        return {
          ok: false,
          message: "Block length must be whole milliseconds.",
        };
      }
      if (command.length < lenRange.min || command.length > maxLength) {
        return {
          ok: false,
          message:
            "A block must last at least 0.1 s and at most to the end of the sequence.",
        };
      }
      const updated = {
        ...seq,
        blocks: seq.blocks.map((b, idx) =>
          idx === blockIndex ? { ...b, length: command.length } : b,
        ),
      };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "set-sequence-block-place": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      const blockIndex = seq.blocks.findIndex((b) => b.id === command.blockId);
      const block = seq.blocks[blockIndex];
      if (blockIndex === -1 || !block) {
        return {
          ok: false,
          message: `Block "${command.blockId}" was not found.`,
        };
      }
      const targetClip = base.clips.find((c) => c.id === block.clipId);
      const placeError = validateBlockPlace(
        targetClip,
        command.place,
        options?.grid,
      );
      if (placeError !== undefined) {
        return { ok: false, message: placeError };
      }
      const updated = {
        ...seq,
        blocks: seq.blocks.map((b, idx) => {
          if (idx !== blockIndex) return b;
          const nextBlock = { ...b };
          if (command.place !== undefined) {
            nextBlock.place = command.place;
          } else {
            delete nextBlock.place;
          }
          return nextBlock;
        }),
      };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "remove-sequence-block": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      if (!seq.blocks.some((b) => b.id === command.blockId)) {
        return {
          ok: false,
          message: `Block "${command.blockId}" was not found.`,
        };
      }
      const updated = {
        ...seq,
        blocks: seq.blocks.filter((b) => b.id !== command.blockId),
      };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "add-sequence-marker": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      const name = (command.name ?? freeMarkerName(seq)).trim();
      if (name.length === 0) {
        return { ok: false, message: "A marker needs a name." };
      }
      if (seq.markers.some((m) => m.name.trim() === name)) {
        return {
          ok: false,
          message: `This sequence already has a marker named “${name}”.`,
        };
      }
      if (!Number.isInteger(command.at)) {
        return {
          ok: false,
          message: "Marker time must be whole milliseconds.",
        };
      }
      if (command.at < 0 || command.at > seq.length) {
        return {
          ok: false,
          message: "A marker cannot follow the sequence end.",
        };
      }
      const updated = {
        ...seq,
        markers: [...seq.markers, { name, at: command.at }],
      };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "move-sequence-marker": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      if (
        !Number.isInteger(command.markerIndex) ||
        command.markerIndex < 0 ||
        command.markerIndex >= seq.markers.length
      ) {
        return { ok: false, message: "Marker was not found." };
      }
      if (!Number.isInteger(command.at)) {
        return {
          ok: false,
          message: "Marker time must be whole milliseconds.",
        };
      }
      if (command.at < 0 || command.at > seq.length) {
        return {
          ok: false,
          message: "A marker cannot follow the sequence end.",
        };
      }
      const updated = {
        ...seq,
        markers: seq.markers.map((m, idx) =>
          idx === command.markerIndex ? { ...m, at: command.at } : m,
        ),
      };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "rename-sequence-marker": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      if (
        !Number.isInteger(command.markerIndex) ||
        command.markerIndex < 0 ||
        command.markerIndex >= seq.markers.length
      ) {
        return { ok: false, message: "Marker was not found." };
      }
      const trimmed = command.name.trim();
      if (trimmed.length === 0) {
        return { ok: false, message: "A marker needs a name." };
      }
      if (
        seq.markers.some(
          (m, idx) => idx !== command.markerIndex && m.name.trim() === trimmed,
        )
      ) {
        return {
          ok: false,
          message: `This sequence already has a marker named “${trimmed}”.`,
        };
      }
      const updated = {
        ...seq,
        markers: seq.markers.map((m, idx) =>
          idx === command.markerIndex ? { ...m, name: trimmed } : m,
        ),
      };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "remove-sequence-marker": {
      const found = findSequence(base, command.clipId);
      if (!found.ok) return found;
      const { seq, index } = found;
      if (
        !Number.isInteger(command.markerIndex) ||
        command.markerIndex < 0 ||
        command.markerIndex >= seq.markers.length
      ) {
        return { ok: false, message: "Marker was not found." };
      }
      const updated = {
        ...seq,
        markers: seq.markers.filter((_, idx) => idx !== command.markerIndex),
      };
      return replaceSequenceAt(current, base, index, seq, updated);
    }

    case "set-movement-length": {
      const found = findMovement(base, command.clipId);
      if (!found.ok) return found;
      const { movement, index } = found;
      if (!Number.isFinite(command.length) || command.length <= 0) {
        return { ok: false, message: "Length must be positive." };
      }
      const committed = findMovement(
        options?.committedMotion ?? base,
        command.clipId,
      );
      const baseline = committed.ok ? committed.movement : movement;
      const range = movementLengthSliderRange(baseline);
      if (command.length < range.min || command.length > range.max) {
        return {
          ok: false,
          message: `Length must be between ${(range.min / 1000).toFixed(1)} and ${(range.max / 1000).toFixed(1)} s.`,
        };
      }
      const nextLoop = fixMovementLoop(command.length, movement.hold, baseline);
      const updated = withoutLoop(
        { ...movement, length: command.length },
        nextLoop,
      );
      return replaceMovementAt(current, base, index, movement, updated);
    }

    case "set-movement-hold": {
      const found = findMovement(base, command.clipId);
      if (!found.ok) return found;
      const { movement, index } = found;
      if (!Number.isFinite(command.hold) || command.hold < 0) {
        return { ok: false, message: "Hold must be 0 or more." };
      }
      const committed = findMovement(
        options?.committedMotion ?? base,
        command.clipId,
      );
      const baseline = committed.ok ? committed.movement : movement;
      const range = movementHoldSliderRange(baseline);
      if (command.hold < range.min || command.hold > range.max) {
        return {
          ok: false,
          message: `Hold must be between ${(range.min / 1000).toFixed(1)} and ${(range.max / 1000).toFixed(1)} s.`,
        };
      }
      const nextLoop = fixMovementLoop(movement.length, command.hold, baseline);
      const updated = withoutLoop(
        { ...movement, hold: command.hold },
        nextLoop,
      );
      return replaceMovementAt(current, base, index, movement, updated);
    }

    case "set-movement-strength": {
      const found = findMovement(base, command.clipId);
      if (!found.ok) return found;
      const { movement, index } = found;
      return replaceMovementAt(current, base, index, movement, {
        ...movement,
        strength: command.strength,
      });
    }

    case "set-movement-easing": {
      const found = findMovement(base, command.clipId);
      if (!found.ok) return found;
      const { movement, index } = found;
      return replaceMovementAt(current, base, index, movement, {
        ...movement,
        easing: command.easing,
      });
    }

    case "set-movement-loop": {
      const found = findMovement(base, command.clipId);
      if (!found.ok) return found;
      const { movement, index } = found;
      if (command.loop === undefined) {
        return replaceMovementAt(
          current,
          base,
          index,
          movement,
          withoutLoop(movement, undefined),
        );
      }
      const committed = findMovement(
        options?.committedMotion ?? base,
        command.clipId,
      );
      const baseline = committed.ok ? committed.movement : movement;
      if (
        baseline.loop &&
        command.loop.start === baseline.loop.start &&
        command.loop.end === baseline.loop.end
      ) {
        return replaceMovementAt(current, base, index, movement, {
          ...movement,
          loop: baseline.loop,
        });
      }
      const fullTime = movement.length + movement.hold;
      if (
        !Number.isFinite(command.loop.start) ||
        !Number.isFinite(command.loop.end) ||
        command.loop.start < 0 ||
        command.loop.end > fullTime
      ) {
        return {
          ok: false,
          message: "Loop ends must stay within the clip's full time.",
        };
      }
      if (command.loop.end - command.loop.start < MOVEMENT_LOOP_MIN_GAP_MS) {
        return {
          ok: false,
          message: "Loop ends must be at least 0.2 s apart.",
        };
      }
      return replaceMovementAt(
        current,
        base,
        index,
        movement,
        withoutLoop(movement, command.loop),
      );
    }

    case "update-frames-clip": {
      const index = base.clips.findIndex((c) => c.id === command.clipId);
      const existing = base.clips[index];
      if (index === -1 || !existing || existing.kind !== "frames") {
        return {
          ok: false,
          message: `Frames clip "${command.clipId}" was not found.`,
        };
      }
      const nextSheet = command.sheet ?? existing.sheet;
      const nextCount = command.count ?? existing.count;
      const nextColumns = command.columns ?? existing.columns;
      const nextFps = command.fps ?? existing.fps;
      const nextLength = command.length ?? existing.length;
      const parsed = Frames.safeParse({
        ...existing,
        sheet: nextSheet,
        count: nextCount,
        columns: nextColumns,
        fps: nextFps,
        length: nextLength,
      });
      if (!parsed.success) {
        return { ok: false, message: formatZodIssue(parsed.error) };
      }
      const updated = parsed.data;
      const missingPic = checkPicturesExist(
        clipPictureIds(updated),
        options?.pictureFiles,
      );
      if (missingPic !== undefined) {
        return { ok: false, message: missingPic };
      }
      const withUpdatedClip: MotionDocument = {
        ...base,
        clips: base.clips.map((c, idx) => (idx === index ? updated : c)),
      };
      const synced = syncSheetInMotion(withUpdatedClip, existing.sheet, {
        sheet: updated.sheet,
        count: updated.count,
        columns: updated.columns,
        fps: updated.fps,
        length: updated.length,
      });
      if (sameJson(base, synced)) {
        return { ok: true, changed: false, motion: current };
      }
      return { ok: true, changed: true, motion: MotionDocument.parse(synced) };
    }
  }
}

function withoutLoop(
  movement: Movement,
  nextLoop: Movement["loop"] | undefined,
): Movement {
  const copy: Movement = { ...movement };
  if (nextLoop === undefined) {
    delete copy.loop;
  } else {
    copy.loop = nextLoop;
  }
  return copy;
}

function findMovement(
  base: MotionDocument,
  clipId: string,
):
  | { readonly ok: true; readonly movement: Movement; readonly index: number }
  | { readonly ok: false; readonly message: string } {
  const index = base.clips.findIndex((c) => c.id === clipId);
  const clip = base.clips[index];
  if (index === -1 || !clip || clip.kind !== "movement") {
    return { ok: false, message: `Movement "${clipId}" was not found.` };
  }
  return { ok: true, movement: clip, index };
}

function replaceMovementAt(
  current: MotionDocument | undefined,
  base: MotionDocument,
  index: number,
  existing: Movement,
  candidate: Movement,
): ApplyOutcome {
  const parsed = Movement.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, message: formatZodIssue(parsed.error) };
  }
  const updated: Movement = {
    ...parsed.data,
    ...(candidate.whole === existing.whole && existing.whole !== undefined
      ? { whole: existing.whole }
      : {}),
    ...(candidate.bones === existing.bones ? { bones: existing.bones } : {}),
    ...(candidate.pictures === existing.pictures &&
    existing.pictures !== undefined
      ? { pictures: existing.pictures }
      : {}),
  };
  if (sameJson(existing, updated)) {
    return { ok: true, changed: false, motion: current };
  }
  const next: MotionDocument = {
    ...base,
    clips: base.clips.map((c, idx) => (idx === index ? updated : c)),
  };
  return { ok: true, changed: true, motion: next };
}

function findSequence(
  base: MotionDocument,
  clipId: string,
):
  | { readonly ok: true; readonly seq: Sequence; readonly index: number }
  | { readonly ok: false; readonly message: string } {
  const index = base.clips.findIndex((c) => c.id === clipId);
  const clip = base.clips[index];
  if (index === -1 || !clip || clip.kind !== "sequence") {
    return { ok: false, message: `Sequence "${clipId}" was not found.` };
  }
  return { ok: true, seq: clip, index };
}

function validateBlockPlace(
  targetClip: Clip | undefined,
  place: Place | undefined,
  grid?: { readonly columns: number; readonly rows: number },
): string | undefined {
  if (place?.kind === "reel" && grid !== undefined) {
    if (
      !Number.isInteger(place.column) ||
      !Number.isInteger(place.row) ||
      place.column < 0 ||
      place.column >= grid.columns ||
      place.row < 0 ||
      place.row >= grid.rows
    ) {
      return "That reel place is outside the scene’s grid.";
    }
  }
  if (!targetClip) return undefined;
  if (targetClip.kind === "movement") {
    if (targetClip.target.kind === "symbol") {
      if (place?.kind !== "reel" && place?.kind !== "game") {
        return "A symbol movement block needs a fixed reel or game place.";
      }
      return undefined;
    }
    if (place !== undefined) {
      return "An element movement plays where its element is.";
    }
    return undefined;
  }
  if (targetClip.kind === "effect" || targetClip.kind === "frames") {
    if (targetClip.place.kind === "game") {
      if (place?.kind !== "reel" && place?.kind !== "game") {
        return "A game-placed clip needs a fixed reel or game place.";
      }
      return undefined;
    }
    if (place !== undefined) {
      return "This clip already has its own place.";
    }
  }
  return undefined;
}

function replaceSequenceAt(
  current: MotionDocument | undefined,
  base: MotionDocument,
  index: number,
  existing: Sequence,
  candidate: Sequence,
): ApplyOutcome {
  const parsed = Sequence.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, message: formatZodIssue(parsed.error) };
  }
  const updated = parsed.data;
  if (sameJson(existing, updated)) {
    return { ok: true, changed: false, motion: current };
  }
  const next: MotionDocument = {
    ...base,
    clips: base.clips.map((c, idx) => (idx === index ? updated : c)),
  };
  return { ok: true, changed: true, motion: next };
}
