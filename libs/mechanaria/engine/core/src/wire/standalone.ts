import { z } from "zod";
import { check, type Checked, type Problem } from "../contract/index.ts";
import { moneySchema } from "./amounts.ts";
import { checkPlanSchema, sessionSchema } from "./messages.ts";
import { eventsInMinorUnits } from "./money.ts";
import { recordedRoundSchema, type RecordedRound } from "./round.ts";
import { roundProblems } from "./round-rules.ts";

const positiveWholeNumber = z.string().regex(/^[1-9][0-9]*$/);

export const standaloneDataSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    mathIdentity: z.string().regex(/^[0-9a-f]{64}$/),
    startBalance: moneySchema,
    currency: sessionSchema.shape.currency,
    language: sessionSchema.shape.language,
    rules: sessionSchema.shape.rules,
    weights: z.array(positiveWholeNumber).min(1),
    rounds: z.array(recordedRoundSchema).min(1),
    checkPlan: checkPlanSchema.optional(),
    recordedRounds: z.record(z.string(), recordedRoundSchema).optional(),
  })
  .meta({ title: "Standalone game data" });

export type StandaloneData = z.infer<typeof standaloneDataSchema>;

function roundGridSize(
  round: RecordedRound,
): { readonly reels: number; readonly rows: number } | undefined {
  if (round.dimensions) return round.dimensions;
  for (const event of round.events) {
    if (
      event.payload.kind === "grid-revealed" &&
      event.payload.columns.length > 0
    ) {
      return {
        reels: event.payload.columns.length,
        rows: event.payload.columns[0]?.length ?? 0,
      };
    }
  }
  return undefined;
}

/** Validates standalone game data at the browser boundary, including round rules, events, and offered bets on every round. */
export function checkStandaloneData(
  json: unknown,
  expectedGrid?: { readonly reels: number; readonly rows: number },
  expectedEvents?: readonly string[],
): Checked<StandaloneData> {
  return check(standaloneDataSchema, json, (data) => {
    const problems: Problem[] = [];
    if (data.weights.length !== data.rounds.length) {
      problems.push({
        rule: "schema" as const,
        at: "weights",
        message: `Expected ${data.rounds.length} weights, got ${data.weights.length}.`,
      });
    }
    if (data.checkPlan) {
      for (const [index, moment] of data.checkPlan.moments.entries()) {
        if (
          !data.recordedRounds ||
          !Object.hasOwn(data.recordedRounds, moment.round)
        ) {
          problems.push({
            rule: "schema" as const,
            at: `checkPlan/moments/${index}/round`,
            message: `Missing recorded round "${moment.round}" for check plan.`,
          });
        }
      }
    }
    const allowedEvents = expectedEvents ? new Set(expectedEvents) : undefined;
    let referenceGrid = expectedGrid;
    const referenceLabel = expectedGrid ? "the math" : "round 0 of the package";
    const checkRoundEntry = (
      prefix: string,
      label: string,
      round: RecordedRound,
    ) => {
      for (const p of roundProblems(round)) {
        problems.push({
          rule: p.rule,
          at: `${prefix}/${p.at}`,
          message: p.message,
        });
      }
      if (allowedEvents) {
        for (const [index, event] of round.events.entries()) {
          if (!allowedEvents.has(event.payload.kind)) {
            problems.push({
              rule: 24,
              at: `${prefix}/events/${index}/payload/kind`,
              message: `${label} carries "${event.payload.kind}", which the math facts do not list.`,
            });
          }
        }
      }
      for (const bet of data.rules.betLevels) {
        const scaled = eventsInMinorUnits(round, bet);
        if (!scaled.ok) {
          for (const p of scaled.problems) {
            problems.push({
              rule: p.rule,
              at: `${prefix}/${p.at}`,
              message: p.message,
            });
          }
        }
      }
      const size = roundGridSize(round);
      if (!size) return;
      if (!referenceGrid) {
        referenceGrid = size;
      } else if (
        size.reels !== referenceGrid.reels ||
        size.rows !== referenceGrid.rows
      ) {
        problems.push({
          rule: 24,
          at: prefix,
          message: `${label} has ${size.reels} by ${size.rows}, and ${referenceLabel} has ${referenceGrid.reels} by ${referenceGrid.rows}.`,
        });
      }
    };
    for (const [index, round] of data.rounds.entries()) {
      checkRoundEntry(`rounds/${index}`, `Package round ${index}`, round);
    }
    for (const [name, round] of Object.entries(data.recordedRounds ?? {})) {
      checkRoundEntry(
        `recordedRounds/${name}`,
        `Recorded round "${name}"`,
        round,
      );
    }
    return problems;
  });
}
