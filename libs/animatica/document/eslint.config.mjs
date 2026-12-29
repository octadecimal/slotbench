import eslint from "@eslint/js";
import { productBoundaries } from "@slotbench/lint/product-boundaries";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  { ignores: ["dist/**"] },
  productBoundaries("animatica"),
  { linterOptions: { noInlineConfig: true } },
  {
    files: ["**/*.ts"],
    extends: [eslint.configs.recommended, tseslint.configs.strictTypeChecked],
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
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*", "react", "react/*"],
              message:
                "libs/animatica/document must use no React, browser API, or Node API.",
            },
          ],
        },
      ],
    },
  },
]);
