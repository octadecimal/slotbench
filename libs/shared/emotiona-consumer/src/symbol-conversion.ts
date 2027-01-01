import type { JsonArray, JsonObject, JsonValue } from "./canonical-json.js";
import {
  asJsonArray,
  asJsonObject,
  asString,
  assertExactKeys,
} from "./parse-helpers.js";
import type { SymbolConversion } from "./types.js";

export const CONVERSION_OPERATION = "symbol-convert";
const TRIGGER_MARKERS = 3;
const SPINS = 8;
const STAGE_MARKERS = 3;
const STAGES = 4;
const STAGE_SPINS = 2;

/** Read the one Free Spins feature of a symbol conversion definition. */
export function parseSymbolConversion(
  feature: JsonObject,
  baseSymbols: readonly string[],
  featureSymbols: readonly string[],
): SymbolConversion {
  assertExactKeys(feature, ["modeId", "priority", "trigger", "behavior"]);
  const behavior = asJsonObject(feature["behavior"], "feature behavior");
  assertExactKeys(behavior, ["kind", "sources", "destination"]);
  const trigger = asJsonObject(feature["trigger"], "feature trigger");
  assertExactKeys(trigger, ["symbolId", "from", "entryThreshold", "timing"]);
  if (
    trigger["entryThreshold"] !== TRIGGER_MARKERS ||
    trigger["timing"] !== "initial"
  ) {
    throw new Error(
      "symbol conversion requires three markers on the paid grid",
    );
  }
  const marker = asString(trigger["symbolId"], "conversion marker");
  const sources = asJsonArray(behavior["sources"], "conversion sources").map(
    (source) => asString(source, "conversion source"),
  );
  const destination = asString(
    behavior["destination"],
    "conversion destination",
  );
  const chosen = [...sources, destination, marker];
  if (
    sources.length !== STAGES ||
    new Set(chosen).size !== chosen.length ||
    chosen.some((symbol) => !featureSymbols.includes(symbol)) ||
    !baseSymbols.includes(marker)
  ) {
    throw new Error("invalid symbol conversion symbols");
  }
  return { marker, sources, destination };
}

/** Recount markers and rebuild every converted grid from the reveals. */
export function verifySymbolConversionRound(
  events: JsonArray,
  conversion: SymbolConversion,
) {
  const payloads = events.map((value) =>
    asJsonObject(
      asJsonObject(value, "symbol conversion event")["payload"],
      "symbol conversion payload",
    ),
  );
  const completion = payloads.at(-1);
  const hardCap = completion?.["reason"] === "hard-cap";
  let cursor = 0;
  // The shared ledger checks require a hard cap to end right at the cap.
  const capped = () => hardCap && cursor === payloads.length - 1;
  const next = (kind: string): JsonObject => {
    const payload = payloads[cursor];
    if (payload?.["kind"] !== kind) {
      throw new Error(`expected ${kind} in symbol conversion ledger`);
    }
    cursor += 1;
    return payload;
  };
  const set = (id: string, value: number | string) => {
    const payload = next("variable-set");
    const written = asJsonObject(payload["value"], "variable-set.value");
    if (payload["id"] !== id || written["value"] !== value) {
      throw new Error(`symbol conversion disagrees on ${id}`);
    }
  };
  const reveal = (): (string | null)[][] => {
    next("spin-started");
    while (payloads[cursor]?.["kind"] === "drawn") cursor += 1;
    const payload = next("grid-revealed");
    return asJsonArray(payload["columns"], "revealed columns").map((reel) =>
      asJsonArray(reel, "revealed reel").map((cell) =>
        cell === null ? null : asString(cell, "revealed symbol"),
      ),
    );
  };
  const evaluate = () => {
    const evaluation = next("win-rules-evaluated");
    const wins = asJsonArray(evaluation["candidates"], "conversion candidates")
      .map((candidate) => asJsonObject(candidate, "conversion candidate"))
      .filter((candidate) => candidate["disposition"] === "accepted");
    for (const win of wins) {
      if (capped()) return;
      const award = next("award-applied");
      if (award["id"] !== win["id"] || award["requested"] !== win["amount"]) {
        throw new Error("conversion credit disagrees with the winning grid");
      }
    }
  };
  const markers = (grid: readonly (readonly (string | null)[])[]) =>
    grid.flat().filter((cell) => cell === conversion.marker).length;

  next("round-started");
  const paid = reveal();
  evaluate();
  if (!capped() && markers(paid) >= TRIGGER_MARKERS) {
    next("feature-entered");
    set("spins-remaining", SPINS);
    set("counter-mode", "symbol-conversion");
    set("next-multiplier", 1);
    set("current-multiplier", 1);
    set("conversion-progress", 0);
    let remaining = SPINS;
    let progress = 0;
    while (remaining > 0 && !capped()) {
      remaining -= 1;
      set("spins-remaining", remaining);
      const grid = reveal();
      const count = Math.min(progress + markers(grid), STAGE_MARKERS * STAGES);
      const crossed =
        Math.floor(count / STAGE_MARKERS) -
        Math.floor(progress / STAGE_MARKERS);
      if (count !== progress) set("conversion-progress", count);
      progress = count;
      if (crossed > 0) {
        remaining += crossed * STAGE_SPINS;
        set("spins-remaining", remaining);
      }
      convert(grid, Math.floor(progress / STAGE_MARKERS));
      evaluate();
    }
    if (!capped()) next("feature-exited");
  }
  next("round-completed");
  if (cursor !== payloads.length) {
    throw new Error("extra symbol conversion events");
  }

  function convert(
    before: readonly (readonly (string | null)[])[],
    stage: number,
  ) {
    const unlocked = new Set(conversion.sources.slice(0, stage));
    const positions: number[][] = [];
    const after = before.map((reel, column) =>
      reel.map((cell, row) => {
        if (cell === null || !unlocked.has(cell)) return cell;
        positions.push([column, row]);
        return conversion.destination;
      }),
    );
    if (positions.length === 0) return;
    const move = next("grid-transformed");
    const differs = (left: JsonValue | undefined, right: unknown) =>
      JSON.stringify(left) !== JSON.stringify(right);
    if (
      move["operation"] !== CONVERSION_OPERATION ||
      move["action"] !== CONVERSION_OPERATION ||
      move["collected"] !== "0" ||
      differs(move["before"], before) ||
      differs(move["after"], after) ||
      differs(move["positions"], positions) ||
      asJsonArray(move["held"], "held cells").length !== 0 ||
      asJsonArray(move["drawSequences"], "conversion draws").length !== 0 ||
      Object.hasOwn(move, "heldCells") ||
      Object.hasOwn(move, "lockedValues")
    ) {
      throw new Error("conversion disagrees with the unlocked symbol types");
    }
  }
}
