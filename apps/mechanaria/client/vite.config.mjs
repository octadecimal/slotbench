import process from "node:process";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { defaultClientConditions, defineConfig, normalizePath } from "vite";
import { gameFiles } from "./game-files.mjs";

export function fromCaller(path) {
  const cwd = process.env.NX_TASK_TARGET_PROJECT
    ? process.env.INIT_CWD
    : undefined;
  return resolve(cwd ?? process.cwd(), path);
}

export function requireDefaultGame() {
  if (process.env.MECHANARIA_GAME !== undefined) {
    throw new Error(
      "The cached build is for Pocket Lines. Use build-game with MECHANARIA_GAME and MECHANARIA_OUT.",
    );
  }
}

export async function clientConfig({
  folder,
  output,
  preview = false,
  standalone = false,
} = {}) {
  const serverPort = process.env.MECHANARIA_SERVER_PORT ?? 8180;
  const files = await gameFiles({ folder, preview, standalone });
  // An explicitly opened source folder is served only through the checked snapshot.
  const source =
    folder &&
    normalizePath(await realpath(folder)).replace(/[\\[\]{}()*?!+@]/g, "\\$&");
  return {
    root: import.meta.dirname,
    // Relative, so that the pages also work behind another address.
    base: "./",
    resolve: {
      conditions: ["@slotbench/source", ...defaultClientConditions],
    },
    publicDir: false,
    plugins: [files],
    build: {
      ...(output && { outDir: output, emptyOutDir: false }),
      rolldownOptions: {
        input: (standalone
          ? ["index.html"]
          : ["index.html", "workbench.html"]
        ).map((file) => resolve(import.meta.dirname, file)),
        treeshake: {
          moduleSideEffects(id) {
            return !/[\\/]libs[\\/]mechanaria[\\/]engine[\\/]core[\\/]/.test(
              id,
            );
          },
        },
        output: {
          codeSplitting: {
            includeDependenciesRecursively: false,
            groups: [
              {
                name: "engine",
                test(id) {
                  if (
                    /[\\/]libs[\\/](shared[\\/]motion|mechanaria[\\/]engine[\\/](frontend[\\/]src[\\/](motion[\\/]|systems[\\/]stage[\\/](motion|tall-clips|yardstick))|core[\\/]src[\\/](document[\\/]page\.ts|systems[\\/]frontend[\\/]stage[\\/]clips[\\/]|wire[\\/](weighted-draw|standalone|check-plan|round-rules|check)\.ts)))/.test(
                      id,
                    )
                  ) {
                    return false;
                  }
                  if (
                    /[\\/]pixi\.js[\\/]lib[\\/]filters[\\/]defaults[\\/]alpha[\\/]/.test(
                      id,
                    )
                  ) {
                    return false;
                  }
                  return (
                    id.includes("vite/preload-helper") ||
                    (/[\\/]node_modules[\\/]/.test(id) &&
                      !/browserAll|webworkerAll/.test(id)) ||
                    (/[\\/]libs[\\/]mechanaria[\\/]/.test(id) &&
                      !/game-check/.test(id)) ||
                    /[\\/]libs[\\/]shared[\\/]scene[\\/]/.test(id)
                  );
                },
              },
            ],
          },
        },
      },
      // Pixi alone is larger than the size that Vite warns about.
      chunkSizeWarningLimit: 1000,
    },
    server: {
      host: "127.0.0.1",
      port: Number(process.env.MECHANARIA_CLIENT_PORT ?? 5273),
      strictPort: true,
      allowedHosts: [".ts.net"],
      fs: {
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem,key,p12,pfx,cer,der}",
          ".npmrc",
          ".yarnrc.yml",
          "**/.git/**",
          "*.tar",
          ...(source ? [`${source}/**`] : []),
        ],
      },
      // The game's server. The page only ever asks its own address. Vite preview does too.
      proxy: { "/api": `http://127.0.0.1:${serverPort}` },
    },
  };
}

export default defineConfig(({ command, isPreview = false }) => {
  if (command === "build") requireDefaultGame();
  const game =
    command === "serve" && !isPreview ? process.env.MECHANARIA_GAME : undefined;
  const output = isPreview ? process.env.MECHANARIA_OUT : undefined;
  return clientConfig({
    folder: game === undefined ? undefined : fromCaller(game),
    output: output === undefined ? undefined : fromCaller(output),
    preview: isPreview,
  });
});
