import eslint from "@eslint/js";
import { productBoundaries } from "@slotbench/lint/product-boundaries";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  { ignores: ["dist/**"] },
  // The demo and browser checks exercise the compiled public exports.
  productBoundaries("shared", ["^@slotbench/motion(/pixi)?$"]),
  { linterOptions: { noInlineConfig: true } },
  {
    files: ["**/*.ts"],
    extends: [
      eslint.configs.recommended,
      tseslint.configs.recommendedTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-unsafe-type-assertion": "error",
    },
  },
]);
