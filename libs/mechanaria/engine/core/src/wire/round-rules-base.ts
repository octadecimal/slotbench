import type { Problem } from "../contract/index.ts";
import type { Candidate, RecordedRound } from "./round.ts";

export type RoundValidator = (round: RecordedRound) => Problem[];

/** What an award adds to the total: all of it, or what is left under the cap. */
export function underCap(total: bigint, requested: bigint, cap: string | null) {
  if (cap === null) return requested;
  const left = BigInt(cap) - total;
  return requested < left ? requested : left;
}

/**
 * Returns the first accepted candidate that was never paid before the cap was reached.
 * Emotiona pays accepted candidates in order and stops at the cap, so only candidates
 * after the one that reached the cap may remain unpaid.
 */
export function unpaidAcceptedBeforeCap(
  candidates: readonly Candidate[],
  paid: ReadonlySet<string>,
  runningAtEval: bigint,
  cap: string | null,
): Candidate | undefined {
  const capBig = cap === null ? null : BigInt(cap);
  let sim = runningAtEval;
  for (const c of candidates) {
    if (c.disposition !== "accepted") continue;
    if (capBig !== null && sim >= capBig) break;
    if (!paid.has(c.id)) return c;
    sim += underCap(sim, BigInt(c.amount), cap);
  }
  return undefined;
}

/** Rules 19 to 21 and non-cascade Rule 24 checks (used on first load when a game has no falls). */
export function roundProblemsBase({
  evaluatorVersion,
  dimensions,
  events,
  rules,
  total,
}: RecordedRound): Problem[] {
  const problems: Problem[] = [];
  const report = (rule: number, at: string, message: string) =>
    problems.push({ rule, at, message });

  if (evaluatorVersion === 8 && !dimensions) {
    report(
      24,
      "dimensions",
      "An evaluator 8 round must declare its dimensions.",
    );
  }
  if (evaluatorVersion === 4 && dimensions) {
    report(24, "dimensions", "An evaluator 4 round does not carry dimensions.");
  }
  const dims = dimensions ?? { reels: 5, rows: 3 };

  const checkPositions = (
    positions: readonly (readonly [number, number])[],
    at: string,
  ) => {
    for (const [index, [reel, row]] of positions.entries()) {
      if (reel >= dims.reels || row >= dims.rows) {
        report(
          24,
          `${at}/${index}`,
          `Position [${reel}, ${row}] is outside ${dims.reels} by ${dims.rows}.`,
        );
      }
    }
  };

  let running = 0n;
  let runningAtEval = 0n;
  let candidates: readonly Candidate[] = [];
  const paid = new Set<string>();
  const allPaid = new Set<string>();
  let evaluated = false;
  let hadBadAward = false;

  const checkUnpaid = (at: string) => {
    if (!evaluated || hadBadAward) return;
    const unpaid = unpaidAcceptedBeforeCap(
      candidates,
      paid,
      runningAtEval,
      rules.cap,
    );
    if (unpaid) {
      report(24, at, `The accepted win "${unpaid.id}" was never paid.`);
    }
  };

  for (const [position, event] of events.entries()) {
    const at = `events/${position}`;
    const { payload } = event;

    if (event.sequence !== position) {
      report(19, `${at}/sequence`, `This event is number ${position}.`);
    }
    if (
      (position === 0) !== (payload.kind === "round-started") ||
      (position === events.length - 1) !== (payload.kind === "round-completed")
    ) {
      report(
        19,
        `${at}/payload/kind`,
        "A round starts with `round-started` and ends with `round-completed`.",
      );
    }

    const before = running;
    const delta = BigInt(event.delta);
    if (payload.kind !== "award-applied" && delta !== 0n) {
      report(20, `${at}/delta`, "Only an award adds to the total.");
    }
    running += delta;
    if (BigInt(event.runningTotal) !== running) {
      report(20, `${at}/runningTotal`, `The deltas so far make ${running}.`);
      running = BigInt(event.runningTotal);
    }

    if (payload.kind === "round-started") {
      if (evaluatorVersion === 8) {
        if (!payload.dimensions) {
          report(
            24,
            `${at}/payload/dimensions`,
            "An evaluator 8 start event must declare its dimensions.",
          );
        } else if (
          dimensions &&
          (payload.dimensions.reels !== dimensions.reels ||
            payload.dimensions.rows !== dimensions.rows)
        ) {
          report(
            24,
            `${at}/payload/dimensions`,
            `Start dimensions ${payload.dimensions.reels} by ${payload.dimensions.rows} differ from round dimensions ${dimensions.reels} by ${dimensions.rows}.`,
          );
        }
      } else if (payload.dimensions) {
        report(
          24,
          `${at}/payload/dimensions`,
          "An evaluator 4 start event does not carry dimensions.",
        );
      }
    }

    if (payload.kind === "spin-started") {
      checkUnpaid(`${at}/payload/kind`);
    }

    if (payload.kind === "grid-revealed") {
      checkUnpaid(`${at}/payload/kind`);
      if (payload.stops.length !== dims.reels) {
        report(
          24,
          `${at}/payload/stops`,
          `Expected ${dims.reels} stops, got ${payload.stops.length}.`,
        );
      }
      if (payload.columns.length !== dims.reels) {
        report(
          24,
          `${at}/payload/columns`,
          `Expected ${dims.reels} reels, got ${payload.columns.length}.`,
        );
      } else {
        for (const [reel, col] of payload.columns.entries()) {
          if (col.length !== dims.rows) {
            report(
              24,
              `${at}/payload/columns/${reel}`,
              `Expected ${dims.rows} rows in reel ${reel}, got ${col.length}.`,
            );
            break;
          }
        }
      }
      candidates = [];
      paid.clear();
      evaluated = false;
      hadBadAward = false;
    }

    if (payload.kind === "win-rules-evaluated") {
      checkUnpaid(`${at}/payload/kind`);
      const seenIds = new Set<string>();
      for (const [ci, c] of payload.candidates.entries()) {
        if (seenIds.has(c.id)) {
          report(
            24,
            `${at}/payload/candidates/${ci}/id`,
            `Duplicate candidate id "${c.id}".`,
          );
        } else if (c.disposition === "accepted" && allPaid.has(c.id)) {
          report(
            24,
            `${at}/payload/candidates/${ci}/id`,
            `Duplicate candidate id "${c.id}" was already paid earlier in this round.`,
          );
        }
        seenIds.add(c.id);
        checkPositions(c.positions, `${at}/payload/candidates/${ci}/positions`);
        for (const [bi, b] of c.bonuses.entries()) {
          checkPositions(
            [b.position],
            `${at}/payload/candidates/${ci}/bonuses/${bi}/position`,
          );
        }
      }
      candidates = payload.candidates;
      runningAtEval = running;
      paid.clear();
      evaluated = true;
      hadBadAward = false;
    }

    if (payload.kind === "award-applied") {
      const win = candidates.find(
        ({ id, disposition }) =>
          id === payload.id && disposition === "accepted",
      );
      if (!win || paid.has(payload.id) || allPaid.has(payload.id)) {
        hadBadAward = true;
        report(
          21,
          `${at}/payload/id`,
          `No recorded win "${payload.id}" is waiting to be paid.`,
        );
      }
      paid.add(payload.id);
      allPaid.add(payload.id);

      const requested = BigInt(payload.requested);
      if (win && (requested === 0n || requested !== BigInt(win.amount))) {
        report(
          21,
          `${at}/payload/requested`,
          `The win is worth ${win.amount}, and an award is more than 0.`,
        );
      }
      const paidAmount = underCap(before, requested, rules.cap);
      if (delta !== paidAmount) {
        report(21, `${at}/delta`, `The award adds ${paidAmount}.`);
      }
    }

    if (payload.kind === "grid-transformed") {
      report(
        24,
        `${at}/payload/kind`,
        evaluatorVersion !== 8
          ? "An evaluator 4 round does not carry `grid-transformed`."
          : "This game does not carry `grid-transformed`.",
      );
    }

    if (payload.kind === "round-completed") {
      checkUnpaid(`${at}/payload/kind`);
    }
  }

  if (BigInt(total) !== running) {
    report(20, "total", `The events pay ${running}.`);
  }
  return problems;
}
