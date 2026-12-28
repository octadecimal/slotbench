import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import type { CharacterKind } from "./fixed-set.js";
import {
  REQUIRED_PARTS_BY_KIND,
  SEAM_BAND_PX,
  rasterizePolygon,
} from "./measurements.js";
import { chamferDistance } from "./rigbuild.js";

const PointTupleSchema = z.tuple([
  z.number().finite().nonnegative(),
  z.number().finite().nonnegative(),
]);

const OutlinePointsSchema = z.array(PointTupleSchema).min(12).max(40);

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
  parts: z.record(z.string().min(1), OutlinePointsSchema).optional(),
  joints: z.record(z.string().min(1), PointTupleSchema),
});

export type HandMarksPayload = z.infer<typeof HandMarksPayloadSchema>;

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

export type HandMarksCheckResult = {
  valid: boolean;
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

/**
 * Validate a hand-marks file:
 * - Schema, marksSha256, valid ISO timestamp (`markedAt`)
 * - Bounds, non-degenerate polygon outlines (distinct points & non-zero area)
 * - Required parts by `kind` (upright / bird / four-legs), plus `tail` and `prop` when required
 * - Optional `baseDir` check: verifies image exists, SHA-256 matches, and dimensions match
 * - Seam overlap check: rejects marked part overlaps > 12 px in depth
 */
export async function checkHandMarks(
  raw: unknown,
  options: {
    kind?: CharacterKind;
    requireTail?: boolean;
    requireProp?: boolean;
    baseDir?: string;
    maxSeamOverlapPx?: number;
  } = {},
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

  if (Number.isNaN(Date.parse(data.markedAt))) {
    errors.push(`invalid markedAt timestamp: "${data.markedAt}"`);
  }

  const { marksSha256, ...payload } = data;
  const expectedHash = computeMarksSha256(payload);
  if (marksSha256 !== expectedHash) {
    errors.push(
      `marksSha256 mismatch: got ${marksSha256}, expected ${expectedHash}`,
    );
  }

  if (options.baseDir) {
    const imgPath = join(options.baseDir, data.imageRelPath);
    if (!existsSync(imgPath)) {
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
            `image dimensions ${meta.width}x${meta.height} do not match marks ${data.width}x${data.height}`,
          );
        }
      } catch {
        errors.push(`unreadable image file: ${data.imageRelPath}`);
      }
    }
  }

  for (const [jId, [x, y]] of Object.entries(data.joints)) {
    if (x < 0 || x >= data.width || y < 0 || y >= data.height) {
      errors.push(
        `joint "${jId}" [${x}, ${y}] out of bounds ${data.width}x${data.height}`,
      );
    }
  }

  for (const reqJoint of ["neck", "left-shoulder", "right-shoulder"]) {
    if (!data.joints[reqJoint]) {
      errors.push(`missing required joint "${reqJoint}"`);
    }
  }
  if (options.requireTail && !data.joints["tail-root"]) {
    errors.push(`missing required joint "tail-root"`);
  }

  if (data.mode === "full") {
    if (!data.parts) {
      errors.push(`mode "full" requires parts outlines`);
    } else {
      const kind = options.kind ?? "upright";
      for (const reqPart of REQUIRED_PARTS_BY_KIND[kind]) {
        if (!data.parts[reqPart]) {
          errors.push(`missing required part "${reqPart}"`);
        }
      }
      if (options.requireTail && !data.parts["tail"]) {
        errors.push(`missing required part "tail"`);
      }
      if (options.requireProp && !data.parts["prop"]) {
        errors.push(`missing required part "prop"`);
      }

      const partMasks: Record<string, Uint8Array> = {};
      for (const [pId, pts] of Object.entries(data.parts)) {
        for (const [idx, [x, y]] of pts.entries()) {
          if (x < 0 || x >= data.width || y < 0 || y >= data.height) {
            errors.push(
              `part "${pId}" point ${idx} [${x}, ${y}] out of bounds ${data.width}x${data.height}`,
            );
          }
        }
        const distinct = new Set(pts.map(([x, y]) => `${x},${y}`));
        if (distinct.size < 3 || polygonArea(pts) <= 0) {
          errors.push(
            `part "${pId}" outline is degenerate (must have >= 3 distinct points and non-zero area)`,
          );
        } else if (data.width === data.height) {
          partMasks[pId] = rasterizePolygon(pts, data.width);
        }
      }

      const maxOverlap = options.maxSeamOverlapPx ?? SEAM_BAND_PX;
      const maskEntries = Object.entries(partMasks);
      if (maskEntries.length > 1 && data.width === data.height) {
        const size = data.width;
        const n = size * size;
        for (const [pId, own] of maskEntries) {
          const others = new Uint8Array(n);
          for (const [oId, om] of maskEntries) {
            if (oId === pId) continue;
            for (let i = 0; i < n; i++) if (om[i]) others[i] = 1;
          }
          const ownInv = Uint8Array.from(own, (v) => (v ? 0 : 1));
          const distOut = chamferDistance(ownInv, size);
          let maxDepth = 0;
          for (let i = 0; i < n; i++) {
            if (own[i] && others[i] && (distOut[i] ?? 0) > maxDepth) {
              maxDepth = distOut[i] ?? 0;
            }
          }
          if (maxDepth > maxOverlap) {
            errors.push(
              `part "${pId}" overlaps neighboring marked outlines by ${maxDepth.toFixed(1)} px (> ${maxOverlap} px)`,
            );
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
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
