import {
  Clip,
  MotionDocument,
  problems as motionProblems,
  Rig,
  rigPictureKey,
} from "@slotbench/motion";
import type { BuiltScene } from "@slotbench/scene";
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
  }
}
