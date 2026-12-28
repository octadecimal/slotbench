import { resolve } from "node:path";
import { defineConfig } from "vite";
import { productMode } from "./products.ts";

export default defineConfig(({ mode }) => {
  const product = productMode(mode);
  return {
    root: resolve(import.meta.dirname, product),
    base: "/",
    build: {
      outDir: resolve(import.meta.dirname, "dist", product),
      emptyOutDir: true,
      assetsInlineLimit: 0,
      // Preserve the approved colors at their authored precision.
      cssMinify: false,
      modulePreload: false,
    },
  };
});
