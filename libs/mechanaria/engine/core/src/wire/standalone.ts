import { z } from "zod";
import { check, type Checked } from "../contract/index.ts";
import { moneySchema } from "./amounts.ts";
import { checkPlanSchema, sessionSchema } from "./messages.ts";
import { recordedRoundSchema } from "./round.ts";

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

/** Validates standalone game data at the browser boundary. */
export function checkStandaloneData(json: unknown): Checked<StandaloneData> {
  return check(standaloneDataSchema, json, (data) => {
    const problems = [];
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
    return problems;
  });
}
