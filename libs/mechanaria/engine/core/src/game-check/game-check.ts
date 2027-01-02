import type { Problem } from "../contract/index.ts";
import {
  own,
  type Game,
  type GraphSide,
  type World,
} from "../document/index.ts";
import {
  elementWith,
  orchestrationsIn,
  blocksOf,
  resolveGraph,
  type ResolvedGroup,
  type ResolvedModule,
  type FoundBlock,
  type SceneTree,
} from "../graph/index.ts";
import type { MathFacts } from "../math/index.ts";
import {
  matchingElementClips,
  matchingSceneClips,
  parseMoveToTarget,
  type ClipFact,
} from "../systems/frontend/stage/index.ts";
import { answersByKind } from "./answers-by-kind.ts";
import { jumpWarnings } from "./jump-warnings.ts";
import { symbolProblems } from "./symbol-problems.ts";

interface CheckedGrid {
  readonly columns: number;
  readonly rows: number;
  /** What rests on each reel. Empty when the scene lists no symbols. */
  readonly rest?: readonly unknown[];
}

interface CheckedLook {
  readonly landscape: { readonly grid: CheckedGrid };
  readonly portrait?: { readonly grid: CheckedGrid };
}

/** A scene as the check needs it. What a scene reader gives can be passed in as it is. */
export interface CheckedScene extends SceneTree {
  readonly grid: CheckedGrid;
  readonly portrait?: SceneTree & { readonly grid: CheckedGrid };
  /** Whether the portrait opening uses a different row height. */
  readonly portraitRowsScaled?: boolean;
  readonly symbols: { has(id: string): boolean } | readonly string[];
  /** Set when the reels are cut by a mask picture. */
  readonly reelClip?: object;
  readonly looks?:
    | ReadonlyMap<string, CheckedLook>
    | { has(id: string): boolean }
    | readonly string[];
  readonly clips?: readonly ClipFact[];
  readonly warnings?: readonly { readonly message: string }[];
  /** The rows beyond the reel opening that the pictures of the symbols need. */
  readonly reelPadding?: {
    readonly above: number;
    readonly below: number;
    readonly blurAbove: number;
    readonly blurBelow: number;
  };
}

function isLookMap(
  looks: CheckedScene["looks"],
): looks is ReadonlyMap<string, CheckedLook> {
  return (
    looks !== undefined &&
    !Array.isArray(looks) &&
    "entries" in looks &&
    typeof looks.entries === "function"
  );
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

function collectErrors(
  game: Game,
  side: GraphSide,
  math: MathFacts,
  scenes: Readonly<Record<string, CheckedScene>>,
  top: ResolvedGroup,
  problems: readonly Problem[],
) {
  const errors = [...problems];
  if (game.math.identity !== math.identity) {
    errors.push({
      rule: sameMath,
      at: "math/identity",
      message: `The game is made for the math ${game.math.identity}, and this is ${math.identity}.`,
    });
  }
  // Only the frontend presents the recorded round and has scenes.
  if (side === "backend") return { errors, blocks: [] as FoundBlock[] };

  const kinds = isWhole(top) ? answersByKind(top, math.events) : [];
  const unanswered = kinds
    .filter(({ answered }) => answered === "missing")
    .map(({ kind, claimedBy }) => ({
      rule: isAnswered,
      at: `${side}/orchestrations`,
      message: `Nothing answers the event "${kind}".${claimedBy.length > 0 ? " It is claimed, but one that no claim reaches would be passed over." : ""} Add an orchestration, or answer it with nothing.`,
    }));
  const blocks = orchestrationsIn(top).flatMap(blocksOf);
  return {
    blocks,
    errors: [
      ...errors,
      ...unanswered,
      ...gridProblems(game, math, scenes),
      ...softEdgeProblems(top, math.symbols, scenes),
      ...anticipationProblems(top, scenes),
      ...rollingLookProblems(top),
      ...once([
        ...symbolProblems(blocks, math.symbols),
        ...lookProblems(blocks, scenes),
        ...moveToProblems(blocks, scenes),
      ]),
    ],
  };
}

/** Checks only the blocking errors of one graph of a game (without computing warnings). */
export function gameCheckErrors({
  game,
  side,
  world,
  math,
  scenes = {},
}: CheckedParts): readonly Problem[] {
  const { top, problems } = resolveGraph(game, side, world, scenes);
  return collectErrors(game, side, math, scenes, top, problems).errors;
}

/** Says everything that is wrong with one graph of a game, before it runs. */
export function gameCheck({
  game,
  side,
  world,
  math,
  scenes = {},
}: CheckedParts): GameCheck {
  const { top, problems, warnings } = resolveGraph(game, side, world, scenes);
  const { errors, blocks } = collectErrors(
    game,
    side,
    math,
    scenes,
    top,
    problems,
  );
  if (side === "backend") return { errors, warnings };
  return {
    errors,
    warnings: [
      ...warnings,
      ...drawnLooks(top, math.symbols, scenes).map(({ at, message }) => ({
        rule: drawnByCode,
        at,
        message,
      })),
      ...once(jumpWarnings(top)),
      ...once(clipWarnings(blocks, game, scenes)),
      ...Object.entries(scenes).flatMap(([id, scene]) =>
        (scene.warnings ?? []).map(({ message }): Problem => ({
          rule: "schema",
          at: `scenes/${id}`,
          message,
        })),
      ),
    ],
  };
}

function clipWarnings(
  blocks: readonly FoundBlock[],
  game: Game,
  scenes: Readonly<Record<string, CheckedScene>>,
): Problem[] {
  const fromCalls = blocks.flatMap(({ block, at }): Problem[] => {
    if (block.block !== "call" || block.target !== "stage") return [];
    if (block.trigger === "playClip") {
      const { element, clip } = block.with;
      if (
        !element ||
        !("value" in element) ||
        typeof element.value !== "object" ||
        element.value === null ||
        Array.isArray(element.value) ||
        !clip ||
        !("value" in clip) ||
        typeof clip.value !== "string"
      ) {
        return [];
      }
      const { scene, element: elementId } = element.value as {
        scene?: unknown;
        element?: unknown;
      };
      if (typeof scene !== "string" || typeof elementId !== "string") return [];
      const found = own(scenes, scene);
      if (!found) return [];
      const matches = matchingElementClips(found.clips, elementId, clip.value);
      if (matches.length === 1) return [];
      return [
        {
          rule: "schema",
          at: `${at}/with/clip/value`,
          message:
            matches.length === 0
              ? `The element "${elementId}" in scene "${scene}" has no clip "${clip.value}".`
              : `Multiple clips named "${clip.value}" exist on element "${elementId}" in scene "${scene}".`,
        },
      ];
    }
    if (block.trigger === "playSceneClip") {
      const { scene, clip, position } = block.with;
      if (
        !scene ||
        !("value" in scene) ||
        typeof scene.value !== "string" ||
        !clip ||
        !("value" in clip) ||
        typeof clip.value !== "string"
      ) {
        return [];
      }
      const found = own(scenes, scene.value);
      if (!found) return [];
      const matches = matchingSceneClips(found.clips, clip.value);
      if (matches.length !== 1) {
        return [
          {
            rule: "schema",
            at: `${at}/with/clip/value`,
            message:
              matches.length === 0
                ? `The scene "${scene.value}" has no clip "${clip.value}".`
                : `Multiple clips named "${clip.value}" exist on scene "${scene.value}".`,
          },
        ];
      }
      if (matches[0]!.needsPosition && !position) {
        return [
          {
            rule: "schema",
            at: `${at}/with`,
            message: `The clip "${clip.value}" in scene "${scene.value}" needs a reel position.`,
          },
        ];
      }
    }
    return [];
  });
  const fromIdle = Object.entries(game.scenes).flatMap(
    ([sceneId, { idle }]): Problem[] => {
      if (!idle) return [];
      const found = own(scenes, sceneId);
      if (!found) return [];
      return Object.entries(idle).flatMap(
        ([elementId, clipName]): Problem[] => {
          if (!elementWith(elementId, found.elements)) {
            return [
              {
                rule: "schema",
                at: `scenes/${sceneId}/idle/${elementId}`,
                message: `The scene "${sceneId}" has no element "${elementId}".`,
              },
            ];
          }
          if (clipName === null) return [];
          const matches = matchingElementClips(
            found.clips,
            elementId,
            clipName,
          );
          if (matches.length === 1) return [];
          return [
            {
              rule: "schema",
              at: `scenes/${sceneId}/idle/${elementId}`,
              message: `The element "${elementId}" in scene "${sceneId}" has no idle clip "${clipName}".`,
            },
          ];
        },
      );
    },
  );
  return [...fromCalls, ...fromIdle];
}

function lookProblems(
  blocks: readonly FoundBlock[],
  scenes: Readonly<Record<string, CheckedScene>>,
): Problem[] {
  return blocks.flatMap(({ block, at }): Problem[] => {
    if (
      block.block !== "call" ||
      block.target !== "stage" ||
      block.trigger !== "setLook"
    )
      return [];
    const { scene, look } = block.with;
    if (
      !scene ||
      !("value" in scene) ||
      typeof scene.value !== "string" ||
      !look ||
      !("value" in look) ||
      typeof look.value !== "string"
    )
      return [];
    const found = own(scenes, scene.value);
    if (!found) return [];
    const looks = found.looks;
    if (
      looks &&
      ("has" in looks ? looks.has(look.value) : looks.includes(look.value))
    )
      return [];
    return [
      {
        rule: 18,
        at: `${at}/with/look/value`,
        message: `The scene "${scene.value}" has no look "${look.value}".`,
      },
    ];
  });
}

function moveToProblems(
  blocks: readonly FoundBlock[],
  scenes: Readonly<Record<string, CheckedScene>>,
): Problem[] {
  return blocks.flatMap(({ block, at }): Problem[] => {
    if (
      block.block !== "call" ||
      block.target !== "stage" ||
      block.trigger !== "moveTo"
    ) {
      return [];
    }
    const { element, target } = block.with;
    const elVal = element && "value" in element ? element.value : undefined;
    if (typeof elVal !== "object" || elVal === null || Array.isArray(elVal)) {
      return [];
    }
    const { scene, element: id } = elVal as {
      scene?: unknown;
      element?: unknown;
    };
    if (typeof scene !== "string" || typeof id !== "string") return [];
    const found = own(scenes, scene);
    const out: Problem[] = [];
    const add = (path: string, message: string) => {
      out.push({ rule: 18, at: `${at}/with/${path}/value`, message });
    };
    const checkElement = (name: string, path: string) => {
      if (!found) return;
      if (!elementWith(name, found.elements)) {
        add(path, `Scene "${scene}" has no element "${name}".`);
      } else if (
        found.portrait &&
        !elementWith(name, found.portrait.elements)
      ) {
        add(path, `Scene "${scene}" portrait layout has no element "${name}".`);
      }
    };
    checkElement(id, "element");
    if (!target || !("value" in target)) return out;
    const parsed = parseMoveToTarget(target.value, scene, id);
    if (!parsed.ok) {
      add("target", parsed.problem);
    } else if ("element" in parsed.target) {
      checkElement(parsed.target.element, "target");
    } else if (
      found &&
      (parsed.target.column >= found.grid.columns ||
        parsed.target.row >= found.grid.rows)
    ) {
      add(
        "target",
        `Cell (${parsed.target.column}, ${parsed.target.row}) is outside the reels of "${scene}".`,
      );
    }
    return out;
  });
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
  { grid: { reels, rows }, symbols }: MathFacts,
  scenes: Readonly<Record<string, CheckedScene>>,
): Problem[] {
  return Object.keys(game.scenes).flatMap((id): Problem[] => {
    const scene = own(scenes, id);
    if (!scene) {
      return [
        {
          rule: sameGrid,
          at: `scenes/${id}`,
          message: `Nobody gave the scene "${id}", so its grid is not known.`,
        },
      ];
    }
    const found: Problem[] = [];
    const checkLayout = (
      layoutName: string | undefined,
      grid: { readonly columns: number; readonly rows: number },
    ) => {
      if (grid.columns === reels && grid.rows === rows) return;
      const subject = layoutName
        ? `The scene's ${layoutName} layout`
        : "The scene";
      const message = `${subject} has ${grid.columns} reels of ${grid.rows}, and the math has ${reels} of ${rows}.`;
      found.push({ rule: sameGrid, at: `scenes/${id}`, message });
    };
    checkLayout(undefined, scene.grid);
    if (scene.portrait) checkLayout("portrait", scene.portrait.grid);
    if (isLookMap(scene.looks)) {
      for (const [lookId, look] of scene.looks.entries()) {
        checkLayout(`look "${lookId}" landscape`, look.landscape.grid);
        if (look.portrait) {
          checkLayout(`look "${lookId}" portrait`, look.portrait.grid);
        }
      }
    }
    for (const message of portraitSymbolProblems(scene, symbols)) {
      found.push({ rule: "schema", at: `scenes/${id}`, message });
    }
    return found;
  });
}

/**
 * Anticipation adds cells to the next reel when the one before it lands. How far that
 * reel still is from its stop then has to hide the result: as many rows as the opening has, and
 * as many more as show beyond it.
 */
function anticipationProblems(
  top: ResolvedGroup,
  scenes: Readonly<Record<string, CheckedScene>>,
): Problem[] {
  return modulesIn(top).flatMap(
    ({ place, settings, references }): Problem[] => {
      const symbol = own(settings, "tensionSymbol");
      const count = own(settings, "tensionCount");
      const speed = own(settings, "speed");
      const stagger = own(settings, "stagger");
      const startStagger = own(settings, "startStagger");
      const area = own(references, "cells");
      if (typeof symbol !== "string" || symbol === "") return [];
      if (typeof count !== "number" || count < 2) return [];
      if (
        typeof speed !== "number" ||
        typeof stagger !== "number" ||
        typeof startStagger !== "number"
      )
        return [];
      if (!area || !("scene" in area)) return [];
      const scene = own(scenes, area.scene);
      // Reels that repeat their grid show the result from the start of it.
      if (!scene || scene.grid.rest?.length === 0) return [];
      const blurs = own(settings, "blurSpeed");
      const blurred = typeof blurs === "number" && blurs > 0;
      const padding = scene.reelPadding;
      const above = (blurred ? padding?.blurAbove : padding?.above) ?? 1;
      const below = (blurred ? padding?.blurBelow : padding?.below) ?? 0;
      const edge = own(settings, "edgeFade");
      const needed =
        scene.grid.rows +
        Math.max(
          above - 1,
          below,
          typeof edge === "number" && edge > 0 ? 1 : 0,
        );
      // The stops lie a gap of whole cells apart, and a reel that started later has
      // that much further to roll, taken at full speed.
      const gap = Math.max(
        0,
        Math.round(((stagger - startStagger) * speed) / 1000),
      );
      const left = gap + (startStagger * speed) / 1000;
      return left >= needed
        ? []
        : [
            {
              rule: "schema",
              at: place.at,
              message: `Mechanaria cannot hold back a reel for the tensionSymbol "${symbol}": with this stagger, speed and startStagger, the next reel is ${Math.floor(left * 10) / 10} cells from its stop when one lands, and ${needed} are needed, in scene "${area.scene}".`,
            },
          ];
    },
  );
}

/**
 * The faint copy takes the place of the blurred picture, and the color of rolling symbols
 * has to be one.
 */
function rollingLookProblems(top: ResolvedGroup): Problem[] {
  return modulesIn(top).flatMap(({ place, settings }): Problem[] => {
    const trail = own(settings, "trail");
    const blurs = own(settings, "blurSpeed");
    const tint = own(settings, "rollTint");
    const messages = [
      ...(typeof trail === "number" &&
      trail > 0 &&
      typeof blurs === "number" &&
      blurs > 0
        ? [
            "Mechanaria cannot draw both the faint copy (trail) and the blur (blurSpeed): set trail to 0 for a game that blurs.",
          ]
        : []),
      ...(typeof tint === "string" && !/^#[0-9a-f]{6}$/i.test(tint)
        ? [
            `Mechanaria cannot read the rollTint "${tint}": give a color as #rrggbb.`,
          ]
        : []),
    ];
    return messages.map((message) => ({
      rule: "schema",
      at: place.at,
      message,
    }));
  });
}

/** What the soft edge of reels that ask for one cannot be drawn with. */
function softEdgeProblems(
  top: ResolvedGroup,
  mathSymbols: readonly string[],
  scenes: Readonly<Record<string, CheckedScene>>,
): Problem[] {
  return modulesIn(top).flatMap(
    ({ place, settings, references }): Problem[] => {
      const depth = own(settings, "edgeFade");
      const area = own(references, "cells");
      if (typeof depth !== "number" || depth <= 0) return [];
      if (!area || !("scene" in area)) return [];
      const scene = own(scenes, area.scene);
      if (!scene) return [];
      const pictured = scene.symbols;
      const why = [
        ...(scene.reelClip ? ["with a mask picture at the reels"] : []),
        ...(scene.grid.rest?.length === 0
          ? ["on reels that repeat their grid, as the scene lists no symbols"]
          : []),
        ...mathSymbols
          .filter((id) =>
            "has" in pictured ? !pictured.has(id) : !pictured.includes(id),
          )
          .map((id) => `because symbol "${id}" has no picture`),
      ];
      return why.map((reason) => ({
        rule: "schema",
        at: place.at,
        message: `Mechanaria cannot draw the soft edge (edgeFade) ${reason}, in scene "${area.scene}".`,
      }));
    },
  );
}

/** Every math symbol needs a picture when the portrait rows change height. */
export function portraitSymbolProblems(
  scene: Pick<CheckedScene, "portraitRowsScaled" | "symbols">,
  mathSymbols: readonly string[],
): string[] {
  if (!scene.portraitRowsScaled) return [];
  const pictures = scene.symbols;
  return mathSymbols
    .filter(
      (id) => !("has" in pictures ? pictures.has(id) : pictures.includes(id)),
    )
    .map(
      (id) =>
        `Mechanaria cannot draw layouts.portrait.rowScale because symbol "${id}" has no picture.`,
    );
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
    for (const { what, until, forEachSymbol } of drawn) {
      if (forEachSymbol) {
        const ref = own(references, forEachSymbol);
        const sceneId = ref && "scene" in ref ? ref.scene : undefined;
        if (!sceneId) continue;
        const pictured = own(scenes, sceneId)?.symbols;
        const hasSymbol = pictured
          ? "has" in pictured
            ? (symbol: string) => pictured.has(symbol)
            : (symbol: string) => pictured.includes(symbol)
          : () => false;
        for (const symbol of mathSymbols) {
          if (hasSymbol(symbol)) continue;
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
