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
  const { opening, rows, cells, symbols, rest, stripPadding } = area.grid;
  const list = [...symbols];
  const listed = list.length > 0;
  const height = opening.height / rows;
  const strips = cells.map((own, column) => {
    const part = area.reel(column);
    // Attach from the top down so lower rows lie in front of upper ones.
    const rollingAbove = stripPadding?.above ?? 1;
    const above = Math.max(rows, rollingAbove);
    const below = stripPadding?.below ?? 0;
    const top = own[0]!;
    const boxes = listed
      ? Array.from(
          { length: above + rows + below },
          (_, i) =>
            own[i - above] ?? {
              ...top,
              y: top.y + (i - above) * height,
            },
        )
      : [
          ...own.map((cell) => ({ ...cell, y: cell.y - opening.height })),
          ...own,
        ];
    const slots = boxes.map((cell) => {
      const drawing = part.attachDrawing();
      const picture = part.attachSymbol({
        x: cell.x + cell.width / 2,
        y: cell.y + cell.height / 2,
      });
      const word = part.attachText({
        size: cell.height / 5,
        color: ink,
        within: inside(cell, 0.66),
      });
      let shown: string | null | undefined;
      return (id: string | null | undefined) => {
        if (id === shown) return;
        const hadPicture =
          shown !== undefined && shown !== null && symbols.has(shown);
        const hasPicture = id !== undefined && id !== null && symbols.has(id);
        if (hasPicture || hadPicture) picture.show(hasPicture ? id : undefined);
        if (!hasPicture || (shown !== undefined && !hadPicture)) {
          drawing.draw(
            id === undefined || hasPicture
              ? []
              : [id === null ? emptyShape(cell) : symbolShape(id, cell)],
          );
          word.write(hasPicture ? "" : (id ?? ""));
        }
        shown = id;
      };
    });
    if (!listed)
      return (ids: Reel) => {
        for (const [i, draw] of slots.entries()) draw(ids[i % rows] ?? null);
      };

    let current: Reel = [];
    let start: Reel | undefined;
    let landing: Reel | undefined;
    let lastCell = -1;
    let lastTarget: number | undefined;
    let lastResult: Reel | undefined;
    let moved = false;
    let phase: number | undefined;
    const fromList = (cell: number) => {
      const index = (column + (phase ?? 0) - cell - 1) % list.length;
      return list[index < 0 ? index + list.length : index];
    };
    const atRest = () => {
      for (const [i, draw] of slots.entries()) {
        const row = i - above;
        draw(
          moved
            ? row >= -rows && row < rows
              ? (current[(row + rows) % rows] ?? null)
              : undefined
            : (row < 0 &&
                  row >= -rollingAbove &&
                  (rollingAbove > 1 || phase !== undefined)) ||
                (row >= rows && phase !== undefined)
              ? fromList(row)
              : row >= 0 && row < rows
                ? (current[row] ?? null)
                : undefined,
        );
      }
    };
    part.onRoll((frame) => {
      if (!frame || frame === "move" || frame.settled) {
        moved = frame === "move";
        if (frame !== "move")
          phase = frame
            ? ((phase ?? 0) + frame.distance) % list.length
            : undefined;
        start = landing = undefined;
        lastCell = -1;
        atRest();
        return;
      }
      moved = false;
      start ??= current;
      const { distance, landsAt } = frame;
      // Keep the landing grid once its first picture can reach the opening.
      if (
        landsAt !== undefined &&
        distance + rows + rollingAbove - 1 > landsAt
      ) {
        landing ??= current;
      }
      const whole = Math.floor(distance);
      const resultGrid =
        landsAt === undefined ? undefined : (landing ?? current);
      if (
        whole === lastCell &&
        landsAt === lastTarget &&
        resultGrid === lastResult
      )
        return;
      lastCell = whole;
      lastTarget = landsAt;
      lastResult = resultGrid;
      for (const [i, draw] of slots.entries()) {
        if (i < above - rollingAbove) {
          draw(undefined);
          continue;
        }
        const cell = i - above - whole;
        const result = cell + (landsAt ?? 0);
        if (resultGrid && result >= 0 && result < rows)
          draw(resultGrid[result] ?? null);
        else if (cell >= 0 && cell < rows) draw(start[cell] ?? null);
        else draw(cell < 0 || phase !== undefined ? fromList(cell) : undefined);
      }
    });
    return (ids: Reel) => {
      current = ids;
      if (!start) atRest();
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
