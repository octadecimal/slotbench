import { cpSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";
import { sceneFolderPlugin } from "./server/index.ts";
import {
  configuredGameFolder,
  copies,
  ports,
  repository,
  served,
} from "./server/settings.ts";

// Only the mode "edit" opens the game's own folder, so a plain `vite` always works on a fresh copy.
// Each command has its own port and setting, so a shared `dev` port can never reach `edit`.
export default defineConfig(({ mode }) => {
  const edits = mode === "edit";
  const listensOn = ports()[edits ? "edit" : "dev"];
  return {
    base: "./",
    resolve: {
      conditions: ["@slotbench/source", ...defaultClientConditions],
    },
    cacheDir: `node_modules/.vite/${mode}`,
    plugins: [
      react(),
      {
        name: "bench-pocket-assets",
        writeBundle(options) {
          const outDir = options.dir ?? resolve(import.meta.dirname, "dist");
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
      ...(mode === "test"
        ? []
        : [
            sceneFolderPlugin({
              repository,
              gameFolder: configuredGameFolder(),
              copies: edits ? undefined : copies,
              listensOn,
            }),
          ]),
    ],
    server: {
      host: "127.0.0.1",
      port: listensOn.port,
      strictPort: true,
      fs: { allow: served },
    },
    preview: { host: "127.0.0.1", port: 5296, strictPort: true },
  };
});
