import { describe, expect, it } from "vitest";

interface RoundFailure {
  readonly reason: "grid_repeat_limit" | "round_step_limit";
  readonly mathHash: string;
  readonly seedRef: string;
}

type EngineOutcome =
  | { readonly ok: true; readonly awardMicros: bigint }
  | { readonly ok: false; readonly failure: RoundFailure };

type SettlementResult =
  | {
      readonly status: "settled";
      readonly wagerId: string;
      readonly awardMicros: bigint;
    }
  | {
      readonly status: "failed";
      readonly wagerId: string;
      readonly failure: RoundFailure;
      readonly refundedMicros: bigint;
    };

interface FailureLogEntry {
  readonly wagerId: string;
  readonly failure: RoundFailure;
}

/**
 * Fake paid consumer implementing the README settlement contract:
 * - Debits stake once per unique wager ID.
 * - On engine failure (e.g. `grid_repeat_limit`), logs original wager ID + failure,
 *   returns the debited stake exactly once, pays zero award, and caches the terminal failure.
 * - On duplicate delivery / retry of the same wager ID, returns the identical failure
 *   without issuing a second refund or performing another draw.
 */
class FakePaidConsumer {
  balanceMicros: bigint;
  drawCalls = 0;
  refundCount = 0;
  readonly failureLog: FailureLogEntry[] = [];
  private readonly settled = new Map<string, SettlementResult>();

  constructor(
    initialBalanceMicros: bigint,
    private readonly executeRound: (wagerId: string) => EngineOutcome,
  ) {
    this.balanceMicros = initialBalanceMicros;
  }

  play(wagerId: string, stakeMicros: bigint): SettlementResult {
    const existing = this.settled.get(wagerId);
    if (existing !== undefined) {
      return existing;
    }
    if (this.balanceMicros < stakeMicros) {
      throw new Error("insufficient balance");
    }
    this.balanceMicros -= stakeMicros;
    this.drawCalls += 1;

    const outcome = this.executeRound(wagerId);
    if (outcome.ok) {
      this.balanceMicros += outcome.awardMicros;
      const result: SettlementResult = {
        status: "settled",
        wagerId,
        awardMicros: outcome.awardMicros,
      };
      this.settled.set(wagerId, result);
      return result;
    }

    // Terminal failure: log original wager ID + failure, refund debited stake once, pay 0 award.
    this.failureLog.push({ wagerId, failure: outcome.failure });
    this.balanceMicros += stakeMicros;
    this.refundCount += 1;
    const failed: SettlementResult = {
      status: "failed",
      wagerId,
      failure: outcome.failure,
      refundedMicros: stakeMicros,
    };
    this.settled.set(wagerId, failed);
    return failed;
  }
}

describe("Paid consumer refund-once idempotency on terminal round failure", () => {
  it("logs original wager ID and failure, refunds stake exactly once, pays no award, and makes retries idempotent", () => {
    const failure: RoundFailure = {
      reason: "grid_repeat_limit",
      mathHash: "a".repeat(64),
      seedRef: "01234567",
    };
    const consumer = new FakePaidConsumer(10_000_000n, () => ({
      ok: false,
      failure,
    }));

    const first = consumer.play("wager-001", 1_000_000n);
    expect(first).toEqual({
      status: "failed",
      wagerId: "wager-001",
      failure,
      refundedMicros: 1_000_000n,
    });
    expect(consumer.balanceMicros).toBe(10_000_000n);
    expect(consumer.drawCalls).toBe(1);
    expect(consumer.refundCount).toBe(1);
    expect(consumer.failureLog).toEqual([{ wagerId: "wager-001", failure }]);

    // Duplicate delivery / retry with the same wager ID must NOT refund again or draw again.
    const retry1 = consumer.play("wager-001", 1_000_000n);
    const retry2 = consumer.play("wager-001", 1_000_000n);
    expect(retry1).toEqual(first);
    expect(retry2).toEqual(first);
    expect(consumer.balanceMicros).toBe(10_000_000n);
    expect(consumer.drawCalls).toBe(1);
    expect(consumer.refundCount).toBe(1);
    expect(consumer.failureLog).toHaveLength(1);
  });
});
