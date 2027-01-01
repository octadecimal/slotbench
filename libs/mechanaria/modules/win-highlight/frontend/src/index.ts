import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { atLeastMultiple } from "mechanaria-engine-core/engine";
import { clock } from "mechanaria-engine-core/systems/clock";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import {
  stage,
  type Box,
  type Shape,
  type SymbolWinCell,
} from "mechanaria-engine-core/systems/frontend/stage";
import { boxRules, boxShapes, glowShape, type BoxKind } from "./boxes.ts";
import descriptor from "./descriptor.json" with { type: "json" };
import { mergedOpenings } from "./openings.ts";
export { mergedOpenings };

/** Default gold color for win boxes when a game does not name one. */
export const defaultBoxColor = descriptor.settings.color.default;

/** A reel and a row, both from 0. */
type Position = readonly [reel: number, row: number];
type WinStyle = "boxes" | "symbols";

interface KeptCell {
  readonly reel: number;
  readonly row: number;
  readonly startedAt: number;
  /** On an open reel, which shows as one picture: its cells fade as one. */
  readonly open: boolean;
}

interface Active {
  readonly stop: () => void;
  readonly end: () => void;
}

const fadeShare = 0.15;
const cellFadeMs = 160;
const sheetFadeMs = 350;
const leaveMs = boxRules.leaveMs;
const dimOpacity = 0.55;
const mediumSheet = 0.22;
const bigSheet = 0.46;
const smallBoxFactor = 0.75;
const mediumBoxFactor = 0.9;
const bigBoxFactor = 1;
const symbolSheetTarget = 0.56;
const symbolSheetFadeMs = 320;
const symbolLightUpMs = 260;
const symbolStaggerMs = 85;
const symbolNonWinnerShrink = 0.05;
const symbolWinnerGrow = 0.025;
const symbolGlowMax = 0.9;
const symbolPulsePeriodMs = 1100;
const symbolPulseGain = 0.14;
/** With `dim`, how far a winner goes past the size that it holds, as it breathes. */
const winnerBreath = 0.02;

const easeInOut = (u: number) =>
  u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
const easeOut = (u: number) => 1 - (1 - u) * (1 - u);
const smooth = (u: number) => u * u * (3 - 2 * u);

function parseMultiple(
  multiple: unknown,
): { numerator: bigint; denominator: bigint } | undefined {
  if (
    !multiple ||
    typeof multiple !== "object" ||
    !("numerator" in multiple) ||
    !("denominator" in multiple) ||
    typeof multiple.numerator !== "string" ||
    typeof multiple.denominator !== "string"
  ) {
    return undefined;
  }
  const denominator = BigInt(multiple.denominator);
  if (denominator <= 0n) return undefined;
  return {
    numerator: BigInt(multiple.numerator),
    denominator,
  };
}

export const winHighlight = defineModule(descriptor, (context, descriptor) => {
  const { model, references, settings } = context;
  const time = settings["time"] as number;
  const maxTime = settings["maxTime"] as number;
  const mediumLimit = settings["mediumLimit"] as number;
  const bigLimit = settings["bigLimit"] as number;
  const configuredStrength = settings["strength"] as number;
  const style = (settings["style"] as WinStyle | undefined) ?? "boxes";
  const kind = (settings["kind"] as BoxKind | undefined) ?? "gilded";
  const color = (settings["color"] as string | undefined) ?? defaultBoxColor;
  const quiet = (settings["quiet"] as "box" | "amount" | undefined) ?? "box";

  const dim = (settings["dim"] as number | undefined) ?? 0;
  const grow = (settings["grow"] as number | undefined) ?? 0.12;
  const easeMs = (settings["easeMs"] as number | undefined) ?? 180;
  if (dim > 0 && (dim < 0.2 || dim > 0.7)) {
    throw new Error(`The setting dim must be from 0.2 to 0.7, and is ${dim}.`);
  }
  if (dim > 0 && style !== "symbols") {
    throw new Error('The setting dim is only for the style "symbols".');
  }
  /** Whether losing symbols are darkened themselves, in place of a sheet over the reels. */
  const dims = dim > 0;
  const sheetTargetOfSymbols = dims ? dim : symbolSheetTarget;
  const sheetMsOfSymbols = dims ? easeMs : symbolSheetFadeMs;
  const lightMs = dims ? easeMs : symbolLightUpMs;
  const passMs = dims ? easeMs : cellFadeMs;

  const timer = context.system(clock);
  const sound = context.system(audio).sound(references["sound"]);
  const stageSystem = context.system(stage);
  const root = stageSystem.element(references["root"]);
  const reelArea = root?.part?.("cells") ?? root;
  const cells = stageSystem.element(references["cells"]);
  const glow = stageSystem.element(references["glow"]);
  const drawing = cells?.attachDrawing();
  const glowDrawing = glow?.attachDrawing();

  // Prebuild box stamps (including plain boxes used on <= bet returns), dark-sheet
  // opening fringe, running-light, sheen, and cell glow textures across every layout
  // before the first spin so the first win creates and uploads zero GPU textures.
  const prebuildBoxes = () => {
    const grids = cells?.layoutGrids ?? (cells ? [cells.grid] : []);
    const prepShapes: Shape[] = [];
    for (const grid of grids) {
      const cell = grid.cells[0]?.[0];
      if (!cell) continue;
      // Always prepare the plain box stamp too because <= bet returns draw plain boxes
      // even when the game's celebratory kind is gilded or corners.
      prepShapes.push(
        ...boxShapes({
          kind: "plain",
          color,
          cell,
          reel: 0,
          now: 100,
          startedAt: -Infinity,
          winStart: 0,
          strength: 1,
          sizeFactor: 1,
          out: 1,
          lineDim: 1,
        }),
      );
      if (style !== "symbols" && kind !== "plain") {
        prepShapes.push(
          ...sheetShapes(
            cells?.scene ?? grid.opening,
            grid.cells,
            [[0, 0]],
            mediumSheet,
          ),
          ...boxShapes({
            kind,
            color,
            cell,
            reel: 0,
            now: 100,
            startedAt: -Infinity,
            winStart: 0,
            strength: 1,
            sizeFactor: 1,
            out: 1,
            lineDim: 1,
          }),
          // Include one mid-reveal sample so BoxLayer.prepare() precomputes reveal ring geometry too.
          ...boxShapes({
            kind,
            color,
            cell,
            reel: 0,
            now: 150,
            startedAt: 0,
            winStart: 0,
            strength: 1,
            sizeFactor: 1,
            out: 1,
            lineDim: 1,
          }),
        );
      }
    }
    if (prepShapes.length > 0) drawing?.prepare?.(prepShapes);

    if (style !== "symbols" && kind !== "plain") {
      const glowGrids = glow?.layoutGrids ?? (glow ? [glow.grid] : []);
      const prepGlows: Shape[] = [];
      for (const grid of glowGrids) {
        const cell = grid.cells[0]?.[0];
        if (!cell) continue;
        const shape = glowShape(
          {
            kind,
            color,
            cell,
            reel: 0,
            now: 100,
            startedAt: -Infinity,
            winStart: 0,
            strength: 1,
            sizeFactor: 1,
            out: 1,
            lineDim: 1,
          },
          grid.opening,
        );
        if (shape) prepGlows.push(shape);
      }
      if (prepGlows.length > 0) glowDrawing?.prepare?.(prepGlows);
    }

    if (style === "symbols") {
      reelArea?.prepareSymbolGlows?.();
    }
    if (dims) reelArea?.prepareSymbolSolids?.();
  };
  prebuildBoxes();

  let marking: Active | undefined;
  let sheetTimer: (() => void) | undefined;
  let holdTimer: (() => void) | undefined;
  let wakeHold: (() => void) | undefined;
  let leaving:
    | {
        readonly stop: () => void;
        readonly shorten: (maxMs: number, at: number) => void;
      }
    | undefined;
  let kept: KeptCell[] = [];
  let held = false;
  let replayed = false;
  let leaveLayout: (() => void) | undefined;

  const strength = () => (stageSystem.reducedMotion ? 0 : configuredStrength);
  let sheetStart: number | undefined;
  let winStart: number | undefined;
  let pausedAt: number | undefined;
  let sheetTarget = 0;
  let quietMarkIndex = 0;
  /** With `dim`, every cell that wins in the round, also of lines not yet shown. */
  let roundCells: readonly Position[] = [];
  type SheetOpening = {
    readonly previous: readonly Position[];
    readonly start: number;
    readonly duration: number;
  };
  // Marks run sequentially and each lasts at least as long as its opening, so a new mark never interrupts an active sheetOpening.
  let sheetOpening: SheetOpening | undefined;
  type CellFade = { from: number; to: number; start: number; duration: number };
  const cellFades = new Map<string, CellFade>();

  const openingStateAt = (at: number) => {
    if (!sheetOpening || sheetOpening.duration <= 0) return undefined;
    const share = Math.min(
      1,
      Math.max(0, (at - sheetOpening.start) / sheetOpening.duration),
    );
    if (share >= 1) return undefined;
    return {
      previous: sheetOpening.previous,
      progress: easeInOut(share),
    };
  };

  /** What a kept cell fades with: its whole reel when that is open, else itself. */
  const fadeKey = ({ reel, row, open }: Omit<KeptCell, "startedAt">) =>
    open ? `${reel}` : `${reel},${row}`;

  const cellOpacityAt = (key: string, at: number): number => {
    const fade = cellFades.get(key);
    if (!fade) return 0;
    if (fade.duration <= 0) return fade.to;
    const share = Math.min(1, Math.max(0, (at - fade.start) / fade.duration));
    return fade.from + (fade.to - fade.from) * easeOut(share);
  };

  const setCellTargets = (
    active: readonly Position[],
    activeTarget: number,
    otherTarget: number,
    at: number,
    activeDuration = passMs,
    otherDuration = passMs,
  ) => {
    const activeSet = new Set(
      kept
        .filter(({ reel, row }) =>
          active.some(([r, c]) => r === reel && c === row),
        )
        .map(fadeKey),
    );
    // Before the first line of a round nothing has faded yet.
    const later = cellFades.size > 0;
    for (const entry of kept) {
      const key = fadeKey(entry);
      const isActive = activeSet.has(key);
      const to = isActive ? activeTarget : otherTarget;
      const existing = cellFades.get(key);
      if (existing && existing.to === to) continue;
      // Only a brand-new box uses the arrival time; an existing box always eases over cellFadeMs.
      // In symbols style, a brand-new cell's 260 ms light-up is driven by startedAt, not cellFades.
      if (!existing && isActive && effectiveStyle() === "symbols") {
        // With `dim`, a cell of a later line stood there as one whose turn is not now.
        const from =
          dims &&
          later &&
          roundCells.some(([r, c]) => r === entry.reel && c === entry.row)
            ? dimOpacity
            : to;
        cellFades.set(key, { from, to, start: at, duration: passMs });
        continue;
      }
      const duration = isActive
        ? existing
          ? passMs
          : activeDuration
        : otherDuration;
      const from = existing
        ? cellOpacityAt(key, at)
        : isActive
          ? 0
          : otherTarget;
      cellFades.set(key, { from, to, start: at, duration });
    }
  };

  const snapCellTargets = (target: number) => {
    for (const entry of kept) {
      cellFades.set(fadeKey(entry), {
        from: target,
        to: target,
        start: 0,
        duration: 0,
      });
    }
  };

  const anyCellFading = (at: number): boolean => {
    if (openingStateAt(at) !== undefined) return true;
    for (const fade of cellFades.values()) {
      if (fade.duration > 0 && at - fade.start < fade.duration) return true;
    }
    return false;
  };

  // Validate required engine fields at creation time.
  model.read("settled.winMultiple");
  model.read("settled.celebrates");
  model.read("settled.aboveBet");

  const celebrates = () => model.read("settled.celebrates") === true;

  /**
   * How strong the boxes of earlier lines stay. A round that may celebrate nothing dims none:
   * each box stays at full strength until all of them leave together.
   */
  const earlierOpacity = (): number =>
    celebrates() || model.read("settled.aboveBet") === true ? dimOpacity : 1;

  const isZeroMultiple = () => {
    const parsed = parseMultiple(model.read("settled.winMultiple"));
    return parsed !== undefined && parsed.numerator <= 0n;
  };

  /**
   * A round that pays nothing marks no cell, and with `amount` none that pays at most its bet.
   * Such a round is played as a loss is, so nothing has to be waited for or taken away.
   */
  const marksNothing = () =>
    isZeroMultiple() || (quiet === "amount" && !celebrates());

  const effectiveStyle = (): WinStyle =>
    style === "symbols" && celebrates() ? "symbols" : "boxes";
  const effectiveKind = (): BoxKind => (celebrates() ? kind : "plain");

  model.subscribe(["round.cursor"], () => {
    if (
      !replayed &&
      held &&
      kept.length > 0 &&
      !holdTimer &&
      !marking &&
      !leaving &&
      (effectiveStyle() === "symbols" || effectiveKind() !== "plain") &&
      strength() > 0
    ) {
      winStart ??= timer.now();
      showHeld(true, true);
    }
  });

  const targetSheetForRound = () => {
    if (!celebrates()) return 0;
    if (effectiveStyle() === "symbols") return sheetTargetOfSymbols;
    const multiple = model.read("settled.winMultiple");
    if (atLeastMultiple(multiple, bigLimit)) return bigSheet;
    if (atLeastMultiple(multiple, mediumLimit)) return mediumSheet;
    return 0;
  };

  const sizeFactorForRound = () => {
    const multiple = model.read("settled.winMultiple");
    if (atLeastMultiple(multiple, bigLimit)) return bigBoxFactor;
    if (atLeastMultiple(multiple, mediumLimit)) return mediumBoxFactor;
    return smallBoxFactor;
  };

  /** The wins that the next count records, from the round's place on. */
  const nextWins = (): readonly { positions?: readonly Position[] }[] => {
    const events = model.read("round.events");
    if (!Array.isArray(events)) return [];
    const cursor = Number(model.read("round.cursor") ?? 0);
    for (let i = Math.max(0, cursor); i < events.length; i++) {
      const entry = events[i] as
        | {
            payload?: {
              kind?: string;
              candidates?: {
                disposition?: string;
                positions?: readonly Position[];
              }[];
            };
          }
        | undefined;
      if (entry?.payload?.kind === "win-rules-evaluated") {
        return (entry.payload.candidates ?? []).filter(
          (c) => c.disposition === "accepted",
        );
      }
    }
    return [];
  };
  const acceptedLinesInRound = (): number => Math.max(1, nextWins().length);
  const readRoundCells = (): readonly Position[] => [
    ...new Map(
      nextWins()
        .flatMap((win) => win.positions ?? [])
        .map((cell) => [`${cell[0]},${cell[1]}`, cell] as const),
    ).values(),
  ];

  const currentSheetOpacity = (
    at: number,
    activeStyle: WinStyle = effectiveStyle(),
  ): number => {
    if (sheetTarget <= 0) return 0;
    if (sheetStart === undefined) return sheetTarget;
    const fadeDuration =
      activeStyle === "symbols" ? sheetMsOfSymbols : sheetFadeMs;
    const share = Math.min(1, Math.max(0, (at - sheetStart) / fadeDuration));
    return sheetTarget * easeInOut(share);
  };

  type SheetCache = {
    readonly scene: Box;
    readonly grid: readonly (readonly Box[])[];
    readonly positions: readonly Position[];
    readonly alpha: number;
    readonly opening:
      | {
          readonly previous: readonly Position[];
          readonly progress: number;
        }
      | undefined;
    readonly shapes: readonly Shape[];
  };
  let cachedSheet: SheetCache | undefined;

  const sameBox = (a: Box, b: Box) =>
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  const samePositions = (a: readonly Position[], b: readonly Position[]) =>
    a.length === b.length &&
    a.every((p, i) => p[0] === b[i]![0] && p[1] === b[i]![1]);
  const sameGrid = (
    a: readonly (readonly Box[])[],
    b: readonly (readonly Box[])[],
  ) =>
    a === b ||
    (a.length === b.length &&
      a.every(
        (col, r) =>
          col.length === b[r]!.length &&
          col.every((cell, c) => sameBox(cell, b[r]![c]!)),
      ));
  const sameOpening = (
    a: SheetCache["opening"],
    b: SheetCache["opening"],
  ): boolean =>
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.progress === b.progress &&
      samePositions(a.previous, b.previous));

  const drawFrom = (
    positions: readonly KeptCell[],
    sheetAlpha: number,
    at: number,
    out = 1,
    sizeFactor = sizeFactorForRound(),
    roundWinStart = winStart ?? at,
    opacityFor = (key: string) => cellOpacityAt(key, at),
    openingState = openingStateAt(at),
    activeKind: BoxKind = effectiveKind(),
    activeStrength = strength(),
    activeStyle: WinStyle = effectiveStyle(),
    trackRoll = false,
    openReels: readonly number[] = reelArea?.openReels?.() ?? [],
    ahead: readonly Position[] = roundCells,
  ) => {
    if (activeStyle === "symbols") {
      drawing?.draw([]);
      glowDrawing?.draw([]);
      const sheetProgress = Math.min(1, sheetAlpha / sheetTargetOfSymbols);
      const nonWinnerScale =
        1 - symbolNonWinnerShrink * activeStrength * sheetProgress;
      const pulse =
        activeStrength === 0
          ? 0
          : Math.sin(
              ((at - roundWinStart) / symbolPulsePeriodMs) * Math.PI * 2,
            );
      const winners: SymbolWinCell[] = [];
      for (const entry of positions) {
        const { reel, row, startedAt } = entry;
        const lineDim = opacityFor(fadeKey(entry));
        const lightRaw =
          startedAt === -Infinity
            ? 1
            : Math.min(1, Math.max(0, (at - startedAt) / lightMs));
        const lightProgress = easeOut(lightRaw);
        const level = lightProgress * lineDim;
        // With `dim` a winner is never darkened because its light has not come yet.
        const brightness = 1 - sheetAlpha * (1 - (dims ? lineDim : level));
        const glowOpacity = Math.min(
          1,
          Math.max(
            0,
            symbolGlowMax *
              level *
              out *
              (1 + symbolPulseGain * activeStrength * pulse),
          ),
        );
        // With `dim` only the shown line is larger, and it breathes above what it holds.
        const shown = Math.max(0, (lineDim - dimOpacity) / (1 - dimOpacity));
        const scale =
          activeStrength === 0
            ? 1
            : dims
              ? 1 +
                activeStrength *
                  lightProgress *
                  shown *
                  out *
                  (grow + (1 + grow) * winnerBreath * ((1 + pulse) / 2))
              : 1 +
                symbolWinnerGrow *
                  activeStrength *
                  level *
                  out *
                  (1 + 0.25 * pulse);
        winners.push({
          reel,
          row,
          brightness,
          glowOpacity,
          ...(scale !== 1 && { scale }),
        });
      }
      if (dims) {
        for (const [reel, row] of ahead) {
          if (positions.some((e) => e.reel === reel && e.row === row)) continue;
          winners.push({
            reel,
            row,
            brightness: 1 - sheetAlpha * (1 - dimOpacity),
            glowOpacity: 0,
          });
        }
      }
      if (sheetAlpha <= 0.001 && winners.every((w) => w.glowOpacity <= 0.001)) {
        reelArea?.setSymbolWin?.(undefined);
      } else {
        reelArea?.setSymbolWin?.({
          sheetOpacity: dims ? 0 : sheetAlpha,
          ...(dims && { othersBrightness: 1 - sheetAlpha }),
          ...(dims &&
            activeStrength > 0 && {
              fullScale:
                1 + activeStrength * (grow + (1 + grow) * winnerBreath),
            }),
          nonWinnerScale,
          winners,
          ...(trackRoll && { trackRoll: true }),
        });
      }
      return;
    }

    reelArea?.setSymbolWin?.(undefined);
    const grid = cells?.grid.cells;
    if (!grid) return;
    const shapes: Shape[] = [];
    const glowShapes: Shape[] = [];
    const glowGrid = glow?.grid;

    if (sheetAlpha > 0 && cells) {
      const scene = cells.scene;
      // An open reel is one picture: none of it is dimmed when one of its cells wins.
      const undimmed = (list: readonly Position[]): Position[] => [
        ...list.filter(([reel]) => !openReels.includes(reel)),
        ...openReels
          .filter((reel) => list.some(([of]) => of === reel))
          .flatMap((reel) =>
            (grid[reel] ?? []).map((_, row) => [reel, row] as const),
          ),
      ];
      const posList = undimmed(
        positions.map(({ reel, row }) => [reel, row] as const),
      );
      const before = openingState && {
        ...openingState,
        previous: undimmed(openingState.previous),
      };
      if (
        !cachedSheet ||
        cachedSheet.alpha !== sheetAlpha ||
        !sameBox(cachedSheet.scene, scene) ||
        !samePositions(cachedSheet.positions, posList) ||
        !sameOpening(cachedSheet.opening, before) ||
        !sameGrid(cachedSheet.grid, grid)
      ) {
        const snapshotScene: Box = {
          x: scene.x,
          y: scene.y,
          width: scene.width,
          height: scene.height,
        };
        const snapshotGrid = grid.map((col) =>
          col.map((c) => ({
            x: c.x,
            y: c.y,
            width: c.width,
            height: c.height,
          })),
        );
        cachedSheet = {
          scene: snapshotScene,
          grid: snapshotGrid,
          positions: posList,
          alpha: sheetAlpha,
          opening: before,
          shapes: sheetShapes(
            snapshotScene,
            snapshotGrid,
            posList,
            sheetAlpha,
            before,
          ),
        };
      }
      shapes.push(...cachedSheet.shapes);
    }

    for (const entry of positions) {
      const { reel, row, startedAt } = entry;
      const cell = grid[reel]?.[row];
      if (!cell) {
        throw new Error(`There is no cell in row ${row} of reel ${reel}.`);
      }
      const lineDim = opacityFor(fadeKey(entry));
      if (activeKind === "plain") {
        const opacity = lineDim * out;
        if (opacity > 0) {
          shapes.push(
            ...boxShapes({
              kind: "plain",
              color,
              cell,
              reel,
              now: at,
              startedAt,
              winStart: roundWinStart,
              strength: activeStrength,
              sizeFactor,
              out: opacity,
              lineDim: 1,
            }),
          );
        }
        continue;
      }

      if (lineDim <= 0) continue;
      const input = {
        kind: activeKind,
        color,
        cell,
        reel,
        now: at,
        startedAt,
        winStart: roundWinStart,
        strength: activeStrength,
        sizeFactor,
        out,
        lineDim,
      };
      shapes.push(...boxShapes(input));

      const glowCell = glowGrid?.cells[reel]?.[row];
      if (glowGrid && glowCell) {
        const shape = glowShape({ ...input, cell: glowCell }, glowGrid.opening);
        if (shape) glowShapes.push(shape);
      }
    }

    drawing?.draw(shapes);
    glowDrawing?.draw(glowShapes);
  };

  const addKept = (positions: readonly Position[], now: number) => {
    const activeStyle = effectiveStyle();
    const activeKind = effectiveKind();
    let addedIndex = 0;
    for (const [reel, row] of positions) {
      if (!kept.some((entry) => entry.reel === reel && entry.row === row)) {
        kept.push({
          reel,
          row,
          open:
            activeStyle === "symbols" &&
            (reelArea?.openReels?.().includes(reel) ?? false),
          startedAt:
            now === -Infinity
              ? now
              : activeStyle === "symbols"
                ? strength() === 0
                  ? now
                  : now + addedIndex * symbolStaggerMs
                : activeKind === "plain"
                  ? now
                  : strength() === 0
                    ? now
                    : now + reel * boxRules.columnStaggerMs,
        });
        addedIndex += 1;
      }
    }
  };

  const stopSheetTimer = () => {
    sheetTimer?.();
    sheetTimer = undefined;
  };

  const stopHoldTimer = () => {
    holdTimer?.();
    holdTimer = undefined;
    wakeHold?.();
    wakeHold = undefined;
  };

  const stopLeaving = () => {
    leaving?.stop();
    leaving = undefined;
  };

  const startSheetFade = () => {
    stopSheetTimer();
    if (sheetTarget <= 0 || sheetStart === undefined) return;
    const fadeDuration =
      effectiveStyle() === "symbols" ? sheetMsOfSymbols : sheetFadeMs;
    if (timer.now() - sheetStart >= fadeDuration) return;
    sheetTimer = timer.eachFrame((at) => {
      if (marking || leaving) return;
      drawFrom(kept, currentSheetOpacity(at), at);
      if (at - sheetStart! >= fadeDuration) {
        stopSheetTimer();
      }
    });
  };

  const shiftPause = (now: number) => {
    if (pausedAt === undefined) return;
    const delta = now - pausedAt;
    pausedAt = undefined;
    if (delta === 0) return;
    if (winStart !== undefined) winStart += delta;
    if (sheetStart !== undefined) sheetStart += delta;
    if (sheetOpening) {
      sheetOpening = { ...sheetOpening, start: sheetOpening.start + delta };
    }
    kept = kept.map((entry) =>
      Number.isFinite(entry.startedAt)
        ? { ...entry, startedAt: entry.startedAt + delta }
        : entry,
    );
    for (const fade of cellFades.values()) {
      if (fade.duration > 0) fade.start += delta;
    }
  };

  const showHeld = (immediate = false, animate = !immediate) => {
    stopHoldTimer();
    leaveLayout?.();
    leaveLayout = undefined;
    const activeStyle = effectiveStyle();
    const activeKind = effectiveKind();
    const now = timer.now();
    const isAnimatedStyle = activeStyle === "symbols" || activeKind !== "plain";
    const stillFadingIn = (at: number) => {
      if (activeStyle === "symbols") {
        return (
          (sheetStart !== undefined && at - sheetStart < sheetMsOfSymbols) ||
          kept.some(
            (e) => e.startedAt !== -Infinity && at - e.startedAt < lightMs,
          )
        );
      }
      return (
        activeKind !== "plain" &&
        strength() === 0 &&
        ((sheetStart !== undefined && at - sheetStart < sheetFadeMs) ||
          kept.some(
            (e) =>
              e.startedAt !== -Infinity &&
              at - e.startedAt < boxRules.stillFadeMs,
          ))
      );
    };
    if (!held || !kept.length) {
      if (kept.length === 0) {
        pausedAt = undefined;
        drawing?.draw([]);
        glowDrawing?.draw([]);
        reelArea?.setSymbolWin?.(undefined);
        return;
      }
      if (animate) shiftPause(now);
      const freezeAt = animate ? now : (pausedAt ?? now);
      if (!animate) pausedAt = freezeAt;
      const others = earlierOpacity();
      if (immediate) snapCellTargets(others);
      else setCellTargets([], 0, others, now);
      const drawAt = animate ? now : freezeAt;
      const drawNow = () => {
        const at = animate ? timer.now() : freezeAt;
        drawFrom(kept, currentSheetOpacity(at), at);
      };
      drawNow();
      if (
        animate &&
        (anyCellFading(drawAt) ||
          stillFadingIn(drawAt) ||
          (isAnimatedStyle && strength() > 0))
      ) {
        holdTimer = timer.eachFrame((at) => {
          if (marking || leaving) return;
          drawFrom(kept, currentSheetOpacity(at), at);
          if (
            !anyCellFading(at) &&
            !stillFadingIn(at) &&
            (!isAnimatedStyle || strength() === 0)
          ) {
            stopHoldTimer();
          }
        });
      }
      leaveLayout = cells?.onLayout(drawNow);
      return;
    }
    if (animate) shiftPause(now);
    const freezeAt = animate ? now : (pausedAt ?? now);
    if (!animate) pausedAt = freezeAt;
    if (immediate) snapCellTargets(1);
    else setCellTargets([], 0, 1, now);
    const drawNow = () => {
      const at = animate ? timer.now() : freezeAt;
      drawFrom(kept, currentSheetOpacity(at), at);
    };
    drawNow();
    if (
      animate &&
      (anyCellFading(now) ||
        stillFadingIn(now) ||
        (isAnimatedStyle && strength() > 0))
    ) {
      holdTimer = timer.eachFrame((at) => {
        if (marking || leaving) return;
        drawFrom(kept, currentSheetOpacity(at), at);
        if (
          !anyCellFading(at) &&
          !stillFadingIn(at) &&
          (!isAnimatedStyle || strength() === 0)
        ) {
          stopHoldTimer();
        }
      });
    }
    leaveLayout = cells?.onLayout(drawNow);
    if (animate && !immediate && !holdTimer) startSheetFade();
  };

  const mark = (
    positions: readonly Position[],
    duration: number,
    quietIndex?: number,
  ) =>
    new Promise<void>((resolve) => {
      stopHoldTimer();
      const start = timer.now();
      const activeStyle = effectiveStyle();
      const activeKind = effectiveKind();
      const activeStrength = strength();
      setCellTargets(
        positions,
        1,
        earlierOpacity(),
        start,
        dims ? passMs : Math.min(cellFadeMs, duration * fadeShare),
        passMs,
      );
      const drawNow = (at: number) =>
        drawFrom(kept, currentSheetOpacity(at), at);
      drawNow(start);
      const leave = cells?.onLayout(() => drawNow(timer.now()));
      const endAt =
        quietIndex !== undefined && winStart !== undefined
          ? winStart + quietIndex * duration
          : start + duration;
      let cancelWait: (() => void) | undefined;
      const stop = () => {
        leave?.();
        cancelWait?.();
        cancelWait = undefined;
        marking = undefined;
      };
      const end = () => {
        stop();
        showHeld(false, true);
        if (!holdTimer) startSheetFade();
        resolve();
      };
      const sheetDuration =
        activeStyle === "symbols" ? sheetMsOfSymbols : sheetFadeMs;
      const stillChanging = (at: number) =>
        anyCellFading(at) ||
        (sheetTarget > 0 &&
          sheetStart !== undefined &&
          at - sheetStart < sheetDuration) ||
        (activeStyle === "symbols" &&
          (activeStrength > 0 ||
            kept.some(
              (e) => e.startedAt !== -Infinity && at - e.startedAt < lightMs,
            ))) ||
        (activeStyle === "boxes" &&
          activeKind !== "plain" &&
          activeStrength === 0 &&
          kept.some(
            (e) =>
              e.startedAt !== -Infinity &&
              at - e.startedAt < boxRules.stillFadeMs,
          )) ||
        (activeStyle === "boxes" &&
          activeKind !== "plain" &&
          activeStrength > 0);
      let settled = !stillChanging(start);
      const stopFrames = timer.eachFrame((at) => {
        if (at >= endAt) {
          end();
          return;
        }
        if (settled) return;
        drawNow(at);
        if (!stillChanging(at)) settled = true;
      });
      cancelWait = stopFrames;
      marking = { stop, end };
      if (celebrates()) sound?.play();
    });

  const startLeaving = (maxMs?: number) => {
    if (leaving) {
      if (maxMs !== undefined) leaving.shorten(maxMs, timer.now());
      return;
    }
    stopSheetTimer();
    stopHoldTimer();
    leaveLayout?.();
    leaveLayout = undefined;
    const start = timer.now();
    shiftPause(start);
    const leavingCells = [...kept];
    const leavingWinStart = winStart ?? start;
    const leavingSizeFactor = sizeFactorForRound();
    const leavingStyle = effectiveStyle();
    const leavingKind = effectiveKind();
    const leavingStrength = strength();
    const startSheetAlpha = currentSheetOpacity(start, leavingStyle);
    const leavingOpening = openingStateAt(start);
    // A fast reel may have left before the sheet has faded, which keeps its shape.
    const leavingOpen = [...(reelArea?.openReels?.() ?? [])];
    const leavingAhead = roundCells;
    roundCells = [];
    const startOpacities = new Map(
      leavingCells.map((entry) => {
        const key = fadeKey(entry);
        return [key, cellOpacityAt(key, start)] as const;
      }),
    );
    kept = [];
    held = false;
    sheetTarget = 0;
    sheetStart = undefined;
    winStart = undefined;
    quietMarkIndex = 0;
    sheetOpening = undefined;
    cellFades.clear();
    let leaveStart = start;
    let duration =
      maxMs !== undefined ? Math.min(leaveMs, Math.max(0, maxMs)) : leaveMs;
    let fromOut = 1;
    let shortened = maxMs !== undefined;
    if ((leavingCells.length === 0 && startSheetAlpha <= 0) || duration <= 0) {
      drawing?.draw([]);
      glowDrawing?.draw([]);
      reelArea?.setSymbolWin?.(undefined);
      return;
    }
    const outAt = (at: number) => {
      const share = Math.min(1, Math.max(0, (at - leaveStart) / duration));
      const curve =
        (leavingStyle === "boxes" && leavingKind === "plain") || shortened
          ? 1 - easeOut(share)
          : 1 - smooth(share);
      return fromOut * curve;
    };
    const finish = () => {
      stopLeaving();
      leaveLayout?.();
      leaveLayout = undefined;
      drawing?.draw([]);
      glowDrawing?.draw([]);
      reelArea?.setSymbolWin?.(undefined);
    };
    const drawFading = (at: number) => {
      const out = outAt(at);
      drawFrom(
        leavingCells,
        startSheetAlpha * out,
        at,
        out,
        leavingSizeFactor,
        leavingWinStart,
        (key) => startOpacities.get(key) ?? 0,
        leavingOpening,
        leavingKind,
        leavingStrength,
        leavingStyle,
        true,
        leavingOpen,
        leavingAhead,
      );
    };
    leaveLayout = cells?.onLayout(() => drawFading(timer.now()));
    const stopFrames = timer.eachFrame((at) => {
      if (at - leaveStart >= duration) {
        finish();
      } else {
        drawFading(at);
      }
    });
    leaving = {
      stop: stopFrames,
      shorten: (cap, at) => {
        const remaining = leaveStart + duration - at;
        if (remaining <= 0) {
          finish();
          return;
        }
        const limit = Math.max(0, cap);
        if (remaining <= limit) return;
        if (limit === 0) {
          finish();
          return;
        }
        const currentOut = outAt(at);
        if (currentOut <= 0) {
          finish();
          return;
        }
        fromOut = currentOut;
        leaveStart = at;
        duration = limit;
        shortened = true;
        drawFading(at);
      },
    };
  };

  const clearNow = () => {
    stopLeaving();
    stopSheetTimer();
    stopHoldTimer();
    marking?.stop();
    sound?.stop();
    leaveLayout?.();
    leaveLayout = undefined;
    replayed = false;
    pausedAt = undefined;
    kept = [];
    held = false;
    sheetTarget = 0;
    sheetStart = undefined;
    winStart = undefined;
    quietMarkIndex = 0;
    roundCells = [];
    sheetOpening = undefined;
    cellFades.clear();
    drawing?.draw([]);
    glowDrawing?.draw([]);
    reelArea?.setSymbolWin?.(undefined);
  };

  return {
    ...createRunning(descriptor, () => ({
      triggers: {
        async mark({ positions }) {
          stopLeaving();
          marking?.end();
          replayed = false;
          held = false;
          leaveLayout?.();
          leaveLayout = undefined;
          if (marksNothing()) {
            clearNow();
            return;
          }
          const list = positions as readonly Position[];
          // Validate cells before mutating kept state.
          const grid = cells?.grid.cells;
          if (grid) {
            for (const [reel, row] of list) {
              if (!grid[reel]?.[row]) {
                throw new Error(
                  `There is no cell in row ${row} of reel ${reel}.`,
                );
              }
            }
          }
          const now = timer.now();
          shiftPause(now);
          if (sheetStart === undefined) {
            roundCells = dims ? readRoundCells() : [];
            sheetStart = now;
            winStart = now;
            sheetTarget = targetSheetForRound();
          }
          const previousKept: readonly Position[] = kept.map(
            ({ reel, row }) => [reel, row] as const,
          );
          const hasNewCell =
            previousKept.length > 0 &&
            list.some(
              ([reel, row]) =>
                !previousKept.some(([r, c]) => r === reel && c === row),
            );
          addKept(list, now);
          const lineCount = acceptedLinesInRound();
          const duration = Math.min(time, maxTime / lineCount);
          sheetOpening =
            effectiveStyle() === "boxes" && hasNewCell && duration > 0
              ? {
                  previous: previousKept,
                  start: timer.now(),
                  duration: Math.min(cellFadeMs, duration),
                }
              : undefined;
          quietMarkIndex += 1;
          if (duration > 0) {
            await mark(
              list,
              duration,
              celebrates() ? undefined : quietMarkIndex,
            );
          } else {
            snapCellTargets(earlierOpacity());
            drawFrom(kept, currentSheetOpacity(timer.now()), timer.now());
          }
        },
        hold() {
          stopLeaving();
          marking?.end();
          replayed = false;
          if (marksNothing()) {
            clearNow();
            return;
          }
          held = true;
          shiftPause(timer.now());
          showHeld(false, true);
        },
        clear({ soft, maxMs } = {}) {
          if (soft) {
            marking?.end();
            sound?.stop();
            replayed = false;
            startLeaving(typeof maxMs === "number" ? maxMs : undefined);
            return;
          }
          marking?.end();
          clearNow();
        },
      },
      snap() {
        stopLeaving();
        stopSheetTimer();
        stopHoldTimer();
        marking?.stop();
        sound?.stop();
        sheetOpening = undefined;
        if (replayed) {
          replayed = false;
          showHeld(true, false);
          if (kept.length > 0 && stageSystem.onWalk) {
            wakeHold = stageSystem.onWalk(() => {
              wakeHold?.();
              wakeHold = undefined;
              if (!marking && !leaving && kept.length > 0) {
                showHeld(true, true);
              }
            });
          }
          return;
        }
        clearNow();
      },
    })),
    replay: {
      remember() {
        const previousKept = kept.map((entry) => ({ ...entry }));
        const previousHeld = held;
        const previousSheet = sheetTarget;
        const previousSheetStart = sheetStart;
        const previousWinStart = winStart;
        const previousQuietMarks = quietMarkIndex;
        const previousRoundCells = roundCells;
        const previousCellFades = new Map(
          [...cellFades].map(([k, v]) => [k, { ...v }] as const),
        );
        return () => {
          stopLeaving();
          stopSheetTimer();
          stopHoldTimer();
          marking?.stop();
          replayed = true;
          pausedAt = undefined;
          kept = previousKept.map((entry) => ({ ...entry }));
          held = previousHeld;
          sheetTarget = previousSheet;
          sheetStart = previousSheetStart;
          winStart = previousWinStart;
          quietMarkIndex = previousQuietMarks;
          roundCells = previousRoundCells;
          sheetOpening = undefined;
          cellFades.clear();
          for (const [k, v] of previousCellFades) {
            cellFades.set(k, { ...v });
          }
          showHeld(true, false);
        };
      },
      apply(trigger, data) {
        replayed = true;
        sheetOpening = undefined;
        if (trigger === "clear" || marksNothing()) {
          pausedAt = undefined;
          kept = [];
          held = false;
          sheetTarget = 0;
          sheetStart = undefined;
          winStart = undefined;
          quietMarkIndex = 0;
          roundCells = [];
          cellFades.clear();
          showHeld(true, false);
        } else if (trigger === "mark") {
          held = false;
          sheetTarget = targetSheetForRound();
          sheetStart = undefined;
          const at = winStart ?? timer.now();
          winStart = at;
          pausedAt = at;
          quietMarkIndex += 1;
          if (dims && roundCells.length === 0) roundCells = readRoundCells();
          addKept(data["positions"] as readonly Position[], -Infinity);
          showHeld(true, false);
        } else if (trigger === "hold") {
          held = true;
          sheetTarget = targetSheetForRound();
          sheetStart = undefined;
          const at = winStart ?? timer.now();
          winStart = at;
          pausedAt = at;
          showHeld(true, false);
        }
      },
    },
  };
});

/**
 * Builds dark sheet shapes over `scene`, easing newly opened cells from full
 * darkness to open with two seam-free sheets while `opening` progresses.
 */
function sheetShapes(
  scene: Box,
  grid: readonly (readonly Box[])[],
  positions: readonly Position[],
  sheetAlpha: number,
  opening?: {
    readonly previous: readonly Position[];
    readonly progress: number;
  },
): Shape[] {
  if (sheetAlpha <= 0) return [];
  const firstCell = grid[0]?.[0];
  const corner = firstCell
    ? 2 * Math.min(firstCell.width, firstCell.height) * 0.05
    : 0;
  if (!opening || opening.progress >= 1 || opening.previous.length === 0) {
    return [
      {
        shape: "rectangle",
        ...scene,
        fill: "#000000",
        opacity: sheetAlpha,
        openings: mergedOpenings(grid, positions, corner),
      },
    ];
  }
  const p = Math.max(0, opening.progress);
  const b = sheetAlpha * (1 - p);
  const a = b >= 1 ? 0 : 1 - (1 - sheetAlpha) / (1 - b);
  const result: Shape[] = [];
  if (a > 0) {
    result.push({
      shape: "rectangle",
      ...scene,
      fill: "#000000",
      opacity: a,
      openings: mergedOpenings(grid, positions, corner),
    });
  }
  if (b > 0) {
    result.push({
      shape: "rectangle",
      ...scene,
      fill: "#000000",
      opacity: b,
      openings: mergedOpenings(grid, opening.previous, corner),
    });
  }
  return result;
}
