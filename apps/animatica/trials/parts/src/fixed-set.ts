import {
  CHARACTER_KINDS,
  getSlice10BonesForKind,
  LIMBS_WORD,
  type CharacterKind,
  type Slice10BoneSpec,
} from "./kinds.js";
import { slice10JointsSeed } from "./joints.js";

export type { CharacterKind } from "./kinds.js";
export { LIMBS_WORD } from "./kinds.js";

export type CharacterStyle =
  "painted-glossy" | "flat-cartoon" | "soft-watercolor" | "modelled-clay";

export type ExistingFinishedRef = {
  /** Relative path under C:\code\animatica-trial\evidence */
  evidenceRelPath: string;
  sha256: string;
  width: number;
  height: number;
};

export type CharacterDef = {
  number: number;
  id: string;
  name: string;
  /** Subject noun used in `scripts/rigrun.mjs` prompts ("what"). */
  rigWhat: string;
  kind: CharacterKind;
  style: CharacterStyle;
  hardBecause: string;
  hasTail: boolean;
  hasProp: boolean;
  baseSeed: number;
  retrySeedStep: number;
  existingFinished?: ExistingFinishedRef;
  stageAPrompt?: string;
  /** Plain checkable sentence: change the color of one named thing or detail. */
  changedColorPrompt: string;
  /** Plain checkable sentence: change the pose or shape. */
  changedPosePrompt: string;
};

export const BASE_SEED_OFFSET = 27120100;
export const RETRY_SEED_STEP = 100;

export const STYLE_PROMPT_SUFFIX: Readonly<Record<CharacterStyle, string>> = {
  "painted-glossy":
    "painted glossy 2D game art style, rich shading and specular highlights, whole character centered, large, on a plain solid dark background, natural resting pose",
  "flat-cartoon":
    "flat cartoon 2D game art style, thick dark outlines, clean cel shading, whole character centered, large, on a plain solid light-gray background, natural resting pose",
  "soft-watercolor":
    "soft watercolor illustration on white paper, gentle washes and delicate edges, whole character centered, large, on a plain solid white background, natural resting pose",
  "modelled-clay":
    "modelled clay stop-motion style, soft matte sculpted texture and studio lighting, whole character centered, large, on a plain solid neutral-gray background, natural resting pose",
};

export const TWELVE_CHARACTERS: readonly CharacterDef[] = [
  {
    number: 1,
    id: "01-fox-wizard",
    name: "Fox wizard",
    rigWhat: "fox wizard",
    kind: "upright",
    style: "painted-glossy",
    hardBecause: "crossed arms, a wide robe, a tail beside it",
    hasTail: true,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 1,
    retrySeedStep: RETRY_SEED_STEP,
    existingFinished: {
      evidenceRelPath: "redraw/fox-original.png",
      sha256:
        "a82bee77c569334c92808309de2cdc30a53180d7bbcfd61408e946fab76080a7",
      width: 768,
      height: 768,
    },
    changedColorPrompt:
      "Change the fox wizard's deep indigo tunic to emerald green while keeping the gold trim, face, and pose. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Uncross the fox wizard's arms so the hand on the viewer's right holds the glowing jewel raised beside his shoulder. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 2,
    id: "02-brass-robot",
    name: "Brass robot",
    rigWhat: "brass robot",
    kind: "upright",
    style: "painted-glossy",
    hardBecause: "thin arms, round shoulders, gaps",
    hasTail: false,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 2,
    retrySeedStep: RETRY_SEED_STEP,
    existingFinished: {
      evidenceRelPath: "parts/robot-8-0.png",
      sha256:
        "bbab7cde11f2c7a9d374c9522333d14ad09267747822e402e47cf711cf9e1ecc",
      width: 768,
      height: 768,
    },
    changedColorPrompt:
      "Change the brass robot's teal enamel shoulder caps and eye to crimson red while keeping the brass body. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Lower both of the brass robot's arms straight down beside its waist and tilt its head to the viewer's left. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 3,
    id: "03-pirate-parrot",
    name: "Pirate parrot",
    rigWhat: "pirate parrot",
    kind: "bird",
    style: "painted-glossy",
    hardBecause: "wings in sleeves, a hat, a vest",
    hasTail: true,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 3,
    retrySeedStep: RETRY_SEED_STEP,
    existingFinished: {
      evidenceRelPath: "redraw/parrot-8-0.png",
      sha256:
        "4ec0bebab04d56ef796a7cab6a584e09c0eb48e98c09d545abf295ab99419f66",
      width: 768,
      height: 768,
    },
    changedColorPrompt:
      "Change the pirate parrot's umber leather vest to navy blue while keeping its feathers, hat, and pose. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Raise the pirate parrot's wing on the viewer's left outward in a greeting gesture while keeping both feet planted. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 4,
    id: "04-rabbit-cook",
    name: "Rabbit cook",
    rigWhat: "rabbit cook",
    kind: "upright",
    style: "flat-cartoon",
    hardBecause: "a prop, long ears, an outline that the cut opens",
    hasTail: true,
    hasProp: true,
    baseSeed: BASE_SEED_OFFSET + 4,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a cheerful rabbit cook wearing a chef's apron and holding a wooden spoon in one hand, ${STYLE_PROMPT_SUFFIX["flat-cartoon"]}`,
    changedColorPrompt:
      "Change the rabbit cook's apron from white to bright sky blue while keeping the wooden spoon and ears. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Lift the hand holding the wooden spoon higher above the rabbit cook's shoulder and droop the ear on the viewer's left slightly. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 5,
    id: "05-short-viking",
    name: "Short viking",
    rigWhat: "short viking",
    kind: "upright",
    style: "flat-cartoon",
    hardBecause: "the beard hides neck and collar",
    hasTail: false,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 5,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a stout short viking with a long braided beard down to the belt and bare muscular arms, horned helmet and tunic, ${STYLE_PROMPT_SUFFIX["flat-cartoon"]}`,
    changedColorPrompt:
      "Change the short viking's tunic from its original color to deep forest green while keeping the beard and helmet. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Raise the short viking's fist on the viewer's right up beside his helmet while keeping his feet planted apart. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 6,
    id: "06-tabby-cat",
    name: "Tabby cat",
    rigWhat: "tabby cat",
    kind: "four-legs",
    style: "flat-cartoon",
    hardBecause: "no arms, legs behind each other, a tail",
    hasTail: true,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 6,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a striped tabby cat standing on four legs, seen from the side with tail raised up, ${STYLE_PROMPT_SUFFIX["flat-cartoon"]}`,
    changedColorPrompt:
      "Change the tabby cat's fur to pale ginger orange with darker orange stripes while keeping the side pose. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Curl the tabby cat's raised tail forward over its back and lift one front paw slightly off the ground. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 7,
    id: "07-gardener-woman",
    name: "Old gardener woman",
    rigWhat: "old gardener woman",
    kind: "upright",
    style: "soft-watercolor",
    hardBecause: "a prop that hangs, pale edges",
    hasTail: false,
    hasProp: true,
    baseSeed: BASE_SEED_OFFSET + 7,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of an old gardener woman in a long coat and sun hat, holding a hanging lantern in one hand, ${STYLE_PROMPT_SUFFIX["soft-watercolor"]}`,
    changedColorPrompt:
      "Change the old gardener woman's long coat to soft lavender purple while keeping her sun hat and lantern. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Have the old gardener woman hold the hanging lantern out farther to the side with her arm bent at the elbow. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 8,
    id: "08-mouse-waistcoat",
    name: "Mouse in waistcoat",
    rigWhat: "mouse in a waistcoat",
    kind: "upright",
    style: "soft-watercolor",
    hardBecause: "a tail as thin as a line, whiskers",
    hasTail: true,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 8,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a small mouse wearing a tailored waistcoat, long thin tail and delicate whiskers visible, ${STYLE_PROMPT_SUFFIX["soft-watercolor"]}`,
    changedColorPrompt:
      "Change the mouse's tailored waistcoat to warm burgundy red while keeping the whiskers and thin tail. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Curl the mouse's long thin tail upward into a higher S-curve and place both paws on its hips. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 9,
    id: "09-puffin-scarf",
    name: "Puffin with scarf",
    rigWhat: "puffin",
    kind: "bird",
    style: "soft-watercolor",
    hardBecause: "short wings, no neck",
    hasTail: false,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 9,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a plump puffin wearing a knitted scarf, short wings held slightly away from the body, ${STYLE_PROMPT_SUFFIX["soft-watercolor"]}`,
    changedColorPrompt:
      "Change the puffin's knitted scarf to golden mustard yellow while keeping its feathers and beak. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Lift both of the puffin's short wings higher out to the sides and tilt its head toward the viewer's right. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 10,
    id: "10-yeti",
    name: "Yeti",
    rigWhat: "yeti",
    kind: "upright",
    style: "modelled-clay",
    hardBecause: "no neck, fur over every joint",
    hasTail: false,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 10,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a friendly yeti covered in thick shaggy white fur with no clothes and no visible neck, ${STYLE_PROMPT_SUFFIX["modelled-clay"]}`,
    changedColorPrompt:
      "Tint the yeti's shaggy fur to pale ice-blue while keeping its face and clay texture. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Raise the yeti's arm on the viewer's left into a friendly wave and widen its stance slightly. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 11,
    id: "11-astronaut",
    name: "Astronaut",
    rigWhat: "astronaut",
    kind: "upright",
    style: "modelled-clay",
    hardBecause: "a head as wide as the shoulders, thick arms",
    hasTail: false,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 11,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a chunky astronaut wearing a large round space helmet as wide as the shoulders and thick padded arms, ${STYLE_PROMPT_SUFFIX["modelled-clay"]}`,
    changedColorPrompt:
      "Change the astronaut's chest stripe and cuff bands to bright tangerine orange while keeping the white suit. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Bend the astronaut's arm on the viewer's right up to give a thumbs-up beside the round helmet. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
  {
    number: 12,
    id: "12-triceratops",
    name: "Triceratops",
    rigWhat: "triceratops",
    kind: "four-legs",
    style: "modelled-clay",
    hardBecause: "a frill over the neck, a heavy tail",
    hasTail: true,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 12,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a friendly triceratops dinosaur standing on four legs, seen from the side with a wide neck frill and heavy tail, ${STYLE_PROMPT_SUFFIX["modelled-clay"]}`,
    changedColorPrompt:
      "Change the triceratops's neck frill edge to warm terracotta orange while keeping its body color and side pose. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
    changedPosePrompt:
      "Lower the triceratops's head slightly forward and swing its heavy tail higher off the ground. Everything else stays exactly as it is, the same character, size, style, light and plain background.",
  },
];

const RIGRUN_SAME =
  " The same character: same face, same clothes, same colors, same proportions, same painting style and lighting.";
const RIGRUN_KEEP =
  " Keep everything else exactly as it is, in the same place and at the same size, with the same colors and lighting, on the same plain flat dark background. Do not add anything.";

export function buildRigrunCuttingPrompt(ch: CharacterDef): string {
  const what = ch.rigWhat;
  const limbs = LIMBS_WORD[ch.kind];
  return `Change only the pose. Show this same ${what} standing straight, facing the viewer, with both ${limbs} held straight out to the sides, away from its body, and clearly visible. The ${limbs} do not touch the body or each other. Mouth closed, calm face.${RIGRUN_SAME} Full body with both feet, large in the picture, on a plain flat dark background. Nothing else in the picture.`;
}

export function buildRigrunNoheadPrompt(ch: CharacterDef): string {
  const what = ch.rigWhat;
  const limbs = LIMBS_WORD[ch.kind];
  return `Remove the ${what}'s head completely. Where it was, show what was behind it: the empty collar or the top of the neck and shoulders, with the dark background above. Keep both ${limbs}.${RIGRUN_KEEP}`;
}

export function buildRigrunHeadonlyPrompt(ch: CharacterDef): string {
  const what = ch.rigWhat;
  const limbs = LIMBS_WORD[ch.kind];
  return `Remove the body, the clothes, both ${limbs}, the legs and the feet completely. Keep only the ${what}'s head, exactly as it is, in the same place and at the same size, with the same colors and lighting. Complete the bottom of the head with its chin and a short neck. Plain flat dark background everywhere else. Do not add anything.`;
}

export type MarksRequirement = {
  marksRelPath: string;
  expectedCharacterId: string;
  expectedKind: CharacterKind;
  expectedMode: "full" | "joints-only";
  expectedImageRelPath: string;
  requireTail: boolean;
  requireProp: boolean;
  /** Optional manifest jobId that produced the image, to verify marking time. */
  poseJobId?: string;
};

export type StageAJobSpec = {
  jobId: string;
  backend: "comfy";
  stage: "A";
  kind: "finished";
  character: CharacterDef;
  seed: number;
  prompt: string;
  requiredInputs: readonly string[];
  outputRelPath: string;
  width: 1024;
  height: 1024;
  expectedSeconds: number;
  retryReason?: string;
};

export type StageBComfyJobKind =
  | "cutting-pose"
  | "outline"
  | "find-head"
  | "nohead"
  | "nohead-outline"
  | "headonly"
  | "find-tail"
  | "changed-color"
  | "changed-pose"
  | "find-parts-names"
  | "find-parts-points"
  | "separate-thing";

export type CuttingWay = "arms-out";
export const DEFAULT_CUTTING_WAY: CuttingWay = "arms-out";

export type StageBComfyJobSpec = {
  jobId: string;
  backend: "comfy";
  stage: "B";
  cuttingWay?: CuttingWay;
  kind: StageBComfyJobKind;
  character: CharacterDef;
  seed: number;
  prompt: string;
  requiredInputs: readonly string[];
  inputRelPath: string;
  outputRelPath: string;
  expectedSeconds: number;
  marksRequirement?: MarksRequirement;
  outlineRelPath?: string;
  jointsRelPath?: string;
};

export type StageBJointsJobSpec = {
  jobId: string;
  backend: "llama";
  stage: "B";
  kind: "slice10-joints";
  character: CharacterDef;
  seed: number;
  bones: readonly Slice10BoneSpec[];
  requiredInputs: readonly string[];
  inputRelPath: string;
  outputRelPath: string;
  expectedSeconds: number;
  marksRequirement: MarksRequirement;
};

export type CardJobSpec =
  StageAJobSpec | StageBComfyJobSpec | StageBJointsJobSpec;

export type StageBJobSpec = StageBComfyJobSpec | StageBJointsJobSpec;

/**
 * Stage A generates the 9 new finished pictures (characters 4..12).
 * Decision 4 / Finding 4: `retryIndex` may only be 0 or 1. When `retryIndex === 1`,
 * it applies to ONE named new character, requires `retryReason` (at least 3 words),
 * requires the first try (`stage-a/<id>/finished.png`) to be in `requiredInputs`,
 * and writes `finished-retry-1.png` so `finished.png` stays on disk.
 */
export function buildStageAJobs(options?: {
  characterId?: string;
  retryIndex?: number;
  retryReason?: string;
}): StageAJobSpec[] {
  const retryIndex = options?.retryIndex ?? 0;
  const targetId = options?.characterId;

  if (!Number.isInteger(retryIndex) || retryIndex < 0 || retryIndex > 1) {
    throw new Error(
      `Invalid retryIndex ${String(retryIndex)}: expected 0 or 1`,
    );
  }

  if (targetId !== undefined) {
    const found = TWELVE_CHARACTERS.find((c) => c.id === targetId);
    if (!found) {
      throw new Error(`Unknown characterId: "${targetId}"`);
    }
    if (found.existingFinished || !found.stageAPrompt) {
      throw new Error(
        `Character "${targetId}" uses an existing picture and cannot be generated in Stage A`,
      );
    }
  }

  if (retryIndex === 1) {
    if (!targetId) {
      throw new Error(
        "retryIndex 1 requires a specific characterId so other characters are not re-run",
      );
    }
    const reason = options?.retryReason?.trim() ?? "";
    const wordCount = reason ? reason.split(/\s+/).length : 0;
    if (wordCount < 3) {
      throw new Error(
        "retryIndex 1 requires a retryReason of at least 3 words",
      );
    }
  }

  const jobs: StageAJobSpec[] = [];
  for (const ch of TWELVE_CHARACTERS) {
    if (ch.existingFinished || !ch.stageAPrompt) continue;
    if (targetId && ch.id !== targetId) continue;
    const outputRelPath =
      retryIndex === 1
        ? `stage-a/${ch.id}/finished-retry-1.png`
        : `stage-a/${ch.id}/finished.png`;
    jobs.push({
      jobId: retryIndex === 1 ? `stage-a-${ch.id}-retry-1` : `stage-a-${ch.id}`,
      backend: "comfy",
      stage: "A",
      kind: "finished",
      character: ch,
      seed: ch.baseSeed + retryIndex * ch.retrySeedStep,
      prompt: ch.stageAPrompt,
      requiredInputs: retryIndex === 1 ? [`stage-a/${ch.id}/finished.png`] : [],
      outputRelPath,
      width: 1024,
      height: 1024,
      expectedSeconds: 40,
      ...(retryIndex === 1 && options?.retryReason
        ? { retryReason: options.retryReason.trim() }
        : {}),
    });
  }
  return jobs;
}

function resolveAuthorizedFinishedRelPath(
  ch: CharacterDef,
  acceptedFinished: Readonly<Record<string, string>>,
): string {
  const rel = acceptedFinished[ch.id];
  if (!rel) {
    throw new Error(
      `Missing accepted finished picture path for "${ch.id}"; refusing to fall back to a default`,
    );
  }
  const allowed = new Set<string>([`stage-a/${ch.id}/finished.png`]);
  if (!ch.existingFinished) {
    allowed.add(`stage-a/${ch.id}/finished-retry-1.png`);
  }
  if (!allowed.has(rel)) {
    throw new Error(
      `Unauthorized finished picture path "${rel}" for "${ch.id}" (allowed: ${[...allowed].join(", ")})`,
    );
  }
  return rel;
}

/**
 * Step 1 of Stage B: 12 finished outlines + 24 cutting poses (from accepted finished pictures)
 * and their 24 outlines. Stops before any head detection or part cutting so marks are made blind.
 */
export function buildCuttingPicturesJobs(
  acceptedFinished: Readonly<Record<string, string>>,
  characterId?: string,
): StageBComfyJobSpec[] {
  const characters = characterId
    ? TWELVE_CHARACTERS.filter((c) => c.id === characterId)
    : TWELVE_CHARACTERS;
  const jobs: StageBComfyJobSpec[] = [];
  for (const ch of characters) {
    const finishedPath = resolveAuthorizedFinishedRelPath(ch, acceptedFinished);

    jobs.push({
      jobId: `stage-b-${ch.id}-finished-outline`,
      backend: "comfy",
      stage: "B",
      kind: "outline",
      character: ch,
      seed: 0,
      prompt: "outline",
      requiredInputs: [finishedPath],
      inputRelPath: finishedPath,
      outputRelPath: `stage-a/${ch.id}/outline.png`,
      expectedSeconds: 6,
    });

    for (const cutIdx of [1, 2] as const) {
      const cutDir = `stage-b/${ch.id}/cut-${cutIdx}`;
      const posePath = `${cutDir}/pose-1.png`;

      jobs.push({
        jobId: `stage-b-${ch.id}-cut-${cutIdx}-pose`,
        backend: "comfy",
        stage: "B",
        cuttingWay: DEFAULT_CUTTING_WAY,
        kind: "cutting-pose",
        character: ch,
        seed: ch.baseSeed + cutIdx * 1000,
        prompt: buildRigrunCuttingPrompt(ch),
        requiredInputs: [finishedPath],
        inputRelPath: finishedPath,
        outputRelPath: posePath,
        expectedSeconds: 40,
      });

      jobs.push({
        jobId: `stage-b-${ch.id}-cut-${cutIdx}-outline`,
        backend: "comfy",
        stage: "B",
        kind: "outline",
        character: ch,
        seed: 0,
        prompt: "outline",
        requiredInputs: [posePath],
        inputRelPath: posePath,
        outputRelPath: `${cutDir}/outline.png`,
        expectedSeconds: 6,
      });
    }
  }
  return jobs;
}

/**
 * Step 2 of Stage B: 24 changed pictures (from accepted finished pictures) and their outlines.
 */
export function buildChangedPicturesJobs(
  acceptedFinished: Readonly<Record<string, string>>,
  characterId?: string,
): StageBComfyJobSpec[] {
  const characters = characterId
    ? TWELVE_CHARACTERS.filter((c) => c.id === characterId)
    : TWELVE_CHARACTERS;
  const jobs: StageBComfyJobSpec[] = [];
  for (const ch of characters) {
    const finishedPath = resolveAuthorizedFinishedRelPath(ch, acceptedFinished);

    for (const redrawIdx of [1, 2] as const) {
      const redrawDir = `stage-b/${ch.id}/redraw-${redrawIdx}`;
      const changedPath = `${redrawDir}/changed.png`;
      jobs.push({
        jobId: `stage-b-${ch.id}-redraw-${redrawIdx}`,
        backend: "comfy",
        stage: "B",
        kind: redrawIdx === 1 ? "changed-color" : "changed-pose",
        character: ch,
        seed: ch.baseSeed + redrawIdx * 10_000,
        prompt: redrawIdx === 1 ? ch.changedColorPrompt : ch.changedPosePrompt,
        requiredInputs: [finishedPath],
        inputRelPath: finishedPath,
        outputRelPath: changedPath,
        expectedSeconds: 40,
      });
      jobs.push({
        jobId: `stage-b-${ch.id}-redraw-${redrawIdx}-outline`,
        backend: "comfy",
        stage: "B",
        kind: "outline",
        character: ch,
        seed: 0,
        prompt: "outline",
        requiredInputs: [changedPath],
        inputRelPath: changedPath,
        outputRelPath: `${redrawDir}/outline.png`,
        expectedSeconds: 6,
      });
    }
  }
  return jobs;
}

/**
 * Step 3 of Stage B (`joints`): all 48 Slice 10 joint placement jobs
 * (24 cutting poses + 24 changed pictures), using the kind table and Slice 10's
 * `3000 + index` seed formula. Each job requires verified sealed marks before dispatch.
 */
export function buildJointsJobs(): StageBJointsJobSpec[] {
  const jobs: StageBJointsJobSpec[] = [];
  let index = 0;

  for (const ch of TWELVE_CHARACTERS) {
    const bones = getSlice10BonesForKind(ch.kind, ch.hasTail);

    for (const cutIdx of [1, 2] as const) {
      const cutDir = `stage-b/${ch.id}/cut-${cutIdx}`;
      const posePath = `${cutDir}/pose-1.png`;
      const marksPath = `${cutDir}/marks.json`;
      jobs.push({
        jobId: `stage-b-${ch.id}-cut-${cutIdx}-joints`,
        backend: "llama",
        stage: "B",
        kind: "slice10-joints",
        character: ch,
        seed: slice10JointsSeed(index),
        bones,
        requiredInputs: [posePath, marksPath],
        inputRelPath: posePath,
        outputRelPath: `${cutDir}/slice10-joints.json`,
        expectedSeconds: 15,
        marksRequirement: {
          marksRelPath: marksPath,
          expectedCharacterId: ch.id,
          expectedKind: ch.kind,
          expectedMode: "full",
          expectedImageRelPath: posePath,
          requireTail: ch.hasTail,
          requireProp: ch.hasProp,
          poseJobId: `stage-b-${ch.id}-cut-${cutIdx}-pose`,
        },
      });
      index++;
    }

    for (const redrawIdx of [1, 2] as const) {
      const redrawDir = `stage-b/${ch.id}/redraw-${redrawIdx}`;
      const changedPath = `${redrawDir}/changed.png`;
      const marksPath = `${redrawDir}/marks.json`;
      jobs.push({
        jobId: `stage-b-${ch.id}-redraw-${redrawIdx}-joints`,
        backend: "llama",
        stage: "B",
        kind: "slice10-joints",
        character: ch,
        seed: slice10JointsSeed(index),
        bones,
        requiredInputs: [changedPath, marksPath],
        inputRelPath: changedPath,
        outputRelPath: `${redrawDir}/slice10-joints.json`,
        expectedSeconds: 15,
        marksRequirement: {
          marksRelPath: marksPath,
          expectedCharacterId: ch.id,
          expectedKind: ch.kind,
          expectedMode: "joints-only",
          expectedImageRelPath: changedPath,
          requireTail: ch.hasTail,
          requireProp: false,
          poseJobId: `stage-b-${ch.id}-redraw-${redrawIdx}`,
        },
      });
      index++;
    }
  }

  return jobs;
}

/**
 * Step 4 of Stage B (`parts`): requires verified sealed `marks.json` (and `outline.png`
 * for opaque Slice 9 `find-parts`, plus `slice10-joints.json` for `find-parts-points`)
 * for each cutting pose before running head removal, head-only, SAM head/tail detection,
 * and both Slice 9 `find-parts` comparisons.
 */
export function buildPartsExtractionJobs(): StageBComfyJobSpec[] {
  const jobs: StageBComfyJobSpec[] = [];
  for (const ch of TWELVE_CHARACTERS) {
    const kindSpec = CHARACTER_KINDS[ch.kind];
    const headPrompt =
      kindSpec.parts.find((p) => p.id === "head")?.prompt ?? "head";
    const tailPrompt =
      kindSpec.parts.find((p) => p.id === "tail")?.prompt ?? "tail";

    for (const cutIdx of [1, 2] as const) {
      const cutDir = `stage-b/${ch.id}/cut-${cutIdx}`;
      const posePath = `${cutDir}/pose-1.png`;
      const outlinePath = `${cutDir}/outline.png`;
      const marksPath = `${cutDir}/marks.json`;
      const noheadPath = `${cutDir}/nohead-1.png`;
      const jointsPath = `${cutDir}/slice10-joints.json`;
      const marksRequirement: MarksRequirement = {
        marksRelPath: marksPath,
        expectedCharacterId: ch.id,
        expectedKind: ch.kind,
        expectedMode: "full",
        expectedImageRelPath: posePath,
        requireTail: ch.hasTail,
        requireProp: ch.hasProp,
        poseJobId: `stage-b-${ch.id}-cut-${cutIdx}-pose`,
      };

      jobs.push({
        jobId: `stage-b-${ch.id}-cut-${cutIdx}-find-head`,
        backend: "comfy",
        stage: "B",
        kind: "find-head",
        character: ch,
        seed: 0,
        prompt: headPrompt,
        requiredInputs: [posePath, marksPath],
        inputRelPath: posePath,
        outputRelPath: `${cutDir}/find-head.png`,
        expectedSeconds: 5,
        marksRequirement,
      });

      jobs.push({
        jobId: `stage-b-${ch.id}-cut-${cutIdx}-nohead`,
        backend: "comfy",
        stage: "B",
        kind: "nohead",
        character: ch,
        seed: ch.baseSeed + cutIdx * 1000 + 100,
        prompt: buildRigrunNoheadPrompt(ch),
        requiredInputs: [posePath, marksPath],
        inputRelPath: posePath,
        outputRelPath: noheadPath,
        expectedSeconds: 40,
        marksRequirement,
      });

      jobs.push({
        jobId: `stage-b-${ch.id}-cut-${cutIdx}-nohead-outline`,
        backend: "comfy",
        stage: "B",
        kind: "nohead-outline",
        character: ch,
        seed: 0,
        prompt: "outline",
        requiredInputs: [noheadPath, marksPath],
        inputRelPath: noheadPath,
        outputRelPath: `${cutDir}/nohead-1-outline.png`,
        expectedSeconds: 6,
        marksRequirement,
      });

      jobs.push({
        jobId: `stage-b-${ch.id}-cut-${cutIdx}-headonly`,
        backend: "comfy",
        stage: "B",
        kind: "headonly",
        character: ch,
        seed: ch.baseSeed + cutIdx * 1000 + 200,
        prompt: buildRigrunHeadonlyPrompt(ch),
        requiredInputs: [posePath, marksPath],
        inputRelPath: posePath,
        outputRelPath: `${cutDir}/headonly-1.png`,
        expectedSeconds: 40,
        marksRequirement,
      });

      if (ch.hasTail) {
        jobs.push({
          jobId: `stage-b-${ch.id}-cut-${cutIdx}-find-tail`,
          backend: "comfy",
          stage: "B",
          kind: "find-tail",
          character: ch,
          seed: 0,
          prompt: tailPrompt,
          requiredInputs: [posePath, marksPath],
          inputRelPath: posePath,
          outputRelPath: `${cutDir}/find-tail.png`,
          expectedSeconds: 5,
          marksRequirement,
        });
      }

      jobs.push({
        jobId: `stage-b-${ch.id}-cut-${cutIdx}-find-parts-names`,
        backend: "comfy",
        stage: "B",
        kind: "find-parts-names",
        character: ch,
        seed: 0,
        prompt: "find-parts-names",
        requiredInputs: [posePath, outlinePath, marksPath],
        inputRelPath: posePath,
        outlineRelPath: outlinePath,
        outputRelPath: `${cutDir}/find-parts-names.json`,
        expectedSeconds: 10,
        marksRequirement,
      });

      jobs.push({
        jobId: `stage-b-${ch.id}-cut-${cutIdx}-find-parts-points`,
        backend: "comfy",
        stage: "B",
        kind: "find-parts-points",
        character: ch,
        seed: 0,
        prompt: "find-parts-points",
        requiredInputs: [posePath, outlinePath, jointsPath, marksPath],
        inputRelPath: posePath,
        outlineRelPath: outlinePath,
        jointsRelPath: jointsPath,
        outputRelPath: `${cutDir}/find-parts-points.json`,
        expectedSeconds: 10,
        marksRequirement,
      });
    }
  }
  return jobs;
}

/**
 * All expected hand-mark targets across Stage B:
 * 24 cutting poses (full), 24 changed pictures (joints-only), and optionally 12 finished pictures (joints-only).
 */
export function buildAllMarksTargets(
  acceptedFinished: Readonly<Record<string, string>>,
  scope: "all" | "cutting" | "changed" | "finished" = "all",
  characterId?: string,
): MarksRequirement[] {
  const characters = characterId
    ? TWELVE_CHARACTERS.filter((c) => c.id === characterId)
    : TWELVE_CHARACTERS;
  const targets: MarksRequirement[] = [];
  for (const ch of characters) {
    if (scope === "all" || scope === "finished") {
      const finishedPath = resolveAuthorizedFinishedRelPath(
        ch,
        acceptedFinished,
      );
      targets.push({
        marksRelPath: `stage-a/${ch.id}/marks.json`,
        expectedCharacterId: ch.id,
        expectedKind: ch.kind,
        expectedMode: "joints-only",
        expectedImageRelPath: finishedPath,
        requireTail: ch.hasTail,
        requireProp: false,
      });
    }
    if (scope === "all" || scope === "cutting") {
      for (const cutIdx of [1, 2] as const) {
        const cutDir = `stage-b/${ch.id}/cut-${cutIdx}`;
        targets.push({
          marksRelPath: `${cutDir}/marks.json`,
          expectedCharacterId: ch.id,
          expectedKind: ch.kind,
          expectedMode: "full",
          expectedImageRelPath: `${cutDir}/pose-1.png`,
          requireTail: ch.hasTail,
          requireProp: ch.hasProp,
          poseJobId: `stage-b-${ch.id}-cut-${cutIdx}-pose`,
        });
      }
    }
    if (scope === "all" || scope === "changed") {
      for (const redrawIdx of [1, 2] as const) {
        const redrawDir = `stage-b/${ch.id}/redraw-${redrawIdx}`;
        targets.push({
          marksRelPath: `${redrawDir}/marks.json`,
          expectedCharacterId: ch.id,
          expectedKind: ch.kind,
          expectedMode: "joints-only",
          expectedImageRelPath: `${redrawDir}/changed.png`,
          requireTail: ch.hasTail,
          requireProp: false,
          poseJobId: `stage-b-${ch.id}-redraw-${redrawIdx}`,
        });
      }
    }
  }
  return targets;
}

export type SeparateThingTarget = {
  readonly id: string;
  readonly characterId: string;
  readonly cutIdx: 1 | 2;
  readonly item: "prop" | "tail";
  readonly thingLabel: string;
  readonly thingPhrase: string;
};

/**
 * The six cutting pictures where the painter left out a held thing or a tail,
 * tried as separate pictures of their own using each cutting picture's own seed.
 */
export const SEPARATE_THINGS_LIST: readonly SeparateThingTarget[] =
  Object.freeze([
    {
      id: "04-rabbit-cook-cut-1-prop",
      characterId: "04-rabbit-cook",
      cutIdx: 1,
      item: "prop",
      thingLabel: "the wooden spoon",
      thingPhrase: "the rabbit cook's wooden spoon",
    },
    {
      id: "04-rabbit-cook-cut-2-prop",
      characterId: "04-rabbit-cook",
      cutIdx: 2,
      item: "prop",
      thingLabel: "the wooden spoon",
      thingPhrase: "the rabbit cook's wooden spoon",
    },
    {
      id: "07-gardener-woman-cut-1-prop",
      characterId: "07-gardener-woman",
      cutIdx: 1,
      item: "prop",
      thingLabel: "the hanging lantern",
      thingPhrase: "the old gardener woman's hanging lantern",
    },
    {
      id: "07-gardener-woman-cut-2-prop",
      characterId: "07-gardener-woman",
      cutIdx: 2,
      item: "prop",
      thingLabel: "the hanging lantern",
      thingPhrase: "the old gardener woman's hanging lantern",
    },
    {
      id: "06-tabby-cat-cut-2-tail",
      characterId: "06-tabby-cat",
      cutIdx: 2,
      item: "tail",
      thingLabel: "the tail",
      thingPhrase: "the striped tabby cat's raised tail",
    },
    {
      id: "08-mouse-waistcoat-cut-1-tail",
      characterId: "08-mouse-waistcoat",
      cutIdx: 1,
      item: "tail",
      thingLabel: "the tail",
      thingPhrase: "the small mouse's long thin tail",
    },
  ]);

export function buildSeparateThingPrompt(
  ch: CharacterDef,
  target: Pick<SeparateThingTarget, "item" | "thingPhrase">,
): string {
  const exclude =
    target.item === "tail"
      ? "the character's body, any hand, or any second object"
      : "the character, any hand, or any second object";
  return `Show only ${target.thingPhrase} alone and whole, centered and large, in the same style, colors, and lighting, on the same plain background, without the ${ch.rigWhat} and without a hand. Do not include ${exclude}.`;
}

/**
 * Separate-things trial: 6 single-try Kontext edits (each using its cutting picture's own seed)
 * plus 6 BiRefNet outline jobs. Stored under `separate-things/` with its own manifest so
 * zero existing Stage A / Stage B requests, pictures, checksums, or verdicts change.
 */
export function buildSeparateThingsJobs(
  acceptedFinished: Readonly<Record<string, string>>,
  characterId?: string,
): StageBComfyJobSpec[] {
  const byId = new Map(TWELVE_CHARACTERS.map((c) => [c.id, c]));
  const targets = characterId
    ? SEPARATE_THINGS_LIST.filter((t) => t.characterId === characterId)
    : SEPARATE_THINGS_LIST;
  const jobs: StageBComfyJobSpec[] = [];
  for (const target of targets) {
    const ch = byId.get(target.characterId);
    if (!ch) {
      throw new Error(
        `Unknown character "${target.characterId}" in SEPARATE_THINGS_LIST`,
      );
    }
    const finishedPath = resolveAuthorizedFinishedRelPath(ch, acceptedFinished);
    const outDir = `separate-things/${ch.id}/cut-${String(target.cutIdx)}`;
    const thingPath = `${outDir}/thing.png`;
    const outlinePath = `${outDir}/outline.png`;

    jobs.push({
      jobId: `separate-thing-${ch.id}-cut-${String(target.cutIdx)}`,
      backend: "comfy",
      stage: "B",
      kind: "separate-thing",
      character: ch,
      seed: ch.baseSeed + target.cutIdx * 1000,
      prompt: buildSeparateThingPrompt(ch, target),
      requiredInputs: [finishedPath],
      inputRelPath: finishedPath,
      outputRelPath: thingPath,
      expectedSeconds: 40,
    });

    jobs.push({
      jobId: `separate-thing-${ch.id}-cut-${String(target.cutIdx)}-outline`,
      backend: "comfy",
      stage: "B",
      kind: "outline",
      character: ch,
      seed: 0,
      prompt: "outline",
      requiredInputs: [thingPath],
      inputRelPath: thingPath,
      outputRelPath: outlinePath,
      expectedSeconds: 6,
    });
  }
  return jobs;
}

export function buildStageBJobs(
  acceptedFinished: Readonly<Record<string, string>>,
  characterId?: string,
): StageBJobSpec[] {
  const filterByChar = <T extends { character: CharacterDef }>(list: T[]) =>
    characterId ? list.filter((j) => j.character.id === characterId) : list;
  return [
    ...buildCuttingPicturesJobs(acceptedFinished, characterId),
    ...buildChangedPicturesJobs(acceptedFinished, characterId),
    ...filterByChar(buildJointsJobs()),
    ...filterByChar(buildPartsExtractionJobs()),
  ];
}
