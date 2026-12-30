// The one table of Mechanaria's libraries: where each type lives, what it is called,
// how it is tagged and what it may import. The lint rule, the layout check and the
// command that makes a library all read it.

export const types = [
  "core",
  "systems",
  "folder",
  "module",
  "group",
  "game",
  "app",
  "theme",
  "editing",
  "preview",
  "parts",
  "view",
  "studio",
  "tools",
] as const;
export type LibraryType = (typeof types)[number];

export type Side = "frontend" | "backend" | "shared";

export interface Library {
  readonly type: LibraryType;
  readonly side: Side;
  /** The Nx project, the npm package and the name a document links to. */
  readonly name: string;
  /** Relative to the workspace root, with forward slashes. */
  readonly folder: string;
}

const readsPackages = "product:shared";

const appImports = [
  "type:core",
  "type:systems",
  "type:module",
  "type:group",
  "type:game",
  "type:folder",
  readsPackages,
];

/** The types whose libraries use React. No other library gets it. */
export const reactTypes: readonly LibraryType[] = [
  "theme",
  "parts",
  "view",
  "studio",
];

/** The tags that a library of each type may import, besides the limits by side. */
export const mayImport: Readonly<Record<LibraryType, readonly string[]>> = {
  core: [],
  systems: ["type:core", readsPackages],
  folder: [
    "type:core",
    "type:systems",
    "type:module",
    "type:group",
    readsPackages,
  ],
  module: ["type:core", readsPackages],
  group: ["type:core", "type:module"],
  game: ["type:core"],
  app: appImports,
  theme: [readsPackages],
  editing: ["type:core"],
  // The side limit keeps the backend's systems out.
  preview: ["type:core", "type:systems", "type:editing"],
  parts: ["type:theme", readsPackages],
  view: ["type:editing", "type:parts", "type:theme", readsPackages],
  studio: [
    ...appImports,
    "type:editing",
    "type:preview",
    "type:parts",
    "type:view",
    "type:theme",
  ],
  tools: [],
};

const word = "[a-z0-9]+(?:-[a-z0-9]+)*";
const named: readonly (readonly [LibraryType, RegExp])[] = [
  ["core", /^libs\/mechanaria\/engine\/core$/],
  ["systems", /^libs\/mechanaria\/engine\/(?<side>frontend|backend)$/],
  ["folder", /^libs\/mechanaria\/engine\/game-folder$/],
  [
    "module",
    new RegExp(
      `^libs/mechanaria/modules/(?<name>${word})/(?<side>frontend|backend)$`,
    ),
  ],
  [
    "group",
    new RegExp(
      `^libs/mechanaria/groups/(?<name>${word})/(?<side>frontend|backend)$`,
    ),
  ],
  // With a side at its end, a game could have the package name of a module, and with
  // "studio" at its start the name of a studio library.
  [
    "game",
    new RegExp(
      `^libs/mechanaria/games/(?!studio(?:-|$))(?<name>${word})(?<!-(?:frontend|backend))$`,
    ),
  ],
  ["app", /^apps\/mechanaria\/(?<name>client|server)$/],
  ["theme", /^libs\/mechanaria\/theme$/],
  ["editing", /^libs\/mechanaria\/studio\/editing$/],
  ["preview", /^libs\/mechanaria\/studio\/preview$/],
  ["parts", /^libs\/mechanaria\/studio\/parts$/],
  // With a side at its end, a view could have the package name of a module.
  [
    "view",
    new RegExp(
      `^libs/mechanaria/studio/views/(?<name>${word})(?<![-/](?:frontend|backend))$`,
    ),
  ],
  ["studio", /^apps\/mechanaria\/studio$/],
  ["tools", /^libs\/mechanaria\/tools$/],
];

/** Package names that a module, a group, a game or a view cannot take. */
const taken = [
  "mechanaria-engine-core",
  "mechanaria-engine-frontend",
  "mechanaria-engine-backend",
  "mechanaria-game-folder",
  "mechanaria-tools",
  "mechanaria-client",
  "mechanaria-server",
  "mechanaria-studio",
  "mechanaria-theme",
  "mechanaria-studio-editing",
  "mechanaria-studio-preview",
  "mechanaria-studio-parts",
];

/** The library that belongs in a folder, or undefined when no library does. */
export function libraryAt(folder: string): Library | undefined {
  const library = librarySaidBy(folder);
  const isNamed = ["module", "group", "game", "view"].includes(
    library?.type ?? "",
  );
  return library && isNamed && taken.includes(library.name)
    ? undefined
    : library;
}

function librarySaidBy(folder: string): Library | undefined {
  for (const [type, pattern] of named) {
    const match = pattern.exec(folder);
    if (!match) continue;
    const { name = "", side } = match.groups ?? {};
    switch (type) {
      case "core":
        return { type, side: "shared", name: "mechanaria-engine-core", folder };
      case "tools":
        return { type, side: "shared", name: "mechanaria-tools", folder };
      case "systems":
        return {
          type,
          side: side as Side,
          name: `mechanaria-engine-${side}`,
          folder,
        };
      case "folder":
        // Only this Node library checks both sides of a game before either runs.
        return { type, side: "shared", name: "mechanaria-game-folder", folder };
      case "module":
      case "group":
        return {
          type,
          side: side as Side,
          name: `mechanaria-${name}-${side}`,
          folder,
        };
      case "game":
        return { type, side: "shared", name: `mechanaria-${name}`, folder };
      case "theme":
        return { type, side: "frontend", name: "mechanaria-theme", folder };
      case "editing":
        return {
          type,
          side: "shared",
          name: "mechanaria-studio-editing",
          folder,
        };
      case "preview":
      case "parts":
        return {
          type,
          side: "frontend",
          name: `mechanaria-studio-${type}`,
          folder,
        };
      case "view":
        return {
          type,
          side: "frontend",
          name: `mechanaria-studio-${name}`,
          folder,
        };
      case "studio":
        return { type, side: "frontend", name: "mechanaria-studio", folder };
      case "app":
        return {
          type,
          side: name === "client" ? "frontend" : "backend",
          name: `mechanaria-${name}`,
          folder,
        };
    }
  }
  return undefined;
}

export function tagsOf({ type, side }: Library): readonly string[] {
  return ["product:mechanaria", `type:${type}`, `side:${side}`];
}
