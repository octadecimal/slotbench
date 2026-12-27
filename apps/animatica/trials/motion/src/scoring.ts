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
import type {
  BoundingBox,
  ChangeCheck,
  ChangeRequest,
  GenerationWay,
  MarkedJoint,
  PicturePair,
} from "./types.js";

export type ClipValidationResult = {
  valid: boolean;
  repairCount: number;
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
      at: Math.max(0, Math.min(1, k.at)),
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
    candidateClip = compileMoveSelection(sel.data, rig, clipId, clipName);
  } else {
    if (!isRecord(parsed)) {
      return { valid: false, repairCount, error: "Expected JSON object" };
    }
    const baseObj: Record<string, unknown> = {
      ...parsed,
      kind: "movement",
      id: clipId,
      name: clipName,
      target: rig.target,
    };
    const docAttempt: MotionDocument = {
      schemaVersion: 1,
      rigs: [rig],
      // Validate through readMotion rather than casting
      clips: [],
    };
    try {
      const validated = readMotion({ ...docAttempt, clips: [baseObj] });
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

    if (repairCount >= 1) {
      return {
        valid: false,
        repairCount,
        error: "Failed validation after 1 automatic repair",
      };
    }
    repairCount = 1;

    // One automatic repair: clamp strength/length/hold and normalize keyframe times
    const repairedObj: Record<string, unknown> = { ...baseObj };
    if (typeof repairedObj["strength"] === "number") {
      repairedObj["strength"] = Math.max(
        0,
        Math.min(2, repairedObj["strength"]),
      );
    }
    if (typeof repairedObj["length"] === "number") {
      repairedObj["length"] = Math.max(100, repairedObj["length"]);
    }
    if (typeof repairedObj["hold"] === "number") {
      repairedObj["hold"] = Math.max(0, repairedObj["hold"]);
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
          error: prob[0]?.message ?? "Invalid movement",
        };
      }
      candidateClip = validated.clips[0];
    } catch (err) {
      return {
        valid: false,
        repairCount,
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
  textures?: ReadonlyMap<string, FrameBuffer>,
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

function checkCondition(clip: Clip, check: ChangeCheck): boolean {
  if (clip.kind === "movement") {
    switch (check.kind) {
      case "length-gt":
        return clip.length > check.value;
      case "length-lt":
        return clip.length < check.value;
      case "hold-gt":
        return clip.hold > check.value;
      case "hold-lt":
        return clip.hold < check.value;
      case "strength-gt":
        return clip.strength > check.value;
      case "strength-lt":
        return clip.strength < check.value;
      case "easing-eq":
        return clip.easing === check.value;
      case "has-loop":
        return Boolean(clip.loop) === check.value;
      case "loop-span-lt":
        return Boolean(
          clip.loop && clip.loop.end - clip.loop.start < check.value,
        );
      case "bone-angle-abs-gt": {
        const track = clip.bones.find((b) => b.boneId === check.boneId);
        return Boolean(
          track?.keys.some((k) => Math.abs(k.pose[2]) > check.value),
        );
      }
      case "whole-y-min-lt":
        return Boolean(clip.whole?.some((k) => k.pose[1] < check.value));
      case "whole-scale-max-gt":
        return Boolean(
          clip.whole?.some(
            (k) => k.pose[3] > check.value || k.pose[4] > check.value,
          ),
        );
      default:
        return false;
    }
  }
  if (clip.kind === "effect") {
    const r = clip.recipe;
    switch (check.kind) {
      case "effect-gravity-lt":
        return r.kind === "particles" && r.gravity < check.value;
      case "effect-gravity-gt":
        return r.kind === "particles" && r.gravity > check.value;
      case "effect-burst-count-gt":
        return (
          r.kind === "particles" &&
          r.emission.kind === "burst" &&
          r.emission.count > check.value
        );
      case "effect-stream-rate-gt":
        return (
          r.kind === "particles" &&
          r.emission.kind === "stream" &&
          r.emission.rate > check.value
        );
      case "effect-sheen-period-lt":
        return r.kind === "sheen" && r.period < check.value;
      case "effect-sheen-color-eq":
        return r.kind === "sheen" && r.color === check.value;
      case "effect-glow-radius-gt":
        return r.kind === "glow" && r.radius > check.value;
      case "effect-glow-opacity-lt":
        return r.kind === "glow" && r.opacity < check.value;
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
  for (const field of req.unchangedFields) {
    const beforeVal = getField(origTarget, field);
    const afterVal = getField(nextTarget, field);
    if (!deepEqual(beforeVal, afterVal)) {
      failedChecks.push(`Unchanged field "${field}" was modified`);
    }
  }

  for (const check of req.checks) {
    if (!checkCondition(nextTarget, check)) {
      failedChecks.push(`Failed check: ${check.kind}`);
    }
  }

  return {
    passed: !changedOtherClip && failedChecks.length === 0,
    changedOtherClip,
    failedChecks,
  };
}

function getField(clip: Clip, field: string): unknown {
  for (const [k, v] of Object.entries(clip)) {
    if (k === field) return v;
  }
  if (clip.kind === "effect") {
    for (const [k, v] of Object.entries(clip.recipe)) {
      if (k === field) return v;
    }
  }
  return undefined;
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
} {
  const height = Math.max(1, bbox.height);
  const perBone: Record<string, number> = {};
  let modelSum = 0;
  let baseSum = 0;

  for (const m of marked) {
    const pred = predicted.find((p) => p.name === m.name);
    const modelDist = pred
      ? Math.hypot(pred.x - m.joint.x, pred.y - m.joint.y) / height
      : 1;
    perBone[m.name] = modelDist;
    modelSum += modelDist;

    const base = baseline.find((b) => b.name === m.name);
    const baseDist = base
      ? Math.hypot(base.joint.x - m.joint.x, base.joint.y - m.joint.y) / height
      : 1;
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

export function scorePicturePair(
  pair: PicturePair,
  predictedChanges: readonly string[],
): { recall: number; falseChanges: number; passed: boolean } {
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

  let falseChanges = 0;
  for (let i = 0; i < predictedChanges.length; i++) {
    if (!matchedPreds.has(i)) {
      const matchesAny = pair.listedChanges.some(
        (t) => similarity(t, predictedChanges[i]!) >= 0.45,
      );
      if (!matchesAny) falseChanges++;
    }
  }

  const recall =
    pair.listedChanges.length > 0
      ? matchedTruth / pair.listedChanges.length
      : 1;
  return {
    recall,
    falseChanges,
    passed: recall >= 0.8 && falseChanges <= 1,
  };
}
