import {
  clipEnd,
  type Clip,
  type MotionDocument,
  type Place,
  type Sequence,
} from "@slotbench/motion";
import { drawScene, type BuiltScene } from "@slotbench/scene";

export const SEQUENCE_DEFAULT_LENGTH_MS = 5000;
export const SEQUENCE_MIN_LENGTH_MS = 1000;
export const SEQUENCE_MAX_LENGTH_MS = 15000;
export const BLOCK_MIN_START_FROM_END_MS = 100;
export const BLOCK_MIN_LENGTH_MS = 100;
export const SEQUENCE_STEP_MS = 50;
export const SEQUENCE_REPEAT_PAUSE_MS = 500;
export const SEQUENCE_SNAP_SECONDS = 0.08;
export const SEQUENCE_SNAP_PX = 6;

export function roundToSequenceStepMs(ms: number): number {
  return Math.round(ms / SEQUENCE_STEP_MS) * SEQUENCE_STEP_MS;
}

export function clampBlockStartMs(
  startMs: number,
  sequenceLengthMs: number,
): number {
  const maxStart = Math.max(0, sequenceLengthMs - BLOCK_MIN_START_FROM_END_MS);
  return Math.min(maxStart, Math.max(0, startMs));
}

export function minSequenceLengthMs(sequence: Sequence): number {
  let contentFloor = 0;
  for (const block of sequence.blocks) {
    contentFloor = Math.max(
      contentFloor,
      Math.min(sequence.length, block.start + BLOCK_MIN_START_FROM_END_MS),
    );
  }
  for (const marker of sequence.markers) {
    contentFloor = Math.max(contentFloor, Math.min(sequence.length, marker.at));
  }
  const baseFloor = Math.min(SEQUENCE_MIN_LENGTH_MS, sequence.length);
  return Math.max(baseFloor, contentFloor);
}

export function sequenceLengthSliderRange(sequence: Sequence): {
  readonly min: number;
  readonly max: number;
} {
  const min = minSequenceLengthMs(sequence);
  return {
    min,
    max: Math.max(SEQUENCE_MAX_LENGTH_MS, sequence.length, min),
  };
}

export function blockStartSliderRange(
  sequence: Sequence,
  block: Sequence["blocks"][number],
): {
  readonly min: number;
  readonly max: number;
} {
  const usualMax = Math.max(0, sequence.length - BLOCK_MIN_START_FROM_END_MS);
  const widenedMax =
    block.start >= 0 && block.start < sequence.length
      ? Math.max(usualMax, block.start)
      : usualMax;
  const max =
    sequence.length > 0 ? Math.min(sequence.length - 1, widenedMax) : 0;
  return { min: 0, max };
}

export function blockLengthSliderRange(
  sequence: Sequence,
  block: Sequence["blocks"][number],
): {
  readonly min: number;
  readonly max: number;
} {
  const min = Math.max(1, Math.min(BLOCK_MIN_LENGTH_MS, block.length));
  const max = Math.max(min, sequence.length - block.start);
  return { min, max };
}

export function freeSequenceName(motion: MotionDocument | undefined): string {
  const used = new Set(
    (motion?.clips ?? [])
      .filter((clip) => clip.kind !== "movement")
      .map((clip) => clip.name.trim()),
  );
  if (!used.has("sequence")) return "sequence";
  let n = 2;
  while (used.has(`sequence ${n.toString()}`)) {
    n += 1;
  }
  return `sequence ${n.toString()}`;
}

export function freeMarkerName(sequence: Sequence): string {
  const used = new Set(sequence.markers.map((marker) => marker.name.trim()));
  let n = 1;
  while (used.has(`marker ${n.toString()}`)) {
    n += 1;
  }
  return `marker ${n.toString()}`;
}

export function freeSequenceClipId(motion: MotionDocument | undefined): string {
  const used = new Set((motion?.clips ?? []).map((clip) => clip.id));
  if (!used.has("sequence")) return "sequence";
  let n = 2;
  while (used.has(`sequence-${n.toString()}`)) {
    n += 1;
  }
  return `sequence-${n.toString()}`;
}

export function freeSequenceBlockId(sequence: Sequence): string {
  const used = new Set(sequence.blocks.map((block) => block.id));
  let n = 1;
  while (used.has(`b${n.toString()}`)) {
    n += 1;
  }
  return `b${n.toString()}`;
}

export function clipNeedsBlockPlace(clip: Clip): boolean {
  if (clip.kind === "movement") {
    return clip.target.kind === "symbol";
  }
  if (clip.kind === "effect" || clip.kind === "frames") {
    return clip.place.kind === "game";
  }
  return false;
}

export function middleReelPlace(scene: BuiltScene): Place {
  return {
    kind: "reel",
    column: Math.floor(scene.grid.columns / 2),
    row: Math.floor(scene.grid.rows / 2),
  };
}

export function defaultBlockPlace(
  scene: BuiltScene,
  clip: Clip,
  layout: "landscape" | "portrait" = "landscape",
  look?: string,
): Place | undefined {
  if (!clipNeedsBlockPlace(clip)) return undefined;
  if (clip.kind === "movement" && clip.target.kind === "symbol") {
    const cleanScene: BuiltScene =
      scene.animation?.motion === "not-known"
        ? (() => {
            const copy: BuiltScene = { ...scene };
            delete copy.animation;
            return copy;
          })()
        : scene;
    const drawn = drawScene(cleanScene, 0, {
      layout,
      ...(look !== undefined ? { look } : {}),
      lighting: false,
    });
    for (const cell of drawn.cells) {
      if (cell.symbol === clip.target.id) {
        return { kind: "reel", column: cell.column, row: cell.row };
      }
    }
  }
  return middleReelPlace(scene);
}

export function defaultNewBlockLengthMs(
  clip: Clip,
  startMs: number,
  sequenceLengthMs: number,
): number {
  const maxAvailable = Math.max(
    BLOCK_MIN_LENGTH_MS,
    sequenceLengthMs - startMs,
  );
  const clipDuration =
    clip.kind === "movement"
      ? clip.length + clip.hold
      : clip.kind === "frames"
        ? clip.length
        : clip.kind === "effect"
          ? (clip.length ?? maxAvailable)
          : clipEnd(clip);
  const finiteDuration = Number.isFinite(clipDuration)
    ? clipDuration
    : maxAvailable;
  return Math.max(
    BLOCK_MIN_LENGTH_MS,
    Math.min(Math.round(finiteDuration), maxAvailable),
  );
}
