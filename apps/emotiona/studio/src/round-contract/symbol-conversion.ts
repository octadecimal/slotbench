import {
  conversionSpins,
  conversionStageMarkers,
  conversionStages,
  conversionStageSpins,
} from "./composed";
import type { readSeededEvents } from "./seeded";
import { ensure } from "./wire";

type Events = ReturnType<typeof readSeededEvents>["events"];
type Grid = readonly (readonly (string | null)[])[];

const maxProgress = conversionStageMarkers * conversionStages;
const stageOf = (progress: number) =>
  Math.floor(progress / conversionStageMarkers);

/** Every changed cell is listed once, in grid order, with one destination. */
function checkConverted(
  before: Grid,
  after: Grid,
  positions: readonly (readonly [number, number])[],
) {
  const changed: [number, number][] = [];
  const destinations = new Set<string | null>();
  for (const [reel, column] of before.entries()) {
    for (const [row, symbol] of column.entries()) {
      const next = after[reel]?.[row];
      if (next === symbol) continue;
      ensure(
        symbol !== null && typeof next === "string",
        "Symbol conversion changed an inactive grid cell.",
      );
      changed.push([reel, row]);
      destinations.add(next);
    }
  }
  ensure(
    changed.length > 0 &&
      destinations.size === 1 &&
      JSON.stringify(changed) === JSON.stringify(positions),
    "Symbol conversion positions disagree with the grid.",
  );
}

type Payload = Events[number]["payload"];

const isCounterMode = (payload: Payload) =>
  payload.kind === "variable-set" &&
  payload.id === "counter-mode" &&
  payload.value.value === "symbol-conversion";

/** Writes and operations that only the conversion feature may record. */
const isConversionOnly = (payload: Payload) =>
  isCounterMode(payload) ||
  (payload.kind === "grid-transformed" &&
    payload.operation === "symbol-convert") ||
  (payload.kind === "variable-set" && payload.id === "conversion-progress");

/** Progress, added spins, event order and grid continuity of each spin. */
export function verifySymbolConversion(events: Events) {
  const converting = events.some(({ payload }) => isCounterMode(payload));
  if (!converting) {
    ensure(
      !events.some(({ payload }) => isConversionOnly(payload)),
      "Symbol conversion outside its feature.",
    );
    return;
  }
  let phase: "ready" | "consumed" | "spinning" | "revealed" | "converted" =
    "ready";
  let progress: number | undefined;
  let remaining: number | undefined;
  let entered = false;
  let mode = false;
  let counted = false;
  let crossed = 0;
  let grid: Grid = [];
  // The accepted wins of the latest Free Spin that still wait for their credit.
  let owed: { readonly id: string; readonly amount: bigint }[] = [];
  for (const { payload, modePath } of events) {
    // Once the feature starts, every credit pays one of its wins, in order.
    if (payload.kind === "award-applied" && entered) {
      const win = owed.shift();
      ensure(
        phase === "ready" &&
          win?.id === payload.id &&
          win.amount === payload.requested,
        "Invalid symbol conversion credit.",
      );
      continue;
    }
    if (payload.kind === "feature-entered") {
      ensure(!entered, "Invalid symbol conversion entry.");
      entered = true;
      continue;
    }
    // The exit belongs to the feature path, whichever path records it.
    if (payload.kind === "feature-exited") {
      ensure(
        phase === "ready" &&
          crossed === 0 &&
          remaining === 0 &&
          owed.length === 0,
        "Invalid symbol conversion exit.",
      );
      continue;
    }
    if (modePath.length === 1) {
      ensure(
        !isConversionOnly(payload),
        "Symbol conversion outside its feature.",
      );
      continue;
    }
    switch (payload.kind) {
      case "variable-set": {
        // The feature starts its spins, its mode and then its progress, once
        // each, before it uses a spin.
        if (payload.id === "counter-mode") {
          ensure(
            phase === "ready" &&
              remaining !== undefined &&
              !mode &&
              progress === undefined &&
              payload.scope === "feature" &&
              payload.previous === null &&
              isCounterMode(payload),
            "Invalid symbol conversion mode.",
          );
          mode = true;
          break;
        }
        const spins = payload.id === "spins-remaining";
        if (!spins && payload.id !== "conversion-progress") break;
        ensure(
          payload.scope === "feature" && payload.value.type === "counter",
          "Invalid symbol conversion variable.",
        );
        const value = Number(payload.value.value);
        if (payload.previous === null) {
          ensure(
            phase === "ready" &&
              (spins ? remaining === undefined : mode) &&
              progress === undefined &&
              value === (spins ? conversionSpins : 0),
            "Invalid symbol conversion start.",
          );
          if (spins) remaining = value;
          else progress = value;
          break;
        }
        const previous = Number(payload.previous.value);
        if (!spins) {
          ensure(
            phase === "revealed" &&
              !counted &&
              previous === progress &&
              value > previous &&
              value <= maxProgress,
            "Invalid symbol conversion progress.",
          );
          counted = true;
          crossed = stageOf(value) - stageOf(previous);
          progress = value;
          break;
        }
        if (phase === "ready") {
          ensure(
            progress !== undefined && value === previous - 1,
            "Invalid symbol conversion spins.",
          );
          ensure(owed.length === 0, "Missing symbol conversion credit.");
          phase = "consumed";
        } else {
          ensure(
            phase === "revealed" &&
              crossed > 0 &&
              value === previous + crossed * conversionStageSpins,
            "Invalid symbol conversion spins.",
          );
          crossed = 0;
        }
        remaining = value;
        break;
      }
      case "spin-started":
        ensure(phase === "consumed", "Invalid symbol conversion order.");
        phase = "spinning";
        break;
      case "grid-revealed":
      case "cells-revealed":
        ensure(phase === "spinning", "Invalid symbol conversion order.");
        grid = payload.columns;
        counted = false;
        phase = "revealed";
        break;
      case "grid-transformed":
        ensure(
          phase === "revealed" &&
            JSON.stringify(payload.before) === JSON.stringify(grid),
          "Symbol conversion does not continue from the revealed grid.",
        );
        grid = payload.after;
        if (payload.operation === "forced-grid") break;
        ensure(
          payload.operation === "symbol-convert" &&
            payload.action === "symbol-convert" &&
            crossed === 0 &&
            stageOf(progress ?? 0) > 0 &&
            payload.drawSequences.length === 0 &&
            payload.held.length === 0 &&
            payload.collected === 0n &&
            payload.heldCells === undefined &&
            payload.lockedValues === undefined &&
            payload.reelMoves === undefined &&
            payload.subtotal === undefined &&
            payload.markerCount === undefined,
          "Invalid symbol conversion.",
        );
        checkConverted(payload.before, payload.after, payload.positions);
        phase = "converted";
        break;
      case "win-rules-evaluated":
        ensure(
          (phase === "revealed" || phase === "converted") && crossed === 0,
          "Invalid symbol conversion order.",
        );
        owed = payload.candidates.filter(
          ({ disposition }) => disposition === "accepted",
        );
        phase = "ready";
        break;
    }
  }
  // A hard cap follows a real credit, so it never ends a spin or a start early.
  // Only it may leave later wins of that spin without their credit.
  const completion = events.at(-1)?.payload;
  const capped =
    completion?.kind === "round-completed" && completion.reason === "hard-cap";
  ensure(
    progress !== undefined && phase === "ready" && crossed === 0,
    "Incomplete symbol conversion spin.",
  );
  ensure(
    capped ? events.at(-2)?.payload.kind === "award-applied" : !owed.length,
    "Missing symbol conversion credit.",
  );
}
