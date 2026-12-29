import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRig } from "@slotbench/motion/build";
import type { VariantRef } from "@slotbench/scene";
import sharp from "sharp";
import type { RegionPlace, RgbaPicture } from "./gaps.js";
import { evaluateWholePicture, type Point2D } from "./measurements.js";
import { FIXED_RIGBUILD_OPTIONS, tryBuildRigFromDir } from "./rigbuild.js";

const DEFAULT_PARTS_2_ROOT = "C:\\code\\animatica-character-parts-2";

async function saveEnlargedRestVsTurnedCrop(
  restRgba: Uint8Array,
  turnedRgba: Uint8Array,
  size: number,
  place: RegionPlace,
  outPath: string,
  pad = 32,
  scale = 4,
): Promise<void> {
  const x0 = Math.max(0, place.minX - pad);
  const y0 = Math.max(0, place.minY - pad);
  const x1 = Math.min(size - 1, place.maxX + pad);
  const y1 = Math.min(size - 1, place.maxY + pad);
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const dividerW = 4;
  const outW = cw * scale * 2 + dividerW;
  const outH = ch * scale;
  const out = new Uint8Array(outW * outH * 4);

  // Fill bright background (#fde047) and dark divider (#0f172a)
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const idx = (y * outW + x) * 4;
      if (x >= cw * scale && x < cw * scale + dividerW) {
        out[idx] = 15;
        out[idx + 1] = 23;
        out[idx + 2] = 42;
        out[idx + 3] = 255;
      } else {
        out[idx] = 253;
        out[idx + 1] = 224;
        out[idx + 2] = 71;
        out[idx + 3] = 255;
      }
    }
  }

  const paintPanel = (src: Uint8Array, offsetX: number) => {
    for (let sy = 0; sy < ch; sy++) {
      for (let sx = 0; sx < cw; sx++) {
        const si = ((y0 + sy) * size + (x0 + sx)) * 4;
        const a = (src[si + 3] ?? 0) / 255;
        if (a <= 0) continue;
        const r = Math.round((src[si] ?? 0) * a + 253 * (1 - a));
        const g = Math.round((src[si + 1] ?? 0) * a + 224 * (1 - a));
        const b = Math.round((src[si + 2] ?? 0) * a + 71 * (1 - a));
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const di =
              ((sy * scale + dy) * outW + (offsetX + sx * scale + dx)) * 4;
            out[di] = r;
            out[di + 1] = g;
            out[di + 2] = b;
            out[di + 3] = 255;
          }
        }
      }
    }
  };

  paintPanel(restRgba, 0);
  paintPanel(turnedRgba, cw * scale + dividerW);

  await sharp(out, { raw: { width: outW, height: outH, channels: 4 } })
    .png()
    .toFile(outPath);
}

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
  let worstGapCropPath: string | null = null;
  let worstNotchPath: string | null = null;
  let worstNotchCropPath: string | null = null;
  if (evalRes.gaps) {
    mkdirSync(worstOutDir, { recursive: true });
    if (evalRes.gaps.worstStep?.rendered) {
      worstGapPath = join(
        worstOutDir,
        `${character}-worst-gap-${evalRes.gaps.worstStep.boneId}-${evalRes.gaps.worstStep.angleDeg}.png`,
      );
      await sharp(evalRes.gaps.worstStep.rendered, {
        raw: { width: N, height: N, channels: 4 },
      })
        .png()
        .toFile(worstGapPath);
      if (evalRes.gaps.worstStep.newGapPlace) {
        worstGapCropPath = join(
          worstOutDir,
          `${character}-worst-gap-${evalRes.gaps.worstStep.boneId}-${evalRes.gaps.worstStep.angleDeg}-crop.png`,
        );
        await saveEnlargedRestVsTurnedCrop(
          restPic.data,
          evalRes.gaps.worstStep.rendered,
          N,
          evalRes.gaps.worstStep.newGapPlace,
          worstGapCropPath,
        );
      }
    }
    if (evalRes.gaps.worstNotchStep?.rendered) {
      worstNotchPath = join(
        worstOutDir,
        `${character}-worst-notch-${evalRes.gaps.worstNotchStep.boneId}-${evalRes.gaps.worstNotchStep.angleDeg}.png`,
      );
      await sharp(evalRes.gaps.worstNotchStep.rendered, {
        raw: { width: N, height: N, channels: 4 },
      })
        .png()
        .toFile(worstNotchPath);
      if (evalRes.gaps.worstNotchStep.openNotchPlace) {
        worstNotchCropPath = join(
          worstOutDir,
          `${character}-worst-notch-${evalRes.gaps.worstNotchStep.boneId}-${evalRes.gaps.worstNotchStep.angleDeg}-crop.png`,
        );
        await saveEnlargedRestVsTurnedCrop(
          restPic.data,
          evalRes.gaps.worstNotchStep.rendered,
          N,
          evalRes.gaps.worstNotchStep.openNotchPlace,
          worstNotchCropPath,
        );
      }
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
          maxNewGapWidthPx: evalRes.gaps.maxNewGapWidthPx,
          poseSpacePixels: evalRes.gaps.poseSpacePixels,
          openNotchPixels: evalRes.gaps.openNotchPixels,
          stepsChecked: evalRes.gaps.stepsChecked,
          worstStep: evalRes.gaps.worstStep
            ? {
                boneId: evalRes.gaps.worstStep.boneId,
                angleDeg: evalRes.gaps.worstStep.angleDeg,
                maxNewGapPixels: evalRes.gaps.worstStep.maxNewGapPixels,
                maxNewGapWidthPx: evalRes.gaps.worstStep.maxNewGapWidthPx,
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
                maxNewGapWidthPx: evalRes.gaps.worstNotchStep.maxNewGapWidthPx,
              }
            : null,
          worstGapPath,
          worstGapCropPath,
          worstNotchPath,
          worstNotchCropPath,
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
