import { dirname, relative, resolve, sep } from "node:path";
import { readCachedProjectGraph, workspaceRoot } from "@nx/devkit";
import nx from "@nx/eslint-plugin";
import type { Rule } from "eslint";
import { defineConfig } from "eslint/config";

const motionDrawing: Rule.RuleModule = {
  meta: {
    schema: [],
    messages: {
      entry:
        "Only apps/animatica/src/live-picture and apps/animatica/trials/motion/src/player-mount may import @slotbench/motion/pixi.",
    },
  },
  create(context) {
    const allowed = new Set([
      resolve(workspaceRoot, "apps/animatica/src/live-picture.ts"),
      resolve(
        workspaceRoot,
        "apps/animatica/trials/motion/src/player-mount.ts",
      ),
    ]);
    if (allowed.has(resolve(context.filename))) return {};
    const motion = resolve(workspaceRoot, "libs/shared/motion");
    const report = (node: Rule.Node) =>
      context.report({ node, messageId: "entry" });
    return {
      ':matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression) > Literal.source, CallExpression[callee.name="require"] > Literal.arguments'(
        node: Rule.Node,
      ) {
        if (node.type !== "Literal" || typeof node.value !== "string") return;
        const source = node.value;
        if (/^@slotbench\/motion\/pixi(?:\/|$)/.test(source)) {
          report(node);
        } else if (/^(?:\.{1,2}[\\/]|[\\/]|[a-z]:[\\/])/i.test(source)) {
          const path = relative(
            motion,
            resolve(dirname(context.filename), source),
          )
            .split(sep)
            .join("/");
          if (/^(?:src|dist)\/pixi(?:[/.]|$)/.test(path)) report(node);
        }
      },
      'ImportExpression:not([source.type="Literal"]), CallExpression[callee.name="require"]:not([arguments.0.type="Literal"]), TSImportType, TSExternalModuleReference':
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
