import { mustPass } from "mechanaria-engine-core/contract";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";

/** Turns a recorded round into a losing round with the exact same stops and grid. */
export function makeLossFrom(base: RecordedRound): RecordedRound {
  const events: RecordedRound["events"][number][] = [];
  let sequence = 0;
  for (const event of base.events) {
    if (event.payload.kind === "award-applied") continue;
    if (event.payload.kind === "win-rules-evaluated") {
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

  const winEval = base.events.find(
    (e) => e.payload.kind === "win-rules-evaluated",
  );
  const acceptedCount =
    winEval && winEval.payload.kind === "win-rules-evaluated"
      ? winEval.payload.candidates.filter((c) => c.disposition === "accepted")
          .length
      : 0;

  const sharesFor = (amounts: readonly bigint[]): bigint[] => {
    let allocated = 0n;
    return amounts.map((amount, index) => {
      const remaining = amounts.length - index - 1;
      if (remaining === 0) return targetTotal - allocated;
      const raw =
        oldTotal > 0n ? quantize((amount * targetTotal) / oldTotal) : 0n;
      const maxHere = targetTotal - allocated - BigInt(remaining) * unit;
      const share = raw < unit ? unit : raw > maxHere ? maxHere : raw;
      allocated += share;
      return share;
    });
  };

  let candidateShares: bigint[] = [];
  const events = base.events.map((event) => {
    if (event.payload.kind !== "win-rules-evaluated") return event;
    const candidates = event.payload.candidates.map((c) => ({ ...c }));
    const accepted = candidates.filter((c) => c.disposition === "accepted");
    candidateShares = sharesFor(accepted.map((c) => BigInt(c.amount)));
    accepted.forEach((candidate, index) => {
      const share = String(candidateShares[index] ?? 0n);
      candidate.amount = share;
      candidate.base = share;
      if (overrideRuleId) candidate.ruleId = overrideRuleId;
    });
    return { ...event, payload: { ...event.payload, candidates } };
  });

  const awardIndices = events
    .map((e, i) => (e.payload.kind === "award-applied" ? i : -1))
    .filter((i) => i >= 0);
  const awardShares =
    awardIndices.length === acceptedCount
      ? candidateShares
      : sharesFor(awardIndices.map((i) => BigInt(events[i]!.delta)));

  let running = 0n;
  let awardCursor = 0;
  const updatedEvents = events.map((event, index) => {
    if (event.payload.kind === "award-applied") {
      const delta = awardShares[awardCursor++] ?? 0n;
      running += delta;
      const deltaStr = String(delta);
      return {
        ...event,
        delta: deltaStr,
        runningTotal: String(running),
        payload: { ...event.payload, requested: deltaStr },
      };
    }
    if (
      awardIndices.length > 0 &&
      index > awardIndices[awardIndices.length - 1]!
    ) {
      return { ...event, runningTotal: target };
    }
    return event;
  });

  return mustPass(
    "Scaled round",
    checkRecordedRound({ ...base, total: target, events: updatedEvents }),
  );
}
