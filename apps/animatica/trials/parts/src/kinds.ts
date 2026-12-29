import type { PartQuery } from "@slotbench/pictures";
import type { IntentionalOverlapMasks } from "./rigbuild.js";

export type CharacterKind = "upright" | "bird" | "four-legs";

export type Point2D = readonly [number, number];

export type KindPartSpec = {
  readonly id: string;
  readonly prompt: string;
  readonly required: boolean;
  readonly side?: "left" | "right";
  readonly jointId?: string;
  readonly mergesIntoCarryingLimb?: boolean;
};

export type KindBoneSpec = {
  readonly id: string;
  readonly jointId: string;
  readonly promptName: string;
  readonly description: string;
  readonly parentId?: string;
  readonly partId: string;
  readonly required: boolean;
  readonly movable: boolean;
  readonly requiredInHandMarks: boolean;
  readonly decidesVerdict: boolean;
};

export type IntendedOverlapRule = {
  readonly parts: readonly [string, string];
  readonly maskKey: "always" | "neckUnder" | "leftLimbCap" | "rightLimbCap";
};

export type CharacterKindSpec = {
  readonly kind: CharacterKind;
  readonly limbsPromptWord: string;
  readonly limbPair: readonly [string, string];
  readonly parts: readonly KindPartSpec[];
  readonly requiredParts: readonly string[];
  readonly optionalParts: readonly string[];
  readonly bones: readonly KindBoneSpec[];
  readonly requiredHandMarkJoints: readonly string[];
  readonly optionalHandMarkJoints: readonly string[];
  readonly intendedOverlaps: readonly IntendedOverlapRule[];
  /** Optional plain hint for the UI; never an error and never blocks cutting. */
  readonly cuttingHint?: string;
};

export const FOUR_LEGS_CUTTING_HINT =
  "Cutting works best for characters that stand on two legs. A four-legged animal may come out standing upright or with a leg too many, so look at the picture before you go on.";

export type Slice10BoneSpec = {
  readonly name: string;
  readonly description: string;
  readonly parentId?: string;
};

function makeKindSpec(params: {
  kind: CharacterKind;
  limbsPromptWord: string;
  leftId: string;
  rightId: string;
  leftPrompt: string;
  rightPrompt: string;
  leftBoneName: string;
  rightBoneName: string;
  leftJointDesc: string;
  rightJointDesc: string;
  cuttingHint?: string;
}): CharacterKindSpec {
  const parts: readonly KindPartSpec[] = Object.freeze([
    { id: "head", prompt: "head", required: true, jointId: "neck" },
    { id: "body", prompt: "body", required: true, jointId: "feet" },
    {
      id: params.leftId,
      prompt: params.leftPrompt,
      required: true,
      side: "left",
      jointId: "left-shoulder",
    },
    {
      id: params.rightId,
      prompt: params.rightPrompt,
      required: true,
      side: "right",
      jointId: "right-shoulder",
    },
    { id: "tail", prompt: "tail", required: false, jointId: "tail-root" },
    {
      id: "prop",
      prompt: "prop",
      required: false,
      mergesIntoCarryingLimb: true,
    },
  ]);

  const bones: readonly KindBoneSpec[] = Object.freeze([
    {
      id: "body",
      jointId: "feet",
      promptName: "Body",
      description: "feet / root",
      partId: "body",
      required: true,
      movable: false,
      requiredInHandMarks: false,
      decidesVerdict: false,
    },
    {
      id: "head",
      jointId: "neck",
      promptName: "Head",
      description: "neck",
      parentId: "Body",
      partId: "head",
      required: true,
      movable: true,
      requiredInHandMarks: true,
      decidesVerdict: true,
    },
    {
      id: params.leftId,
      jointId: "left-shoulder",
      promptName: params.leftBoneName,
      description: params.leftJointDesc,
      parentId: "Body",
      partId: params.leftId,
      required: true,
      movable: true,
      requiredInHandMarks: true,
      decidesVerdict: true,
    },
    {
      id: params.rightId,
      jointId: "right-shoulder",
      promptName: params.rightBoneName,
      description: params.rightJointDesc,
      parentId: "Body",
      partId: params.rightId,
      required: true,
      movable: true,
      requiredInHandMarks: true,
      decidesVerdict: true,
    },
    {
      id: "tail",
      jointId: "tail-root",
      promptName: "Tail",
      description: "tail root",
      parentId: "Body",
      partId: "tail",
      required: false,
      movable: true,
      requiredInHandMarks: false,
      decidesVerdict: false,
    },
  ]);

  const intendedOverlaps: readonly IntendedOverlapRule[] = Object.freeze([
    { parts: ["head", "body-back"], maskKey: "always" },
    { parts: ["head", "body"], maskKey: "neckUnder" },
    { parts: ["body", params.leftId], maskKey: "leftLimbCap" },
    { parts: ["body", params.rightId], maskKey: "rightLimbCap" },
  ]);

  return Object.freeze({
    kind: params.kind,
    limbsPromptWord: params.limbsPromptWord,
    limbPair: Object.freeze([params.leftId, params.rightId] as const),
    parts,
    requiredParts: Object.freeze(
      parts.filter((p) => p.required).map((p) => p.id),
    ),
    optionalParts: Object.freeze(
      parts.filter((p) => !p.required).map((p) => p.id),
    ),
    bones,
    requiredHandMarkJoints: Object.freeze(
      bones.filter((b) => b.requiredInHandMarks).map((b) => b.jointId),
    ),
    optionalHandMarkJoints: Object.freeze(["tail-root"]),
    intendedOverlaps,
    ...(params.cuttingHint ? { cuttingHint: params.cuttingHint } : {}),
  });
}

export const CHARACTER_KINDS: Readonly<
  Record<CharacterKind, CharacterKindSpec>
> = Object.freeze({
  upright: makeKindSpec({
    kind: "upright",
    limbsPromptWord: "arms",
    leftId: "left-arm",
    rightId: "right-arm",
    leftPrompt: "left arm",
    rightPrompt: "right arm",
    leftBoneName: "Left arm",
    rightBoneName: "Right arm",
    leftJointDesc: "left shoulder (viewer's left)",
    rightJointDesc: "right shoulder (viewer's right)",
  }),
  bird: makeKindSpec({
    kind: "bird",
    limbsPromptWord: "wings",
    leftId: "left-wing",
    rightId: "right-wing",
    leftPrompt: "left wing",
    rightPrompt: "right wing",
    leftBoneName: "Left wing",
    rightBoneName: "Right wing",
    leftJointDesc: "left wing shoulder (viewer's left)",
    rightJointDesc: "right wing shoulder (viewer's right)",
  }),
  "four-legs": makeKindSpec({
    kind: "four-legs",
    limbsPromptWord: "front legs",
    leftId: "left-front-leg",
    rightId: "right-front-leg",
    leftPrompt: "left front leg",
    rightPrompt: "right front leg",
    leftBoneName: "Left front leg",
    rightBoneName: "Right front leg",
    leftJointDesc: "left front leg shoulder (viewer's left)",
    rightJointDesc: "right front leg shoulder (viewer's right)",
    cuttingHint: FOUR_LEGS_CUTTING_HINT,
  }),
});

export const REQUIRED_PARTS_BY_KIND: Readonly<
  Record<CharacterKind, readonly string[]>
> = Object.freeze({
  upright: CHARACTER_KINDS.upright.requiredParts,
  bird: CHARACTER_KINDS.bird.requiredParts,
  "four-legs": CHARACTER_KINDS["four-legs"].requiredParts,
});

export const LIMB_PAIR_BY_KIND: Readonly<
  Record<CharacterKind, readonly [string, string]>
> = Object.freeze({
  upright: CHARACTER_KINDS.upright.limbPair,
  bird: CHARACTER_KINDS.bird.limbPair,
  "four-legs": CHARACTER_KINDS["four-legs"].limbPair,
});

export const LIMBS_WORD: Readonly<Record<CharacterKind, string>> =
  Object.freeze({
    upright: CHARACTER_KINDS.upright.limbsPromptWord,
    bird: CHARACTER_KINDS.bird.limbsPromptWord,
    "four-legs": CHARACTER_KINDS["four-legs"].limbsPromptWord,
  });

const LEFT_LIMB_TOKENS = new Set<string>(
  Object.values(CHARACTER_KINDS).map((k) => k.limbPair[0]),
);
const RIGHT_LIMB_TOKENS = new Set<string>(
  Object.values(CHARACTER_KINDS).map((k) => k.limbPair[1]),
);

export function normalizeToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
}

/**
 * Normalize any part or bone identifier to the canonical part ID for `kind`.
 */
export function normalizePartId(raw: string, kind: CharacterKind): string {
  const tok = normalizeToken(raw);
  const [leftId, rightId] = CHARACTER_KINDS[kind].limbPair;
  if (LEFT_LIMB_TOKENS.has(tok) || tok === "left-shoulder") return leftId;
  if (RIGHT_LIMB_TOKENS.has(tok) || tok === "right-shoulder") return rightId;
  if (tok === "neck") return "head";
  if (tok === "feet" || tok === "root") return "body";
  if (tok === "tail-root") return "tail";
  return tok;
}

/**
 * Normalize any joint or bone name to its canonical joint ID:
 * `neck`, `feet`, `left-shoulder`, `right-shoulder`, `tail-root`.
 */
export function normalizeJointId(raw: string): string {
  const tok = normalizeToken(raw);
  if (tok === "neck" || tok === "head") return "neck";
  if (tok === "feet" || tok === "body" || tok === "root") return "feet";
  if (tok === "left-shoulder" || LEFT_LIMB_TOKENS.has(tok)) {
    return "left-shoulder";
  }
  if (tok === "right-shoulder" || RIGHT_LIMB_TOKENS.has(tok)) {
    return "right-shoulder";
  }
  if (tok === "tail-root" || tok === "tail") return "tail-root";
  return tok;
}

export function normalizeJointMap(
  raw: Readonly<Record<string, Point2D>>,
): Record<string, Point2D> {
  const out: Record<string, Point2D> = {};
  for (const [k, pt] of Object.entries(raw)) {
    out[normalizeJointId(k)] = pt;
  }
  return out;
}

export function isDecisionJoint(jointId: string, kind: CharacterKind): boolean {
  const norm = normalizeJointId(jointId);
  const bone = CHARACTER_KINDS[kind].bones.find((b) => b.jointId === norm);
  return bone ? bone.decidesVerdict : false;
}

export function getRequiredHandMarkParts(
  kind: CharacterKind,
  options: { requireTail?: boolean; requireProp?: boolean } = {},
): readonly string[] {
  const list = [...CHARACTER_KINDS[kind].requiredParts];
  if (options.requireTail) list.push("tail");
  if (options.requireProp) list.push("prop");
  return list;
}

export function getRequiredHandMarkJoints(
  kind: CharacterKind,
  options: { requireTail?: boolean } = {},
): readonly string[] {
  const list = [...CHARACTER_KINDS[kind].requiredHandMarkJoints];
  if (options.requireTail) list.push("tail-root");
  return list;
}

export function getSlice10BonesForKind(
  kind: CharacterKind,
  hasTail: boolean,
): readonly Slice10BoneSpec[] {
  return CHARACTER_KINDS[kind].bones
    .filter((b) => b.required || (hasTail && b.id === "tail"))
    .map((b) => ({
      name: b.promptName,
      description: b.description,
      ...(b.parentId ? { parentId: b.parentId } : {}),
    }));
}

export function getMovableBoneIdsForKind(
  kind: CharacterKind,
  hasTail = false,
): readonly string[] {
  return CHARACTER_KINDS[kind].bones
    .filter((b) => b.movable && (b.required || (hasTail && b.id === "tail")))
    .map((b) => b.id);
}

/**
 * Build Slice 9 `find-parts` queries strictly from the kind table.
 * In `"points"` mode, each part gets ONLY its own joint point; a missing point
 * throws an error and NEVER falls back silently to a text query (Finding 0b.1).
 */
export function buildFindPartsQueriesForKind(params: {
  kind: CharacterKind;
  hasTail: boolean;
  mode: "names" | "points";
  joints?: Readonly<Record<string, Point2D>>;
}): PartQuery[] {
  const spec = CHARACTER_KINDS[params.kind];
  const queriedParts = spec.parts.filter(
    (p) => p.required || (params.hasTail && p.id === "tail"),
  );

  if (params.mode === "names") {
    return queriedParts.map((p) => ({ name: p.id, prompt: p.prompt }));
  }

  if (!params.joints) {
    throw new Error(
      `find-parts-points for kind "${params.kind}" requires joint coordinates; refusing to fall back to text queries`,
    );
  }

  const normalizedJoints = normalizeJointMap(params.joints);
  return queriedParts.map((p) => {
    const jointId = p.jointId;
    if (!jointId) {
      throw new Error(
        `Part "${p.id}" has no mapped joint in kind "${params.kind}"`,
      );
    }
    const pt = normalizedJoints[jointId];
    if (!pt) {
      throw new Error(
        `Missing required joint point "${jointId}" for part "${p.id}" (kind "${params.kind}"); refusing to fall back to text query`,
      );
    }
    return {
      name: p.id,
      positivePoints: [{ x: pt[0], y: pt[1] }],
    };
  });
}

/**
 * Map a record of part buffers (e.g. from rigbuild) to canonical part IDs for `kind`.
 */
export function mapPartsByKind<T>(
  parts: Readonly<Record<string, T>>,
  kind: CharacterKind,
): Record<string, T> {
  const mapped: Record<string, T> = {};
  for (const [id, value] of Object.entries(parts)) {
    mapped[normalizePartId(id, kind)] = value;
  }
  return mapped;
}

/**
 * Check whether an overlap between `partId` and `otherId` at `pixelIndex` is
 * intentional according to the kind table, normalizing both part IDs and cap mask keys.
 */
export function isIntendedOverlapForKind(
  kind: CharacterKind,
  partId: string,
  otherId: string,
  pixelIndex: number,
  intentional?: IntentionalOverlapMasks,
): boolean {
  const a = normalizePartId(partId, kind);
  const b = normalizePartId(otherId, kind);
  const spec = CHARACTER_KINDS[kind];
  const [leftId, rightId] = spec.limbPair;

  const findCapMask = (canonicalLimbId: string): Uint8Array | undefined => {
    if (!intentional?.armCapMasks) return undefined;
    for (const [rawKey, mask] of Object.entries(intentional.armCapMasks)) {
      if (normalizePartId(rawKey, kind) === canonicalLimbId) {
        return mask;
      }
    }
    return undefined;
  };

  for (const rule of spec.intendedOverlaps) {
    const [r0, r1] = rule.parts;
    const matchesPair = (a === r0 && b === r1) || (a === r1 && b === r0);
    if (!matchesPair) continue;
    if (rule.maskKey === "always") return true;
    if (rule.maskKey === "neckUnder") {
      return Boolean(intentional?.neckUnderMask?.[pixelIndex]);
    }
    if (rule.maskKey === "leftLimbCap") {
      return Boolean(findCapMask(leftId)?.[pixelIndex]);
    }
    if (rule.maskKey === "rightLimbCap") {
      return Boolean(findCapMask(rightId)?.[pixelIndex]);
    }
  }
  return false;
}
