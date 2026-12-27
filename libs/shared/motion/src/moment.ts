import type { Matrix, Point } from "@slotbench/scene";
import type { Clip } from "./clip.js";
import type { MotionDocument } from "./document.js";
import type { LiveEffect } from "./effect.js";
import { effectAt, type EffectMoment } from "./effect-moment.js";
import { framesAt, type Frames, type FramesMoment } from "./frames.js";
import {
  mixPose,
  rest,
  sampleMovement,
  type Movement,
  type Pose,
} from "./movement.js";
import type { MissingPosition, ReelPosition } from "./place.js";
import { boneOrder, normalized, targetKey, type RigTarget } from "./rig.js";
import { sequenceAt, type Sequence, type SequenceMoment } from "./sequence.js";

export type MomentOptions = {
  seed?: number;
  /** Start times in milliseconds relative to this clip's start. Equal starts play in the order given. */
  earlier?: readonly { clip: Clip; start: number }[];
  position?: ReelPosition;
};

export type MovementMoment = {
  kind: "movement";
  target: RigTarget;
  parts: { id: string; points: [x: number, y: number][] }[];
};

export type Moment = MovementMoment | EffectMoment | FramesMoment | SequenceMoment | MissingPosition;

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

function blendedPose(
  clip: Movement,
  time: number,
  earlier: MomentOptions["earlier"],
  boneIds: Set<string>,
): Sample {
  const target = targetKey(clip.target);
  const history = (earlier ?? [])
    .flatMap(({ clip, start }) =>
      clip.kind === "movement" ? [{ clip, start }] : [],
    )
    .filter(
      (entry) =>
        Number.isFinite(entry.start) &&
        entry.start <= 0 &&
        entry.start <= time &&
        targetKey(entry.clip.target) === target &&
        validTracks(entry.clip, boneIds),
    )
    .sort((a, b) => a.start - b.start)
    .slice(-3);
  if (time >= 0) history.push({ clip, start: 0 });

  let pose: Sample = { whole: rest, bones: new Map() };
  let previous = false;
  // A completed blend no longer depends on any older clips.
  let first = history.length - 1;
  while (first > 0 && time - history[first]!.start < blendMs) first -= 1;
  for (const entry of history.slice(first)) {
    const elapsed = time - entry.start;
    const next = sampleMovement(entry.clip, elapsed);
    pose = previous ? blend(pose, next, elapsed / blendMs) : next;
    previous = true;
  }
  return pose;
}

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
): EffectMoment | undefined;
export function momentAt(
  motion: MotionDocument,
  clip: Frames,
  time: number,
  options?: MomentOptions,
): FramesMoment | undefined;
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
  if (clip.kind === "effect") return effectAt(clip, time, seed);
  if (clip.kind === "frames") return framesAt(clip, time);
  if (clip.kind === "sequence") {
    return sequenceAt(
      motion,
      clip,
      time,
      options,
      (movement, elapsed, earlier) =>
        movementAt(motion, movement, elapsed, earlier),
    );
  }
  return movementAt(motion, clip, time, options.earlier);
}

function movementAt(
  motion: MotionDocument,
  clip: Movement,
  time: number,
  earlier: MomentOptions["earlier"],
): MovementMoment | undefined {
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
  const pose = blendedPose(clip, time, earlier, boneIds);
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
