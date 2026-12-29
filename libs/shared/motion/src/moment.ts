import type { Matrix, Point } from "@slotbench/scene";
import type { Clip } from "./clip.js";
import { clipEnd } from "./clip-end.js";
import type { MotionDocument } from "./document.js";
import type { LiveEffect } from "./effect.js";
import { effectAt, type EffectMoment } from "./effect-moment.js";
import { framesAt } from "./frames-sample.js";
import type { Frames, FramesMoment } from "./frames.js";
import { mixPose, rest, sampleMovement } from "./movement-sample.js";
import type { Movement, Pose } from "./movement.js";
import { defaultSeed, placedAt } from "./place-sample.js";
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
  /** Boundaries in milliseconds relative to this clip. */
  earlier?: readonly Playing[];
  position?: ReelPosition;
  /** Blend duration in milliseconds at the clip's start. Defaults to 120; 0 shows at once. */
  blend?: number | undefined;
  /** Strength multiplier from 0 to 1, multiplied with the clip's own strength. Defaults to 1. */
  strength?: number | undefined;
  /** Optional map from subject key to the shown variant id (from `scenePictures(...)`).
   * Without it, a subject with one rig plays it and one with several rests. */
  pictures?: ReadonlyMap<string, string> | undefined;
};

export type Playing = {
  clip: Clip;
  start: number;
  end?: number;
  stop?: number | undefined;
  position?: ReelPosition | undefined;
  blend?: number | undefined;
  strength?: number | undefined;
};

export type MovementMoment = {
  kind: "movement";
  target: RigTarget;
  whole: Matrix;
  parts: {
    id: string;
    points: [x: number, y: number][];
    /** Named alternate picture from `part.pictures`, omitted for the part's own picture. */
    picture?: string;
  }[];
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

export function compose(parent: Matrix, local: Matrix): Matrix {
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

export const blendMs = 120;

export function checkBlend(value: number | undefined): number {
  const duration = value ?? blendMs;
  if (!Number.isFinite(duration) || duration < 0)
    throw new RangeError("Invalid motion blend");
  return duration;
}

export function checkStrength(value: number | undefined): number {
  const scale = value ?? 1;
  if (!Number.isFinite(scale) || scale < 0 || scale > 1)
    throw new RangeError("Invalid motion strength");
  return scale;
}
function validTracks(clip: Movement, boneIds?: ReadonlySet<string>): boolean {
  const tracks = new Set(clip.bones.map(({ boneId }) => boneId));
  return (
    tracks.size === clip.bones.length &&
    (!boneIds || clip.bones.every(({ boneId }) => boneIds.has(boneId))) &&
    (!clip.pictures ||
      new Set(clip.pictures.map(({ partId }) => partId)).size ===
        clip.pictures.length)
  );
}

export function subjectBoneIds(
  motion: MotionDocument,
  target: RigTarget,
): Set<string> {
  const key = targetKey(target);
  const ids = new Set<string>();
  for (const rig of motion.rigs) {
    if (targetKey(rig.target) === key) {
      for (const bone of rig.bones) ids.add(bone.id);
    }
  }
  return ids;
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
    pictures: to.pictures,
  };
}

const restSample: Sample = {
  whole: rest,
  bones: new Map(),
  pictures: undefined,
};

const isRest = (s: Sample) =>
  !s.pictures?.size &&
  [s.whole, ...s.bones.values()].every((p) => p.every((v, i) => v === rest[i]));

export type MovementStart = {
  clip: Movement;
  start: number;
  end: number;
  stop?: boolean;
  rest?: boolean;
  id?: number;
  position: ReelPosition | undefined;
  blend: number;
  strength: number;
};

function movementStart(
  clip: Movement,
  start: number,
  end: number,
  position?: ReelPosition,
  blend = blendMs,
  strength = 1,
  stop = false,
): MovementStart {
  return {
    clip,
    start,
    end,
    stop,
    position: clip.target.kind === "symbol" ? position : undefined,
    blend,
    strength,
  };
}

function movementKey({ clip, position }: MovementStart) {
  return rigKey(clip.target, position);
}

export function rigKey(target: RigTarget, position?: ReelPosition) {
  return `${targetKey(target)}\0${target.kind === "symbol" && position ? `${position.column},${position.row}` : ""}`;
}

const byStart = (a: MovementStart, b: MovementStart) => a.start - b.start;

export function planSubject(
  starts: readonly MovementStart[],
  time: number,
  kept?: Set<number>,
) {
  const ordered = [...starts].sort(byStart);
  const win = (t: number, before = false) => {
    for (let i = ordered.length - 1; i >= 0; i--) {
      const { rest: r, start, end, blend } = ordered[i]!;
      if (
        before
          ? start < t && t <= end && (!r || t < start + blend)
          : start <= t && t < end
      )
        return i;
    }
    return -1;
  };
  const at = (
    index: number,
    boundary: number,
    atTime = boundary,
    included = new Set([index]),
  ): Sample => {
    const entry = ordered[index]!;
    const to = entry.rest
      ? restSample
      : sampleMovement(entry.clip, atTime - entry.start, entry.strength);
    let change = entry.start;
    let duration = entry.blend;
    for (const other of ordered.slice(index + 1)) {
      if (other.end <= boundary && other.end > change) {
        change = other.end;
        duration = blendMs;
      }
    }
    if (atTime - change >= duration) return to;
    const prev = win(change, true);
    if (prev < 0 || (included.size === 4 && !included.has(prev))) return to;
    included.add(prev);
    return blend(
      at(prev, change, entry.rest ? change : atTime, included),
      to,
      (atTime - change) / duration,
    );
  };
  for (const { stop, end: atStop } of [...ordered].sort(
    (a, b) => a.end - b.end,
  )) {
    if (!stop || win(atStop) >= 0) continue;
    const prev = win(atStop, true);
    if (prev < 0 || isRest(at(prev, atStop))) continue;
    const next = ordered.find((s) => s.start > atStop);
    ordered.push({
      ...ordered[prev]!,
      rest: true,
      start: atStop,
      end: Math.min(atStop + blendMs, next?.start ?? Infinity),
      blend: blendMs,
    });
    ordered.sort(byStart);
  }
  if (kept) {
    const visit = (i: number, t: number, d: number) => {
      if (i < 0 || d > 4) return;
      const e = ordered[i]!;
      if (e.id !== undefined) kept.add(e.id);
      if (e.rest) return visit(win(e.start, true), e.start, d + 1);
      if (e.start + e.blend > t) visit(win(e.start, true), t, d + 1);
      for (const o of ordered.slice(i + 1)) {
        if (o.end <= e.end && (o.end + blendMs > t || e.start + e.blend > t))
          visit(win(o.end, true), t, d + 1);
      }
    };
    ordered.forEach(
      (m, i) => m.end > time && visit(i, Math.max(time, m.start), 1),
    );
    return [ordered, undefined] as const;
  }
  const current = win(time);
  const raw = current < 0 ? undefined : at(current, time);
  return [
    ordered,
    raw && !(ordered[current]!.strength === 0 && isRest(raw)) ? raw : undefined,
  ] as const;
}

export function clipIndex(motion: MotionDocument) {
  const clips = new Map<string, Clip | undefined>();
  for (const clip of motion.clips)
    clips.set(clip.id, clips.has(clip.id) ? undefined : clip);
  return clips;
}

function blockMovement(
  entry: NonNullable<ReturnType<typeof sequenceEntries>>[number],
  position?: ReelPosition,
  blend = blendMs,
  strength = 1,
  end = entry.end,
  stopped = false,
) {
  const place = placedAt(entry.place, position);
  return entry.clip.kind === "movement"
    ? movementStart(
        entry.clip,
        entry.start,
        end,
        place?.kind === "reel" ? place : undefined,
        blend,
        strength,
        stopped,
      )
    : undefined;
}

export function movementStarts(
  clips: ReadonlyMap<string, Clip | undefined>,
  playings: readonly Playing[],
) {
  const starts: MovementStart[] = [];
  for (const {
    clip,
    start,
    end: playEnd,
    stop,
    position,
    blend: playBlend,
    strength: playStrength,
  } of playings) {
    const naturalEnd = start + clipEnd(clip);
    const end = Math.min(playEnd ?? naturalEnd, stop ?? Infinity);
    if (end <= start) continue;
    const blend = checkBlend(playBlend);
    const strength = checkStrength(playStrength);
    const stoppedEarly = stop !== undefined && stop < naturalEnd;
    if (clip.kind === "movement") {
      starts.push(
        movementStart(
          clip,
          start,
          end,
          position,
          blend,
          strength,
          stoppedEarly,
        ),
      );
    }
    if (clip.kind === "sequence") {
      for (const block of sequenceEntries(
        clips,
        clip,
        start,
        position,
        naturalEnd,
      ) ?? []) {
        if (block.start >= end) continue;
        const blockEnd = Math.min(block.end, end);
        const movement = blockMovement(
          block,
          position,
          blend,
          strength,
          blockEnd,
          stoppedEarly && blockEnd < block.end,
        );
        if (movement) starts.push(movement);
      }
    }
  }
  return starts;
}

export function leafAt(
  clip: Exclude<LeafClip, Movement>,
  time: number,
  place: Place,
  options: MomentOptions,
) {
  const strength = checkStrength(options.strength);
  if (strength <= 0) return undefined;
  const at = placedAt(place, options.position);
  if (!at) return undefined;
  return clip.kind === "effect"
    ? effectAt(
        { ...clip, place: at },
        time,
        options.seed ?? defaultSeed(clip.id, place, options.position),
        strength,
      )
    : framesAt({ ...clip, place: at }, time);
}

const missingPosition: MissingPosition = {
  kind: "refused",
  reason: "missing-position",
};

/** Calculate a moment at milliseconds relative to the clip's start.
 * Asked alone, a finished movement holds its final pose and picture after its end;
 * the player ends finished clips on its own. */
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
  const playBlend = checkBlend(options.blend);
  const playStrength = checkStrength(options.strength);
  if (clip.kind === "effect" || clip.kind === "frames") {
    if (clip.place.kind === "game" && !options.position) return missingPosition;
    return leafAt(clip, time, clip.place, options);
  }

  const starts = movementStarts(
    clipIndex(motion),
    (options.earlier ?? [])
      .filter(({ start }) => Number.isFinite(start) && start <= 0)
      .map((entry) =>
        "position" in entry ? entry : { ...entry, position: options.position },
      ),
  ).filter((entry) =>
    validTracks(entry.clip, subjectBoneIds(motion, entry.clip.target)),
  );
  if (clip.kind === "movement") {
    const current = movementStart(
      clip,
      Math.min(0, time),
      Infinity,
      options.position,
      playBlend,
      playStrength,
    );
    const rig = findRig(motion, current, options.pictures);
    return (
      rig &&
      drawMovement(
        rig,
        time < 0 ? [current] : [...starts, current],
        time,
        options.position,
        subjectBoneIds(motion, rig.target),
      )
    );
  }

  const entries = sequenceEntries(clipIndex(motion), clip, 0, options.position);
  if (!entries) return missingPosition;
  const movements = new Map<string, MovementStart>();
  const active = new Map<string, MovementStart>();
  for (const entry of entries) {
    const start = blockMovement(
      entry,
      options.position,
      playBlend,
      playStrength,
    );
    if (!start) continue;
    if (!validTracks(start.clip, subjectBoneIds(motion, start.clip.target))) {
      continue;
    }
    movements.set(entry.id, start);
    starts.push(start);
    const key = movementKey(start);
    const previous = active.get(key);
    if (
      start.start <= time &&
      time < start.end &&
      (!previous || previous.start <= start.start)
    ) {
      active.set(key, start);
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
          active.get(movementKey(movement)) === movement &&
          sequenceMovement(
            motion,
            movement,
            time,
            starts,
            place.kind === "reel" ? place : undefined,
            options.pictures,
          )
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

export function chooseRig(
  rigs: readonly MotionDocument["rigs"][number][],
  target: RigTarget,
  pictures?: ReadonlyMap<string, string>,
) {
  const key = targetKey(target);
  const candidates = rigs.filter((rig) => targetKey(rig.target) === key);
  let matching: typeof candidates;
  if (pictures) {
    const variantId = pictures.get(key);
    if (variantId === undefined) return undefined;
    matching = candidates.filter((r) => r.variant.id === variantId);
  } else {
    matching = candidates;
  }
  return matching.length === 1 ? matching[0] : undefined;
}

function findRig(
  motion: MotionDocument,
  { clip }: MovementStart,
  pictures?: ReadonlyMap<string, string>,
) {
  const rig = chooseRig(motion.rigs, clip.target, pictures);
  return rig && validTracks(clip, subjectBoneIds(motion, clip.target))
    ? rig
    : undefined;
}

function sequenceMovement(
  motion: MotionDocument,
  current: MovementStart,
  time: number,
  starts: readonly MovementStart[],
  position?: ReelPosition,
  pictures?: ReadonlyMap<string, string>,
) {
  const rig = findRig(motion, current, pictures);
  return (
    rig &&
    drawMovement(
      rig,
      starts,
      time,
      position,
      subjectBoneIds(motion, rig.target),
    )
  );
}

export function drawMovement(
  rig: MotionDocument["rigs"][number],
  starts: readonly MovementStart[],
  time: number,
  position?: ReelPosition,
  subjectBones?: ReadonlySet<string>,
  includeInactiveSymbol = false,
): MovementMoment | undefined {
  const bones = boneOrder(rig.bones);
  if (
    bones.length !== rig.bones.length ||
    new Set(rig.parts.map(({ id }) => id)).size !== rig.parts.length
  ) {
    return undefined;
  }
  const allowedBones = subjectBones ?? new Set(bones.map(({ id }) => id));
  const key = rigKey(rig.target, position);
  const candidates = starts.filter(
    (entry) =>
      movementKey(entry) === key && validTracks(entry.clip, allowedBones),
  );
  const [, pose] = planSubject(candidates, time);
  if (!pose && !includeInactiveSymbol && rig.target.kind === "symbol") return;
  const whole = transform(pose?.whole ?? rest, rig.variant.pivot);
  const root = rig.stance
    ? compose(whole, {
        a: rig.stance.scale,
        b: 0,
        c: 0,
        d: rig.stance.scale,
        tx: rig.stance.offset.x,
        ty: rig.stance.offset.y,
      })
    : whole;
  const stanceTurns = rig.stance?.turns;
  const matrices = new Map<string, Matrix>();
  for (const bone of bones) {
    const parent =
      bone.parentId === undefined ? root : matrices.get(bone.parentId)!;
    const stanceTurn =
      stanceTurns && Object.hasOwn(stanceTurns, bone.id)
        ? stanceTurns[bone.id]!
        : 0;
    const clipTransform = transform(
      pose?.bones.get(bone.id) ?? rest,
      bone.joint,
    );
    const local =
      stanceTurn !== 0
        ? compose(
            clipTransform,
            transform([0, 0, stanceTurn, 1, 1], bone.joint),
          )
        : clipTransform;
    matrices.set(bone.id, compose(parent, local));
  }

  const parts: MovementMoment["parts"] = [];
  for (const { id, mesh, pictures } of rig.parts) {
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
    const req = pose?.pictures?.get(id);
    const picture =
      req && pictures && Object.hasOwn(pictures, req) ? req : undefined;
    parts.push(picture ? { id, points, picture } : { id, points });
  }
  return { kind: "movement", target: rig.target, whole, parts };
}
