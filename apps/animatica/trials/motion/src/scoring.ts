import {
  problems,
  readMotion,
  type Clip,
  type MotionDocument,
  type Movement,
  type Pose,
  type Rig,
} from "@slotbench/motion";
import { compileMoveSelection, MoveSelectionSchema } from "./moves.js";
import { clipsDifferVisibly, type FrameBuffer } from "./rasterizer.js";
import {
  MOVEMENT_RANGES,
  type BoundingBox,
  type ChangeCheck,
  type ChangeRequest,
  type GenerationWay,
  type MarkedJoint,
  type PairJudgment,
  type PicturePair,
} from "./types.js";

export type ClipValidationResult = {
  valid: boolean;
  repairCount: number;
  rawOutOfRange?: readonly string[];
  clip?: Clip;
  repairedJson?: string;
  error?: string;
};

function extractJsonCandidate(raw: string): {
  text: string;
  repaired: boolean;
} {
  const trimmed = raw.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  if (fence?.[1]) {
    return { text: fence[1].trim(), repaired: true };
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace > 0 && lastBrace > firstBrace) {
    return { text: trimmed.slice(firstBrace, lastBrace + 1), repaired: true };
  }
  return { text: trimmed, repaired: false };
}

function repairKeys(
  keys: { at: number; pose: Pose }[],
): { at: number; pose: Pose }[] {
  const clamped = keys
    .map((k) => ({
      at: Math.max(
        MOVEMENT_RANGES.atMin,
        Math.min(MOVEMENT_RANGES.atMax, k.at),
      ),
      pose: k.pose,
    }))
    .sort((a, b) => a.at - b.at);
  const deduped: { at: number; pose: Pose }[] = [];
  for (const item of clamped) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.at - item.at) < 1e-6) continue;
    deduped.push(item);
  }
  return deduped;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateAndRepairClip(
  rawResponse: string,
  rig: Rig,
  clipId: string,
  clipName: string,
  way: GenerationWay,
): ClipValidationResult {
  const extracted = extractJsonCandidate(rawResponse);
  let repairCount = extracted.repaired ? 1 : 0;

  let parsed: unknown;
  try {
    parsed = JSON.parse(extracted.text);
  } catch (err) {
    return {
      valid: false,
      repairCount,
      error: err instanceof Error ? err.message : "Invalid JSON",
    };
  }

  let candidateClip: Movement;
  if (way === "moves") {
    const sel = MoveSelectionSchema.safeParse(parsed);
    if (!sel.success) {
      return { valid: false, repairCount, error: sel.error.message };
    }
    try {
      candidateClip = compileMoveSelection(sel.data, rig, clipId, clipName);
    } catch (err) {
      return {
        valid: false,
        repairCount,
        error: err instanceof Error ? err.message : "Move compilation failed",
      };
    }
  } else {
    if (!isRecord(parsed)) {
      return { valid: false, repairCount, error: "Expected JSON object" };
    }
    const rawOutOfRange: string[] = [];
    if (
      typeof parsed["length"] === "number" &&
      (parsed["length"] < MOVEMENT_RANGES.lengthMin ||
        parsed["length"] > MOVEMENT_RANGES.lengthMax)
    ) {
      rawOutOfRange.push(`length=${parsed["length"]}`);
    }
    if (
      typeof parsed["hold"] === "number" &&
      (parsed["hold"] < MOVEMENT_RANGES.holdMin ||
        parsed["hold"] > MOVEMENT_RANGES.holdMax)
    ) {
      rawOutOfRange.push(`hold=${parsed["hold"]}`);
    }
    if (
      typeof parsed["strength"] === "number" &&
      (parsed["strength"] < MOVEMENT_RANGES.strengthMin ||
        parsed["strength"] > MOVEMENT_RANGES.strengthMax)
    ) {
      rawOutOfRange.push(`strength=${parsed["strength"]}`);
    }
    if (Array.isArray(parsed["whole"])) {
      for (const k of parsed["whole"]) {
        if (
          isRecord(k) &&
          typeof k["at"] === "number" &&
          (k["at"] < MOVEMENT_RANGES.atMin || k["at"] > MOVEMENT_RANGES.atMax)
        ) {
          rawOutOfRange.push(`whole.at=${k["at"]}`);
        }
      }
    }
    if (Array.isArray(parsed["bones"])) {
      for (const b of parsed["bones"]) {
        if (!isRecord(b) || !Array.isArray(b["keys"])) continue;
        const boneId =
          typeof b["boneId"] === "string" ? b["boneId"] : "unknown";
        for (const k of b["keys"]) {
          if (
            isRecord(k) &&
            typeof k["at"] === "number" &&
            (k["at"] < MOVEMENT_RANGES.atMin || k["at"] > MOVEMENT_RANGES.atMax)
          ) {
            rawOutOfRange.push(`bone:${boneId}.at=${k["at"]}`);
          }
        }
      }
    }

    const { loop: rawLoop, ...restParsed } = parsed;
    const baseObj: Record<string, unknown> = {
      ...restParsed,
      ...(rawLoop !== null && rawLoop !== undefined ? { loop: rawLoop } : {}),
      kind: "movement",
      id: clipId,
      name: clipName,
      target: rig.target,
    };
    if (rawOutOfRange.length === 0) {
      try {
        const validated = readMotion({
          schemaVersion: 1,
          rigs: [rig],
          clips: [baseObj],
        });
        const prob = problems(validated);
        if (prob.length === 0 && validated.clips[0]?.kind === "movement") {
          return {
            valid: true,
            repairCount,
            clip: validated.clips[0],
            ...(repairCount > 0
              ? { repairedJson: JSON.stringify(validated.clips[0]) }
              : {}),
          };
        }
      } catch {
        // Fall through to single automatic repair if not already used
      }
    }

    if (repairCount >= 1) {
      return {
        valid: false,
        repairCount,
        ...(rawOutOfRange.length > 0 ? { rawOutOfRange } : {}),
        error: "Failed validation after 1 automatic repair",
      };
    }
    repairCount = 1;

    const repairedObj: Record<string, unknown> = { ...baseObj };
    if (typeof repairedObj["strength"] === "number") {
      repairedObj["strength"] = Math.max(
        MOVEMENT_RANGES.strengthMin,
        Math.min(MOVEMENT_RANGES.strengthMax, repairedObj["strength"]),
      );
    }
    if (typeof repairedObj["length"] === "number") {
      repairedObj["length"] = Math.max(
        MOVEMENT_RANGES.lengthMin,
        Math.min(MOVEMENT_RANGES.lengthMax, repairedObj["length"]),
      );
    }
    if (typeof repairedObj["hold"] === "number") {
      repairedObj["hold"] = Math.max(
        MOVEMENT_RANGES.holdMin,
        Math.min(MOVEMENT_RANGES.holdMax, repairedObj["hold"]),
      );
    }
    if (Array.isArray(repairedObj["whole"])) {
      const rawWhole = repairedObj["whole"].filter(
        (k): k is { at: number; pose: Pose } =>
          isRecord(k) &&
          typeof k["at"] === "number" &&
          Array.isArray(k["pose"]) &&
          k["pose"].length === 5,
      );
      if (rawWhole.length > 0) repairedObj["whole"] = repairKeys(rawWhole);
    }
    if (Array.isArray(repairedObj["bones"])) {
      repairedObj["bones"] = repairedObj["bones"].map((b: unknown): unknown => {
        if (!isRecord(b) || !Array.isArray(b["keys"])) return b;
        const rawKeys = b["keys"].filter(
          (k): k is { at: number; pose: Pose } =>
            isRecord(k) &&
            typeof k["at"] === "number" &&
            Array.isArray(k["pose"]) &&
            k["pose"].length === 5,
        );
        return { ...b, keys: repairKeys(rawKeys) };
      });
    }
    try {
      const validated = readMotion({
        schemaVersion: 1,
        rigs: [rig],
        clips: [repairedObj],
      });
      const prob = problems(validated);
      if (prob.length > 0 || validated.clips[0]?.kind !== "movement") {
        return {
          valid: false,
          repairCount,
          ...(rawOutOfRange.length > 0 ? { rawOutOfRange } : {}),
          error: prob[0]?.message ?? "Invalid movement",
        };
      }
      return {
        valid: true,
        repairCount,
        ...(rawOutOfRange.length > 0 ? { rawOutOfRange } : {}),
        clip: validated.clips[0],
        repairedJson: JSON.stringify(validated.clips[0]),
      };
    } catch (err) {
      return {
        valid: false,
        repairCount,
        ...(rawOutOfRange.length > 0 ? { rawOutOfRange } : {}),
        error: err instanceof Error ? err.message : "Validation failed",
      };
    }
  }

  const doc = readMotion({
    schemaVersion: 1,
    rigs: [rig],
    clips: [candidateClip],
  });
  const prob = problems(doc);
  if (prob.length > 0) {
    return {
      valid: false,
      repairCount,
      error: prob[0]?.message ?? "Motion problems",
    };
  }
  return {
    valid: true,
    repairCount,
    clip: candidateClip,
    ...(repairCount > 0 ? { repairedJson: JSON.stringify(candidateClip) } : {}),
  };
}

export function scoreFourVersionsDifferVisibly(
  rig: Rig,
  clips: readonly Movement[],
  textures: ReadonlyMap<string, FrameBuffer>,
): boolean {
  if (clips.length < 4) return false;
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      if (!clipsDifferVisibly(rig, clips[i]!, clips[j]!, textures)) {
        return false;
      }
    }
  }
  return true;
}

function inRange(val: number, min: number, max: number): boolean {
  return val >= min && val <= max;
}

function isGoldColor(rgb: number): boolean {
  const r = (rgb >>> 16) & 0xff;
  const g = (rgb >>> 8) & 0xff;
  const b = rgb & 0xff;
  return r >= 200 && g >= 150 && g <= 235 && b <= 120;
}

function checkCondition(
  origClip: Clip,
  nextClip: Clip,
  check: ChangeCheck,
): boolean {
  if (nextClip.kind === "movement" && origClip.kind === "movement") {
    switch (check.kind) {
      case "length-between":
        return inRange(nextClip.length, check.min, check.max);
      case "hold-between":
        return inRange(nextClip.hold, check.min, check.max);
      case "strength-between":
        return inRange(nextClip.strength, check.min, check.max);
      case "easing-eq":
        return nextClip.easing === check.value;
      case "has-loop":
        return Boolean(nextClip.loop) === check.value;
      case "loop-span-between":
        return Boolean(
          nextClip.loop &&
          inRange(
            nextClip.loop.end - nextClip.loop.start,
            check.min,
            check.max,
          ),
        );
      case "bone-angle-abs-between": {
        const track = nextClip.bones.find((b) => b.boneId === check.boneId);
        if (!track) return false;
        const maxAbs = Math.max(...track.keys.map((k) => Math.abs(k.pose[2])));
        return inRange(maxAbs, check.min, check.max);
      }
      case "bone-unchanged": {
        const origTrack = origClip.bones.find((b) => b.boneId === check.boneId);
        const nextTrack = nextClip.bones.find((b) => b.boneId === check.boneId);
        return deepEqual(origTrack, nextTrack);
      }
      case "whole-y-min-between": {
        if (!nextClip.whole) return false;
        const minY = Math.min(...nextClip.whole.map((k) => k.pose[1]));
        return inRange(minY, check.min, check.max);
      }
      case "whole-scale-max-between": {
        if (!nextClip.whole) return false;
        const maxScale = Math.max(
          ...nextClip.whole.flatMap((k) => [k.pose[3], k.pose[4]]),
        );
        return inRange(maxScale, check.min, check.max);
      }
      default:
        return false;
    }
  }
  if (nextClip.kind === "effect" && origClip.kind === "effect") {
    const r = nextClip.recipe;
    switch (check.kind) {
      case "effect-gravity-between":
        return (
          r.kind === "particles" && inRange(r.gravity, check.min, check.max)
        );
      case "effect-burst-count-between":
        return (
          r.kind === "particles" &&
          r.emission.kind === "burst" &&
          inRange(r.emission.count, check.min, check.max)
        );
      case "effect-stream-rate-between":
        return (
          r.kind === "particles" &&
          r.emission.kind === "stream" &&
          inRange(r.emission.rate, check.min, check.max)
        );
      case "effect-sheen-period-between":
        return r.kind === "sheen" && inRange(r.period, check.min, check.max);
      case "effect-sheen-color-gold":
        return r.kind === "sheen" && isGoldColor(r.color);
      case "effect-glow-radius-between":
        return r.kind === "glow" && inRange(r.radius, check.min, check.max);
      case "effect-glow-opacity-between":
        return r.kind === "glow" && inRange(r.opacity, check.min, check.max);
      default:
        return false;
    }
  }
  return false;
}

function getProp(obj: object, key: string): unknown {
  for (const [k, v] of Object.entries(obj)) {
    if (k === key) return v;
  }
  return undefined;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const keysA = Object.keys(a).filter((k) => getProp(a, k) !== undefined);
    const keysB = Object.keys(b).filter((k) => getProp(b, k) !== undefined);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => deepEqual(getProp(a, k), getProp(b, k)));
  }
  return false;
}

const MOVEMENT_FIELDS = [
  "kind",
  "id",
  "name",
  "target",
  "length",
  "strength",
  "hold",
  "easing",
  "loop",
  "whole",
  "bones",
] as const;

export function scoreChangeRequest(
  req: ChangeRequest,
  updatedDocument: MotionDocument,
): { passed: boolean; changedOtherClip: boolean; failedChecks: string[] } {
  const prob = problems(updatedDocument);
  if (prob.length > 0) {
    return {
      passed: false,
      changedOtherClip: false,
      failedChecks: [prob[0]!.message],
    };
  }

  let changedOtherClip = false;
  for (const orig of req.baseDocument.clips) {
    if (orig.id === req.targetClipId) continue;
    const after = updatedDocument.clips.find((c) => c.id === orig.id);
    if (!after || !deepEqual(orig, after)) {
      changedOtherClip = true;
    }
  }
  if (updatedDocument.clips.length !== req.baseDocument.clips.length) {
    changedOtherClip = true;
  }

  const origTarget = req.baseDocument.clips.find(
    (c) => c.id === req.targetClipId,
  );
  const nextTarget = updatedDocument.clips.find(
    (c) => c.id === req.targetClipId,
  );
  if (!origTarget || !nextTarget || origTarget.kind !== nextTarget.kind) {
    return {
      passed: false,
      changedOtherClip,
      failedChecks: ["Target clip missing or kind changed"],
    };
  }

  const failedChecks: string[] = [];
  const allowed = new Set(req.allowedFields);

  if (origTarget.kind === "movement" && nextTarget.kind === "movement") {
    for (const field of MOVEMENT_FIELDS) {
      if (allowed.has(field)) continue;
      if (!deepEqual(getProp(origTarget, field), getProp(nextTarget, field))) {
        failedChecks.push(`Disallowed field "${field}" was modified`);
      }
    }
  } else if (origTarget.kind === "effect" && nextTarget.kind === "effect") {
    for (const field of ["kind", "id", "name", "place", "length"] as const) {
      if (allowed.has(field)) continue;
      if (!deepEqual(getProp(origTarget, field), getProp(nextTarget, field))) {
        failedChecks.push(`Disallowed field "${field}" was modified`);
      }
    }
    if (origTarget.recipe.kind !== nextTarget.recipe.kind) {
      failedChecks.push("Effect recipe kind changed");
    } else {
      const recipeKeys = new Set([
        ...Object.keys(origTarget.recipe),
        ...Object.keys(nextTarget.recipe),
      ]);
      for (const rk of recipeKeys) {
        if (allowed.has(`recipe.${rk}`)) continue;
        if (
          !deepEqual(
            getProp(origTarget.recipe, rk),
            getProp(nextTarget.recipe, rk),
          )
        ) {
          failedChecks.push(`Disallowed field "recipe.${rk}" was modified`);
        }
      }
    }
  }

  for (const check of req.checks) {
    if (!checkCondition(origTarget, nextTarget, check)) {
      failedChecks.push(`Failed check: ${check.kind}`);
    }
  }

  return {
    passed: !changedOtherClip && failedChecks.length === 0,
    changedOtherClip,
    failedChecks,
  };
}

export function scaleJointsFrom1000ToPixels(
  joints: readonly { name: string; x: number; y: number }[],
  width = 768,
  height = 768,
): { name: string; x: number; y: number }[] {
  return joints.map((j) => ({
    name: j.name,
    x: (j.x / 1000) * width,
    y: (j.y / 1000) * height,
  }));
}

export function scoreJoints(
  marked: readonly MarkedJoint[],
  predicted: readonly { name: string; x: number; y: number }[],
  baseline: readonly { name: string; joint: { x: number; y: number } }[],
  bbox: BoundingBox,
): {
  modelMeanNorm: number;
  baselineMeanNorm: number;
  beatsBaseline: boolean;
  perBone: Record<string, number>;
  baselinePerBone: Record<string, number>;
} {
  const height = Math.max(1, bbox.height);
  const perBone: Record<string, number> = {};
  const baselinePerBone: Record<string, number> = {};
  let modelSum = 0;
  let baseSum = 0;

  for (const m of marked) {
    const pred = predicted.find((p) => p.name === m.name);
    const modelDist = pred
      ? Math.hypot(pred.x - m.joint.x, pred.y - m.joint.y) / height
      : 1;
    perBone[m.name] = modelDist;
    modelSum += modelDist;

    // Rule: baseline error for a marked joint is the distance to its nearest baseline joint.
    const baseDist = baseline.length
      ? Math.min(
          ...baseline.map(
            (b) =>
              Math.hypot(b.joint.x - m.joint.x, b.joint.y - m.joint.y) / height,
          ),
        )
      : 1;
    baselinePerBone[m.name] = baseDist;
    baseSum += baseDist;
  }

  const count = Math.max(1, marked.length);
  const modelMeanNorm = modelSum / count;
  const baselineMeanNorm = baseSum / count;
  return {
    modelMeanNorm,
    baselineMeanNorm,
    beatsBaseline: modelMeanNorm < baselineMeanNorm,
    perBone,
    baselinePerBone,
  };
}

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "to",
  "from",
  "of",
  "in",
  "on",
  "at",
  "with",
  "is",
  "are",
  "was",
  "were",
  "both",
  "slightly",
]);

function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOPWORDS.has(w)),
  );
}

function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter++;
  return inter / Math.min(ta.size, tb.size);
}

/** Word-overlap hint only; official picture-pair scoring uses blind human judgment (`scorePicturePairsTotal`). */
export function scorePicturePairHint(
  pair: PicturePair,
  predictedChanges: readonly string[],
): { hintRecall: number; hintUnmatched: number } {
  let matchedTruth = 0;
  const matchedPreds = new Set<number>();
  for (const truth of pair.listedChanges) {
    let bestIdx = -1;
    let bestSim = 0;
    for (let i = 0; i < predictedChanges.length; i++) {
      const sim = similarity(truth, predictedChanges[i]!);
      if (sim > bestSim) {
        bestSim = sim;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestSim >= 0.45) {
      matchedTruth++;
      matchedPreds.add(bestIdx);
    }
  }
  const hintRecall =
    pair.listedChanges.length > 0
      ? matchedTruth / pair.listedChanges.length
      : 1;
  return {
    hintRecall,
    hintUnmatched: predictedChanges.length - matchedPreds.size,
  };
}

export function requestWantsLoop(request: string): boolean {
  if (/\bno\s+loop\b/i.test(request)) return false;
  return /\bloop(?:ing)?\b/i.test(request);
}

export function extractCompactJson(raw: string): string | null {
  const { text } = extractJsonCandidate(raw);
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return null;
  }
}

export function scorePicturePairsTotal(
  pairs: readonly PicturePair[],
  judgments: readonly PairJudgment[],
): {
  totalListed: number;
  rightListed: number;
  rightUnlisted: number;
  maxFalsePerPair: number;
  recall: number;
  passed: boolean;
} {
  const totalListed = pairs.reduce((s, p) => s + p.listedChanges.length, 0);
  const byPairId = new Map<string, PairJudgment>();
  const knownIds = new Set(pairs.map((p) => p.id));
  for (const j of judgments) {
    if (!knownIds.has(j.pairId)) {
      throw new Error(`Unknown pairId in blind judgments: ${j.pairId}`);
    }
    if (byPairId.has(j.pairId)) {
      throw new Error(`Repeated blind judgment for pair ${j.pairId}`);
    }
    byPairId.set(j.pairId, j);
  }

  let rightListed = 0;
  let rightUnlisted = 0;
  let maxFalsePerPair = 0;

  for (const pair of pairs) {
    const j = byPairId.get(pair.id);
    if (!j) {
      throw new Error(`Missing blind judgment for pair ${pair.id}`);
    }
    const covered = new Set<number>();
    let falseInPair = 0;
    for (const st of j.statements) {
      if (st.verdict === "right-listed") {
        if (st.covers.length === 0) {
          throw new Error(
            `Pair ${pair.id} right-listed statement must have non-empty covers`,
          );
        }
        for (const idx of st.covers) {
          if (
            !Number.isInteger(idx) ||
            idx < 1 ||
            idx > pair.listedChanges.length
          ) {
            throw new Error(
              `Pair ${pair.id} cover index ${idx} out of range 1..${pair.listedChanges.length}`,
            );
          }
          covered.add(idx);
        }
      } else {
        if (st.covers.length > 0) {
          throw new Error(
            `Pair ${pair.id} ${st.verdict} statement must have empty covers`,
          );
        }
        if (st.verdict === "right-unlisted") rightUnlisted++;
        else falseInPair++;
      }
    }
    rightListed += covered.size;
    maxFalsePerPair = Math.max(maxFalsePerPair, falseInPair);
  }

  const recall = totalListed > 0 ? rightListed / totalListed : 1;
  return {
    totalListed,
    rightListed,
    rightUnlisted,
    maxFalsePerPair,
    recall,
    passed: recall >= 0.8 && maxFalsePerPair <= 1,
  };
}
