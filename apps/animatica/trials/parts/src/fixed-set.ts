export type CharacterKind = "upright" | "bird" | "four-legs";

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
  kind: CharacterKind;
  style: CharacterStyle;
  hardBecause: string;
  hasTail: boolean;
  hasProp: boolean;
  baseSeed: number;
  retrySeedStep: number;
  existingFinished?: ExistingFinishedRef;
  stageAPrompt?: string;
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
  },
  {
    number: 2,
    id: "02-brass-robot",
    name: "Brass robot",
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
  },
  {
    number: 3,
    id: "03-pirate-parrot",
    name: "Pirate parrot",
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
  },
  {
    number: 4,
    id: "04-rabbit-cook",
    name: "Rabbit cook",
    kind: "upright",
    style: "flat-cartoon",
    hardBecause: "a prop, long ears, an outline that the cut opens",
    hasTail: true,
    hasProp: true,
    baseSeed: BASE_SEED_OFFSET + 4,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a cheerful rabbit cook wearing a chef's apron and holding a wooden spoon in one hand, ${STYLE_PROMPT_SUFFIX["flat-cartoon"]}`,
  },
  {
    number: 5,
    id: "05-short-viking",
    name: "Short viking",
    kind: "upright",
    style: "flat-cartoon",
    hardBecause: "the beard hides neck and collar",
    hasTail: false,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 5,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a stout short viking with a long braided beard down to the belt and bare muscular arms, horned helmet and tunic, ${STYLE_PROMPT_SUFFIX["flat-cartoon"]}`,
  },
  {
    number: 6,
    id: "06-tabby-cat",
    name: "Tabby cat",
    kind: "four-legs",
    style: "flat-cartoon",
    hardBecause: "no arms, legs behind each other, a tail",
    hasTail: true,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 6,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a striped tabby cat standing on four legs, seen from the side with tail raised up, ${STYLE_PROMPT_SUFFIX["flat-cartoon"]}`,
  },
  {
    number: 7,
    id: "07-gardener-woman",
    name: "Old gardener woman",
    kind: "upright",
    style: "soft-watercolor",
    hardBecause: "a prop that hangs, pale edges",
    hasTail: false,
    hasProp: true,
    baseSeed: BASE_SEED_OFFSET + 7,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of an old gardener woman in a long coat and sun hat, holding a hanging lantern in one hand, ${STYLE_PROMPT_SUFFIX["soft-watercolor"]}`,
  },
  {
    number: 8,
    id: "08-mouse-waistcoat",
    name: "Mouse in waistcoat",
    kind: "upright",
    style: "soft-watercolor",
    hardBecause: "a tail as thin as a line, whiskers",
    hasTail: true,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 8,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a small mouse wearing a tailored waistcoat, long thin tail and delicate whiskers visible, ${STYLE_PROMPT_SUFFIX["soft-watercolor"]}`,
  },
  {
    number: 9,
    id: "09-puffin-scarf",
    name: "Puffin with scarf",
    kind: "bird",
    style: "soft-watercolor",
    hardBecause: "short wings, no neck",
    hasTail: false,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 9,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a plump puffin wearing a knitted scarf, short wings held slightly away from the body, ${STYLE_PROMPT_SUFFIX["soft-watercolor"]}`,
  },
  {
    number: 10,
    id: "10-yeti",
    name: "Yeti",
    kind: "upright",
    style: "modelled-clay",
    hardBecause: "no neck, fur over every joint",
    hasTail: false,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 10,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a friendly yeti covered in thick shaggy white fur with no clothes and no visible neck, ${STYLE_PROMPT_SUFFIX["modelled-clay"]}`,
  },
  {
    number: 11,
    id: "11-astronaut",
    name: "Astronaut",
    kind: "upright",
    style: "modelled-clay",
    hardBecause: "a head as wide as the shoulders, thick arms",
    hasTail: false,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 11,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a chunky astronaut wearing a large round space helmet as wide as the shoulders and thick padded arms, ${STYLE_PROMPT_SUFFIX["modelled-clay"]}`,
  },
  {
    number: 12,
    id: "12-triceratops",
    name: "Triceratops",
    kind: "four-legs",
    style: "modelled-clay",
    hardBecause: "a frill over the neck, a heavy tail",
    hasTail: true,
    hasProp: false,
    baseSeed: BASE_SEED_OFFSET + 12,
    retrySeedStep: RETRY_SEED_STEP,
    stageAPrompt: `Full-body character design of a friendly triceratops dinosaur standing on four legs, seen from the side with a wide neck frill and heavy tail, ${STYLE_PROMPT_SUFFIX["modelled-clay"]}`,
  },
];

export type StageAJobSpec = {
  jobId: string;
  stage: "A";
  character: CharacterDef;
  seed: number;
  prompt: string;
  outputRelPath: string;
  width: 1024;
  height: 1024;
};

export type StageBJobKind =
  "redraw-1" | "redraw-2" | "cutting-pose-1" | "cutting-pose-2";

export type StageBJobSpec = {
  jobId: string;
  stage: "B";
  kind: StageBJobKind;
  character: CharacterDef;
  seed: number;
  prompt: string;
  inputRelPath: string;
  outputRelPath: string;
};

/**
 * Stage A generates the 9 new finished pictures (characters 4..12).
 * Characters 1..3 are copied from `C:\code\animatica-trial\evidence` and verified.
 */
export function buildStageAJobs(retryIndex = 0): StageAJobSpec[] {
  const jobs: StageAJobSpec[] = [];
  for (const ch of TWELVE_CHARACTERS) {
    if (ch.existingFinished || !ch.stageAPrompt) continue;
    jobs.push({
      jobId: `stage-a-${ch.id}-try${retryIndex}`,
      stage: "A",
      character: ch,
      seed: ch.baseSeed + retryIndex * ch.retrySeedStep,
      prompt: ch.stageAPrompt,
      outputRelPath: `stage-a/${ch.id}/finished.png`,
      width: 1024,
      height: 1024,
    });
  }
  return jobs;
}

/**
 * Stage B produces 24 changed pictures (2 redraws per character) and 24 pictures
 * made for cutting (1 cutting pose per redraw, or 2 per character).
 */
export function buildStageBJobs(): StageBJobSpec[] {
  const jobs: StageBJobSpec[] = [];
  for (const ch of TWELVE_CHARACTERS) {
    for (const redrawIdx of [1, 2] as const) {
      const redrawPrompt =
        redrawIdx === 1
          ? `Redraw ${ch.name} in the same style with a slightly brighter outfit accent and a subtle pose shift, keeping the whole character centered on a plain background`
          : `Redraw ${ch.name} in the same style with a slightly different expression and small prop or clothing detail change, keeping the whole character centered on a plain background`;

      const cuttingPrompt =
        ch.kind === "bird"
          ? `Change only the pose of ${ch.name}: standing straight facing front, both wings spread out clearly away from the body, plain background`
          : ch.kind === "four-legs"
            ? `Change only the pose of ${ch.name}: standing cleanly in side profile with legs separated and tail clear of the body, plain background`
            : `Change only the pose of ${ch.name}: standing straight facing front, both arms held straight out to the sides away from the body, hands visible, plain background`;

      jobs.push({
        jobId: `stage-b-${ch.id}-redraw-${redrawIdx}`,
        stage: "B",
        kind: redrawIdx === 1 ? "redraw-1" : "redraw-2",
        character: ch,
        seed: ch.baseSeed + redrawIdx * 1000,
        prompt: redrawPrompt,
        inputRelPath: `stage-a/${ch.id}/finished.png`,
        outputRelPath: `stage-b/${ch.id}/redraw-${redrawIdx}/changed.png`,
      });

      jobs.push({
        jobId: `stage-b-${ch.id}-cutting-${redrawIdx}`,
        stage: "B",
        kind: redrawIdx === 1 ? "cutting-pose-1" : "cutting-pose-2",
        character: ch,
        seed: ch.baseSeed + redrawIdx * 1000 + 50,
        prompt: cuttingPrompt,
        inputRelPath: `stage-b/${ch.id}/redraw-${redrawIdx}/changed.png`,
        outputRelPath: `stage-b/${ch.id}/redraw-${redrawIdx}/pose-1.png`,
      });
    }
  }
  return jobs;
}
