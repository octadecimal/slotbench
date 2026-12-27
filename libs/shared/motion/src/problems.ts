import type { MotionDocument } from "./document.js";
import { particleFrames } from "./effect-moment.js";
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
  "invalid-particle-frames":
    "The particle source must refer to one frames clip.",
};

export type MotionProblem = {
  code: keyof typeof messages;
  path: (string | number)[];
  message: string;
};

export function problems(motion: MotionDocument): MotionProblem[] {
  const issues: MotionProblem[] = [];
  const add = (code: MotionProblem["code"], ...path: MotionProblem["path"]) => {
    issues.push({ code, path, message: messages[code] });
  };
  const rigs = new Map<string, Rig>();
  for (const [index, rig] of motion.rigs.entries()) {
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
  const names = new Set<string>();
  for (const [index, clip] of motion.clips.entries()) {
    if (clipIds.has(clip.id)) add("duplicate-clip", "clips", index, "id");
    clipIds.add(clip.id);
    const subject = clip.kind === "movement" ? clip.target : clip.place;
    const scope =
      "id" in subject
        ? targetKey(subject)
        : subject.kind === "reel"
          ? `reel:${subject.column}:${subject.row}`
          : subject.kind;
    const name = `${scope}:${clip.name.trim()}`;
    if (names.has(name)) add("duplicate-clip-name", "clips", index, "name");
    names.add(name);

    if (clip.kind !== "movement") {
      if (clip.kind === "effect" && clip.recipe.kind === "particles") {
        const sprite = clip.recipe.sprite;
        if (
          sprite.kind === "frames" &&
          !particleFrames(motion.clips, sprite.clipId)
        ) {
          add(
            "invalid-particle-frames",
            "clips",
            index,
            "recipe",
            "sprite",
            "clipId",
          );
        }
      }
      continue;
    }
    const target = targetKey(clip.target);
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
