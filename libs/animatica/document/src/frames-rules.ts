import type { Frames, LiveEffect, MotionDocument } from "@slotbench/motion";
import { Id, type BuiltScene } from "@slotbench/scene";
import { z } from "zod";

export const FRAMES_COUNT_MIN = 4;
export const FRAMES_COUNT_MAX = 12;
export const FRAMES_SPEED_MIN = 6;
export const FRAMES_SPEED_MAX = 30;
export const FRAMES_SIZE_MIN = 32;
export const FRAMES_SIZE_MAX = 320;
export const FRAMES_SIZE_STEP = 8;

export const FRAMES_SUBJECT_MAX_CHARS = 200;
export const SCENE_ART_FIELD_MAX_CHARS = 240;

/**
 * Starting values for newly created frames clips.
 * Kept in one place so burst defaults can be tuned by eye later.
 */
export const FRAMES_DEFAULTS = {
  turn: {
    count: 8,
    fps: 16,
    size: 64,
    repeat: true,
    defaultName: "coin turn",
  },
  burst: {
    count: 6,
    fps: 12,
    size: 160,
    repeat: false,
    defaultName: "splash",
  },
} as const;

export const SCENE_ART_EXAMPLES: readonly (readonly [string, string])[] = [
  [
    "Cartoon, dark outlines",
    "Cartoon with dark outlines, bright even light, strong contrast.",
  ],
  [
    "Soft painting",
    "Soft painting without outlines, warm light from above, gentle contrast.",
  ],
  [
    "Flat shapes",
    "Flat shapes without outlines or shading, clear bright colors.",
  ],
];

export const FramesKindSchema = z.enum(["turn", "burst"]);
export type FramesKind = z.infer<typeof FramesKindSchema>;

export const ANIMATICA_SOURCE_FILE_PATTERN =
  /^animatica-source-[0-9a-f]{8,64}\.png$/;

/**
 * Optional scene art description schema. A scene will later bring an optional `art`
 * field with these six keys (each up to 240 chars); this slice stores only `style`.
 */
export const SceneArtSchema = z.strictObject({
  style: z.string().trim().min(1).max(SCENE_ART_FIELD_MAX_CHARS),
  line: z.string().trim().min(1).max(SCENE_ART_FIELD_MAX_CHARS).optional(),
  form: z.string().trim().min(1).max(SCENE_ART_FIELD_MAX_CHARS).optional(),
  material: z.string().trim().min(1).max(SCENE_ART_FIELD_MAX_CHARS).optional(),
  light: z.string().trim().min(1).max(SCENE_ART_FIELD_MAX_CHARS).optional(),
  colors: z.string().trim().min(1).max(SCENE_ART_FIELD_MAX_CHARS).optional(),
});
export type SceneArt = z.infer<typeof SceneArtSchema>;

export const FramesSourceSchema = z
  .strictObject({
    file: z.string().regex(ANIMATICA_SOURCE_FILE_PATTERN),
    frames: z.number().int().min(1).max(64),
    columns: z.number().int().min(1).max(64),
    frameWidth: z.number().int().min(1).max(4096),
    frameHeight: z.number().int().min(1).max(4096),
    maxVisibleSide: z.number().int().min(1).max(4096),
  })
  .refine((s) => s.columns <= s.frames, {
    path: ["columns"],
    error: "Source columns must not exceed source frame count.",
  });
export type FramesSourceMeta = z.infer<typeof FramesSourceSchema>;

export const FramesSheetRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  sheet: Id,
  kind: FramesKindSchema,
  subject: z.string().trim().min(1).max(FRAMES_SUBJECT_MAX_CHARS),
  art: z.strictObject({
    style: z.string().trim().min(1).max(SCENE_ART_FIELD_MAX_CHARS),
  }),
  seed: z.number().int().min(0).max(0xffffffff),
  source: FramesSourceSchema,
  count: z.number().int().min(FRAMES_COUNT_MIN).max(FRAMES_COUNT_MAX),
  size: z.number().int().min(FRAMES_SIZE_MIN).max(FRAMES_SIZE_MAX),
});
export type FramesSheetRecord = z.infer<typeof FramesSheetRecordSchema>;

/** Deterministic filename for a frames source PNG in `scene/art/`. */
export function makeFramesSourceFileName(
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
  return `animatica-source-${shortHash}.png`;
}

/**
 * Format invariant for frames clips:
 * `length` (ms) always equals the exact duration of `count` pictures at `fps` frames per second.
 * - Changing Pictures (`count`) NEVER changes `length`: `fps = (count * 1000) / length` exact (even below 6 or above 30).
 * - Changing Speed (`fps`, clamped to the Speed slider's [6, 30]) NEVER changes `count` and updates `length = framesLengthMs(count, fps)`.
 */
export function framesLengthMs(count: number, fps: number): number {
  return Math.round((count / fps) * 1000);
}

export function framesTimingForCount(
  current: {
    readonly count: number;
    readonly fps: number;
    readonly length: number;
  },
  nextCount: number,
): { readonly count: number; readonly fps: number; readonly length: number } {
  const count = Math.max(
    FRAMES_COUNT_MIN,
    Math.min(FRAMES_COUNT_MAX, Math.round(nextCount)),
  );
  const baseLength =
    Number.isFinite(current.length) && current.length > 0
      ? current.length
      : framesLengthMs(current.count, current.fps);
  const rawFps = (count * 1000) / baseLength;
  return {
    count,
    fps: Number(rawFps.toFixed(6)),
    length: baseLength,
  };
}

export function framesTimingForSpeed(
  current: { readonly count: number },
  nextFps: number,
): { readonly count: number; readonly fps: number; readonly length: number } {
  const fps = Math.max(
    FRAMES_SPEED_MIN,
    Math.min(FRAMES_SPEED_MAX, Math.round(nextFps)),
  );
  return {
    count: current.count,
    fps,
    length: framesLengthMs(current.count, fps),
  };
}

export function framesColumnsForCount(count: number): number {
  return Math.ceil(Math.sqrt(count));
}

/**
 * Pure frame selection from a burst source of `sourceCount` kept frames.
 * Depends only on `(sourceCount, count)` — never on the previous count.
 * Always includes the first frame (0) and the last frame (sourceCount - 1).
 */
export function pickSourceFrameIndices(
  sourceCount: number,
  count: number,
): readonly number[] {
  if (!Number.isInteger(sourceCount) || sourceCount < 1) {
    throw new Error("Source frame count must be at least 1.");
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("Frame count must be at least 1.");
  }
  if (count === 1) return [0];
  return Array.from({ length: count }, (_, i) =>
    Math.round((i * (sourceCount - 1)) / (count - 1)),
  );
}

/** Maximum selectable Size (step of 8, in [32, 320]) that never exceeds the source's visible side. */
export function framesSizeSliderMax(maxVisibleSide: number): number {
  const capped = Math.min(FRAMES_SIZE_MAX, Math.floor(maxVisibleSide));
  const stepped = Math.floor(capped / FRAMES_SIZE_STEP) * FRAMES_SIZE_STEP;
  return Math.max(FRAMES_SIZE_MIN, stepped);
}

/**
 * Effective stored longest visible side in pixels: snapped to the 8-px Size slider grid in [32, 320]
 * and never larger than the source. The place on the screen decides how large a clip is drawn;
 * Size decides how many pixels its pictures have (sharpness and download size).
 */
export function clampFramesSize(
  requestedSize: number,
  maxVisibleSide: number,
): number {
  const capped = Math.min(
    FRAMES_SIZE_MAX,
    Math.max(1, Math.floor(maxVisibleSide)),
  );
  if (capped < FRAMES_SIZE_MIN) {
    return capped;
  }
  const maxSlider = framesSizeSliderMax(capped);
  const clamped = Math.max(
    FRAMES_SIZE_MIN,
    Math.min(maxSlider, Math.round(requestedSize)),
  );
  const stepped = Math.round(clamped / FRAMES_SIZE_STEP) * FRAMES_SIZE_STEP;
  return Math.max(FRAMES_SIZE_MIN, Math.min(maxSlider, stepped));
}

/** Exact unpacked RGBA memory in a phone browser: width × height × 4 bytes. */
export function framesPhoneMemoryBytes(width: number, height: number): number {
  return Math.max(0, Math.round(width)) * Math.max(0, Math.round(height)) * 4;
}

/**
 * Single reader for how a scene is drawn:
 * 1. Future optional `scene.art` field if present on the scene object.
 * 2. The newest kept frames picture of this scene with a valid record.
 * 3. Optional fallback from browser storage.
 */
export function readSceneArtStyle(
  scene: BuiltScene,
  framesRecords: Readonly<Record<string, FramesSheetRecord>>,
  motion: MotionDocument | undefined,
  storedFallback?: string,
): string | undefined {
  const maybeArt: unknown = Reflect.get(scene, "art");
  if (maybeArt !== undefined) {
    const parsed = SceneArtSchema.safeParse(maybeArt);
    if (parsed.success) {
      const parts = [
        parsed.data.style,
        parsed.data.line,
        parsed.data.form,
        parsed.data.material,
        parsed.data.light,
        parsed.data.colors,
      ].filter((part): part is string => part !== undefined && part.length > 0);
      if (parts.length > 0) {
        return parts.join(" ").slice(0, SCENE_ART_FIELD_MAX_CHARS);
      }
    }
  }

  // Newest kept picture of this scene: scan frames clips from newest to oldest, then animation.pictures.
  const clips = motion?.clips ?? [];
  for (let i = clips.length - 1; i >= 0; i -= 1) {
    const clip = clips[i];
    if (clip?.kind !== "frames") continue;
    const rec = framesRecords[clip.sheet];
    if (rec?.art.style) return rec.art.style;
  }
  const pictures = scene.animation?.pictures ?? [];
  for (let i = pictures.length - 1; i >= 0; i -= 1) {
    const id = pictures[i];
    if (!id) continue;
    const rec = framesRecords[id];
    if (rec?.art.style) return rec.art.style;
  }

  const trimmed = storedFallback?.trim();
  return trimmed && trimmed.length > 0
    ? trimmed.slice(0, SCENE_ART_FIELD_MAX_CHARS)
    : undefined;
}

/** Single rule: every particle effect whose sprite uses `sheetId`. */
export function effectsUsingSheet(
  motion: MotionDocument | undefined,
  sheetId: string,
): readonly LiveEffect[] {
  if (!motion) return [];
  const out: LiveEffect[] = [];
  for (const clip of motion.clips) {
    if (
      clip.kind === "effect" &&
      clip.recipe.kind === "particles" &&
      clip.recipe.sprite.kind === "frames" &&
      clip.recipe.sprite.sheet === sheetId
    ) {
      out.push(clip);
    }
  }
  return out;
}

export interface FramesClipUser {
  readonly clipId: string;
  readonly name: string;
  readonly kind: "frames" | "effect" | "sequence";
  readonly count: number;
}

/** Every clip (other frames clip on the same sheet, effect, or sequence) that uses a given frames clip or its sheet. */
export function framesClipUsers(
  motion: MotionDocument | undefined,
  clip: Frames,
): readonly FramesClipUser[] {
  if (!motion) return [];
  const users: FramesClipUser[] = [];
  for (const other of motion.clips) {
    if (
      other.kind === "frames" &&
      other.id !== clip.id &&
      other.sheet === clip.sheet
    ) {
      users.push({
        clipId: other.id,
        name: other.name,
        kind: "frames",
        count: 1,
      });
    } else if (
      other.kind === "effect" &&
      other.recipe.kind === "particles" &&
      other.recipe.sprite.kind === "frames" &&
      other.recipe.sprite.sheet === clip.sheet
    ) {
      users.push({
        clipId: other.id,
        name: other.name,
        kind: "effect",
        count: 1,
      });
    } else if (other.kind === "sequence") {
      const blocks = other.blocks.filter((b) => b.clipId === clip.id).length;
      if (blocks > 0) {
        users.push({
          clipId: other.id,
          name: other.name,
          kind: "sequence",
          count: blocks,
        });
      }
    }
  }
  return users;
}

/** Single rule: only frames clips that repeat are offered as an effect's picture. */
export function repeatingFramesClips(
  motion: MotionDocument | undefined,
): readonly Frames[] {
  if (!motion) return [];
  return motion.clips.filter(
    (clip): clip is Frames => clip.kind === "frames" && clip.repeat,
  );
}

/**
 * Single rule in `@slotbench/animatica-document` for keeping every frames clip and effect
 * sharing a frames sheet equal whenever sheet, count, columns, speed, or length changes.
 */
export function syncSheetInMotion(
  motion: MotionDocument,
  oldSheetId: string,
  next: {
    readonly sheet: string;
    readonly count: number;
    readonly columns: number;
    readonly fps: number;
    readonly length: number;
  },
): MotionDocument {
  let changed = false;
  const clips: MotionDocument["clips"] = [];
  for (const clip of motion.clips) {
    if (clip.kind === "frames" && clip.sheet === oldSheetId) {
      if (
        clip.sheet !== next.sheet ||
        clip.count !== next.count ||
        clip.columns !== next.columns ||
        clip.fps !== next.fps ||
        clip.length !== next.length
      ) {
        changed = true;
        clips.push({
          ...clip,
          sheet: next.sheet,
          count: next.count,
          columns: next.columns,
          fps: next.fps,
          length: next.length,
        });
        continue;
      }
    }
    if (
      clip.kind === "effect" &&
      clip.recipe.kind === "particles" &&
      clip.recipe.sprite.kind === "frames" &&
      clip.recipe.sprite.sheet === oldSheetId
    ) {
      const cur = clip.recipe.sprite;
      if (
        cur.sheet !== next.sheet ||
        cur.count !== next.count ||
        cur.columns !== next.columns ||
        cur.fps !== next.fps
      ) {
        changed = true;
        const updated: LiveEffect = {
          ...clip,
          recipe: {
            ...clip.recipe,
            sprite: {
              kind: "frames",
              sheet: next.sheet,
              count: next.count,
              columns: next.columns,
              fps: next.fps,
            },
          },
        };
        clips.push(updated);
        continue;
      }
    }
    clips.push(clip);
  }
  return changed ? { ...motion, clips } : motion;
}

export function freeFramesClipName(
  motion: MotionDocument | undefined,
  baseName: string,
): string {
  const taken = new Set(
    (motion?.clips ?? [])
      .filter((clip) => clip.kind !== "movement")
      .map((clip) => clip.name.trim().toLowerCase()),
  );
  const trimmed = baseName.trim() || "frames";
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  for (let i = 2; ; i += 1) {
    const candidate = `${trimmed} ${i.toString()}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export function freeFramesClipId(
  motion: MotionDocument | undefined,
  baseName: string,
): string {
  const taken = new Set((motion?.clips ?? []).map((clip) => clip.id));
  const slug =
    baseName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "frames";
  if (!taken.has(slug)) return slug;
  for (let i = 2; ; i += 1) {
    const candidate = `${slug}-${i.toString()}`;
    if (!taken.has(candidate)) return candidate;
  }
}
