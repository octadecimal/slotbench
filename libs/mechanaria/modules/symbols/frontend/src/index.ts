import {
  createRunning,
  defineModule,
  type Json,
} from "mechanaria-engine-core/contract";
import {
  stage,
  type StageElement,
} from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };
import { emptyShape, ink, inside, symbolShape } from "./look.ts";

export const symbols = defineModule(descriptor, (context, descriptor) => {
  const field = context.settings["grid"] as string;
  const cells = context.system(stage).element(context.references["cells"]);
  const show = cells ? symbolsOn(cells) : () => {};
  // The first spin moves the symbols at rest away, so they stay until a grid is known.
  let isResting = false;
  const draw = () => {
    const grid = context.model.read(field);
    isResting =
      Array.isArray(grid) &&
      grid.length === 0 &&
      (isResting || context.model.read("lifecycle") === "idle");
    show(grid, isResting);
  };
  draw();
  context.model.subscribe([field, "lifecycle"], draw);
  return createRunning(descriptor, () => ({
    triggers: {},
    // A round that is taken up again does not begin with the symbols at rest.
    snap() {
      isResting = false;
      draw();
    },
  }));
});

/** Attaches to each reel what shows its symbols, and returns how to show a grid. */
function symbolsOn(
  area: StageElement,
): (grid: Json, isResting: boolean) => void {
  const { opening, rows, cells, symbols, rest } = area.grid;
  const strips = cells.map((own, column) => {
    const part = area.reel(column);
    // Attach from the top down so lower rows lie in front of upper ones.
    const boxes = [
      ...own.map((cell) => ({ ...cell, y: cell.y - opening.height })),
      ...own,
    ];
    const cellsOnReel = boxes.map((cell) => ({
      cell,
      drawing: part.attachDrawing(),
      picture: part.attachSymbol({
        x: cell.x + cell.width / 2,
        y: cell.y + cell.height / 2,
      }),
      word: part.attachText({
        size: cell.height / 5,
        color: ink,
        within: inside(cell, 0.66),
      }),
    }));
    return (ids: Reel) => {
      const idAt = (place: number) => ids[place % rows];
      for (const [
        place,
        { cell, drawing, picture, word },
      ] of cellsOnReel.entries()) {
        const id = idAt(place);
        if (id && symbols.has(id)) {
          drawing.draw([]);
          picture.show(id);
          word.write("");
        } else {
          picture.show(undefined);
          drawing.draw([id ? symbolShape(id, cell) : emptyShape(cell)]);
          word.write(id ?? "");
        }
      }
    };
  });

  return (grid, isResting) => {
    const { reels, problem } = readGrid(grid, strips.length, rows);
    const shown = isResting ? rest : reels;
    for (const [column, show] of strips.entries()) show(shown[column] ?? []);
    if (problem) throw new Error(`The symbols cannot be shown. ${problem}`);
  };
}

/** The symbols of a reel, from the top. A cell may have none. */
type Reel = readonly (string | null)[];

interface ReadGrid {
  /** Empty when there is a problem, so that nothing is shown by half. */
  readonly reels: readonly Reel[];
  readonly problem?: string;
}

/** An empty grid is one that is not known yet. */
function readGrid(grid: Json, columns: number, rows: number): ReadGrid {
  const refuse = (problem: string) => ({ reels: [], problem });
  if (!Array.isArray(grid)) return refuse("The grid is no list of reels.");
  if (grid.length === 0) return { reels: [] };
  if (grid.length !== columns) {
    return refuse(
      `The grid has ${count(grid.length, "reel")}, and the scene has ${columns}.`,
    );
  }
  const reels: Reel[] = [];
  for (const [column, reel] of (grid as readonly Json[]).entries()) {
    const ids = Array.isArray(reel) ? (reel as readonly Json[]) : [];
    const symbols = ids.filter((id) => id === null || typeof id === "string");
    if (symbols.length !== rows || ids.length !== rows) {
      return refuse(
        `In the grid, reel ${column} is no list of ${count(rows, "symbol")}.`,
      );
    }
    reels.push(symbols);
  }
  return { reels };
}

const count = (number: number, what: string) =>
  `${number} ${what}${number === 1 ? "" : "s"}`;
