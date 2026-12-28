import { relative } from "node:path";
import js from "@eslint/js";
import type { Linter } from "eslint";
import { readCachedProjectGraph, workspaceRoot } from "@nx/devkit";
import nx from "@nx/eslint-plugin";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";
import globals from "globals";
import { libraryAt, mayImport, reactTypes } from "./libraries.ts";

const sideLimits = (["frontend", "backend"] as const).map((side) => ({
  sourceTag: `side:${side}`,
  onlyDependOnLibsWithTags: [`side:${side}`, "side:shared", "product:shared"],
}));

const typeLimits = Object.entries(mayImport).map(([type, tags]) => ({
  sourceTag: `type:${type}`,
  onlyDependOnLibsWithTags: [...tags],
}));

const productLimit = {
  sourceTag: "product:mechanaria",
  onlyDependOnLibsWithTags: ["product:mechanaria", "product:shared"],
};

// Every file that TypeScript or Node can load, so that none goes unchecked. The two
// kinds differ because TypeScript knows no types for the JavaScript ones here.
const typescript = ["**/*.{ts,mts,cts,tsx}"];
const javascript = ["**/*.{js,mjs,cjs,jsx}"];

/** Bans an import, however it is written, by a pattern for what it names. */
function banImport(source: string, message: string) {
  return {
    selector: `:matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression)[source.value=${source}]`,
    message,
  };
}

const packageNamed = (name: string) =>
  `/^${name.replaceAll(/[./]/g, "\\$&")}(\\/|$)/`;

const pixi = banImport(
  packageNamed("pixi.js"),
  "Only the engine frontend library may import pixi.js.",
);
const motionPixi = banImport(
  packageNamed("@slotbench/motion/pixi"),
  "Only the engine frontend library may import @slotbench/motion/pixi.",
);
const reader = banImport(
  packageNamed("@emotiona/consumer"),
  "The package reader must not reach players. Only a frontend test may import it.",
);

const react = ["react", "react-dom"].map((name) =>
  banImport(
    packageNamed(name),
    "Only the theme, the studio app, its parts and its views may import React.",
  ),
);

// What a browser has that the language does not. Node has some of these too, but what
// uses one still depends on where it runs.
const universal = new Set([
  ...Object.keys(globals.builtin),
  "AbortController",
  "AbortSignal",
  "console",
  "queueMicrotask",
  "structuredClone",
  "TextDecoder",
  "TextEncoder",
  "URL",
  "URLSearchParams",
]);
const browserApis = [...Object.keys(globals.browser), "globalThis"]
  .filter((name) => name === "globalThis" || !universal.has(name))
  .map((name) => ({ name, message: "Editing uses no browser API." }));

const browserLimit: Linter.Config = {
  files: [...typescript, ...javascript],
  rules: { "no-restricted-globals": ["error", ...browserApis] },
};

const testFile = banImport(
  "/\\.(test|test-support)\\.[cm]?[jt]sx?$/",
  "Only a test may import a test or a test-support file.",
);
// The bans read what an import names, so it has to be there to read.
const plainString = {
  selector: 'ImportExpression:not([source.type="Literal"])',
  message: "Give import() a plain string, so that the boundaries can check it.",
};

// The bans above, and Nx's rule, read the statements that import and not this type.
const importType = {
  selector: "TSImportType",
  message:
    "Name a type with `import type`, so that the boundaries can check it.",
};
// The page is built for a browser, and the server writes files.
const appServer = banImport(
  "/\\.\\.\\/(.*\\/)?server(\\/|$)/",
  "The page does not import the app's server.",
);
const makeGame = banImport(
  "/\\.\\.\\/(.*\\/)?make-game(\\/|$)/",
  "The page does not import the game maker.",
);
const gameFolder = banImport(
  packageNamed("mechanaria-game-folder"),
  "Only the app's Node code may read a game folder.",
);

/** The lint settings of the library in this folder. Pass `import.meta.dirname`. */
export function libraryLint(folder: string) {
  const path = relative(workspaceRoot, folder).replaceAll("\\", "/");
  const library = libraryAt(path);
  if (!library) throw new Error(`No Mechanaria library belongs in ${path}`);

  // Without a project graph Nx's rule passes everything, so fail instead. Nx always
  // has one when it runs a target.
  readCachedProjectGraph();

  const always = [
    plainString,
    importType,
    ...(library.name === "mechanaria-engine-frontend"
      ? []
      : [pixi, motionPixi]),
    ...(reactTypes.includes(library.type) ? [] : react),
  ];
  const outsideTests = library.side === "frontend" ? [reader] : [];
  // Only where there is React is a `.tsx` file a test. Elsewhere it would be shipped.
  const extension = reactTypes.includes(library.type) ? "{ts,tsx}" : "ts";

  /** The bans on imports for the files in a folder, and what its tests may do. */
  const bans = (folder: string, more: readonly (typeof appServer)[]) => {
    const rule = (
      ...selectors: readonly (typeof appServer)[]
    ): Linter.RulesRecord => ({
      "no-restricted-syntax": ["error", ...always, ...more, ...selectors],
    });
    return [
      {
        files: [...typescript, ...javascript].map((glob) => `${folder}${glob}`),
        rules: rule(...outsideTests, testFile),
      },
      {
        files: [`${folder}**/*.test-support.${extension}`],
        rules: rule(...outsideTests),
      },
      { files: [`${folder}**/*.test.${extension}`], rules: rule() },
    ];
  };

  return defineConfig([
    // The layout check compares the two settings files word for word.
    { ignores: ["dist/**", "eslint.config.mjs", "vitest.config.mjs"] },
    nx.configs["flat/base"],
    {
      files: [...typescript, ...javascript],
      extends: [js.configs.recommended, tseslint.configs.recommended],
      languageOptions: { parserOptions: { tsconfigRootDir: folder } },
      linterOptions: { reportUnusedDisableDirectives: "error" },
      rules: {
        "@nx/enforce-module-boundaries": [
          "error",
          { depConstraints: [productLimit, ...typeLimits, ...sideLimits] },
        ],
        // A reference would give a library the types of a browser or of Node.
        "@typescript-eslint/triple-slash-reference": [
          "error",
          { lib: "never", path: "never", types: "never" },
        ],
      },
    },
    ...bans("", []),
    ...(library.type === "studio" ? bans("src/", [appServer, gameFolder]) : []),
    ...(library.name === "mechanaria-client"
      ? bans("src/", [makeGame, gameFolder])
      : []),
    ...(library.type === "editing" ? [browserLimit] : []),
    {
      files: typescript,
      extends: [tseslint.configs.recommendedTypeCheckedOnly],
      languageOptions: { parserOptions: { projectService: true } },
    },
  ]);
}
