import type {
  LiveEffect,
  Movement,
  Pose,
  Rig,
  Sequence,
} from "mechanaria-engine-frontend/motion";
import type { Point, VariantRef } from "@slotbench/scene";
import { winRules } from "./wins.ts";

const restPose: Pose = [0, 0, 0, 1, 1];

function jumpKeyframes(
  startMs: number,
  durationMs: number,
  totalMs: number,
  jumpPx: number,
): { readonly at: number; readonly pose: Pose }[] {
  const f = winRules.figure;
  const at = (localShare: number) =>
    (startMs + localShare * durationMs) / totalMs;
  const windUpEnd = f.windUpShare;
  const airEnd = windUpEnd + f.airShare;
  const airMid = (windUpEnd + airEnd) / 2;
  const airUp = windUpEnd + f.airShare * 0.25;
  const airDown = windUpEnd + f.airShare * 0.75;
  const landingMid = airEnd + f.landingShare * 0.5;
  return [
    {
      at: at(windUpEnd * 0.8),
      pose: [0, 0, 0, f.windUpScaleX, f.windUpScaleY],
    },
    { at: at(windUpEnd), pose: [0, 0, 0, f.airScaleX, f.airScaleY] },
    { at: at(airUp), pose: [0, -0.75 * jumpPx, 0, 0.96, 1.04] },
    { at: at(airMid), pose: [0, -jumpPx, 0, 1, 1] },
    { at: at(airDown), pose: [0, -0.75 * jumpPx, 0, 0.96, 1.04] },
    { at: at(airEnd), pose: [0, 0, 0, 0.95, 1.04] },
    { at: at(landingMid), pose: [0, 0, 0, f.landingScaleX, f.landingScaleY] },
    { at: at(1), pose: restPose },
  ];
}

/** Builds a single-bone (`feet`), single-part (`body`) rig for a figure with an alternate `cheer` picture. */
export function buildFigureRig(
  elementId: string,
  variant: VariantRef,
  feet: Point,
  cheerPictureId: string,
): Rig {
  const { width, height } = variant.crop.output;
  return {
    target: { kind: "element", id: elementId },
    variant,
    bones: [{ id: "feet", name: "feet", joint: feet }],
    parts: [
      {
        id: "body",
        pictureId: variant.id,
        region: { x: 0, y: 0, width, height },
        pictures: { cheer: { pictureId: cheerPictureId } },
        mesh: {
          vertices: [
            [0, 0, [["feet", 1]]],
            [width, 0, [["feet", 1]]],
            [width, height, [["feet", 1]]],
            [0, height, [["feet", 1]]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
    ],
  };
}

/** Builds `idle`, `win-small`, `win-medium`, `win-big`, and `way-back` clips for the figure. */
export function buildFigureClips(
  elementId: string,
  figureHeight: number,
  maxJumpPx: number,
): Movement[] {
  const f = winRules.figure;
  const target = { kind: "element" as const, id: elementId };
  const mediumJumpPx = Math.min(f.mediumJumpHeight * figureHeight, maxJumpPx);
  const bigBasePx = Math.min(f.bigJumpHeight * figureHeight, maxJumpPx);
  const bigTotalMs = winRules.lengths.big;
  const bigJumpsEndMs = f.bigJumpShares.length * f.bigJumpMs;

  const bigKeys: { at: number; pose: Pose }[] = [{ at: 0, pose: restPose }];
  for (const [index, share] of f.bigJumpShares.entries()) {
    const startMs = index * f.bigJumpMs;
    const keys = jumpKeyframes(
      startMs,
      f.bigJumpMs,
      bigTotalMs,
      bigBasePx * share,
    );
    // Avoid duplicate `at` when consecutive jumps meet at `startMs / bigTotalMs`.
    for (const key of keys) {
      if (key.at > bigKeys.at(-1)!.at) bigKeys.push(key);
    }
  }
  if (bigTotalMs > bigJumpsEndMs) {
    const swaySpan = (bigTotalMs - bigJumpsEndMs) / bigTotalMs;
    const startAt = bigJumpsEndMs / bigTotalMs;
    bigKeys.push(
      { at: startAt + swaySpan * 0.25, pose: [0, 0, -0.025, 1.01, 0.99] },
      { at: startAt + swaySpan * 0.65, pose: [0, 0, 0.025, 0.99, 1.01] },
      { at: 1, pose: restPose },
    );
  }

  return [
    {
      kind: "movement",
      id: `${elementId}-idle`,
      name: "idle",
      target,
      length: f.breatheMs,
      strength: 1,
      hold: 0,
      easing: "soft",
      loop: { start: 0, end: f.breatheMs },
      bones: [
        {
          boneId: "feet",
          keys: [
            { at: 0, pose: restPose },
            { at: 0.5, pose: [0, 0, 0, 1, 1 + f.breatheAmplitude] },
            { at: 1, pose: restPose },
          ],
        },
      ],
    },
    {
      kind: "movement",
      id: `${elementId}-win-small`,
      name: "win-small",
      target,
      length: f.smallSquashMs,
      strength: 1,
      hold: 10_000,
      easing: "even",
      keepPictures: true,
      bones: [
        {
          boneId: "feet",
          keys: [
            { at: 0, pose: restPose },
            {
              at: 0.45,
              pose: [0, 0, 0, f.smallSquashScaleX, f.smallSquashScaleY],
            },
            { at: 1, pose: restPose },
          ],
        },
      ],
      pictures: [
        {
          partId: "body",
          keys: [
            { at: 0, picture: null },
            { at: 0.45, picture: "cheer" },
          ],
        },
      ],
    },
    {
      kind: "movement",
      id: `${elementId}-win-medium`,
      name: "win-medium",
      target,
      length: f.mediumJumpMs,
      strength: 1,
      hold: 10_000,
      easing: "even",
      keepPictures: true,
      bones: [
        {
          boneId: "feet",
          keys: [
            { at: 0, pose: restPose },
            ...jumpKeyframes(0, f.mediumJumpMs, f.mediumJumpMs, mediumJumpPx),
          ],
        },
      ],
      pictures: [
        {
          partId: "body",
          keys: [
            { at: 0, picture: null },
            { at: f.windUpShare, picture: "cheer" },
          ],
        },
      ],
    },
    {
      kind: "movement",
      id: `${elementId}-win-big`,
      name: "win-big",
      target,
      length: bigTotalMs,
      strength: 1,
      hold: 10_000,
      easing: "even",
      keepPictures: true,
      bones: [{ boneId: "feet", keys: bigKeys }],
      pictures: [
        {
          partId: "body",
          keys: [
            { at: 0, picture: null },
            {
              at: (f.windUpShare * f.bigJumpMs) / bigTotalMs,
              picture: "cheer",
            },
          ],
        },
      ],
    },
    {
      kind: "movement",
      id: `${elementId}-way-back`,
      name: "way-back",
      target,
      length: f.wayBackMs,
      strength: 1,
      hold: 0,
      easing: "even",
      keepPictures: true,
      bones: [
        {
          boneId: "feet",
          keys: [
            { at: 0, pose: restPose },
            { at: 0.45, pose: [0, 0, 0, 1.05, 0.9] },
            { at: 1, pose: restPose },
          ],
        },
      ],
      pictures: [
        {
          partId: "body",
          keys: [
            { at: 0, picture: "cheer" },
            { at: 0.45, picture: null },
          ],
        },
      ],
    },
  ];
}

/** Builds a centered single-bone rig for the game logo. */
export function buildLogoRig(elementId: string, variant: VariantRef): Rig {
  const { width, height } = variant.crop.output;
  return {
    target: { kind: "element", id: elementId },
    variant,
    bones: [
      { id: "center", name: "center", joint: { x: width / 2, y: height / 2 } },
    ],
    parts: [
      {
        id: "body",
        pictureId: variant.id,
        region: { x: 0, y: 0, width, height },
        mesh: {
          vertices: [
            [0, 0, [["center", 1]]],
            [width, 0, [["center", 1]]],
            [width, height, [["center", 1]]],
            [0, height, [["center", 1]]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
    ],
  };
}

/** Builds the `logo-win` clip that swells the logo by 14% and eases back. */
export function buildLogoClip(elementId: string): Movement {
  const s = 1 + winRules.logoSwell;
  return {
    kind: "movement",
    id: `${elementId}-win`,
    name: "logo-win",
    target: { kind: "element", id: elementId },
    length: 700,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [
      {
        boneId: "center",
        keys: [
          { at: 0, pose: restPose },
          { at: 0.4, pose: [0, 0, 0, s, s] },
          { at: 1, pose: restPose },
        ],
      },
    ],
  };
}

/** Builds `particles-small`, `particles-medium`, and `particles-big` scene sequences. */
export function buildParticleClips(
  maxParticleSize: number,
  colorHex: string,
  particlePictureId?: string,
): (LiveEffect | Sequence)[] {
  const color = particlePictureId
    ? 0xffffff
    : Number.parseInt(colorHex.slice(1), 16);
  const sprite: Extract<LiveEffect["recipe"], { kind: "particles" }>["sprite"] =
    particlePictureId
      ? { kind: "picture", pictureId: particlePictureId }
      : { kind: "shape", shape: "circle" };
  const maxLife = 2200;
  const clips: (LiveEffect | Sequence)[] = [];

  for (const size of ["small", "medium", "big"] as const) {
    const total = winRules.particles[size];
    const backCount = Math.floor(total / 2);
    const frontCount = total - backCount;
    const backBurst = winRules.particles.burstMs[size];
    const frontBurst =
      size === "big" ? winRules.particles.bigFrontBurstMs : backBurst;
    const frontDelay = size === "big" ? winRules.particles.bigFrontDelayMs : 0;

    const makeEffect = (
      id: string,
      place: LiveEffect["place"],
      count: number,
      burstMs: number,
    ): LiveEffect => ({
      kind: "effect",
      id,
      name: id,
      place,
      length: burstMs + maxLife,
      recipe: {
        kind: "particles",
        emission: { kind: "burst", count, duration: burstMs },
        life: [1400, maxLife],
        speed: [180, 320],
        angle: [Math.PI / 2 - 0.12, Math.PI / 2 + 0.12],
        drag: 0.4,
        gravity: 160,
        spin: [-2, 2],
        edge: "top",
        sway: [18, 1200],
        size: [
          [0, maxParticleSize * 0.7],
          [0.5, maxParticleSize],
          [1, maxParticleSize * 0.85],
        ],
        opacity: [
          [0, 0],
          [0.12, 0.9],
          [0.8, 0.85],
          [1, 0],
        ],
        color: [[0, color]],
        sprite,
      },
    });

    const backId = `particles-${size}-back`;
    const frontId = `particles-${size}-front`;
    const backLen = backBurst + maxLife;
    const frontLen = frontBurst + maxLife;
    clips.push(
      makeEffect(
        backId,
        { kind: "element", id: "game-background" },
        backCount,
        backBurst,
      ),
      makeEffect(frontId, { kind: "screen" }, frontCount, frontBurst),
      {
        kind: "sequence",
        id: `particles-${size}`,
        name: `particles-${size}`,
        length: Math.max(backLen, frontDelay + frontLen),
        blocks: [
          { id: "back", clipId: backId, start: 0, length: backLen },
          { id: "front", clipId: frontId, start: frontDelay, length: frontLen },
        ],
        markers: [],
      },
    );
  }
  return clips;
}
