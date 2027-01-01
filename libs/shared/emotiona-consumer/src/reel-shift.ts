import type { JsonArray, JsonValue } from "./canonical-json.js";
import { isCellActive } from "./layout.js";
import {
  asJsonArray,
  asJsonObject,
  asString,
  asU32,
  assertExactKeys,
} from "./parse-helpers.js";
import type {
  GridDimensions,
  GridLayout,
  ReelMove,
  ReelShift,
} from "./types.js";

export function readReelMoves(value: JsonValue | undefined): ReelMove[] {
  return asJsonArray(value, "reel moves").map((value) => {
    const move = asJsonArray(value, "reel move");
    if (move.length !== 3) throw new Error("invalid reel move");
    return [
      asU32(move[0], "reel"),
      asU32(move[1], "original stop"),
      asU32(move[2], "final stop"),
    ];
  });
}

export function parseReelShift(
  value: JsonValue | undefined,
  source: JsonValue | undefined,
  symbols: readonly string[],
  dimensions: GridDimensions,
  layout: GridLayout | undefined,
): ReelShift {
  const config = asJsonObject(value, "reel shift grid effects");
  assertExactKeys(config, ["repeat", "limit", "actions", "reelShift"]);
  if (
    config["repeat"] !== "none" ||
    config["limit"] !== 0 ||
    asJsonArray(config["actions"], "grid actions").length !== 0
  ) {
    throw new Error("reel shift excludes repeats and other grid actions");
  }
  const shift = asJsonObject(config["reelShift"], "reelShift");
  assertExactKeys(shift, ["marker", "reels"]);
  const marker = asString(shift["marker"], "reel shift marker");
  const reels = asJsonArray(shift["reels"], "eligible reels").map((value) =>
    asU32(value, "eligible reel"),
  );
  if (
    !symbols.includes(marker) ||
    reels.length === 0 ||
    reels.some(
      (reel, i) => reel >= dimensions.reels || (i > 0 && reel <= reels[i - 1]!),
    )
  ) {
    throw new Error("invalid reel shift marker or eligible reels");
  }
  const strips = asJsonArray(source, "cyclic strips").map((value) =>
    asJsonArray(value, "cyclic strip").map((symbol) =>
      asString(symbol, "strip symbol"),
    ),
  );
  const enabled = new Set(symbols);
  if (
    strips.length !== dimensions.reels ||
    strips.some(
      (strip) =>
        strip.length === 0 ||
        strip.length > 4096 ||
        strip.some((symbol) => !enabled.has(symbol)),
    )
  ) {
    throw new Error("invalid reel shift strips");
  }
  for (let reel = 0; reel < dimensions.reels; reel += 1) {
    for (let row = 1; row < dimensions.rows; row += 1) {
      if (
        isCellActive(layout, dimensions, reel, row) &&
        !isCellActive(layout, dimensions, reel, row - 1)
      ) {
        throw new Error(
          "reel shift requires contiguous active rows from the top",
        );
      }
    }
  }
  return { marker, reels, strips };
}

/** Rebuild each window from the frozen strips and one recorded draw per reel. */
export function verifyReelShiftRound(
  events: JsonArray,
  shift: ReelShift,
  dimensions: GridDimensions,
  layout: GridLayout | undefined,
) {
  let cursor = 0;
  const next = (kind: string) => {
    const event = asJsonObject(events[cursor], "reel shift event");
    const payload = asJsonObject(event["payload"], "reel shift payload");
    if (payload["kind"] !== kind)
      throw new Error(`expected ${kind} in reel shift ledger`);
    cursor += 1;
    return payload;
  };
  const completion = asJsonObject(
    asJsonObject(events.at(-1), "round completion")["payload"],
    "round completion payload",
  );
  const hardCap = completion["reason"] === "hard-cap";
  const start = next("round-started");
  if (
    Object.hasOwn(start, "wagerMode") ||
    Object.hasOwn(start, "entryCounter")
  ) {
    throw new Error("reel shift requires ordinary base play");
  }
  next("spin-started");
  const stops = shift.strips.map((strip, reel) => {
    const draw = next("drawn");
    if (draw["id"] !== `reel-${reel}` || draw["bound"] !== strip.length) {
      throw new Error("reel shift draw disagrees with the frozen strip");
    }
    return asU32(draw["value"], "drawn stop");
  });
  const grid = (currentStops: readonly number[]) =>
    shift.strips.map((strip, reel) =>
      Array.from({ length: dimensions.rows }, (_, row) =>
        isCellActive(layout, dimensions, reel, row)
          ? strip[(currentStops[reel]! + row) % strip.length]!
          : null,
      ),
    );
  const before = grid(stops);
  const reveal = next("grid-revealed");
  if (
    JSON.stringify(reveal["stops"]) !== JSON.stringify(stops) ||
    JSON.stringify(reveal["columns"]) !== JSON.stringify(before) ||
    Object.hasOwn(reveal, "heldCells") ||
    Object.hasOwn(reveal, "lockedValues")
  ) {
    throw new Error("reel shift reveal disagrees with the frozen strips");
  }

  const evaluate = () => {
    const sequence = cursor;
    const evaluation = next("win-rules-evaluated");
    const wins = asJsonArray(evaluation["candidates"], "reel shift candidates")
      .map((candidate) => asJsonObject(candidate, "reel shift candidate"))
      .filter((candidate) => candidate["disposition"] === "accepted");
    for (const win of wins) {
      if (hardCap && cursor === events.length - 1) return;
      const award = next("award-applied");
      if (
        !asString(win["id"], "candidate ID").startsWith(`grid-${sequence}.`) ||
        award["id"] !== win["id"] ||
        award["requested"] !== win["amount"]
      ) {
        throw new Error(
          "reel shift credit disagrees with the evaluated candidate",
        );
      }
    }
  };
  evaluate();
  if (!(hardCap && cursor === events.length - 1)) {
    const shiftedStops = [...stops];
    const moves: ReelMove[] = [];
    const positions: number[][] = [];
    for (const reel of shift.reels) {
      const strip = shift.strips[reel]!;
      const original = stops[reel]!;
      const preceding = (original + strip.length - 1) % strip.length;
      if (strip[preceding] !== shift.marker) continue;
      moves.push([reel, original, preceding]);
      shiftedStops[reel] = preceding;
      for (let row = 0; row < dimensions.rows; row += 1) {
        if (before[reel]![row] !== null) positions.push([reel, row]);
      }
    }
    if (moves.length > 0) {
      const move = next("grid-transformed");
      if (
        move["operation"] !== "reel-shift" ||
        move["action"] !== "reel-shift" ||
        move["collected"] !== "0" ||
        JSON.stringify(move["before"]) !== JSON.stringify(before) ||
        JSON.stringify(move["after"]) !== JSON.stringify(grid(shiftedStops)) ||
        JSON.stringify(move["reelMoves"]) !== JSON.stringify(moves) ||
        JSON.stringify(move["positions"]) !== JSON.stringify(positions) ||
        asJsonArray(move["held"], "held cells").length !== 0 ||
        asJsonArray(move["drawSequences"], "shift draws").length !== 0
      ) {
        throw new Error("reel shift moves disagree with the frozen strips");
      }
      evaluate();
    }
  }
  next("round-completed");
  if (cursor !== events.length) throw new Error("extra reel shift events");
}
