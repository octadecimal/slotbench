import type { Clip, MotionDocument, Movement, Rig } from "@slotbench/motion";
import type { Point } from "@slotbench/scene";

export const MOVEMENT_RANGES = {
  lengthMin: 300,
  lengthMax: 10000,
  holdMin: 0,
  holdMax: 3000,
  strengthMin: 0.1,
  strengthMax: 2,
  atMin: 0,
  atMax: 1,
} as const;

export type SubjectKind = "symbol" | "character" | "prop" | "background";
export type SubjectSource = "trial" | "comfyui" | "drawn-in-code";

export type MarkedJoint = {
  id: string;
  name: string;
  description: string;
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
  | { kind: "length-between"; min: number; max: number }
  | { kind: "hold-between"; min: number; max: number }
  | { kind: "strength-between"; min: number; max: number }
  | { kind: "easing-eq"; value: Movement["easing"] }
  | { kind: "has-loop"; value: boolean }
  | { kind: "loop-span-between"; min: number; max: number }
  | { kind: "bone-angle-abs-between"; boneId: string; min: number; max: number }
  | { kind: "bone-unchanged"; boneId: string }
  | { kind: "whole-y-min-between"; min: number; max: number }
  | { kind: "whole-scale-max-between"; min: number; max: number }
  | { kind: "effect-gravity-between"; min: number; max: number }
  | { kind: "effect-burst-count-between"; min: number; max: number }
  | { kind: "effect-stream-rate-between"; min: number; max: number }
  | { kind: "effect-sheen-period-between"; min: number; max: number }
  | { kind: "effect-sheen-color-gold" }
  | { kind: "effect-glow-radius-between"; min: number; max: number }
  | { kind: "effect-glow-opacity-between"; min: number; max: number };

export type ChangeRequest = {
  id: string;
  kind: "movement" | "effect";
  subjectId?: string;
  targetClipId: string;
  request: string;
  baseDocument: MotionDocument;
  checks: readonly ChangeCheck[];
  allowedFields: readonly string[];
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

export type PairStatementJudgment = "right-listed" | "right-unlisted" | "false";

export type PairJudgment = {
  pairId: string;
  statements: readonly {
    text: string;
    verdict: PairStatementJudgment;
    reason: string;
    covers: readonly number[];
  }[];
};

export type ModelSettings = {
  temperature: number;
  maxTokens: number;
  ctxSize: number;
  thinking: boolean;
  gpuLayers: number | "all";
  parallel?: number | undefined;
  imageMinTokens?: number | undefined;
  cpuMoe?: boolean | undefined;
  nCpuMoe?: number | undefined;
  extraArgs?: readonly string[] | undefined;
  serverArgs?: readonly string[] | undefined;
};

export type CaseRecord = {
  freezeHash: string;
  taskId: string;
  taskKind: "generate" | "change" | "joints" | "pair-diff";
  modelId: string;
  modelFileHash: string;
  modelFileHashes?: readonly { path: string; sha256: string }[] | undefined;
  modelSettings: ModelSettings;
  way?: GenerationWay | undefined;
  caseId?: string | undefined;
  versionIndex?: number | undefined;
  batchSize?: number | undefined;
  seed: number;
  timestamp: string;
  prompt: string;
  imageHashes?: readonly { path: string; sha256: string }[] | undefined;
  rawResponse: string;
  repairedResponse?: string | undefined;
  repairCount: number;
  rawOutOfRange?: readonly string[] | undefined;
  still?: boolean | undefined;
  restMaxFloor?: number | undefined;
  convertedJoints?:
    readonly { name: string; x: number; y: number }[] | undefined;
  elapsedMs: number;
  batchWarmMs?: number | undefined;
  batchColdMs?: number | undefined;
  valid: boolean;
  error?: string | undefined;
  parsedClip?: Clip | undefined;
};
