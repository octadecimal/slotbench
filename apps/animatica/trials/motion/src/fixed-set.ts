import type {
  Clip,
  LiveEffect,
  MotionDocument,
  Movement,
} from "@slotbench/motion";
import { getSubject } from "./subjects.js";
import type { ChangeRequest, FixedCase, PicturePair } from "./types.js";

export const FIXED_CASES: readonly FixedCase[] = [
  // 1. Golden Scarab (symbol)
  {
    id: "case-01",
    subjectId: "gen-scarab",
    requestIndex: 1,
    request: "Subtle idle shimmer and slight crest breathe, looping smoothly",
  },
  {
    id: "case-02",
    subjectId: "gen-scarab",
    requestIndex: 2,
    request: "Snappy win celebration with a quick squash-and-stretch pop",
  },
  {
    id: "case-03",
    subjectId: "gen-scarab",
    requestIndex: 3,
    request: "Heavy reel land impact that compresses the shell and settles",
  },
  // 2. Emerald Crown (symbol)
  {
    id: "case-04",
    subjectId: "emerald-crown",
    requestIndex: 1,
    request: "Gentle floating idle hover with a slight royal tilt",
  },
  {
    id: "case-05",
    subjectId: "emerald-crown",
    requestIndex: 2,
    request: "Triumphant double-bounce win with a bright scale pop",
  },
  {
    id: "case-06",
    subjectId: "emerald-crown",
    requestIndex: 3,
    request: "Fast excited tremble before a payout, no loop",
  },
  // 3. Fox Wizard (character, 2-part cut)
  {
    id: "case-07",
    subjectId: "gen-wizard",
    requestIndex: 1,
    request: "Calm breathing idle with gentle head nod, looping",
  },
  {
    id: "case-08",
    subjectId: "gen-wizard",
    requestIndex: 2,
    request: "Friendly wave with the front arm while the body stays steady",
  },
  {
    id: "case-09",
    subjectId: "gen-wizard",
    requestIndex: 3,
    request: "Startled recoil backward followed by a slow recovery",
  },
  // 4. Clockwork Owl (character)
  {
    id: "case-10",
    subjectId: "clockwork-owl",
    requestIndex: 1,
    request: "Alert idle sway with tiny wing flutters, looping",
  },
  {
    id: "case-11",
    subjectId: "clockwork-owl",
    requestIndex: 2,
    request: "Playful curious head tilt and lean to one side",
  },
  {
    id: "case-12",
    subjectId: "clockwork-owl",
    requestIndex: 3,
    request: "Excited hop with both wings flapping upward",
  },
  // 5. Coral Knight (character)
  {
    id: "case-13",
    subjectId: "coral-knight",
    requestIndex: 1,
    request: "Steady heroic idle stance with subtle chest breathe, looping",
  },
  {
    id: "case-14",
    subjectId: "coral-knight",
    requestIndex: 2,
    request: "Raise the trident arm high in a victory cheer and hold briefly",
  },
  {
    id: "case-15",
    subjectId: "coral-knight",
    requestIndex: 3,
    request: "Respectful forward bow and return to upright",
  },
  // 6. Brass Lantern (prop)
  {
    id: "case-16",
    subjectId: "gen-lantern",
    requestIndex: 1,
    request: "Slow pendulum swing from the top chain, looping",
  },
  {
    id: "case-17",
    subjectId: "gen-lantern",
    requestIndex: 2,
    request: "Sudden gust jolt swinging the housing and tassel wider",
  },
  {
    id: "case-18",
    subjectId: "gen-lantern",
    requestIndex: 3,
    request: "Quick double wobble when a win lands nearby",
  },
  // 7. Treasure Chest (prop)
  {
    id: "case-19",
    subjectId: "treasure-chest",
    requestIndex: 1,
    request:
      "Anticipation tremble as if something inside wants to burst out, looping",
  },
  {
    id: "case-20",
    subjectId: "treasure-chest",
    requestIndex: 2,
    request: "Heavy drop and bounce on landing, then settle",
  },
  {
    id: "case-21",
    subjectId: "treasure-chest",
    requestIndex: 3,
    request: "Big celebratory squash-and-stretch pop with lid bounce",
  },
  // 8. Tropical Palm (background)
  {
    id: "case-22",
    subjectId: "gen-palm",
    requestIndex: 1,
    request: "Breezy tropical sway of trunk and canopy, looping",
  },
  {
    id: "case-23",
    subjectId: "gen-palm",
    requestIndex: 2,
    request: "Strong wind gust bending the trunk and snapping back",
  },
  {
    id: "case-24",
    subjectId: "gen-palm",
    requestIndex: 3,
    request: "Rhythmic upbeat celebration wiggle during a bonus",
  },
];

function baseMovement(
  subjectId: string,
  clipId: string,
  name: string,
  boneId: string,
  overrides: Partial<Movement> = {},
): Movement {
  const subject = getSubject(subjectId);
  return {
    kind: "movement",
    id: clipId,
    name,
    target: subject.rig.target,
    length: 1200,
    strength: 1,
    hold: 100,
    easing: "soft",
    whole: [
      { at: 0, pose: [0, 0, 0, 1, 1] },
      { at: 0.5, pose: [0, -16, 0, 1.05, 1.05] },
      { at: 1, pose: [0, 0, 0, 1, 1] },
    ],
    bones: [
      {
        boneId,
        keys: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 0.5, pose: [0, 0, 0.2, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
      },
    ],
    ...overrides,
  };
}

function companionClip(subjectId: string): Movement {
  const subject = getSubject(subjectId);
  const firstBone = subject.rig.bones[0]!.id;
  return baseMovement(subjectId, "companion-idle", "companion", firstBone, {
    length: 2000,
    hold: 0,
    strength: 0.6,
    loop: { start: 0, end: 2000 },
  });
}

function makeMoveChange(
  id: string,
  subjectId: string,
  boneId: string,
  request: string,
  checks: ChangeRequest["checks"],
  unchangedFields: readonly string[],
  overrides: Partial<Movement> = {},
): ChangeRequest {
  const subject = getSubject(subjectId);
  const target: Movement = baseMovement(
    subjectId,
    "target-clip",
    "target",
    boneId,
    overrides,
  );
  const doc: MotionDocument = {
    schemaVersion: 1,
    rigs: [subject.rig],
    clips: [target, companionClip(subjectId)],
  };
  return {
    id,
    kind: "movement",
    subjectId,
    targetClipId: "target-clip",
    request,
    baseDocument: doc,
    checks,
    unchangedFields,
  };
}

function makeEffectChange(
  id: string,
  targetClip: LiveEffect,
  request: string,
  checks: ChangeRequest["checks"],
  unchangedFields: readonly string[],
): ChangeRequest {
  const companion: Clip = {
    kind: "effect",
    id: "companion-effect",
    name: "companion-glow",
    place: { kind: "screen" },
    length: 1000,
    recipe: { kind: "glow", color: 0xffffff, opacity: 0.4, radius: 12 },
  };
  return {
    id,
    kind: "effect",
    targetClipId: targetClip.id,
    request,
    baseDocument: {
      schemaVersion: 1,
      rigs: [],
      clips: [targetClip, companion],
    },
    checks,
    unchangedFields,
  };
}

const burstEffect: LiveEffect = {
  kind: "effect",
  id: "fx-burst",
  name: "coin-burst",
  place: { kind: "screen" },
  length: 2000,
  recipe: {
    kind: "particles",
    emission: { kind: "burst", count: 40, duration: 150 },
    life: [800, 1400],
    speed: [180, 320],
    angle: [-2.4, -0.7],
    drag: 0.8,
    gravity: 420,
    spin: [-4, 4],
    size: [
      [0, 24],
      [1, 18],
    ],
    opacity: [
      [0, 1],
      [1, 0],
    ],
    color: [
      [0, 0xffd43b],
      [1, 0xff922b],
    ],
    sprite: { kind: "shape", shape: "circle" },
  },
};

const streamEffect: LiveEffect = {
  kind: "effect",
  id: "fx-stream",
  name: "sparkle-stream",
  place: { kind: "screen" },
  length: 3000,
  recipe: {
    kind: "particles",
    emission: { kind: "stream", rate: 25, duration: 2500 },
    life: [600, 1000],
    speed: [60, 140],
    angle: [-2.2, -0.9],
    drag: 0.4,
    gravity: -80,
    spin: [-2, 2],
    size: [
      [0, 14],
      [1, 6],
    ],
    opacity: [
      [0, 0.9],
      [1, 0],
    ],
    color: [
      [0, 0x74c0fc],
      [1, 0xffffff],
    ],
    sprite: { kind: "shape", shape: "star" },
  },
};

const sheenEffect: LiveEffect = {
  kind: "effect",
  id: "fx-sheen",
  name: "gold-sheen",
  place: { kind: "screen" },
  length: 2400,
  recipe: {
    kind: "sheen",
    angle: 0.6,
    width: 0.25,
    color: 0xffffff,
    opacity: 0.75,
    period: 1200,
  },
};

const glowEffect: LiveEffect = {
  kind: "effect",
  id: "fx-glow",
  name: "win-glow",
  place: { kind: "screen" },
  length: 1800,
  recipe: {
    kind: "glow",
    color: 0xffe066,
    opacity: 0.85,
    radius: 18,
  },
};

export const CHANGE_REQUESTS: readonly ChangeRequest[] = [
  // 24 Movement change requests
  makeMoveChange(
    "chg-01",
    "gen-scarab",
    "crest",
    "Slow the clip down to take twice as long",
    [{ kind: "length-gt", value: 1800 }],
    ["strength", "easing", "hold"],
  ),
  makeMoveChange(
    "chg-02",
    "gen-scarab",
    "shell",
    "Make it much faster, about half the duration",
    [{ kind: "length-lt", value: 800 }],
    ["strength", "easing"],
  ),
  makeMoveChange(
    "chg-03",
    "emerald-crown",
    "crown",
    "Hold the final pose longer, at least 500 ms",
    [{ kind: "hold-gt", value: 450 }],
    ["length", "strength"],
  ),
  makeMoveChange(
    "chg-04",
    "emerald-crown",
    "finial",
    "Remove the hold at the end",
    [{ kind: "hold-lt", value: 10 }],
    ["length", "strength"],
    { hold: 400 },
  ),
  makeMoveChange(
    "chg-05",
    "gen-wizard",
    "arm",
    "Make the motion stronger, around 1.6 strength",
    [{ kind: "strength-gt", value: 1.4 }],
    ["length", "hold", "easing"],
  ),
  makeMoveChange(
    "chg-06",
    "gen-wizard",
    "body",
    "Tone down the strength to half",
    [{ kind: "strength-lt", value: 0.65 }],
    ["length", "hold", "easing"],
  ),
  makeMoveChange(
    "chg-07",
    "clockwork-owl",
    "left_wing",
    "Change the easing to bouncy",
    [{ kind: "easing-eq", value: "bouncy" }],
    ["length", "strength", "hold"],
  ),
  makeMoveChange(
    "chg-08",
    "clockwork-owl",
    "head",
    "Change the easing to snappy",
    [{ kind: "easing-eq", value: "snappy" }],
    ["length", "strength", "hold"],
  ),
  makeMoveChange(
    "chg-09",
    "coral-knight",
    "trident_arm",
    "Make it loop continuously",
    [{ kind: "has-loop", value: true }],
    ["strength", "easing"],
  ),
  makeMoveChange(
    "chg-10",
    "coral-knight",
    "body",
    "Stop looping so it plays once",
    [{ kind: "has-loop", value: false }],
    ["strength", "easing"],
    { loop: { start: 0, end: 1300 } },
  ),
  makeMoveChange(
    "chg-11",
    "gen-lantern",
    "tassel",
    "Swing the tassel wider, at least 0.5 radians",
    [{ kind: "bone-angle-abs-gt", boneId: "tassel", value: 0.45 }],
    ["length", "easing"],
  ),
  makeMoveChange(
    "chg-12",
    "gen-lantern",
    "housing",
    "Swing the housing more strongly, past 0.4 radians",
    [{ kind: "bone-angle-abs-gt", boneId: "housing", value: 0.35 }],
    ["length", "hold"],
  ),
  makeMoveChange(
    "chg-13",
    "treasure-chest",
    "lid",
    "Jump higher in the whole-body motion (dy < -35)",
    [{ kind: "whole-y-min-lt", value: -35 }],
    ["length", "easing"],
  ),
  makeMoveChange(
    "chg-14",
    "treasure-chest",
    "root",
    "Give the whole chest a bigger scale pop (> 1.15)",
    [{ kind: "whole-scale-max-gt", value: 1.14 }],
    ["length", "easing"],
  ),
  makeMoveChange(
    "chg-15",
    "gen-palm",
    "canopy",
    "Slow the canopy sway down to at least 2200 ms",
    [{ kind: "length-gt", value: 2000 }],
    ["strength", "easing"],
  ),
  makeMoveChange(
    "chg-16",
    "gen-palm",
    "trunk",
    "Make the trunk bend further, over 0.4 radians",
    [{ kind: "bone-angle-abs-gt", boneId: "trunk", value: 0.38 }],
    ["length", "hold"],
  ),
  makeMoveChange(
    "chg-17",
    "gen-scarab",
    "crest",
    "Use even linear easing",
    [{ kind: "easing-eq", value: "even" }],
    ["length", "strength"],
  ),
  makeMoveChange(
    "chg-18",
    "gen-wizard",
    "head",
    "Double the hold time to 600 ms",
    [{ kind: "hold-gt", value: 500 }],
    ["length", "strength"],
    { hold: 300 },
  ),
  makeMoveChange(
    "chg-19",
    "clockwork-owl",
    "right_wing",
    "Shorten the loop span to under 900 ms",
    [{ kind: "loop-span-lt", value: 900 }],
    ["strength"],
    { loop: { start: 0, end: 1200 } },
  ),
  makeMoveChange(
    "chg-20",
    "coral-knight",
    "head",
    "Make the nod gentler with strength below 0.5",
    [{ kind: "strength-lt", value: 0.55 }],
    ["length", "easing"],
  ),
  makeMoveChange(
    "chg-21",
    "gen-lantern",
    "tassel",
    "Make the swing faster, under 750 ms",
    [{ kind: "length-lt", value: 760 }],
    ["strength", "easing"],
  ),
  makeMoveChange(
    "chg-22",
    "treasure-chest",
    "lid",
    "Open/tilt the lid bone further past 0.55 radians",
    [{ kind: "bone-angle-abs-gt", boneId: "lid", value: 0.5 }],
    ["length", "hold"],
  ),
  makeMoveChange(
    "chg-23",
    "emerald-crown",
    "crown",
    "Make the bounce snappy and at least 1.5 strength",
    [
      { kind: "easing-eq", value: "snappy" },
      { kind: "strength-gt", value: 1.4 },
    ],
    ["length"],
  ),
  makeMoveChange(
    "chg-24",
    "gen-palm",
    "canopy",
    "Add a 400 ms hold at the end",
    [{ kind: "hold-gt", value: 350 }],
    ["length", "strength"],
  ),
  // 6 LiveEffect recipe change requests
  makeEffectChange(
    "chg-25",
    burstEffect,
    "Make the coins fall slower by cutting gravity in half",
    [{ kind: "effect-gravity-lt", value: 260 }],
    ["emission", "sprite"],
  ),
  makeEffectChange(
    "chg-26",
    burstEffect,
    "Double the coin burst count to 80",
    [{ kind: "effect-burst-count-gt", value: 70 }],
    ["gravity", "sprite"],
  ),
  makeEffectChange(
    "chg-27",
    streamEffect,
    "Emit twice as many sparkles per second",
    [{ kind: "effect-stream-rate-gt", value: 45 }],
    ["gravity", "sprite"],
  ),
  makeEffectChange(
    "chg-28",
    streamEffect,
    "Make the sparkles rise faster (stronger negative gravity)",
    [{ kind: "effect-gravity-lt", value: -140 }],
    ["emission", "sprite"],
  ),
  makeEffectChange(
    "chg-29",
    sheenEffect,
    "Sweep the sheen twice as fast and change its color to gold (0xffd43b)",
    [
      { kind: "effect-sheen-period-lt", value: 700 },
      { kind: "effect-sheen-color-eq", value: 0xffd43b },
    ],
    ["width", "angle"],
  ),
  makeEffectChange(
    "chg-30",
    glowEffect,
    "Make the glow wider (radius > 30) and softer (opacity < 0.5)",
    [
      { kind: "effect-glow-radius-gt", value: 29 },
      { kind: "effect-glow-opacity-lt", value: 0.55 },
    ],
    ["color", "length"],
  ),
];

export const PICTURE_PAIRS: readonly PicturePair[] = [
  // 6 Trial redraw pairs
  {
    id: "pair-01",
    source: "trial-redraw",
    subjectName: "Fox Wizard (seed 441101)",
    beforeRelPath: "pairs/pair-01-before.webp",
    afterRelPath: "pairs/pair-01-after.webp",
    listedChanges: [
      "arms uncrossed and lowered to the sides",
      "sleeves changed from purple to teal",
      "glowing orb enlarged and floating on chest",
      "gloved hands separated and visible",
    ],
  },
  {
    id: "pair-02",
    source: "trial-redraw",
    subjectName: "Fox Wizard (seed 441102)",
    beforeRelPath: "pairs/pair-02-before.webp",
    afterRelPath: "pairs/pair-02-after.webp",
    listedChanges: [
      "arms uncrossed and hanging straight down",
      "sleeves changed from purple to teal",
      "glowing orb enlarged on chest",
      "belt panel lengthened with extra straps",
    ],
  },
  {
    id: "pair-03",
    source: "trial-redraw",
    subjectName: "Pirate Parrot (seed 441103)",
    beforeRelPath: "pairs/pair-03-before.webp",
    afterRelPath: "pairs/pair-03-after.webp",
    listedChanges: [
      "head and beak turned toward the front",
      "both blue wings visible symmetrically at sides",
      "torso rotated to face forward",
    ],
  },
  {
    id: "pair-04",
    source: "trial-redraw",
    subjectName: "Pirate Parrot (seed 441104)",
    beforeRelPath: "pairs/pair-04-before.webp",
    afterRelPath: "pairs/pair-04-after.webp",
    listedChanges: [
      "both blue wings spread outward away from body",
      "head and beak turned to face forward",
      "torso facing forward",
    ],
  },
  {
    id: "pair-05",
    source: "trial-redraw",
    subjectName: "Clockwork Robot (seed 1)",
    beforeRelPath: "pairs/pair-05-before.webp",
    afterRelPath: "pairs/pair-05-after.webp",
    listedChanges: [
      "body turned to face straight forward",
      "legs brought closer together in neutral stance",
      "arms hanging symmetrically at sides",
    ],
  },
  {
    id: "pair-06",
    source: "trial-redraw",
    subjectName: "Clockwork Robot (seed 2)",
    beforeRelPath: "pairs/pair-06-before.webp",
    afterRelPath: "pairs/pair-06-after.webp",
    listedChanges: [
      "body and head rotated slightly toward front",
      "stance widened slightly with feet planted",
      "both arms clearly separated from torso",
    ],
  },
  // 6 Made-up pairs
  {
    id: "pair-07",
    source: "made-up",
    subjectName: "Gem Amulet",
    beforeRelPath: "pairs/pair-07-before.webp",
    afterRelPath: "pairs/pair-07-after.webp",
    listedChanges: [
      "center gem changed from green to red",
      "frame changed from gold to silver",
      "crack added across the gem",
    ],
  },
  {
    id: "pair-08",
    source: "made-up",
    subjectName: "Potion Bottle",
    beforeRelPath: "pairs/pair-08-before.webp",
    afterRelPath: "pairs/pair-08-after.webp",
    listedChanges: [
      "liquid changed from blue to purple",
      "brown cork stopper removed",
      "yellow star added on the bottle",
    ],
  },
  {
    id: "pair-09",
    source: "made-up",
    subjectName: "Magic Staff",
    beforeRelPath: "pairs/pair-09-before.webp",
    afterRelPath: "pairs/pair-09-after.webp",
    listedChanges: [
      "crescent moon top replaced with orange sun orb",
      "pink ribbon added to staff",
      "wooden shaft darkened to purple",
    ],
  },
  {
    id: "pair-10",
    source: "made-up",
    subjectName: "Pirate Flag",
    beforeRelPath: "pairs/pair-10-before.webp",
    afterRelPath: "pairs/pair-10-after.webp",
    listedChanges: [
      "crossed swords replaced with an anchor",
      "skull eyes changed from black to glowing red",
    ],
  },
  {
    id: "pair-11",
    source: "made-up",
    subjectName: "Lantern Variant",
    beforeRelPath: "pairs/pair-11-before.webp",
    afterRelPath: "pairs/pair-11-after.webp",
    listedChanges: [
      "glass changed from green to amber yellow",
      "top hanging ring removed",
      "purple tassel added at bottom",
    ],
  },
  {
    id: "pair-12",
    source: "made-up",
    subjectName: "Game Dice",
    beforeRelPath: "pairs/pair-12-before.webp",
    afterRelPath: "pairs/pair-12-after.webp",
    listedChanges: [
      "single red die replaced with two blue dice",
      "pip count changed from one to two and three",
    ],
  },
];
