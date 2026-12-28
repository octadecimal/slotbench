import process from "node:process";
import { defaultClientConditions, defineConfig } from "vite";
import { gameFiles } from "./game-files.mjs";

const serverPort = process.env.MECHANARIA_SERVER_PORT ?? 8180;

export default defineConfig(async ({ command, isPreview }) => ({
  // Relative, so that the pages also work behind another address.
  base: "./",
  resolve: {
    conditions: ["@slotbench/source", ...defaultClientConditions],
  },
  publicDir: false,
  plugins: [
    await gameFiles({
      folder:
        command === "serve" && !isPreview
          ? process.env.MECHANARIA_GAME
          : undefined,
      preview: isPreview,
    }),
  ],
  build: {
    rolldownOptions: { input: ["index.html", "workbench.html"] },
    // Pixi alone is larger than the size that Vite warns about.
    chunkSizeWarningLimit: 1000,
  },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.MECHANARIA_CLIENT_PORT ?? 5273),
    strictPort: true,
    allowedHosts: [".ts.net"],
    // The game's server. The page only ever asks its own address. `vite preview` too.
    proxy: { "/api": `http://127.0.0.1:${serverPort}` },
  },
}));
