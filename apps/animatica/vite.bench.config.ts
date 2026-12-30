import { cpSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig({
  base: "./",
  root: resolve(import.meta.dirname, "bench"),
  resolve: {
    conditions: ["@slotbench/source", ...defaultClientConditions],
  },
  cacheDir: resolve(import.meta.dirname, "node_modules/.vite/bench"),
  build: {
    outDir: resolve(import.meta.dirname, "dist-bench"),
    emptyOutDir: true,
  },
  plugins: [
    react(),
    {
      name: "bench-pocket-assets",
      writeBundle(options) {
        const outDir =
          options.dir ?? resolve(import.meta.dirname, "dist-bench");
        const pocket = resolve(
          import.meta.dirname,
          "../../libs/mechanaria/games/pocket-lines",
        );
        const target = resolve(outDir, "bench-pocket");
        mkdirSync(target, { recursive: true });
        cpSync(
          resolve(pocket, "scene/scene.json"),
          resolve(target, "scene.json"),
        );
        cpSync(resolve(pocket, "assets"), resolve(target, "assets"), {
          recursive: true,
        });
      },
    },
  ],
  preview: {
    host: "127.0.0.1",
    port: 5399,
    strictPort: true,
  },
});
