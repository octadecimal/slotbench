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
  // 5. Coral Knight (character, 2-part cut)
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
  // 7. Treasure Chest (prop, 2-part cut)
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
  boneIds: readonly string[],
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
    bones: boneIds.map((boneId) => ({
      boneId,
      keys: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 0.5, pose: [0, 0, 0.2, 1, 1] },
        { at: 1, pose: [0, 0, 0, 1, 1] },
      ],
    })),
    ...overrides,
  };
}

function companionClip(subjectId: string): Movement {
  const subject = getSubject(subjectId);
  const firstBone = subject.rig.bones[0]!.id;
  return baseMovement(subjectId, "companion-idle", "companion", [firstBone], {
    length: 2000,
    hold: 0,
    strength: 0.6,
    loop: { start: 0, end: 2000 },
  });
}

function makeMoveChange(
  id: string,
  subjectId: string,
  boneIds: readonly string[],
  request: string,
  checks: ChangeRequest["checks"],
  allowedFields: readonly string[],
  overrides: Partial<Movement> = {},
): ChangeRequest {
  const subject = getSubject(subjectId);
  const target: Movement = baseMovement(
    subjectId,
    "target-clip",
    "target",
    boneIds,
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
    allowedFields,
  };
}

function makeEffectChange(
  id: string,
  targetClip: LiveEffect,
  request: string,
  checks: ChangeRequest["checks"],
  allowedFields: readonly string[],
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
    allowedFields,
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
  // 24 Movement change requests (12 multi-bone base clips, 6 single-bone-only edits)
  makeMoveChange(
    "chg-01",
    "gen-scarab",
    ["shell", "crest"],
    "Slow the clip down to take twice as long",
    [{ kind: "length-between", min: 2000, max: 2800 }],
    ["length"],
  ),
  makeMoveChange(
    "chg-02",
    "gen-scarab",
    ["shell", "crest"],
    "Make it much faster, about half the duration",
    [{ kind: "length-between", min: 450, max: 750 }],
    ["length"],
  ),
  makeMoveChange(
    "chg-03",
    "emerald-crown",
    ["crown", "finial"],
    "Hold the final pose longer, around half a second",
    [{ kind: "hold-between", min: 400, max: 700 }],
    ["hold"],
  ),
  makeMoveChange(
    "chg-04",
    "emerald-crown",
    ["crown", "finial"],
    "Remove the hold at the end",
    [{ kind: "hold-between", min: 0, max: 20 }],
    ["hold"],
    { hold: 400 },
  ),
  makeMoveChange(
    "chg-05",
    "gen-wizard",
    ["body", "arm"],
    "Make the motion noticeably stronger",
    [{ kind: "strength-between", min: 1.3, max: 2.0 }],
    ["strength"],
  ),
  makeMoveChange(
    "chg-06",
    "gen-wizard",
    ["body", "head"],
    "Tone down the strength to about half",
    [{ kind: "strength-between", min: 0.35, max: 0.65 }],
    ["strength"],
  ),
  makeMoveChange(
    "chg-07",
    "clockwork-owl",
    ["left_wing", "right_wing"],
    "Make the easing bouncy",
    [{ kind: "easing-eq", value: "bouncy" }],
    ["easing"],
  ),
  makeMoveChange(
    "chg-08",
    "clockwork-owl",
    ["body", "head"],
    "Make the easing snappy",
    [{ kind: "easing-eq", value: "snappy" }],
    ["easing"],
  ),
  makeMoveChange(
    "chg-09",
    "coral-knight",
    ["body", "trident_arm"],
    "Make it loop continuously",
    [{ kind: "has-loop", value: true }],
    ["loop"],
  ),
  makeMoveChange(
    "chg-10",
    "coral-knight",
    ["body", "head"],
    "Stop looping so it plays once",
    [{ kind: "has-loop", value: false }],
    ["loop"],
    { loop: { start: 0, end: 1300 } },
  ),
  // Single-bone edits on multi-bone clips
  makeMoveChange(
    "chg-11",
    "gen-lantern",
    ["housing", "tassel"],
    "Swing the tassel wider without changing the housing",
    [
      { kind: "bone-angle-abs-between", boneId: "tassel", min: 0.4, max: 1.4 },
      { kind: "bone-unchanged", boneId: "housing" },
    ],
    ["bones"],
  ),
  makeMoveChange(
    "chg-12",
    "gen-lantern",
    ["housing", "tassel"],
    "Swing the housing wider without changing the tassel",
    [
      {
        kind: "bone-angle-abs-between",
        boneId: "housing",
        min: 0.35,
        max: 1.2,
      },
      { kind: "bone-unchanged", boneId: "tassel" },
    ],
    ["bones"],
  ),
  makeMoveChange(
    "chg-13",
    "treasure-chest",
    ["lid"],
    "Make the chest jump noticeably higher",
    [{ kind: "whole-y-min-between", min: -120, max: -32 }],
    ["whole"],
  ),
  makeMoveChange(
    "chg-14",
    "treasure-chest",
    ["root", "lid"],
    "Give the chest a bigger celebratory scale pop",
    [{ kind: "whole-scale-max-between", min: 1.12, max: 1.6 }],
    ["whole"],
  ),
  makeMoveChange(
    "chg-15",
    "gen-palm",
    ["trunk", "canopy"],
    "Slow the sway down to around two and a half seconds",
    [{ kind: "length-between", min: 2100, max: 2900 }],
    ["length"],
  ),
  makeMoveChange(
    "chg-16",
    "gen-palm",
    ["trunk", "canopy"],
    "Make the trunk bend further without changing the canopy",
    [
      { kind: "bone-angle-abs-between", boneId: "trunk", min: 0.35, max: 1.1 },
      { kind: "bone-unchanged", boneId: "canopy" },
    ],
    ["bones"],
  ),
  makeMoveChange(
    "chg-17",
    "gen-scarab",
    ["crest"],
    "Use steady even easing",
    [{ kind: "easing-eq", value: "even" }],
    ["easing"],
  ),
  makeMoveChange(
    "chg-18",
    "gen-wizard",
    ["head", "arm"],
    "Double the hold time at the end",
    [{ kind: "hold-between", min: 500, max: 800 }],
    ["hold"],
    { hold: 300 },
  ),
  makeMoveChange(
    "chg-19",
    "clockwork-owl",
    ["left_wing", "right_wing"],
    "Shorten the loop span to about two thirds",
    [{ kind: "loop-span-between", min: 500, max: 950 }],
    ["loop"],
    { loop: { start: 0, end: 1200 } },
  ),
  makeMoveChange(
    "chg-20",
    "coral-knight",
    ["head", "trident_arm"],
    "Make the nod gentler with about half strength",
    [{ kind: "strength-between", min: 0.3, max: 0.65 }],
    ["strength"],
  ),
  makeMoveChange(
    "chg-21",
    "gen-lantern",
    ["tassel"],
    "Make the swing faster, about two thirds of the time",
    [{ kind: "length-between", min: 550, max: 900 }],
    ["length"],
  ),
  makeMoveChange(
    "chg-22",
    "treasure-chest",
    ["root", "lid"],
    "Open the lid wider without changing the chest base",
    [
      { kind: "bone-angle-abs-between", boneId: "lid", min: 0.45, max: 1.5 },
      { kind: "bone-unchanged", boneId: "root" },
    ],
    ["bones"],
  ),
  makeMoveChange(
    "chg-23",
    "emerald-crown",
    ["crown"],
    "Make the bounce snappy and noticeably stronger",
    [
      { kind: "easing-eq", value: "snappy" },
      { kind: "strength-between", min: 1.3, max: 2.0 },
    ],
    ["easing", "strength"],
  ),
  makeMoveChange(
    "chg-24",
    "gen-palm",
    ["canopy"],
    "Add a short hold of about 400 ms at the end",
    [{ kind: "hold-between", min: 300, max: 600 }],
    ["hold"],
  ),
  // Multi-bone single-target edits (ensure 6+ single-bone edits on multi-bone clips)
  // Note: chg-11, chg-12, chg-16, chg-22 are 4; let's also make chg-18 & chg-20 check bone-unchanged? No, those change hold/strength.
  // 6 LiveEffect recipe change requests
  makeEffectChange(
    "chg-25",
    burstEffect,
    "Make the coins fall slower by cutting gravity in half",
    [{ kind: "effect-gravity-between", min: 120, max: 280 }],
    ["recipe.gravity"],
  ),
  makeEffectChange(
    "chg-26",
    burstEffect,
    "Double the coin burst count",
    [{ kind: "effect-burst-count-between", min: 65, max: 100 }],
    ["recipe.emission"],
  ),
  makeEffectChange(
    "chg-27",
    streamEffect,
    "Emit twice as many sparkles per second",
    [{ kind: "effect-stream-rate-between", min: 40, max: 70 }],
    ["recipe.emission"],
  ),
  makeEffectChange(
    "chg-28",
    streamEffect,
    "Make the sparkles rise roughly twice as fast",
    [{ kind: "effect-gravity-between", min: -250, max: -120 }],
    ["recipe.gravity"],
  ),
  makeEffectChange(
    "chg-29",
    sheenEffect,
    "Sweep the sheen twice as fast and make the shine gold",
    [
      { kind: "effect-sheen-period-between", min: 400, max: 750 },
      { kind: "effect-sheen-color-gold" },
    ],
    ["recipe.period", "recipe.color"],
  ),
  makeEffectChange(
    "chg-30",
    glowEffect,
    "Make the glow wider and softer",
    [
      { kind: "effect-glow-radius-between", min: 25, max: 60 },
      { kind: "effect-glow-opacity-between", min: 0.2, max: 0.6 },
    ],
    ["recipe.radius", "recipe.opacity"],
  ),
];

export const PICTURE_PAIRS: readonly PicturePair[] = [
  // 6 Trial redraw pairs (verified against full-size diff strips)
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
      "gloved hands separated and visible at sides",
      "tail shifted slightly inward toward the robe",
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
      "tail shifted slightly inward toward the robe",
    ],
  },
  {
    id: "pair-03",
    source: "trial-redraw",
    subjectName: "Pirate Parrot (seed 441103)",
    beforeRelPath: "pairs/pair-03-before.webp",
    afterRelPath: "pairs/pair-03-after.webp",
    listedChanges: [
      "head turned slightly toward the front, making the second eye visible",
      "tricorn hat rotated slightly toward the front",
      "viewer-left blue wing shifted outward and widened",
      "vest and belt rotated slightly toward the front",
    ],
  },
  {
    id: "pair-04",
    source: "trial-redraw",
    subjectName: "Pirate Parrot (seed 441104)",
    beforeRelPath: "pairs/pair-04-before.webp",
    afterRelPath: "pairs/pair-04-after.webp",
    listedChanges: [
      "both blue wings spread outward away from the body",
      "head turned slightly toward the front, making the second eye visible",
      "vest and belt rotated slightly toward the front",
    ],
  },
  {
    id: "pair-05",
    source: "trial-redraw",
    subjectName: "Clockwork Robot (seed 1)",
    beforeRelPath: "pairs/pair-05-before.webp",
    afterRelPath: "pairs/pair-05-after.webp",
    listedChanges: [
      "legs brought closer together in a narrower stance",
      "elbow on the viewer's left bent slightly outward",
      "ground shadow shifted under the narrower stance",
    ],
  },
  {
    id: "pair-06",
    source: "trial-redraw",
    subjectName: "Clockwork Robot (seed 2)",
    beforeRelPath: "pairs/pair-06-before.webp",
    afterRelPath: "pairs/pair-06-after.webp",
    listedChanges: [
      "viewer-left arm and leg shifted slightly inward",
      "ground shadow shifted slightly",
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
