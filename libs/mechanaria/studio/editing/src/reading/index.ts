// What a document means: the module tree, the model fields and what is wrong.
import type {
  Child,
  Link,
  ModuleDescriptor,
  ReferenceTarget,
  Setting,
} from "mechanaria-engine-core/contract";
import { published } from "mechanaria-engine-core/contract";
import {
  faceOfGroup,
  groupOf,
  linkedLibrary,
  own,
  settingBehind,
  type Face,
  type Game,
  type World,
} from "mechanaria-engine-core/document";
import {
  drawnLooks,
  gameCheck,
  quietFallProblems,
} from "mechanaria-engine-core/game-check";
import {
  resolveGraph,
  type ResolvedGroup,
  type ResolvedModule,
} from "mechanaria-engine-core/graph";
import type { MathFacts } from "mechanaria-engine-core/math";
import type { Address } from "../commands/index.ts";
import type {
  ModuleNode,
  Reading,
  ReferenceRow,
  SettingRow,
} from "../document/index.ts";
import type { SampleRound } from "../rounds/index.ts";
import type { StudioScene } from "../scenes/index.ts";

export interface ReadParts {
  readonly game: Game;
  readonly world: World;
  readonly math: MathFacts;
  readonly scenes: Readonly<Record<string, StudioScene>>;
  /** The recorded rounds at hand, which some rules need. */
  readonly rounds?: readonly SampleRound[];
}

type Resolved = ResolvedModule | ResolvedGroup;
type Value = SettingRow["value"];

/** The same thing in the graph three ways, to tell where each value comes from. */
interface Views {
  /** As the game runs. */
  readonly is: Resolved;
  /** Without any setting that the game sets. */
  readonly standard: Resolved | undefined;
  /** Without scenes, so that no part is found by its name. */
  readonly linked: Resolved | undefined;
}

export function read({
  game,
  world,
  math,
  scenes,
  rounds = [],
}: ReadParts): Reading {
  const { top, fields } = resolveGraph(game, "frontend", world, scenes);
  const { errors, warnings } = gameCheck({
    game,
    side: "frontend",
    world,
    math,
    scenes,
  });
  const looks = drawnLooks(top, math.symbols, scenes);
  const views: Views = {
    is: top,
    standard: resolveGraph(withoutSettings(game), "frontend", world, scenes)
      .top,
    linked: resolveGraph(game, "frontend", world, {}).top,
  };
  return {
    top: nodeOf(views, { kind: "game", title: game.title }, game, world, looks),
    systems: world.systems,
    fields: { ...world.engineFields, ...fields },
    graph: top,
    world,
    math,
    scenes,
    errors: [
      ...errors,
      ...quietFallProblems(
        game,
        world,
        rounds.map(({ answer }) => answer.round),
      ),
    ],
    warnings,
  };
}

/** The game with its links setting nothing. What libraries set inside stays. */
function withoutSettings(game: Game): Game {
  return withLinks(game, (link) => ({ ...link, settings: {} }));
}

function withoutOverrides(game: Game): Game {
  return withLinks(game, (link) => ({
    ...link,
    settings: {},
    references: {},
  }));
}

function withLinks(game: Game, change: (link: Link) => Link): Game {
  const strip = (group: Game["frontend"]): Game["frontend"] => ({
    ...group,
    children: Object.fromEntries(
      Object.entries(group.children).map(([name, child]): [string, Child] => [
        name,
        "group" in child
          ? { ...child, group: strip(child.group) }
          : change(child),
      ]),
    ),
  });
  return { ...game, frontend: strip(game.frontend) };
}

/** What a node is, besides what its place in the graph says. */
interface Heading {
  readonly kind: ModuleNode["kind"];
  readonly title: string;
  readonly about?: string;
  readonly library?: NonNullable<ModuleNode["library"]>;
}

function childViews(views: Views, name: string): Views | undefined {
  const inside = (of: Resolved | undefined) =>
    of && "children" in of ? own(of.children, name) : undefined;
  const is = inside(views.is);
  return (
    is && {
      is,
      standard: inside(views.standard),
      linked: inside(views.linked),
    }
  );
}

function headingOf(name: string, child: Child, world: World): Heading {
  if ("group" in child) return { kind: "group", title: child.title };
  const library = linkedLibrary(child, world);
  if (!library) return { kind: "module", title: child.title ?? name };
  const { title, about, version } = published(library);
  return {
    kind: "descriptor" in library ? "module" : "group",
    title: child.title ?? title,
    about,
    library: { name: child.library, version },
  };
}

/** The link of the game at a place, as in `frontend/children/hud`. */
export function writtenAt(game: Game, at: string): Link | undefined {
  // Every third step is a name: `frontend/children/<name>/group/children/<name>`.
  const names = at.split("/").filter((_, index) => index % 3 === 2);
  const last = names.pop() ?? "";
  let group = game.frontend;
  for (const name of names) {
    const child = own(group.children, name);
    if (!child || !("group" in child)) return undefined;
    group = child.group;
  }
  const child = own(group.children, last);
  return child && "library" in child ? child : undefined;
}

function nodeOf(
  views: Views,
  heading: Heading,
  game: Game,
  world: World,
  looks: ReturnType<typeof drawnLooks>,
): ModuleNode {
  const { is } = views;
  const { place } = is;
  const inside = place.inside !== undefined && place.inside !== "";
  const node = { path: place.path, ...heading, inside };

  if ("library" in is) {
    const { descriptor } = is.library;
    return {
      ...node,
      face: { ...descriptor, children: {} },
      drawnByCode: looks
        .filter(({ paths }) => paths.includes(place.path))
        .map(({ what, until }) => ({ what, until })),
      settings: moduleSettings(views, descriptor, game, world),
      references: moduleReferences(views, descriptor, game),
      orchestrations: [],
      children: [],
    };
  }

  const children = Object.entries(is.group.children).flatMap(
    ([name, child]) => {
      const found = childViews(views, name);
      return found
        ? [
            {
              name,
              node: nodeOf(
                found,
                headingOf(name, child, world),
                game,
                world,
                looks,
              ),
            },
          ]
        : [];
    },
  );
  const face = faceOfGroup(is.group, world);
  return {
    ...node,
    face,
    drawnByCode: [],
    settings: groupSettings(views, is, face, game, world),
    references: children.flatMap(({ name, node: child }) =>
      child.references.map((row) => ({
        ...row,
        name: `${name}.${row.name}`,
      })),
    ),
    orchestrations: Object.entries(is.group.orchestrations).map(
      ([name, { title }]) => ({
        at: `${place.at}/orchestrations/${place.inside ?? ""}${name}`,
        title,
      }),
    ),
    children: children.map((child) => child.node),
  };
}

/**
 * What the game writes on a link, by the setting each name stands for. A link to a group
 * may only use the names that the group exposes.
 */
function writtenSettings(
  game: Game,
  world: World,
  at: string,
): ReadonlyMap<string, string> {
  const link = writtenAt(game, at);
  if (!link) return new Map();
  const group = groupOf(link, world);
  const face = group && faceOfGroup(group, world);
  return new Map(
    Object.keys(link.settings)
      .filter((name) => !face || own(face.settings, name))
      .map((name) => [settingBehind(group, name, world), name]),
  );
}

/** The name by which the game overrides a setting of what is at a place. */
function overrideOf(
  game: Game,
  world: World,
  { at, inside = "" }: Resolved["place"],
  setting: string,
): string | undefined {
  return writtenSettings(game, world, at).get(`${inside}${setting}`);
}

/** A setting's row. It can be set where the game has the link itself. */
function settingRow(
  name: string,
  setting: Setting,
  value: Value,
  standard: Value,
  place: Resolved["place"],
  written: { readonly changed: boolean; readonly by: string },
): SettingRow {
  return {
    name,
    setting,
    value,
    standard,
    changed: written.changed,
    ...(place.inside === "" && { at: { link: place.at, name: written.by } }),
  };
}

function moduleSettings(
  { is, standard }: Views,
  descriptor: ModuleDescriptor,
  game: Game,
  world: World,
): SettingRow[] {
  if (!("library" in is)) return [];
  return Object.entries(descriptor.settings).flatMap(([name, setting]) => {
    const value = own(is.settings, name);
    const usual =
      standard && "library" in standard
        ? own(standard.settings, name)
        : undefined;
    const by = overrideOf(game, world, is.place, name);
    return value === undefined || usual === undefined
      ? []
      : [
          settingRow(name, setting, value, usual, is.place, {
            changed: by !== undefined,
            by: by ?? name,
          }),
        ];
  });
}

/** The module that has a setting which a group exposes. */
function moduleBehind(
  from: Resolved | undefined,
  path: readonly string[],
): ResolvedModule | undefined {
  if (!from || "library" in from) return from;
  const [first = "", ...rest] = path;
  return moduleBehind(own(from.children, first), rest);
}

function groupSettings(
  { is, standard }: Views,
  { group, place }: ResolvedGroup,
  face: Face,
  game: Game,
  world: World,
): SettingRow[] {
  const link = writtenAt(game, place.at);
  return Object.entries(face.settings).flatMap(([name, setting]) => {
    const real = settingBehind(group, name, world);
    const path = real.split(".");
    const leaf = path.at(-1) ?? "";
    const module = moduleBehind(is, path);
    const value = module && own(module.settings, leaf);
    const unset = moduleBehind(standard, path);
    const usual = unset && own(unset.settings, leaf);
    if (!module || value === undefined || usual === undefined) return [];
    // A link may write the setting by another of its names.
    const by =
      own(link?.settings, name) === undefined
        ? (overrideOf(game, world, place, real) ?? name)
        : name;
    const changed = overrideOf(game, world, module.place, leaf) !== undefined;
    return [settingRow(name, setting, value, usual, place, { changed, by })];
  });
}

function moduleReferences(
  { is, linked }: Views,
  descriptor: ModuleDescriptor,
  game: Game,
): ReferenceRow[] {
  if (!("library" in is)) return [];
  const { at, inside = "" } = is.place;
  const written = writtenAt(game, at);
  return Object.entries(descriptor.references).map(([name, reference]) => {
    const target = own(is.references, name);
    const key = `${inside}${name}`;
    const from = own(written?.references, key)
      ? "game"
      : !target
        ? "unset"
        : linked && "library" in linked && own(linked.references, name)
          ? "library"
          : "name";
    return {
      name,
      reference,
      ...(target && { target }),
      from,
      at: { link: at, name: key },
    };
  });
}

/** The node of the tree with this path. */
export function nodeAt(top: ModuleNode, path: string): ModuleNode | undefined {
  if (top.path === path) return top;
  for (const child of top.children) {
    const found = nodeAt(child, path);
    if (found) return found;
  }
  return undefined;
}

/** What the library itself points a reference at, whatever the game writes. */
export function libraryTarget(
  game: Game,
  world: World,
  { link, name }: Address,
): ReferenceTarget | undefined {
  // Without scenes, no part is found by its name.
  const { top } = resolveGraph(withoutOverrides(game), "frontend", world, {});
  const find = (node: Resolved): ReferenceTarget | undefined => {
    if (!("library" in node)) {
      return Object.values(node.children).map(find).find(Boolean);
    }
    const { at, inside = "" } = node.place;
    return at === link && name.startsWith(inside)
      ? own(node.references, name.slice(inside.length))
      : undefined;
  };
  return find(top);
}

/** The row of a setting that the game can set at this address. */
export function settingAt(
  top: ModuleNode,
  { link, name }: Address,
): SettingRow | undefined {
  const row = top.settings.find(
    (one) => one.at?.link === link && one.name === name,
  );
  if (row) return row;
  for (const child of top.children) {
    const found = settingAt(child, { link, name });
    if (found) return found;
  }
  return undefined;
}
