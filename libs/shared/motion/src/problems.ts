import { contains, type BuiltScene } from "@slotbench/scene";
import { clipSubject } from "./clip-subject.js";
import type { MotionDocument } from "./document.js";
import { isGridPosition, type Place } from "./place.js";
import {
  boneOrder,
  normalized,
  rigPictureKey,
  targetKey,
  type Rig,
} from "./rig.js";
import { scenePictures } from "./scene-pictures.js";

const messages = {
  "missing-document": "The scene's animation file is missing.",
  "wrong-checksum": "The animation file does not match the scene.",
  "missing-layout": "The scene has no portrait layout.",
  "missing-look": "The look is missing from the scene.",
  "picture-changed":
    "The picture changed and its animation has not been checked yet.",
  "picture-kept": "The previous animation is kept for this changed picture.",
  "fitted-rig-mismatch":
    "The scene's animation record does not match the rig's picture.",
  "missing-symbol": "The symbol is missing from the scene.",
  "duplicate-rig": "The subject already has a rig for this picture.",
  "duplicate-bone": "The rig already has a bone with this ID.",
  "missing-parent": "The parent bone is missing.",
  "bone-cycle": "The chain of parents contains a cycle.",
  "duplicate-part": "The rig already has a part with this ID.",
  "mesh-index": "A triangle points outside the mesh.",
  "weight-sum": "The weights for the point must add to one.",
  "missing-weight-bone": "A weight refers to a missing bone.",
  "duplicate-weight-bone": "The point already has a weight for this bone.",
  "missing-stance-bone": "The stance refers to a missing bone.",
  "stance-uncut-parts": "A rig with a stance requires cut parts.",
  "stance-picture-alias":
    "A stance part picture ID must differ from the output variant ID.",
  "stance-uncut-effects":
    "A rig with a stance cannot use uncut variant effects.",
  "stance-region-out-of-bounds":
    "The part region exceeds the stance cutting picture.",
  "missing-soft-joint-bone": "The soft joint refers to a missing bone.",
  "duplicate-clip": "Another clip has this ID.",
  "duplicate-clip-name": "The subject already has a clip with this name.",
  "missing-rig": "The movement's subject has no rig.",
  "missing-track-bone": "The movement refers to a missing bone.",
  "duplicate-track": "The movement already has a track for this bone.",
  "duplicate-picture-track":
    "The movement already has a picture track for this part.",
  "missing-picture-part":
    "The movement's picture track refers to a missing part.",
  "missing-part-picture":
    "The movement refers to a picture the rig does not have.",
  "missing-element": "The scene element is missing.",
  "missing-clip": "The block's clip is missing.",
  "nested-sequence": "A sequence cannot contain another sequence.",
  "position-out-of-grid": "The reel position is outside the scene grid.",
  "symbol-place": "A symbol movement block needs a fixed reel or game place.",
  "element-place": "An element movement plays where its element is.",
  "block-after-end": "The block starts at or after the sequence ends.",
};

export type CheckedMotion = {
  document: MotionDocument;
  checksum: string;
};

export type MotionProblem = {
  code: keyof typeof messages;
  source: "scene" | "motion";
  path: (string | number)[];
  message: string;
};

export type StancePartProblemCode =
  "stance-uncut-parts" | "stance-picture-alias";

export function stancePartProblem(
  variantId: string,
  hasPacked: boolean,
  pictureId: string,
): StancePartProblemCode | undefined {
  if (!hasPacked) return "stance-uncut-parts";
  if (pictureId === variantId) return "stance-picture-alias";
  return undefined;
}

export function problemMessage(code: MotionProblem["code"]): string {
  return messages[code];
}

export function problems(motion: MotionDocument): MotionProblem[];
export function problems(
  scene: BuiltScene,
  motion: CheckedMotion | undefined,
): MotionProblem[];
export function problems(
  input: BuiltScene | MotionDocument,
  checked?: CheckedMotion,
): MotionProblem[] {
  const scene = "hierarchy" in input ? input : undefined;
  const motion = "hierarchy" in input ? checked?.document : input;
  if (!scene && (!motion || !("rigs" in motion))) {
    throw new TypeError("Expected motion");
  }
  const issues: MotionProblem[] = [];
  const add = (
    code: MotionProblem["code"],
    source: MotionProblem["source"],
    ...path: MotionProblem["path"]
  ) => {
    issues.push({ code, source, path, message: messages[code] });
  };

  if (scene?.animation) {
    if (!checked) {
      add("missing-document", "scene", "animation", "motion");
    } else if (checked.checksum !== scene.animation.motion) {
      add("wrong-checksum", "scene", "animation", "motion");
    }
  }

  const elements =
    scene && new Set(scene.hierarchy.elements.map(({ id }) => id));
  const sceneSymbols =
    scene &&
    new Set([
      ...(scene.symbols?.map(({ id }) => id) ?? []),
      ...scene.grid.symbols,
    ]);
  const checkElement = (
    id: string,
    source: MotionProblem["source"],
    ...path: MotionProblem["path"]
  ) => {
    if (elements && !elements.has(id)) add("missing-element", source, ...path);
  };
  const checkSymbol = (
    id: string,
    source: MotionProblem["source"],
    ...path: MotionProblem["path"]
  ) => {
    if (sceneSymbols && !sceneSymbols.has(id)) {
      add("missing-symbol", source, ...path);
    }
  };
  const checkPlace = (
    place: Place | undefined,
    ...path: MotionProblem["path"]
  ) => {
    if (place?.kind === "element")
      checkElement(place.id, "motion", ...path, "id");
    if (scene && place?.kind === "reel" && !isGridPosition(scene.grid, place))
      add("position-out-of-grid", "motion", ...path);
  };

  type FittedItem = {
    index: number;
    entry: NonNullable<BuiltScene["animation"]>["fitted"][number];
  };
  const fittedByTarget = new Map<string, FittedItem[]>();
  const validTargets = new Set<string>();
  if (scene?.animation) {
    for (const [index, entry] of scene.animation.fitted.entries()) {
      const tKey = targetKey(entry.target);
      const list = fittedByTarget.get(tKey);
      if (list) list.push({ index, entry });
      else fittedByTarget.set(tKey, [{ index, entry }]);

      if (entry.layout === "portrait" && !scene.layouts.portrait) {
        add("missing-layout", "scene", "animation", "fitted", index, "layout");
      }
      if (
        entry.look !== undefined &&
        !scene.looks?.some((l) => l.id === entry.look)
      ) {
        add("missing-look", "scene", "animation", "fitted", index, "look");
      }

      if (entry.target.kind === "element") {
        if (!elements?.has(entry.target.id)) {
          add(
            "missing-element",
            "scene",
            "animation",
            "fitted",
            index,
            "target",
            "id",
          );
          continue;
        }
      } else if (!sceneSymbols?.has(entry.target.id)) {
        add(
          "missing-symbol",
          "scene",
          "animation",
          "fitted",
          index,
          "target",
          "id",
        );
        continue;
      }
      validTargets.add(tKey);
    }
  }

  const rigsByPicture = new Map<string, Rig>();
  const rigsByTarget = new Map<string, Rig[]>();
  const firstRigIndex = new Map<string, number>();
  if (motion) {
    for (const [index, rig] of motion.rigs.entries()) {
      const tKey = targetKey(rig.target);
      if (!firstRigIndex.has(tKey)) firstRigIndex.set(tKey, index);
      if (rig.target.kind === "element") {
        checkElement(rig.target.id, "motion", "rigs", index, "target", "id");
        if (elements?.has(rig.target.id)) validTargets.add(tKey);
      } else {
        checkSymbol(rig.target.id, "motion", "rigs", index, "target", "id");
        if (sceneSymbols?.has(rig.target.id)) validTargets.add(tKey);
      }
      const picKey = rigPictureKey(rig.target, rig.variant.id);
      if (rigsByPicture.has(picKey)) {
        add("duplicate-rig", "motion", "rigs", index, "target");
      } else {
        rigsByPicture.set(picKey, rig);
      }
      const list = rigsByTarget.get(tKey);
      if (list) list.push(rig);
      else rigsByTarget.set(tKey, [rig]);

      const ids = new Set(rig.bones.map(({ id }) => id));
      const placed = new Set(boneOrder(rig.bones).map(({ id }) => id));
      const seen = new Set<string>();
      for (const [i, bone] of rig.bones.entries()) {
        if (seen.has(bone.id))
          add("duplicate-bone", "motion", "rigs", index, "bones", i, "id");
        seen.add(bone.id);
        if (bone.parentId !== undefined && !ids.has(bone.parentId)) {
          add(
            "missing-parent",
            "motion",
            "rigs",
            index,
            "bones",
            i,
            "parentId",
          );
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
          add("bone-cycle", "motion", "rigs", index, "bones", i, "parentId");
        }
        for (const member of chain) placed.add(member);
      }

      if (rig.stance) {
        for (const boneId of Object.keys(rig.stance.turns)) {
          if (!ids.has(boneId)) {
            add(
              "missing-stance-bone",
              "motion",
              "rigs",
              index,
              "stance",
              "turns",
              boneId,
            );
          }
        }
        const elementById =
          scene && new Map(scene.hierarchy.elements.map((el) => [el.id, el]));
        const rigElement =
          rig.target.kind === "element"
            ? elementById?.get(rig.target.id)
            : undefined;
        if (rigElement) {
          const children =
            rigElement.kind === "prop" ? rigElement.children : [];
          const hasPlainSceneEffect = scene!.hierarchy.elements.some((el) => {
            if (el.kind !== "shadow" && el.kind !== "glow") return false;
            if ("variantId" in el) return false;
            return (
              ("castBy" in el && el.castBy === rigElement.id) ||
              children.includes(el.id)
            );
          });
          if (hasPlainSceneEffect) {
            add("stance-uncut-effects", "motion", "rigs", index, "stance");
          }
        }
        for (const [i, part] of rig.parts.entries()) {
          const partIssue = stancePartProblem(
            rig.variant.id,
            part.packed !== undefined,
            part.pictureId,
          );
          if (partIssue === "stance-uncut-parts") {
            add(partIssue, "motion", "rigs", index, "parts", i);
          } else if (partIssue === "stance-picture-alias") {
            add(partIssue, "motion", "rigs", index, "parts", i, "pictureId");
          }
          if (part.pictures) {
            for (const [name, alt] of Object.entries(part.pictures)) {
              if (alt.pictureId === rig.variant.id) {
                add(
                  "stance-picture-alias",
                  "motion",
                  "rigs",
                  index,
                  "parts",
                  i,
                  "pictures",
                  name,
                  "pictureId",
                );
              }
            }
          }
          if (!contains(rig.stance.size, part.region)) {
            add(
              "stance-region-out-of-bounds",
              "motion",
              "rigs",
              index,
              "parts",
              i,
              "region",
            );
          }
        }
      }

      const partIds = new Set<string>();
      for (const [i, part] of rig.parts.entries()) {
        const path = ["rigs", index, "parts", i] as const;
        if (part.softJoint !== undefined && !ids.has(part.softJoint)) {
          add("missing-soft-joint-bone", "motion", ...path, "softJoint");
        }
        if (partIds.has(part.id))
          add("duplicate-part", "motion", ...path, "id");
        partIds.add(part.id);
        for (const [j, vertexIndex] of part.mesh.indices.entries()) {
          if (vertexIndex >= part.mesh.vertices.length)
            add("mesh-index", "motion", ...path, "mesh", "indices", j);
        }
        for (const [j, [, , weights]] of part.mesh.vertices.entries()) {
          const weightPath = [...path, "mesh", "vertices", j, 2] as const;
          if (!normalized(weights)) add("weight-sum", "motion", ...weightPath);
          const seenWeights = new Set<string>();
          for (const [k, [id]] of weights.entries()) {
            if (!ids.has(id))
              add("missing-weight-bone", "motion", ...weightPath, k, 0);
            if (seenWeights.has(id))
              add("duplicate-weight-bone", "motion", ...weightPath, k, 0);
            seenWeights.add(id);
          }
        }
      }
    }
  }

  if (scene?.animation && validTargets.size > 0) {
    const layouts: ("landscape" | "portrait")[] = scene.layouts.portrait
      ? ["landscape", "portrait"]
      : ["landscape"];
    const looks: (string | undefined)[] = [
      undefined,
      ...(scene.looks?.map((l) => l.id) ?? []),
    ];
    const viewsByTarget = new Map<string, Map<string, Set<string>>>();
    for (const layout of layouts) {
      for (const look of looks) {
        const viewKey = `${layout}\0${look ?? ""}`;
        const pics = scenePictures(scene, layout, look);
        for (const tKey of validTargets) {
          const shown = pics.get(tKey);
          if (shown === undefined) continue;
          let byShown = viewsByTarget.get(tKey);
          if (!byShown) {
            byShown = new Map();
            viewsByTarget.set(tKey, byShown);
          }
          let viewSet = byShown.get(shown);
          if (!viewSet) {
            viewSet = new Set();
            byShown.set(shown, viewSet);
          }
          viewSet.add(viewKey);
        }
      }
    }
    for (const [tKey, byShown] of viewsByTarget) {
      const entriesForTarget = fittedByTarget.get(tKey) ?? [];
      const subjectRigs = rigsByTarget.get(tKey) ?? [];
      for (const [shown, views] of byShown) {
        if (entriesForTarget.some(({ entry }) => entry.variant === shown)) {
          continue;
        }
        if (entriesForTarget.length === 0) {
          if (subjectRigs.some((r) => r.variant.id === shown)) continue;
          const rigIdx = firstRigIndex.get(tKey);
          if (rigIdx !== undefined) {
            add("picture-changed", "motion", "rigs", rigIdx, "variant", "id");
          }
          continue;
        }
        const matchingEntries = entriesForTarget.filter(({ entry }) =>
          views.has(`${entry.layout ?? "landscape"}\0${entry.look ?? ""}`),
        );
        if (matchingEntries.length > 0) {
          const undecided = matchingEntries.find(
            ({ entry }) => entry.kept !== shown,
          );
          if (undecided) {
            add(
              "picture-changed",
              "scene",
              "animation",
              "fitted",
              undecided.index,
            );
          } else {
            const kept = matchingEntries.find(
              ({ entry }) => entry.kept === shown,
            )!;
            add("picture-kept", "scene", "animation", "fitted", kept.index);
          }
        } else {
          const kept = entriesForTarget.find(
            ({ entry }) => entry.kept === shown,
          );
          if (kept) {
            add("picture-kept", "scene", "animation", "fitted", kept.index);
          } else {
            add(
              "picture-changed",
              "scene",
              "animation",
              "fitted",
              entriesForTarget[0]!.index,
            );
          }
        }
      }
    }
  }

  if (scene?.animation && motion) {
    const unmatchedFittedCount = new Map<string, number>();
    for (const [index, entry] of scene.animation.fitted.entries()) {
      const tKey = targetKey(entry.target);
      if (!validTargets.has(tKey)) continue;
      const subjectRigs = rigsByTarget.get(tKey) ?? [];
      if (!subjectRigs.some((r) => r.variant.id === entry.variant)) {
        unmatchedFittedCount.set(
          tKey,
          (unmatchedFittedCount.get(tKey) ?? 0) + 1,
        );
        add(
          "fitted-rig-mismatch",
          "scene",
          "animation",
          "fitted",
          index,
          "variant",
        );
      }
    }
    const unmatchedRigsByTarget = new Map<string, number[]>();
    for (const [index, rig] of motion.rigs.entries()) {
      const tKey = targetKey(rig.target);
      if (!validTargets.has(tKey)) continue;
      const entries = fittedByTarget.get(tKey) ?? [];
      const hasMatch = entries.some(
        ({ entry }) => entry.variant === rig.variant.id,
      );
      if (!hasMatch) {
        const list = unmatchedRigsByTarget.get(tKey);
        if (list) list.push(index);
        else unmatchedRigsByTarget.set(tKey, [index]);
      }
    }
    for (const [tKey, rigIndices] of unmatchedRigsByTarget) {
      const paired = unmatchedFittedCount.get(tKey) ?? 0;
      for (const rigIndex of rigIndices.slice(paired)) {
        add("fitted-rig-mismatch", "motion", "rigs", rigIndex, "variant", "id");
      }
    }
  }

  if (!motion) return issues;

  const clipIds = new Set<string>();
  const clips = new Map(motion.clips.map((clip) => [clip.id, clip]));
  const names = new Set<string>();
  for (const [index, clip] of motion.clips.entries()) {
    if (clipIds.has(clip.id))
      add("duplicate-clip", "motion", "clips", index, "id");
    clipIds.add(clip.id);
    const subject = clipSubject(clip);
    const target = subject.kind === "scene" ? "scene" : targetKey(subject);
    const name = JSON.stringify([target, clip.name.trim()]);
    if (names.has(name))
      add("duplicate-clip-name", "motion", "clips", index, "name");
    names.add(name);

    if (clip.kind === "sequence") {
      for (const [i, block] of clip.blocks.entries()) {
        const path = ["clips", index, "blocks", i] as const;
        if (block.start >= clip.length)
          add("block-after-end", "motion", ...path, "start");
        checkPlace(block.place, ...path, "place");
        const child = clips.get(block.clipId);
        if (!child) add("missing-clip", "motion", ...path, "clipId");
        else if (child.kind === "sequence")
          add("nested-sequence", "motion", ...path, "clipId");
        else if (child.kind === "movement") {
          const { target } = child;
          if (
            target.kind === "symbol" &&
            block.place?.kind !== "reel" &&
            block.place?.kind !== "game"
          )
            add("symbol-place", "motion", ...path, "place");
          if (
            target.kind === "element" &&
            block.place &&
            (block.place.kind !== "element" || block.place.id !== target.id)
          )
            add("element-place", "motion", ...path, "place");
        }
      }
      continue;
    }
    if (clip.kind !== "movement") {
      checkPlace(clip.place, "clips", index, "place");
      continue;
    }
    if (clip.target.kind === "element")
      checkElement(clip.target.id, "motion", "clips", index, "target", "id");
    else checkSymbol(clip.target.id, "motion", "clips", index, "target", "id");
    const subjectRigs = rigsByTarget.get(target) ?? [];
    if (subjectRigs.length === 0) {
      add("missing-rig", "motion", "clips", index, "target");
    } else {
      const ids = new Set(
        subjectRigs.flatMap((rig) => rig.bones.map(({ id }) => id)),
      );
      const tracks = new Set<string>();
      for (const [i, { boneId }] of clip.bones.entries()) {
        if (!ids.has(boneId))
          add(
            "missing-track-bone",
            "motion",
            "clips",
            index,
            "bones",
            i,
            "boneId",
          );
        if (tracks.has(boneId))
          add(
            "duplicate-track",
            "motion",
            "clips",
            index,
            "bones",
            i,
            "boneId",
          );
        tracks.add(boneId);
      }
    }
    if (clip.pictures) {
      const seenParts = new Set<string>();
      for (const [i, { partId, keys }] of clip.pictures.entries()) {
        if (seenParts.has(partId)) {
          add(
            "duplicate-picture-track",
            "motion",
            "clips",
            index,
            "pictures",
            i,
            "partId",
          );
        }
        seenParts.add(partId);
        for (const rig of subjectRigs) {
          const rigPart = rig.parts.find((p) => p.id === partId);
          if (!rigPart) {
            issues.push({
              code: "missing-picture-part",
              source: "motion",
              path: ["clips", index, "pictures", i, "partId"],
              message: `${messages["missing-picture-part"]} (variant "${rig.variant.id}")`,
            });
          } else {
            for (const [j, { picture }] of keys.entries()) {
              if (
                picture !== null &&
                (!rigPart.pictures || !Object.hasOwn(rigPart.pictures, picture))
              ) {
                issues.push({
                  code: "missing-part-picture",
                  source: "motion",
                  path: ["clips", index, "pictures", i, "keys", j, "picture"],
                  message: `${messages["missing-part-picture"]} (variant "${rig.variant.id}")`,
                });
              }
            }
          }
        }
      }
    }
  }
  return issues;
}
