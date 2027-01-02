import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { build } from "vite";

async function pageBytes(withMotion, withReading = false) {
  const entry = "virtual:pixi-page";
  const result = await build({
    configFile: false,
    logLevel: "silent",
    plugins: [
      {
        name: "pixi-size-fixture",
        resolveId: (id) => (id === entry ? "\0" + id : undefined),
        load(id) {
          if (id !== "\0" + entry) return;
          return `
          import { Application, Sprite } from "pixi.js";
          import { BuiltScene, drawScene } from "@slotbench/scene";
          window.readScene = BuiltScene.parse.bind(BuiltScene);
          window.drawScene = drawScene;
          ${withMotion ? 'import { playMotion, createRigDrawing } from "@slotbench/motion/pixi"; import { markersBetween, clipEnd, scenePictures } from "@slotbench/motion"; window.motion = { playMotion, createRigDrawing, markersBetween, clipEnd, scenePictures };' : ""}
          ${withReading ? 'import { readMotion } from "@slotbench/motion"; window.readMotion = readMotion;' : ""}
          const app = new Application();
          await app.init();
          app.stage.addChild(new Sprite());
          document.body.append(app.canvas);
        `;
        },
      },
    ],
    build: {
      write: false,
      minify: true,
      rolldownOptions: { input: entry },
    },
  });
  const chunks = [result]
    .flat()
    .flatMap(({ output }) => output)
    .filter(({ type }) => type === "chunk");
  return {
    bytes: chunks.reduce(
      (total, { code }) => total + gzipSync(code).byteLength,
      0,
    ),
    schemas: chunks.flatMap(({ modules }) =>
      Object.entries(modules)
        .filter(
          ([id, module]) =>
            module.renderedLength &&
            /\/motion\/dist\/(clip|document|effect|frames|movement|place|rig|sequence)\.js$/.test(
              id,
            ),
        )
        .map(([id]) => id.split("/").at(-1)),
    ),
  };
}

test("the compiled Pixi player adds at most 14,053 bytes gzip", async (t) => {
  const { bytes: base } = await pageBytes(false);
  const { bytes: player, schemas } = await pageBytes(true);
  const { bytes: reader } = await pageBytes(true, true);
  const bytes = player - base;
  t.diagnostic(
    `${bytes} bytes gzip above PixiJS and scene reading (${player} vs ${base}). Document reading adds ${reader - player} bytes gzip.`,
  );
  // Since Slice 12 the player loads only when a scene has animation.
  // Raised from 12,500 to 13,700 B (Dec 29, 2026; measured 13,494 B without the coin):
  // the glow that shines around its picture without a filter, and about 200 bytes for Studio 10's live coin.
  // Raised from 13,700 to 13,900 B (Dec 29, 2026; measured 13,784 B): prebuilt sheet frames,
  // particle shapes, and pooled sheen filter prepared while loading.
  // Lowered from 13,900 to 13,863 B (Dec 30, 2026; measured 13,863 B, -35 B from 13,898 B):
  // compact Follower tuple, shared effect push, hoisted reelsId/looks/tau, and hoisted stream check.
  // Raised from 13,863 to 13,877 B (Dec 30, 2026; measured 13,877 B, +14 B):
  // restore highp on uInputSize, uOutputFrame, position, and vertex half in pixi/outline.ts.
  // Raised from 13,877 to 14,000 B (Dec 30, 2026; measured 14,000 B, +93 B for keepPictures + edge, +30 B for sway within the -35 B savings):
  // keepPictures mark for strength 0, particles born along top/bottom place edge, and horizontal swaying.
  // Raised from 14,000 to 14,046 B (measured +46 B) for a cached radial light texture and additive blending.
  // Raised from 14,046 to 14,053 B (measured +7 B): the player took in nothing. Scene reading grew by a
  // symbol's material, on both sides of the comparison, and the same player code packs 7 B worse beside it.
  assert.ok(
    bytes > 0 && bytes <= 14053,
    `Expected 1–14053 bytes, got ${bytes}`,
  );
  assert.deepEqual(schemas, [], "The player should tree-shake motion schemas");
});
