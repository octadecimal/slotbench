import { resolve } from "node:path";
import { readCachedProjectGraph, workspaceRoot } from "@nx/devkit";
import nx from "@nx/eslint-plugin";
import type { Rule } from "eslint";
import { defineConfig } from "eslint/config";

const motionDrawing: Rule.RuleModule = {
  meta: {
    schema: [],
    messages: {
      entry:
        "Only apps/animatica/src/live-picture may import @slotbench/motion/pixi.",
    },
  },
  create(context) {
    const allowed = resolve(
      workspaceRoot,
      "apps/animatica/src/live-picture.ts",
    );
    if (resolve(context.filename) === allowed) return {};
    const source = "/^@slotbench\\/motion\\/pixi(\\/|$)/";
    const report = (node: Rule.Node) =>
      context.report({ node, messageId: "entry" });
    return {
      [`:matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression)[source.value=${source}]`]:
        report,
      [`CallExpression[callee.name="require"][arguments.0.value=${source}]`]:
        report,
    };
  },
};

/**
 * Lint settings that keep a project to its own product and the shared libraries.
 * Give the project's `product:` tag without the prefix, as in `productBoundaries("site")`.
 */
export function productBoundaries(
  product: string,
  allowedImports: string[] = [],
) {
  // Without a project graph Nx's rule passes everything, so fail instead. Nx always
  // has one when it runs a target.
  readCachedProjectGraph();

  const own = `product:${product}`;
  const boundaries = defineConfig({
    extends: [nx.configs["flat/base"]],
    rules: {
      "@nx/enforce-module-boundaries": [
        "error",
        {
          // Nx refuses every import by path from another project. Some projects read
          // files that no package exports, such as test fixtures, so a path into the
          // same product, a shared library or scripts/ci passes, unless it leaves again.
          allow: [
            `^(\\.\\./)+((apps|libs|docs)/(${product}|shared)|scripts/ci)/(?!.*\\.\\./)`,
            ...allowedImports,
          ],
          depConstraints: [
            {
              sourceTag: own,
              onlyDependOnLibsWithTags: [own, "product:shared"],
            },
          ],
        },
      ],
    },
  });
  if (product !== "animatica") return boundaries;

  return defineConfig(boundaries, {
    files: ["**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}"],
    plugins: { animatica: { rules: { "motion-drawing": motionDrawing } } },
    rules: { "animatica/motion-drawing": "error" },
  });
}
