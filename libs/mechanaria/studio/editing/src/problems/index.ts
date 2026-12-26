// Everything that is wrong or unfinished in a game, and the place of each thing.
import { isWhole } from "mechanaria-engine-core/game-check";
import type { ResolvedGroup } from "mechanaria-engine-core/graph";
import type { DocumentState, ModuleNode, Reading } from "../document/index.ts";
import type { Game, Problem } from "../core/index.ts";
import { readOrchestrations } from "../orchestrations/index.ts";
import { eventWords } from "../round/index.ts";
import type { Target } from "../selection/index.ts";
import { oncePerReading, soundUses } from "../sound-uses/index.ts";

/**
 * For each row of the module tree, what is found in it or below it. A row is a module's
 * or a group's path, or an orchestration's place. The game's orchestrations have one
 * too. The deeper rows come first.
 */
export function problemRows<Found extends { readonly at: string }>(
  top: ModuleNode,
  problems: readonly Found[],
): ReadonlyMap<string, ReadonlySet<Found>> {
  const under = new Map<string, Set<Found>>();
  for (const problem of problems) {
    for (
      let at = problem.at;
      at;
      at = at.slice(0, Math.max(0, at.lastIndexOf("/")))
    ) {
      const found = under.get(at);
      if (found) found.add(problem);
      else under.set(at, new Set([problem]));
    }
  }

  const rows = new Map<string, ReadonlySet<Found>>();
  function visit(node: ModuleNode): ReadonlySet<Found> {
    const path = node.path.replace(/\/$/, "");
    const at =
      node.kind === "group" && !node.library
        ? path.replace(/\/group$/, "")
        : path;
    const found = new Set(under.get(at));
    for (const { at } of node.references) {
      for (const problem of under.get(referenceAt(at)) ?? []) {
        found.add(problem);
      }
    }
    for (const { at } of node.orchestrations) {
      const problems = under.get(at);
      if (!problems) continue;
      rows.set(at, problems);
      for (const problem of problems) found.add(problem);
    }
    for (const child of node.children) {
      for (const problem of visit(child)) found.add(problem);
    }
    rows.set(node.path, found);
    return found;
  }
  visit(top);
  const summaryAt = `${top.path}/orchestrations`;
  const summary = under.get(summaryAt);
  if (summary) rows.set(summaryAt, summary);
  return rows;
}

/** A place that shows a problem, and what a button to it says. */
export interface ProblemPlace {
  readonly target: Target;
  readonly show: string;
}

/** One row of the list. */
export interface Issue {
  /** The same for the same thing after another change. */
  readonly id: string;
  readonly severity: "error" | "warning";
  readonly title: string;
  readonly text: string;
  /** The nearest first. A view goes to the first that it can open. */
  readonly places: readonly ProblemPlace[];
}

/** The rules in the core's schemas/RULES.md that the list words itself. */
const isThere = 18;
const isSet = 30;
const sameMath = 50;
const isAnswered = 51;
const drawnByCode = 54;

const phrases: Partial<Record<Problem["rule"], string>> = {
  2: "a value does not fit",
  5: "a name is taken",
  6: "names something it cannot reach",
  7: "a call has the wrong parameters",
  8: "a call keeps what it does not wait for",
  9: "reads what nothing declares",
  10: "sets a field of the engine",
  11: "a field is declared twice",
  12: "leads back to itself",
  13: "links a library that is not there",
  14: "changes what the library does not have",
  15: "shows what its children do not have",
  16: "a trigger has no answer",
  17: "replaces what is locked",
  18: "names something the game does not have",
  50: "is made for another math",
  52: "compares a symbol that the math does not have",
  53: "does not fit the math's grid",
  55: "may differ after a jump",
  56: "may differ after a jump",
  57: "may differ after a jump",
};

const listed = oncePerReading(listIssues);

/** The errors first. Worked out once for each reading of a game. */
export function issuesOf({
  game,
  reading,
}: Pick<DocumentState, "game" | "reading">): readonly Issue[] {
  return listed(game, reading);
}

function listIssues(game: Game, reading: Reading): readonly Issue[] {
  const all = [...reading.errors, ...reading.warnings];
  const nodes = nodesIn(reading.top);
  const rows = problemRows(reading.top, all);
  const titles = titlesOf(nodes);

  /** A scene's id may hold a "/", so the game's ids are asked. */
  const sceneOf = (at: string): string => {
    const [id] = Object.keys(game.scenes)
      .filter((id) => `${at}/`.startsWith(`scenes/${id}/`))
      .toSorted((left, right) => right.length - left.length);
    return id ?? at.slice("scenes/".length);
  };

  /** The rows of the tree that hold it, the deepest first. */
  const rowsOf = (problem: Problem) =>
    [...rows].filter(([, held]) => held.has(problem)).map(([row]) => row);

  const placesOf = (problem: Problem): ProblemPlace[] => {
    const [first = "", second = ""] = problem.at.split("/");
    if (first === "math") {
      return [{ target: { kind: "math" }, show: "Show the math" }];
    }
    const scene =
      first === "scenes"
        ? sceneOf(problem.at)
        : first === "stage"
          ? game.stage[Number(second)]
          : undefined;
    if (scene !== undefined) return [scenePlace(scene)];
    return rowsOf(problem).flatMap((row): ProblemPlace[] => {
      // The game itself shows nothing of one problem.
      if (row === reading.top.path) return [];
      const node = nodes.get(row);
      if (node) return [modulePlace(node)];
      if (row === `${reading.top.path}/orchestrations`) {
        return problem.at === row
          ? [{ target: { kind: "mode-map" }, show: "Show on the mode map" }]
          : [];
      }
      const block = blockAt(problem.at, row);
      return [
        ...(block === undefined
          ? []
          : [
              {
                target: { kind: "block" as const, at: block },
                show: "Show the action",
              },
            ]),
        {
          target: { kind: "orchestration", at: row },
          show: "Show the orchestration",
        },
      ];
    });
  };

  /** The deepest block of the orchestration that holds the place. */
  const blockAt = (at: string, orchestration: string): string | undefined => {
    const { blocks } = readOrchestrations({ game, reading });
    for (
      let place = at;
      place.length > orchestration.length;
      place = place.slice(0, place.lastIndexOf("/"))
    ) {
      if (blocks.has(place)) return place;
    }
    return undefined;
  };

  /** What the place of a problem is called. */
  const nameOf = (problem: Problem): string => {
    const [first = ""] = problem.at.split("/");
    if (first === "math") return "The game";
    if (first === "scenes") return `Scene ${sceneOf(problem.at)}`;
    if (first === "stage") return "The stage";
    for (const row of rowsOf(problem)) {
      const title = titles.get(row);
      if (title !== undefined && row !== reading.top.path) return title;
    }
    return "The game";
  };

  const usual = (
    problem: Problem,
    severity: Issue["severity"],
    title = `${nameOf(problem)} · ${phrases[problem.rule] ?? "has a problem"}`,
    text = problem.message,
    places = placesOf(problem),
  ): Issue => ({
    id: JSON.stringify([problem.rule, problem.at, problem.message]),
    severity,
    title,
    text,
    places,
  });

  const unanswered = (problem: Problem): Issue => {
    const kind = /"([^"]*)"/.exec(problem.message)?.[1] ?? "An event";
    const claimed = problem.message.includes("It is claimed")
      ? " It is claimed, but one that no claim reaches would be passed over."
      : "";
    return usual(
      problem,
      "error",
      `${capital(eventWords(kind).name)} has no orchestration`,
      `The math package records this event. The game cannot run until it is answered.${claimed}`,
    );
  };

  const errors = reading.errors.map((problem) => {
    if (problem.rule === isAnswered) return unanswered(problem);
    if (problem.rule === sameMath) {
      return usual(problem, "error", "The game is made for another math");
    }
    return usual(problem, "error");
  });

  const unset = unsetRows(unsetReferences(nodes, reading.warnings), usual);

  const unused = [...soundUses(game, reading)].flatMap(([sound, uses]) => {
    if (uses.length > 0) return [];
    const title = Object.hasOwn(game.sounds, sound)
      ? game.sounds[sound]?.title
      : undefined;
    return [
      {
        id: JSON.stringify(["unused", sound]),
        severity: "warning" as const,
        title: `${title ?? sound} is not used`,
        text: "No module, orchestration or scene plays it.",
        places: [
          {
            target: { kind: "sound" as const, sound },
            show: "Show in the bank",
          },
        ],
      },
    ];
  });

  const looks = looksIn(reading.graph);
  const drawn = reading.warnings
    .filter(({ rule }) => rule === drawnByCode)
    .map((problem) => {
      const look = looks.get(problem.message);
      const by = (look?.paths ?? []).flatMap((path) => nodes.get(path) ?? []);
      const [first] = by;
      if (!look || !first) return usual(problem, "warning");
      const names = [...new Set(by.map(({ title }) => title))];
      return usual(
        problem,
        "warning",
        `${list(names)} ${names.length === 1 ? "draws" : "draw"} in code`,
        `${look.what} until ${look.until}`,
        [modulePlace(first)],
      );
    });

  const rest = reading.warnings
    .filter(({ rule }) => rule !== isSet && rule !== drawnByCode)
    .map((problem) => usual(problem, "warning"));

  return [...errors, ...unset, ...unused, ...drawn, ...rest];
}

interface Look {
  readonly what: string;
  readonly until: string;
  /** The titles that the modules' libraries have. */
  readonly by: Set<string>;
  /** The paths of the modules that draw it. */
  readonly paths: string[];
}

/**
 * The looks that code draws, each under the whole message of the core's warning for
 * it. The warning names no module of the game.
 */
function looksIn(top: ResolvedGroup): ReadonlyMap<string, Look> {
  const looks = new Map<string, Look>();
  function visit({ children }: ResolvedGroup) {
    for (const child of Object.values(children)) {
      if (!("library" in child)) {
        visit(child);
        continue;
      }
      const { title, drawnByCode: drawn } = child.library.descriptor;
      for (const { what, until } of drawn) {
        const key = JSON.stringify([what, until]);
        const look = looks.get(key) ?? {
          what,
          until,
          by: new Set(),
          paths: [],
        };
        look.by.add(title);
        look.paths.push(child.place.path);
        looks.set(key, look);
      }
    }
  }
  visit(top);
  return new Map(
    [...looks.values()].map((look) => [
      `Drawn by code: ${look.what} (${[...look.by].join(", ")}). It ends when: ${look.until}`,
      look,
    ]),
  );
}

/**
 * Whether it is about a reference that points at something gone. Inside a library group
 * the core reports it at the link, and says where in its words.
 */
function isLost({ rule, at, message }: Problem): boolean {
  if (rule !== isThere) return false;
  return at.endsWith("/library")
    ? /^Inside it, at [^:]*\/references\/[^/:]+\/(element|scene|sound): /.test(
        message,
      )
    : /\/references\/[^/]+(\/(element|scene|sound))?$/.test(at);
}

/**
 * The references that are not set, as the list has rows for them. The parts that
 * take their element from an unset root count with that root. One that no module
 * of the tree has stands alone.
 */
function unsetReferences(
  nodes: ReadonlyMap<string, ModuleNode>,
  warnings: readonly Problem[],
) {
  const open = new Map(
    warnings
      .filter(({ rule }) => rule === isSet)
      .map((problem) => [problem.at, problem]),
  );
  const owned = [...nodes.values()].flatMap((node) => {
    if (node.kind !== "module") return [];
    const unset = node.references.flatMap((row) => {
      const at = referenceAt(row.at);
      const problem = open.get(at);
      if (!problem) return [];
      open.delete(at);
      return [{ row, problem }];
    });
    const root = unset.find(({ row }) => row.name === "root");
    const parts = root
      ? unset.filter(({ row }) => "part" in row.reference)
      : [];
    return unset
      .filter((one) => !parts.includes(one))
      .map((one) => ({
        node,
        ...one,
        parts: one === root ? parts.length : 0,
      }));
  });
  return { owned, alone: [...open.values()] };
}

function unsetRows(
  { owned, alone }: ReturnType<typeof unsetReferences>,
  usual: (
    problem: Problem,
    severity: "warning",
    title?: string,
    text?: string,
    places?: ProblemPlace[],
  ) => Issue,
): Issue[] {
  const rows = owned.map(({ node, row, problem, parts }) => {
    const pick =
      row.reference.kind === "sound" ? "Pick a sound." : "Pick an element.";
    const why = problem.message.replace(/^.*? is not set\./, "");
    const theirs =
      parts === 0
        ? ""
        : parts === 1
          ? " 1 part takes its element from it."
          : ` ${parts} parts take their elements from it.`;
    return usual(
      problem,
      "warning",
      `${node.title} · ${row.name} is not set`,
      `${pick}${why}${theirs}`,
      [modulePlace(node)],
    );
  });
  return [...rows, ...alone.map((problem) => usual(problem, "warning"))];
}

/** What the whole game's panel says of each thing that is checked. */
export interface Checks {
  /** Missing when a library is not there, so that nothing is known. */
  readonly events?: { readonly answered: number; readonly of: number };
  /** References that are not set, and those that point at nothing. */
  readonly references: { readonly unset: number; readonly lost: number };
  /** The titles of the sounds that nothing plays. */
  readonly unused: readonly string[];
  /** The titles of the modules that draw in code. */
  readonly drawn: readonly string[];
}

export function checksOf(game: Game, reading: Reading): Checks {
  const { errors, warnings, math, top } = reading;
  const missing = errors.filter(({ rule }) => rule === isAnswered).length;
  const uses = soundUses(game, reading);
  const nodes = nodesIn(top);
  const { owned, alone } = unsetReferences(nodes, warnings);
  return {
    ...(isWhole(reading.graph) && {
      events: {
        answered: math.events.length - missing,
        of: math.events.length,
      },
    }),
    references: {
      unset: owned.length + alone.length,
      lost: errors.filter(isLost).length,
    },
    unused: Object.entries(game.sounds).flatMap(([id, { title }]) =>
      uses.get(id)?.length ? [] : [title],
    ),
    drawn: [
      ...new Set(
        [...nodes.values()].flatMap((node) =>
          node.drawnByCode.length > 0 ? [node.title] : [],
        ),
      ),
    ],
  };
}

/** A list as a sentence writes it. */
export function list(names: readonly string[]): string {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

function capital(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function referenceAt({ link, name }: { link: string; name: string }): string {
  return `${link}/references/${name}`;
}

/** Every node of the tree by its path. */
export function nodesIn(top: ModuleNode): ReadonlyMap<string, ModuleNode> {
  const nodes = new Map<string, ModuleNode>();
  function visit(node: ModuleNode) {
    nodes.set(node.path, node);
    for (const child of node.children) visit(child);
  }
  visit(top);
  return nodes;
}

function titlesOf(
  nodes: ReadonlyMap<string, ModuleNode>,
): ReadonlyMap<string, string> {
  return new Map(
    [...nodes.values()].flatMap((node): [string, string][] => [
      [node.path, node.title],
      ...node.orchestrations.map(({ at, title }): [string, string] => [
        at,
        title,
      ]),
    ]),
  );
}

function modulePlace(node: ModuleNode): ProblemPlace {
  return {
    target: { kind: "module", path: node.path },
    show: node.kind === "group" ? "Show the group" : "Show the module",
  };
}

function scenePlace(scene: string): ProblemPlace {
  return { target: { kind: "scene", scene }, show: "Show the scene" };
}
