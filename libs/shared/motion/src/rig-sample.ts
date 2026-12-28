import type { Rig, RigTarget } from "./rig.js";

export const targetKey = ({ kind, id }: RigTarget) => `${kind}:${id}`;

export const rigPictureKey = (target: RigTarget, variantId: string) =>
  JSON.stringify([target.kind, target.id, variantId]);

export function boneOrder(bones: Rig["bones"]): Rig["bones"] {
  const ordered: Rig["bones"] = [];
  const children = new Map<string, Rig["bones"]>();
  for (const bone of bones) {
    if (bone.parentId === undefined) {
      ordered.push(bone);
    } else {
      const siblings = children.get(bone.parentId);
      if (siblings) siblings.push(bone);
      else children.set(bone.parentId, [bone]);
    }
  }
  const visited = new Set<string>();
  // The queue is also the result. Walk iteratively for deeply nested rigs.
  const result: Rig["bones"] = [];
  for (const bone of ordered) {
    if (visited.has(bone.id)) continue;
    visited.add(bone.id);
    result.push(bone);
    for (const child of children.get(bone.id) ?? []) ordered.push(child);
  }
  return result;
}

export function normalized(
  weights: Rig["parts"][number]["mesh"]["vertices"][number][2],
): boolean {
  return (
    Math.abs(weights.reduce((sum, [, weight]) => sum + weight, 0) - 1) <= 1e-6
  );
}
