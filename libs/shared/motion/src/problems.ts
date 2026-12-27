import type { BuiltScene } from "@slotbench/scene";
import type { MotionDocument } from "./document.js";
import { isGridPosition, type Place } from "./place.js";
import { boneOrder, normalized, targetKey, type Rig } from "./rig.js";

const messages = {
  "duplicate-rig": "The subject already has a rig.",
  "duplicate-bone": "The rig already has a bone with this ID.",
  "missing-parent": "The parent bone is missing.",
  "bone-cycle": "The chain of parents contains a cycle.",
  "duplicate-part": "The rig already has a part with this ID.",
  "mesh-index": "A triangle points outside the mesh.",
  "weight-sum": "The weights for the point must add to one.",
  "missing-weight-bone": "A weight refers to a missing bone.",
  "duplicate-weight-bone": "The point already has a weight for this bone.",
  "duplicate-clip": "Another clip has this ID.",
  "duplicate-clip-name": "The subject already has a clip with this name.",
  "missing-rig": "The movement's subject has no rig.",
  "missing-track-bone": "The movement refers to a missing bone.",
  "duplicate-track": "The movement already has a track for this bone.",
  "missing-element": "The scene element is missing.",
  "missing-clip": "The block's clip is missing.",
  "nested-sequence": "A sequence cannot contain another sequence.",
  "position-out-of-grid": "The reel position is outside the scene grid.",
  "symbol-place": "A symbol movement block needs a fixed reel or game place.",
  "element-place": "An element movement plays where its element is.",
  "block-after-end": "The block starts at or after the sequence ends.",
};

export type MotionProblem = {
  code: keyof typeof messages;
  path: (string | number)[];
  message: string;
};

export function problems(motion: MotionDocument): MotionProblem[];
export function problems(
  scene: BuiltScene,
  motion: MotionDocument,
): MotionProblem[];
export function problems(
  input: BuiltScene | MotionDocument,
  document?: MotionDocument,
): MotionProblem[] {
  const scene = "hierarchy" in input ? input : undefined;
  const motion = document ?? (scene ? undefined : input);
  if (!motion || !("rigs" in motion)) throw new TypeError("Expected motion");
  const issues: MotionProblem[] = [];
  const add = (code: MotionProblem["code"], ...path: MotionProblem["path"]) => {
    issues.push({ code, path, message: messages[code] });
  };
  const elements =
    scene && new Set(scene.hierarchy.elements.map(({ id }) => id));
  const checkElement = (id: string, ...path: MotionProblem["path"]) => {
    if (elements && !elements.has(id)) add("missing-element", ...path);
  };
  const checkPlace = (
    place: Place | undefined,
    ...path: MotionProblem["path"]
  ) => {
    if (place?.kind === "element") checkElement(place.id, ...path, "id");
    if (scene && place?.kind === "reel" && !isGridPosition(scene.grid, place))
      add("position-out-of-grid", ...path);
  };
  const rigs = new Map<string, Rig>();
  for (const [index, rig] of motion.rigs.entries()) {
    if (rig.target.kind === "element")
      checkElement(rig.target.id, "rigs", index, "target", "id");
    const key = targetKey(rig.target);
    if (rigs.has(key)) add("duplicate-rig", "rigs", index, "target");
    else rigs.set(key, rig);

    const ids = new Set(rig.bones.map(({ id }) => id));
    const placed = new Set(boneOrder(rig.bones).map(({ id }) => id));
    const seen = new Set<string>();
    for (const [i, bone] of rig.bones.entries()) {
      if (seen.has(bone.id))
        add("duplicate-bone", "rigs", index, "bones", i, "id");
      seen.add(bone.id);
      if (bone.parentId !== undefined && !ids.has(bone.parentId)) {
        add("missing-parent", "rigs", index, "bones", i, "parentId");
      }
    }
    // A chain reaching a missing parent is already reported at the broken link.
    const parents = new Map(
      rig.bones.map(({ id, parentId }) => [id, parentId]),
    );
    for (const [i, { id }] of rig.bones.entries()) {
      const chain = new Set<string>();
      let next: string | undefined = id;
      while (next !== undefined && !placed.has(next) && !chain.has(next)) {
        chain.add(next);
        next = parents.get(next);
      }
      if (next !== undefined && chain.has(next)) {
        add("bone-cycle", "rigs", index, "bones", i, "parentId");
      }
      for (const member of chain) placed.add(member);
    }

    const partIds = new Set<string>();
    for (const [i, part] of rig.parts.entries()) {
      const path = ["rigs", index, "parts", i];
      if (partIds.has(part.id)) add("duplicate-part", ...path, "id");
      partIds.add(part.id);
      for (const [j, vertexIndex] of part.mesh.indices.entries()) {
        if (vertexIndex >= part.mesh.vertices.length)
          add("mesh-index", ...path, "mesh", "indices", j);
      }
      for (const [j, [, , weights]] of part.mesh.vertices.entries()) {
        const weightPath = [...path, "mesh", "vertices", j, 2];
        if (!normalized(weights)) add("weight-sum", ...weightPath);
        const seenWeights = new Set<string>();
        for (const [k, [id]] of weights.entries()) {
          if (!ids.has(id)) add("missing-weight-bone", ...weightPath, k, 0);
          if (seenWeights.has(id))
            add("duplicate-weight-bone", ...weightPath, k, 0);
          seenWeights.add(id);
        }
      }
    }
  }

  const clipIds = new Set<string>();
  const clips = new Map(motion.clips.map((clip) => [clip.id, clip]));
  const names = new Set<string>();
  for (const [index, clip] of motion.clips.entries()) {
    if (clipIds.has(clip.id)) add("duplicate-clip", "clips", index, "id");
    clipIds.add(clip.id);
    const target = clip.kind === "movement" ? targetKey(clip.target) : "scene";
    const name = `${target}:${clip.name.trim()}`;
    if (names.has(name)) add("duplicate-clip-name", "clips", index, "name");
    names.add(name);

    if (clip.kind === "sequence") {
      for (const [i, block] of clip.blocks.entries()) {
        const path = ["clips", index, "blocks", i];
        if (block.start >= clip.length)
          add("block-after-end", ...path, "start");
        checkPlace(block.place, ...path, "place");
        const child = clips.get(block.clipId);
        if (!child) add("missing-clip", ...path, "clipId");
        else if (child.kind === "sequence")
          add("nested-sequence", ...path, "clipId");
        else if (child.kind === "movement") {
          const { target } = child;
          if (
            target.kind === "symbol" &&
            block.place?.kind !== "reel" &&
            block.place?.kind !== "game"
          )
            add("symbol-place", ...path, "place");
          if (
            target.kind === "element" &&
            block.place &&
            (block.place.kind !== "element" || block.place.id !== target.id)
          )
            add("element-place", ...path, "place");
        }
      }
      continue;
    }
    if (clip.kind !== "movement") {
      checkPlace(clip.place, "clips", index, "place");
      continue;
    }
    if (clip.target.kind === "element")
      checkElement(clip.target.id, "clips", index, "target", "id");
    const rig = rigs.get(target);
    if (!rig) {
      add("missing-rig", "clips", index, "target");
      continue;
    }
    const ids = new Set(rig.bones.map(({ id }) => id));
    const tracks = new Set<string>();
    for (const [i, { boneId }] of clip.bones.entries()) {
      if (!ids.has(boneId))
        add("missing-track-bone", "clips", index, "bones", i, "boneId");
      if (tracks.has(boneId))
        add("duplicate-track", "clips", index, "bones", i, "boneId");
      tracks.add(boneId);
    }
  }
  return issues;
}
