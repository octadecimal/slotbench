import type { Problem } from "../contract/index.ts";
import { underCap, unpaidAcceptedBeforeCap } from "./round-rules-base.ts";
import type { Candidate, RecordedRound } from "./round.ts";

const cellKey = ([reel, row]: readonly [number, number]) => `${reel},${row}`;

type Grid = readonly (readonly (string | null)[])[];

/**
 * Why `after` is not what `before` becomes when one symbol opens: every reel that has it
 * is filled with it from top to bottom, and every other reel stays. The symbol is read
 * from the grids. Returns the reel to point at and the reason.
 */
function openingProblem(
  before: Grid,
  after: Grid,
): { reel: number | null; message: string } | undefined {
  const fills = (column: Grid[number], symbol: string) =>
    column.every((cell) => cell === symbol);
  const changed = after.flatMap((column, reel) =>
    column.some((cell, row) => cell !== before[reel]![row]) ? [reel] : [],
  );
  const [first] = changed;
  if (first === undefined) {
    const open = before
      .flat()
      .some(
        (symbol) =>
          symbol !== null &&
          before.every(
            (column) => !column.includes(symbol) || fills(column, symbol),
          ),
      );
    return open
      ? undefined
      : {
          reel: null,
          message:
            "Nothing changed, and no symbol fills every reel that has it, so none opened.",
        };
  }
  const opened: string[] = [];
  for (const reel of changed) {
    const symbol = after[reel]![0];
    if (!symbol || !fills(after[reel]!, symbol)) {
      return { reel, message: `Reel ${reel} is filled only in part.` };
    }
    opened.push(symbol);
  }
  const symbol = opened[0]!;
  const other = opened.find((each) => each !== symbol);
  if (other !== undefined) {
    return {
      reel: null,
      message: `Two symbols open, ${JSON.stringify(symbol)} and ${JSON.stringify(other)}. Only one opens.`,
    };
  }
  for (const [reel, column] of before.entries()) {
    if (changed.includes(reel)) {
      if (!column.includes(symbol)) {
        return {
          reel,
          message: `Reel ${reel} opened without the symbol ${JSON.stringify(symbol)}.`,
        };
      }
    } else if (column.includes(symbol) && !fills(column, symbol)) {
      return {
        reel,
        message: `Reel ${reel} has the symbol ${JSON.stringify(symbol)} and stayed closed.`,
      };
    }
  }
  return undefined;
}

/** Rules 19 to 21 and 24 (including `grid-transformed` falls and openings), which a JSON Schema cannot express. */
export function roundProblems({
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
  const expectedDimensions = dimensions ?? { reels: 5, rows: 3 };

  const checkGridSize = (
    columns: readonly (readonly (string | null)[])[],
    at: string,
  ) => {
    if (columns.length !== expectedDimensions.reels) {
      report(
        24,
        at,
        `Expected ${expectedDimensions.reels} reels, got ${columns.length}.`,
      );
      return false;
    }
    for (const [reel, col] of columns.entries()) {
      if (col.length !== expectedDimensions.rows) {
        report(
          24,
          `${at}/${reel}`,
          `Expected ${expectedDimensions.rows} rows in reel ${reel}, got ${col.length}.`,
        );
        return false;
      }
    }
    return true;
  };

  const checkPositions = (
    positions: readonly (readonly [number, number])[],
    at: string,
  ) => {
    for (const [index, [reel, row]] of positions.entries()) {
      if (reel >= expectedDimensions.reels || row >= expectedDimensions.rows) {
        report(
          24,
          `${at}/${index}`,
          `Position [${reel}, ${row}] is outside ${expectedDimensions.reels} by ${expectedDimensions.rows}.`,
        );
      }
    }
  };

  const capBig = rules.cap === null ? null : BigInt(rules.cap);
  let running = 0n;
  let runningAtEval = 0n;
  const capReached = () => capBig !== null && running >= capBig;
  let candidates: readonly Candidate[] = [];
  const paid = new Set<string>();
  const allPaid = new Set<string>();
  const drawsSinceEval = new Set<number>();
  const usedDrawSequences = new Set<number>();
  let grid: readonly (readonly (string | null)[])[] | undefined;
  let evaluatedSinceGrid = false;
  let transformedSinceEval = false;
  let hadBadAward = false;
  let opened = false;
  let fell = false;
  let countedSinceOpening = false;
  // Unlike `evaluatedSinceGrid`, this stays set when the reels land again.
  let counted = false;

  const checkUnpaidAccepted = (at: string) => {
    if (!evaluatedSinceGrid || transformedSinceEval || hadBadAward) return;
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

  const checkEvalAfterFall = (at: string) => {
    if (transformedSinceEval) {
      report(
        24,
        at,
        "A `win-rules-evaluated` event must follow `grid-transformed`.",
      );
    }
  };

  for (const [position, event] of events.entries()) {
    const at = `events/${position}`;
    const { payload } = event;

    if (event.sequence !== position) {
      report(19, `${at}/sequence`, `This event is number ${position}.`);
    }
    const first = position === 0;
    const last = position === events.length - 1;
    if (
      first !== (payload.kind === "round-started") ||
      last !== (payload.kind === "round-completed")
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

    if (payload.kind === "drawn") {
      if (evaluatedSinceGrid && !transformedSinceEval) {
        drawsSinceEval.add(event.sequence);
      }
    }

    if (payload.kind === "spin-started") {
      checkUnpaidAccepted(`${at}/payload/kind`);
      checkEvalAfterFall(`${at}/payload/kind`);
    }

    if (payload.kind === "grid-revealed") {
      checkUnpaidAccepted(`${at}/payload/kind`);
      checkEvalAfterFall(`${at}/payload/kind`);
      if (payload.stops.length !== expectedDimensions.reels) {
        report(
          24,
          `${at}/payload/stops`,
          `Expected ${expectedDimensions.reels} stops, got ${payload.stops.length}.`,
        );
      }
      if (checkGridSize(payload.columns, `${at}/payload/columns`)) {
        grid = payload.columns;
      }
      candidates = [];
      paid.clear();
      drawsSinceEval.clear();
      evaluatedSinceGrid = false;
      transformedSinceEval = false;
      hadBadAward = false;
    }

    if (payload.kind === "win-rules-evaluated") {
      checkUnpaidAccepted(`${at}/payload/kind`);
      if (opened) {
        if (countedSinceOpening) {
          report(
            24,
            `${at}/payload/kind`,
            "Only one `win-rules-evaluated` follows an opening.",
          );
        }
        countedSinceOpening = true;
      }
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
      drawsSinceEval.clear();
      evaluatedSinceGrid = true;
      counted = true;
      transformedSinceEval = false;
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
      if (evaluatorVersion !== 8) {
        report(
          24,
          `${at}/payload/kind`,
          "An evaluator 4 round does not carry `grid-transformed`.",
        );
      }
      if (capReached()) {
        report(
          24,
          `${at}/payload/kind`,
          `A \`grid-transformed\` event cannot follow once the cap of ${rules.cap} has been reached.`,
        );
      }
      const beforeOk = checkGridSize(payload.before, `${at}/payload/before`);
      const afterOk = checkGridSize(payload.after, `${at}/payload/after`);
      checkPositions(payload.positions, `${at}/payload/positions`);
      const sized = beforeOk && afterOk ? grid : undefined;

      /** The grid it starts from stands, and `positions` are the cells that differ. */
      const checkStart = (standing: Grid, change: string) => {
        for (let reel = 0; reel < expectedDimensions.reels; reel += 1) {
          for (let row = 0; row < expectedDimensions.rows; row += 1) {
            const stood = standing[reel]?.[row];
            const got = payload.before[reel]?.[row];
            if (got !== stood) {
              report(
                24,
                `${at}/payload/before/${reel}/${row}`,
                `Before the ${change}, cell [${reel}, ${row}] is ${JSON.stringify(stood)}, not ${JSON.stringify(got)}.`,
              );
            }
          }
        }
      };
      const checkChanged = () => {
        const expectedChanged = new Set<string>();
        for (let reel = 0; reel < expectedDimensions.reels; reel += 1) {
          for (let row = 0; row < expectedDimensions.rows; row += 1) {
            if (payload.before[reel]![row] !== payload.after[reel]![row]) {
              expectedChanged.add(`${reel},${row}`);
            }
          }
        }
        const gotChanged = new Set<string>();
        let positionsMatch = payload.positions.length === expectedChanged.size;
        for (const pos of payload.positions) {
          const key = cellKey(pos);
          if (gotChanged.has(key) || !expectedChanged.has(key)) {
            positionsMatch = false;
            break;
          }
          gotChanged.add(key);
        }
        if (!positionsMatch || gotChanged.size !== expectedChanged.size) {
          report(
            24,
            `${at}/payload/positions`,
            "The changed positions must equal the cells that differ before and after.",
          );
        }
      };

      if (
        (payload.operation === "expand" && fell) ||
        (payload.operation === "cascade" && opened)
      ) {
        report(
          24,
          `${at}/payload/operation`,
          "A round cannot hold both an opening and a fall.",
        );
      }

      if (payload.operation === "expand") {
        if (opened) {
          report(24, `${at}/payload/kind`, "A round opens at most once.");
        } else if (!grid) {
          report(
            24,
            `${at}/payload/kind`,
            "An opening comes after the reels have landed.",
          );
        } else if (counted) {
          report(
            24,
            `${at}/payload/kind`,
            "An opening comes before the wins are counted, not after.",
          );
        }
        if (payload.drawSequences.length > 0) {
          report(
            24,
            `${at}/payload/drawSequences`,
            "An opening draws nothing.",
          );
        }
        if (sized) {
          checkStart(sized, "opening");
          checkChanged();
          const problem = openingProblem(payload.before, payload.after);
          if (problem) {
            report(
              24,
              problem.reel === null
                ? `${at}/payload/after`
                : `${at}/payload/after/${problem.reel}`,
              problem.message,
            );
          }
          grid = payload.after;
        }
        opened = true;
      } else {
        fell = true;
        const accepted = candidates.filter((c) => c.disposition === "accepted");
        if (
          !grid ||
          !evaluatedSinceGrid ||
          transformedSinceEval ||
          accepted.length === 0
        ) {
          report(
            24,
            `${at}/payload/kind`,
            "A `grid-transformed` event requires an accepted win before it.",
          );
        } else {
          const unpaid = accepted.find((c) => !paid.has(c.id));
          if (unpaid) {
            report(
              24,
              `${at}/payload/kind`,
              `The win "${unpaid.id}" must be paid before the grid transforms.`,
            );
          }
        }

        if (sized) {
          checkStart(sized, "fall");

          const removedKeys = new Set<string>();
          const removedByReel: Set<number>[] = Array.from(
            { length: expectedDimensions.reels },
            () => new Set<number>(),
          );
          for (const win of accepted) {
            for (const pos of win.positions) {
              const key = cellKey(pos);
              if (!removedKeys.has(key)) {
                removedKeys.add(key);
                removedByReel[pos[0]]?.add(pos[1]);
              }
            }
          }
          if (accepted.length > 0 && removedKeys.size === 0) {
            report(
              24,
              `${at}/payload/kind`,
              "A `grid-transformed` event must remove at least one cell from an accepted win.",
            );
          }

          for (let reel = 0; reel < expectedDimensions.reels; reel += 1) {
            const removedRows = removedByReel[reel]!;
            const kept: (string | null)[] = [];
            for (let row = 0; row < expectedDimensions.rows; row += 1) {
              if (!removedRows.has(row)) {
                kept.push(payload.before[reel]![row]!);
              }
            }
            const newCount = removedRows.size;
            const afterCol = payload.after[reel]!;
            for (let row = 0; row < newCount; row += 1) {
              if (afterCol[row] === null) {
                report(
                  24,
                  `${at}/payload/after/${reel}/${row}`,
                  `Refilled cell [${reel}, ${row}] cannot be empty (null).`,
                );
              }
            }
            for (let i = 0; i < kept.length; i += 1) {
              const targetRow = newCount + i;
              if (afterCol[targetRow] !== kept[i]) {
                report(
                  24,
                  `${at}/payload/after/${reel}/${targetRow}`,
                  `In reel ${reel}, the remaining symbols must stay in order at the bottom.`,
                );
                break;
              }
            }
          }

          checkChanged();

          if (payload.drawSequences.length !== removedKeys.size) {
            report(
              24,
              `${at}/payload/drawSequences`,
              `Expected ${removedKeys.size} draw sequences for the removed cells, got ${payload.drawSequences.length}.`,
            );
          } else {
            for (const [di, seq] of payload.drawSequences.entries()) {
              if (!drawsSinceEval.has(seq) || usedDrawSequences.has(seq)) {
                report(
                  24,
                  `${at}/payload/drawSequences/${di}`,
                  `Draw sequence ${seq} does not name an unused \`drawn\` event made after the last \`win-rules-evaluated\` for this fall.`,
                );
                break;
              }
              usedDrawSequences.add(seq);
            }
          }

          grid = payload.after;
        }
      }

      candidates = [];
      paid.clear();
      drawsSinceEval.clear();
      transformedSinceEval = true;
      hadBadAward = false;
    }

    if (payload.kind === "round-completed") {
      checkUnpaidAccepted(`${at}/payload/kind`);
      checkEvalAfterFall(`${at}/payload/kind`);
    }
  }

  if (BigInt(total) !== running) {
    report(20, "total", `The events pay ${running}.`);
  }
  return problems;
}
