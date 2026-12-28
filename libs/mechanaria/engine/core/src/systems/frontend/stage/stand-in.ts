import type { Clock } from "../../clock/index.ts";
import type {
  Box,
  DrawingNode,
  Pose,
  ReelGrid,
  Shape,
  StageElement,
  StagePart,
  TextLook,
  TextNode,
} from "./contract.ts";
import { reelBoxes, reelGrid } from "./grid.ts";
import { elementFinder, reelOf, removed } from "./find.ts";
import { runStage, type StageRun } from "./run-stage.ts";

/** An element as a box in its scene. The middle of the box is its own 0, 0. */
export type StandInElement = Box & { readonly visible?: boolean };

export interface StandInScene {
  readonly elements: Readonly<Record<string, StandInElement>>;
  /** Upright places for the same elements. The opening moves and scales with its element. */
  readonly portrait?: Pick<StandInScene, "elements">;
  readonly reels?: {
    /** The element that is the reel area. */
    readonly element: string;
    readonly opening: Box;
    readonly columns: number;
    readonly rows: number;
  };
}

/** A text node or a drawing node, as it is now. */
export type Attached =
  | { readonly look: TextLook; readonly text: string }
  | { readonly shapes: readonly Shape[] };

/** A stage for tests, which draws nothing and remembers everything. */
export interface StandInStage extends StageRun {
  turn(upright: boolean): void;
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
    Object.entries(scenes).map(([id, { elements, reels }]) => [
      id,
      new Map(
        Object.entries(elements).map(([name, element]) => [
          name,
          new RecordedElement(name, element, reels),
        ]),
      ),
    ]),
  );
  const turns = Object.entries(scenes).flatMap(
    ([id, { elements, reels, portrait }]) => {
      if (!portrait) return [];
      const uprightReels = reels && {
        ...reels,
        opening: moveWith(
          reels.opening,
          elements[reels.element],
          portrait.elements[reels.element],
        ),
      };
      return [...(built.get(id) ?? [])].map(([name, part]) => {
        const upright = portrait.elements[name];
        if (!upright) throw new Error(`"${name}" has no upright place.`);
        const landscape = measure(elements[name]!, reels);
        const next = measure(upright, uprightReels);
        return { part, landscape, next };
      });
    },
  );
  let upright = false;
  return {
    ...runStage({
      element: elementFinder(built),
      clock,
      scenes: Object.keys(scenes),
      onStage,
      arrange() {},
    }),
    turn(next) {
      if (upright === next) return;
      upright = next;
      for (const { part, landscape, next } of turns) {
        part.place(upright ? next : landscape);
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
  readonly attached = new Map<object, Attached>();
  visibleAtRest: boolean;
  #visibility: "trigger" | "module" | undefined;
  readonly #listeners = new Set<() => void>();
  pose: Pose;

  constructor(rest: Box, visible = true) {
    this.rest = rest;
    this.visibleAtRest = visible;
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
    // A listener may leave or join while it is told. One that joins hears the next turn.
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
  setRest(rest: Box, visible: boolean) {
    this.rest = rest;
    this.visibleAtRest = visible;
    if (!this.#visibility) this.pose = { ...this.pose, visible };
  }
  attachText(look: TextLook): TextNode {
    const { set, remove } = this.#attach("text", { look, text: "" });
    return { write: (text) => set({ look, text }), remove };
  }
  attachDrawing(): DrawingNode {
    const { set, remove } = this.#attach("drawing", { shapes: [] });
    return { draw: (shapes) => set({ shapes }), remove };
  }
  #attach(what: "text" | "drawing", start: Attached) {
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

class RecordedElement extends RecordedPart implements StageElement {
  grid: ReelGrid;
  readonly #name: string;
  readonly #reels: readonly RecordedPart[];

  constructor(
    name: string,
    element: StandInElement,
    reels: StandInScene["reels"],
  ) {
    const { rest, grid, visible } = measure(element, reels);
    super(rest, visible);
    this.#name = name;
    this.grid = grid;
    this.#reels =
      reels?.element === name
        ? reelBoxes(this.grid).map((box) => new RecordedPart(box))
        : [];
  }
  place({ rest, grid, visible }: ReturnType<typeof measure>) {
    if (!this.#reels.length) this.grid = grid;
    this.setRest(this.#reels.length ? this.rest : rest, visible);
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

function measure(
  { x, y, width, height, visible = true }: StandInElement,
  reels: StandInScene["reels"],
) {
  const { opening, columns, rows } = reels ?? {
    opening: { x: 0, y: 0, width: 0, height: 0 },
    columns: 0,
    rows: 0,
  };
  return {
    visible,
    rest: { x: -width / 2, y: -height / 2, width, height },
    grid: reelGrid(
      {
        ...opening,
        x: opening.x - x - width / 2,
        y: opening.y - y - height / 2,
      },
      columns,
      rows,
    ),
  };
}
