import type { Problem } from "../contract/index.ts";
import {
  own,
  type Game,
  type GraphSide,
  type World,
} from "../document/index.ts";
import {
  orchestrationsIn,
  blocksOf,
  resolveGraph,
  type ResolvedGroup,
  type ResolvedModule,
  type SceneTree,
} from "../graph/index.ts";
import type { MathFacts } from "../math/index.ts";
import { answersByKind } from "./answers-by-kind.ts";
import { jumpWarnings } from "./jump-warnings.ts";
import { symbolProblems } from "./symbol-problems.ts";

/** A scene as the check needs it. What a scene reader gives can be passed in as it is. */
export interface CheckedScene extends SceneTree {
  readonly grid: { readonly columns: number; readonly rows: number };
  readonly symbols?:
    ReadonlyMap<string, unknown> | ReadonlySet<string> | readonly string[];
}

/** What one side of a game is checked with. Nothing here runs. */
export interface CheckedParts {
  /** A document that `checkGame` has passed. */
  readonly game: Game;
  readonly side: GraphSide;
  /** What the libraries and the systems of this side publish. */
  readonly world: World;
  readonly math: MathFacts;
  /** Every scene of the game, by its id. Only the frontend needs them. */
  readonly scenes?: Readonly<Record<string, CheckedScene>>;
}

export interface GameCheck {
  /** The game must not run with any of these. */
  readonly errors: readonly Problem[];
  /** It runs, but something is missing, provisional or uncertain. */
  readonly warnings: readonly Problem[];
}

/** The rules in schemas/RULES.md that need the math. */
const sameMath = 50;
const isAnswered = 51;
const sameGrid = 53;
const drawnByCode = 54;

/** Says everything that is wrong with one graph of a game, before it runs. */
export function gameCheck({
  game,
  side,
  world,
  math,
  scenes = {},
}: CheckedParts): GameCheck {
  const { top, problems, warnings } = resolveGraph(game, side, world, scenes);
  const errors = [...problems];
  if (game.math.identity !== math.identity) {
    errors.push({
      rule: sameMath,
      at: "math/identity",
      message: `The game is made for the math ${game.math.identity}, and this is ${math.identity}.`,
    });
  }
  // Only the frontend presents the recorded round and has scenes.
  if (side === "backend") return { errors, warnings };

  const kinds = isWhole(top) ? answersByKind(top, math.events) : [];
  const unanswered = kinds
    .filter(({ answered }) => answered === "missing")
    .map(({ kind, claimedBy }) => ({
      rule: isAnswered,
      at: `${side}/orchestrations`,
      message: `Nothing answers the event "${kind}".${claimedBy.length > 0 ? " It is claimed, but one that no claim reaches would be passed over." : ""} Add an orchestration, or answer it with nothing.`,
    }));
  return {
    errors: [
      ...errors,
      ...unanswered,
      ...gridProblems(game, math, scenes),
      ...once(
        orchestrationsIn(top).flatMap((one) =>
          symbolProblems(blocksOf(one), math.symbols),
        ),
      ),
    ],
    warnings: [
      ...warnings,
      ...drawnLooks(top, math.symbols, scenes).map(({ at, message }) => ({
        rule: drawnByCode,
        at,
        message,
      })),
      ...once(jumpWarnings(top)),
    ],
  };
}

/** Whether every link led somewhere. What is missing may be what answers an event. */
export function isWhole({ group, children }: ResolvedGroup): boolean {
  return Object.keys(group.children).every((name) => {
    const child = own(children, name);
    return child && (!("group" in child) || isWhole(child));
  });
}

function gridProblems(
  game: Game,
  { grid: { reels, rows } }: MathFacts,
  scenes: Readonly<Record<string, CheckedScene>>,
): Problem[] {
  return Object.keys(game.scenes).flatMap((id): Problem[] => {
    const grid = own(scenes, id)?.grid;
    if (grid?.columns === reels && grid.rows === rows) return [];
    const message = grid
      ? `The scene has ${grid.columns} reels of ${grid.rows}, and the math has ${reels} of ${rows}.`
      : `Nobody gave the scene "${id}", so its grid is not known.`;
    return [{ rule: sameGrid, at: `scenes/${id}`, message }];
  });
}

export interface DrawnLook {
  readonly what: string;
  readonly until: string;
  /** The titles that the modules' libraries have. */
  readonly by: readonly string[];
  /** The paths of the modules that draw it. */
  readonly paths: readonly string[];
  /** The place of the first module that draws it. */
  readonly at: string;
  /** The full rule 54 warning message. */
  readonly message: string;
}

function symbolIdsOf(scene: CheckedScene | undefined): ReadonlySet<string> {
  const symbols = scene?.symbols;
  if (!symbols) return new Set();
  if ("get" in symbols) return new Set(symbols.keys());
  if ("has" in symbols) return symbols;
  return new Set(symbols);
}

/** One warning for each look, however many modules draw it. */
export function drawnLooks(
  top: ResolvedGroup,
  mathSymbols: readonly string[],
  scenes: Readonly<Record<string, CheckedScene>>,
): DrawnLook[] {
  const found = new Map<
    string,
    { what: string; until: string; by: string[]; paths: string[]; at: string }
  >();
  const add = (
    key: string,
    what: string,
    until: string,
    title: string,
    path: string,
    at: string,
  ) => {
    const look = found.get(key) ?? { what, until, by: [], paths: [], at };
    if (!look.by.includes(title)) look.by.push(title);
    look.paths.push(path);
    found.set(key, look);
  };
  for (const { place, library, references } of modulesIn(top)) {
    const { title, drawnByCode: drawn } = library.descriptor;
    const sceneId = Object.values(references).find(
      (ref): ref is { readonly scene: string; readonly element: string } =>
        ref !== undefined && "scene" in ref,
    )?.scene;
    const pictured = symbolIdsOf(sceneId ? own(scenes, sceneId) : undefined);
    for (const { what, until, forEachSymbol } of drawn) {
      if (forEachSymbol) {
        if (!sceneId) continue;
        for (const symbol of mathSymbols) {
          if (pictured.has(symbol)) continue;
          const label = `Symbol "${symbol}" in scene "${sceneId}"`;
          add(
            JSON.stringify([label, until]),
            label,
            until,
            title,
            place.path,
            place.at,
          );
        }
      } else {
        add(
          JSON.stringify([what, until]),
          what,
          until,
          title,
          place.path,
          place.at,
        );
      }
    }
  }
  return [...found.values()].map(({ what, until, by, paths, at }) => ({
    what,
    until,
    by,
    paths,
    at,
    message: `Drawn by code: ${what} (${by.join(", ")}). It ends when: ${until}`,
  }));
}

function modulesIn({ children }: ResolvedGroup): ResolvedModule[] {
  return Object.values(children).flatMap((child) =>
    "library" in child ? [child] : modulesIn(child),
  );
}

/** What two orchestrations lead to is found twice. */
function once(problems: readonly Problem[]): Problem[] {
  return [
    ...new Map(
      problems.map((problem) => [JSON.stringify(problem), problem]),
    ).values(),
  ];
}
