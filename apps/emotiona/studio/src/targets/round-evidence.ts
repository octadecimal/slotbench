import { conversionStageMarkers } from "../round-contract/composed";
import {
  composedEvaluatorVersion,
  maxComposedSteps,
} from "../round-contract/composed";
import { freeSpinsVersion } from "../round-contract/free-spins";
import { resolveLines } from "../round-contract/resolution";
import { readSeededRound } from "../round-contract/seeded";
import type { ExpectedRoundExecution } from "../round-contract/seeded";
import { array, ensure, object } from "../round-contract/wire";
import { reportUnauthenticated } from "../auth/client";
import type { TargetRound } from "../model/round-partitions";

const maxSeeds = 32;
const defaultMaxSteps = 4096;

export function isFreeSpinsAuthoring(authoring: string) {
  const draft: unknown = JSON.parse(authoring);
  if (
    typeof draft !== "object" ||
    draft === null ||
    !("evaluatorVersion" in draft)
  )
    return false;
  if (draft.evaluatorVersion === freeSpinsVersion) return true;
  return (
    draft.evaluatorVersion === composedEvaluatorVersion &&
    "features" in draft &&
    Array.isArray(draft.features) &&
    draft.features.length > 0
  );
}

export function maxRoundEvidenceSteps(authoring: string): number {
  const draft: unknown = JSON.parse(authoring);
  if (
    typeof draft === "object" &&
    draft !== null &&
    "evaluatorVersion" in draft &&
    draft.evaluatorVersion === composedEvaluatorVersion
  )
    return maxComposedSteps;
  return defaultMaxSteps;
}

export function seedHex(value: unknown) {
  return array(
    value,
    (byte) => {
      ensure(
        typeof byte === "number" &&
          Number.isInteger(byte) &&
          byte >= 0 &&
          byte <= 255,
        "Invalid seed byte.",
      );
      return byte.toString(16).padStart(2, "0");
    },
    32,
  ).join("");
}

export function targetSeeds(value: string) {
  const inputs = value.trim().split(/[\s,]+/u);
  ensure(inputs.length <= maxSeeds, "Enter at most 32 seeds.");
  const seeds = inputs.map((input) => {
    if (/^[0-9a-f]{64}$/iu.test(input)) return input.toLowerCase();
    ensure(
      /^\d{1,10}$/u.test(input) && BigInt(input) <= 0xffff_ffffn,
      "Enter decimal seeds from 0 to 4294967295 or 64-digit hexadecimal seeds.",
    );
    return BigInt(input).toString(16).padStart(64, "0");
  });
  return [...new Set(seeds)];
}

export async function readTargetRound(
  value: unknown,
  expected?: ExpectedRoundExecution,
) {
  const { events, maximumReturn } = readSeededRound(value, expected);
  const hasDimensions =
    typeof value === "object" &&
    value !== null &&
    "dimensions" in value &&
    value.dimensions !== undefined;
  const wire = object(
    value,
    `version streamVersion evaluatorVersion${hasDimensions ? " dimensions" : ""} snapshotId seed wager rules total events${maximumReturn ? " maximumReturn" : ""}`,
  );
  ensure(
    wire.evaluatorVersion === freeSpinsVersion ||
      wire.evaluatorVersion === composedEvaluatorVersion,
    "Targets needs evaluator 5 or 8 evidence.",
  );
  const isV8 = wire.evaluatorVersion === composedEvaluatorVersion;
  const seed = seedHex(wire.seed);

  let base = 0n;
  let bonus = 0n;
  let visits = 0;
  let extensions = 0;
  let candidates: Extract<
    (typeof events)[number]["payload"],
    { kind: "win-rules-evaluated" }
  >["candidates"] = [];
  let grid: (string | null)[][] = [];
  let collection:
    | { id: string; action: string; positions: readonly [number, number][] }
    | undefined;
  const entrySeqs: number[] = [];
  const counterModes: (string | undefined)[] = [];
  const lockedActions = new Map<string, string>();
  let wins: string[] = [];
  const spins: string[] = [];
  const tags = new Set<string>();
  let shiftedGrid = false;
  const dropRound = events.some(
    ({ payload }) =>
      payload.kind === "grid-transformed" &&
      payload.operation === "symbol-leave",
  );
  let laterBoard = false;
  const dropBoard = () => (laterBoard ? "Later boards" : "Opening board");
  for (const { sequence, payload, modePath, delta } of events) {
    switch (payload.kind) {
      case "feature-entered":
        visits += 1;
        entrySeqs.push(sequence);
        counterModes.push(undefined);
        lockedActions.clear();
        break;
      case "feature-exited":
        entrySeqs.pop();
        counterModes.pop();
        lockedActions.clear();
        break;
      case "grid-revealed":
      case "cells-revealed":
        grid = payload.columns;
        collection = undefined;
        break;
      case "grid-transformed":
        grid = payload.after;
        if (payload.operation === "reel-shift") shiftedGrid = true;
        if (payload.operation === "symbol-fall") laterBoard = true;
        if (payload.lockedValues) {
          for (const [[col, row]] of payload.lockedValues) {
            const key = `${col},${row}`;
            if (!lockedActions.has(key)) lockedActions.set(key, payload.action);
          }
        }
        collection =
          payload.collected > 0n
            ? {
                id: `grid-${sequence}.collection`,
                action: payload.action,
                positions: payload.positions,
              }
            : undefined;
        break;
      case "variable-set":
        if (
          payload.scope === "feature" &&
          payload.id === "counter-mode" &&
          payload.value.type === "text"
        ) {
          if (counterModes.length > 0)
            counterModes[counterModes.length - 1] = payload.value.value;
        }
        if (
          payload.scope === "feature" &&
          payload.id === "spins-remaining" &&
          payload.value.type === "counter" &&
          payload.previous?.type === "counter" &&
          payload.value.value > payload.previous.value
        ) {
          if (!isV8 || counterModes.at(-1) === "additive") extensions += 1;
          // A conversion grants spins at a stage, which is not a retrigger.
          if (counterModes.at(-1) === "symbol-conversion")
            tags.add(
              `Conversion · ${payload.value.value - payload.previous.value} spins added`,
            );
        }
        if (
          payload.scope === "feature" &&
          payload.id === "conversion-progress" &&
          payload.value.type === "counter"
        ) {
          const stage = Math.floor(
            payload.value.value / conversionStageMarkers,
          );
          for (let reached = 1; reached <= stage; reached += 1)
            tags.add(`Conversion · stage ${reached}`);
        }
        break;
      case "win-rules-evaluated":
        if (wins.length > 0) spins.push(wins.join(" + "));
        wins = [];
        candidates = payload.candidates;
        break;
      case "award-applied": {
        if (delta === 0n) break;
        const inFeature = modePath.length > 1;
        if (inFeature) bonus += delta;
        else base += delta;
        const scopeLabel = inFeature
          ? isV8
            ? (modePath.at(-1) ?? "Feature")
            : "Free Spins"
          : shiftedGrid
            ? "Shifted reel grid"
            : dropRound
              ? dropBoard()
              : "Base";
        const win = candidates.find(({ id }) => id === payload.id);
        if (win) {
          tags.add("Symbol · " + win.symbolId);
          tags.add("Rule · " + win.ruleId);
          const positions = win.positions
            .map(([reel, row]) => `${reel + 1}.${row + 1}`)
            .join(" ");
          let part = "";
          if (dropRound) {
            const difference = payload.requested < win.amount;
            tags.add(dropBoard());
            tags.add(difference ? "Longer-run difference" : "First line pay");
            if (difference) part = " · longer-run difference";
          }
          const waysSuffix =
            win.ways !== undefined ? ` ×${win.ways.toString()}` : "";
          wins.push(
            `${scopeLabel} · ${win.ruleId} · ${win.symbolId}${waysSuffix} (${positions})${part}`,
          );
          break;
        }
        if (collection && collection.id === payload.id) {
          tags.add("Rule · " + collection.action);
          if (dropRound) {
            tags.add(dropBoard());
            tags.add("Symbol collection");
          }
          const positions = collection.positions
            .map(([reel, row]) => `${reel + 1}.${row + 1}`)
            .join(" ");
          wins.push(
            `${scopeLabel} · ${collection.action} · collect (${positions})`,
          );
          break;
        }
        const entrySeq = entrySeqs.at(-1);
        if (
          entrySeq !== undefined &&
          payload.id === `feat-${entrySeq}-full-grid`
        ) {
          tags.add("Rule · full-grid-bonus");
          wins.push(`${scopeLabel} · full-grid-bonus`);
          break;
        }
        if (entrySeq !== undefined) {
          const lockPrefix = `feat-${entrySeq}-lock-`;
          if (payload.id.startsWith(lockPrefix)) {
            const coords = payload.id.slice(lockPrefix.length).split("-");
            if (coords.length === 2) {
              const col = Number(coords[0]);
              const row = Number(coords[1]);
              const action = lockedActions.get(`${col},${row}`);
              if (action !== undefined) {
                const symbol = grid[col]?.[row] ?? null;
                if (symbol) tags.add("Symbol · " + symbol);
                tags.add("Rule · " + action);
                wins.push(
                  `${scopeLabel} · ${action}${symbol ? ` · ${symbol}` : ""} (${col + 1}.${row + 1})`,
                );
                break;
              }
            }
          }
        }
        ensure(false, "Missing credited win pattern.");
      }
    }
  }
  if (wins.length > 0) spins.push(wins.join(" + "));
  ensure(
    base + bonus === events.at(-1)?.runningTotal,
    "Round attribution does not conserve awards.",
  );
  const patternLabel = spins.join(" → ") || "No credited wins";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(patternLabel),
  );
  const round: TargetRound = {
    seed,
    base,
    bonus,
    visits,
    extensions,
    pattern: seedHex(Array.from(new Uint8Array(digest))),
    patternLabel,
    tags: [...tags].sort(),
  };
  return { round, snapshotId: wire.snapshotId, maximumReturn };
}

export async function loadRoundEvidence(
  authoring: string,
  seeds: readonly string[],
  cap: bigint | null,
  stepLimit: number,
  signal: AbortSignal,
  expected?: { snapshotId: string; payouts: ReadonlyMap<string, bigint> },
) {
  const rounds: TargetRound[] = [];
  const interrupted: string[] = [];
  const oversized: string[] = [];
  const excluded: { seed: string; rawAward: bigint }[] = [];
  const draft: unknown = JSON.parse(authoring);
  const rules = { cap: cap?.toString() ?? null, stepLimit };
  const { mathHash, maximumReturnPolicy } = await resolveLines(authoring);
  const execution = { cap, stepLimit, policy: maximumReturnPolicy };
  for (const seed of seeds) {
    const bytes = Array.from({ length: 32 }, (_, index) =>
      Number.parseInt(seed.slice(index * 2, index * 2 + 2), 16),
    );
    const response = await fetch("/api/studio/seeded-round", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draft, seed: bytes, rules }),
      signal,
    });
    if (response.status === 401 && !signal.aborted) reportUnauthenticated();
    if (!response.ok) {
      const problem: unknown = await response.json().catch(() => null);
      const code =
        typeof problem === "object" &&
        problem !== null &&
        "error" in problem &&
        typeof problem.error === "object" &&
        problem.error !== null &&
        "code" in problem.error
          ? problem.error.code
          : undefined;
      if (response.status === 422 && code === "round_step_limit") {
        interrupted.push(seed);
        continue;
      }
      if (response.status === 500 && code === "response_too_large") {
        oversized.push(seed);
        continue;
      }
      throw new Error(
        "Could not replay these seeds with the current game and execution rules.",
      );
    }
    const evidence = await readTargetRound(await response.json(), execution);
    if (expected && evidence.snapshotId !== expected.snapshotId)
      throw new Error("The selected generation run uses different game math.");
    ensure(
      evidence.snapshotId === mathHash && evidence.round.seed === seed,
      "Round evidence does not match the request.",
    );
    if (evidence.maximumReturn?.poolEligible === false) {
      ensure(
        !expected,
        "A retained seed is excluded by the maximum return policy.",
      );
      excluded.push({ seed, rawAward: evidence.maximumReturn.rawAward });
      continue;
    }
    if (
      expected &&
      evidence.round.base + evidence.round.bonus !== expected.payouts.get(seed)
    )
      throw new Error(
        "A replay payout differs from the selected generation result.",
      );
    rounds.push(evidence.round);
  }
  return { rounds, interrupted, oversized, excluded, stepLimit };
}
