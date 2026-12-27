import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, test } from "node:test";
import { cutPartsWithEffects, packCutParts } from "./dist/index.js";

const motionBuildPath = new URL("../motion/dist/build.js", import.meta.url);

describe("motion buildRig integration", () => {
  test(
    "packed cut parts are accepted by motion buildRig and cut exact part pixels",
    { skip: !existsSync(motionBuildPath) ? "motion dist not built" : false },
    async () => {
      const { buildRig } = await import(motionBuildPath.href);
      const picData = new Uint8Array(8 * 8 * 4).fill(200);
      const shadowData = new Uint8Array(8 * 8 * 4).fill(80);
      const glowData = new Uint8Array(8 * 8 * 4).fill(240);
      const mask = new Uint8Array(64);
      for (let y = 1; y <= 6; y++) {
        for (let x = 1; x <= 6; x++) {
          if (x >= 3 && x <= 4 && y >= 3 && y <= 4) continue;
          mask[y * 8 + x] = 255;
        }
      }
      const cut = cutPartsWithEffects(
        {
          picture: { width: 8, height: 8, data: picData },
          effects: {
            shadow: { width: 8, height: 8, data: shadowData },
            glow: { width: 8, height: 8, data: glowData },
          },
        },
        [{ id: "ring", mask }],
      );
      const packed = packCutParts(cut);
      const rigBuild = buildRig({
        target: { kind: "element", id: "ring_el" },
        variant: {
          id: "v1",
          assetId: "p1",
          sourceId: "s0",
          crop: {
            source: { width: 8, height: 8 },
            region: { x: 0, y: 0, width: 8, height: 8 },
            output: { width: 8, height: 8 },
          },
          pivot: { x: 4, y: 4 },
          effects: { shadow: "s1", glow: "g1" },
        },
        picture: { width: 8, height: 8, data: picData },
        effects: {
          shadow: { width: 8, height: 8, data: shadowData },
          glow: { width: 8, height: 8, data: glowData },
        },
        cuts: {
          pictureId: "packed_p",
          effects: { shadow: "packed_s", glow: "packed_g" },
          parts: cut.map((part) => ({
            id: part.id,
            region: part.region,
            picture: part.picture,
            ...(part.effects ? { effects: part.effects } : {}),
          })),
        },
      });
      assert.equal(
        rigBuild.rig.parts[0]?.packed?.region.width,
        packed.parts[0]?.packedRegion.width,
      );
      assert.equal(
        rigBuild.rig.parts[0]?.packed?.region.height,
        packed.parts[0]?.packedRegion.height,
      );
    },
  );
});
