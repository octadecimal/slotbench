import {
  Clip,
  MotionDocument,
  Rig,
  rigPictureKey,
  targetKey,
} from "@slotbench/motion";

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

function clipSubjectKey(clip: Clip): string {
  return clip.kind === "movement" ? targetKey(clip.target) : "scene";
}

function emptyMotion(): MotionDocument {
  return { schemaVersion: 1, rigs: [], clips: [] };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function duplicateNameConflict(
  clips: readonly Clip[],
  candidate: Clip,
  ignoreId?: string,
): boolean {
  const subject = clipSubjectKey(candidate);
  const trimmed = candidate.name.trim();
  return clips.some(
    (other) =>
      other.id !== ignoreId &&
      clipSubjectKey(other) === subject &&
      other.name.trim() === trimmed,
  );
}

function formatZodIssue(error: {
  readonly issues: readonly { readonly message: string }[];
}): string {
  return error.issues.map((issue) => issue.message).join("; ");
}

/**
 * Applies a single command to the motion document, validating every clip and rig
 * through @slotbench/motion schemas so future format fields pass through untouched.
 */
export function applyCommand(
  current: MotionDocument | undefined,
  command: DocumentCommand,
  options?: { readonly collapseEmptyToUndefined?: boolean },
): ApplyOutcome {
  const base = current ?? emptyMotion();

  switch (command.kind) {
    case "add-clip": {
      const parsedClip = Clip.safeParse(command.clip);
      if (!parsedClip.success) {
        return { ok: false, message: formatZodIssue(parsedClip.error) };
      }
      const clip = parsedClip.data;
      if (base.clips.some((existing) => existing.id === clip.id)) {
        return {
          ok: false,
          message: `A clip with id "${clip.id}" already exists.`,
        };
      }
      if (duplicateNameConflict(base.clips, clip)) {
        return {
          ok: false,
          message: `The subject already has a clip named "${clip.name.trim()}".`,
        };
      }
      let rigs = base.rigs;
      if (command.rig !== undefined) {
        const parsedRig = Rig.safeParse(command.rig);
        if (!parsedRig.success) {
          return { ok: false, message: formatZodIssue(parsedRig.error) };
        }
        const rig = parsedRig.data;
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
      return { ok: true, changed: true, motion: next };
    }

    case "rename-clip": {
      const trimmed = command.name.trim();
      if (trimmed.length === 0) {
        return { ok: false, message: "Clip name cannot be empty." };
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
      const renamedCandidate = { ...existing, name: trimmed };
      const parsed = Clip.safeParse(renamedCandidate);
      if (!parsed.success) {
        return { ok: false, message: formatZodIssue(parsed.error) };
      }
      const updated = parsed.data;
      if (duplicateNameConflict(base.clips, updated, existing.id)) {
        return {
          ok: false,
          message: `The subject already has a clip named "${trimmed}".`,
        };
      }
      if (sameJson(existing, updated)) {
        return { ok: true, changed: false, motion: current };
      }
      const next: MotionDocument = MotionDocument.parse({
        ...base,
        clips: base.clips.map((c, idx) => (idx === index ? updated : c)),
      });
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
      if (duplicateNameConflict(base.clips, updated, existing.id)) {
        return {
          ok: false,
          message: `The subject already has a clip named "${updated.name.trim()}".`,
        };
      }
      if (sameJson(existing, updated)) {
        return { ok: true, changed: false, motion: current };
      }
      const next: MotionDocument = MotionDocument.parse({
        ...base,
        clips: base.clips.map((c, idx) => (idx === index ? updated : c)),
      });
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
      const nextClips = base.clips.filter((_, idx) => idx !== index);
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
