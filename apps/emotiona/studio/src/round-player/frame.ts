import { defaultDimensions } from "../round-contract/composed";
import { SeededVariableState } from "../round-contract/seeded";
import type { PlaybackEvent, PlaybackPayload, RoundPlayback } from "./source";

type Variant<Kind extends PlaybackPayload["kind"]> = Extract<
  PlaybackPayload,
  { kind: Kind }
>;

export function projectFrame(playback: RoundPlayback, current: PlaybackEvent) {
  const variables = new SeededVariableState();
  let grid:
    | Variant<"grid-revealed" | "cells-revealed">
    | { columns: (string | null)[][] }
    | undefined;
  const spinHeld = new Set<string>();
  const featureHeld = new Set<string>();
  const lockedValues = new Map<string, bigint>();
  let reveal = -1;
  let wins: Variant<"wins-evaluated">["wins"] = [];
  let candidates: Variant<"win-rules-evaluated">["candidates"] = [];
  let lastTransform: Variant<"grid-transformed"> | undefined;
  let removedFromCascade = new Set<string>();
  const featureEntrySeqs: number[] = [];

  for (const { sequence, payload } of playback.events) {
    if (sequence > current.sequence) break;
    switch (payload.kind) {
      case "grid-revealed":
      case "cells-revealed":
        grid = payload;
        reveal = sequence;
        wins = [];
        candidates = [];
        lastTransform = undefined;
        removedFromCascade = new Set<string>();
        spinHeld.clear();
        if ("heldCells" in payload && payload.heldCells !== undefined) {
          featureHeld.clear();
          for (const cell of payload.heldCells) {
            const key = String(cell.position);
            if (cell.scope === "feature") featureHeld.add(key);
            else spinHeld.add(key);
          }
        }
        if ("lockedValues" in payload && payload.lockedValues !== undefined) {
          lockedValues.clear();
          for (const [position, amount] of payload.lockedValues) {
            lockedValues.set(String(position), amount);
          }
        }
        break;
      case "grid-transformed": {
        const heldKeys = new Set<string>(
          payload.heldCells !== undefined
            ? payload.heldCells.map((cell) => String(cell.position))
            : payload.held.map((pos) => String(pos)),
        );
        removedFromCascade =
          payload.operation === "cascade"
            ? new Set(
                candidates
                  .filter(({ disposition }) => disposition === "accepted")
                  .flatMap(({ positions }) =>
                    positions.map(([reel, row]) => `${reel},${row}`),
                  )
                  .filter((key) => !heldKeys.has(key)),
              )
            : new Set<string>();
        grid = { columns: payload.after };
        reveal = sequence;
        candidates = [];
        lastTransform = payload;
        if (payload.heldCells !== undefined) {
          spinHeld.clear();
          featureHeld.clear();
          for (const cell of payload.heldCells) {
            const key = String(cell.position);
            if (cell.scope === "feature") featureHeld.add(key);
            else spinHeld.add(key);
          }
        } else {
          spinHeld.clear();
          for (const position of payload.held) {
            spinHeld.add(String(position));
          }
        }
        if (payload.lockedValues !== undefined) {
          lockedValues.clear();
          for (const [position, amount] of payload.lockedValues) {
            lockedValues.set(String(position), amount);
          }
        }
        break;
      }
      case "wins-evaluated":
        wins = payload.wins;
        break;
      case "win-rules-evaluated":
        candidates = payload.candidates;
        break;
      case "spin-started":
        variables.startSpin();
        break;
      case "feature-entered":
        variables.enterFeature();
        featureEntrySeqs.push(sequence);
        spinHeld.clear();
        featureHeld.clear();
        lockedValues.clear();
        break;
      case "feature-exited":
        // Clear feature-scoped holds and locked coin values on feature exit.
        spinHeld.clear();
        featureHeld.clear();
        lockedValues.clear();
        // The exit is recorded before the driver pops the departing scope.
        if (sequence !== current.sequence) {
          variables.exitFeature();
          featureEntrySeqs.pop();
        }
        break;
      case "variable-set":
        variables.set(payload);
        break;
    }
  }

  const { payload } = current;
  const acceptedWins =
    payload.kind === "wins-evaluated"
      ? wins
      : payload.kind === "award-applied" && "lineId" in payload
        ? wins.filter((win) => win.lineId === payload.lineId)
        : [];
  const recordedPositions =
    payload.kind === "award-applied" && "id" in payload
      ? playback.awards.get(payload.id)
      : undefined;
  // Symbol drops pays a run once, so only lines that receive a credit light up.
  const dropRound =
    payload.kind === "win-rules-evaluated" &&
    playback.events.some(
      (event) =>
        event.payload.kind === "grid-transformed" &&
        event.payload.operation === "symbol-leave",
    );
  const isPaid = (id: string) =>
    !dropRound ||
    playback.events.some(
      (event) =>
        event.payload.kind === "award-applied" &&
        "id" in event.payload &&
        event.payload.id === id,
    );
  const ruleWins =
    payload.kind === "win-rules-evaluated"
      ? candidates.filter(
          ({ id, disposition }) => disposition === "accepted" && isPaid(id),
        )
      : payload.kind === "award-applied" && "id" in payload
        ? candidates.filter(({ id }) => id === payload.id)
        : [];
  let specialAwardPositions: Set<string> | undefined;
  if (
    payload.kind === "award-applied" &&
    "id" in payload &&
    ruleWins.length === 0 &&
    !recordedPositions
  ) {
    if (
      lastTransform &&
      lastTransform.collected > 0n &&
      payload.id === `grid-${reveal}.collection`
    ) {
      specialAwardPositions = new Set(
        lastTransform.positions.map(([reel, row]) => `${reel},${row}`),
      );
    } else {
      const entrySeq = featureEntrySeqs.at(-1);
      if (entrySeq !== undefined) {
        if (payload.id === `feat-${entrySeq}-full-grid`) {
          specialAwardPositions = new Set(lockedValues.keys());
        } else {
          const prefix = `feat-${entrySeq}-lock-`;
          if (payload.id.startsWith(prefix)) {
            const parts = payload.id.slice(prefix.length).split("-");
            if (parts.length === 2) {
              specialAwardPositions = new Set([`${parts[0]},${parts[1]}`]);
            }
          }
        }
      }
    }
  }
  const positions =
    (ruleWins.length === 0
      ? (recordedPositions ?? specialAwardPositions)
      : undefined) ??
    new Set(
      [...acceptedWins, ...ruleWins].flatMap((win) =>
        win.positions.map(([reel, row]) => `${reel},${row}`),
      ),
    );
  const dimensions =
    playback.dimensions ??
    (grid && grid.columns.length > 0
      ? { reels: grid.columns.length, rows: grid.columns[0]?.length ?? 3 }
      : defaultDimensions);
  return {
    dimensions,
    grid,
    reveal,
    forced: playback.forced.has(reveal),
    positions,
    removed:
      payload.kind === "grid-transformed" && payload.operation === "cascade"
        ? removedFromCascade
        : new Set<string>(),
    held: new Set<string>([...spinHeld, ...featureHeld]),
    spinHeld,
    featureHeld,
    lockedValues,
    variables: variables.scopes,
  };
}

export function formatAmount(amount: bigint) {
  const whole = amount / 1_000_000n;
  const fraction = (amount % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}×` : `${whole}×`;
}

export function formatReturnOnCost(payout: bigint, wager: bigint): string {
  const divisor = wager > 0n ? wager : 1_000_000n;
  const ratio = Number(payout) / Number(divisor);
  const rounded = ratio.toFixed(2).replace(/\.?0+$/u, "");
  return `${rounded || "0"}× cost`;
}

export function eventTitle(payload: PlaybackPayload) {
  switch (payload.kind) {
    case "round-started":
      return "Round starts";
    case "spin-started":
      return "Spin starts";
    case "grid-revealed":
    case "cells-revealed":
      return "Grid revealed";
    case "grid-transformed":
      if (payload.operation === "symbol-leave")
        return `Value symbols leave · ×${payload.markerCount} ${payload.markerCount === 1 ? "collector" : "collectors"}`;
      if (payload.operation === "symbol-fall") return "Symbols fall";
      if (payload.operation === "symbol-convert") return "Convert symbols";
      if (payload.reelMoves)
        return `Shift reels ${payload.reelMoves.map(([reel]) => reel + 1).join(", ")} down`;
      if (payload.markerCount !== undefined)
        return `Collect ×${payload.markerCount} visible ${payload.markerCount === 1 ? "marker" : "markers"}`;
      return `Grid action · ${payload.operation}${payload.action === payload.operation ? "" : ` · ${payload.action}`}`;
    case "drawn":
      return `Draw · ${payload.id}`;
    case "variable-set":
      return `State change · ${payload.id}`;
    case "win-rules-evaluated":
      return "Win Rules evaluated";
    case "wins-evaluated":
      return payload.wins.length ? "Accepted wins" : "No accepted wins";
    case "award-applied":
      return `Award · ${"id" in payload ? payload.id : payload.lineId}`;
    case "feature-entered":
      return "Feature entered";
    case "feature-exited":
      return "Feature exited";
    case "round-completed":
      return "reason" in payload && payload.reason === "hard-cap"
        ? "Round complete · Hard cap"
        : "Round complete";
  }
}
