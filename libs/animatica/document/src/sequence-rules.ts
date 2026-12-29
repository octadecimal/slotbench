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

export function minSequenceLengthMs(
  sequence: Sequence,
  floorMinMs?: number,
): number {
  let contentFloor = 0;
  for (const block of sequence.blocks) {
    contentFloor = Math.max(
      contentFloor,
      block.start + BLOCK_MIN_START_FROM_END_MS,
    );
  }
  for (const marker of sequence.markers) {
    contentFloor = Math.max(contentFloor, marker.at);
  }
  const baseFloor = Math.min(
    SEQUENCE_MIN_LENGTH_MS,
    sequence.length,
    floorMinMs ?? SEQUENCE_MIN_LENGTH_MS,
  );
  return Math.max(baseFloor, contentFloor);
}

export interface SliderRangeBounds {
  readonly minMs?: number;
  readonly maxMs?: number;
}

export function sequenceLengthSliderRange(
  sequence: Sequence,
  bounds?: number | SliderRangeBounds,
): {
  readonly min: number;
  readonly max: number;
} {
  const floorMinMs = typeof bounds === "object" ? bounds.minMs : undefined;
  const floorMaxMs = typeof bounds === "number" ? bounds : bounds?.maxMs;
  const min = minSequenceLengthMs(sequence, floorMinMs);
  return {
    min,
    max: Math.max(
      SEQUENCE_MAX_LENGTH_MS,
      sequence.length,
      floorMaxMs ?? 0,
      min,
    ),
  };
}

export function blockStartSliderRange(
  sequence: Sequence,
  block: Sequence["blocks"][number],
  bounds?: SliderRangeBounds,
): {
  readonly min: number;
  readonly max: number;
} {
  const naturalMax = Math.max(0, sequence.length - BLOCK_MIN_START_FROM_END_MS);
  const min = Math.max(0, Math.min(0, block.start, bounds?.minMs ?? 0));
  const max = Math.min(
    sequence.length,
    Math.max(naturalMax, block.start, bounds?.maxMs ?? 0, min),
  );
  return { min, max };
}

export function blockLengthSliderRange(
  sequence: Sequence,
  block: Sequence["blocks"][number],
  bounds?: SliderRangeBounds,
): {
  readonly min: number;
  readonly max: number;
} {
  const min = Math.max(
    1,
    Math.min(
      BLOCK_MIN_LENGTH_MS,
      block.length,
      bounds?.minMs ?? BLOCK_MIN_LENGTH_MS,
    ),
  );
  const available = Math.max(min, sequence.length - block.start);
  const max = Math.max(
    available,
    Math.min(block.length, available),
    Math.min(bounds?.maxMs ?? 0, available),
  );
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

export interface SequenceLeafBlockVisit {
  readonly block: Sequence["blocks"][number];
  readonly clip: Clip;
  readonly effectivePlace: Place | undefined;
}

/**
 * Shared guarded walk from a clip through sequence blocks to every reachable
 * non-sequence (leaf) clip. Guards against self-reference (`A -> A`) and
 * mutual cycles (`A -> B -> A`).
 */
export function walkSequenceLeafBlocks(
  motion: MotionDocument,
  root: {
    readonly id: string;
    readonly kind: string;
    readonly blocks?: readonly Sequence["blocks"][number][];
  },
  visitor: (visit: SequenceLeafBlockVisit) => void,
): void {
  if (root.kind !== "sequence" || !Array.isArray(root.blocks)) return;
  const byId = new Map(motion.clips.map((c) => [c.id, c]));
  const visited = new Set<string>([root.id]);
  const visitBlocks = (blocks: readonly Sequence["blocks"][number][]) => {
    for (const block of blocks) {
      const child = byId.get(block.clipId);
      if (!child) continue;
      if (child.kind === "sequence") {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        visitBlocks(child.blocks);
        continue;
      }
      const effectivePlace =
        block.place ??
        (child.kind === "effect" || child.kind === "frames"
          ? child.place
          : undefined);
      visitor({ block, clip: child, effectivePlace });
    }
  };
  visitBlocks(root.blocks);
}
