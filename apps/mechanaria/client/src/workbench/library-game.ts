import {
  check,
  groupSchema,
  linkSchema,
  mustPass,
  published,
  type Child,
  type Library,
  type Link,
  type ReferenceTarget,
} from "mechanaria-engine-core/contract";
import {
  checkGame,
  circularLinks,
  faceOf,
  groupOf,
  type Face,
  type Game,
  type World,
} from "mechanaria-engine-core/document";
import {
  resolveGraph,
  type ResolvedGroup,
  type ResolvedModule,
} from "mechanaria-engine-core/graph";
import type { Scene, SceneElement } from "mechanaria-engine-frontend/scene";
import { bankOf, defaultSounds } from "./sounds.ts";

export type Scenes = Readonly<
  Record<string, Pick<Scene, "elements" | "revision">>
>;

/** What a person chose for a library, as a link in a game document holds it. */
export const choicesSchema = linkSchema.pick({
  settings: true,
  references: true,
});
export type Choices = Pick<Link, "settings" | "references">;

/** The language of the words that the workbench makes up. */
export const workbenchLanguage = "en";

/** The one child of the game. */
export const child = "library";

export interface LibraryGame {
  readonly game: Game;
  /** Undefined when the library links to itself. Its graph says so. */
  readonly face: Face | undefined;
  /** What the game sets, chosen or by default. */
  readonly choices: Choices;
}

/** The smallest game that runs a module or a group, for the frontend. */
export function gameOf(
  library: Library,
  world: World,
  scenes: Scenes,
  chosen: Choices,
): LibraryGame {
  const { name, version, title } = published(library);
  const link = { library: name, version, orchestrations: {}, ...chosen };
  const face = isCircular(link, world) ? undefined : faceOf(link, world);
  const defaults = face && {
    ...defaultRoots(face.references, scenes),
    ...defaultSounds(link, world),
    // Last, as what the game sets wins over what a group sets for what is in it.
    ...setInside(link, world),
  };
  const choices = {
    ...chosen,
    references: { ...defaults, ...chosen.references },
  };
  const game = mustPass(
    "The game of the workbench",
    checkGame({
      schemaVersion: 1,
      title,
      // The workbench runs no math.
      math: { identity: "0".repeat(64) },
      scenes: Object.fromEntries(
        Object.entries(scenes).map(([id, { revision }]) => [id, { revision }]),
      ),
      stage: [],
      sounds: bankOf(world.libraries),
      frontend: { children: { [child]: { ...link, ...choices } } },
      backend: {},
    }),
  );
  const { top } = resolveGraph(game, "frontend", world, scenes);
  const words = Object.fromEntries(
    wordKeysIn(top).map((key) => [key, asWords(key)]),
  );
  const text = { [workbenchLanguage]: words };
  return { game: { ...game, text }, face, choices };
}

/** The keys of the text table that the modules of a graph name in their settings. */
function wordKeysIn(resolved: ResolvedModule | ResolvedGroup): string[] {
  if ("children" in resolved) {
    return Object.values(resolved.children).flatMap(wordKeysIn);
  }
  const { library, settings } = resolved;
  return Object.entries(library.descriptor.settings).flatMap(
    ([name, { type }]) => (type === "word" ? [String(settings[name])] : []),
  );
}

/** `lessBet` as `Less bet`. */
function asWords(key: string) {
  const words = key.replaceAll(/[A-Z]/g, (one) => ` ${one.toLowerCase()}`);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What the links inside a group set, as in `counter.root`. The outer ones win. */
function setInside(
  child: Child,
  world: World,
  path = "",
): Record<string, ReferenceTarget> {
  const children = Object.entries(groupOf(child, world)?.children ?? {});
  return Object.fromEntries(
    children.flatMap(([name, inner]) => {
      const own = "library" in inner ? Object.entries(inner.references) : [];
      return [
        ...Object.entries(setInside(inner, world, `${path}${name}.`)),
        ...own.map(
          ([reference, target]) =>
            [`${path}${name}.${reference}`, target] as const,
        ),
      ];
    }),
  );
}

function isCircular(link: Choices & { library: string }, world: World) {
  const group = check(groupSchema, { children: { [child]: link } });
  return circularLinks(mustPass("The library", group), "", world).length > 0;
}

/**
 * An element for each `root` of a library: the innermost one that has every part the
 * module there names. Modules with the same parts each take another one, while there are
 * enough. The parts themselves are left to the graph, which finds them under the root.
 */
export function defaultRoots(
  references: Face["references"],
  scenes: Scenes,
): Record<string, ReferenceTarget> {
  const taken = new Set<string>();
  const roots: Record<string, ReferenceTarget> = {};
  for (const name of rootsIn(references)) {
    const module = name.slice(0, -root.length);
    const parts = Object.entries(references).flatMap(([other, reference]) =>
      reference.kind === "element" &&
      !reference.optional &&
      reference.part !== undefined &&
      other.startsWith(module) &&
      !other.slice(module.length).includes(".")
        ? [reference.part]
        : [],
    );
    const found = elementsWith(parts, scenes);
    const keyOf = (target: ReferenceTarget) => JSON.stringify([parts, target]);
    const free = found.find((target) => !taken.has(keyOf(target))) ?? found[0];
    if (!free) continue;
    taken.add(keyOf(free));
    roots[name] = free;
  }
  return roots;
}

const root = "root";

/** The names of the references that are the root of a module, at any depth. */
export function rootsIn(references: Face["references"]): string[] {
  return Object.keys(references).filter(
    (name) => name === root || name.endsWith(`.${root}`),
  );
}

function elementsWith(
  parts: readonly string[],
  scenes: Scenes,
): ReferenceTarget[] {
  const hasAll = ({ children }: SceneElement) => {
    const below = children.flatMap(withChildren);
    return parts.every((part) => below.some(({ name }) => name === part));
  };
  const found = Object.entries(scenes).flatMap(([scene, { elements }]) =>
    elements
      .flatMap(withChildren)
      .filter(
        (element) =>
          hasAll(element) &&
          (parts.length === 0 || !element.children.some(hasAll)),
      )
      .map(({ id }) => ({ scene, element: id })),
  );
  // Without parts every element would do, and the first one is as good as any.
  return parts.length === 0 ? found.slice(0, 1) : found;
}

/** An element and everything in it, front first. */
export function withChildren(element: SceneElement): SceneElement[] {
  return [element, ...element.children.flatMap(withChildren)];
}
