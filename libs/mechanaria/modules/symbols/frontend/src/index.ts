import {
  createRunning,
  defineModule,
  type Data,
  type Json,
} from "mechanaria-engine-core/contract";
import { clock } from "mechanaria-engine-core/systems/clock";
import {
  parseReelPosition,
  restingReelSymbol,
  stage,
  type StageElement,
  type SymbolNode,
} from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };
import { emptyShape, ink, inside, symbolShape } from "./look.ts";
import {
  createTallReels,
  openData,
  tallReels,
  waveDelays,
  type Reel,
  type TallReels,
} from "./tall.ts";

interface GridCellHandle {
  readonly node: SymbolNode;
  readonly currentSymbol: () => string | null;
}

export const symbols = defineModule(descriptor, (context, descriptor) => {
  const field = context.settings["grid"] as string;
  const stageSystem = context.system(stage);
  const cells = stageSystem.element(context.references["cells"]);
  let tall: TallReels | undefined;
  const board = cells ? symbolsOn(cells, () => tall) : undefined;
  const tallSymbol = context.settings["tallSymbol"] as string;
  const picture = stageSystem.element(context.references["tall"]);
  const beneath = stageSystem.element(context.references["tallUnder"]);
  const waveFrom = stageSystem.element(context.references["waveFrom"]);
  if (cells && board && picture && tallSymbol) {
    tall = createTallReels({
      area: cells,
      picture,
      beneath,
      clock: context.system(clock),
      reducedMotion: () => stageSystem.reducedMotion,
      leave: {
        from: context.settings["leaveFrom"] as number,
        by: context.settings["leaveBy"] as number,
        row: context.settings["leaveRow"] as number,
        sink: context.settings["leaveSink"] as number,
        waterline: context.settings["waterline"] as number,
      },
      refade: (column) => board.refade(column),
    });
    for (let column = 0; column < cells.grid.columns; column += 1) {
      const of = column;
      cells.reel(of).onRoll((frame) => tall?.rolled(of, frame));
    }
  }
  /** The reels that `open` fills with the tall picture. */
  const opening = (data: Data) => {
    const { before, after, ms } = openData(data);
    const { reels, problem } = readGrid(
      after,
      cells?.grid.columns ?? 0,
      cells?.grid.rows ?? 0,
    );
    if (problem) throw new Error(`The reels cannot open. ${problem}`);
    const found = tallReels(tallSymbol, before, reels);
    if (!waveFrom || !cells) return { reels: found, ms };
    const wave = {
      from: waveFrom,
      ms: context.settings["waveMs"] as number,
      flat: context.settings["waveFlat"] as number,
      early: context.settings["waveEarly"] as number,
    };
    return { reels: waveDelays(wave, cells, tallSymbol, found), ms };
  };
  /** How many events of the round have been passed. */
  const passed = () => Number(context.model.read("round.cursor"));
  // A new grid comes with a spin. A jump replays no spin, so it is told by the round.
  if (tall) {
    // A model without this field fails here, and not in the middle of a round.
    context.model.read("round.events");
    context.model.subscribe(["round.cursor"], () => {
      const events = context.model.read("round.events");
      if (!Array.isArray(events)) return;
      const at = (events as readonly Json[])
        .slice(0, passed())
        .findLastIndex(isNewGrid);
      if (at >= 0) tall.spun(at);
    });
  }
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
    const shown = board?.show(grid, isResting, silent, moving);
    if (shown) tall?.shown(shown, moving);
  };
  draw();
  context.model.subscribe([field, "lifecycle"], () => draw());
  const running = createRunning(descriptor, (announce) => ({
    triggers: {
      playClip(data: Data) {
        const clipName = data["clip"] as string;
        const mySnap = snapEpoch;
        const rawPositions = data["positions"];
        const endPos = (
          position: Json,
          symbol: string | null,
          reason: "missing" | "refused",
          problem: string,
        ) => {
          const result: Data = cells
            ? {
                ...cells.endSymbolClip({
                  clip: clipName,
                  symbol,
                  position,
                  reason,
                  problem,
                }),
              }
            : {
                clip: clipName,
                subject: { kind: "symbol", scene: null, symbol },
                position,
                play: 0,
                reason,
                problem,
              };
          if (snapEpoch === mySnap) announce("clipEnded", result);
        };
        if (!Array.isArray(rawPositions)) {
          endPos(
            rawPositions ?? null,
            null,
            "refused",
            "positions must be a list of reel positions.",
          );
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
            endPos(
              raw,
              null,
              "refused",
              "Position must be [column, row] or { column, row }.",
            );
            continue;
          }
          if (!cells || !board) {
            endPos(
              pos,
              null,
              "missing",
              "The symbols module has no cells reference.",
            );
            continue;
          }
          const cell = board.cellAt(pos.column, pos.row);
          if (!cell) {
            endPos(
              pos,
              null,
              "refused",
              `Position (${pos.column}, ${pos.row}) is outside the grid.`,
            );
            continue;
          }
          // Its tall picture stands there, and no clip is made for that.
          if (tall?.isOpen(pos.column)) continue;
          const currentSymbol = cell.currentSymbol();
          if (moving[pos.column]) {
            endPos(
              pos,
              currentSymbol,
              "refused",
              `Reel ${pos.column} is still moving.`,
            );
            continue;
          }
          if (currentSymbol === null) {
            endPos(
              pos,
              null,
              "missing",
              `Cell (${pos.column}, ${pos.row}) is empty.`,
            );
            continue;
          }
          if (!cells.grid.symbols.has(currentSymbol)) {
            endPos(
              pos,
              currentSymbol,
              "missing",
              `Symbol "${currentSymbol}" has no picture in this scene.`,
            );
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
      async open(data: Data) {
        if (!tall) return {};
        const { reels, ms } = opening(data);
        if (reels.length) {
          await tall.open(reels, ms, stageSystem.reducedMotion);
        }
        return {};
      },
      setMoving(data: Data) {
        const raw = data["reels"];
        if (!Array.isArray(raw) || !board) return {};
        const flags = raw as readonly Json[];
        // Publish moving state for every reel before stopping clips, so listeners on
        // clipEnded already see the full moving state.
        const toStop: number[] = [];
        for (let column = 0; column < moving.length; column += 1) {
          moving[column] = flags[column] === true;
          if (moving[column]) toStop.push(column);
        }
        if (toStop.length > 0) board.stopReelClips(toStop);
        return {};
      },
    },
    // A round that is taken up again does not begin with the symbols at rest.
    snap() {
      snapEpoch += 1;
      moving.fill(false);
      isResting = false;
      draw(true);
      tall?.snap();
    },
  }));
  return {
    ...running,
    replay: {
      remember: () => tall?.remember() ?? (() => {}),
      apply(trigger: string, data: Data) {
        if (trigger === "open") tall?.replay(opening(data).reels, passed());
      },
    },
  };
});

/** Attaches to each reel what shows its symbols, and returns how to show a grid. */
function symbolsOn(area: StageElement, tall: () => TallReels | undefined) {
  const { opening, rows, cells, symbols, rest, stripPadding } = area.grid;
  const list = [...symbols];
  const listed = list.length > 0;
  const scaledRows = area.layoutGrids?.some(
    (grid) => grid.opening.height !== opening.height,
  );
  const height = opening.height / rows;
  const gridCells: GridCellHandle[][] = [];
  const fades: (() => void)[] = [];
  const strips = cells.map((own, column) => {
    const part = area.reel(column);
    // Attach from the top down so lower rows lie in front of upper ones.
    const rollingAbove = stripPadding?.blurAbove ?? stripPadding?.above ?? 1;
    const above = Math.max(rows, rollingAbove);
    const below = Math.max(
      1,
      stripPadding?.blurBelow ?? stripPadding?.below ?? 0,
    );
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
      const center = {
        x: cell.x + cell.width / 2,
        y: cell.y + cell.height / 2,
      };
      const slot = { row: gridRow, center };
      const drawing = part.attachDrawing(slot);
      const picture = part.attachSymbol(center, gridRow);
      const word = part.attachText({
        size: cell.height / 5,
        color: ink,
        within: inside(cell, 0.66),
        slot,
      });
      if (inShownGrid) {
        columnCells.push({
          node: picture,
          currentSymbol: () => shownGridColumn[gridRow] ?? null,
        });
      }
      let shown: string | null | undefined;
      let fallbackCell = cell;
      if (scaledRows) {
        part.onLayout(() => {
          const next = area.grid;
          const nextTop = next.cells[column]![0]!;
          fallbackCell = next.cells[column]![gridRow] ?? {
            ...nextTop,
            y: nextTop.y + (gridRow * next.opening.height) / rows,
          };
          if (shown === null) drawing.draw([emptyShape(fallbackCell)]);
        });
      }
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
              : [
                  id === null
                    ? emptyShape(fallbackCell)
                    : symbolShape(id, fallbackCell),
                ],
          );
          word.write(hasPicture ? "" : (id ?? ""));
        }
        shown = id;
      };
    });
    // Where the strip is: whole rows below rest, and whether it is rolling.
    let whole = 0;
    let rolling = false;
    // Under a tall picture, the symbols that stood there leave. What comes new with a
    // spin is seen, and so is what lies beyond the rows that the spin starts from.
    const fade = () => {
      const open = tall();
      if (!open) return;
      for (let i = 0; i < slots.length; i += 1) {
        const cell = i - gridOffset - whole;
        const covered = rolling ? cell >= 0 && cell < rows : true;
        const row = Math.min(rows - 1, Math.max(0, cell));
        const old = covered ? open.old(column, row) : undefined;
        const opacity = covered ? old?.opacity : open.beyondOpacity(column);
        // Only a symbol of the reel's own rows sinks: one from beyond the rows
        // would come into sight.
        part.fadeSlot(
          i - gridOffset,
          opacity ?? 1,
          row === cell ? old?.dive : undefined,
        );
      }
    };
    fades[column] = fade;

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
        if (scaledRows && phase === undefined && !moved && current.length > 0) {
          draw(restingReelSymbol(current, rows, list, row));
          continue;
        }
        draw(
          moved
            ? row >= -rows && row < rows
              ? (current[(row + rows) % rows] ?? null)
              : undefined
            : (row < 0 &&
                  row >= -rollingAbove &&
                  (rollingAbove > 1 || phase !== undefined)) ||
                (row >= rows && current.length > 0)
              ? fromList(row)
              : row >= 0 && row < rows
                ? (current[row] ?? null)
                : undefined,
        );
      }
    };
    part.onRoll((frame) => {
      rolling = !!frame && frame !== "move" && !frame.settled;
      whole = 0;
      if (!frame || frame === "move" || frame.settled) {
        moved = frame === "move";
        shifted = false;
        if (frame && frame !== "move")
          phase = ((phase ?? 0) + frame.distance) % list.length;
        else if (!frame && !scaledRows) phase = undefined;
        start = landing = undefined;
        atRest();
        fade();
        return;
      }
      moved = false;
      start ??= current;
      const { distance, landsAt } = frame;
      // A reel that does not blur shows no more above the opening than at rest.
      const shownAbove =
        frame.blur === undefined ? (stripPadding?.above ?? 1) : rollingAbove;
      // Keep the landing grid once its first picture can reach the opening.
      if (landsAt !== undefined && distance + rows + shownAbove - 1 > landsAt) {
        landing ??= current;
      }
      whole = Math.floor(distance);
      if (!shifted && whole > 0) {
        shifted = true;
        // Cut any lingering ease-out before slots shift to new symbols (only reachable
        // at speeds > 34.7 cells/s; at default 28 cells/s whole stays 0 through 133.6 ms).
        area.stopSymbolClips({ columns: [column], cut: true });
      }
      const resultGrid =
        landsAt === undefined ? undefined : (landing ?? current);
      for (const [i, draw] of slots.entries()) {
        if (i < above - shownAbove) {
          draw(undefined);
          continue;
        }
        const cell = i - above - whole;
        const result = cell + (landsAt ?? 0);
        if (resultGrid && result >= 0 && result < rows)
          draw(resultGrid[result] ?? null);
        else if (cell >= 0 && cell < rows) draw(start[cell] ?? null);
        else if (
          scaledRows &&
          phase === undefined &&
          start.length > 0 &&
          cell >= -shownAbove &&
          cell < rows + below
        )
          // The first spin carries the visible edges of the shared resting drawing with it.
          draw(restingReelSymbol(start, rows, list, cell));
        else draw(fromList(cell));
      }
      fade();
    });
    const show = (ids: Reel) => {
      current = ids;
      shownGridColumn = ids;
      if (!start) atRest();
    };
    // While a fall runs, its rows hold what the grid will be.
    part.onDrop(show);
    return show;
  });

  const stopReelClips = (columns: readonly number[], cut = false) => {
    area.stopSymbolClips({ columns, ...(cut && { cut: true }) });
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
    refade(column: number) {
      fades[column]?.();
    },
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
        const columns: number[] = [];
        for (let column = 0; column < gridCells.length; column += 1) {
          if (!moving[column]) columns.push(column);
        }
        if (columns.length > 0) stopReelClips(columns, true);
      }
      if (problem) throw new Error(`The symbols cannot be shown. ${problem}`);
      return shown;
    },
  };
}

/** Whether an event of the round puts a new grid on the reels. */
function isNewGrid(event: Json): boolean {
  // The engine writes the events, from a round that it has checked.
  const { payload } = event as {
    readonly payload?: { readonly kind?: string };
  };
  return payload?.kind === "grid-revealed";
}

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
