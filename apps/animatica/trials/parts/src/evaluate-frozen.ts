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

  // Diagnostic masks from retained parts (exclusive by draw order) and rig joints
  const markedMasks: Record<string, Uint8Array> = {};
  for (const p of outputs.rig.parts) {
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
    visualVerdict: {
      imageSha256: poseHash,
      reviewer: "trial-frozen",
      sentence: "Frozen reference judged good by eye in the trial.",
      passed: true,
    },
    gapInput: {
      rig: builtMotion.rig,
      partPictures,
      restPicture: restPic,
      size: N,
      stepDeg: 5,
      bandScale: 1,
    },
  });

  let worstStepPath: string | null = null;
  if (evalRes.gaps && !evalRes.gaps.passed && evalRes.gaps.worstStep) {
    mkdirSync(worstOutDir, { recursive: true });
    worstStepPath = join(
      worstOutDir,
      `${character}-worst-${evalRes.gaps.worstStep.boneId}-${evalRes.gaps.worstStep.angleDeg}.png`,
    );
    await sharp(evalRes.gaps.worstStep.rendered, {
      raw: { width: N, height: N, channels: 4 },
    })
      .png()
      .toFile(worstStepPath);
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
              }
            : null,
          worstStepPath,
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
