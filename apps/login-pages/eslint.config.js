import { productBoundaries } from "@slotbench/lint/product-boundaries";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["dist/", ".preview/", "test-results/"]),
  productBoundaries("shared"),
  tseslint.configs.recommended,
  {
    files: ["**/*.ts", "eslint.config.js"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: { "@typescript-eslint/no-unsafe-type-assertion": "error" },
  },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
);
