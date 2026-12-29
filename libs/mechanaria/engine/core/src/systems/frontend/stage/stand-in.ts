import type { Clock } from "../../clock/index.ts";
import { createStageClips } from "./clips/index.ts";
import type {
  Box,
  ClipFact,
  DrawingNode,
  Pose,
  ReelGrid,
  ReelPart,
  Shape,
  StageElement,
  StagePart,
  SymbolNode,
  TextLook,
  TextNode,
} from "./contract.ts";
import { reelBoxes, reelGrid, reelTravel } from "./grid.ts";
import { elementFinder, reelOf, removed } from "./find.ts";
import { runStage, type StageRun } from "./run-stage.ts";

/** An element as a box in its scene. The middle of the box is its own 0, 0. */
export type StandInElement = Box & { readonly visible?: boolean };

export interface StandInScene {
  readonly elements: Readonly<Record<string, StandInElement>>;
  readonly size?: Box;
  readonly looks?: readonly string[];
  readonly clips?: readonly ClipFact[];
  readonly idle?: Readonly<Record<string, string | null>>;
  /** Portrait places for the same elements. The opening moves and scales with its element. */
  readonly portrait?: Pick<StandInScene, "elements" | "size">;
  readonly reels?: {
    /** The element that is the reel area. */
    readonly element: string;
    readonly opening: Box;
    readonly columns: number;
    readonly rows: number;
    readonly symbols?: readonly string[];
    readonly rest?: readonly (readonly string[])[];
    readonly stripPadding?: ReelGrid["stripPadding"];
  };
}

/** A text node, a drawing node, or a symbol node, as it is now. */
export type Attached =
  | { readonly look: TextLook; readonly text: string; readonly scale?: number }
  | { readonly shapes: readonly Shape[] }
  | {
      readonly center: { readonly x: number; readonly y: number };
      readonly symbol: string | undefined;
    };

/** A stage for tests, which draws nothing and remembers everything. */
export interface StandInStage extends StageRun {
  turn(portrait: boolean): void;
  setReducedMotion(value: boolean): void;
  /** What code has attached to an element or a reel, from back to front. */
  attached(part: StagePart): readonly Attached[];
}

/** Every scene is on stage from the start, unless `onStage` says which. */
export function createStandInStage(
  clock: Clock,
  scenes: Readonly<Record<string, StandInScene>>,
  onStage: readonly string[] = Object.keys(scenes),
): StandInStage {
  const built = new Map(
    Object.entries(scenes).map(([id, { elements, reels, size }]) => {
      const bounds = size ?? sceneBounds(elements);
      return [
        id,
        new Map(
          Object.entries(elements).map(([name, element]) => [
            name,
            new RecordedElement(name, element, reels, bounds),
          ]),
        ),
      ];
    }),
  );
  const turns = Object.entries(scenes).flatMap(
    ([id, { elements, reels, portrait, size }]) => {
      if (!portrait) return [];
      const landBounds = size ?? sceneBounds(elements);
      const portBounds = portrait.size ?? sceneBounds(portrait.elements);
      const portraitReels = reels && {
        ...reels,
        opening: moveWith(
          reels.opening,
          elements[reels.element],
          portrait.elements[reels.element],
        ),
      };
      return [...(built.get(id) ?? [])].map(([name, part]) => {
        const portraitPlace = portrait.elements[name];
        if (!portraitPlace) throw new Error(`"${name}" has no portrait place.`);
        const landscape = measure(elements[name]!, reels, landBounds);
        const next = measure(portraitPlace, portraitReels, portBounds);
        return { part, landscape, next };
      });
    },
  );
  let isPortrait = false;
  let reduced = false;
  const clips = new Map<string, readonly ClipFact[]>();
  const idle = new Map<string, Readonly<Record<string, string | null>>>();
  const grids = new Map<
    string,
    { readonly columns: number; readonly rows: number }
  >();
  for (const [id, scene] of Object.entries(scenes)) {
    if (scene.clips) clips.set(id, scene.clips);
    if (scene.idle) idle.set(id, scene.idle);
    if (scene.reels) {
      grids.set(id, {
        columns: scene.reels.columns,
        rows: scene.reels.rows,
      });
    }
  }
  return {
    ...runStage({
      element: elementFinder(built),
      clock,
      scenes: Object.keys(scenes),
      looks: new Map(
        Object.entries(scenes).map(([id, { looks }]) => [id, new Set(looks)]),
      ),
      ...(clips.size > 0 && {
        createClips: (deps) =>
          createStageClips(
            {
              clips,
              ...(idle.size > 0 && { idle }),
              ...(grids.size > 0 && { grids }),
              reducedMotion: () => reduced,
            },
            deps,
          ),
      }),
      onStage,
      arrange() {},
      reducedMotion: () => reduced,
    }),
    setReducedMotion(next) {
      reduced = next;
    },
    turn(next) {
      if (isPortrait === next) return;
      isPortrait = next;
      for (const { part, landscape, next } of turns) {
        part.place(isPortrait ? next : landscape);
      }
      for (const { part } of turns) part.layoutChanged();
    },
    attached(part) {
      if (!(part instanceof RecordedPart)) {
        throw new Error("It is not a part of this stage.");
      }
      return [...part.attached.values()].map((entry) => {
        if (!("look" in entry) || typeof entry.look.within !== "function")
          return entry;
        return {
          ...entry,
          look: { ...entry.look, within: entry.look.within(part.rest) },
        };
      });
    },
  };
}

class RecordedPart implements StagePart {
  rest: Box;
  scene: Box;
  readonly attached = new Map<object, Attached>();
  visibleAtRest: boolean;
  #visibility: "trigger" | "module" | undefined;
  readonly #listeners = new Set<() => void>();
  readonly #symbols: ReadonlySet<string>;
  pose: Pose;

  constructor(
    rest: Box,
    visible = true,
    symbols: ReadonlySet<string> = new Set(),
    scene: Box = rest,
  ) {
    this.rest = rest;
    this.scene = scene;
    this.visibleAtRest = visible;
    this.#symbols = symbols;
    this.pose = { x: 0, y: 0, opacity: 1, visible };
  }
  move(x: number, y: number) {
    this.pose = { ...this.pose, x, y };
  }
  fade(opacity: number) {
    this.pose = { ...this.pose, opacity };
  }
  onLayout(listener: () => void) {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }
  layoutChanged() {
    // A copy, so that a listener that leaves and joins again is not told forever.
    for (const listener of [...this.#listeners]) {
      if (this.#listeners.has(listener)) listener();
    }
  }
  show(visible: boolean, byTrigger = false) {
    this.#visibility = byTrigger ? "trigger" : "module";
    this.pose = { ...this.pose, visible };
  }
  resetVisibility() {
    if (this.#visibility !== "trigger") return;
    this.#visibility = undefined;
    this.pose = { ...this.pose, visible: this.visibleAtRest };
  }
  setRest(rest: Box, visible: boolean, scene: Box = rest) {
    this.rest = rest;
    this.scene = scene;
    this.visibleAtRest = visible;
    if (!this.#visibility) this.pose = { ...this.pose, visible };
  }
  attachText(look: TextLook): TextNode {
    let words = "";
    let factor = 1;
    const entry = () => ({
      look,
      text: words,
      ...(factor !== 1 && { scale: factor }),
    });
    const { set, remove } = this.#attach("text", entry());
    const update = () => set(entry());
    return {
      write: (text) => {
        words = text;
        update();
      },
      scale: (next) => {
        factor = next;
        update();
      },
      maxScale: (words, room) => {
        const box =
          typeof look.within === "function"
            ? look.within(this.rest)
            : (look.within ?? this.rest);
        const estWidth = Math.max(1, words.length * look.size * 0.6);
        const estHeight = Math.max(1, look.size);
        const fitScale = Math.min(
          1,
          box.width / estWidth,
          box.height / estHeight,
        );
        const maxW =
          typeof room === "object" && room.width !== undefined
            ? Math.min(box.width, room.width)
            : box.width;
        const limits = [maxW / estWidth];
        if (typeof room === "number") {
          limits.push(room / estHeight);
        } else if (room) {
          if (room.above !== undefined)
            limits.push(room.above / (estHeight / 2));
          if (room.below !== undefined)
            limits.push(room.below / (estHeight / 2));
          if (room.above === undefined && room.below === undefined) {
            limits.push(box.height / estHeight);
          }
        } else {
          limits.push(box.height / estHeight);
        }
        const allowed = Math.min(...limits);
        return fitScale > 0 ? Math.max(1, allowed / fitScale) : 1;
      },
      remove,
    };
  }
  attachDrawing(): DrawingNode {
    const { set, remove } = this.#attach("drawing", { shapes: [] });
    return { draw: (shapes) => set({ shapes }), remove };
  }
  attachSymbol(center: { readonly x: number; readonly y: number }): SymbolNode {
    const { set, remove } = this.#attach("symbol", {
      center,
      symbol: undefined,
    });
    return {
      show: (symbol) => {
        if (symbol !== undefined && !this.#symbols.has(symbol)) {
          throw new Error(`The scene has no picture for symbol "${symbol}".`);
        }
        set({ center, symbol });
      },
      remove,
    };
  }
  #attach(what: "text" | "drawing" | "symbol", start: Attached) {
    const node = {};
    this.attached.set(node, start);
    return {
      set: (now: Attached) => {
        if (!this.attached.has(node)) throw removed(what);
        this.attached.set(node, now);
      },
      remove: () => void this.attached.delete(node),
    };
  }
}

class RecordedReel extends RecordedPart implements ReelPart {
  readonly #travel = reelTravel((x, y) => super.move(x, y));
  override move(x: number, y: number) {
    this.#travel.move(x, y);
  }
  readonly roll = this.#travel.roll;
  readonly onRoll = this.#travel.onRoll;
}

class RecordedElement extends RecordedPart implements StageElement {
  grid: ReelGrid;
  readonly #name: string;
  readonly #reels: readonly RecordedReel[];

  constructor(
    name: string,
    element: StandInElement,
    reels: StandInScene["reels"],
    bounds: Box,
  ) {
    const { rest, grid, visible, scene } = measure(element, reels, bounds);
    super(rest, visible, grid.symbols, scene);
    this.#name = name;
    this.grid = grid;
    this.#reels =
      reels?.element === name
        ? reelBoxes(this.grid).map(
            (box) => new RecordedReel(box, true, grid.symbols, scene),
          )
        : [];
  }
  place({ rest, grid, visible, scene }: ReturnType<typeof measure>) {
    if (!this.#reels.length) this.grid = grid;
    this.setRest(this.#reels.length ? this.rest : rest, visible, scene);
    for (const reel of this.#reels) reel.setRest(reel.rest, visible, scene);
  }
  override layoutChanged() {
    super.layoutChanged();
    for (const reel of this.#reels) reel.layoutChanged();
  }
  reel(column: number) {
    return reelOf(this.#name, this.#reels, column);
  }
}

/** Where a box is after the element that it lies on went from one place to another. */
function moveWith(box: Box, from?: Box, to?: Box): Box {
  if (!from || !to) return box;
  const across = to.width / from.width;
  const down = to.height / from.height;
  return {
    x: to.x + (box.x - from.x) * across,
    y: to.y + (box.y - from.y) * down,
    width: box.width * across,
    height: box.height * down,
  };
}

function sceneBounds(elements: Readonly<Record<string, StandInElement>>): Box {
  const boxes = Object.values(elements);
  if (boxes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function measure(
  { x, y, width, height, visible = true }: StandInElement,
  reels: StandInScene["reels"],
  bounds: Box,
) {
  const { opening, columns, rows, symbols, rest } = reels ?? {
    opening: { x: 0, y: 0, width: 0, height: 0 },
    columns: 0,
    rows: 0,
    symbols: undefined,
    rest: undefined,
  };
  return {
    visible,
    rest: { x: -width / 2, y: -height / 2, width, height },
    scene: {
      x: bounds.x - x - width / 2,
      y: bounds.y - y - height / 2,
      width: bounds.width,
      height: bounds.height,
    },
    grid: {
      ...reelGrid(
        {
          ...opening,
          x: opening.x - x - width / 2,
          y: opening.y - y - height / 2,
        },
        columns,
        rows,
        new Set(symbols),
        rest,
      ),
      ...(reels?.stripPadding && { stripPadding: reels.stripPadding }),
    },
  };
}
