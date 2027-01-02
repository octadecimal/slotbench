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
const quietMaxMs = 1200;
const cellFadeMs = 160;
const sheetFadeMs = 350;
const boxLeaveMs = boxRules.leaveMs;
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
/** With `dim`, how far a winner breathes around the size that it holds. */
const winnerBreath = 0.008;
const winnerBreathMs = 900;
/** With `dim`, how much of its own picture is added to a winner as light. */
const winnerLight = 0.22;
/** How far past its size a winner comes before it settles there. */
const overshoot = 1.7;
/** The most of its growth that a winner reaches on the way. */
const overshootPeak = 1.1;
/** Two sounds never start closer than this. */
const soundGapMs = 55;

const easeInOut = (u: number) =>
  u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
const easeOut = (u: number) => 1 - (1 - u) * (1 - u);
const smooth = (u: number) => u * u * (3 - 2 * u);
const within = (u: number) => Math.min(1, Math.max(0, u));
const settling = (u: number) => 1 - Math.pow(1 - within(u), 3);
const overshooting = (u: number) => {
  const past = within(u) - 1;
  return 1 + (overshoot + 1) * past ** 3 + overshoot * past ** 2;
};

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
  const togetherMs = (settings["togetherMs"] as number | undefined) ?? 900;
  const oneMs = (settings["oneMs"] as number | undefined) ?? 1250;
  const mediumLimit = settings["mediumLimit"] as number;
  const bigLimit = settings["bigLimit"] as number;
  const configuredStrength = settings["strength"] as number;
  const style = (settings["style"] as WinStyle | undefined) ?? "symbols";
  const kind = (settings["kind"] as BoxKind | undefined) ?? "gilded";
  const color = (settings["color"] as string | undefined) ?? defaultBoxColor;
  const quiet =
    (settings["quiet"] as "auto" | "box" | "amount" | undefined) ?? "auto";

  const dim = (settings["dim"] as number | undefined) ?? 0.45;
  const dimColor = (settings["dimColor"] as string | undefined) ?? "#000000";
  const grow = (settings["grow"] as number | undefined) ?? 0.13;
  const easeMs = (settings["easeMs"] as number | undefined) ?? 180;
  /** Only what grows breathes, so that no winner gets smaller than it is at rest. */
  const breath = Math.min(winnerBreath, grow);
  if (dim > 0 && (dim < 0.2 || dim > 0.7)) {
    throw new Error(`The setting dim must be from 0.2 to 0.7, and is ${dim}.`);
  }
  if (!/^#[0-9a-f]{6}$/i.test(dimColor)) {
    throw new Error(
      `The setting dimColor must be a color as #rrggbb, and is "${dimColor}".`,
    );
  }
  /** Whether losing symbols are darkened themselves, in place of a sheet over the reels. */
  const dims = style === "symbols" && dim > 0;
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
        /** Hears that it is over, however it ended. */
        readonly done: (() => void) | undefined;
      }
    | undefined;
  /** Each win that is marked, for the lines that follow all of them together. */
  let wins: (readonly Position[])[] = [];
  /** That `mark` has held these marks for their time already, as boxes do. */
  let waited = false;
  let soundAt = -Infinity;
  let kept: KeptCell[] = [];
  let held = false;
  let replayed = false;
  let leaveLayout: (() => void) | undefined;

  const strength = () => (stageSystem.reducedMotion ? 0 : configuredStrength);
  let sheetStart: number | undefined;
  let winStart: number | undefined;
  let pausedAt: number | undefined;
  let sheetTarget = 0;
  type CellFade = { from: number; to: number; start: number; duration: number };
  const cellFades = new Map<string, CellFade>();

  /** What a kept cell fades with: its whole reel when that is open, else itself. */
  const fadeKey = ({ reel, row, open }: Omit<KeptCell, "startedAt">) =>
    open ? `${reel}` : `${reel},${row}`;

  const cellOpacityAt = (key: string, at: number): number => {
    const fade = cellFades.get(key);
    if (!fade) return 0;
    if (fade.duration <= 0) return fade.to;
    const share = Math.min(1, Math.max(0, (at - fade.start) / fade.duration));
    const eased = dims ? settling(share) : easeOut(share);
    return fade.from + (fade.to - fade.from) * eased;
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
    for (const entry of kept) {
      const key = fadeKey(entry);
      const isActive = activeSet.has(key);
      const to = isActive ? activeTarget : otherTarget;
      const existing = cellFades.get(key);
      if (existing && existing.to === to) continue;
      // Only a brand-new box uses the arrival time; an existing box always eases over cellFadeMs.
      // In symbols style, a brand-new cell's 260 ms light-up is driven by startedAt, not cellFades.
      if (!existing && isActive && effectiveStyle() === "symbols") {
        cellFades.set(key, { from: to, to, start: at, duration: passMs });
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
  /** The winning lines that the next count records, from the round's place on; 0 outside one. */
  const linesOfStep = (): number => {
    const events = model.read("round.events");
    if (!Array.isArray(events)) return 0;
    const cursor = Number(model.read("round.cursor") ?? 0);
    for (let i = Math.max(0, cursor); i < events.length; i++) {
      const { payload } = events[i] as {
        readonly payload?: {
          readonly kind?: string;
          readonly candidates?: readonly { readonly disposition?: string }[];
        };
      };
      if (payload?.kind === "win-rules-evaluated") {
        const accepted = payload.candidates?.filter(
          (candidate) => candidate.disposition === "accepted",
        );
        return Math.max(1, accepted?.length ?? 0);
      }
    }
    return 0;
  };

  /**
   * The one place where `mark` waits, before the amount, line by line, and `lines` then does
   * nothing: plain boxes, where nothing is celebrated, and a single line of boxes. Both keep
   * the times they had before the lines got an order of their own. Every other win returns at
   * once: the amount counts while it is shown.
   */
  const marksWait = (lineCount: number) =>
    lineCount > 0 && (!celebrates() || (style === "boxes" && lineCount === 1));

  /** Brings one line's boxes and holds them for its share of the time. */
  const markAndWait = (
    positions: readonly Position[],
    lineCount: number,
  ): Promise<void> | undefined => {
    waited = true;
    // The plain lines never take more than 1,200 ms together.
    const most = celebrates() ? maxTime : Math.min(maxTime, quietMaxMs);
    const duration = Math.min(time, most / lineCount);
    stopHoldTimer();
    const start = timer.now();
    setCellTargets(
      positions,
      1,
      earlierOpacity(),
      start,
      Math.min(cellFadeMs, duration * fadeShare),
      passMs,
    );
    const drawNow = () => {
      const at = timer.now();
      drawFrom(kept, currentSheetOpacity(at), at);
    };
    drawNow();
    // Where nothing is celebrated, the lines are counted from the first, not from each call.
    const end =
      !celebrates() && winStart !== undefined
        ? winStart + wins.length * duration
        : start + duration;
    if (duration <= 0) {
      showHeld(false, true);
      return undefined;
    }
    const leave = cells?.onLayout(drawNow);
    return new Promise<void>((resolve) => {
      const stop = () => {
        leave?.();
        stopFrames();
        marking = undefined;
      };
      const finish = () => {
        stop();
        showHeld(false, true);
        resolve();
      };
      // Only while something changes, as a plain box comes and then stands.
      const changing = (at: number) =>
        anyCellFading(at) ||
        effectiveKind() !== "plain" ||
        (sheetTarget > 0 &&
          sheetStart !== undefined &&
          at - sheetStart < sheetFadeMs);
      let settled = !changing(start);
      const stopFrames = timer.eachFrame((at) => {
        if (at >= end) {
          finish();
          return;
        }
        if (settled) return;
        drawNow();
        settled = !changing(at);
      });
      marking = { stop, end: finish };
    });
  };

  const isZeroMultiple = () => {
    const parsed = parseMultiple(model.read("settled.winMultiple"));
    return parsed !== undefined && parsed.numerator <= 0n;
  };

  const symbolsFall = (): boolean => {
    const events = model.read("round.events") as
      | readonly {
          readonly payload?: { readonly operation?: string };
        }[]
      | undefined;
    return (
      events?.some((event) => event.payload?.operation === "cascade") ?? false
    );
  };

  /**
   * A round that pays nothing marks no cell, and one that shows only the amount none that
   * pays at most its bet. Such a round is played as a loss is, so nothing has to be waited
   * for or taken away.
   */
  const marksNothing = () =>
    isZeroMultiple() ||
    (!celebrates() &&
      (quiet === "amount" || (quiet === "auto" && !symbolsFall())));

  const effectiveStyle = (): WinStyle =>
    style === "symbols" && celebrates() ? "symbols" : "boxes";
  const effectiveKind = (): BoxKind => (celebrates() ? kind : "plain");

  /**
   * How strong the winners of the other lines stay while one is shown. With `dim` they are
   * as any losing symbol. A round that may celebrate nothing dims none.
   */
  const earlierOpacity = (): number => {
    if (dims && effectiveStyle() === "symbols") return 0;
    return celebrates() || model.read("settled.aboveBet") === true
      ? dimOpacity
      : 1;
  };

  const chime = () => {
    const now = timer.now();
    if (now - soundAt < soundGapMs) return;
    soundAt = now;
    sound?.play();
  };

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

  const currentSheetOpacity = (
    at: number,
    activeStyle: WinStyle = effectiveStyle(),
  ): number => {
    if (sheetTarget <= 0) return 0;
    if (sheetStart === undefined) return sheetTarget;
    const fadeDuration =
      activeStyle === "symbols" ? sheetMsOfSymbols : sheetFadeMs;
    const share = Math.min(1, Math.max(0, (at - sheetStart) / fadeDuration));
    const eased =
      dims && activeStyle === "symbols" ? settling(share) : easeInOut(share);
    return sheetTarget * eased;
  };

  type SheetCache = {
    readonly scene: Box;
    readonly grid: readonly (readonly Box[])[];
    readonly positions: readonly Position[];
    readonly alpha: number;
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
  const drawFrom = (
    positions: readonly KeptCell[],
    sheetAlpha: number,
    at: number,
    out = 1,
    sizeFactor = sizeFactorForRound(),
    roundWinStart = winStart ?? at,
    opacityFor = (key: string) => cellOpacityAt(key, at),
    activeKind: BoxKind = effectiveKind(),
    activeStrength = strength(),
    activeStyle: WinStyle = effectiveStyle(),
    trackRoll = false,
    openReels: readonly number[] = reelArea?.openReels?.() ?? [],
  ) => {
    if (activeStyle === "symbols") {
      drawing?.draw([]);
      glowDrawing?.draw([]);
      const sheetProgress = Math.min(1, sheetAlpha / sheetTargetOfSymbols);
      const nonWinnerScale = dims
        ? 1
        : 1 - symbolNonWinnerShrink * activeStrength * sheetProgress;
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
        // With `dim` all winners come as one, from when they are first shown. One that
        // is drawn without its coming has arrived already.
        const since =
          at - roundWinStart + (startedAt === -Infinity ? easeMs : 0);
        const lightProgress = dims
          ? settling(since / easeMs)
          : easeOut(
              startedAt === -Infinity ? 1 : within((at - startedAt) / lightMs),
            );
        const level = lightProgress * lineDim;
        // With `dim` a winner is never darkened because its light has not come yet.
        const brightness = 1 - sheetAlpha * (1 - (dims ? lineDim : level));
        const glowOpacity = within(
          symbolGlowMax *
            level *
            out *
            (1 + symbolPulseGain * activeStrength * pulse),
        );
        const size =
          since < easeMs
            ? grow * overshooting(since / easeMs)
            : grow +
              breath *
                Math.sin(((since - easeMs) / winnerBreathMs) * Math.PI * 2);
        const scale =
          activeStrength === 0
            ? 1
            : dims
              ? 1 + activeStrength * size * lineDim * out
              : 1 +
                symbolWinnerGrow *
                  activeStrength *
                  level *
                  out *
                  (1 + 0.25 * pulse);
        const light = dims ? winnerLight * level * out : 0;
        winners.push({
          reel,
          row,
          brightness,
          glowOpacity,
          ...(scale !== 1 && { scale }),
          ...(light > 0 && { light }),
        });
      }
      if (sheetAlpha <= 0.001 && winners.every((w) => w.glowOpacity <= 0.001)) {
        reelArea?.setSymbolWin?.(undefined);
      } else {
        reelArea?.setSymbolWin?.({
          sheetOpacity: dims ? 0 : sheetAlpha,
          ...(dims && { othersBrightness: 1 - sheetAlpha }),
          ...(dims && dimColor !== "#000000" && { dimColor }),
          ...(dims &&
            activeStrength > 0 && {
              fullScale:
                1 +
                activeStrength * Math.max(grow * overshootPeak, grow + breath),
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
      if (
        !cachedSheet ||
        cachedSheet.alpha !== sheetAlpha ||
        !sameBox(cachedSheet.scene, scene) ||
        !samePositions(cachedSheet.positions, posList) ||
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
          shapes: sheetShapes(snapshotScene, snapshotGrid, posList, sheetAlpha),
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
    const was = leaving;
    leaving = undefined;
    was?.stop();
    was?.done?.();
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
        (sheetTarget > 0 &&
          sheetStart !== undefined &&
          at - sheetStart < sheetFadeMs) ||
        (activeKind !== "plain" &&
          strength() === 0 &&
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
    else {
      // A box that is new comes softly, and so does one that was dimmed.
      setCellTargets(
        kept.map(({ reel, row }) => [reel, row] as const),
        1,
        1,
        now,
        dims ? passMs : Math.min(cellFadeMs, time * fadeShare),
      );
    }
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

  /**
   * Keeps all wins in view until they were shown long enough, then each by itself, and
   * takes them away. A round that may celebrate nothing shows no line by itself.
   */
  const lines = (): Promise<void> => {
    if (marksNothing() || kept.length === 0) return Promise.resolve();
    marking?.end();
    const now = timer.now();
    shiftPause(now);
    // After a replay `mark` has not waited here, and such a round still shows no line.
    if (waited || !celebrates()) return Promise.resolve();
    // A replay left a listener that draws its still picture.
    leaveLayout?.();
    leaveLayout = undefined;
    const parts = wins.length > 1 ? [...wins] : [];
    const leaveTime =
      dims && effectiveStyle() === "symbols" ? easeMs : boxLeaveMs;
    // The plain boxes of a round that may celebrate nothing stand for 600 ms, or for twice
    // that where there are several, and leave only when the round is over.
    const from = Math.max(
      now,
      (winStart ?? now) + (parts.length > 0 ? togetherMs : oneMs - leaveTime),
    );
    const slot = parts.length > 0 ? Math.min(time, maxTime / parts.length) : 0;
    const end = from + slot * parts.length;
    return new Promise<void>((resolve) => {
      stopHoldTimer();
      // A turn between two frames draws again. Its own, so that stopping takes no later one.
      const leave = cells?.onLayout(() => {
        const at = timer.now();
        drawFrom(kept, currentSheetOpacity(at), at);
      });
      let shown = -1;
      const stopFrames = timer.eachFrame((at) => {
        if (at >= end) {
          stop();
          // Boxes leave when the round is over.
          if (style === "boxes") {
            showHeld(false, true);
            resolve();
          } else {
            startLeaving(undefined, resolve, true);
          }
          return;
        }
        const index =
          at >= from && slot > 0 ? Math.floor((at - from) / slot) : -1;
        const line = parts[index];
        if (line && index !== shown) {
          shown = index;
          setCellTargets(line, 1, earlierOpacity(), at);
          if (celebrates()) chime();
        }
        drawFrom(kept, currentSheetOpacity(at), at);
      });
      const stop = () => {
        leave?.();
        stopFrames();
        marking = undefined;
      };
      marking = {
        stop,
        end: () => {
          stop();
          showHeld(false, true);
          resolve();
        },
      };
    });
  };

  /** `ending` is the end of a win's own time, as against something that takes it away. */
  const startLeaving = (maxMs?: number, done?: () => void, ending = false) => {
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
    // A fast reel may have left before the sheet has faded, which keeps its shape.
    const leavingOpen = [...(reelArea?.openReels?.() ?? [])];
    const startOpacities = new Map(
      leavingCells.map((entry) => {
        const key = fadeKey(entry);
        return [key, cellOpacityAt(key, start)] as const;
      }),
    );
    kept = [];
    wins = [];
    waited = false;
    held = false;
    sheetTarget = 0;
    sheetStart = undefined;
    winStart = undefined;
    cellFades.clear();
    const eased = dims && leavingStyle === "symbols";
    const leaveMs = eased ? easeMs : boxLeaveMs;
    let leaveStart = start;
    let duration =
      maxMs !== undefined ? Math.min(leaveMs, Math.max(0, maxMs)) : leaveMs;
    let fromOut = 1;
    let shortened = maxMs !== undefined;
    if ((leavingCells.length === 0 && startSheetAlpha <= 0) || duration <= 0) {
      drawing?.draw([]);
      glowDrawing?.draw([]);
      reelArea?.setSymbolWin?.(undefined);
      done?.();
      return;
    }
    const outAt = (at: number) => {
      const share = Math.min(1, Math.max(0, (at - leaveStart) / duration));
      const curve = eased
        ? ending && !shortened
          ? // A win whose time is up holds on and then goes, as it came.
            1 - share ** 3
          : 1 - settling(share)
        : (leavingStyle === "boxes" && leavingKind === "plain") || shortened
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
        // With `dim` what is taken away goes back from where it was, and breathes no
        // further.
        eased && !ending ? start : at,
        out,
        leavingSizeFactor,
        leavingWinStart,
        (key) => startOpacities.get(key) ?? 0,
        leavingKind,
        leavingStrength,
        leavingStyle,
        true,
        leavingOpen,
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
      done,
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
    // Dimmed symbols are shown as they are now, until the next frame. Boxes wait for it.
    if (dims && effectiveStyle() === "symbols") drawFading(start);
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
    wins = [];
    waited = false;
    held = false;
    sheetTarget = 0;
    sheetStart = undefined;
    winStart = undefined;
    cellFades.clear();
    drawing?.draw([]);
    glowDrawing?.draw([]);
    reelArea?.setSymbolWin?.(undefined);
  };

  return {
    ...createRunning(descriptor, () => ({
      triggers: {
        mark({ positions }) {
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
            sheetStart = now;
            winStart = now;
            sheetTarget = targetSheetForRound();
          }
          addKept(list, now);
          wins.push(list);
          held = true;
          // Wins that are marked together sound once.
          if (celebrates()) chime();
          const lineCount = linesOfStep();
          if (marksWait(lineCount)) return markAndWait(list, lineCount);
          showHeld(false, true);
          return undefined;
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
        lines,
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
        const previousWins = [...wins];
        const previousWaited = waited;
        const previousHeld = held;
        const previousSheet = sheetTarget;
        const previousSheetStart = sheetStart;
        const previousWinStart = winStart;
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
          wins = [...previousWins];
          waited = previousWaited;
          held = previousHeld;
          sheetTarget = previousSheet;
          sheetStart = previousSheetStart;
          winStart = previousWinStart;
          cellFades.clear();
          for (const [k, v] of previousCellFades) {
            cellFades.set(k, { ...v });
          }
          showHeld(true, false);
        };
      },
      apply(trigger, data) {
        replayed = true;
        // Where the lines were shown, the symbols' marks have left since. Boxes stay until the
        // round is over, so for them this changes nothing.
        const left = trigger === "lines" && effectiveStyle() !== "boxes";
        if (trigger === "clear" || left || marksNothing()) {
          pausedAt = undefined;
          kept = [];
          wins = [];
          waited = false;
          held = false;
          sheetTarget = 0;
          sheetStart = undefined;
          winStart = undefined;
          cellFades.clear();
          showHeld(true, false);
        } else if (trigger === "mark") {
          held = false;
          sheetTarget = targetSheetForRound();
          sheetStart = undefined;
          const at = winStart ?? timer.now();
          winStart = at;
          pausedAt = at;
          const list = data["positions"] as readonly Position[];
          addKept(list, -Infinity);
          wins.push(list);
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

/** A dark sheet over `scene`, open where the winners are. */
function sheetShapes(
  scene: Box,
  grid: readonly (readonly Box[])[],
  positions: readonly Position[],
  sheetAlpha: number,
): Shape[] {
  if (sheetAlpha <= 0) return [];
  const firstCell = grid[0]?.[0];
  const corner = firstCell
    ? 2 * Math.min(firstCell.width, firstCell.height) * 0.05
    : 0;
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
