import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { Script } from "node:vm";
import { reactTypes, tagsOf, type Library } from "./libraries.ts";

const tools = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { devDependencies: Record<string, string> };

/** The packages every library's commands and settings run from, at one version. */
export const settingPackages: Readonly<Record<string, string>> = {
  ...tools.devDependencies,
  "mechanaria-tools": "workspace:*",
};

// React and its test packages have the versions that Emotiona's Studio uses.
const reactPackages = {
  react: "19.3.1",
  "react-dom": "19.3.1",
};
const reactSettingPackages = {
  "@testing-library/jest-dom": "8.0.0",
  "@testing-library/react": "16.3.3",
  "@testing-library/user-event": "14.6.15",
  "@types/react": "19.3.3",
  "@types/react-dom": "19.3.0",
  jsdom: "31.3.0",
};

// The theme's Storybook, at the versions that the shared interface library uses.
const storybookPackages = {
  "@fontsource-variable/inter": "5.3.2",
  "@storybook/react-vite": "11.1.0",
  storybook: "11.1.0",
  vite: "8.4.2",
};

const storybookPorts = { theme: 6017, parts: 6018 };

function storybookPort(type: Library["type"]) {
  if (type === "theme" || type === "parts") return storybookPorts[type];
}

/** The packages a library must list, by where its package.json lists them. */
export function requiredPackages({ type }: Library) {
  const usesReact = reactTypes.includes(type);
  return {
    dependencies: usesReact ? reactPackages : {},
    devDependencies: {
      ...settingPackages,
      ...(usesReact ? reactSettingPackages : {}),
      ...(storybookPort(type) ? storybookPackages : {}),
    },
  };
}

/** The packages that only a library with React may list. */
export const reactNames: readonly string[] = [
  ...Object.keys(reactPackages),
  "@testing-library/react",
  "@types/react",
  "@types/react-dom",
];

function target(command: string) {
  return {
    command,
    cache: true,
    inputs: ["library", "^library"],
    outputs: [],
    options: { cwd: "{projectRoot}" },
  };
}

/** A library's own files, and the TypeScript options of every product that it extends. */
const libraryInputs = [
  "{projectRoot}/**/*",
  "{workspaceRoot}/tsconfig.base.json",
];

/**
 * Every library depends on the tools, so what they list here re-checks every library:
 * the Node version, and the workflow that runs the checks.
 */
const toolsInputs = [
  ...libraryInputs,
  "{workspaceRoot}/.nvmrc",
  "{workspaceRoot}/.github/workflows/ci.yml",
  { runtime: "node -v" },
];

// Each library names the root file itself. A relative path in the tools package would
// break in the tools that look for it where the package is linked.
const compilerOf = (
  { type, side }: Library,
  folder: string,
  settings: string = reactTypes.includes(type)
    ? "react"
    : type === "folder"
      ? "backend"
      : side,
) => [
  posix.relative(folder, "tsconfig.base.json"),
  `mechanaria-tools/tsconfig/${settings}.json`,
];

/**
 * The settings of an app's browser tests. They are in `e2e`, not in `src`, where the unit
 * tests would run them too.
 */
export const browserTests = {
  folder: "e2e",
  settings: (library: Library) => ({
    extends: compilerOf(library, `${library.folder}/e2e`),
    compilerOptions: { types: ["node"] },
    include: ["."],
  }),
};

/** The studio's server runs in Node, so its folder has settings of its own. */
const serverFolder = "server";

/** The client's game maker runs in Node, so its folder has settings of its own. */
const makeGameFolder = "make-game";

/** The settings every library shares. The layout check fails one that differs. */
export function sharedSettings(library: Library) {
  const compiler = compilerOf(library, library.folder);
  const usesReact = reactTypes.includes(library.type);
  const hasServer = library.type === "studio";
  const hasMakeGame = library.name === "mechanaria-client";
  const port = storybookPort(library.type);
  const testFiles = usesReact
    ? ["test.ts", "test.tsx", "test-support.ts", "test-support.tsx"]
    : ["test.ts", "test-support.ts"];
  // What lets a file of a library with React import a style sheet.
  const declared = usesReact ? ["mechanaria-tools/css"] : [];
  return {
    "project.json": {
      $schema: posix.relative(
        library.folder,
        "node_modules/nx/schemas/project-schema.json",
      ),
      name: library.name,
      tags: tagsOf(library),
      namedInputs: {
        library: library.type === "tools" ? toolsInputs : libraryInputs,
      },
      targets: {
        format: target("prettier --check ."),
        lint: target("eslint ."),
        typecheck: target(
          [
            "tsc",
            "tsc --project tsconfig.src.json",
            ...(hasServer
              ? [`tsc --project ${serverFolder}/tsconfig.json`]
              : []),
            ...(hasMakeGame
              ? [`tsc --project ${makeGameFolder}/tsconfig.json`]
              : []),
          ].join(" && "),
        ),
        test: target("vitest run"),
        ...(port
          ? {
              build: {
                ...target("storybook build --quiet --output-dir dist"),
                outputs: ["{projectRoot}/dist"],
              },
              dev: {
                command: `storybook dev --port ${port} --exact-port --no-open`,
                cache: false,
                continuous: true,
                options: { cwd: "{projectRoot}" },
              },
            }
          : {}),
      },
    },
    // Tests may use Node. What ships is checked again without it.
    "tsconfig.json": {
      extends: compiler,
      compilerOptions: { types: ["node", ...declared] },
      include: port ? ["src", ".storybook/*.ts"] : ["src"],
    },
    "tsconfig.src.json": {
      extends: compiler,
      ...(usesReact ? { compilerOptions: { types: declared } } : {}),
      include: ["src"],
      exclude: testFiles.map((ending) => `src/**/*.${ending}`),
    },
    ...(hasServer
      ? {
          [`${serverFolder}/tsconfig.json`]: {
            extends: compilerOf(
              library,
              `${library.folder}/${serverFolder}`,
              "backend",
            ),
            include: ["."],
          },
        }
      : {}),
    ...(hasMakeGame
      ? {
          [`${makeGameFolder}/tsconfig.json`]: {
            extends: compilerOf(
              library,
              `${library.folder}/${makeGameFolder}`,
              "backend",
            ),
            include: ["."],
          },
        }
      : {}),
    "eslint.config.mjs":
      'import { libraryLint } from "mechanaria-tools/eslint";\n\nexport default libraryLint(import.meta.dirname);\n',
    "vitest.config.mjs": `export { default } from "mechanaria-tools/vitest${usesReact ? "-react" : ""}";\n`,
    ...(port ? storybookSettings(library.type === "parts") : {}),
  } as const;
}

const theme = "mechanaria";

/** A Storybook that shows the shared library's own stories in the theme's colors. */
const storybookSettings = (parts: boolean) => ({
  ".storybook/main.ts": `import type { StorybookConfig } from "@storybook/react-vite";

const config: StorybookConfig = {
${parts ? '  stories: ["../src/**/*.stories.tsx"],' : "  // The shared library's own stories. A new part's stories need no edit here.\n  stories: [\"../../../shared/ui/src/**/*.stories.tsx\"],"}
  framework: "@storybook/react-vite",
  core: { disableTelemetry: true, disableWhatsNewNotifications: true },
};

export default config;
`,
  ".storybook/preview.ts": `import "@fontsource-variable/inter/index.css";
import "@slotbench/ui/base.css";
import "@slotbench/ui/styles.css";
${parts ? 'import "mechanaria-theme/mechanaria.css";\nimport "mechanaria-theme/product-colors.css";\nimport "../src/styles.css";' : `import "../src/${theme}.css";`}
import type { Preview } from "@storybook/react-vite";

// A theme's colors apply under this attribute. Dialogs open at the end of the
// body, so it sits on <html>.
document.documentElement.setAttribute("data-theme", "${theme}");

const preview: Preview = {};

export default preview;
`,
});

/** Where the data that repeats a library's name and version lives. */
export const publishedData: Partial<Record<Library["type"], string>> = {
  module: "src/descriptor.json",
  group: "src/group.json",
};

const version = "0.1.0";

function exportsOf({ type }: Library): Record<string, string> {
  switch (type) {
    // Each part has its own import path, so no slice edits a shared entry file.
    case "core":
    case "systems":
    case "editing":
      return { "./*": "./src/*/index.ts" };
    case "game":
      return { ".": "./src/index.ts", "./*": "./*" };
    case "theme":
      return { "./*.css": "./src/*.css" };
    case "parts":
      return { "./styles.css": "./src/styles.css", "./*": "./src/*/index.ts" };
    default:
      return { ".": "./src/index.ts" };
  }
}

function packageJson(library: Library) {
  const { dependencies, devDependencies } = requiredPackages(library);
  const sorted = (packages: Readonly<Record<string, string>>) =>
    Object.fromEntries(
      Object.entries(packages).sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  const all = sorted({ ...ownDependencies(library), ...dependencies });
  return {
    name: library.name,
    version,
    private: true,
    license: "PolyForm-Noncommercial-1.0.0",
    type: "module",
    exports: exportsOf(library),
    prettier: "mechanaria-tools/prettier.json",
    ...(Object.keys(all).length > 0 ? { dependencies: all } : {}),
    devDependencies: sorted(devDependencies),
  };
}

/** What a new library of this type starts out using. */
function ownDependencies({ type }: Library): Record<string, string> {
  const core = { "mechanaria-engine-core": "workspace:*" };
  const editing = { "mechanaria-studio-editing": "workspace:*" };
  switch (type) {
    case "core":
      return {};
    case "parts":
      return {
        "@slotbench/ui": "workspace:*",
        "mechanaria-theme": "workspace:*",
      };
    case "theme":
      return { "@slotbench/ui": "workspace:*" };
    case "preview":
      return {
        ...core,
        "mechanaria-engine-frontend": "workspace:*",
        ...editing,
      };
    case "view":
      return editing;
    default:
      return core;
  }
}

/** Whether a constant can have a name in the file below, beside what that imports. */
function canName(constant: string): boolean {
  const imports = "createRunning, defineModule, defineGroup, descriptor, group";
  try {
    new Script(
      `"use strict"; async (${imports}) => { const ${constant} = 0; };`,
    );
    return true;
  } catch {
    return false;
  }
}

/** A start for the library's own files, which the layout check leaves alone. */
function sources({
  type,
  name,
  side,
}: Library): Record<string, string | object> {
  // TypeScript fails a folder that has no file.
  const server: Record<string, string> = {
    ...(type === "studio" ? { "server/index.ts": "export {};\n" } : {}),
    ...(name === "mechanaria-client"
      ? { "make-game/index.ts": "export {};\n" }
      : {}),
  };
  if (type === "parts") {
    return {
      ".gitignore": "dist/\n",
      "src/styles.css": "",
      "src/index.ts": "export {};\n",
    };
  }
  if (type === "theme") {
    return {
      ".gitignore": "dist/\n",
      [`src/${theme}.css`]: `[data-theme="${theme}"] {\n}\n`,
      "src/index.ts": "export {};\n",
    };
  }
  const data = publishedData[type];
  if (!data) {
    return {
      ...server,
      "src/index.ts":
        type === "core" || type === "systems" || type === "editing"
          ? "// TypeScript wants a file to check. Delete this one once a folder here has code.\nexport {};\n"
          : "export {};\n",
    };
  }
  const words = name.replace(/^mechanaria-/, "").replace(`-${side}`, "");
  const title = words.replaceAll("-", " ");
  const constant = words.replace(/-([a-z0-9])/g, (_, first: string) =>
    first.toUpperCase(),
  );
  if (!canName(constant)) {
    throw new Error(`"${constant}" cannot name what the library exports.`);
  }
  const facts = {
    name,
    version,
    title: title.charAt(0).toUpperCase() + title.slice(1),
    about: "Say here what it does, in one sentence.",
  };
  return {
    [data]: facts,
    "src/index.ts":
      type === "module"
        ? `import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import descriptor from "./descriptor.json" with { type: "json" };

export const ${constant} = defineModule(descriptor, (_context, descriptor) =>
  createRunning(descriptor, () => ({ triggers: {} })),
);
`
        : `import { defineGroup } from "mechanaria-engine-core/contract";
import group from "./group.json" with { type: "json" };

export const ${constant} = defineGroup(group);
`,
  };
}

/** Every file of a new library, by its path in the library's folder. */
export function libraryFiles(library: Library): Record<string, string> {
  const files = {
    "package.json": packageJson(library),
    ...sharedSettings(library),
    ...sources(library),
  };
  return Object.fromEntries(
    Object.entries(files).map(([path, content]) => [
      path,
      typeof content === "string"
        ? content
        : `${JSON.stringify(content, null, 2)}\n`,
    ]),
  );
}
