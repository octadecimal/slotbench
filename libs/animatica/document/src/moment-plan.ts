import {
  clipEnd,
  clipSubject,
  problems as motionProblems,
  scenePictures,
  targetKey,
  type Clip,
  type MotionDocument,
  type MotionProblem,
  type Place,
  type ReelPosition,
  type Sequence,
} from "@slotbench/motion";
import { drawScene, type BuiltScene } from "@slotbench/scene";

export type PreviewMoment = "idle" | "spin" | "land" | "win" | "big win";

export const PREVIEW_MOMENTS: readonly PreviewMoment[] = [
  "idle",
  "spin",
  "land",
  "win",
  "big win",
];

/** Sample timing for preview moments (in milliseconds). */
export const MOMENT_TIMING = {
  spin: {
    firstStopMs: 1100,
    stopStaggerMs: 280,
  },
  land: {
    staggerMs: 160,
  },
  win: {
    symbolStaggerMs: 120,
    placeEffectOffsetMs: 100,
    otherStartMs: 300,
    minDurationMs: 1500,
  },
  endTailMs: 300,
} as const;

/** Single check for whether a clip name is an idle clip. */
export function isIdleClipName(name: string): boolean {
  return name.trim() === "idle";
}

/** Normalize a clip name for moment matching: lowercase, `-` and `_` as spaces, trailing number removed. */
export function normalizeMomentClipName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s*\d+$/, "")
    .trim();
}

export type MomentTarget =
  | { readonly kind: "scene" }
  | { readonly kind: "element"; readonly id: string; readonly name: string }
  | { readonly kind: "symbol"; readonly id: string; readonly name: string };

export interface MomentPlayEntry {
  readonly target: MomentTarget;
  readonly clip: Clip;
  readonly startMs: number;
  readonly lengthMs: number;
  readonly place?: ReelPosition;
  readonly gamePickedPlace: boolean;
}

export interface MomentPlayInterval {
  readonly startMs: number;
  readonly endMs: number;
}

export interface MomentPlayRow {
  readonly key: string;
  readonly target: MomentTarget;
  readonly clip: Clip;
  readonly startMs: number;
  readonly endMs: number;
  readonly intervals: readonly MomentPlayInterval[];
  readonly count: number;
  readonly gamePickedPlace: boolean;
}

export interface MomentCellQuery {
  readonly column: number;
  readonly row: number;
  readonly symbolId: string;
}

export type MomentCellMode =
  | { readonly kind: "turning" }
  | {
      readonly kind: "playing";
      readonly clipId: string;
      readonly clipName: string;
      readonly startedAtMs: number;
    }
  | { readonly kind: "resting" }
  | { readonly kind: "idle" };

export interface MomentCellState {
  readonly symbolId: string;
  readonly mode: MomentCellMode;
  readonly dimmed: boolean;
  readonly framed: boolean;
}

export interface MomentMissingEntry {
  readonly key: string;
  readonly target: MomentTarget;
  readonly clipName: string;
  readonly isSequenceCreate: boolean;
}

export interface MomentPlan {
  readonly moment: PreviewMoment;
  readonly hasReels: boolean;
  readonly reelCount: number;
  readonly rowCount: number;
  readonly reelStopMs: readonly number[];
  readonly winningSymbolId: string | undefined;
  readonly winningPlaces: readonly ReelPosition[];
  readonly plays: readonly MomentPlayEntry[];
  readonly playRows: readonly MomentPlayRow[];
  readonly missing: readonly MomentMissingEntry[];
  readonly sequence: Sequence | undefined;
  readonly durationMs: number | undefined;
  readonly usesGamePickedPlace: boolean;
}

export interface MomentPlanOptions {
  readonly playableClipIds?: ReadonlySet<string>;
  readonly resolveTargetName?: (key: string, rawName: string) => string;
}

const RIG_BREAKING_CODES = new Set<MotionProblem["code"]>([
  "duplicate-rig",
  "duplicate-bone",
  "missing-parent",
  "bone-cycle",
  "duplicate-part",
  "mesh-index",
  "weight-sum",
  "missing-weight-bone",
  "duplicate-weight-bone",
  "missing-element",
  "missing-symbol",
]);

function sceneForDrawing(scene: BuiltScene): BuiltScene {
  if (scene.animation?.motion !== "not-known") {
    return scene;
  }
  const copy: BuiltScene = { ...scene };
  delete copy.animation;
  return copy;
}

function blockPlace(
  clip: Exclude<Clip, Sequence>,
  place?: Place,
): Place | undefined {
  if (clip.kind !== "movement") return place ?? clip.place;
  if (clip.target.kind === "element") {
    return { kind: "element", id: clip.target.id };
  }
  return place?.kind === "reel" || place?.kind === "game" ? place : undefined;
}

function collectPlayableClipIds(
  scene: BuiltScene,
  motion: MotionDocument,
  layout: "landscape" | "portrait",
): Set<string> {
  const checkedProblems = motionProblems(scene, {
    document: motion,
    checksum: "0".repeat(64),
  });
  const brokenClipIds = new Set<string>();
  const brokenRigTargets = new Set<string>();
  const shownPictures = scenePictures(sceneForDrawing(scene), layout);

  for (const problem of checkedProblems) {
    if (
      problem.source === "motion" &&
      problem.path[0] === "clips" &&
      typeof problem.path[1] === "number"
    ) {
      const clip = motion.clips[problem.path[1]];
      if (clip) brokenClipIds.add(clip.id);
    } else if (
      problem.source === "motion" &&
      problem.path[0] === "rigs" &&
      typeof problem.path[1] === "number" &&
      RIG_BREAKING_CODES.has(problem.code)
    ) {
      const rig = motion.rigs[problem.path[1]];
      if (!rig) continue;
      const key = targetKey(rig.target);
      const shown = shownPictures.get(key);
      if (shown === undefined || rig.variant.id === shown) {
        brokenRigTargets.add(key);
      }
    }
  }

  const rigTargets = new Set<string>();
  for (const rig of motion.rigs) {
    const key = targetKey(rig.target);
    const shown = shownPictures.get(key);
    if (shown === undefined || rig.variant.id === shown) {
      rigTargets.add(key);
    }
  }

  const playable = new Set<string>();
  for (const clip of motion.clips) {
    if (brokenClipIds.has(clip.id)) continue;
    if (clipEnd(clip) <= 0) continue;
    if (clip.kind === "movement") {
      const key = targetKey(clip.target);
      if (brokenRigTargets.has(key)) continue;
      if (shownPictures.has(key) && !rigTargets.has(key)) continue;
    }
    playable.add(clip.id);
  }
  return playable;
}

function targetIdKey(target: MomentTarget): string {
  return target.kind === "scene" ? "scene" : `${target.kind}:${target.id}`;
}

const WIN_EFFECT_FIRST_WORDS = new Set(["win", "wins", "sparkle", "sparkles"]);

function isWinEffectName(name: string): boolean {
  const norm = normalizeMomentClipName(name);
  const firstWord = norm.split(" ")[0] ?? "";
  return WIN_EFFECT_FIRST_WORDS.has(firstWord);
}

function findMatchingClip(
  clips: readonly Clip[],
  predicate: (clip: Clip) => boolean,
): Clip | undefined {
  return clips.find(predicate);
}

function buildPlayRows(plays: readonly MomentPlayEntry[]): MomentPlayRow[] {
  const byKey = new Map<
    string,
    {
      target: MomentTarget;
      clip: Clip;
      startMs: number;
      endMs: number;
      intervals: MomentPlayInterval[];
      count: number;
      gamePickedPlace: boolean;
    }
  >();

  for (const entry of plays) {
    const key = `${targetIdKey(entry.target)}:${entry.clip.id}`;
    const entryEnd = entry.startMs + entry.lengthMs;
    const existing = byKey.get(key);
    if (existing) {
      existing.startMs = Math.min(existing.startMs, entry.startMs);
      existing.endMs = Math.max(existing.endMs, entryEnd);
      existing.intervals.push({ startMs: entry.startMs, endMs: entryEnd });
      existing.count += 1;
      existing.gamePickedPlace =
        existing.gamePickedPlace || entry.gamePickedPlace;
    } else {
      byKey.set(key, {
        target: entry.target,
        clip: entry.clip,
        startMs: entry.startMs,
        endMs: entryEnd,
        intervals: [{ startMs: entry.startMs, endMs: entryEnd }],
        count: 1,
        gamePickedPlace: entry.gamePickedPlace,
      });
    }
  }

  return [...byKey.entries()]
    .map(([key, row]) => ({ key, ...row }))
    .sort((a, b) => a.startMs - b.startMs);
}

/** Whether a row in Plays should be highlighted at the given moment time. */
export function momentRowIsLit(
  row: MomentPlayRow,
  elapsedMs: number,
  isIdle: boolean,
  done: boolean,
  playing: boolean,
): boolean {
  if (done) return false;
  if (isIdle) return playing;
  return row.intervals.some(
    (iv) => elapsedMs >= iv.startMs && elapsedMs < iv.endMs,
  );
}

/**
 * Single pure answer for what stands in one reel cell at a moment time:
 * which symbol is shown, whether it is turning, playing a clip, resting
 * (winning place holding the winner), or free for its idle clip, and
 * whether it is dimmed or framed.
 */
export function momentCellState(
  plan: MomentPlan,
  elapsedMs: number,
  cell: MomentCellQuery,
  done = false,
): MomentCellState {
  const isWinMoment = plan.moment === "win" || plan.moment === "big win";
  const isWinningPlace =
    isWinMoment &&
    plan.winningPlaces.some(
      (p) => p.column === cell.column && p.row === cell.row,
    );

  if (done || plan.moment === "idle") {
    return {
      symbolId: cell.symbolId,
      mode: { kind: "idle" },
      dimmed: false,
      framed: false,
    };
  }

  const symbolId =
    isWinningPlace && plan.winningSymbolId !== undefined
      ? plan.winningSymbolId
      : cell.symbolId;
  const dimmed =
    isWinMoment && plan.winningPlaces.length > 0 && !isWinningPlace;
  const framed = isWinningPlace;

  if (plan.moment === "spin") {
    const stopMs = plan.reelStopMs[cell.column] ?? 0;
    if (elapsedMs < stopMs) {
      return {
        symbolId: cell.symbolId,
        mode: { kind: "turning" },
        dimmed: false,
        framed: false,
      };
    }
  }

  for (const entry of plan.plays) {
    if (
      entry.clip.kind === "movement" &&
      entry.place !== undefined &&
      entry.place.column === cell.column &&
      entry.place.row === cell.row &&
      elapsedMs >= entry.startMs &&
      elapsedMs < entry.startMs + entry.lengthMs
    ) {
      return {
        symbolId: entry.target.kind === "symbol" ? entry.target.id : symbolId,
        mode: {
          kind: "playing",
          clipId: entry.clip.id,
          clipName: entry.clip.name,
          startedAtMs: entry.startMs,
        },
        dimmed,
        framed,
      };
    }
  }

  if (isWinningPlace) {
    return {
      symbolId,
      mode: { kind: "resting" },
      dimmed,
      framed,
    };
  }

  return {
    symbolId,
    mode: { kind: "idle" },
    dimmed,
    framed,
  };
}

/**
 * Single pure answer for whether an idle clip may run at this moment time.
 * Reel cells delegate directly to `momentCellState`; elements yield only to
 * movement clips of the same element; scene idles yield only to that exact clip.
 */
export function momentIdleAllowed(
  plan: MomentPlan,
  elapsedMs: number,
  subject:
    | { readonly kind: "scene" }
    | { readonly kind: "element"; readonly id: string }
    | {
        readonly kind: "symbol";
        readonly id: string;
        readonly position: ReelPosition;
      },
  clipId: string,
  cellSymbolId?: string,
  done = false,
): boolean {
  if (done || plan.moment === "idle") return true;
  if (subject.kind === "symbol") {
    const state = momentCellState(
      plan,
      elapsedMs,
      {
        column: subject.position.column,
        row: subject.position.row,
        symbolId: cellSymbolId ?? subject.id,
      },
      done,
    );
    return state.mode.kind === "idle";
  }
  if (subject.kind === "element") {
    return !plan.plays.some(
      (entry) =>
        entry.target.kind === "element" &&
        entry.target.id === subject.id &&
        entry.clip.kind === "movement" &&
        elapsedMs >= entry.startMs &&
        elapsedMs < entry.startMs + entry.lengthMs,
    );
  }
  return !plan.plays.some(
    (entry) =>
      entry.clip.id === clipId &&
      elapsedMs >= entry.startMs &&
      elapsedMs < entry.startMs + entry.lengthMs,
  );
}

export function momentPlan(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  layout: "landscape" | "portrait",
  moment: PreviewMoment,
  options?: MomentPlanOptions,
): MomentPlan {
  const drawable = sceneForDrawing(scene);
  const drawn = drawScene(drawable, 0, { layout, lighting: false });

  // Identify shown elements (excluding reels and groups).
  const drawnElementIds = new Set<string>();
  for (const sprite of drawn.sprites) {
    if (
      sprite.kind === "reels" ||
      sprite.kind === "symbolShadow" ||
      sprite.kind === "lightEffect"
    ) {
      continue;
    }
    if (sprite.kind === "artwork") {
      const owner = scene.hierarchy.elements.find(
        (e) => e.kind === "prop" && e.children.includes(sprite.elementId),
      );
      if (owner) drawnElementIds.add(owner.id);
    } else if (sprite.kind !== "shadow" && sprite.kind !== "glow") {
      drawnElementIds.add(sprite.elementId);
    }
  }

  const shownElements = scene.hierarchy.elements.filter(
    (e) =>
      e.kind !== "reels" && e.kind !== "group" && drawnElementIds.has(e.id),
  );
  const elementById = new Map(shownElements.map((e) => [e.id, e]));

  // Identify reels and shown symbols.
  const reelsElement = scene.hierarchy.elements.find((e) => e.kind === "reels");
  const reelsVisible = reelsElement
    ? (drawn.nodes.get(reelsElement.id)?.visible ?? false)
    : false;
  const hasReels =
    reelsVisible &&
    drawn.cells.length > 0 &&
    scene.grid.columns > 0 &&
    scene.grid.rows > 0;

  const reelCount = hasReels ? scene.grid.columns : 0;
  const rowCount = hasReels ? scene.grid.rows : 0;
  const reelStopMs: number[] = [];
  if (hasReels) {
    for (let c = 0; c < reelCount; c++) {
      reelStopMs.push(
        MOMENT_TIMING.spin.firstStopMs + c * MOMENT_TIMING.spin.stopStaggerMs,
      );
    }
  }

  const symbolCounts = new Map<string, number>();
  if (hasReels) {
    for (const cell of drawn.cells) {
      symbolCounts.set(cell.symbol, (symbolCounts.get(cell.symbol) ?? 0) + 1);
    }
  }
  const allSymbols = scene.symbols ?? [];
  const shownSymbols = allSymbols.filter(
    (sym) => (symbolCounts.get(sym.id) ?? 0) > 0,
  );
  const symbolById = new Map(allSymbols.map((s) => [s.id, s]));

  // Index playable clips by subject.
  const playableIds = motion
    ? (options?.playableClipIds ??
      collectPlayableClipIds(scene, motion, layout))
    : new Set<string>();

  const allClips = motion?.clips ?? [];
  const playableClips = allClips.filter(
    (c) => playableIds.has(c.id) && clipEnd(c) > 0,
  );

  const playableBySubject = new Map<string, Clip[]>();
  const allBySubject = new Map<string, Clip[]>();
  for (const clip of allClips) {
    const subj = clipSubject(clip);
    const key = subj.kind === "scene" ? "scene" : targetKey(subj);
    const allList = allBySubject.get(key);
    if (allList) allList.push(clip);
    else allBySubject.set(key, [clip]);

    if (playableIds.has(clip.id) && clipEnd(clip) > 0) {
      const pList = playableBySubject.get(key);
      if (pList) pList.push(clip);
      else playableBySubject.set(key, [clip]);
    }
  }
  const playableById = new Map(playableClips.map((c) => [c.id, c]));

  // Determine winning places and winning symbol.
  const middleRow = hasReels ? Math.floor((rowCount - 1) / 2) : 0;
  const winColumns = hasReels ? Math.min(3, reelCount) : 0;
  const winningPlaces: ReelPosition[] = [];
  for (let c = 0; c < winColumns; c++) {
    winningPlaces.push({ column: c, row: middleRow });
  }

  let winningSymbolId: string | undefined;
  if (hasReels) {
    let bestId: string | undefined;
    let bestCount = -1;
    for (const sym of shownSymbols) {
      const symClips = playableBySubject.get(`symbol:${sym.id}`) ?? [];
      const hasWin = symClips.some(
        (c) => normalizeMomentClipName(c.name) === "win",
      );
      if (!hasWin) continue;
      const count = symbolCounts.get(sym.id) ?? 0;
      if (count > bestCount) {
        bestCount = count;
        bestId = sym.id;
      }
    }
    if (bestId !== undefined) {
      winningSymbolId = bestId;
    } else {
      const middleFirst = drawn.cells.find(
        (c) => c.column === 0 && c.row === middleRow,
      );
      winningSymbolId =
        middleFirst?.symbol ?? drawn.cells[0]?.symbol ?? shownSymbols[0]?.id;
    }
  }

  const displayNameFor = (
    kind: "element" | "symbol",
    id: string,
    rawName: string,
  ): string =>
    options?.resolveTargetName?.(`${kind}:${id}`, rawName) ?? rawName;

  const plays: MomentPlayEntry[] = [];
  const missing: MomentMissingEntry[] = [];
  let foundSequence: Sequence | undefined;

  const targetForSubject = (
    subj: ReturnType<typeof clipSubject>,
  ): MomentTarget | undefined => {
    if (subj.kind === "scene") return { kind: "scene" };
    if (subj.kind === "element") {
      const el = elementById.get(subj.id);
      if (!el) return undefined;
      return {
        kind: "element",
        id: el.id,
        name: displayNameFor("element", el.id, el.name),
      };
    }
    const sym = symbolById.get(subj.id);
    if (!sym) return undefined;
    return {
      kind: "symbol",
      id: sym.id,
      name: displayNameFor("symbol", sym.id, sym.name),
    };
  };

  if (moment === "idle") {
    for (const el of shownElements) {
      const elClips = playableBySubject.get(`element:${el.id}`) ?? [];
      const idleClip = findMatchingClip(elClips, (c) => isIdleClipName(c.name));
      const target: MomentTarget = {
        kind: "element",
        id: el.id,
        name: displayNameFor("element", el.id, el.name),
      };
      if (idleClip) {
        plays.push({
          target,
          clip: idleClip,
          startMs: 0,
          lengthMs: clipEnd(idleClip),
          gamePickedPlace: false,
        });
      } else {
        missing.push({
          key: `element:${el.id}:idle`,
          target,
          clipName: "idle",
          isSequenceCreate: false,
        });
      }
    }

    for (const sym of shownSymbols) {
      const symClips = playableBySubject.get(`symbol:${sym.id}`) ?? [];
      const idleClip = findMatchingClip(symClips, (c) =>
        isIdleClipName(c.name),
      );
      const target: MomentTarget = {
        kind: "symbol",
        id: sym.id,
        name: sym.name,
      };
      if (idleClip) {
        for (const cell of drawn.cells) {
          if (cell.symbol !== sym.id) continue;
          plays.push({
            target,
            clip: idleClip,
            startMs: 0,
            lengthMs: clipEnd(idleClip),
            place: { column: cell.column, row: cell.row },
            gamePickedPlace: false,
          });
        }
      } else {
        missing.push({
          key: `symbol:${sym.id}:idle`,
          target,
          clipName: "idle",
          isSequenceCreate: false,
        });
      }
    }

    const sceneClips = playableBySubject.get("scene") ?? [];
    for (const clip of sceneClips) {
      if (!isIdleClipName(clip.name)) continue;
      if (
        (clip.kind === "effect" || clip.kind === "frames") &&
        clip.place.kind === "game"
      ) {
        continue;
      }
      plays.push({
        target: { kind: "scene" },
        clip,
        startMs: 0,
        lengthMs: clipEnd(clip),
        gamePickedPlace: false,
      });
    }
  } else if (moment === "spin" || moment === "land") {
    if (hasReels) {
      const landClipBySymbol = new Map<string, Clip>();
      for (const sym of shownSymbols) {
        const symClips = playableBySubject.get(`symbol:${sym.id}`) ?? [];
        const landClip = findMatchingClip(
          symClips,
          (c) => normalizeMomentClipName(c.name) === "land",
        );
        const target: MomentTarget = {
          kind: "symbol",
          id: sym.id,
          name: displayNameFor("symbol", sym.id, sym.name),
        };
        if (landClip) {
          landClipBySymbol.set(sym.id, landClip);
        } else {
          missing.push({
            key: `symbol:${sym.id}:land`,
            target,
            clipName: "land",
            isSequenceCreate: false,
          });
        }
      }

      for (const cell of drawn.cells) {
        const landClip = landClipBySymbol.get(cell.symbol);
        if (!landClip) continue;
        const sym = symbolById.get(cell.symbol);
        if (!sym) continue;
        const startMs =
          moment === "spin"
            ? (reelStopMs[cell.column] ??
              MOMENT_TIMING.spin.firstStopMs +
                cell.column * MOMENT_TIMING.spin.stopStaggerMs)
            : cell.column * MOMENT_TIMING.land.staggerMs;
        plays.push({
          target: {
            kind: "symbol",
            id: sym.id,
            name: displayNameFor("symbol", sym.id, sym.name),
          },
          clip: landClip,
          startMs,
          lengthMs: clipEnd(landClip),
          place: { column: cell.column, row: cell.row },
          gamePickedPlace: false,
        });
      }
    }
  } else if (moment === "win") {
    if (hasReels && winningSymbolId !== undefined) {
      const winSym = symbolById.get(winningSymbolId);
      if (winSym) {
        const symClips = playableBySubject.get(`symbol:${winSym.id}`) ?? [];
        const winClip = findMatchingClip(
          symClips,
          (c) => normalizeMomentClipName(c.name) === "win",
        );
        const target: MomentTarget = {
          kind: "symbol",
          id: winSym.id,
          name: displayNameFor("symbol", winSym.id, winSym.name),
        };
        if (winClip) {
          for (let i = 0; i < winningPlaces.length; i++) {
            const place = winningPlaces[i];
            if (!place) continue;
            plays.push({
              target,
              clip: winClip,
              startMs: i * MOMENT_TIMING.win.symbolStaggerMs,
              lengthMs: clipEnd(winClip),
              place,
              gamePickedPlace: false,
            });
          }
        } else {
          missing.push({
            key: `symbol:${winSym.id}:win`,
            target,
            clipName: "win",
            isSequenceCreate: false,
          });
        }
      }
    }

    // Scene effects whose name is or begins with win or sparkle.
    const sceneClips = playableBySubject.get("scene") ?? [];
    for (const clip of sceneClips) {
      if (clip.kind !== "effect") continue;
      if (!isWinEffectName(clip.name)) continue;
      if (clip.place.kind === "game") {
        if (!hasReels) continue;
        for (let i = 0; i < winningPlaces.length; i++) {
          const place = winningPlaces[i];
          if (!place) continue;
          plays.push({
            target: { kind: "scene" },
            clip,
            startMs:
              i * MOMENT_TIMING.win.symbolStaggerMs +
              MOMENT_TIMING.win.placeEffectOffsetMs,
            lengthMs: clipEnd(clip),
            place,
            gamePickedPlace: true,
          });
        }
      } else {
        plays.push({
          target: { kind: "scene" },
          clip,
          startMs: MOMENT_TIMING.win.otherStartMs,
          lengthMs: clipEnd(clip),
          gamePickedPlace: false,
        });
      }
    }

    // Every other shown element (not a symbol): win, else cheer.
    for (const el of shownElements) {
      const elPlayable = playableBySubject.get(`element:${el.id}`) ?? [];
      const elAll = allBySubject.get(`element:${el.id}`) ?? [];
      const winOrCheer =
        findMatchingClip(
          elPlayable,
          (c) => normalizeMomentClipName(c.name) === "win",
        ) ??
        findMatchingClip(
          elPlayable,
          (c) => normalizeMomentClipName(c.name) === "cheer",
        );
      const target: MomentTarget = {
        kind: "element",
        id: el.id,
        name: displayNameFor("element", el.id, el.name),
      };
      if (winOrCheer) {
        plays.push({
          target,
          clip: winOrCheer,
          startMs: MOMENT_TIMING.win.otherStartMs,
          lengthMs: clipEnd(winOrCheer),
          gamePickedPlace: false,
        });
      } else if (elAll.length > 0) {
        missing.push({
          key: `element:${el.id}:win`,
          target,
          clipName: "win",
          isSequenceCreate: false,
        });
      }
    }
  } else {
    // moment === "big win"
    const sceneClips = playableBySubject.get("scene") ?? [];
    const sequences = sceneClips.filter(
      (c): c is Sequence => c.kind === "sequence",
    );
    foundSequence =
      sequences.find((c) => normalizeMomentClipName(c.name) === "big win") ??
      sequences.find((c) =>
        normalizeMomentClipName(c.name).includes("big win"),
      );

    if (foundSequence) {
      for (const block of foundSequence.blocks) {
        const blockClip = playableById.get(block.clipId);
        if (!blockClip || blockClip.kind === "sequence") continue;
        if (block.start >= foundSequence.length) continue;
        const place = blockPlace(blockClip, block.place);
        if (!place) continue;
        const subj = clipSubject(blockClip);
        const target = targetForSubject(subj);
        if (!target) continue;
        const lengthMs = Math.min(
          block.length,
          foundSequence.length - block.start,
        );
        if (lengthMs <= 0) continue;

        if (place.kind === "game") {
          if (!hasReels) continue;
          for (const winPlace of winningPlaces) {
            plays.push({
              target,
              clip: blockClip,
              startMs: block.start,
              lengthMs,
              place: winPlace,
              gamePickedPlace: true,
            });
          }
        } else {
          plays.push({
            target,
            clip: blockClip,
            startMs: block.start,
            lengthMs,
            ...(place.kind === "reel"
              ? { place: { column: place.column, row: place.row } }
              : {}),
            gamePickedPlace: false,
          });
        }
      }
    } else {
      missing.push({
        key: "scene:big-win",
        target: { kind: "scene" },
        clipName: "big win",
        isSequenceCreate: true,
      });

      if (hasReels && winningSymbolId !== undefined) {
        const winSym = symbolById.get(winningSymbolId);
        if (winSym) {
          const symClips = playableBySubject.get(`symbol:${winSym.id}`) ?? [];
          const winClip = findMatchingClip(
            symClips,
            (c) => normalizeMomentClipName(c.name) === "win",
          );
          if (winClip) {
            const target: MomentTarget = {
              kind: "symbol",
              id: winSym.id,
              name: displayNameFor("symbol", winSym.id, winSym.name),
            };
            for (let i = 0; i < winningPlaces.length; i++) {
              const place = winningPlaces[i];
              if (!place) continue;
              plays.push({
                target,
                clip: winClip,
                startMs: i * MOMENT_TIMING.win.symbolStaggerMs,
                lengthMs: clipEnd(winClip),
                place,
                gamePickedPlace: false,
              });
            }
          }
        }
      }
    }
  }

  const playRows = buildPlayRows(plays);

  let durationMs: number | undefined;
  if (moment === "idle") {
    durationMs = undefined;
  } else if (foundSequence) {
    durationMs = foundSequence.length;
  } else {
    let maxEnd = 0;
    for (const p of plays) {
      maxEnd = Math.max(maxEnd, p.startMs + p.lengthMs);
    }
    if (moment === "spin" && reelStopMs.length > 0) {
      const lastStop = reelStopMs[reelStopMs.length - 1] ?? 0;
      maxEnd = Math.max(maxEnd, lastStop);
    }
    durationMs = maxEnd + MOMENT_TIMING.endTailMs;
  }
  if ((moment === "win" || moment === "big win") && durationMs !== undefined) {
    durationMs = Math.max(MOMENT_TIMING.win.minDurationMs, durationMs);
  }

  const usesGamePickedPlace = plays.some((p) => p.gamePickedPlace);

  return {
    moment,
    hasReels,
    reelCount,
    rowCount,
    reelStopMs,
    winningSymbolId,
    winningPlaces,
    plays,
    playRows,
    missing,
    sequence: foundSequence,
    durationMs,
    usesGamePickedPlace,
  };
}
