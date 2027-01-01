// The goals that change symbols, reels, lines, the grid and features, each
// made with the builders Studio's editors use.

import {
  autoSetting,
  changeSymbolParticipation,
  clusteringRange,
  decodeSymbol,
  defaultHoldSpinGridEffects,
  draftDimensions,
  holdSpinModeId,
  resizeDraftDimensions,
  symbolReferences,
  tiers,
  weightRange,
  withoutFreeSpins,
  withoutHoldSpin,
} from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";
import { draftActiveCellCount } from "../model/grid-dimensions";
import { orchardLines } from "../model/lines-starter";
import { setModeGridEffects } from "../model/mode-overrides";
import { generatePaths } from "../model/path-set";
import {
  countStops,
  reelConstraints,
  resizeReels,
} from "../model/reel-constraints";
import { cellWeightRows } from "../model/reel-source";
import { solarWays } from "../model/starters/solar-ways";
import { maxCellWeight } from "../round-contract/independent";
import { classicWinRules } from "../round-contract/win-rules";
import type { Goal } from "./contract";
import { Refused, hasLockedWeight, redrawReel, stopRoom } from "./reel-counts";
import type { HeldCounts } from "./reel-counts";

export { Refused };

type Named<Kind extends Goal["goal"]> = Extract<Goal, { goal: Kind }>;

export type ChangeGoal = Exclude<
  Goal,
  Named<"awards"> | Named<"rebalance"> | Named<"rtp"> | Named<"volatility">
>;

/**
 * What a change does, in Studio's words, and empty when it does nothing. One
 * that later steps could undo reads the finished game, and refuses rather than
 * say what isn't so.
 */
type Note = string | ((final: LinesDraft) => string);

interface Changed {
  readonly draft: LinesDraft;
  readonly note: Note;
  /** Stop counts the goal set, which later steps must keep. */
  readonly counts?: readonly (readonly [
    reel: number,
    symbol: string,
    count: number,
  ])[];
  /** The symbol that stops moved to, whose set counts grow with them. */
  readonly movedTo?: string;
  /** A cell weight the goal set, likewise. */
  readonly cell?: string;
}

export interface Held {
  readonly counts: HeldCounts;
  readonly cells: ReadonlySet<string>;
}

type SymbolIds = ReadonlyMap<string, string>;

function symbolOf(draft: LinesDraft, ref: string, symbolIds: SymbolIds) {
  const id = symbolIds.get(ref);
  const symbol = draft.symbols.find((item) => item.id === id);
  if (!symbol) throw new Refused("That symbol is not in this game.");
  return symbol;
}

export function checkName(draft: LinesDraft, name: string, except?: string) {
  const taken = draft.symbols.find(
    (symbol) =>
      symbol.id !== except &&
      symbol.name.trim().toLowerCase() === name.toLowerCase(),
  );
  if (taken)
    throw new Refused(`There is already a symbol called ${taken.name}.`);
}

/** The enabled symbols, nearest tier first and the last of a tier first. */
function byNearness(
  draft: LinesDraft,
  tier: LinesSymbol["tier"],
  not?: string,
) {
  const distance = (symbol: LinesSymbol) =>
    Math.abs(tiers.indexOf(symbol.tier) - tiers.indexOf(tier));
  return draft.symbols
    .filter((symbol) => symbol.enabled && symbol.id !== not)
    .reverse()
    .sort((left, right) => distance(left) - distance(right));
}

/** A colour a starter game's symbols use, preferably one this game doesn't. */
export function newColor(draft: LinesDraft) {
  const palette = [...orchardLines.symbols, ...solarWays.symbols].map(
    ({ color }) => color,
  );
  const used = new Set(draft.symbols.map(({ color }) => color.toLowerCase()));
  return (
    palette.find((color) => !used.has(color.toLowerCase())) ??
    palette[draft.symbols.length % palette.length]
  );
}

export function newId(draft: LinesDraft, name: string) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "symbol";
  const used = new Set(draft.symbols.map(({ id }) => id));
  let id = base;
  for (let number = 2; used.has(id); number++) id = `${base}-${number}`;
  return id;
}

function addSymbol(draft: LinesDraft, goal: Named<"symbol-add">): Changed {
  const name = goal.name.trim();
  checkName(draft, name);
  const like = byNearness(draft, goal.tier)[0];
  const symbol = decodeSymbol({
    id: newId(draft, name),
    name,
    icon: [...name][0]?.toUpperCase(),
    color: newColor(draft),
    tier: goal.tier,
    groups: [],
    enabled: true,
    weight: autoSetting(like?.weight.value ?? 10, weightRange),
    clustering: autoSetting(like?.clustering.value ?? 20, clusteringRange),
  });
  const pays = draft.awards.filter(({ symbolId }) => symbolId === like?.id);
  const next: LinesDraft = {
    ...draft,
    symbols: [...draft.symbols, symbol],
    awards: [
      ...draft.awards,
      ...pays.map((award) => ({ ...award, symbolId: symbol.id })),
    ],
  };
  const lengths = new Map(
    next.strips.map((strip, reel) => [reel, strip.length + 1]),
  );
  const awardsOf = (game: LinesDraft, id: string) =>
    game.awards
      .filter(({ symbolId }) => symbolId === id)
      .map(({ count, multiplier }) => `${count}:${multiplier}`)
      .sort()
      .join();
  return {
    draft: resizeReels(next, lengths, symbol.id),
    // Other awards or a rebalance may part the two symbols' pays.
    note: (final) => {
      const oneEach = final.strips.every(
        (strip) => countStops(strip, symbol.id) === 1,
      );
      const paysLike =
        like &&
        pays.length > 0 &&
        awardsOf(final, symbol.id) === awardsOf(final, like.id);
      return `Adds ${name}, a ${goal.tier} symbol${oneEach ? " with one stop on each reel" : ""}.${
        paysLike ? ` It pays what ${like.name} pays.` : ""
      }`;
    },
    counts: next.strips.map((_, reel) => [reel, symbol.id, 1] as const),
  };
}

function checkUnlocked(symbol: LinesSymbol) {
  if (hasLockedWeight(symbol))
    throw new Refused(`${symbol.name} is locked. Unlock its weight first.`);
}

/** Whether moving these stops to a symbol would break one of its locks. */
function holds(draft: LinesDraft, from: string, to: LinesSymbol) {
  const reelSets = [
    draft,
    ...Object.values(draft.modeOverrides ?? {}).flatMap(
      ({ reels }) => reels ?? [],
    ),
  ];
  return (
    hasLockedWeight(to) ||
    reelSets.some(({ strips, reelConstraints }) =>
      reelConstraints?.some(
        ({ reel, counts }) =>
          strips[reel]?.includes(from) &&
          counts.some(({ symbolId }) => symbolId === to.id),
      ),
    )
  );
}

/** Disables or deletes, moving stops and awards to a symbol of a near tier. */
function takeOut(
  draft: LinesDraft,
  symbol: LinesSymbol,
  action: "disable" | "delete",
): Changed {
  checkUnlocked(symbol);
  const { stopCount, awards } = symbolReferences(draft, symbol.id);
  const near = byNearness(draft, symbol.tier, symbol.id);
  const to = near.find(
    (other) => stopCount === 0 || !holds(draft, symbol.id, other),
  );
  if (!to && near[0])
    throw new Refused(
      `The reel stops of ${symbol.name} need somewhere to go. Unlock the ${near[0].name} weight or count first.`,
    );
  const moves =
    to && (stopCount > 0 || awards.length > 0)
      ? ` Its reel stops and awards move to ${to.name}.`
      : "";
  return {
    draft: changeSymbolParticipation(draft, symbol.id, action, to?.id ?? ""),
    note: `${action === "delete" ? "Removes" : "Turns off"} ${symbol.name}.${moves}`,
    ...(to && stopCount > 0 && { movedTo: to.id }),
  };
}

const withSymbol = (
  draft: LinesDraft,
  id: string,
  change: Partial<LinesSymbol>,
): LinesDraft => ({
  ...draft,
  symbols: draft.symbols.map((symbol) =>
    symbol.id === id ? { ...symbol, ...change } : symbol,
  ),
});

function enableOrDisable(
  draft: LinesDraft,
  symbol: LinesSymbol,
  enabled: boolean,
): Changed {
  if (symbol.enabled === enabled) return { draft, note: "" };
  if (!enabled) return takeOut(draft, symbol, "disable");
  return {
    draft: withSymbol(draft, symbol.id, { enabled: true }),
    note: (final) =>
      `Turns on ${symbol.name}.${
        final.strips.every((strip) => !strip.includes(symbol.id))
          ? " It is on no reel yet."
          : ""
      }`,
  };
}

/** The reels a goal names, where null names them all. */
function reelsOf(draft: LinesDraft, reel: number | null) {
  if (draft.source === "independent")
    throw new Refused(
      "This game draws each cell on its own, so its reel strips change nothing.",
    );
  if (reel === null) return draft.strips.map((_, index) => index);
  if (reel > draft.strips.length)
    throw new Refused(`This game has no reel ${reel}.`);
  return [reel - 1];
}

/** Half as much again, or two thirds, by at least one. */
const oftener = (count: number, change: "more" | "less") =>
  change === "more"
    ? Math.max(count + 1, Math.round(count * 1.5))
    : Math.max(1, Math.min(count - 1, Math.round(count / 1.5)));

/** A symbol's part of the cell weights, or of all the stops. */
function share(draft: LinesDraft, id: string) {
  const parts: (readonly [string, number])[] =
    draft.source === "independent"
      ? [...cellWeightRows(draft)]
      : draft.strips.flat().map((symbol) => [symbol, 1]);
  const total = parts.reduce((sum, [, part]) => sum + part, 0);
  const own = parts.reduce(
    (sum, [symbol, part]) => sum + (symbol === id ? part : 0),
    0,
  );
  return total === 0 ? 0 : own / total;
}

function frequency(
  draft: LinesDraft,
  symbol: LinesSymbol,
  change: "more" | "less",
  held: HeldCounts,
): Changed {
  if (!symbol.enabled) throw new Refused(`${symbol.name} is turned off.`);
  checkUnlocked(symbol);
  let next = draft;
  let unlock = "";
  if (draft.source === "independent") {
    const weights = new Map(cellWeightRows(draft));
    const was = weights.get(symbol.id) ?? 0;
    const is = was && Math.min(maxCellWeight, oftener(was, change));
    if (is !== was)
      next = { ...draft, cellWeights: [...weights.set(symbol.id, is)] };
  } else {
    draft.strips.forEach((strip, reel) => {
      const count = countStops(strip, symbol.id);
      if (count === 0) return;
      const room = stopRoom(next, reel, symbol, held);
      const stops = Math.max(
        room.min,
        Math.min(room.max, oftener(count, change)),
      );
      if (change === "more" ? stops > count : stops < count)
        next = redrawReel(next, reel, strip.length, held, { symbol, stops });
      else unlock ||= room.unlock;
    });
  }
  if (next === draft)
    throw new Refused(
      `${symbol.name} can't show ${change} often than it does.${unlock}`,
    );
  const before = share(draft, symbol.id);
  return {
    draft: next,
    note: (final) => {
      const after = share(final, symbol.id);
      if (change === "more" ? after <= before : after >= before)
        throw new Refused(
          `Studio can't make ${symbol.name} show ${change} often together with the rest of what you asked.`,
        );
      return `Shows ${symbol.name} ${change} often.`;
    },
    ...(draft.source === "independent"
      ? { cell: symbol.id }
      : {
          counts: next.strips.map(
            (strip, reel) =>
              [reel, symbol.id, countStops(strip, symbol.id)] as const,
          ),
        }),
  };
}

function reelLength(
  draft: LinesDraft,
  reel: number | null,
  length: number,
  held: HeldCounts,
): Changed {
  let next = draft;
  const reels = reelsOf(draft, reel);
  for (const index of reels) next = redrawReel(next, index, length, held);
  const where = reel === null ? "each reel" : `reel ${reel}`;
  return {
    draft: next,
    note:
      next === draft
        ? ""
        : (final) => {
            if (reels.some((index) => final.strips[index]?.length !== length))
              throw new Refused(
                `Studio can't keep ${where} ${length} stops long together with the rest of what you asked.`,
              );
            return `Makes ${where} ${length} stops long.`;
          },
  };
}

function reelStops(
  draft: LinesDraft,
  symbol: LinesSymbol,
  reel: number | null,
  stops: number,
  held: HeldCounts,
): Changed {
  if (!symbol.enabled) throw new Refused(`${symbol.name} is turned off.`);
  checkUnlocked(symbol);
  let next = draft;
  const reels = reelsOf(draft, reel);
  for (const index of reels)
    next = redrawReel(next, index, next.strips[index]?.length ?? 0, held, {
      symbol,
      stops,
    });
  const where = reel === null ? "each reel" : `reel ${reel}`;
  return {
    draft: next,
    note:
      next === draft
        ? ""
        : `Puts ${symbol.name} on ${stops} stops of ${where}.`,
    counts: reels.map((index) => [index, symbol.id, stops] as const),
  };
}

function paylines(draft: LinesDraft, count: number): Changed {
  const lines = generatePaths(
    count,
    draftDimensions(draft),
    draft.winRules?.layout,
  );
  const same =
    lines.length === draft.lines.length &&
    lines.every(
      (line, index) =>
        draft.lines[index]?.enabled !== false &&
        draft.lines[index]?.rows.join() === line.rows.join(),
    );
  return same
    ? { draft, note: "" }
    : {
        draft: { ...draft, lines },
        note: `Replaces the paylines with ${count}.`,
      };
}

/** The settings a goal gives, under the names the draft uses. */
function given(values: Readonly<Record<string, number | null>>) {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== null),
  ) as Record<string, number>;
}

const threshold = (draft: LinesDraft) =>
  Math.min(3, Math.max(1, draftActiveCellCount(draft)));

/** The same starting rules as the Features editor's Enable Free Spins. */
function withFreeSpins(draft: LinesDraft): LinesDraft {
  const symbol =
    draft.symbols.find(({ id, enabled }) => id === "star" && enabled) ??
    draft.symbols.find(({ enabled }) => enabled);
  if (!symbol) throw new Refused("Free Spins need a symbol to start them.");
  return {
    ...draft,
    ...(!draft.winRules && {
      winRules: classicWinRules,
      autoFreeSpinsWinRules: true,
    }),
    freeSpins: {
      modeId: "free-spins",
      ...(draft.holdSpin !== undefined && { priority: 100 }),
      symbolId: symbol.id,
      entryThreshold: threshold(draft),
      retriggerThreshold: threshold(draft),
      initialSpins: 2,
      retriggerSpins: 3,
      initialMultiplier: 1,
      multiplierIncrement: 1,
    },
  };
}

/** The same starting rules as the Features editor's Enable Hold & Spin. */
function withHoldSpin(draft: LinesDraft): LinesDraft {
  const trigger = draft.freeSpins?.symbolId;
  const symbols = draft.symbols.filter(({ enabled }) => enabled);
  const symbol =
    symbols.find(({ id }) => id === "bell" && id !== trigger) ??
    symbols.find(({ id }) => id !== trigger) ??
    symbols[0];
  if (!symbol) throw new Refused("Hold & Spin needs a symbol to start it.");
  const effects = draft.modeOverrides?.[holdSpinModeId]?.gridEffects
    ? draft
    : setModeGridEffects(
        draft,
        holdSpinModeId,
        defaultHoldSpinGridEffects(symbol.id),
      );
  return {
    ...effects,
    ...(!effects.winRules && {
      winRules: classicWinRules,
      autoHoldSpinWinRules: true,
    }),
    ...(effects.freeSpins &&
      effects.freeSpins.priority === undefined && {
        freeSpins: { ...effects.freeSpins, priority: 100 },
      }),
    holdSpin: {
      modeId: holdSpinModeId,
      priority: 50,
      symbolId: symbol.id,
      entryThreshold: threshold(draft),
      initialSpins: 3,
      carryTriggerHolds: true,
      initialMultiplier: 1,
      multiplierIncrement: 0,
    },
  };
}

function freeSpins(draft: LinesDraft, goal: Named<"free-spins">): Changed {
  const has = draft.freeSpins !== undefined;
  if (!goal.enabled) {
    if (!has) throw new Refused("This game has no Free Spins.");
    return { draft: withoutFreeSpins(draft), note: "Removes Free Spins." };
  }
  const settings = given({
    entryThreshold: goal.trigger,
    initialSpins: goal.spins,
    // A new feature retriggers on what starts it, unless told otherwise.
    retriggerThreshold: goal.retrigger ?? (has ? null : goal.trigger),
    retriggerSpins: goal.retriggerSpins,
    initialMultiplier: goal.multiplier,
  });
  const base = has ? draft : withFreeSpins(draft);
  const differs = Object.entries(settings).some(
    ([name, value]) =>
      base.freeSpins?.[name as keyof typeof base.freeSpins] !== value,
  );
  if (differs && base.freeSpins?.conversion)
    throw new Refused(
      "These Free Spins convert symbol types, which fixes their spins and triggers. Turn off Convert symbol types in Features to change them.",
    );
  if (!base.freeSpins || !differs)
    return { draft: base, note: has ? "" : "Adds Free Spins." };
  return {
    draft: { ...base, freeSpins: { ...base.freeSpins, ...settings } },
    note: `${has ? "Changes" : "Adds"} Free Spins.`,
  };
}

function holdSpin(draft: LinesDraft, goal: Named<"hold-spin">): Changed {
  const has = draft.holdSpin !== undefined;
  if (!goal.enabled) {
    if (!has) throw new Refused("This game has no Hold & Spin.");
    return { draft: withoutHoldSpin(draft), note: "Removes Hold & Spin." };
  }
  const settings = given({
    entryThreshold: goal.trigger,
    initialSpins: goal.spins,
  });
  const base = has ? draft : withHoldSpin(draft);
  const differs = Object.entries(settings).some(
    ([name, value]) =>
      base.holdSpin?.[name as keyof typeof base.holdSpin] !== value,
  );
  if (!base.holdSpin || !differs)
    return { draft: base, note: has ? "" : "Adds Hold & Spin." };
  return {
    draft: { ...base, holdSpin: { ...base.holdSpin, ...settings } },
    note: `${has ? "Changes" : "Adds"} Hold & Spin.`,
  };
}

function change(
  draft: LinesDraft,
  goal: ChangeGoal,
  symbolIds: SymbolIds,
  held: HeldCounts,
): Changed {
  const symbol = (ref: string) => symbolOf(draft, ref, symbolIds);
  switch (goal.goal) {
    case "grid":
      return {
        draft: resizeDraftDimensions(draft, {
          reels: goal.reels,
          rows: goal.rows,
        }),
        note: `Makes the grid ${goal.reels}×${goal.rows}.`,
      };
    case "free-spins":
      return freeSpins(draft, goal);
    case "hold-spin":
      return holdSpin(draft, goal);
    case "symbol-add":
      return addSymbol(draft, goal);
    case "symbol-remove":
      return takeOut(draft, symbol(goal.symbol), "delete");
    case "symbol-enabled":
      return enableOrDisable(draft, symbol(goal.symbol), goal.enabled);
    case "symbol-rename": {
      const renamed = symbol(goal.symbol);
      const name = goal.name.trim();
      if (name === renamed.name) return { draft, note: "" };
      checkName(draft, name, renamed.id);
      return {
        draft: withSymbol(draft, renamed.id, { name }),
        note: `Renames ${renamed.name} to ${name}.`,
      };
    }
    case "symbol-frequency":
      return frequency(draft, symbol(goal.symbol), goal.change, held);
    case "reel-length":
      return reelLength(draft, goal.reel, goal.length, held);
    case "reel-stops":
      return reelStops(draft, symbol(goal.symbol), goal.reel, goal.stops, held);
    case "lines":
      return paylines(draft, goal.lines);
  }
}

/** A later step relies on what an earlier one made. */
function order(goal: ChangeGoal) {
  switch (goal.goal) {
    case "grid":
      return 0;
    case "free-spins":
    case "hold-spin":
      return goal.enabled ? 4 : 1;
    case "symbol-add":
    case "symbol-rename":
      return 2;
    case "symbol-enabled":
      return goal.enabled ? 2 : 3;
    case "symbol-remove":
      return 3;
    case "reel-length":
      return 5;
    case "reel-stops":
    case "symbol-frequency":
      return 6;
    case "lines":
      return 7;
  }
}

/**
 * Every change made to the draft, or the first reason one of them can't be. A
 * goal the game already meets changes nothing. `notes` is read from the
 * finished game, after whatever else the reply asks for.
 */
export function applyChanges(
  draft: LinesDraft,
  goals: readonly ChangeGoal[],
  symbolIds: SymbolIds,
): {
  readonly draft: LinesDraft;
  readonly held: Held;
  readonly notes: (final: LinesDraft) => readonly string[];
} {
  const notes: Note[] = [];
  const counts = new Map<number, Map<string, number>>();
  const cells = new Set<string>();
  let next = draft;
  for (const goal of [...goals].sort((a, b) => order(a) - order(b))) {
    const made = change(next, goal, symbolIds, counts);
    next = made.draft;
    notes.push(made.note);
    for (const [reel, symbol, count] of made.counts ?? [])
      counts.set(
        reel,
        (counts.get(reel) ?? new Map<string, number>()).set(symbol, count),
      );
    const { movedTo } = made;
    if (movedTo !== undefined)
      for (const [reel, symbols] of counts)
        if (symbols.has(movedTo))
          symbols.set(movedTo, countStops(next.strips[reel] ?? [], movedTo));
    if (made.cell !== undefined) cells.add(made.cell);
  }
  return {
    draft: next,
    held: { counts, cells },
    notes: (final) => {
      for (const [reel, symbols] of counts)
        for (const [id, count] of symbols)
          // A symbol a later goal removed has nothing left to keep.
          if (
            final.symbols.some(
              (symbol) => symbol.id === id && symbol.enabled,
            ) &&
            countStops(final.strips[reel] ?? [], id) !== count
          ) {
            const name = final.symbols.find((symbol) => symbol.id === id)?.name;
            throw new Refused(
              `Studio can't keep ${name} on ${count} stops of reel ${reel + 1} together with the rest of what you asked.`,
            );
          }
      return notes
        .map((note) => (typeof note === "string" ? note : note(final)))
        .filter(Boolean);
    },
  };
}

/**
 * The draft with the reply's counts and cell weights locked while something
 * else changes it, and how to take those locks off again.
 */
export function withHeld(draft: LinesDraft, { counts, cells }: Held) {
  const rules = draft.reelConstraints ?? [];
  const locked: LinesDraft = {
    ...draft,
    symbols: draft.symbols.map((symbol) =>
      cells.has(symbol.id)
        ? { ...symbol, weight: { ...symbol.weight, policy: "Locked" } }
        : symbol,
    ),
    reelConstraints: [
      ...rules.filter(({ reel }) => !counts.has(reel)),
      ...[...counts].map(([reel, symbols]) => {
        const own = reelConstraints(draft, reel);
        return {
          ...own,
          counts: [
            ...own.counts.filter(({ symbolId }) => !symbols.has(symbolId)),
            ...[...symbols].map(([symbolId, count]) => ({ symbolId, count })),
          ],
        };
      }),
    ],
  };
  return {
    locked,
    release: (changed: LinesDraft): LinesDraft => ({
      ...changed,
      symbols: draft.symbols,
      reelConstraints: rules,
    }),
  };
}
