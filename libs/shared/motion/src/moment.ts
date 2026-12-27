import type { Matrix, Point } from "@slotbench/scene";
import type { Clip } from "./clip.js";
import type { MotionDocument } from "./document.js";
import type { LiveEffect } from "./effect.js";
import { effectAt, type EffectMoment } from "./effect-moment.js";
import { framesAt } from "./frames-sample.js";
import type { Frames, FramesMoment } from "./frames.js";
import { mixPose, rest, sampleMovement } from "./movement-sample.js";
import type { Movement, Pose } from "./movement.js";
import { defaultSeed, placedAt, placeKey } from "./place-sample.js";
import type { MissingPosition, Place, ReelPosition } from "./place.js";
import { boneOrder, normalized, targetKey } from "./rig-sample.js";
import type { RigTarget } from "./rig.js";
import {
  sequenceEntries,
  type LeafClip,
  type SequenceMoment,
} from "./sequence-sample.js";
import type { Sequence } from "./sequence.js";

export type MomentOptions = {
  seed?: number;
  /** Start times relative to this clip. Equal starts play in order. A null
   * position marks an earlier play started without a reel position. */
  earlier?: readonly {
    clip: Clip;
    start: number;
    position?: ReelPosition | null;
  }[];
  position?: ReelPosition;
};

export type MovementMoment = {
  kind: "movement";
  target: RigTarget;
  parts: { id: string; points: [x: number, y: number][] }[];
};

export type LeafMoment = MovementMoment | EffectMoment | FramesMoment;
export type Moment = LeafMoment | SequenceMoment | MissingPosition;

function transform([x, y, angle, scaleX, scaleY]: Pose, pivot: Point): Matrix {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const a = cos * scaleX;
  const b = sin * scaleX;
  const c = -sin * scaleY;
  const d = cos * scaleY;
  return {
    a,
    b,
    c,
    d,
    tx: x + (1 - a) * pivot.x - c * pivot.y,
    ty: y - b * pivot.x + (1 - d) * pivot.y,
  };
}

function compose(parent: Matrix, local: Matrix): Matrix {
  const { a, b, c, d, tx, ty } = parent;
  return {
    a: a * local.a + c * local.b,
    b: b * local.a + d * local.b,
    c: a * local.c + c * local.d,
    d: b * local.c + d * local.d,
    tx: a * local.tx + c * local.ty + tx,
    ty: b * local.tx + d * local.ty + ty,
  };
}

const blendMs = 120;
function validTracks(clip: Movement, boneIds: Set<string>): boolean {
  const tracks = new Set(clip.bones.map(({ boneId }) => boneId));
  return (
    tracks.size === clip.bones.length &&
    clip.bones.every(({ boneId }) => boneIds.has(boneId))
  );
}

type Sample = ReturnType<typeof sampleMovement>;
function blend(from: Sample, to: Sample, fraction: number): Sample {
  const ids = new Set([...from.bones.keys(), ...to.bones.keys()]);
  return {
    whole: mixPose(from.whole, to.whole, fraction),
    bones: new Map(
      Array.from(ids, (id) => [
        id,
        mixPose(from.bones.get(id) ?? rest, to.bones.get(id) ?? rest, fraction),
      ]),
    ),
  };
}

type MovementStart = {
  clip: Movement;
  start: number;
  end: number;
  key: string;
  cell?: string;
};

function movementStart(
  clip: Movement,
  start: number,
  end: number,
  position?: ReelPosition,
): MovementStart {
  const target = targetKey(clip.target);
  const cell =
    clip.target.kind === "symbol" && position
      ? placeKey({ kind: "reel", ...position })
      : undefined;
  return cell
    ? { clip, start, end, key: target + ":" + cell, cell }
    : { clip, start, end, key: target };
}

function blendedPose(
  current: MovementStart,
  time: number,
  starts: readonly MovementStart[],
  boneIds: Set<string>,
): Sample {
  const target = targetKey(current.clip.target);
  const candidates = starts
    .filter(
      (entry) =>
        targetKey(entry.clip.target) === target &&
        (!current.cell || !entry.cell || entry.cell === current.cell) &&
        entry.start <= time &&
        validTracks(entry.clip, boneIds),
    )
    .sort((a, b) => a.start - b.start);
  const currentIndex = candidates.indexOf(current);
  if (currentIndex < 0) {
    const active = candidates.indexOf(
      candidates.filter(({ end }) => time < end).at(-1)!,
    );
    if (active < 0) return { whole: rest, bones: new Map() };
    candidates.splice(active + 1);
  } else {
    candidates.splice(currentIndex + 1);
  }

  const latest = candidates.at(-1)!;
  const chain = [latest];
  let cell = current.cell ?? latest.cell;
  // Walk backwards through overlaps so an expired clip can still contribute to a blend.
  const limit = currentIndex < 0 ? 3 : 4;
  for (
    let index = candidates.length - 2;
    index >= 0 && chain.length < limit;
    index--
  ) {
    const next = chain[0]!;
    if (time - next.start >= blendMs) break;
    const earlier = candidates[index]!;
    if (
      earlier.end >= next.start &&
      (!cell || !earlier.cell || earlier.cell === cell)
    ) {
      chain.unshift(earlier);
      cell ??= earlier.cell;
    }
  }
  let pose = sampleMovement(chain[0]!.clip, time - chain[0]!.start);
  for (const entry of chain.slice(1)) {
    const elapsed = time - entry.start;
    pose = blend(pose, sampleMovement(entry.clip, elapsed), elapsed / blendMs);
  }
  return pose;
}

function leafAt(
  clip: Exclude<LeafClip, Movement>,
  time: number,
  place: Place,
  options: MomentOptions,
) {
  const at = placedAt(place, options.position);
  if (!at) return undefined;
  return clip.kind === "effect"
    ? effectAt(
        { ...clip, place: at },
        time,
        options.seed ?? defaultSeed(clip.id, place, options.position),
      )
    : framesAt({ ...clip, place: at }, time);
}

const missingPosition: MissingPosition = {
  kind: "refused",
  reason: "missing-position",
};

/** Calculate a moment at milliseconds relative to the clip's start. */
export function momentAt(
  motion: MotionDocument,
  clip: Movement,
  time: number,
  options?: MomentOptions,
): MovementMoment | undefined;
export function momentAt(
  motion: MotionDocument,
  clip: LiveEffect,
  time: number,
  options?: MomentOptions,
): EffectMoment | MissingPosition | undefined;
export function momentAt(
  motion: MotionDocument,
  clip: Frames,
  time: number,
  options?: MomentOptions,
): FramesMoment | MissingPosition | undefined;
export function momentAt(
  motion: MotionDocument,
  clip: Sequence,
  time: number,
  options?: MomentOptions,
): SequenceMoment | MissingPosition;
export function momentAt(
  motion: MotionDocument,
  clip: Clip,
  time: number,
  options?: MomentOptions,
): Moment | undefined;
export function momentAt(
  motion: MotionDocument,
  clip: Clip,
  time: number,
  options: MomentOptions = {},
): Moment | undefined {
  if (!Number.isFinite(time)) {
    throw new RangeError("Motion time must be finite");
  }
  const { seed = 0 } = options;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new RangeError("Motion seed must be an unsigned 32-bit integer");
  if (clip.kind === "effect" || clip.kind === "frames") {
    if (clip.place.kind === "game" && !options.position) return missingPosition;
    return leafAt(clip, time, clip.place, options);
  }

  const clips = new Map<string, Clip | undefined>();
  if (
    clip.kind === "sequence" ||
    options.earlier?.some((entry) => entry.clip.kind === "sequence")
  ) {
    for (const item of motion.clips)
      clips.set(item.id, clips.has(item.id) ? undefined : item);
  }

  const starts: MovementStart[] = [];
  function movementFromBlock(
    entry: NonNullable<ReturnType<typeof sequenceEntries>>[number],
    position: ReelPosition | undefined,
  ) {
    const place = placedAt(entry.place, position);
    return entry.clip.kind === "movement"
      ? movementStart(
          entry.clip,
          entry.start,
          entry.end,
          place?.kind === "reel" ? place : undefined,
        )
      : undefined;
  }
  for (const entry of options.earlier ?? []) {
    if (!Number.isFinite(entry.start) || entry.start > 0) continue;
    const position =
      entry.position === null
        ? undefined
        : (entry.position ?? options.position);
    if (entry.clip.kind === "movement") {
      starts.push(movementStart(entry.clip, entry.start, Infinity, position));
    } else if (entry.clip.kind === "sequence") {
      for (const block of sequenceEntries(
        clips,
        entry.clip,
        entry.start,
        position,
        0,
      ) ?? []) {
        const start = movementFromBlock(block, position);
        if (start) starts.push(start);
      }
    }
  }
  if (clip.kind === "movement") {
    const current = movementStart(clip, 0, Infinity, options.position);
    starts.push(current);
    return movementAt(motion, current, time, starts);
  }

  const entries = sequenceEntries(clips, clip, 0, options.position);
  if (!entries) return missingPosition;
  const movements = new Map<string, MovementStart>();
  const active = new Map<string, MovementStart>();
  for (const entry of entries) {
    const start = movementFromBlock(entry, options.position);
    if (!start) continue;
    movements.set(entry.id, start);
    starts.push(start);
    const previous = active.get(start.key);
    if (
      start.start <= time &&
      time < start.end &&
      (!previous || previous.start <= start.start)
    ) {
      active.set(start.key, start);
    }
  }
  const result: SequenceMoment = { kind: "sequence", blocks: [] };
  for (const entry of entries) {
    if (time < entry.start || time >= entry.end) continue;
    const place = placedAt(entry.place, options.position);
    if (!place) continue;
    const movement = movements.get(entry.id);
    const moment =
      entry.clip.kind === "movement"
        ? movement &&
          active.get(movement.key) === movement &&
          movementAt(motion, movement, time, starts)
        : leafAt(entry.clip, time - entry.start, entry.place, options);
    if (moment)
      result.blocks.push({
        id: entry.id,
        clipId: entry.clip.id,
        place,
        moment,
      });
  }
  return result;
}

function movementAt(
  motion: MotionDocument,
  current: MovementStart,
  time: number,
  starts: readonly MovementStart[],
): MovementMoment | undefined {
  const { clip } = current;
  const target = targetKey(clip.target);
  const rigs = motion.rigs.filter((rig) => targetKey(rig.target) === target);
  const rig = rigs[0];
  if (!rig || rigs.length !== 1) return undefined;

  const bones = boneOrder(rig.bones);
  const boneIds = new Set(bones.map(({ id }) => id));
  if (
    bones.length !== rig.bones.length ||
    !validTracks(clip, boneIds) ||
    new Set(rig.parts.map(({ id }) => id)).size !== rig.parts.length
  ) {
    return undefined;
  }
  const pose = blendedPose(current, time, starts, boneIds);
  const whole = transform(pose.whole, rig.variant.pivot);
  const matrices = new Map<string, Matrix>();
  for (const bone of bones) {
    const parent =
      bone.parentId === undefined ? whole : matrices.get(bone.parentId)!;
    matrices.set(
      bone.id,
      compose(parent, transform(pose.bones.get(bone.id) ?? rest, bone.joint)),
    );
  }

  const parts: MovementMoment["parts"] = [];
  for (const { id, mesh } of rig.parts) {
    if (mesh.indices.some((index) => index >= mesh.vertices.length))
      return undefined;
    const points: MovementMoment["parts"][number]["points"] = [];
    for (const [x, y, weights] of mesh.vertices) {
      if (
        !normalized(weights) ||
        new Set(weights.map(([boneId]) => boneId)).size !== weights.length
      )
        return undefined;
      // Blend displacement from bind points so rounded weights preserve rest.
      let dx = 0;
      let dy = 0;
      for (const [boneId, weight] of weights) {
        const matrix = matrices.get(boneId);
        if (!matrix) return undefined;
        dx += ((matrix.a - 1) * x + matrix.c * y + matrix.tx) * weight;
        dy += (matrix.b * x + (matrix.d - 1) * y + matrix.ty) * weight;
      }
      points.push([x + dx, y + dy]);
    }
    parts.push({ id, points });
  }
  return { kind: "movement", target: clip.target, parts };
}
