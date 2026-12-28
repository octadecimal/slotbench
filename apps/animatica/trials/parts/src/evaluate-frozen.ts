import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRig } from "@slotbench/motion/build";
import type { VariantRef } from "@slotbench/scene";
import sharp from "sharp";
import type { RgbaPicture } from "./gaps.js";
import { evaluateWholePicture, type Point2D } from "./measurements.js";
import { FIXED_RIGBUILD_OPTIONS, tryBuildRigFromDir } from "./rigbuild.js";

const DEFAULT_PARTS_2_ROOT = "C:\\code\\animatica-character-parts-2";

async function evaluateFrozenOne(
  parts2Root: string,
  character: "frog-soft2" | "raccoon-soft2",
  worstOutDir: string,
) {
  const dir = join(parts2Root, character);
  const res = await tryBuildRigFromDir(dir, FIXED_RIGBUILD_OPTIONS);
  if (!res.ok) {
    throw new Error(`Frozen ${character} failed rigbuild: ${res.reason}`);
  }
  const { outputs } = res;
  const N = 1024;

  const restPic: RgbaPicture = {
    width: N,
    height: N,
    data: new Uint8Array(outputs.original),
  };

  const partPictures: Record<string, RgbaPicture> = {};
  for (const p of outputs.rig.parts) {
    const buf = outputs.retainedParts[p.id];
    if (buf) {
      partPictures[p.id] = { width: N, height: N, data: new Uint8Array(buf) };
    }
  }

  const variant: VariantRef = {
    id: `${character}-v1`,
    assetId: `${character}-asset`,
    sourceId: `${character}-src`,
    crop: {
      source: { width: N, height: N },
      region: { x: 0, y: 0, width: N, height: N },
      output: { width: N, height: N },
    },
    pivot: { x: N / 2, y: N / 2 },
  };

  const builtMotion = buildRig({
    target: { kind: "element", id: character },
    variant,
    picture: restPic,
    bones: outputs.rig.bones.map((b) => ({
      id: b.id,
      name: b.name,
      joint: { x: b.joint[0], y: b.joint[1] },
      tip: { x: b.tip[0], y: b.tip[1] },
      ...(b.parentId ? { parentId: b.parentId } : {}),
    })),
    cuts: {
      pictureId: `${character}-packed`,
      parts: outputs.rig.parts.map((p) => ({
        id: p.id,
        region: { x: 0, y: 0, width: N, height: N },
        picture: partPictures[p.id]!,
        boneIds: p.bones,
      })),
    },
  });

  // Diagnostic masks from retained parts (exclusive by draw order; body-back is never marked)
  const markedMasks: Record<string, Uint8Array> = {};
  for (const p of outputs.rig.parts) {
    if (p.id === "body-back") continue;
    const buf = outputs.retainedParts[p.id];
    if (!buf) continue;
    const m = new Uint8Array(N * N);
    for (let i = 0; i < N * N; i++) {
      m[i] = (buf[i * 4 + 3] ?? 0) > 24 ? 1 : 0;
    }
    markedMasks[p.id] = m;
  }

  const joints: Record<string, Point2D> = {};
  for (const b of outputs.rig.bones) {
    if (b.id === "head") joints["neck"] = b.joint;
    else if (b.id === "left-arm") joints["left-shoulder"] = b.joint;
    else if (b.id === "right-arm") joints["right-shoulder"] = b.joint;
    else if (b.id === "tail") joints["tail-root"] = b.joint;
  }

  const poseHash = createHash("sha256")
    .update(readFileSync(join(dir, "pose-1.png")))
    .digest("hex");

  const evalRes = evaluateWholePicture({
    rigBuild: res,
    kind: "upright",
    markedMasks,
    markedJoints: joints,
    actualJoints: joints,
    correctionCount: 0,
    size: N,
    imageSha256: poseHash,
    gapInput: {
      rig: builtMotion.rig,
      partPictures,
      restPicture: restPic,
      size: N,
      stepDeg: 5,
      bandScale: 1,
    },
  });

  let worstGapPath: string | null = null;
  let worstNotchPath: string | null = null;
  if (evalRes.gaps) {
    mkdirSync(worstOutDir, { recursive: true });
    if (evalRes.gaps.worstStep) {
      worstGapPath = join(
        worstOutDir,
        `${character}-worst-gap-${evalRes.gaps.worstStep.boneId}-${evalRes.gaps.worstStep.angleDeg}.png`,
      );
      await sharp(evalRes.gaps.worstStep.rendered, {
        raw: { width: N, height: N, channels: 4 },
      })
        .png()
        .toFile(worstGapPath);
    }
    if (evalRes.gaps.worstNotchStep) {
      worstNotchPath = join(
        worstOutDir,
        `${character}-worst-notch-${evalRes.gaps.worstNotchStep.boneId}-${evalRes.gaps.worstNotchStep.angleDeg}.png`,
      );
      await sharp(evalRes.gaps.worstNotchStep.rendered, {
        raw: { width: N, height: N, channels: 4 },
      })
        .png()
        .toFile(worstNotchPath);
    }
  }

  return {
    character,
    overallPassed: evalRes.overallPassed,
    rows: evalRes.rows,
    gapsSummary: evalRes.gaps
      ? {
          passed: evalRes.gaps.passed,
          maxNewGapPixels: evalRes.gaps.maxNewGapPixels,
          poseSpacePixels: evalRes.gaps.poseSpacePixels,
          openNotchPixels: evalRes.gaps.openNotchPixels,
          stepsChecked: evalRes.gaps.stepsChecked,
          worstStep: evalRes.gaps.worstStep
            ? {
                boneId: evalRes.gaps.worstStep.boneId,
                angleDeg: evalRes.gaps.worstStep.angleDeg,
                maxNewGapPixels: evalRes.gaps.worstStep.maxNewGapPixels,
                newGapPlace: evalRes.gaps.worstStep.newGapPlace,
                poseSpacePixels: evalRes.gaps.worstStep.poseSpacePixels,
                poseSpacePlace: evalRes.gaps.worstStep.poseSpacePlace,
                openNotchPixels: evalRes.gaps.worstStep.openNotchPixels,
                openNotchPlace: evalRes.gaps.worstStep.openNotchPlace,
              }
            : null,
          worstNotchStep: evalRes.gaps.worstNotchStep
            ? {
                boneId: evalRes.gaps.worstNotchStep.boneId,
                angleDeg: evalRes.gaps.worstNotchStep.angleDeg,
                openNotchPixels: evalRes.gaps.worstNotchStep.openNotchPixels,
                openNotchPlace: evalRes.gaps.worstNotchStep.openNotchPlace,
                poseSpacePixels: evalRes.gaps.worstNotchStep.poseSpacePixels,
                maxNewGapPixels: evalRes.gaps.worstNotchStep.maxNewGapPixels,
              }
            : null,
          worstGapPath,
          worstNotchPath,
        }
      : null,
  };
}

const isEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  const root = process.argv[2] ?? DEFAULT_PARTS_2_ROOT;
  const outDir =
    process.argv[3] ??
    join(
      resolve(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "runs",
      "frozen-eval",
    );
  const frog = await evaluateFrozenOne(root, "frog-soft2", outDir);
  const raccoon = await evaluateFrozenOne(root, "raccoon-soft2", outDir);
  writeFileSync(
    join(outDir, "frozen-eval.json"),
    JSON.stringify({ frog, raccoon }, null, 2),
  );
  console.log(JSON.stringify({ frog, raccoon }, null, 2));
}
