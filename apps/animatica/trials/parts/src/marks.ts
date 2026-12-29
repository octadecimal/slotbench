import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { writeBytesAtomic } from "./card-turn.js";
import {
  CHARACTER_KINDS,
  getRequiredHandMarkJoints,
  getRequiredHandMarkParts,
  normalizeJointId,
  normalizePartId,
  type CharacterKind,
} from "./kinds.js";
import { SEAM_BAND_PX } from "./measurements.js";

const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const PointTupleSchema = z.tuple([
  z.number().finite().nonnegative(),
  z.number().finite().nonnegative(),
]);

const OutlinePointsSchema = z.array(PointTupleSchema).min(12).max(40);

export const AbsentItemSchema = z.enum(["tail", "prop"]);
export type AbsentItem = z.infer<typeof AbsentItemSchema>;

export const HandMarksAbsentEntrySchema = z
  .object({
    item: AbsentItemSchema,
    why: z.string().trim().min(3),
  })
  .strict();

export type HandMarksAbsentEntry = z.infer<typeof HandMarksAbsentEntrySchema>;

export const HandMarksPayloadSchema = z.object({
  characterId: z.string().min(1),
  mode: z.enum(["full", "joints-only"]),
  imageRelPath: z.string().min(1),
  imageSha256: z.string().regex(/^[0-9a-f]{64}$/),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  orderIndex: z.number().int().nonnegative(),
  markedAt: z.string().min(1),
  correctedOnce: z.boolean(),
  carryingArm: z.string().min(1).optional(),
  absent: z
    .array(HandMarksAbsentEntrySchema)
    .min(1)
    .refine(
      (list) => new Set(list.map((e) => e.item)).size === list.length,
      "absent list must not contain duplicate items",
    )
    .optional(),
  parts: z.record(z.string().min(1), OutlinePointsSchema).optional(),
  joints: z.record(z.string().min(1), PointTupleSchema),
});

export type HandMarksPayload = z.infer<typeof HandMarksPayloadSchema>;

export type PicturePresence = {
  hasTail: boolean;
  hasProp: boolean;
  absentTail: HandMarksAbsentEntry | null;
  absentProp: HandMarksAbsentEntry | null;
};

/**
 * Single source of truth answering "does this picture show a tail, a prop?"
 * from the character table (`hasTail`, `hasProp`) and the picture's verified marks (`absent`).
 */
export function getPicturePresence(
  table: { hasTail: boolean; hasProp: boolean },
  marks?: Pick<HandMarksPayload, "absent"> | null,
): PicturePresence {
  const absentList = marks?.absent ?? [];
  const absentTail = absentList.find((e) => e.item === "tail") ?? null;
  const absentProp = absentList.find((e) => e.item === "prop") ?? null;
  return {
    hasTail: table.hasTail && absentTail === null,
    hasProp: table.hasProp && absentProp === null,
    absentTail,
    absentProp,
  };
}

export const HandMarksFileSchema = HandMarksPayloadSchema.extend({
  marksSha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export type HandMarksFile = z.infer<typeof HandMarksFileSchema>;

export function computeMarksSha256(payload: HandMarksPayload): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function sealHandMarks(payload: HandMarksPayload): HandMarksFile {
  const parsed = HandMarksPayloadSchema.parse(payload);
  return {
    ...parsed,
    marksSha256: computeMarksSha256(parsed),
  };
}

export type HandMarksCheckOptions = {
  kind?: CharacterKind;
  requireTail?: boolean;
  requireProp?: boolean;
  baseDir?: string;
  maxSeamOverlapPx?: number;
  expectedCharacterId?: string;
  expectedMode?: "full" | "joints-only";
  expectedImageRelPath?: string;
  expectedNotBeforeIso?: string;
  expectedNotAfterIso?: string;
  nowMs?: number;
};

export type HandMarksCheckResult = {
  valid: boolean;
  errors: string[];
};

export type VerifiedMarksReadResult =
  | {
      valid: true;
      path: string;
      marks: HandMarksFile;
      errors: [];
    }
  | {
      valid: false;
      path: string;
      errors: string[];
    };

function polygonArea(pts: readonly (readonly [number, number])[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (!a || !b) continue;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) / 2;
}

function rasterizePolygonRect(
  points: readonly (readonly [number, number])[],
  width: number,
  height: number,
): Uint8Array {
  const mask = new Uint8Array(width * height);
  if (points.length < 3) return mask;

  let minY = height - 1;
  let maxY = 0;
  for (const [, y] of points) {
    minY = Math.max(0, Math.min(minY, Math.floor(y)));
    maxY = Math.min(height - 1, Math.max(maxY, Math.ceil(y)));
  }

  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if (!a || !b) continue;
      const [x1, y1] = a;
      const [x2, y2] = b;
      if ((y1 <= py && y2 > py) || (y2 <= py && y1 > py)) {
        const t = (py - y1) / (y2 - y1);
        xs.push(x1 + t * (x2 - x1));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.ceil((xs[k] ?? 0) - 0.5));
      const xEnd = Math.min(width - 1, Math.floor((xs[k + 1] ?? 0) - 0.5));
      for (let x = xStart; x <= xEnd; x++) {
        mask[y * width + x] = 1;
      }
    }
  }
  return mask;
}

/**
 * Chamfer distance (1, 1.414) to the nearest 0 of a binary mask over `width x height`.
 */
export function chamferDistance2D(
  mask: Uint8Array,
  width: number,
  height: number,
): Float32Array {
  const n = width * height;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    d[i] = mask[i] ? 1e9 : 0;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let v = d[i] ?? 0;
      if (v === 0) continue;
      if (x > 0) v = Math.min(v, (d[i - 1] ?? 0) + 1);
      if (y > 0) {
        v = Math.min(v, (d[i - width] ?? 0) + 1);
        if (x > 0) v = Math.min(v, (d[i - width - 1] ?? 0) + 1.414);
        if (x < width - 1) v = Math.min(v, (d[i - width + 1] ?? 0) + 1.414);
      }
      d[i] = v;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      let v = d[i] ?? 0;
      if (v === 0) continue;
      if (x < width - 1) v = Math.min(v, (d[i + 1] ?? 0) + 1);
      if (y < height - 1) {
        v = Math.min(v, (d[i + width] ?? 0) + 1);
        if (x < width - 1) v = Math.min(v, (d[i + width + 1] ?? 0) + 1.414);
        if (x > 0) v = Math.min(v, (d[i + width - 1] ?? 0) + 1.414);
      }
      d[i] = v;
    }
  }
  return d;
}

function normalizeRelPath(p: string): string {
  return p.replaceAll("\\", "/").replace(/^\.\//, "");
}

function isInsideBaseDir(baseDir: string, targetPath: string): boolean {
  const absBase = resolve(baseDir);
  const absTarget = resolve(targetPath);
  return absTarget === absBase || absTarget.startsWith(absBase + sep);
}

/**
 * Validate a parsed hand-marks object:
 * - Form (schema), seal (`marksSha256`), valid ISO timestamp (`markedAt`), optional time window
 * - Exact character, mode, and image path when expected values are given
 * - Referenced image existence, SHA-256, and dimensions when `baseDir` is given
 * - Required joints and parts from the single table of kinds
 * - Bounds, non-degenerate polygon outlines, and interior overlap depth (<= 12 px) using the uninverted own mask
 */
export async function checkHandMarks(
  raw: unknown,
  options: HandMarksCheckOptions = {},
): Promise<HandMarksCheckResult> {
  const parsed = HandMarksFileSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map(
        (iss) => `${iss.path.join(".")}: ${iss.message}`,
      ),
    };
  }
  const data = parsed.data;
  const errors: string[] = [];
  const kind = options.kind ?? "upright";

  const markedAtMs = Date.parse(data.markedAt);
  const nowMs = options.nowMs ?? Date.now();
  if (!ISO_TIMESTAMP_RE.test(data.markedAt) || Number.isNaN(markedAtMs)) {
    errors.push(`invalid markedAt timestamp: "${data.markedAt}"`);
  } else {
    if (markedAtMs > nowMs) {
      errors.push(
        `markedAt "${data.markedAt}" is in the future (now: "${new Date(nowMs).toISOString()}")`,
      );
    }
    if (options.expectedNotBeforeIso) {
      const notBeforeMs = Date.parse(options.expectedNotBeforeIso);
      if (!Number.isNaN(notBeforeMs) && markedAtMs < notBeforeMs) {
        errors.push(
          `markedAt "${data.markedAt}" precedes pose creation time "${options.expectedNotBeforeIso}"`,
        );
      }
    }
    if (options.expectedNotAfterIso) {
      const notAfterMs = Date.parse(options.expectedNotAfterIso);
      if (!Number.isNaN(notAfterMs) && markedAtMs >= notAfterMs) {
        errors.push(
          `markedAt "${data.markedAt}" is not older than method start time "${options.expectedNotAfterIso}"`,
        );
      }
    }
  }

  const { marksSha256, ...payload } = data;
  const expectedHash = computeMarksSha256(payload);
  if (marksSha256 !== expectedHash) {
    errors.push(
      `marksSha256 mismatch: got ${marksSha256}, expected ${expectedHash}`,
    );
  }

  if (
    options.expectedCharacterId !== undefined &&
    data.characterId !== options.expectedCharacterId
  ) {
    errors.push(
      `characterId mismatch: got "${data.characterId}", expected "${options.expectedCharacterId}"`,
    );
  }

  if (
    options.expectedMode !== undefined &&
    data.mode !== options.expectedMode
  ) {
    errors.push(
      `mode mismatch: got "${data.mode}", expected "${options.expectedMode}"`,
    );
  }

  if (
    options.expectedImageRelPath !== undefined &&
    normalizeRelPath(data.imageRelPath) !==
      normalizeRelPath(options.expectedImageRelPath)
  ) {
    errors.push(
      `imageRelPath mismatch: got "${data.imageRelPath}", expected "${options.expectedImageRelPath}"`,
    );
  }

  if (options.baseDir) {
    const imgPath = join(options.baseDir, data.imageRelPath);
    if (!isInsideBaseDir(options.baseDir, imgPath)) {
      errors.push(
        `referenced image escapes output directory: ${data.imageRelPath}`,
      );
    } else if (!existsSync(imgPath)) {
      errors.push(`referenced image does not exist: ${data.imageRelPath}`);
    } else {
      const actualHash = createHash("sha256")
        .update(readFileSync(imgPath))
        .digest("hex");
      if (actualHash !== data.imageSha256) {
        errors.push(
          `imageSha256 mismatch for ${data.imageRelPath}: got ${actualHash}, expected ${data.imageSha256}`,
        );
      }
      try {
        const meta = await sharp(imgPath).metadata();
        if (meta.width !== data.width || meta.height !== data.height) {
          errors.push(
            `image dimensions ${String(meta.width)}x${String(meta.height)} do not match marks ${String(data.width)}x${String(data.height)}`,
          );
        }
      } catch {
        errors.push(`unreadable image file: ${data.imageRelPath}`);
      }
    }
  }

  const tableHasTail = Boolean(options.requireTail);
  const tableHasProp = Boolean(options.requireProp);
  const presence = getPicturePresence(
    { hasTail: tableHasTail, hasProp: tableHasProp },
    data,
  );

  if (presence.absentTail && !tableHasTail) {
    errors.push(
      `absent "tail" is not allowed because this character has no tail`,
    );
  }
  if (presence.absentProp && !tableHasProp) {
    errors.push(
      `absent "prop" is not allowed because this picture has no prop`,
    );
  }

  const normalizedJointIds = new Set<string>();
  const seenJointAlias = new Map<string, string>();
  for (const [jId, [x, y]] of Object.entries(data.joints)) {
    const canonJoint = normalizeJointId(jId);
    const prevKey = seenJointAlias.get(canonJoint);
    if (prevKey !== undefined) {
      errors.push(
        `duplicate joint alias: "${prevKey}" and "${jId}" both map to "${canonJoint}"`,
      );
    } else {
      seenJointAlias.set(canonJoint, jId);
    }
    normalizedJointIds.add(canonJoint);
    if (x < 0 || x >= data.width || y < 0 || y >= data.height) {
      errors.push(
        `joint "${jId}" [${String(x)}, ${String(y)}] out of bounds ${String(data.width)}x${String(data.height)}`,
      );
    }
  }

  if (presence.absentTail && normalizedJointIds.has("tail-root")) {
    errors.push(
      `"tail" is listed in absent, so joint "tail-root" must not be marked`,
    );
  }

  // Point 11: Carrying arm for props MUST be explicitly recorded in marks.json (never guessed),
  // unless "prop" is listed in `absent` (in which case carryingArm must not be set).
  const [leftLimb, rightLimb] = CHARACTER_KINDS[kind].limbPair;
  if (presence.absentProp && data.carryingArm !== undefined) {
    errors.push(
      `"prop" is listed in absent, so carryingArm "${data.carryingArm}" must not be set`,
    );
  } else if (data.carryingArm !== undefined) {
    const canonCarry = normalizePartId(data.carryingArm, kind);
    if (canonCarry !== leftLimb && canonCarry !== rightLimb) {
      errors.push(
        `invalid carryingArm "${data.carryingArm}" for kind "${kind}": expected "${leftLimb}" or "${rightLimb}"`,
      );
    }
  } else if (data.mode === "full" && presence.hasProp) {
    errors.push(
      `missing required carryingArm for character with prop (expected "${leftLimb}" or "${rightLimb}")`,
    );
  }

  const reqJoints = getRequiredHandMarkJoints(kind, {
    requireTail: presence.hasTail,
  });
  for (const reqJoint of reqJoints) {
    if (!normalizedJointIds.has(reqJoint)) {
      errors.push(`missing required joint "${reqJoint}"`);
    }
  }

  if (data.mode === "full") {
    if (!data.parts) {
      errors.push(`mode "full" requires parts outlines`);
    } else {
      const normalizedPartMasks: Record<string, Uint8Array> = {};
      const seenCanonicalParts = new Set<string>();

      for (const [rawPartId, pts] of Object.entries(data.parts)) {
        const canonicalId = normalizePartId(rawPartId, kind);
        if (seenCanonicalParts.has(canonicalId)) {
          errors.push(
            `duplicate part outline for canonical part "${canonicalId}" ("${rawPartId}")`,
          );
          continue;
        }
        seenCanonicalParts.add(canonicalId);

        if (presence.absentTail && canonicalId === "tail") {
          errors.push(
            `"tail" is listed in absent, so part "tail" must not be marked`,
          );
        }
        if (presence.absentProp && canonicalId === "prop") {
          errors.push(
            `"prop" is listed in absent, so part "prop" must not be marked`,
          );
        }

        for (const [idx, [x, y]] of pts.entries()) {
          if (x < 0 || x >= data.width || y < 0 || y >= data.height) {
            errors.push(
              `part "${rawPartId}" point ${String(idx)} [${String(x)}, ${String(y)}] out of bounds ${String(data.width)}x${String(data.height)}`,
            );
          }
        }
        const distinct = new Set(pts.map(([x, y]) => `${x},${y}`));
        if (distinct.size < 3 || polygonArea(pts) <= 0) {
          errors.push(
            `part "${rawPartId}" outline is degenerate (must have >= 3 distinct points and non-zero area)`,
          );
        } else {
          const mask = rasterizePolygonRect(pts, data.width, data.height);
          let area = 0;
          for (let i = 0; i < mask.length; i++) if (mask[i]) area++;
          if (area === 0) {
            errors.push(`part "${rawPartId}" outline rasterizes to 0 pixels`);
          } else {
            normalizedPartMasks[canonicalId] = mask;
          }
        }
      }

      const reqParts = getRequiredHandMarkParts(kind, {
        requireTail: presence.hasTail,
        requireProp: presence.hasProp,
      });
      for (const reqPart of reqParts) {
        if (!seenCanonicalParts.has(reqPart)) {
          errors.push(`missing required part "${reqPart}"`);
        }
      }

      const maxOverlap = options.maxSeamOverlapPx ?? SEAM_BAND_PX;
      const maskEntries = Object.entries(normalizedPartMasks);
      if (maskEntries.length > 1) {
        const n = data.width * data.height;
        for (const [pId, own] of maskEntries) {
          const others = new Uint8Array(n);
          for (const [oId, om] of maskEntries) {
            if (oId === pId) continue;
            for (let i = 0; i < n; i++) if (om[i]) others[i] = 1;
          }
          // Interior distance inside `own` (uninverted mask: distance to nearest 0 of `own`).
          const distIn = chamferDistance2D(own, data.width, data.height);
          let maxDepth = 0;
          let exclusivePixels = 0;
          for (let i = 0; i < n; i++) {
            if (!own[i]) continue;
            if (others[i]) {
              const d = distIn[i] ?? 0;
              if (d > maxDepth) maxDepth = d;
            } else {
              exclusivePixels++;
            }
          }
          if (exclusivePixels === 0) {
            errors.push(
              `part "${pId}" is completely covered by neighboring marked outlines`,
            );
          } else if (maxDepth > maxOverlap) {
            errors.push(
              `part "${pId}" overlaps neighboring marked outlines by ${maxDepth.toFixed(1)} px (> ${String(maxOverlap)} px)`,
            );
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Detect duplicate keys inside any JSON object literal in raw JSON text
 * (catches repeated identical joint keys like `{"neck":[1,2],"neck":[3,4]}`
 * before `JSON.parse` silently keeps only the last key).
 */
export function findDuplicateJsonKeys(jsonText: string): string[] {
  const duplicates: string[] = [];
  const keyStack: Set<string>[] = [];
  let i = 0;
  const n = jsonText.length;

  const skipWs = () => {
    while (i < n && /\s/.test(jsonText[i]!)) i++;
  };
  const readString = (): string | null => {
    if (jsonText[i] !== '"') return null;
    i++;
    let out = "";
    while (i < n) {
      const ch = jsonText[i]!;
      if (ch === "\\") {
        if (i + 1 >= n) return null;
        const esc = jsonText[i + 1]!;
        if (esc === "u" && i + 5 < n) {
          const hex = jsonText.slice(i + 2, i + 6);
          const code = Number.parseInt(hex, 16);
          out += Number.isNaN(code) ? esc : String.fromCharCode(code);
          i += 6;
        } else {
          out += esc;
          i += 2;
        }
      } else if (ch === '"') {
        i++;
        return out;
      } else {
        out += ch;
        i++;
      }
    }
    return null;
  };

  while (i < n) {
    skipWs();
    if (i >= n) break;
    const ch = jsonText[i]!;
    if (ch === "{") {
      keyStack.push(new Set());
      i++;
    } else if (ch === "}") {
      keyStack.pop();
      i++;
    } else if (ch === '"') {
      const s = readString();
      if (s === null) break;
      skipWs();
      if (jsonText[i] === ":" && keyStack.length > 0) {
        const top = keyStack[keyStack.length - 1]!;
        if (top.has(s)) duplicates.push(s);
        else top.add(s);
      }
    } else {
      i++;
    }
  }
  return duplicates;
}

/**
 * Verify that `orderIndex` values across a batch of marks files are unique
 * (and within `0 .. expectedCount - 1` when `expectedCount` is given).
 */
export function validateMarksOrderBatch(
  entries: ReadonlyArray<{ path: string; orderIndex: number }>,
  expectedCount?: number,
): Map<string, string[]> {
  const errorsByPath = new Map<string, string[]>();
  const addErr = (path: string, msg: string) => {
    const list = errorsByPath.get(path) ?? [];
    list.push(msg);
    errorsByPath.set(path, list);
  };
  const byOrder = new Map<number, string[]>();
  for (const e of entries) {
    const list = byOrder.get(e.orderIndex) ?? [];
    list.push(e.path);
    byOrder.set(e.orderIndex, list);
    if (expectedCount !== undefined && e.orderIndex >= expectedCount) {
      addErr(
        e.path,
        `orderIndex ${String(e.orderIndex)} out of range 0..${String(expectedCount - 1)}`,
      );
    }
  }
  for (const [orderIdx, paths] of byOrder.entries()) {
    if (paths.length > 1) {
      for (const p of paths) {
        addErr(
          p,
          `duplicate orderIndex ${String(orderIdx)} shared across ${paths.join(", ")}`,
        );
      }
    }
  }
  return errorsByPath;
}

/**
 * The single reader for hand-marks files across the entire trial.
 * Checks existence, JSON syntax, duplicate keys, schema, seal, kind, required parts/joints,
 * carryingArm for props, referenced pose path/checksum/dimensions, timestamp window, and seam overlap depth.
 */
export async function readAndVerifyMarksFile(params: {
  baseDir: string;
  marksRelPath: string;
  expectedCharacterId: string;
  expectedKind: CharacterKind;
  expectedMode: "full" | "joints-only";
  expectedImageRelPath: string;
  requireTail: boolean;
  requireProp: boolean;
  expectedNotBeforeIso?: string;
  expectedNotAfterIso?: string;
  nowMs?: number;
  maxSeamOverlapPx?: number;
}): Promise<VerifiedMarksReadResult> {
  const fullPath = join(params.baseDir, params.marksRelPath);
  if (!isInsideBaseDir(params.baseDir, fullPath)) {
    return {
      valid: false,
      path: params.marksRelPath,
      errors: [`marks path escapes output directory: ${params.marksRelPath}`],
    };
  }
  if (!existsSync(fullPath)) {
    return {
      valid: false,
      path: params.marksRelPath,
      errors: [`missing marks file: ${params.marksRelPath}`],
    };
  }

  const rawText = readFileSync(fullPath, "utf8");
  const dupKeys = findDuplicateJsonKeys(rawText);
  if (dupKeys.length > 0) {
    return {
      valid: false,
      path: params.marksRelPath,
      errors: [
        `duplicate JSON keys in ${params.marksRelPath}: ${[...new Set(dupKeys)].join(", ")}`,
      ],
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      path: params.marksRelPath,
      errors: [`invalid JSON in ${params.marksRelPath}: ${msg}`],
    };
  }

  const check = await checkHandMarks(raw, {
    baseDir: params.baseDir,
    kind: params.expectedKind,
    expectedCharacterId: params.expectedCharacterId,
    expectedMode: params.expectedMode,
    expectedImageRelPath: params.expectedImageRelPath,
    requireTail: params.requireTail,
    requireProp: params.requireProp,
    ...(params.expectedNotBeforeIso
      ? { expectedNotBeforeIso: params.expectedNotBeforeIso }
      : {}),
    ...(params.expectedNotAfterIso
      ? { expectedNotAfterIso: params.expectedNotAfterIso }
      : {}),
    ...(params.nowMs !== undefined ? { nowMs: params.nowMs } : {}),
    ...(params.maxSeamOverlapPx !== undefined
      ? { maxSeamOverlapPx: params.maxSeamOverlapPx }
      : {}),
  });

  if (!check.valid) {
    return {
      valid: false,
      path: params.marksRelPath,
      errors: check.errors,
    };
  }

  return {
    valid: true,
    path: params.marksRelPath,
    marks: HandMarksFileSchema.parse(raw),
    errors: [],
  };
}

/**
 * Render a full-size grid picture with one line every `step` (default 64) pixels
 * and its coordinate number labeled along the axes.
 */
export async function renderGridPicture(
  imagePath: string,
  outPath: string,
  step = 64,
): Promise<Buffer> {
  const meta = await sharp(imagePath).metadata();
  const width = meta.width ?? 1024;
  const height = meta.height ?? 1024;

  const lines: string[] = [];
  for (let x = 0; x < width; x += step) {
    lines.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="rgba(0,220,255,0.45)" stroke-width="1"/>`,
    );
    lines.push(
      `<rect x="${x + 2}" y="2" width="32" height="14" fill="rgba(0,0,0,0.65)"/>`,
      `<text x="${x + 4}" y="13" fill="#ffffff" font-family="monospace" font-size="11">${x}</text>`,
    );
  }
  for (let y = 0; y < height; y += step) {
    lines.push(
      `<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="rgba(0,220,255,0.45)" stroke-width="1"/>`,
    );
    if (y > 0) {
      lines.push(
        `<rect x="2" y="${y + 2}" width="32" height="14" fill="rgba(0,0,0,0.65)"/>`,
        `<text x="4" y="${y + 13}" fill="#ffffff" font-family="monospace" font-size="11">${y}</text>`,
      );
    }
  }

  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${lines.join("")}</svg>`,
  );

  const out = await sharp(imagePath)
    .composite([{ input: svg, top: 0, left: 0 }])
    .png()
    .toBuffer();

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, out);
  return out;
}

const PART_COLORS: Readonly<Record<string, string>> = {
  head: "#ff4d6d",
  body: "#4cc9f0",
  "left-arm": "#80ed99",
  "right-arm": "#ffd166",
  "left-wing": "#80ed99",
  "right-wing": "#ffd166",
  "left-front-leg": "#80ed99",
  "right-front-leg": "#ffd166",
  tail: "#c77dff",
  prop: "#f77f00",
};

const AbsentNotesInputSchema = z.array(
  z.object({
    marks: z.string().min(1),
    absent: z.array(AbsentItemSchema).min(1).optional(),
    why: z.string().trim().min(3).optional(),
    note: z.string().optional(),
  }),
);

/**
 * Apply `absent` entries from a JSON notes file (e.g. `absent.json`) into the named
 * `marks.json` files inside `outputDir`, verify each file's prior seal first, and re-seal
 * ONLY those files atomically. Notes without `absent` are left untouched.
 */
export function applyAbsentToMarksDir(
  outputDir: string,
  absentJsonPath: string,
): {
  updated: Array<{
    marksRelPath: string;
    absent: HandMarksAbsentEntry[];
    previousSha256: string;
    newSha256: string;
  }>;
  skippedNotes: number;
} {
  const entries = AbsentNotesInputSchema.parse(
    JSON.parse(readFileSync(absentJsonPath, "utf8")),
  );
  const updated: Array<{
    marksRelPath: string;
    absent: HandMarksAbsentEntry[];
    previousSha256: string;
    newSha256: string;
  }> = [];
  let skippedNotes = 0;

  for (const entry of entries) {
    if (!entry.absent || entry.absent.length === 0) {
      skippedNotes++;
      continue;
    }
    if (!entry.why) {
      throw new Error(
        `Entry for ${entry.marks} specifies absent items without a "why" reason`,
      );
    }
    const rel = normalizeRelPath(entry.marks);
    const fullPath = join(outputDir, rel);
    if (!isInsideBaseDir(outputDir, fullPath)) {
      throw new Error(`Marks path escapes output directory: ${entry.marks}`);
    }
    if (!existsSync(fullPath)) {
      throw new Error(`Missing marks file: ${fullPath}`);
    }
    const parsed = HandMarksFileSchema.parse(
      JSON.parse(readFileSync(fullPath, "utf8")),
    );
    const { marksSha256: prevMarksSha, ...payload } = parsed;
    const expectedPrev = computeMarksSha256(payload);
    if (prevMarksSha !== expectedPrev) {
      throw new Error(
        `Existing marksSha256 mismatch on ${rel}: file=${prevMarksSha}, expected=${expectedPrev}`,
      );
    }
    const absentEntries: HandMarksAbsentEntry[] = entry.absent.map((item) => ({
      item,
      why: entry.why!,
    }));
    const sealed = sealHandMarks({
      ...payload,
      absent: absentEntries,
    });
    writeBytesAtomic(fullPath, JSON.stringify(sealed, null, 2));
    updated.push({
      marksRelPath: rel,
      absent: absentEntries,
      previousSha256: prevMarksSha,
      newSha256: sealed.marksSha256,
    });
  }

  return { updated, skippedNotes };
}

/**
 * Draw hand-marked part outlines and labeled joint points over the picture.
 */
export async function renderMarksOverlay(
  imagePath: string,
  marks: HandMarksFile,
  outPath: string,
): Promise<Buffer> {
  const { width, height } = marks;
  const elements: string[] = [];

  if (marks.parts) {
    for (const [partId, pts] of Object.entries(marks.parts)) {
      const color = PART_COLORS[partId] ?? "#ffffff";
      const pointsAttr = pts.map(([x, y]) => `${x},${y}`).join(" ");
      elements.push(
        `<polygon points="${pointsAttr}" fill="${color}" fill-opacity="0.22" stroke="${color}" stroke-width="2.5"/>`,
      );
    }
  }

  for (const [jointId, [x, y]] of Object.entries(marks.joints)) {
    elements.push(
      `<circle cx="${x}" cy="${y}" r="6" fill="#ff0055" stroke="#ffffff" stroke-width="2"/>`,
      `<rect x="${x + 8}" y="${y - 10}" width="${jointId.length * 7 + 8}" height="16" fill="rgba(0,0,0,0.75)" rx="2"/>`,
      `<text x="${x + 12}" y="${y + 2}" fill="#ffffff" font-family="monospace" font-size="11">${jointId}</text>`,
    );
  }

  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${elements.join("")}</svg>`,
  );

  const out = await sharp(readFileSync(imagePath))
    .composite([{ input: svg, top: 0, left: 0 }])
    .png()
    .toBuffer();

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, out);
  return out;
}
