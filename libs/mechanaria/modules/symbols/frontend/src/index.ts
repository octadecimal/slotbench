import {
  createRunning,
  defineModule,
  type Data,
  type Json,
} from "mechanaria-engine-core/contract";
import {
  parseReelPosition,
  stage,
  type StageElement,
  type SymbolNode,
} from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };
import { emptyShape, ink, inside, symbolShape } from "./look.ts";

interface GridCellHandle {
  readonly node: SymbolNode;
  readonly currentSymbol: () => string | null;
}

export const symbols = defineModule(descriptor, (context, descriptor) => {
  const field = context.settings["grid"] as string;
  const cells = context.system(stage).element(context.references["cells"]);
  const board = cells ? symbolsOn(cells) : undefined;
  const moving = Array.from({ length: cells?.grid.columns ?? 0 }, () => false);
  let snapEpoch = 0;

  // The first spin moves the symbols at rest away, so they stay until a grid is known.
  let isResting = false;
  let lastGrid: Json | undefined;
  let lastResting: boolean | undefined;
  const draw = (silent = false) => {
    const grid = context.model.read(field);
    isResting =
      Array.isArray(grid) &&
      grid.length === 0 &&
      (isResting || context.model.read("lifecycle") === "idle");
    if (!silent && grid === lastGrid && isResting === lastResting) return;
    lastGrid = grid;
    lastResting = isResting;
    board?.show(grid, isResting, silent, moving);
  };
  draw();
  context.model.subscribe([field, "lifecycle"], () => draw());
  return createRunning(descriptor, (announce) => ({
    triggers: {
      playClip(data: Data) {
        const clipName = data["clip"] as string;
        const mySnap = snapEpoch;
        const rawPositions = data["positions"];
        if (!cells || !board) {
          if (!Array.isArray(rawPositions)) {
            if (snapEpoch === mySnap) {
              announce("clipEnded", {
                clip: clipName,
                subject: { kind: "symbol", scene: null, symbol: null },
                position: rawPositions ?? null,
                play: 0,
                reason: "refused",
                problem: "positions must be a list of reel positions.",
              });
            }
            return { clip: clipName };
          }
          for (const raw of rawPositions as readonly Json[]) {
            if (snapEpoch !== mySnap) break;
            const parsed = parseReelPosition(raw, { allowNegative: true });
            const pos = parsed.ok ? parsed.position : undefined;
            announce("clipEnded", {
              clip: clipName,
              subject: { kind: "symbol", scene: null, symbol: null },
              position: pos ?? raw,
              play: 0,
              reason: pos ? "missing" : "refused",
              problem: pos
                ? "The symbols module has no cells reference."
                : "Position must be [column, row] or { column, row }.",
            });
          }
          return { clip: clipName };
        }
        if (!Array.isArray(rawPositions)) {
          const result = cells.endSymbolClip({
            clip: clipName,
            symbol: null,
            position: rawPositions ?? null,
            reason: "refused",
            problem: "positions must be a list of reel positions.",
          });
          if (snapEpoch === mySnap) announce("clipEnded", { ...result });
          return { clip: clipName };
        }
        const blend = data["blend"] as number | undefined;
        const strength = data["strength"] as number | undefined;
        const pending: Promise<void>[] = [];
        for (const raw of rawPositions as readonly Json[]) {
          if (snapEpoch !== mySnap) break;
          const parsed = parseReelPosition(raw, { allowNegative: true });
          const pos = parsed.ok ? parsed.position : undefined;
          if (!pos) {
            const result = cells.endSymbolClip({
              clip: clipName,
              symbol: null,
              position: raw,
              reason: "refused",
              problem: "Position must be [column, row] or { column, row }.",
            });
            if (snapEpoch === mySnap) announce("clipEnded", { ...result });
            continue;
          }
          const cell = board.cellAt(pos.column, pos.row);
          if (!cell) {
            const result = cells.endSymbolClip({
              clip: clipName,
              symbol: null,
              position: pos,
              reason: "refused",
              problem: `Position (${pos.column}, ${pos.row}) is outside the grid.`,
            });
            if (snapEpoch === mySnap) announce("clipEnded", { ...result });
            continue;
          }
          const currentSymbol = cell.currentSymbol();
          if (moving[pos.column]) {
            const result = cells.endSymbolClip({
              clip: clipName,
              symbol: currentSymbol,
              position: pos,
              reason: "refused",
              problem: `Reel ${pos.column} is still moving.`,
            });
            if (snapEpoch === mySnap) announce("clipEnded", { ...result });
            continue;
          }
          if (currentSymbol === null) {
            const result = cells.endSymbolClip({
              clip: clipName,
              symbol: null,
              position: pos,
              reason: "missing",
              problem: `Cell (${pos.column}, ${pos.row}) is empty.`,
            });
            if (snapEpoch === mySnap) announce("clipEnded", { ...result });
            continue;
          }
          if (!cells.grid.symbols.has(currentSymbol)) {
            const result = cells.endSymbolClip({
              clip: clipName,
              symbol: currentSymbol,
              position: pos,
              reason: "missing",
              problem: `Symbol "${currentSymbol}" has no picture in this scene.`,
            });
            if (snapEpoch === mySnap) announce("clipEnded", { ...result });
            continue;
          }
          const done = cell.node
            .playClip(clipName, {
              ...(blend !== undefined && { blend }),
              ...(strength !== undefined && { strength }),
              dedupe: true,
              onStarted: (payload) => {
                if (snapEpoch === mySnap) {
                  announce("clipStarted", { ...payload });
                }
              },
              onMarker: (payload) => {
                if (snapEpoch === mySnap) {
                  announce("clipMarker", { ...payload });
                }
              },
            })
            .then((result) => {
              if (snapEpoch === mySnap) announce("clipEnded", { ...result });
            });
          pending.push(done);
        }
        if (pending.length === 0) return { clip: clipName };
        return Promise.all(pending).then(() => ({ clip: clipName }));
      },
      setMoving(data: Data) {
        const raw = data["reels"];
        if (!Array.isArray(raw) || !board) return {};
        const flags = raw as readonly Json[];
        // Publish moving state for every reel before stopping clips, so listeners on
        // clipEnded already see the full moving state.
        for (let column = 0; column < moving.length; column += 1) {
          moving[column] = flags[column] === true;
        }
        for (let column = 0; column < moving.length; column += 1) {
          if (moving[column]) board.stopReelClips(column);
        }
        return {};
      },
    },
    // A round that is taken up again does not begin with the symbols at rest.
    snap() {
      snapEpoch += 1;
      moving.fill(false);
      isResting = false;
      draw(true);
    },
  }));
});

/** Attaches to each reel what shows its symbols, and returns how to show a grid. */
function symbolsOn(area: StageElement) {
  const { opening, rows, cells, symbols, rest, stripPadding } = area.grid;
  const list = [...symbols];
  const listed = list.length > 0;
  const height = opening.height / rows;
  const gridCells: GridCellHandle[][] = [];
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
    const gridOffset = listed ? above : rows;
    const columnCells: GridCellHandle[] = [];
    gridCells.push(columnCells);
    let shownGridColumn: Reel = [];
    const slots = boxes.map((cell, index) => {
      const gridRow = index - gridOffset;
      const inShownGrid = gridRow >= 0 && gridRow < rows;
      const drawing = part.attachDrawing();
      const picture = part.attachSymbol(
        {
          x: cell.x + cell.width / 2,
          y: cell.y + cell.height / 2,
        },
        inShownGrid ? gridRow : undefined,
      );
      const word = part.attachText({
        size: cell.height / 5,
        color: ink,
        within: inside(cell, 0.66),
      });
      if (inShownGrid) {
        columnCells.push({
          node: picture,
          currentSymbol: () => shownGridColumn[gridRow] ?? null,
        });
      }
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
        shownGridColumn = ids;
        for (const [i, draw] of slots.entries()) draw(ids[i % rows] ?? null);
      };

    let current: Reel = [];
    let start: Reel | undefined;
    let landing: Reel | undefined;
    let moved = false;
    let shifted = false;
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
        shifted = false;
        if (frame !== "move")
          phase = frame
            ? ((phase ?? 0) + frame.distance) % list.length
            : undefined;
        start = landing = undefined;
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
      if (!shifted && whole > 0) {
        shifted = true;
        // Cut any lingering ease-out before slots shift to new symbols (only reachable
        // at speeds > 34.7 cells/s; at default 28 cells/s whole stays 0 through 133.6 ms).
        for (const cell of columnCells) {
          cell.node.stopClips(undefined, { cut: true });
        }
      }
      const resultGrid =
        landsAt === undefined ? undefined : (landing ?? current);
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
      shownGridColumn = ids;
      if (!start) atRest();
    };
  });

  const stopReelClips = (column: number, cut = false) => {
    for (const cell of gridCells[column] ?? []) {
      cell.node.stopClips(undefined, cut ? { cut: true } : undefined);
    }
  };
  let previousShown: readonly Reel[] | undefined;
  const gridChanged = (next: readonly Reel[]) => {
    if (!previousShown) return false;
    if (previousShown.length !== next.length) return true;
    for (let col = 0; col < next.length; col += 1) {
      const a = previousShown[col] ?? [];
      const b = next[col] ?? [];
      if (a.length !== b.length) return true;
      for (let row = 0; row < b.length; row += 1) {
        if (a[row] !== b[row]) return true;
      }
    }
    return false;
  };

  return {
    cellAt(column: number, row: number): GridCellHandle | undefined {
      return gridCells[column]?.[row];
    },
    stopReelClips,
    show(
      grid: Json,
      isResting: boolean,
      silent = false,
      moving: readonly boolean[] = [],
    ) {
      const { reels, problem } = readGrid(grid, strips.length, rows);
      const shown = isResting ? rest : reels;
      const changed = !silent && gridChanged(shown);
      previousShown = shown.map((col) => [...col]);
      // Publish the new grid before stopping clips, so listeners on clipEnded see the new symbols.
      for (const [column, show] of strips.entries()) show(shown[column] ?? []);
      if (changed) {
        for (let column = 0; column < gridCells.length; column += 1) {
          if (!moving[column]) stopReelClips(column, true);
        }
      }
      if (problem) throw new Error(`The symbols cannot be shown. ${problem}`);
    },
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
