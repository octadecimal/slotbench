import type { Clip } from "@slotbench/motion";
import { MOVE_CATALOG, MOVE_NAMES } from "./moves.js";
import type { SubjectDef } from "./types.js";

const COORD_RULES =
  "Coordinate system: 768x768 output pixels, origin at top-left, x grows right, y grows downward. Positive rotation angles turn clockwise (in radians); negative angles turn counter-clockwise. Offsets [dx, dy] are in pixels of the 768 picture.";

function boneSummary(subject: SubjectDef): string {
  return subject.markedJoints
    .map(
      (b) =>
        `- ${b.id} (${b.name}: ${b.description})${b.parentId ? `, parent=${b.parentId}` : " (root)"}, joint=(${b.joint.x},${b.joint.y})${b.tip ? `, tip=(${b.tip.x},${b.tip.y})` : ""}`,
    )
    .join("\n");
}

export function buildDirectGenerationPrompt(
  subject: SubjectDef,
  request: string,
  versionIndex: number,
): string {
  return [
    `You are an animation keyframe author for a 2D slot game engine.`,
    `Subject: ${subject.name} (${subject.kind}, 768x768 output pixels).`,
    COORD_RULES,
    `Bones:\n${boneSummary(subject)}`,
    `Pose format: [dx, dy, angleRadians, scaleX, scaleY]. Rest pose is [0, 0, 0, 1, 1].`,
    `Keyframe times "at" must be strictly increasing between 0 and 1.`,
    `Request: "${request}"`,
    `Create distinct variation #${versionIndex + 1} of 4 (vary timing, amplitude, easing, or secondary bone motion while fulfilling the request).`,
    `Respond ONLY with valid JSON matching the schema.`,
  ].join("\n\n");
}

export function buildMoveSelectionPrompt(
  subject: SubjectDef,
  request: string,
  versionIndex: number,
): string {
  const catalog = MOVE_NAMES.map(
    (name) => `- ${name}: ${MOVE_CATALOG[name].description}`,
  ).join("\n");
  return [
    `You are an animation director choosing from a library of ${MOVE_NAMES.length} known moves.`,
    `Subject: ${subject.name} (${subject.kind}).`,
    COORD_RULES,
    `Bones:\n${boneSummary(subject)}`,
    `Known moves:\n${catalog}`,
    `Request: "${request}"`,
    `Create distinct variation #${versionIndex + 1} of 4 (vary move choice, secondaryMove, direction, boneIds, strength, lengthMs, or easing while fulfilling the request).`,
    `Respond ONLY with valid JSON matching the schema.`,
  ].join("\n\n");
}

export function buildChangePrompt(clip: Clip, request: string): string {
  return [
    `You are editing one existing animation clip in JSON.`,
    COORD_RULES,
    `Modify ONLY the requested aspects of this clip. Keep id, name, kind, target/place, and all unrelated fields unchanged.`,
    `Current clip JSON:\n${JSON.stringify(clip)}`,
    `Change request: "${request}"`,
    `Respond ONLY with the complete updated clip JSON.`,
  ].join("\n\n");
}

export function buildJointsPrompt(subject: SubjectDef): string {
  const boneList = subject.markedJoints
    .map(
      (b) =>
        `- ${b.name}: ${b.description}${b.parentId ? ` (child of ${b.parentId})` : " (root)"}`,
    )
    .join("\n");
  return [
    `Locate the anatomical joint pivots (and optional far tips) in the attached 768x768 image.`,
    COORD_RULES,
    `Subject: ${subject.name} (${subject.kind}).`,
    `Required bone names (return all ${subject.markedJoints.length} in "joints"):\n${boneList}`,
    `Respond ONLY with valid JSON matching the schema.`,
  ].join("\n\n");
}

export function buildPairDiffPrompt(subjectName: string): string {
  return [
    `Compare the two attached images of "${subjectName}" in order: Image 1 is BEFORE, Image 2 is AFTER.`,
    `List every clear visual difference between Image 1 and Image 2 in short, concrete phrases (e.g. "arms uncrossed and lowered", "gem changed from green to red").`,
    `Do not invent changes that are not visible.`,
    `Respond ONLY with valid JSON matching the schema.`,
  ].join("\n\n");
}
