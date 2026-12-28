import type { Clip } from "@slotbench/motion";
import { MOVE_CATALOG, MOVE_NAMES } from "./moves.js";
import type { SubjectDef } from "./types.js";

const COORD_RULES =
  "Coordinate system: 768x768 output pixels, origin (0,0) at top-left, x grows right, y grows downward. Positive rotation angles turn clockwise (in radians); negative angles turn counter-clockwise. Offsets [dx, dy] are in pixels of the 768x768 picture.";

const MOVEMENT_FIELDS_GUIDE = [
  "Field definitions (use exact units and ranges):",
  "- length: whole milliseconds (300 to 10000), duration of the main motion before any final hold.",
  "- hold: whole milliseconds (0 to 3000), pause at the final pose after length before ending or looping.",
  "- strength: number (0.1 to 2), multiplier where 1 plays offsets and angles as written.",
  '- easing: "even" (linear), "soft" (smooth in/out), "snappy" (fast start), or "bouncy" (overshoot).',
  '- loop: optional object {"start":0,"end":<ms>} with end in whole milliseconds (start < end); omit loop when the request is not looping.',
  "- whole: optional array of keyframes moving the entire subject together.",
  "- bones: array of {boneId, keys} for individual bone pivots (omit bones that stay still).",
  "- keys: array of {at, pose} with strictly increasing at (0 to 1) and pose [dx, dy, angleRadians, scaleX, scaleY] (rest is [0,0,0,1,1]).",
].join("\n");

const MOVEMENT_SIZE_GUIDE = [
  "Movement rules:",
  "- The clip MUST move visibly (never leave whole and all bones at [0,0,0,1,1]).",
  "- Leave out any bone that stays still.",
  "- If looping, end at at=1 with the same pose you began with at at=0.",
  "- Typical magnitudes: small idle (2-8 px, 0.03-0.10 rad), clear motion (10-25 px, 0.15-0.35 rad), strong motion (25-50 px, 0.40-0.75 rad).",
].join("\n");

const DIRECT_WORKED_EXAMPLE =
  'Worked example (Stone Bell, bones: bell, clapper, request "ringing back and forth"):\n{"length":1200,"hold":0,"strength":1,"easing":"soft","loop":{"start":0,"end":1200},"whole":[{"at":0,"pose":[0,0,0,1,1]},{"at":0.5,"pose":[0,-6,0.08,1,1]},{"at":1,"pose":[0,0,0,1,1]}],"bones":[{"boneId":"clapper","keys":[{"at":0,"pose":[0,0,0,1,1]},{"at":0.25,"pose":[0,0,0.32,1,1]},{"at":0.75,"pose":[0,0,-0.32,1,1]},{"at":1,"pose":[0,0,0,1,1]}]}]}';

const MOVES_WORKED_EXAMPLE =
  'Worked example (Stone Bell, bones: bell, clapper, request "ringing back and forth"):\n{"move":"idle_sway","secondaryMove":"nod","boneIds":["bell"],"secondaryBoneIds":["clapper"],"direction":"left","lengthMs":1200,"holdMs":0,"strength":1.1,"easing":"soft","loop":true}';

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
    MOVEMENT_FIELDS_GUIDE,
    MOVEMENT_SIZE_GUIDE,
    DIRECT_WORKED_EXAMPLE,
    `Request: "${request}"`,
    `Create distinct variation #${versionIndex + 1} of 4 (vary timing, amplitude, easing, or secondary bone motion while fulfilling the request).`,
    `Respond ONLY with compact valid JSON on a single line (no extra whitespace or markdown) matching the schema.`,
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
    `Subject: ${subject.name} (${subject.kind}, 768x768 output pixels).`,
    COORD_RULES,
    `Bones:\n${boneSummary(subject)}`,
    `Field definitions (use exact units and ranges):\n- move: primary move name from the catalog.\n- secondaryMove: optional secondary move name.\n- boneIds: non-empty array of bone IDs for the primary move.\n- secondaryBoneIds: optional array of bone IDs for the secondary move.\n- direction: optional "left" or "right".\n- lengthMs: whole milliseconds (300 to 10000), duration of the main motion.\n- holdMs: whole milliseconds (0 to 3000), pause at final pose after lengthMs.\n- strength: number (0.1 to 2), intensity multiplier where 1 is standard.\n- easing: "even", "soft", "snappy", or "bouncy".\n- loop: boolean (true for looping requests, false otherwise).`,
    `Known moves:\n${catalog}`,
    MOVES_WORKED_EXAMPLE,
    `Request: "${request}"`,
    `Create distinct variation #${versionIndex + 1} of 4 (vary move choice, secondaryMove, direction, boneIds, strength, lengthMs, or easing while fulfilling the request).`,
    `Respond ONLY with compact valid JSON on a single line (no extra whitespace or markdown) matching the schema.`,
  ].join("\n\n");
}

export function buildChangePrompt(clip: Clip, request: string): string {
  const fieldGuide =
    clip.kind === "movement"
      ? MOVEMENT_FIELDS_GUIDE
      : [
          "Effect field definitions:",
          "- length: whole milliseconds (300 to 10000), total effect duration.",
          "- recipe.emission: burst {kind, count, duration(ms)} or stream {kind, rate(per s), duration(ms)}.",
          "- recipe.gravity: pixels/s^2 along +Y (positive falls down, negative rises up); speed/life(ms)/angle(rad)/drag/spin.",
          "- recipe.period: whole milliseconds for sheen sweep; color: packed 24-bit integer RGB (e.g. 16766011 for gold 0xffd43b).",
          "- recipe.radius: glow blur radius in pixels; opacity: 0 to 1.",
        ].join("\n");
  return [
    `You are editing one existing animation clip in JSON.`,
    COORD_RULES,
    fieldGuide,
    `Modify ONLY the requested aspects of this clip. Keep id, name, kind, target/place, and all unrelated fields unchanged.`,
    `Current clip JSON:\n${JSON.stringify(clip)}`,
    `Change request: "${request}"`,
    `Respond ONLY with the complete updated clip as compact JSON on a single line (no extra whitespace or markdown).`,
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
    `Normalized coordinate scale: return x, y (and optional tipX, tipY) from 0 to 1000 in both directions (0 = left/top edge, 1000 = right/bottom edge of the picture).`,
    `Subject: ${subject.name} (${subject.kind}).`,
    `Required bone names (return all ${subject.markedJoints.length} in "joints"):\n${boneList}`,
    `Respond ONLY with compact valid JSON on a single line (no extra whitespace or markdown) matching the schema.`,
  ].join("\n\n");
}

export function buildPairDiffPrompt(subjectName: string): string {
  return [
    `Compare the two attached 768x768 images of "${subjectName}" in order: Image 1 is BEFORE, Image 2 is AFTER.`,
    `List every clear visual difference between Image 1 and Image 2 in short, concrete phrases (e.g. "arms uncrossed and lowered", "gem changed from green to red").`,
    `Do not invent changes that are not visible.`,
    `Respond ONLY with compact valid JSON on a single line (no extra whitespace or markdown) matching the schema.`,
  ].join("\n\n");
}
