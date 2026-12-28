import { build } from "vite";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

for (const [entry, outName] of [
  ["judge-client.ts", "judge-client.js"],
  ["first-look-client.ts", "first-look-client.js"],
]) {
  await build({
    root: HERE,
    logLevel: "warn",
    build: {
      outDir: join(HERE, "dist"),
      emptyOutDir: false,
      lib: {
        entry: join(HERE, "src", entry),
        name: outName.replace(/[^a-zA-Z0-9]/g, "_"),
        formats: ["es"],
        fileName: () => outName,
      },
      rollupOptions: {
        external: [],
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });
}
