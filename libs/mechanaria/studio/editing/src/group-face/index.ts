// What the board shows: a group with what is behind each of its edges, and the game as the
// top group with what its modules point at.
import {
  published,
  type Block,
  type Orchestration,
} from "mechanaria-engine-core/contract";
import { nameOutside, own, type Game } from "mechanaria-engine-core/document";
import type { ResolvedGroup } from "mechanaria-engine-core/graph";
import type { ModuleNode, Reading, ReferenceRow } from "../document/index.ts";
import { elementPath } from "../controls/index.ts";
import { writtenAt } from "../reading/index.ts";
import type { StudioScene } from "../scenes/index.ts";

/** What is behind an edge: a row of a child, or an orchestration of the group. */
export type Behind =
  | {
      readonly kind: "trigger" | "event";
      readonly child: string;
      readonly name: string;
    }
  | { readonly kind: "answer"; readonly orchestration: string };

export interface BoardTrigger {
  readonly name: string;
  /** With what it is called, as in `spin(speed)`. */
  readonly text: string;
  readonly finishes: string;
  readonly behind: readonly Behind[];
}

export interface BoardChild {
  readonly name: string;
  readonly node: ModuleNode;
  /** The names under which the group exposes the whole child. */
  readonly whole: readonly string[];
  /** `outside` holds the names under which the group exposes each. */
  readonly triggers: readonly {
    readonly name: string;
    readonly text: string;
    readonly outside: readonly string[];
  }[];
  readonly events: readonly {
    readonly name: string;
    readonly outside: readonly string[];
  }[];
}

export interface BoardOrchestration {
  readonly name: string;
  readonly at: string;
  readonly title: string;
  /** This game has its own in place of the library's. */
  readonly overridden: boolean;
  /** What starts it, in the file's own names. Missing when only others run it. */
  readonly on?: string;
  /** The event of the group that its end announces. */
  readonly announces?: string;
  readonly calls: readonly string[];
  /** The titles of the orchestrations that it runs. */
  readonly runs: readonly string[];
}

export interface GroupBoard {
  readonly node: ModuleNode;
  readonly triggers: readonly BoardTrigger[];
  readonly whole: readonly { readonly name: string; readonly child: string }[];
  readonly settings: readonly {
    readonly name: string;
    readonly title: string;
    /** The title of the child that has it. */
    readonly from: string;
  }[];
  readonly events: readonly {
    readonly name: string;
    readonly behind: readonly Behind[];
  }[];
  readonly children: readonly BoardChild[];
  readonly orchestrations: readonly BoardOrchestration[];
}

export interface BoardReference {
  readonly label: string;
  /** For a root, how many parts of its module were found by name. */
  readonly byName: number;
  /** A part that the game points elsewhere by hand. */
  readonly moved: boolean;
  /** The last two names of the way to the element. Missing when it is not there. */
  readonly target?: readonly string[];
}

export interface GameBoard {
  readonly cards: readonly {
    readonly node: ModuleNode;
    /** What a module of a library is. */
    readonly type?: string;
    readonly references: readonly BoardReference[];
  }[];
  readonly orchestrations: {
    readonly count: number;
    readonly problem: boolean;
  };
}

/** The nodes from the game down to a group. Empty when the path names no group. */
export function groupTrail(top: ModuleNode, path: string): ModuleNode[] {
  if (top.kind === "module") return [];
  if (top.path === path) return [top];
  for (const child of top.children) {
    const rest = groupTrail(child, path);
    if (rest.length > 0) return [top, ...rest];
  }
  return [];
}

function resolvedAt(
  from: ResolvedGroup,
  path: string,
): ResolvedGroup | undefined {
  if (from.place.path === path) return from;
  for (const child of Object.values(from.children)) {
    if (!("group" in child)) continue;
    const found = resolvedAt(child, path);
    if (found) return found;
  }
  return undefined;
}

/** The orchestrations that the game writes on its own link to a group. */
function replacedBy(game: Game, { place }: ResolvedGroup): readonly string[] {
  if (place.inside !== "") return [];
  const link = writtenAt(game, place.at);
  return link ? Object.keys(link.orchestrations) : [];
}

function textOf(
  name: string,
  { with: parameters }: ModuleNode["face"]["triggers"][string],
): string {
  return `${name}(${Object.keys(parameters).join(", ")})`;
}

function blocksUnder(block: Block): readonly Block[] {
  if (block.block === "if") return [...block.then, ...(block.else ?? [])];
  return "do" in block ? block.do : [];
}

function allBlocks(blocks: readonly Block[]): Block[] {
  return blocks.flatMap((block) => [block, ...allBlocks(blocksUnder(block))]);
}

function orchestrationOf(
  name: string,
  orchestration: Orchestration,
  { group, place }: ResolvedGroup,
  replaced: readonly string[],
): BoardOrchestration {
  const { on } = orchestration;
  const blocks = allBlocks("do" in orchestration ? orchestration.do : []);
  const announces =
    on && "trigger" in on
      ? own(group.triggers, on.trigger)?.finishes
      : undefined;
  return {
    name,
    at: `${place.at}/orchestrations/${place.inside ?? ""}${name}`,
    title: orchestration.title,
    overridden: replaced.includes(name),
    ...(on && {
      on:
        "round" in on
          ? on.round
          : "trigger" in on
            ? on.trigger
            : `${on.target}.${on.event}`,
    }),
    ...(announces !== undefined && { announces }),
    calls: [
      ...new Set(
        blocks.flatMap((block) =>
          block.block === "call" ? [`${block.target}.${block.trigger}`] : [],
        ),
      ),
    ],
    runs: [
      ...new Set(
        blocks.flatMap((block) =>
          block.block === "run"
            ? [
                own(group.orchestrations, block.orchestration)?.title ??
                  block.orchestration,
              ]
            : [],
        ),
      ),
    ],
  };
}

function childOf(
  name: string,
  node: ModuleNode,
  { group }: ResolvedGroup,
): BoardChild {
  const { exposes } = group;
  const namesOf = (
    exposed: Readonly<Record<string, { readonly child: string }>>,
    matches: (name: string) => boolean,
  ) =>
    Object.entries(exposed)
      .filter(([outside, { child }]) => child === name && matches(outside))
      .map(([outside]) => outside);
  const triggers = Object.entries(node.face.triggers).map(
    ([trigger, published]) => ({
      name: trigger,
      text: textOf(trigger, published),
      outside: namesOf(
        exposes.triggers,
        (outside) => own(exposes.triggers, outside)?.trigger === trigger,
      ),
    }),
  );
  // Exposing a trigger also exposes the event that finishes it.
  const finishing = new Set(
    triggers
      .filter(({ outside }) => outside.length > 0)
      .map(({ name: trigger }) => own(node.face.triggers, trigger)?.finishes),
  );
  return {
    name,
    node,
    whole: Object.entries(exposes.children)
      .filter(([, child]) => child === name)
      .map(([outside]) => outside),
    triggers,
    events: Object.keys(node.face.events).map((event) => {
      const named = namesOf(
        exposes.events,
        (outside) => own(exposes.events, outside)?.event === event,
      );
      return {
        name: event,
        outside:
          named.length === 0 && finishing.has(event)
            ? [nameOutside(group, name, event)]
            : named,
      };
    }),
  };
}

export function groupBoard(
  game: Game,
  reading: Reading,
  path: string,
): GroupBoard | undefined {
  const node = groupTrail(reading.top, path).at(-1);
  const resolved = node && resolvedAt(reading.graph, path);
  if (!node || !resolved) return undefined;
  const { group } = resolved;

  const children = Object.entries(resolved.children).flatMap(
    ([name, child]) => {
      const found = node.children.find((one) => one.path === child.place.path);
      return found ? [childOf(name, found, resolved)] : [];
    },
  );
  const replaced = replacedBy(game, resolved);
  const orchestrations = Object.entries(group.orchestrations).map(
    ([name, orchestration]) =>
      orchestrationOf(name, orchestration, resolved, replaced),
  );
  const answersTo = (trigger: string): Behind[] =>
    Object.entries(group.orchestrations).flatMap(([name, { on }]) =>
      on && "trigger" in on && on.trigger === trigger
        ? [{ kind: "answer", orchestration: name }]
        : [],
    );
  const rows = (kind: "triggers" | "events", outside: string): Behind[] =>
    children.flatMap((child) =>
      child[kind]
        .filter((row) => row.outside.includes(outside))
        .map(({ name }) => ({
          kind: kind === "triggers" ? "trigger" : "event",
          child: child.name,
          name,
        })),
    );

  return {
    node,
    triggers: Object.entries(node.face.triggers).map(([name, trigger]) => ({
      name,
      text: textOf(name, trigger),
      finishes: trigger.finishes,
      behind: [...rows("triggers", name), ...answersTo(name)],
    })),
    whole: Object.entries(group.exposes.children).map(([name, child]) => ({
      name,
      child,
    })),
    settings: node.settings.map(({ name, setting }) => {
      const [first = ""] = name.split(".");
      const child =
        own(group.exposes.settings, name)?.child ??
        own(group.exposes.children, first) ??
        first;
      return {
        name,
        title: setting.title,
        from: children.find((one) => one.name === child)?.node.title ?? child,
      };
    }),
    events: Object.keys(node.face.events).map((name) => ({
      name,
      behind: [
        ...rows("events", name),
        ...Object.entries(group.triggers).flatMap(([trigger, { finishes }]) =>
          finishes === name ? answersTo(trigger) : [],
        ),
      ],
    })),
    children,
    orchestrations,
  };
}

/** Every module under a node, with the titles of the groups between them. */
function modulesUnder(
  node: ModuleNode,
  titles: readonly string[] = [],
): { readonly module: ModuleNode; readonly titles: readonly string[] }[] {
  return node.kind === "module"
    ? [{ module: node, titles }]
    : node.children.flatMap((child) =>
        modulesUnder(child, [...titles, child.title]),
      );
}

/** The roots, and the parts that the game points elsewhere by hand. */
function referencesOf(
  card: ModuleNode,
  scenes: Readonly<Record<string, StudioScene>>,
): BoardReference[] {
  return modulesUnder(card).flatMap(({ module, titles }) => {
    const found = module.references.filter(
      (row) => row.reference.kind === "element" && row.from === "name",
    ).length;
    return module.references.flatMap((row) => {
      const root = row.name === "root";
      if (row.reference.kind !== "element" || (!root && row.from !== "game")) {
        return [];
      }
      const name = root ? [] : [row.reference.title];
      const target = targetOf(row, scenes);
      return [
        {
          label: [...titles, ...name].join(" · ") || "root",
          byName: root && titles.length === 0 ? found : 0,
          moved: !root,
          ...(target && { target }),
        },
      ];
    });
  });
}

function targetOf(
  { target }: ReferenceRow,
  scenes: Readonly<Record<string, StudioScene>>,
): readonly string[] | undefined {
  if (!target || !("element" in target)) return undefined;
  const way = elementPath(scenes, target).map(({ name }) => name);
  return way.length > 0 ? [target.scene, ...way].slice(-2) : undefined;
}

export function gameBoard(
  { top, world, errors }: Reading,
  scenes: Readonly<Record<string, StudioScene>>,
): GameBoard {
  return {
    cards: top.children.map((node) => {
      const { library } = node;
      const found =
        library &&
        node.kind === "module" &&
        world.libraries.find((one) => {
          const { name, version } = published(one);
          return name === library.name && version === library.version;
        });
      return {
        node,
        ...(found && { type: published(found).title }),
        references: referencesOf(node, scenes),
      };
    }),
    orchestrations: {
      count: top.orchestrations.length,
      // An event that nothing answers is missing from the list itself.
      problem: errors.some(
        ({ at }) =>
          at === "frontend/orchestrations" ||
          at.startsWith("frontend/orchestrations/"),
      ),
    },
  };
}
