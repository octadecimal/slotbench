import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { build } from "vite";

async function pageBytes(withMotion) {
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
          ${withMotion ? 'import { createRigDrawing } from "@slotbench/motion/pixi"; window.createRigDrawing = createRigDrawing;' : ""}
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
  return [result]
    .flat()
    .flatMap(({ output }) => output)
    .filter(({ type }) => type === "chunk")
    .reduce((total, { code }) => total + gzipSync(code).byteLength, 0);
}

test("the compiled Pixi entry adds at most 6 KB gzip", async (t) => {
  const base = await pageBytes(false);
  const rig = await pageBytes(true);
  const bytes = rig - base;
  t.diagnostic(`${bytes} bytes gzip above the PixiJS page (${rig} vs ${base})`);
  assert.ok(bytes > 0 && bytes <= 6000, `Expected 1–6000 bytes, got ${bytes}`);
});
