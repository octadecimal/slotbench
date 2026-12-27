import type { Clip, MotionDocument, Movement, Rig } from "@slotbench/motion";
import type { Point } from "@slotbench/scene";

export type SubjectKind = "symbol" | "character" | "prop" | "background";
export type SubjectSource = "trial" | "comfyui" | "drawn-in-code";

export type MarkedJoint = {
  id: string;
  name: string;
  parentId?: string;
  joint: Point;
  tip?: Point;
};

export type BoundingBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SubjectDef = {
  id: string;
  name: string;
  kind: SubjectKind;
  source: SubjectSource;
  sourceDetail: string;
  imageRelPath: string;
  partImageRelPaths?: readonly { id: string; relPath: string }[];
  bbox: BoundingBox;
  markedJoints: readonly MarkedJoint[];
  rig: Rig;
};

export type FixedCase = {
  id: string;
  subjectId: string;
  requestIndex: 1 | 2 | 3;
  request: string;
};

export type ChangeCheck =
  | { kind: "length-gt"; value: number }
  | { kind: "length-lt"; value: number }
  | { kind: "hold-gt"; value: number }
  | { kind: "hold-lt"; value: number }
  | { kind: "strength-gt"; value: number }
  | { kind: "strength-lt"; value: number }
  | { kind: "easing-eq"; value: Movement["easing"] }
  | { kind: "has-loop"; value: boolean }
  | { kind: "loop-span-lt"; value: number }
  | { kind: "bone-angle-abs-gt"; boneId: string; value: number }
  | { kind: "whole-y-min-lt"; value: number }
  | { kind: "whole-scale-max-gt"; value: number }
  | { kind: "effect-gravity-lt"; value: number }
  | { kind: "effect-gravity-gt"; value: number }
  | { kind: "effect-burst-count-gt"; value: number }
  | { kind: "effect-stream-rate-gt"; value: number }
  | { kind: "effect-sheen-period-lt"; value: number }
  | { kind: "effect-sheen-color-eq"; value: number }
  | { kind: "effect-glow-radius-gt"; value: number }
  | { kind: "effect-glow-opacity-lt"; value: number };

export type ChangeRequest = {
  id: string;
  kind: "movement" | "effect";
  subjectId?: string;
  targetClipId: string;
  request: string;
  baseDocument: MotionDocument;
  checks: readonly ChangeCheck[];
  unchangedFields: readonly string[];
};

export type PicturePair = {
  id: string;
  source: "trial-redraw" | "made-up";
  subjectName: string;
  beforeRelPath: string;
  afterRelPath: string;
  listedChanges: readonly string[];
};

export type GenerationWay = "direct" | "moves";

export type CaseRecord = {
  taskId: string;
  taskKind: "generate" | "change" | "joints" | "pair-diff";
  modelId: string;
  modelFileHash: string;
  way?: GenerationWay | undefined;
  versionIndex?: number | undefined;
  seed: number;
  timestamp: string;
  prompt: string;
  rawResponse: string;
  repairedResponse?: string | undefined;
  repairCount: number;
  elapsedMs: number;
  coldStartMs?: number | undefined;
  valid: boolean;
  error?: string | undefined;
  parsedClip?: Clip | undefined;
};
