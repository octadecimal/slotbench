import type { Movement, Pose, Rig } from "@slotbench/motion";
import { z } from "zod";

export const MOVE_NAMES = [
  "idle_breathe",
  "idle_sway",
  "idle_float",
  "hop",
  "squash_stretch",
  "tremble",
  "nod",
  "wave",
  "spin_wobble",
  "bounce_win",
  "land_impact",
  "peek_lean",
  "shimmer_pulse",
  "swing_pendulum",
  "flutter",
  "bow",
  "cheer_raise",
  "recoil",
  "wiggle",
  "taunt_tilt",
  "slump",
  "pop_in",
  "gallop_bob",
  "gust_bend",
  "victory_flare",
] as const;

export type MoveName = (typeof MOVE_NAMES)[number];

export const MoveSelectionSchema = z.strictObject({
  move: z.enum(MOVE_NAMES),
  secondaryMove: z.enum(MOVE_NAMES).optional(),
  boneIds: z.array(z.string().min(1)).min(1),
  secondaryBoneIds: z.array(z.string().min(1)).optional(),
  direction: z.enum(["left", "right"]).optional(),
  lengthMs: z.number().int().min(300).max(10000),
  holdMs: z.number().int().min(0).max(3000),
  strength: z.number().min(0.1).max(2),
  easing: z.enum(["even", "soft", "snappy", "bouncy"]),
  loop: z.boolean(),
});

export type MoveSelection = z.infer<typeof MoveSelectionSchema>;

type MoveTemplate = {
  description: string;
  whole?: readonly { at: number; pose: Pose }[];
  boneAngles: readonly { at: number; angle: number; scaleY?: number }[];
};

const REST: Pose = [0, 0, 0, 1, 1];

export const MOVE_CATALOG: Record<MoveName, MoveTemplate> = {
  idle_breathe: {
    description: "Gentle breathing expansion and subtle vertical bob",
    whole: [
      { at: 0, pose: REST },
      { at: 0.5, pose: [0, -4, 0, 1.02, 1.03] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.5, angle: 0.04, scaleY: 1.03 },
      { at: 1, angle: 0 },
    ],
  },
  idle_sway: {
    description: "Slow side-to-side sinusoidal sway",
    whole: [
      { at: 0, pose: REST },
      { at: 0.25, pose: [-4, 0, -0.04, 1, 1] },
      { at: 0.75, pose: [4, 0, 0.04, 1, 1] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.25, angle: -0.14 },
      { at: 0.75, angle: 0.14 },
      { at: 1, angle: 0 },
    ],
  },
  idle_float: {
    description: "Smooth hovering rise and fall",
    whole: [
      { at: 0, pose: REST },
      { at: 0.5, pose: [0, -18, 0.02, 1.01, 1.01] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.5, angle: 0.06 },
      { at: 1, angle: 0 },
    ],
  },
  hop: {
    description: "Anticipation crouch, energetic jump, and landing settle",
    whole: [
      { at: 0, pose: REST },
      { at: 0.18, pose: [0, 10, 0, 1.08, 0.9] },
      { at: 0.5, pose: [0, -48, 0, 0.94, 1.08] },
      { at: 0.82, pose: [0, 8, 0, 1.06, 0.92] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.18, angle: 0.08 },
      { at: 0.5, angle: -0.16 },
      { at: 0.82, angle: 0.06 },
      { at: 1, angle: 0 },
    ],
  },
  squash_stretch: {
    description: "Classic cartoon squash and upward stretch",
    whole: [
      { at: 0, pose: REST },
      { at: 0.25, pose: [0, 14, 0, 1.14, 0.86] },
      { at: 0.6, pose: [0, -24, 0, 0.9, 1.14] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.25, angle: -0.1, scaleY: 0.9 },
      { at: 0.6, angle: 0.12, scaleY: 1.1 },
      { at: 1, angle: 0 },
    ],
  },
  tremble: {
    description: "Rapid small-amplitude shiver or tension shake",
    whole: [
      { at: 0, pose: REST },
      { at: 0.15, pose: [-6, 0, -0.05, 1, 1] },
      { at: 0.35, pose: [6, 0, 0.05, 1, 1] },
      { at: 0.55, pose: [-5, 0, -0.04, 1, 1] },
      { at: 0.75, pose: [5, 0, 0.04, 1, 1] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.2, angle: -0.12 },
      { at: 0.45, angle: 0.12 },
      { at: 0.7, angle: -0.1 },
      { at: 1, angle: 0 },
    ],
  },
  nod: {
    description: "Distinct forward tilt and return",
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.35, angle: 0.26 },
      { at: 0.65, angle: -0.05 },
      { at: 1, angle: 0 },
    ],
  },
  wave: {
    description: "Raise appendage and wave back and forth",
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.25, angle: 0.85 },
      { at: 0.45, angle: 0.55 },
      { at: 0.65, angle: 0.9 },
      { at: 0.85, angle: 0.5 },
      { at: 1, angle: 0 },
    ],
  },
  spin_wobble: {
    description: "Energetic rock-and-pulse celebration for emblems",
    whole: [
      { at: 0, pose: REST },
      { at: 0.25, pose: [-8, -10, -0.16, 1.06, 1.06] },
      { at: 0.5, pose: [0, -16, 0, 1.1, 1.1] },
      { at: 0.75, pose: [8, -10, 0.16, 1.06, 1.06] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.25, angle: -0.2 },
      { at: 0.75, angle: 0.2 },
      { at: 1, angle: 0 },
    ],
  },
  bounce_win: {
    description: "Triumphant double bounce with scale pop",
    whole: [
      { at: 0, pose: REST },
      { at: 0.2, pose: [0, -32, -0.05, 1.08, 1.08] },
      { at: 0.45, pose: [0, 6, 0, 1.06, 0.94] },
      { at: 0.7, pose: [0, -22, 0.05, 1.06, 1.06] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.2, angle: -0.22 },
      { at: 0.7, angle: 0.22 },
      { at: 1, angle: 0 },
    ],
  },
  land_impact: {
    description: "Drop from above with heavy squash and rebound",
    whole: [
      { at: 0, pose: [0, -64, 0, 0.92, 1.1] },
      { at: 0.35, pose: [0, 16, 0, 1.16, 0.84] },
      { at: 0.65, pose: [0, -8, 0, 0.97, 1.04] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: -0.15 },
      { at: 0.35, angle: 0.22 },
      { at: 1, angle: 0 },
    ],
  },
  peek_lean: {
    description: "Lean curiously to one side and return",
    whole: [
      { at: 0, pose: REST },
      { at: 0.45, pose: [18, -4, 0.14, 1, 1] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.45, angle: 0.24 },
      { at: 1, angle: 0 },
    ],
  },
  shimmer_pulse: {
    description: "Rhythmic radiant scale pulse",
    whole: [
      { at: 0, pose: REST },
      { at: 0.5, pose: [0, 0, 0, 1.08, 1.08] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.5, angle: 0.08, scaleY: 1.06 },
      { at: 1, angle: 0 },
    ],
  },
  swing_pendulum: {
    description: "Pendulum swing from top pivot",
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.25, angle: 0.28 },
      { at: 0.75, angle: -0.28 },
      { at: 1, angle: 0 },
    ],
  },
  flutter: {
    description: "Quick alternating flaps",
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.2, angle: -0.28 },
      { at: 0.4, angle: 0.18 },
      { at: 0.6, angle: -0.28 },
      { at: 0.8, angle: 0.18 },
      { at: 1, angle: 0 },
    ],
  },
  bow: {
    description: "Deep respectful forward bend and rise",
    whole: [
      { at: 0, pose: REST },
      { at: 0.45, pose: [8, 14, 0.18, 1.02, 0.96] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.45, angle: 0.35 },
      { at: 1, angle: 0 },
    ],
  },
  cheer_raise: {
    description: "Lift upward with a celebratory hold",
    whole: [
      { at: 0, pose: REST },
      { at: 0.35, pose: [0, -22, 0, 1.05, 1.07] },
      { at: 0.7, pose: [0, -20, 0, 1.05, 1.07] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.35, angle: 0.45 },
      { at: 0.7, angle: 0.42 },
      { at: 1, angle: 0 },
    ],
  },
  recoil: {
    description: "Quick startled jolt backward and slow recovery",
    whole: [
      { at: 0, pose: REST },
      { at: 0.18, pose: [-16, -6, -0.14, 0.95, 1.04] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.18, angle: -0.26 },
      { at: 1, angle: 0 },
    ],
  },
  wiggle: {
    description: "Playful multi-cycle twist",
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.2, angle: 0.2 },
      { at: 0.5, angle: -0.2 },
      { at: 0.8, angle: 0.15 },
      { at: 1, angle: 0 },
    ],
  },
  taunt_tilt: {
    description: "Cocked angle pose with small bounce",
    whole: [
      { at: 0, pose: REST },
      { at: 0.3, pose: [6, -8, -0.12, 1.03, 1.03] },
      { at: 0.7, pose: [6, -4, -0.12, 1.03, 1.03] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.3, angle: -0.22 },
      { at: 0.7, angle: -0.18 },
      { at: 1, angle: 0 },
    ],
  },
  slump: {
    description: "Slow downward droop and exhale",
    whole: [
      { at: 0, pose: REST },
      { at: 0.5, pose: [0, 14, 0.06, 1.04, 0.93] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.5, angle: 0.2 },
      { at: 1, angle: 0 },
    ],
  },
  pop_in: {
    description: "Scale up from small with overshoot",
    whole: [
      { at: 0, pose: [0, 12, 0, 0.65, 0.65] },
      { at: 0.55, pose: [0, -8, 0, 1.12, 1.12] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: -0.15 },
      { at: 0.55, angle: 0.1 },
      { at: 1, angle: 0 },
    ],
  },
  gallop_bob: {
    description: "Rhythmic two-beat bobbing stride",
    whole: [
      { at: 0, pose: REST },
      { at: 0.25, pose: [6, -14, 0.06, 1, 1.04] },
      { at: 0.5, pose: [0, 2, 0, 1.03, 0.97] },
      { at: 0.75, pose: [-6, -14, -0.06, 1, 1.04] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.25, angle: 0.16 },
      { at: 0.75, angle: -0.16 },
      { at: 1, angle: 0 },
    ],
  },
  gust_bend: {
    description: "Wind-blown lean and elastic snap-back",
    whole: [
      { at: 0, pose: REST },
      { at: 0.4, pose: [14, 4, 0.14, 1, 0.98] },
      { at: 0.75, pose: [-6, 0, -0.06, 1, 1.01] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.4, angle: 0.34 },
      { at: 0.75, angle: -0.12 },
      { at: 1, angle: 0 },
    ],
  },
  victory_flare: {
    description: "Grand upward stretch, proud hold, and settle",
    whole: [
      { at: 0, pose: REST },
      { at: 0.3, pose: [0, -36, 0, 1.1, 1.12] },
      { at: 0.65, pose: [0, -32, 0, 1.08, 1.1] },
      { at: 1, pose: REST },
    ],
    boneAngles: [
      { at: 0, angle: 0 },
      { at: 0.3, angle: -0.32 },
      { at: 0.65, angle: -0.28 },
      { at: 1, angle: 0 },
    ],
  },
};

const DIRECTIONAL_MOVES = new Set<MoveName>([
  "peek_lean",
  "recoil",
  "bow",
  "gust_bend",
]);

function boneUpSign(bone: Rig["bones"][number]): number {
  if (!bone.tip) return 1;
  const dx = bone.tip.x - bone.joint.x;
  if (Math.abs(dx) < 4) return 1;
  // In Y-down coordinates, positive angle is clockwise: +1 lifts a left-pointing bone upward, -1 lifts a right-pointing bone upward.
  return dx < 0 ? 1 : -1;
}

export function compileMoveSelection(
  selection: MoveSelection,
  rig: Rig,
  clipId: string,
  clipName: string,
): Movement {
  const primary = MOVE_CATALOG[selection.move];
  const boneById = new Map(rig.bones.map((b) => [b.id, b]));
  const dirSign = selection.direction === "left" ? -1 : 1;
  const isDirectionalPrimary = DIRECTIONAL_MOVES.has(selection.move);
  const boneTracks = new Map<string, { at: number; pose: Pose }[]>();

  const mapBoneKeys = (
    template: MoveTemplate,
    bone: Rig["bones"][number],
    isDirectional: boolean,
  ) => {
    const sign = isDirectional ? dirSign : boneUpSign(bone);
    return template.boneAngles.map(({ at, angle, scaleY = 1 }) => {
      const pose: Pose = [0, 0, angle * sign, 1, scaleY];
      return { at, pose };
    });
  };

  for (const boneId of selection.boneIds) {
    const bone = boneById.get(boneId);
    if (!bone) {
      throw new Error(`Unknown bone "${boneId}" for rig "${rig.target.id}"`);
    }
    boneTracks.set(boneId, mapBoneKeys(primary, bone, isDirectionalPrimary));
  }

  if (selection.secondaryMove && selection.secondaryBoneIds?.length) {
    const secondary = MOVE_CATALOG[selection.secondaryMove];
    const isDirSec = DIRECTIONAL_MOVES.has(selection.secondaryMove);
    for (const boneId of selection.secondaryBoneIds) {
      const bone = boneById.get(boneId);
      if (!bone) {
        throw new Error(`Unknown bone "${boneId}" for rig "${rig.target.id}"`);
      }
      if (boneTracks.has(boneId)) continue;
      boneTracks.set(boneId, mapBoneKeys(secondary, bone, isDirSec));
    }
  }

  const totalDuration = selection.lengthMs + selection.holdMs;
  return {
    kind: "movement",
    id: clipId,
    name: clipName,
    target: rig.target,
    length: selection.lengthMs,
    strength: selection.strength,
    hold: selection.holdMs,
    easing: selection.easing,
    ...(selection.loop ? { loop: { start: 0, end: totalDuration } } : {}),
    ...(primary.whole
      ? {
          whole: primary.whole.map(({ at, pose }) => ({
            at,
            pose: [
              isDirectionalPrimary ? pose[0] * dirSign : pose[0],
              pose[1],
              isDirectionalPrimary ? pose[2] * dirSign : pose[2],
              pose[3],
              pose[4],
            ],
          })),
        }
      : {}),
    bones: Array.from(boneTracks.entries(), ([boneId, keys]) => ({
      boneId,
      keys,
    })),
  };
}
