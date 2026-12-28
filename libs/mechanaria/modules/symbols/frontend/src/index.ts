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
  const draw = () =>
    show(
      context.model.read(field),
      context.model.read("lifecycle") === "loading",
    );
  draw();
  context.model.subscribe([field, "lifecycle"], draw);
  return createRunning(descriptor, () => ({ triggers: {}, snap: draw }));
});

/** Attaches to each reel what shows its symbols, and returns how to show a grid. */
function symbolsOn(area: StageElement): (grid: Json, loading: boolean) => void {
  const { opening, rows, cells, symbols, rest } = area.grid;
  const strips = cells.map((own, column) => {
    const part = area.reel(column);
    // Attach from the top down so lower rows lie in front of upper ones.
    const boxes = [
      ...own.map((cell) => ({ ...cell, y: cell.y - opening.height })),
      ...own,
    ];
    const drawing = part.attachDrawing();
    const cellsOnReel = boxes.map((cell) => ({
      cell,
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
      const shapes = [];
      for (const [place, { cell, picture, word }] of cellsOnReel.entries()) {
        const id = idAt(place);
        if (id && symbols.has(id)) {
          picture.show(id);
          word.write("");
        } else {
          picture.show(undefined);
          word.write(id ?? "");
          shapes.push(id ? symbolShape(id, cell) : emptyShape(cell));
        }
      }
      drawing.draw(shapes);
    };
  });

  return (grid, loading) => {
    const { reels, problem } = readGrid(grid, strips.length, rows);
    const shown =
      reels.length === 0 && !loading && rest.length === strips.length
        ? rest
        : reels;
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
