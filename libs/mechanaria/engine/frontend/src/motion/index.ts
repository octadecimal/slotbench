import {
  clipEnd,
  clipSubject,
  fitFrameBox,
  momentAt,
  motionChecksum,
  problems,
  readMotion,
  scenePictures,
  type Clip,
  type LiveEffect,
  type MotionDocument,
  type MotionProblem,
  type Movement,
  type Pose,
  type Rig,
  type Sequence,
} from "@slotbench/motion";
import type { BuiltScene } from "@slotbench/scene";
import type {
  ClipFact,
  ClipSubject,
} from "mechanaria-engine-core/systems/frontend/stage";
import type {
  Scene,
  SceneAnimationWarning,
  SceneWarning,
} from "../scene/index.ts";

export {
  fitFrameBox,
  momentAt,
  motionChecksum,
  readMotion,
  type LiveEffect,
  type MotionDocument,
  type Movement,
  type Pose,
  type Rig,
  type Sequence,
};

/** Expected path of a scene's motion file inside a game folder. */
export function motionFileName(checksum: string): string {
  return `scene/motion-${checksum.slice(0, 8)}.json`;
}

/** Synchronously parses a raw motion document and extracts its plain clip facts. */
export function readMotionClips(raw: unknown): readonly ClipFact[] | undefined {
  try {
    return extractClipFacts(readMotion(raw));
  } catch {
    return undefined;
  }
}

/** Synchronously collects every picture id named by `scene.animation` or a raw motion document. */
export function readMotionPictures(scene: BuiltScene, raw: unknown): string[] {
  try {
    return collectMotionPictures(scene, readMotion(raw));
  } catch {
    return [...(scene.animation?.pictures ?? [])];
  }
}

/** Collects every picture id referenced by a scene's animations and motion document. */
export function collectMotionPictures(
  scene: BuiltScene,
  motion: MotionDocument,
): string[] {
  const ids = new Set<string>(scene.animation?.pictures ?? []);
  for (const rig of motion.rigs) {
    ids.add(rig.variant.id);
    if (rig.variant.effects) {
      ids.add(rig.variant.effects.shadow);
      ids.add(rig.variant.effects.glow);
    }
    for (const part of rig.parts) {
      ids.add(part.pictureId);
      if (part.pictures) {
        for (const alt of Object.values(part.pictures)) {
          ids.add(alt.pictureId);
        }
      }
      if (part.effects) {
        ids.add(part.effects.shadow);
        ids.add(part.effects.glow);
      }
    }
  }
  for (const clip of motion.clips) {
    if (clip.kind === "frames") {
      ids.add(clip.sheet);
    } else if (clip.kind === "effect" && clip.recipe.kind === "particles") {
      const { sprite } = clip.recipe;
      if (sprite.kind === "picture") ids.add(sprite.pictureId);
      else if (sprite.kind === "frames") ids.add(sprite.sheet);
    }
  }
  return [...ids];
}

function clipNeedsPosition(
  clip: Clip,
  byId: ReadonlyMap<string, Clip>,
): boolean {
  if (clip.kind === "movement") return false;
  if (clip.kind === "effect" || clip.kind === "frames") {
    return clip.place.kind === "game";
  }
  for (const block of clip.blocks) {
    const child = byId.get(block.clipId);
    if (!child || child.kind === "sequence") continue;
    if (child.kind === "movement") {
      if (child.target.kind === "symbol" && block.place?.kind === "game") {
        return true;
      }
    } else {
      const place = block.place ?? child.place;
      if (place.kind === "game") return true;
    }
  }
  return false;
}

/** Extracts plain clip facts from a motion document for the core stage contract. */
export function extractClipFacts(motion: MotionDocument): ClipFact[] {
  const byId = new Map<string, Clip>();
  for (const clip of motion.clips) byId.set(clip.id, clip);
  return motion.clips.map((clip): ClipFact => {
    const length = clipEnd(clip);
    const subject: ClipSubject = clipSubject(clip);
    const needsPosition = clipNeedsPosition(clip, byId);
    const markers =
      clip.kind === "sequence"
        ? [...clip.markers]
            .sort((a, b) => a.at - b.at)
            .map(({ name, at }) => ({ name, at }))
        : undefined;
    const reelPlace =
      clip.kind === "effect" &&
      (clip.recipe.kind === "glow" || clip.recipe.kind === "sheen")
        ? clip.place.kind === "game"
          ? ({ kind: "game" } as const)
          : clip.place.kind === "reel"
            ? ({
                kind: "reel",
                column: clip.place.column,
                row: clip.place.row,
              } as const)
            : undefined
        : undefined;
    const loopStart =
      clip.kind === "movement" && !Number.isFinite(length)
        ? clip.loop?.start
        : undefined;
    return {
      name: clip.name,
      subject,
      length,
      repeating: !Number.isFinite(length),
      ...(loopStart !== undefined && { loopStart }),
      ...(needsPosition && { needsPosition }),
      ...(markers && markers.length > 0 && { markers }),
      ...(reelPlace && { reelPlace }),
    };
  });
}

function formatProblem(
  file: string,
  issue: MotionProblem,
): SceneAnimationWarning {
  const where = issue.path.length > 0 ? ` ${issue.path.join(".")}` : "";
  return {
    kind: "animation",
    file,
    path: issue.path,
    code: issue.code,
    message: `${file} (${issue.source}${where}): ${issue.message}`,
  };
}

/**
 * Validates and attaches a motion document to a read scene. Any problem is recorded as a
 * warning and never throws; a missing file, invalid document or checksum mismatch leaves
 * the scene without playable motion.
 */
export async function loadSceneMotion(
  scene: Scene,
  rawMotion: unknown,
  filePath?: string,
  readProblem?: string,
): Promise<Scene> {
  const animation = scene.document.animation;
  if (!animation) return scene;
  const file = filePath ?? motionFileName(animation.motion);
  const warnings: SceneWarning[] = [...(scene.warnings ?? [])];

  if (readProblem !== undefined) {
    warnings.push({
      kind: "animation",
      file,
      message: `${file}: ${readProblem}`,
    });
    return { ...scene, warnings };
  }

  if (rawMotion === undefined) {
    for (const issue of problems(scene.document, undefined)) {
      warnings.push(formatProblem(file, issue));
    }
    return { ...scene, warnings };
  }

  let document: MotionDocument;
  try {
    document = readMotion(rawMotion);
  } catch (error) {
    warnings.push({
      kind: "animation",
      file,
      message: `${file}: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { ...scene, warnings };
  }

  const checksum = await motionChecksum(document);
  for (const issue of problems(scene.document, { document, checksum })) {
    warnings.push(formatProblem(file, issue));
  }
  if (checksum !== animation.motion) {
    return { ...scene, warnings };
  }

  const clips = extractClipFacts(document);
  const pictures = collectMotionPictures(scene.document, document);
  return {
    ...scene,
    clips,
    motion: { document, checksum, clips, pictures },
    ...(warnings.length > 0 && { warnings }),
  };
}

function rigPicturesAvailable(
  rig: Rig,
  available: ReadonlySet<string>,
): boolean {
  return rig.parts.every(
    (part) =>
      available.has(part.pictureId) &&
      Object.values(part.pictures ?? {}).every((alt) =>
        available.has(alt.pictureId),
      ),
  );
}

/**
 * Computes `shownPictures` for `playMotion` at `(layout, look)`.
 *
 * A prop whose current picture in this view was replaced since its animation was fitted
 * keeps showing its older fitted picture and rig. A layer (`background`, `frame`,
 * `panel`, `foreground`, `overlay`) always shows the scene's own picture and rests when
 * its rig is for another picture.
 */
export function shownPicturesFor(
  scene: BuiltScene,
  motion: MotionDocument,
  layout: "landscape" | "portrait",
  look: string | undefined,
  availablePictures?: ReadonlySet<string>,
): Map<string, string> {
  const pictures = scenePictures(scene, layout, look);
  const rigsByElement = new Map<string, Rig[]>();
  for (const rig of motion.rigs) {
    if (rig.target.kind !== "element") continue;
    if (availablePictures && !rigPicturesAvailable(rig, availablePictures)) {
      continue;
    }
    const list = rigsByElement.get(rig.target.id);
    if (list) list.push(rig);
    else rigsByElement.set(rig.target.id, [rig]);
  }
  const fittedEntries = scene.animation?.fitted ?? [];
  const viewCache = new Map<string, Map<string, string>>();
  const viewPics = (l: "landscape" | "portrait", k: string | undefined) => {
    const cacheKey = `${l}\0${k ?? ""}`;
    let cached = viewCache.get(cacheKey);
    if (!cached) {
      cached = scenePictures(scene, l, k);
      viewCache.set(cacheKey, cached);
    }
    return cached;
  };

  for (const element of scene.hierarchy.elements) {
    // Only props keep an older fitted picture; layers always show the scene's picture.
    if (element.kind !== "prop") continue;
    const rigs = rigsByElement.get(element.id);
    if (!rigs?.length) continue;
    const key = `element:${element.id}`;
    const current = pictures.get(key);
    if (current !== undefined && rigs.some((r) => r.variant.id === current)) {
      continue;
    }
    const hasRig = (variantId: string) =>
      rigs.some((r) => r.variant.id === variantId);
    const matching = fittedEntries.filter(
      (entry) =>
        entry.target.kind === "element" &&
        entry.target.id === element.id &&
        hasRig(entry.variant),
    );
    const exact = matching.find(
      (entry) =>
        (entry.layout ?? "landscape") === layout && entry.look === look,
    );
    if (exact) {
      pictures.set(key, exact.variant);
      continue;
    }
    if (current !== undefined) {
      const kept = matching.find((entry) => entry.kept === current);
      if (kept) {
        pictures.set(key, kept.variant);
        continue;
      }
      // If this view inherits the same changed picture from a fallback view that WAS
      // fitted (e.g. portrait sharing landscape's replaced prop picture), keep that fit.
      const fallbacks: readonly (readonly [
        "landscape" | "portrait",
        string | undefined,
      ])[] = [
        ...(look !== undefined ? ([[layout, undefined]] as const) : []),
        ...(layout === "portrait"
          ? ([
              ...(look !== undefined ? ([["landscape", look]] as const) : []),
              ["landscape", undefined],
            ] as const)
          : []),
      ];
      for (const [fbLayout, fbLook] of fallbacks) {
        if (viewPics(fbLayout, fbLook).get(key) !== current) continue;
        const inherited = matching.find(
          (entry) =>
            (entry.layout ?? "landscape") === fbLayout && entry.look === fbLook,
        );
        if (inherited) {
          pictures.set(key, inherited.variant);
          break;
        }
      }
    }
  }
  return pictures;
}
