import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeLibrary } from "./new-library.ts";
import { libraryFiles } from "./library-files.ts";
import { libraryAt } from "./libraries.ts";
import { TemporaryWorkspace } from "./workspace.test-support.ts";

// The real lint settings, on temporary libraries in a real Nx workspace.

// Nx and ESLint start anew here, which takes long on a busy machine.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const core = "libs/mechanaria/engine/core";
const stage = "libs/mechanaria/engine/frontend";
const reels = "libs/mechanaria/modules/reels/frontend";
const wallet = "libs/mechanaria/modules/wallet/backend";
const reelSet = "libs/mechanaria/groups/reel-set/frontend";
const operator = "libs/mechanaria/groups/operator/backend";
const game = "libs/mechanaria/games/demo";
const client = "apps/mechanaria/client";
const server = "apps/mechanaria/server";
const tools = "libs/mechanaria/tools";
const editing = "libs/mechanaria/studio/editing";
const preview = "libs/mechanaria/studio/preview";
const parts = "libs/mechanaria/studio/parts";
const rail = "libs/mechanaria/studio/views/rail";
const studio = "apps/mechanaria/studio";
const theme = "libs/mechanaria/theme";
const folderReader = "libs/mechanaria/engine/game-folder";

interface Import {
  readonly from: string;
  readonly code: string;
  readonly file?: string;
  /** The folder of the library that the file is in, `src` unless it says otherwise. */
  readonly folder?: string;
}

const limit = (tag: string) => `A project tagged with "${tag}" can`;
const pixi = "Only the engine frontend library may import pixi.js";
const reader = "The package reader must not reach players";
const testFile = "Only a test may import a test or a test-support file";
const plainString = "Give import() a plain string";
const react =
  "Only the theme, the studio app, its parts and its views may import React";
const browser = "Editing uses no browser API";
const typeImport = "Name a type with `import type`";
const appServer = "The page does not import the app's server";
const makeGame = "The page does not import the game maker";
const reference = "triple slash reference";

const uses = (name: string) => `import { part } from "${name}"; part();`;
// A theme is read as its style sheet.
const themeSheet = 'import "mechanaria-theme/mechanaria.css";';

const allowed: Record<string, Import> = {
  "the folder reader checks the frontend scene": {
    from: folderReader,
    code: uses("mechanaria-engine-frontend/scene"),
  },
  "the folder reader checks a backend module's package": {
    from: folderReader,
    code: uses("mechanaria-wallet-backend"),
  },
  "the folder reader checks a backend group's settings": {
    from: folderReader,
    code: uses("mechanaria-operator-backend"),
  },
  "the server can read a game folder": {
    from: server,
    code: uses("mechanaria-game-folder"),
  },
  "the studio's Node code can read a game folder": {
    from: studio,
    folder: "server",
    code: uses("mechanaria-game-folder"),
  },
  "a side library imports the core": {
    from: stage,
    code: uses("mechanaria-engine-core/contract"),
  },
  "a side library imports a shared library": {
    from: stage,
    code: uses("@slotbench/scene"),
  },
  "a module imports the core": {
    from: reels,
    code: uses("mechanaria-engine-core/contract"),
  },
  "a module imports one system's contract by its own path": {
    from: reels,
    code: uses("mechanaria-engine-core/systems/clock"),
  },
  "a backend module imports the package reader": {
    from: wallet,
    code: uses("@emotiona/consumer"),
  },
  "a group imports the core": {
    from: reelSet,
    code: uses("mechanaria-engine-core/contract"),
  },
  "a group imports a module": {
    from: reelSet,
    code: uses("mechanaria-reels-frontend"),
  },
  "a game imports the core": {
    from: game,
    code: uses("mechanaria-engine-core/contract"),
  },
  "an app imports the core": {
    from: client,
    code: uses("mechanaria-engine-core/contract"),
  },
  "an app imports its engine side library": {
    from: client,
    code: uses("mechanaria-engine-frontend/systems/stage"),
  },
  "an app imports a module": {
    from: client,
    code: uses("mechanaria-reels-frontend"),
  },
  "an app imports a group": {
    from: client,
    code: uses("mechanaria-reel-set-frontend"),
  },
  "an app imports a game": {
    from: client,
    code: uses("mechanaria-demo"),
  },
  "the server imports the package reader": {
    from: server,
    code: uses("@emotiona/consumer"),
  },
  "the engine frontend library imports pixi.js": {
    from: stage,
    code: uses("pixi.js"),
  },
  "the engine frontend library imports motion drawing": {
    from: stage,
    code: uses("@slotbench/motion/pixi"),
  },
  "a frontend test imports the package reader": {
    from: reels,
    file: "reader.test.ts",
    code: uses("@emotiona/consumer"),
  },
  "a test imports a test-support file": {
    from: reels,
    file: "support.test.ts",
    code: uses("./part.test-support.ts"),
  },
  "a test-support file imports another": {
    from: reels,
    file: "more.test-support.ts",
    code: uses("./part.test-support.ts"),
  },
  "editing imports the core": {
    from: editing,
    code: uses("mechanaria-engine-core/contract"),
  },
  "the preview imports the core": {
    from: preview,
    code: uses("mechanaria-engine-core/contract"),
  },
  "the preview imports the engine frontend library": {
    from: preview,
    code: uses("mechanaria-engine-frontend/systems/stage"),
  },
  "the preview imports editing": {
    from: preview,
    code: uses("mechanaria-studio-editing/commands"),
  },
  "parts import a shared library": {
    from: parts,
    code: uses("@slotbench/ui"),
  },
  "the theme imports a shared library": {
    from: theme,
    code: uses("@slotbench/ui/color-names"),
  },
  "parts import the theme": {
    from: parts,
    code: themeSheet,
  },
  "a view imports the theme": {
    from: rail,
    code: themeSheet,
  },
  "the studio app imports the theme": {
    from: studio,
    code: themeSheet,
  },
  "parts import React": {
    from: parts,
    code: uses("react"),
  },
  "a view imports editing": {
    from: rail,
    code: uses("mechanaria-studio-editing/commands"),
  },
  "a view imports parts": {
    from: rail,
    code: uses("mechanaria-studio-parts/styles.css"),
  },
  "a view imports a shared library": {
    from: rail,
    code: uses("@slotbench/ui"),
  },
  "a view imports React": {
    from: rail,
    code: uses("react-dom/client"),
  },
  "the studio app imports the core": {
    from: studio,
    code: uses("mechanaria-engine-core/contract"),
  },
  "the studio app imports its engine side library": {
    from: studio,
    code: uses("mechanaria-engine-frontend/systems/stage"),
  },
  "the studio app imports a module": {
    from: studio,
    code: uses("mechanaria-reels-frontend"),
  },
  "the studio app imports a game": {
    from: studio,
    code: uses("mechanaria-demo"),
  },
  "the studio app imports a shared library": {
    from: studio,
    code: uses("@slotbench/ui"),
  },
  "the studio app imports editing": {
    from: studio,
    code: uses("mechanaria-studio-editing/commands"),
  },
  "the studio app imports the preview": {
    from: studio,
    code: uses("mechanaria-studio-preview"),
  },
  "the studio app imports parts": {
    from: studio,
    code: uses("mechanaria-studio-parts/styles.css"),
  },
  "the studio app imports a view": {
    from: studio,
    code: uses("mechanaria-studio-rail"),
  },
  "the app's server imports from the page": {
    from: studio,
    folder: "server",
    code: uses("../src/address.ts"),
  },
  "a .test.tsx file of a view imports the package reader": {
    from: rail,
    file: "reader.test.tsx",
    code: uses("@emotiona/consumer"),
  },
};

const forbidden: Record<string, Import & { readonly why: string }> = {
  "the page cannot import the folder reader": {
    from: client,
    code: uses("mechanaria-game-folder"),
    why: "Only the app's Node code",
  },
  "a module cannot import the folder reader": {
    from: wallet,
    code: uses("mechanaria-game-folder"),
    why: limit("type:module"),
  },
  "the core imports a side library": {
    from: core,
    code: uses("mechanaria-engine-frontend/systems/stage"),
    why: "Circular dependency",
  },
  "the core imports the package reader": {
    from: core,
    code: uses("@emotiona/consumer"),
    why: limit("type:core"),
  },
  "a side library imports a module": {
    from: stage,
    code: uses("mechanaria-reels-frontend"),
    why: limit("type:systems"),
  },
  "a module imports another module": {
    from: reels,
    code: uses("mechanaria-symbols-frontend"),
    why: limit("type:module"),
  },
  "a module imports a group": {
    from: wallet,
    code: uses("mechanaria-operator-backend"),
    why: limit("type:module"),
  },
  "a module imports its engine side library": {
    from: reels,
    code: uses("mechanaria-engine-frontend/systems/stage"),
    why: limit("type:module"),
  },
  "a module imports a type from its engine side library": {
    from: reels,
    code: 'import type { Part } from "mechanaria-engine-frontend/systems/stage"; export type Mine = Part;',
    why: limit("type:module"),
  },
  "a module loads its engine side library later": {
    from: reels,
    code: 'export const later = () => import("mechanaria-engine-frontend/systems/stage");',
    why: limit("type:module"),
  },
  "a module passes on its engine side library": {
    from: reels,
    code: 'export * from "mechanaria-engine-frontend/systems/stage";',
    why: limit("type:module"),
  },
  "a module reaches into another library by path": {
    from: reels,
    code: 'import { part } from "../../../symbols/frontend/src/index.ts"; part();',
    why: "cannot be imported by a relative or absolute path",
  },
  "a group imports an engine side library": {
    from: reelSet,
    code: uses("mechanaria-engine-frontend/systems/stage"),
    why: limit("type:group"),
  },
  "a group imports another group": {
    from: reelSet,
    code: uses("mechanaria-hud-frontend"),
    why: limit("type:group"),
  },
  "a game imports a module": {
    from: game,
    code: uses("mechanaria-reels-frontend"),
    why: limit("type:game"),
  },
  "a library imports an app": {
    from: reelSet,
    code: uses("mechanaria-client"),
    why: limit("type:group"),
  },
  "an app imports the tools": {
    from: client,
    code: uses("mechanaria-tools/vitest"),
    why: limit("type:app"),
  },
  "the tools import a library": {
    from: tools,
    code: uses("mechanaria-engine-core/contract"),
    // Every library uses the tools, so Nx names the circle first.
    why: "Circular dependency",
  },
  "a frontend app imports a backend module": {
    from: client,
    code: uses("mechanaria-wallet-backend"),
    why: limit("side:frontend"),
  },
  "a frontend group imports a backend module": {
    from: reelSet,
    code: uses("mechanaria-wallet-backend"),
    why: limit("side:frontend"),
  },
  "a backend group imports a frontend module": {
    from: operator,
    code: uses("mechanaria-reels-frontend"),
    why: limit("side:backend"),
  },
  "the server imports the engine frontend library": {
    from: server,
    code: uses("mechanaria-engine-frontend/systems/stage"),
    why: limit("side:backend"),
  },
  "a library imports another product": {
    from: wallet,
    code: uses("emotiona-studio"),
    why: limit("product:mechanaria"),
  },
  "a module imports pixi.js": {
    from: reels,
    code: uses("pixi.js"),
    why: pixi,
  },
  "a module imports motion drawing": {
    from: reels,
    code: uses("@slotbench/motion/pixi"),
    why: "Only the engine frontend library may import @slotbench/motion/pixi",
  },
  "a frontend test imports pixi.js": {
    from: reels,
    file: "pixi.test.ts",
    code: uses("pixi.js"),
    why: pixi,
  },
  "the core loads part of pixi.js later": {
    from: core,
    code: 'export const later = () => import("pixi.js/app");',
    why: pixi,
  },
  "a frontend module imports the package reader": {
    from: reels,
    code: uses("@emotiona/consumer"),
    why: reader,
  },
  "the client names a type of the package reader": {
    from: client,
    code: 'export type Archive = import("@emotiona/consumer").Archive;',
    why: typeImport,
  },
  "a view names a type of the core by an import type": {
    from: rail,
    code: 'export type Found = import("mechanaria-engine-core/contract").Problem;',
    why: typeImport,
  },
  "a view names a type of another view by an import type": {
    from: rail,
    code: 'export type Other = import("mechanaria-studio-inspector").Props;',
    why: typeImport,
  },
  "a test names a type by an import type": {
    from: reels,
    file: "types.test.ts",
    code: 'export type Other = import("mechanaria-symbols-frontend").Props;',
    why: typeImport,
  },
  "the page imports the app's server": {
    from: studio,
    code: uses("../server/helper.ts"),
    why: appServer,
  },
  "the page loads the app's server later": {
    from: studio,
    code: 'export const later = () => import("../server/helper.ts");',
    why: appServer,
  },
  "a test of the page imports the app's server": {
    from: studio,
    file: "server.test.ts",
    code: uses("../server/helper.ts"),
    why: appServer,
  },
  "the client page imports the game maker": {
    from: client,
    code: uses("../make-game/helper.ts"),
    why: makeGame,
  },
  "the client page loads the game maker later": {
    from: client,
    code: 'export const later = () => import("../make-game/helper.ts");',
    why: makeGame,
  },
  "a test of the client page imports the game maker": {
    from: client,
    file: "maker.test.ts",
    code: uses("../make-game/helper.ts"),
    why: makeGame,
  },
  "editing asks for the browser's types": {
    from: editing,
    code: '/// <reference lib="dom" />\nexport {};',
    why: reference,
  },
  "editing asks for Node's types": {
    from: editing,
    code: '/// <reference types="node" />\nexport {};',
    why: reference,
  },
  "a .test.tsx file of a library without React imports the package reader": {
    from: reels,
    file: "reader.test.tsx",
    code: uses("@emotiona/consumer"),
    why: reader,
  },
  "a frontend test-support file imports the package reader": {
    from: reels,
    file: "reader.test-support.ts",
    code: uses("@emotiona/consumer"),
    why: reader,
  },
  "a shipped file imports a test": {
    from: reels,
    code: uses("./part.test.ts"),
    why: testFile,
  },
  "a shipped file passes on a test-support file": {
    from: wallet,
    code: 'export * from "./part.test-support.ts";',
    why: testFile,
  },
  "a shipped file loads a test-support file by its JavaScript name": {
    from: core,
    code: 'export const later = () => import("./part.test-support.js");',
    why: testFile,
  },
  "a module loads pixi.js by a template string": {
    from: reels,
    code: "export const later = () => import(`pixi.js`);",
    why: plainString,
  },
  "a module loads what a variable names": {
    from: wallet,
    code: "export const later = (name: string) => import(name);",
    why: plainString,
  },
  "a test loads another module by a template string": {
    from: reels,
    file: "later.test.ts",
    code: "export const later = () => import(`mechanaria-symbols-frontend`);",
    why: plainString,
  },
  "a view imports another view": {
    from: rail,
    code: uses("mechanaria-studio-inspector"),
    why: limit("type:view"),
  },
  "a view imports the core": {
    from: rail,
    code: uses("mechanaria-engine-core/contract"),
    why: limit("type:view"),
  },
  "a view imports the preview": {
    from: rail,
    code: uses("mechanaria-studio-preview"),
    why: limit("type:view"),
  },
  "a view imports the engine frontend library": {
    from: rail,
    code: uses("mechanaria-engine-frontend/systems/stage"),
    why: limit("type:view"),
  },
  "parts import editing": {
    from: parts,
    code: uses("mechanaria-studio-editing/commands"),
    why: limit("type:parts"),
  },
  "the preview imports a view": {
    from: preview,
    code: uses("mechanaria-studio-inspector"),
    why: limit("type:preview"),
  },
  "the preview imports parts": {
    from: preview,
    code: uses("mechanaria-studio-parts/styles.css"),
    why: limit("type:preview"),
  },
  "editing imports the engine frontend library": {
    from: editing,
    code: uses("mechanaria-engine-frontend/systems/stage"),
    why: limit("type:editing"),
  },
  "editing uses a browser API": {
    from: editing,
    code: "export const title = () => document.title;",
    why: browser,
  },
  "editing reaches a browser API through the global object": {
    from: editing,
    code: "export const later = () => globalThis.setTimeout;",
    why: browser,
  },
  "the theme imports the core": {
    from: theme,
    code: uses("mechanaria-engine-core/contract"),
    why: limit("type:theme"),
  },
  "the client imports the theme": {
    from: client,
    code: themeSheet,
    why: limit("type:app"),
  },
  "editing imports React": {
    from: editing,
    code: uses("react"),
    why: react,
  },
  "the preview imports React": {
    from: preview,
    code: uses("react-dom/client"),
    why: react,
  },
  "a module imports React": {
    from: reels,
    code: uses("react/jsx-runtime"),
    why: react,
  },
  "the studio app imports a backend module": {
    from: studio,
    code: uses("mechanaria-wallet-backend"),
    why: limit("side:frontend"),
  },
  "the studio app imports the tools": {
    from: studio,
    code: uses("mechanaria-tools/vitest"),
    why: limit("type:studio"),
  },
  "the client imports a studio library": {
    from: client,
    code: uses("mechanaria-studio-editing/commands"),
    why: limit("type:app"),
  },
  "a module imports a studio library": {
    from: wallet,
    code: uses("mechanaria-studio-editing/commands"),
    why: limit("type:module"),
  },
  "a module requires pixi.js": {
    from: reels,
    code: 'export const part: unknown = require("pixi.js");',
    why: "`require()` style import is forbidden",
  },
  ...Object.fromEntries(
    ["mts", "cts", "tsx", "js", "mjs", "cjs", "jsx"].flatMap((file) => [
      [
        `a module imports pixi.js in a .${file} file`,
        { from: reels, file, code: uses("pixi.js"), why: pixi },
      ],
      [
        `a module imports another module in a .${file} file`,
        {
          from: reels,
          file,
          code: uses("mechanaria-symbols-frontend"),
          why: limit("type:module"),
        },
      ],
    ]),
  ),
};

const boundaryRules = [
  "@nx/enforce-module-boundaries",
  "no-restricted-globals",
  "@typescript-eslint/triple-slash-reference",
  "no-restricted-syntax",
  "@typescript-eslint/no-require-imports",
];

const workspace = new TemporaryWorkspace();
let reported: Record<string, string[]> = {};

beforeAll(async () => {
  const make = async (...what: [string, ...string[]]) => {
    const { name, folder } = await writeLibrary(workspace.root, ...what);
    workspace.link(name, join(workspace.root, folder));
  };
  const project = (folder: string, name: string, tags: readonly string[]) => {
    workspace.write(`${folder}/project.json`, JSON.stringify({ name, tags }));
    workspace.write(
      `${folder}/package.json`,
      JSON.stringify({ name, exports: { ".": "./src/index.ts" } }),
    );
  };
  await make("core");
  for (const name of ["frontend", "backend"]) await make("systems", name);
  await make("module", "reels", "frontend");
  await make("module", "symbols", "frontend");
  await make("module", "wallet", "backend");
  await make("group", "reel-set", "frontend");
  await make("group", "hud", "frontend");
  await make("group", "operator", "backend");
  await make("game", "demo");
  await make("app", "client");
  await make("app", "server");
  await make("editing");
  await make("preview");
  await make("theme");
  await make("parts");
  await make("view", "rail");
  await make("view", "inspector");
  await make("studio");
  const reader = libraryAt(folderReader);
  if (!reader) throw new Error("The test needs the game-folder library.");
  for (const [path, contents] of Object.entries(libraryFiles(reader))) {
    workspace.write(`${folderReader}/${path}`, contents);
  }
  workspace.link(reader.name, join(workspace.root, folderReader));
  project("libs/shared/ui", "@slotbench/ui", ["product:shared"]);
  project("libs/shared/scene", "@slotbench/scene", ["product:shared"]);
  project("libs/shared/emotiona-consumer", "@emotiona/consumer", [
    "product:shared",
  ]);
  project("apps/emotiona/studio", "emotiona-studio", ["product:emotiona"]);

  const cases = Object.entries({ ...allowed, ...forbidden });
  for (const [index, [, one]] of cases.entries()) {
    const { from, folder = "src", file = "ts", code } = one;
    workspace.write(`${from}/${folder}/case-${index}.${file}`, code);
  }
  workspace.projects();
  const folders = [...new Set(cases.map(([, { from }]) => from))];
  const found = new Map(
    workspace
      .lint(folders, "{src,server}/case-*")
      .map(({ filePath, messages }) => [
        /case-(\d+)/.exec(filePath)?.[1],
        messages
          // Without a rule, the file could not be read at all.
          .filter(
            ({ ruleId }) => ruleId === null || boundaryRules.includes(ruleId),
          )
          .map(({ message }) => message),
      ]),
  );
  reported = Object.fromEntries(
    cases.map(([name], index) => [
      name,
      found.get(String(index)) ?? ["was not linted"],
    ]),
  );
});

afterAll(() => workspace.remove());

describe("the boundary lint rule allows", () => {
  it.each(Object.keys(allowed))("%s", (name) => {
    expect(reported[name]).toEqual([]);
  });
});

describe("the boundary lint rule refuses", () => {
  it.each(Object.entries(forbidden))("%s", (name, { why }) => {
    expect(reported[name]).toEqual([expect.stringContaining(why)]);
  });
});

it("fails instead of passing everything when Nx has not read the workspace", () => {
  rmSync(join(workspace.root, ".nx"), { recursive: true });
  expect(() => workspace.lint([core], "src/case-*")).toThrow("ProjectGraph");
});
