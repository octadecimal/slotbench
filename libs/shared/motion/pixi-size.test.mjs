import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "vite";

test("the compiled Pixi entry adds at most 6 KB gzip", async (t) => {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: true,
      lib: {
        entry: fileURLToPath(import.meta.resolve("@slotbench/motion/pixi")),
        formats: ["es"],
      },
      rolldownOptions: { external: ["pixi.js"] },
    },
  });
  const bytes = [result]
    .flat()
    .flatMap(({ output }) => output)
    .filter(({ type }) => type === "chunk")
    .reduce((total, { code }) => total + gzipSync(code).byteLength, 0);
  t.diagnostic(`${bytes} bytes gzip above PixiJS`);
  assert.ok(bytes > 0 && bytes <= 6000, `Expected 1–6000 bytes, got ${bytes}`);
});
