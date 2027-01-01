// Gives the tall picture of Opening Six, and the one beneath it, a short movement, and its
// figure the reach that starts an opening:
//   node apps/mechanaria/client/make-game/tall-movements.ts libs/mechanaria/games/opening-six
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { argv } from "node:process";
import { motionChecksum, readMotion } from "mechanaria-engine-frontend/motion";
import * as z from "zod";

/** The size of both pictures, which tall-pictures.ts draws. */
const width = 100;
const height = 270;
const row = height / 3;
const length = 2400;
/** From here on it only breathes. */
const loopStart = 1000;

/** How a bone is moved: by x and y, turned, and grown along x and y. */
type Pose = readonly [number, number, number, number, number];
const still: Pose = [0, 0, 0, 1, 1];
const at = (ms: number, pose: Pose) => ({ at: ms / length, pose });

/** A part of a picture that grows from `from` to `full` and then breathes. */
function grow(from: number, full: number, sway: number) {
  // Too small to be seen: nothing lies under a symbol that has not left yet.
  const small: Pose = [0, 0, 0, 0.001, 0.001];
  const breathing: Pose = [0, 0, sway, 1.01, 1.015];
  return [
    at(0, small),
    ...(from > 0 ? [at(from, small)] : []),
    at(full - 100, [0, 0, 0, 1.04, 1.06]),
    at(full, still),
    at(loopStart, still),
    at((loopStart + length) / 2, breathing),
    at(length, still),
  ];
}

/** A picture as a rig of strips, each with its own bone at its lower edge. */
function rig(
  id: string,
  strips: readonly { id: string; y: number; h: number }[],
) {
  return {
    target: { kind: "element", id },
    variant: {
      id: `${id}-1`,
      assetId: id,
      sourceId: `${id}-1`,
      crop: {
        source: { width, height },
        region: { width, height, x: 0, y: 0 },
        output: { width, height },
      },
      pivot: { x: width / 2, y: height / 2 },
    },
    bones: strips.map((part) => ({
      id: part.id,
      name: part.id,
      joint: { x: width / 2, y: part.y + part.h },
    })),
    // One part shows the whole picture, each strip of it with corners of its own.
    parts: [
      {
        id: "picture",
        pictureId: `${id}-1`,
        region: { width, height, x: 0, y: 0 },
        mesh: {
          vertices: strips.flatMap((strip) =>
            [
              [0, strip.y],
              [width, strip.y],
              [width, strip.y + strip.h],
              [0, strip.y + strip.h],
            ].map(([x, y]) => [x, y, [[strip.id, 1]]]),
          ),
          indices: strips.flatMap((_, index) =>
            [0, 1, 2, 0, 2, 3].map((corner) => 4 * index + corner),
          ),
        },
      },
    ],
  };
}

function opens(id: string, bones: Record<string, ReturnType<typeof grow>>) {
  return {
    kind: "movement",
    id: `${id}-opens`,
    name: "opens",
    target: { kind: "element", id },
    length,
    strength: 1,
    hold: 0,
    easing: "soft",
    loop: { start: loopStart, end: length },
    bones: Object.entries(bones).map(([boneId, keys]) => ({ boneId, keys })),
  };
}

/** The figure leans to the reels, and the mark says when it is there. */
const reach = [
  {
    kind: "movement",
    id: "piece-gardener-reach",
    name: "reach",
    target: { kind: "element", id: "piece-gardener" },
    length: 600,
    strength: 1,
    hold: 0,
    easing: "soft",
    bones: [
      {
        boneId: "feet",
        keys: [
          { at: 0, pose: still },
          { at: 0.3, pose: [0, 0, -0.09, 0.98, 1.04] },
          { at: 0.55, pose: [0, 0, -0.07, 1.01, 0.99] },
          { at: 1, pose: still },
        ],
      },
    ],
  },
  {
    kind: "sequence",
    id: "piece-gardener-reach-out",
    name: "reach out",
    length: 600,
    blocks: [
      { id: "b1", clipId: "piece-gardener-reach", start: 0, length: 600 },
    ],
    markers: [{ name: "there", at: 220 }],
  },
];

const folder = argv[2];
if (folder === undefined) throw new Error("Name the folder of the game.");
const sceneFile = join(folder, "scene/scene.json");
const sceneText = await readFile(sceneFile, "utf8");
const scene = z
  .looseObject({ animation: z.looseObject({ motion: z.string() }) })
  .parse(JSON.parse(sceneText));
const nameOf = (checksum: string) =>
  `scene/motion-${checksum.slice(0, 8)}.json`;
const before = nameOf(scene.animation.motion);
const target = z.looseObject({ id: z.string() });
const entry = z.looseObject({
  id: z.string().optional(),
  target: target.optional(),
});
const motion = z
  .looseObject({ rigs: z.array(entry), clips: z.array(entry) })
  .parse(JSON.parse(await readFile(join(folder, before), "utf8")));
const ours = ["tall-top", "tall-water"];
const others = (list: z.infer<typeof entry>[]) =>
  list.filter(
    (one) =>
      !ours.includes(one.target?.id ?? "") &&
      !reach.some(({ id }) => id === one.id),
  );
const made = {
  ...motion,
  rigs: [
    ...others(motion.rigs),
    // From the bottom up, so that the lowest row is there first.
    rig("tall-top", [
      { id: "top", y: 0, h: row },
      { id: "middle", y: row, h: row },
      { id: "bottom", y: 2 * row, h: row },
    ]),
    rig("tall-water", [{ id: "pool", y: 0, h: height }]),
  ],
  clips: [
    ...others(motion.clips),
    opens("tall-top", {
      bottom: grow(100, 420, 0.015),
      middle: grow(200, 520, -0.012),
      top: grow(300, 620, 0.015),
    }),
    opens("tall-water", { pool: grow(0, 500, 0) }),
    ...reach,
  ],
};
const checksum = await motionChecksum(readMotion(made));
const after = nameOf(checksum);
await rm(join(folder, before));
await writeFile(join(folder, after), `${JSON.stringify(made, null, 2)}\n`);
// The scene also records the picture that each rig was fitted to.
let text = sceneText.replace(scene.animation.motion, checksum);
for (const id of ours) {
  if (text.includes(`"variant": "${id}-1"`)) continue;
  const fitted = { target: { kind: "element", id }, variant: `${id}-1` };
  text = text.replace('"fitted": [', `"fitted": [${JSON.stringify(fitted)},`);
}
await writeFile(sceneFile, text);
const listFile = join(folder, "made.json");
const list = await readFile(listFile, "utf8");
await writeFile(listFile, list.replace(before, after));
