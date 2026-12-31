import { mustPass } from "mechanaria-engine-core/contract";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";

/**
 * Turns a recorded round into a losing round with the exact same stops and grid, the same
 * opening if it has one, and no falls.
 */
export function makeLossFrom(base: RecordedRound): RecordedRound {
  const events: RecordedRound["events"][number][] = [];
  let sequence = 0;
  let clearedFirstEval = false;
  for (const event of base.events) {
    if (event.payload.kind === "round-completed") {
      events.push({
        ...event,
        sequence: sequence++,
        delta: "0",
        runningTotal: "0",
      });
      continue;
    }
    if (clearedFirstEval) continue;
    if (event.payload.kind === "award-applied") continue;
    if (event.payload.kind === "win-rules-evaluated") {
      clearedFirstEval = true;
      events.push({
        ...event,
        sequence: sequence++,
        delta: "0",
        runningTotal: "0",
        payload: { kind: "win-rules-evaluated", candidates: [] },
      });
      continue;
    }
    events.push({
      ...event,
      sequence: sequence++,
      delta: "0",
      runningTotal: "0",
    });
  }
  return mustPass(
    "Loss round",
    checkRecordedRound({ ...base, total: "0", events }),
  );
}

/** Scales a recorded winning round's awards to `targetTotal` in exact minor units for `bet`. */
export function scaleRound(
  base: RecordedRound,
  targetTotal: bigint,
  bet: bigint,
  overrideRuleId?: string,
): RecordedRound {
  const target = String(targetTotal);
  const oldTotal = BigInt(base.total);
  const wager = BigInt(base.wager);
  const unit = wager % bet === 0n ? wager / bet : 1n;
  const quantize = (value: bigint) => (value / unit) * unit;

  const sharesFor = (amounts: readonly bigint[]): bigint[] => {
    let allocated = 0n;
    return amounts.map((amount, index) => {
      const remaining = amounts.length - index - 1;
      if (remaining === 0) return targetTotal - allocated;
      const raw =
        oldTotal > 0n ? quantize((amount * targetTotal) / oldTotal) : 0n;
      const maxHere = targetTotal - allocated - BigInt(remaining) * unit;
      const fallbackUpper = targetTotal - allocated - BigInt(remaining);
      const upper =
        maxHere > 0n ? maxHere : fallbackUpper > 0n ? fallbackUpper : 0n;
      const floor = unit <= upper ? unit : fallbackUpper >= 1n ? 1n : 0n;
      const share = raw < floor ? floor : raw > upper ? upper : raw;
      allocated += share;
      return share;
    });
  };

  let currentEvalIndex = -1;
  const acceptedKeys = new Set<string>();
  const awardedKeys = new Set<string>();
  const allAcceptedAmounts: bigint[] = [];
  for (const [index, event] of base.events.entries()) {
    if (event.payload.kind === "win-rules-evaluated") {
      currentEvalIndex = index;
      for (const candidate of event.payload.candidates) {
        if (candidate.disposition === "accepted") {
          acceptedKeys.add(`${index}:${candidate.id}`);
          allAcceptedAmounts.push(BigInt(candidate.amount));
        }
      }
    } else if (event.payload.kind === "award-applied") {
      if (BigInt(event.delta) < BigInt(event.payload.requested)) {
        throw new Error(
          "Cannot scale a round where a cap left a win partly or wholly unpaid.",
        );
      }
      awardedKeys.add(`${currentEvalIndex}:${event.payload.id}`);
    }
  }
  if (
    acceptedKeys.size !== awardedKeys.size ||
    [...acceptedKeys].some((key) => !awardedKeys.has(key))
  ) {
    throw new Error(
      "Cannot scale a round where a cap left a win partly or wholly unpaid.",
    );
  }

  const candidateShares = sharesFor(allAcceptedAmounts);
  const shareByKey = new Map<string, bigint>();
  let candidateCursor = 0;

  const events = base.events.map((event, index) => {
    if (event.payload.kind !== "win-rules-evaluated") return event;
    const candidates = event.payload.candidates.map((c) => {
      if (c.disposition !== "accepted") return { ...c };
      const share = candidateShares[candidateCursor++] ?? 0n;
      shareByKey.set(`${index}:${c.id}`, share);
      const shareStr = String(share);
      return {
        ...c,
        amount: shareStr,
        base: shareStr,
        ...(overrideRuleId && { ruleId: overrideRuleId }),
      };
    });
    return { ...event, payload: { ...event.payload, candidates } };
  });

  let running = 0n;
  let evalIndex = -1;
  const updatedEvents = events.map((event, index) => {
    if (event.payload.kind === "win-rules-evaluated") {
      evalIndex = index;
      return { ...event, runningTotal: String(running) };
    }
    if (event.payload.kind === "award-applied") {
      const delta = shareByKey.get(`${evalIndex}:${event.payload.id}`) ?? 0n;
      running += delta;
      const deltaStr = String(delta);
      return {
        ...event,
        delta: deltaStr,
        runningTotal: String(running),
        payload: { ...event.payload, requested: deltaStr },
      };
    }
    return { ...event, runningTotal: String(running) };
  });

  return mustPass(
    "Scaled round",
    checkRecordedRound({ ...base, total: target, events: updatedEvents }),
  );
}
