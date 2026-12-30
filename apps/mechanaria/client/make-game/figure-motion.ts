import type { Movement, Pose, Rig } from "mechanaria-engine-frontend/motion";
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
