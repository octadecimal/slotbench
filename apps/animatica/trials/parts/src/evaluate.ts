import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRig } from "@slotbench/motion/build";
import type { Rig } from "@slotbench/motion";
import type { VariantRef } from "@slotbench/scene";
import sharp from "sharp";
import { z } from "zod";
import {
  loadManifest,
  resolveAcceptedFinished,
  sha256File,
  writeBytesAtomic,
} from "./card-turn.js";
import { TWELVE_CHARACTERS, type CharacterDef } from "./fixed-set.js";
import type { RgbaPicture } from "./gaps.js";
import {
  CHARACTER_KINDS,
  isDecisionJoint,
  normalizeJointMap,
  normalizePartId,
  type CharacterKind,
  type Point2D,
} from "./kinds.js";
import { readAndVerifyMarksFile, type HandMarksFile } from "./marks.js";
import {
  evaluateWholePicture,
  measureJointErrors,
  measureLeftRightSwapped,
  measurePartsMissed,
  rasterizePolygon,
  REFIT_JOINT_LIMIT,
  VisualLookVerdictSchema,
  type VisualLookVerdict,
} from "./measurements.js";
import {
  deriveRefitLimit,
  evaluateRefitPair,
  EXPECTED_REFIT_PAIR_IDS,
  extractVisibleMaskAndRect,
  moveJointsByOutlineRect,
  type OutlineSource,
  type RefitPairEvaluation,
} from "./refit.js";
import {
  Slice10JointsSavedSchema,
  verifyFindPartsOnDisk,
} from "./result-io.js";
import { FIXED_RIGBUILD_OPTIONS, tryBuildRigFromDir } from "./rigbuild.js";

export type EvidenceRowStatus = "pass" | "fail" | "not measured";

export type EvidenceRow = {
  rowId: string;
  characterId: string;
  characterKind?: CharacterKind;
  subject: string;
  measurement: string;
  value: number | string | boolean | null;
  limit: string;
  status: EvidenceRowStatus;
  reason?: string;
  details?: Record<string, unknown>;
};

export type TrialEvidence = {
  outputDir: string;
  generatedAt: string;
  status: "complete" | "incomplete";
  allMeasuredPassed: boolean;
  summary: {
    totalRows: number;
    measuredRows: number;
    passedRows: number;
    failedRows: number;
    notMeasuredRows: number;
  };
  rows: EvidenceRow[];
};

export type EvaluateOptions = {
  characterId?: string;
  stepDeg?: number;
  seamBandPx?: number;
};

const CorrectionsSchema = z.object({
  correctionCount: z.number().int().nonnegative(),
  carryingArm: z.string().min(1).optional(),
});

async function loadRgbaPicture(filePath: string): Promise<RgbaPicture> {
  const { data, info } = await sharp(filePath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  };
}

async function loadOutlineSource(filePath: string): Promise<OutlineSource> {
  const pic = await loadRgbaPicture(filePath);
  let hasAlpha = false;
  for (let i = 3; i < pic.data.length; i += 4) {
    if ((pic.data[i] ?? 255) < 255) {
      hasAlpha = true;
      break;
    }
  }
  return {
    width: pic.width,
    height: pic.height,
    data: pic.data,
    format: hasAlpha ? "rgba" : "grayscale",
  };
}

async function loadGrayscaleMaskAsRgba(filePath: string): Promise<Uint8Array> {
  const pic = await loadRgbaPicture(filePath);
  const out = new Uint8Array(pic.width * pic.height * 4);
  for (let i = 0; i < pic.width * pic.height; i++) {
    const v = pic.data[i * 4] ?? 0;
    out[i * 4] = v;
    out[i * 4 + 1] = v;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = v;
  }
  return out;
}

function makeVariant(id: string, width: number, height: number): VariantRef {
  const safeId = id
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "v");
  return {
    id: safeId,
    assetId: `${safeId}-asset`,
    sourceId: `${safeId}-src`,
    crop: {
      source: { width, height },
      region: { x: 0, y: 0, width, height },
      output: { width, height },
    },
    pivot: { x: Math.round(width / 2), y: Math.round(height / 2) },
  };
}

function buildCutoutRgba(
  picture: RgbaPicture,
  outline: OutlineSource,
): RgbaPicture {
  const { mask } = extractVisibleMaskAndRect(outline);
  const data = new Uint8Array(picture.data);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) data[i * 4 + 3] = 0;
  }
  return { width: picture.width, height: picture.height, data };
}

function buildSingleBodyRigFromMarks(params: {
  character: CharacterDef;
  picture: RgbaPicture;
  outline: OutlineSource;
  marks: HandMarksFile;
}): { rig: Rig; allJoints: Record<string, Point2D> } {
  const { character, picture, outline, marks } = params;
  const { rect } = extractVisibleMaskAndRect(outline);
  const norm = normalizeJointMap(marks.joints);
  const [leftId, rightId] = CHARACTER_KINDS[character.kind].limbPair;

  const feet: Point2D = norm["feet"] ?? [
    Math.round(rect.x + rect.width / 2),
    Math.max(0, Math.min(picture.height - 1, rect.y + rect.height - 2)),
  ];
  const neck: Point2D = norm["neck"] ?? [
    feet[0],
    Math.round(rect.y + rect.height * 0.25),
  ];
  const leftSh: Point2D = norm["left-shoulder"] ?? [
    Math.round(rect.x + rect.width * 0.3),
    Math.round(rect.y + rect.height * 0.4),
  ];
  const rightSh: Point2D = norm["right-shoulder"] ?? [
    Math.round(rect.x + rect.width * 0.7),
    Math.round(rect.y + rect.height * 0.4),
  ];

  const allJoints: Record<string, Point2D> = {
    feet,
    neck,
    "left-shoulder": leftSh,
    "right-shoulder": rightSh,
  };

  const clampX = (x: number) =>
    Math.max(0, Math.min(picture.width - 1, Math.round(x)));
  const clampY = (y: number) =>
    Math.max(0, Math.min(picture.height - 1, Math.round(y)));

  const bones: Array<{
    id: string;
    name: string;
    joint: { x: number; y: number };
    tip: { x: number; y: number };
    parentId?: string;
  }> = [
    {
      id: "body",
      name: "Body",
      joint: { x: feet[0], y: feet[1] },
      tip: { x: neck[0], y: neck[1] },
    },
    {
      id: "head",
      name: "Head",
      joint: { x: neck[0], y: neck[1] },
      tip: { x: neck[0], y: clampY(rect.y + 2) },
      parentId: "body",
    },
    {
      id: leftId,
      name:
        CHARACTER_KINDS[character.kind].bones.find((b) => b.id === leftId)
          ?.promptName ?? leftId,
      joint: { x: leftSh[0], y: leftSh[1] },
      tip: { x: clampX(rect.x + 2), y: leftSh[1] },
      parentId: "body",
    },
    {
      id: rightId,
      name:
        CHARACTER_KINDS[character.kind].bones.find((b) => b.id === rightId)
          ?.promptName ?? rightId,
      joint: { x: rightSh[0], y: rightSh[1] },
      tip: { x: clampX(rect.x + rect.width - 2), y: rightSh[1] },
      parentId: "body",
    },
  ];

  if (character.hasTail && norm["tail-root"]) {
    const tr = norm["tail-root"];
    allJoints["tail-root"] = tr;
    bones.push({
      id: "tail",
      name: "Tail",
      joint: { x: tr[0], y: tr[1] },
      tip: {
        x: clampX(tr[0] + rect.width * 0.2),
        y: clampY(tr[1] + rect.height * 0.1),
      },
      parentId: "body",
    });
  }

  const cutout = buildCutoutRgba(picture, outline);
  const built = buildRig({
    target: { kind: "element", id: character.id },
    variant: makeVariant(`${character.id}-base`, picture.width, picture.height),
    picture: cutout,
    bones,
  });
  return { rig: built.rig, allJoints };
}

function createInitialRows(
  characters: readonly CharacterDef[],
  includeCohort: boolean,
): EvidenceRow[] {
  const rows: EvidenceRow[] = [];
  const add = (
    characterId: string,
    characterKind: CharacterKind | undefined,
    subject: string,
    measurement: string,
    limit: string,
  ) => {
    rows.push({
      rowId: `${characterId}:${subject}:${measurement}`,
      characterId,
      ...(characterKind ? { characterKind } : {}),
      subject,
      measurement,
      value: null,
      limit,
      status: "not measured",
      reason: "not yet evaluated",
    });
  };

  for (const ch of characters) {
    for (const cutIdx of [1, 2] as const) {
      const sub = `cut-${String(cutIdx)}`;
      add(ch.id, ch.kind, sub, "rest-difference", "< 2%");
      add(ch.id, ch.kind, sub, "unclaimed-pixels", "< 2%");
      add(ch.id, ch.kind, sub, "parts-missed", "0");
      add(ch.id, ch.kind, sub, "left-right-swapped", "false");
      add(ch.id, ch.kind, sub, "wrong-part-share", "inspect > 3%");
      add(ch.id, ch.kind, sub, "parts-look", "visual pass");
      add(ch.id, ch.kind, sub, "gaps", "<= 4 px");
      add(ch.id, ch.kind, sub, "in-place", "< 5.0");
      add(ch.id, ch.kind, sub, "joint-errors-shapes", "recorded");
      add(ch.id, ch.kind, sub, "joint-errors-slice10", "recorded");
      add(ch.id, ch.kind, sub, "corrections", "0");
      add(ch.id, ch.kind, sub, "slice9-find-parts-names", "recorded");
      add(ch.id, ch.kind, sub, "slice9-find-parts-points", "recorded");
    }
    for (const pairSub of ["cut-1-vs-cut-2", "redraw-1", "redraw-2"] as const) {
      add(ch.id, ch.kind, pairSub, "refit-outline-rect", "refit check");
      add(ch.id, ch.kind, pairSub, "refit-slice10-model", "refit check");
    }
  }

  if (includeCohort) {
    add(
      "cohort",
      undefined,
      "all-36-pairs",
      "refit-limit-outline-rect",
      "36 unique measurable pairs",
    );
    add(
      "cohort",
      undefined,
      "all-36-pairs",
      "refit-limit-slice10-model",
      "36 unique measurable pairs",
    );
  }
  return rows;
}

/**
 * Evaluate a Stage B output folder honestly:
 * - Every expected row starts as `"not measured"` and changes only when its actual measurement runs.
 * - `"complete"` is derived solely from the rows (0 `"not measured"` rows), never set by hand.
 * - Exit code is 0 ONLY when every row is measured; whether measured numbers pass is `allMeasuredPassed`.
 * - Writes `evidence.json` atomically when `outputDir` exists.
 */
export async function evaluateTrialDirectory(
  outputDir: string,
  options: EvaluateOptions = {},
): Promise<{ evidence: TrialEvidence; exitCode: number }> {
  const includeCohort = !options.characterId;
  const characters = options.characterId
    ? TWELVE_CHARACTERS.filter((c) => c.id === options.characterId)
    : TWELVE_CHARACTERS;
  const rows = createInitialRows(characters, includeCohort);
  const rowById = new Map<string, EvidenceRow>(rows.map((r) => [r.rowId, r]));

  const updateRow = (
    rowId: string,
    patch: Partial<
      Pick<EvidenceRow, "value" | "status" | "reason" | "details">
    >,
  ) => {
    const row = rowById.get(rowId);
    if (!row) return;
    if (patch.value !== undefined) row.value = patch.value;
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.reason !== undefined) row.reason = patch.reason;
    else if (patch.status === "pass") delete row.reason;
    if (patch.details !== undefined) row.details = patch.details;
  };

  const finalize = (
    writeFile: boolean,
  ): { evidence: TrialEvidence; exitCode: number } => {
    const totalRows = rows.length;
    const notMeasuredRows = rows.filter(
      (r) => r.status === "not measured",
    ).length;
    const passedRows = rows.filter((r) => r.status === "pass").length;
    const failedRows = rows.filter((r) => r.status === "fail").length;
    const measuredRows = totalRows - notMeasuredRows;
    const status: "complete" | "incomplete" =
      totalRows > 0 && notMeasuredRows === 0 ? "complete" : "incomplete";
    const allMeasuredPassed = status === "complete" && failedRows === 0;
    const evidence: TrialEvidence = {
      outputDir,
      generatedAt: new Date().toISOString(),
      status,
      allMeasuredPassed,
      summary: {
        totalRows,
        measuredRows,
        passedRows,
        failedRows,
        notMeasuredRows,
      },
      rows,
    };
    if (writeFile && existsSync(outputDir)) {
      writeBytesAtomic(
        join(outputDir, "evidence.json"),
        JSON.stringify(evidence, null, 2),
      );
    }
    return { evidence, exitCode: status === "complete" ? 0 : 1 };
  };

  if (!existsSync(outputDir)) {
    for (const r of rows) {
      r.status = "not measured";
      r.reason = `output directory does not exist: ${outputDir}`;
    }
    return finalize(false);
  }

  let accepted: Record<string, string>;
  try {
    accepted = resolveAcceptedFinished(
      outputDir,
      options.characterId ? [options.characterId] : undefined,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    for (const r of rows) {
      r.reason = `invalid accepted.json: ${msg}`;
    }
    return finalize(true);
  }

  let manifest: ReturnType<typeof loadManifest>;
  try {
    manifest = loadManifest(join(outputDir, "manifest.json"));
  } catch {
    manifest = { entries: {} };
  }

  const stepDeg = options.stepDeg ?? 5;
  const refitPairsWay1: RefitPairEvaluation[] = [];
  const refitPairsWay2: RefitPairEvaluation[] = [];

  for (const ch of characters) {
    const cutContext: Record<
      1 | 2,
      {
        posePic?: RgbaPicture;
        outline?: OutlineSource;
        marks?: HandMarksFile;
        rig?: Rig;
        allJoints?: Record<string, Point2D>;
      }
    > = { 1: {}, 2: {} };

    // 1. Evaluate both cutting poses
    for (const cutIdx of [1, 2] as const) {
      const sub = `cut-${String(cutIdx)}`;
      const cutRel = `stage-b/${ch.id}/${sub}`;
      const cutAbs = join(outputDir, cutRel);
      const poseRel = `${cutRel}/pose-1.png`;
      const marksRel = `${cutRel}/marks.json`;
      const poseEntry = manifest.entries[`stage-b-${ch.id}-${sub}-pose`];

      const marksRes = await readAndVerifyMarksFile({
        baseDir: outputDir,
        marksRelPath: marksRel,
        expectedCharacterId: ch.id,
        expectedKind: ch.kind,
        expectedMode: "full",
        expectedImageRelPath: poseRel,
        requireTail: ch.hasTail,
        requireProp: ch.hasProp,
        ...(poseEntry?.status === "completed"
          ? { expectedNotBeforeIso: poseEntry.completedAt }
          : {}),
      });

      const cutMeasurements = [
        "rest-difference",
        "unclaimed-pixels",
        "parts-missed",
        "left-right-swapped",
        "wrong-part-share",
        "parts-look",
        "gaps",
        "in-place",
        "joint-errors-shapes",
        "joint-errors-slice10",
        "corrections",
        "slice9-find-parts-names",
        "slice9-find-parts-points",
      ] as const;

      if (!marksRes.valid) {
        const reason = `invalid marks (${marksRes.path}): ${marksRes.errors.join("; ")}`;
        for (const m of cutMeasurements) {
          updateRow(`${ch.id}:${sub}:${m}`, { status: "not measured", reason });
        }
        continue;
      }

      const marks = marksRes.marks;
      const size = marks.width;
      const poseAbs = join(outputDir, poseRel);
      const outlineAbs = join(cutAbs, "outline.png");
      const poseHash = sha256File(poseAbs);

      let posePic: RgbaPicture;
      try {
        posePic = await loadRgbaPicture(poseAbs);
      } catch (err) {
        const reason = `unreadable ${poseRel}: ${err instanceof Error ? err.message : String(err)}`;
        for (const m of cutMeasurements) {
          updateRow(`${ch.id}:${sub}:${m}`, { status: "not measured", reason });
        }
        continue;
      }
      cutContext[cutIdx].posePic = posePic;
      cutContext[cutIdx].marks = marks;

      if (existsSync(outlineAbs)) {
        try {
          cutContext[cutIdx].outline = await loadOutlineSource(outlineAbs);
        } catch {
          // Handled below if missing/broken
        }
      }

      const markedMasks: Record<string, Uint8Array> = {};
      for (const [pId, pts] of Object.entries(marks.parts ?? {})) {
        markedMasks[normalizePartId(pId, ch.kind)] = rasterizePolygon(
          pts,
          size,
        );
      }

      // Check required rigbuild inputs
      const requiredRigFiles = [
        "pose-1.png",
        "outline.png",
        "find-head.png",
        "nohead-1.png",
        "nohead-1-outline.png",
      ];
      const missingRigFile = requiredRigFiles.find(
        (f) => !existsSync(join(cutAbs, f)),
      );

      let characterHeight = Math.max(1, size);
      if (missingRigFile) {
        const reason = `missing required cutting file: ${cutRel}/${missingRigFile}`;
        for (const m of [
          "rest-difference",
          "unclaimed-pixels",
          "parts-missed",
          "left-right-swapped",
          "wrong-part-share",
          "gaps",
          "in-place",
          "joint-errors-shapes",
          "corrections",
        ]) {
          updateRow(`${ch.id}:${sub}:${m}`, { status: "not measured", reason });
        }
      } else {
        let correctionCount = 0;
        let carryingArm: string | undefined;
        const corrPath = join(cutAbs, "corrections.json");
        let corrError: string | undefined;
        if (existsSync(corrPath)) {
          try {
            const parsedCorr = CorrectionsSchema.parse(
              JSON.parse(readFileSync(corrPath, "utf8")),
            );
            correctionCount = parsedCorr.correctionCount;
            carryingArm = parsedCorr.carryingArm;
          } catch (err) {
            corrError = `invalid ${cutRel}/corrections.json: ${err instanceof Error ? err.message : String(err)}`;
          }
        }
        if (!carryingArm && markedMasks["prop"]) {
          // Infer carrying limb by closest overlap/centroid to prop if not explicitly recorded
          const [lName, rName] = CHARACTER_KINDS[ch.kind].limbPair;
          const propMask = markedMasks["prop"];
          let propCx = 0;
          let propN = 0;
          for (let i = 0; i < propMask.length; i++) {
            if (propMask[i]) {
              propCx += i % size;
              propN++;
            }
          }
          carryingArm = propN > 0 && propCx / propN < size / 2 ? lName : rName;
        }

        try {
          const rigBuild = await tryBuildRigFromDir(cutAbs, {
            ...FIXED_RIGBUILD_OPTIONS,
            size,
          });
          const top = rigBuild.ok ? rigBuild.outputs.stats.top : rigBuild.top;
          const bottom = rigBuild.ok
            ? rigBuild.outputs.stats.bottom
            : rigBuild.bottom;
          characterHeight = Math.max(1, bottom - top + 1);

          const shapesJoints: Record<string, Point2D> = {};
          if (rigBuild.ok) {
            for (const b of rigBuild.outputs.rig.bones) {
              shapesJoints[normalizePartId(b.id, ch.kind)] = b.joint;
            }
          } else {
            shapesJoints["feet"] = rigBuild.feet;
            if (rigBuild.reason !== "empty-head") {
              shapesJoints["neck"] = rigBuild.neck;
            }
            for (const l of rigBuild.limbs ?? []) {
              shapesJoints[l.id] = l.joint;
            }
          }

          let gapInput:
            Parameters<typeof evaluateWholePicture>[0]["gapInput"] | undefined;
          if (rigBuild.ok) {
            const { outputs } = rigBuild;
            const restPic: RgbaPicture = {
              width: size,
              height: size,
              data: new Uint8Array(outputs.original),
            };
            const partPictures: Record<string, RgbaPicture> = {};
            for (const p of outputs.rig.parts) {
              const buf = outputs.retainedParts[p.id];
              if (buf) {
                partPictures[p.id] = {
                  width: size,
                  height: size,
                  data: new Uint8Array(buf),
                };
              }
            }
            const builtMotion = buildRig({
              target: { kind: "element", id: ch.id },
              variant: makeVariant(`${ch.id}-${sub}`, size, size),
              picture: restPic,
              bones: outputs.rig.bones.map((b) => ({
                id: b.id,
                name: b.name,
                joint: { x: b.joint[0], y: b.joint[1] },
                tip: { x: b.tip[0], y: b.tip[1] },
                ...(b.parentId ? { parentId: b.parentId } : {}),
              })),
              cuts: {
                pictureId: `${ch.id}-${sub}-packed`,
                parts: outputs.rig.parts.map((p) => ({
                  id: p.id,
                  region: { x: 0, y: 0, width: size, height: size },
                  picture: partPictures[p.id]!,
                  boneIds: p.bones,
                })),
              },
            });
            gapInput = {
              rig: builtMotion.rig,
              partPictures,
              restPicture: restPic,
              size,
              kind: ch.kind,
              stepDeg,
              bandScale: size / 1024,
              requireAllMovableBones: true,
            };
            cutContext[cutIdx].rig = builtMotion.rig;
            cutContext[cutIdx].allJoints = normalizeJointMap(shapesJoints);
          }

          // Load & validate look-verdict.json if present
          let visualVerdict: VisualLookVerdict | undefined;
          let lookVerdictMissingOrInvalid: string | undefined;
          const verdictPath = join(cutAbs, "look-verdict.json");
          if (!existsSync(verdictPath)) {
            lookVerdictMissingOrInvalid =
              "not looked at yet (missing look-verdict.json)";
          } else {
            try {
              const rawVerdict: unknown = JSON.parse(
                readFileSync(verdictPath, "utf8"),
              );
              const parsedVerdict =
                VisualLookVerdictSchema.safeParse(rawVerdict);
              if (!parsedVerdict.success) {
                lookVerdictMissingOrInvalid = `invalid look-verdict.json: ${parsedVerdict.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
              } else if (parsedVerdict.data.imageSha256 !== poseHash) {
                lookVerdictMissingOrInvalid = `look-verdict.json imageSha256 mismatch (got ${parsedVerdict.data.imageSha256}, expected ${poseHash})`;
              } else {
                visualVerdict = parsedVerdict.data;
              }
            } catch (err) {
              lookVerdictMissingOrInvalid = `unreadable look-verdict.json: ${err instanceof Error ? err.message : String(err)}`;
            }
          }

          const evalRes = evaluateWholePicture({
            rigBuild,
            kind: ch.kind,
            ...(carryingArm ? { carryingArm } : {}),
            markedMasks,
            markedJoints: marks.joints,
            actualJoints: shapesJoints,
            correctionCount,
            size,
            imageSha256: poseHash,
            ...(visualVerdict ? { visualVerdict } : {}),
            ...(gapInput ? { gapInput } : {}),
            ...(options.seamBandPx !== undefined
              ? { seamBandPx: options.seamBandPx }
              : {}),
          });

          const rowMap = new Map(evalRes.rows.map((r) => [r.id, r]));
          const setFromRow = (
            rowId: string,
            key: Parameters<typeof rowMap.get>[0],
          ) => {
            const r = rowMap.get(key);
            if (!r) return;
            const safeVal =
              typeof r.value === "number" && !Number.isFinite(r.value)
                ? null
                : r.value;
            updateRow(rowId, {
              value: safeVal,
              status: r.passed ? "pass" : "fail",
              ...(r.reason ? { reason: r.reason } : {}),
            });
          };

          setFromRow(`${ch.id}:${sub}:rest-difference`, "rest-difference");
          setFromRow(`${ch.id}:${sub}:unclaimed-pixels`, "unclaimed-pixels");
          setFromRow(`${ch.id}:${sub}:parts-missed`, "parts-missed");
          setFromRow(
            `${ch.id}:${sub}:left-right-swapped`,
            "left-right-swapped",
          );
          setFromRow(`${ch.id}:${sub}:wrong-part-share`, "wrong-part-share");
          setFromRow(`${ch.id}:${sub}:in-place`, "in-place");
          setFromRow(`${ch.id}:${sub}:joint-errors-shapes`, "joint-errors");

          if (corrError) {
            updateRow(`${ch.id}:${sub}:corrections`, {
              status: "not measured",
              reason: corrError,
            });
          } else {
            setFromRow(`${ch.id}:${sub}:corrections`, "corrections");
          }

          if (lookVerdictMissingOrInvalid) {
            updateRow(`${ch.id}:${sub}:parts-look`, {
              value: "not looked at yet",
              status: "not measured",
              reason: lookVerdictMissingOrInvalid,
            });
          } else {
            setFromRow(`${ch.id}:${sub}:parts-look`, "parts-look");
          }

          if (!rigBuild.ok) {
            updateRow(`${ch.id}:${sub}:gaps`, {
              value: null,
              status: "fail",
              reason: `rig build failed: ${rigBuild.reason}`,
            });
          } else {
            setFromRow(`${ch.id}:${sub}:gaps`, "gaps");
          }
        } catch (err) {
          const reason = `rig evaluation error: ${err instanceof Error ? err.message : String(err)}`;
          for (const m of [
            "rest-difference",
            "unclaimed-pixels",
            "parts-missed",
            "left-right-swapped",
            "wrong-part-share",
            "gaps",
            "in-place",
            "joint-errors-shapes",
            "corrections",
          ]) {
            updateRow(`${ch.id}:${sub}:${m}`, {
              status: "not measured",
              reason,
            });
          }
        }
      }

      // Slice 10 joints evaluation on cutting pose
      const s10Path = join(cutAbs, "slice10-joints.json");
      if (!existsSync(s10Path)) {
        updateRow(`${ch.id}:${sub}:joint-errors-slice10`, {
          status: "not measured",
          reason: `missing ${cutRel}/slice10-joints.json`,
        });
      } else {
        try {
          const saved = Slice10JointsSavedSchema.parse(
            JSON.parse(readFileSync(s10Path, "utf8")),
          );
          const errs = measureJointErrors(
            marks.joints,
            saved.joints,
            characterHeight,
            REFIT_JOINT_LIMIT,
          );
          const decisionErrs = errs.filter((e) =>
            isDecisionJoint(e.jointId, ch.kind),
          );
          const allPresent =
            decisionErrs.length > 0 && decisionErrs.every((e) => !e.missing);
          const maxErr = decisionErrs.reduce(
            (m, e) =>
              Number.isFinite(e.errorShare)
                ? Math.max(m, e.errorShare)
                : Infinity,
            0,
          );
          updateRow(`${ch.id}:${sub}:joint-errors-slice10`, {
            value: Number.isFinite(maxErr) ? Number(maxErr.toFixed(4)) : null,
            status: allPresent ? "pass" : "fail",
            ...(!allPresent
              ? {
                  reason: decisionErrs
                    .filter((e) => e.missing)
                    .map((e) => e.reason ?? e.jointId)
                    .join("; "),
                }
              : {}),
            details: { jointErrors: errs },
          });
        } catch (err) {
          updateRow(`${ch.id}:${sub}:joint-errors-slice10`, {
            status: "not measured",
            reason: `invalid ${cutRel}/slice10-joints.json: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }

      // Slice 9 find-parts-names and find-parts-points evaluation
      for (const fpKind of [
        { file: "find-parts-names.json", rowKey: "slice9-find-parts-names" },
        { file: "find-parts-points.json", rowKey: "slice9-find-parts-points" },
      ] as const) {
        const fpAbs = join(cutAbs, fpKind.file);
        const chk = await verifyFindPartsOnDisk(outputDir, fpAbs, {
          width: size,
          height: size,
        });
        if (!chk.valid) {
          updateRow(`${ch.id}:${sub}:${fpKind.rowKey}`, {
            status: "not measured",
            reason: chk.reason,
          });
        } else {
          const producedMasks: Record<string, Uint8Array> = {};
          for (const p of chk.saved.parts) {
            producedMasks[normalizePartId(p.name, ch.kind)] =
              await loadGrayscaleMaskAsRgba(
                join(outputDir, p.claimedMaskRelPath),
              );
          }
          const reqParts = CHARACTER_KINDS[ch.kind].requiredParts;
          const missed = measurePartsMissed(reqParts, producedMasks);
          const [lName, rName] = CHARACTER_KINDS[ch.kind].limbPair;
          const mL = markedMasks[lName];
          const mR = markedMasks[rName];
          const swapped =
            mL && mR
              ? measureLeftRightSwapped(
                  mL,
                  mR,
                  producedMasks[lName],
                  producedMasks[rName],
                )
              : false;
          const unclaimedShare =
            chk.saved.foregroundArea > 0
              ? chk.saved.unclaimed.area / chk.saved.foregroundArea
              : 1;
          const passed =
            missed.length === 0 && !swapped && unclaimedShare < 0.02;
          updateRow(`${ch.id}:${sub}:${fpKind.rowKey}`, {
            value: Number(unclaimedShare.toFixed(4)),
            status: passed ? "pass" : "fail",
            ...(!passed
              ? {
                  reason: [
                    ...(missed.length > 0
                      ? [`missed: ${missed.join(", ")}`]
                      : []),
                    ...(swapped ? ["left-right swapped"] : []),
                    ...(unclaimedShare >= 0.02
                      ? [
                          `unclaimed ${(unclaimedShare * 100).toFixed(2)}% >= 2%`,
                        ]
                      : []),
                  ].join("; "),
                }
              : {}),
            details: {
              foregroundArea: chk.saved.foregroundArea,
              unclaimedArea: chk.saved.unclaimed.area,
              missed,
              swapped,
            },
          });
        }
      }
    }

    // 2. Cutting-pose refit pair: cut-1 -> cut-2
    {
      const pairId = `${ch.id}:cut-1-vs-cut-2`;
      const row1 = `${ch.id}:cut-1-vs-cut-2:refit-outline-rect`;
      const row2 = `${ch.id}:cut-1-vs-cut-2:refit-slice10-model`;
      const c1 = cutContext[1];
      const c2 = cutContext[2];

      if (
        !c1.posePic ||
        !c1.outline ||
        !c1.marks ||
        !c2.posePic ||
        !c2.outline ||
        !c2.marks
      ) {
        const reason = `missing cut-1 or cut-2 pose, outline, or valid marks for ${pairId}`;
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
      } else {
        const base =
          c1.rig && c1.allJoints
            ? { rig: c1.rig, allJoints: c1.allJoints }
            : buildSingleBodyRigFromMarks({
                character: ch,
                picture: c1.posePic,
                outline: c1.outline,
                marks: c1.marks,
              });
        const oldRect = extractVisibleMaskAndRect(c1.outline).rect;
        const newRect = extractVisibleMaskAndRect(c2.outline).rect;
        const cutout2 = buildCutoutRgba(c2.posePic, c2.outline);
        const changedHeight = Math.max(1, newRect.height);

        // Way 1: outline-rect moved joints
        if (
          oldRect.width <= 0 ||
          oldRect.height <= 0 ||
          newRect.width <= 0 ||
          newRect.height <= 0
        ) {
          updateRow(row1, {
            status: "not measured",
            reason: `empty outline for ${pairId}`,
          });
        } else {
          const moved = moveJointsByOutlineRect(
            base.allJoints,
            oldRect,
            newRect,
          );
          const eval1 = evaluateRefitPair({
            pairId,
            kind: ch.kind,
            previousRig: base.rig,
            oldOutline: c1.outline,
            newOutline: c2.outline,
            newPicture: cutout2,
            newVariant: makeVariant(
              `${pairId}-w1`,
              cutout2.width,
              cutout2.height,
            ),
            placedJoints: moved,
            markedChangedJoints: c2.marks.joints,
            changedCharacterHeight: changedHeight,
            bandScale: cutout2.width / 1024,
            stepDeg,
          });
          refitPairsWay1.push(eval1);
          updateRow(row1, {
            value: Number.isFinite(eval1.refitNumber)
              ? Number(eval1.refitNumber.toFixed(4))
              : null,
            status: !eval1.measurable
              ? "not measured"
              : eval1.bad
                ? "fail"
                : "pass",
            ...(eval1.badReasons.length > 0
              ? { reason: eval1.badReasons.join("; ") }
              : {}),
            details: {
              unalignedRefitNumber: eval1.unalignedRefitNumber,
              leftRightSwapped: eval1.leftRightSwapped,
              maxNewGapPixels: eval1.gapCheck.maxNewGapPixels,
              markedMaxNewGapPixels: eval1.markedGapCheck.maxNewGapPixels,
              gapByJoint: eval1.gapComparison.perJoint,
            },
          });
        }

        // Way 2: Slice 10 model joints on cut-2
        const s10Cut2Path = join(
          outputDir,
          `stage-b/${ch.id}/cut-2/slice10-joints.json`,
        );
        if (!existsSync(s10Cut2Path)) {
          updateRow(row2, {
            status: "not measured",
            reason: `missing stage-b/${ch.id}/cut-2/slice10-joints.json`,
          });
        } else {
          try {
            const saved = Slice10JointsSavedSchema.parse(
              JSON.parse(readFileSync(s10Cut2Path, "utf8")),
            );
            const eval2 = evaluateRefitPair({
              pairId,
              kind: ch.kind,
              previousRig: base.rig,
              oldOutline: c1.outline,
              newOutline: c2.outline,
              newPicture: cutout2,
              newVariant: makeVariant(
                `${pairId}-w2`,
                cutout2.width,
                cutout2.height,
              ),
              placedJoints: saved.joints,
              ...(saved.tips ? { placedTips: saved.tips } : {}),
              markedChangedJoints: c2.marks.joints,
              changedCharacterHeight: changedHeight,
              bandScale: cutout2.width / 1024,
              stepDeg,
            });
            refitPairsWay2.push(eval2);
            updateRow(row2, {
              value: Number.isFinite(eval2.refitNumber)
                ? Number(eval2.refitNumber.toFixed(4))
                : null,
              status: !eval2.measurable
                ? "not measured"
                : eval2.bad
                  ? "fail"
                  : "pass",
              ...(eval2.badReasons.length > 0
                ? { reason: eval2.badReasons.join("; ") }
                : {}),
              details: {
                unalignedRefitNumber: eval2.unalignedRefitNumber,
                leftRightSwapped: eval2.leftRightSwapped,
                maxNewGapPixels: eval2.gapCheck.maxNewGapPixels,
                markedMaxNewGapPixels: eval2.markedGapCheck.maxNewGapPixels,
                gapByJoint: eval2.gapComparison.perJoint,
              },
            });
          } catch (err) {
            updateRow(row2, {
              status: "not measured",
              reason: `invalid cut-2 slice10-joints.json: ${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
      }
    }

    // 3. Changed-artwork refit pairs: finished -> redraw-1 and finished -> redraw-2
    const finishedRel = accepted[ch.id] ?? `stage-a/${ch.id}/finished.png`;
    const finishedAbs = join(outputDir, finishedRel);
    const finishedOutlineAbs = join(outputDir, `stage-a/${ch.id}/outline.png`);
    const finishedMarksRes = await readAndVerifyMarksFile({
      baseDir: outputDir,
      marksRelPath: `stage-a/${ch.id}/marks.json`,
      expectedCharacterId: ch.id,
      expectedKind: ch.kind,
      expectedMode: "joints-only",
      expectedImageRelPath: finishedRel,
      requireTail: ch.hasTail,
      requireProp: false,
    });

    let finishedBase:
      | {
          outline: OutlineSource;
          oldRect: ReturnType<typeof extractVisibleMaskAndRect>["rect"];
          rig: Rig;
          allJoints: Record<string, Point2D>;
        }
      | undefined;
    let finishedErr: string | undefined;

    if (!existsSync(finishedAbs)) {
      finishedErr = `missing finished picture: ${finishedRel}`;
    } else if (!existsSync(finishedOutlineAbs)) {
      finishedErr = `missing finished outline: stage-a/${ch.id}/outline.png`;
    } else if (!finishedMarksRes.valid) {
      finishedErr = `invalid finished marks (${finishedMarksRes.path}): ${finishedMarksRes.errors.join("; ")}`;
    } else {
      try {
        const finPic = await loadRgbaPicture(finishedAbs);
        const finOutline = await loadOutlineSource(finishedOutlineAbs);
        const oldRect = extractVisibleMaskAndRect(finOutline).rect;
        if (oldRect.width <= 0 || oldRect.height <= 0) {
          finishedErr = `finished outline has no visible pixels: stage-a/${ch.id}/outline.png`;
        } else {
          const built = buildSingleBodyRigFromMarks({
            character: ch,
            picture: finPic,
            outline: finOutline,
            marks: finishedMarksRes.marks,
          });
          finishedBase = {
            outline: finOutline,
            oldRect,
            rig: built.rig,
            allJoints: built.allJoints,
          };
        }
      } catch (err) {
        finishedErr = `unreadable finished picture/outline: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    for (const redrawIdx of [1, 2] as const) {
      const sub = `redraw-${String(redrawIdx)}`;
      const pairId = `${ch.id}:${sub}`;
      const row1 = `${ch.id}:${sub}:refit-outline-rect`;
      const row2 = `${ch.id}:${sub}:refit-slice10-model`;

      if (!finishedBase) {
        const reason = finishedErr ?? "missing finished reference";
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
        continue;
      }

      const redrawRel = `stage-b/${ch.id}/${sub}`;
      const changedRel = `${redrawRel}/changed.png`;
      const changedAbs = join(outputDir, changedRel);
      const changedOutlineAbs = join(outputDir, `${redrawRel}/outline.png`);
      const redrawEntry = manifest.entries[`stage-b-${ch.id}-${sub}`];

      const changedMarksRes = await readAndVerifyMarksFile({
        baseDir: outputDir,
        marksRelPath: `${redrawRel}/marks.json`,
        expectedCharacterId: ch.id,
        expectedKind: ch.kind,
        expectedMode: "joints-only",
        expectedImageRelPath: changedRel,
        requireTail: ch.hasTail,
        requireProp: false,
        ...(redrawEntry?.status === "completed"
          ? { expectedNotBeforeIso: redrawEntry.completedAt }
          : {}),
      });

      if (!existsSync(changedAbs)) {
        const reason = `missing changed picture: ${changedRel}`;
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
        continue;
      }
      if (!existsSync(changedOutlineAbs)) {
        const reason = `missing changed outline: ${redrawRel}/outline.png`;
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
        continue;
      }
      if (!changedMarksRes.valid) {
        const reason = `invalid changed marks (${changedMarksRes.path}): ${changedMarksRes.errors.join("; ")}`;
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
        continue;
      }

      let changedPic: RgbaPicture;
      let changedOutline: OutlineSource;
      try {
        changedPic = await loadRgbaPicture(changedAbs);
        changedOutline = await loadOutlineSource(changedOutlineAbs);
      } catch (err) {
        const reason = `unreadable ${redrawRel}: ${err instanceof Error ? err.message : String(err)}`;
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
        continue;
      }

      const newRect = extractVisibleMaskAndRect(changedOutline).rect;
      if (newRect.width <= 0 || newRect.height <= 0) {
        const reason = `changed outline has no visible pixels: ${redrawRel}/outline.png`;
        updateRow(row1, { status: "not measured", reason });
        updateRow(row2, { status: "not measured", reason });
        continue;
      }

      const cutout = buildCutoutRgba(changedPic, changedOutline);
      const changedHeight = Math.max(1, newRect.height);

      // Way 1: outline-rect moved joints
      const moved = moveJointsByOutlineRect(
        finishedBase.allJoints,
        finishedBase.oldRect,
        newRect,
      );
      const eval1 = evaluateRefitPair({
        pairId,
        kind: ch.kind,
        previousRig: finishedBase.rig,
        oldOutline: finishedBase.outline,
        newOutline: changedOutline,
        newPicture: cutout,
        newVariant: makeVariant(`${pairId}-w1`, cutout.width, cutout.height),
        placedJoints: moved,
        markedChangedJoints: changedMarksRes.marks.joints,
        changedCharacterHeight: changedHeight,
        bandScale: cutout.width / 1024,
        stepDeg,
      });
      refitPairsWay1.push(eval1);
      updateRow(row1, {
        value: Number.isFinite(eval1.refitNumber)
          ? Number(eval1.refitNumber.toFixed(4))
          : null,
        status: !eval1.measurable
          ? "not measured"
          : eval1.bad
            ? "fail"
            : "pass",
        ...(eval1.badReasons.length > 0
          ? { reason: eval1.badReasons.join("; ") }
          : {}),
        details: {
          unalignedRefitNumber: eval1.unalignedRefitNumber,
          leftRightSwapped: eval1.leftRightSwapped,
          maxNewGapPixels: eval1.gapCheck.maxNewGapPixels,
          markedMaxNewGapPixels: eval1.markedGapCheck.maxNewGapPixels,
          gapByJoint: eval1.gapComparison.perJoint,
        },
      });

      // Way 2: Slice 10 model joints
      const s10Path = join(outputDir, `${redrawRel}/slice10-joints.json`);
      if (!existsSync(s10Path)) {
        updateRow(row2, {
          status: "not measured",
          reason: `missing ${redrawRel}/slice10-joints.json`,
        });
      } else {
        try {
          const saved = Slice10JointsSavedSchema.parse(
            JSON.parse(readFileSync(s10Path, "utf8")),
          );
          const eval2 = evaluateRefitPair({
            pairId,
            kind: ch.kind,
            previousRig: finishedBase.rig,
            oldOutline: finishedBase.outline,
            newOutline: changedOutline,
            newPicture: cutout,
            newVariant: makeVariant(
              `${pairId}-w2`,
              cutout.width,
              cutout.height,
            ),
            placedJoints: saved.joints,
            ...(saved.tips ? { placedTips: saved.tips } : {}),
            markedChangedJoints: changedMarksRes.marks.joints,
            changedCharacterHeight: changedHeight,
            bandScale: cutout.width / 1024,
            stepDeg,
          });
          refitPairsWay2.push(eval2);
          updateRow(row2, {
            value: Number.isFinite(eval2.refitNumber)
              ? Number(eval2.refitNumber.toFixed(4))
              : null,
            status: !eval2.measurable
              ? "not measured"
              : eval2.bad
                ? "fail"
                : "pass",
            ...(eval2.badReasons.length > 0
              ? { reason: eval2.badReasons.join("; ") }
              : {}),
            details: {
              unalignedRefitNumber: eval2.unalignedRefitNumber,
              leftRightSwapped: eval2.leftRightSwapped,
              maxNewGapPixels: eval2.gapCheck.maxNewGapPixels,
              markedMaxNewGapPixels: eval2.markedGapCheck.maxNewGapPixels,
              gapByJoint: eval2.gapComparison.perJoint,
            },
          });
        } catch (err) {
          updateRow(row2, {
            status: "not measured",
            reason: `invalid ${redrawRel}/slice10-joints.json: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    }
  }

  // 4. Derive cohort refit limits across all 36 unique expected pairs (full-cohort runs)
  if (includeCohort) {
    for (const cohort of [
      {
        rowId: "cohort:all-36-pairs:refit-limit-outline-rect",
        pairs: refitPairsWay1,
      },
      {
        rowId: "cohort:all-36-pairs:refit-limit-slice10-model",
        pairs: refitPairsWay2,
      },
    ] as const) {
      const derived = deriveRefitLimit(cohort.pairs, {
        expectedPairIds: EXPECTED_REFIT_PAIR_IDS,
      });
      if (derived.status === "incomplete-cohort") {
        const missingAll = [
          ...derived.missingPairIds,
          ...derived.unmeasurablePairIds,
        ];
        updateRow(cohort.rowId, {
          value: null,
          status: "not measured",
          reason: `incomplete cohort (${String(derived.presentCount)}/${String(derived.expectedCount)} measurable): missing/unmeasurable ${missingAll.join(", ")}`,
          details: {
            missingPairIds: derived.missingPairIds,
            unmeasurablePairIds: derived.unmeasurablePairIds,
            duplicatePairIds: derived.duplicatePairIds,
          },
        });
      } else if (derived.status === "no-good-refit-left") {
        updateRow(cohort.rowId, {
          value: null,
          status: "fail",
          reason: `no good refit left below lowest bad refit (${derived.lowestBadRefit.toFixed(4)})`,
          details: { lowestBadRefit: derived.lowestBadRefit },
        });
      } else if (derived.status === "all-good") {
        updateRow(cohort.rowId, {
          value: Number(derived.limit.toFixed(4)),
          status: "pass",
          reason: derived.note,
          details: { highestGoodObserved: derived.highestGoodObserved },
        });
      } else {
        updateRow(cohort.rowId, {
          value: Number(derived.limit.toFixed(4)),
          status: "pass",
          details: {
            highestGoodBelowLimit: derived.highestGoodBelowLimit,
            lowestBadRefit: derived.lowestBadRefit,
            goodBelowCount: derived.goodBelowLimit.length,
            badCount: derived.badCases.length,
          },
        });
      }
    }
  }

  return finalize(true);
}
