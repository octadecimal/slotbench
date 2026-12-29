import { resolve } from "node:path";
import eslint from "@eslint/js";
import { productBoundaries } from "@slotbench/lint/product-boundaries";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

const allowedPixiFiles = new Set([
  resolve(import.meta.dirname, "src/live-picture.ts"),
  resolve(import.meta.dirname, "src/live-picture.test.ts"),
]);

const pixiDrawing = {
  meta: {
    schema: [],
    messages: {
      entry: "Only apps/animatica/src/live-picture.ts may import pixi.js.",
    },
  },
  create(context) {
    if (allowedPixiFiles.has(resolve(context.filename))) return {};
    const report = (node) => context.report({ node, messageId: "entry" });
    return {
      ':matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression) > Literal.source, CallExpression[callee.name="require"] > Literal.arguments'(
        node,
      ) {
        if (node.type !== "Literal" || typeof node.value !== "string") return;
        if (/^pixi\.js(?:\/|$)/.test(node.value)) report(node);
      },
      "TSImportType, TSExternalModuleReference"(node) {
        const arg =
          node.type === "TSImportType"
            ? node.argument?.literal
            : node.expression;
        if (
          arg?.type === "Literal" &&
          typeof arg.value === "string" &&
          /^pixi\.js(?:\/|$)/.test(arg.value)
        ) {
          report(node);
        }
      },
    };
  },
};

export default defineConfig(
  globalIgnores([
    "dist/",
    "dist-bench/",
    "bench/",
    "playwright-report/",
    "test-results/",
    "trials/",
  ]),
  productBoundaries("animatica"),
  {
    files: ["**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}"],
    plugins: { "animatica-local": { rules: { "pixi-drawing": pixiDrawing } } },
    rules: { "animatica-local/pixi-drawing": "error" },
  },
  { linterOptions: { noInlineConfig: true } },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [eslint.configs.recommended, tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: { "@typescript-eslint/no-unsafe-type-assertion": "error" },
  },
);
