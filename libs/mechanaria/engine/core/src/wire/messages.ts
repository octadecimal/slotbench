import { z } from "zod";
import { betSchema, moneySchema } from "./amounts.ts";
import { recordedRoundSchema } from "./round.ts";

/** A long random value that the server makes and the client keeps. */
const sessionId = z.string().regex(/^[A-Za-z0-9_-]{22,128}$/);

/** The client makes a new one for each spin. A repeat is answered with the same round. */
const requestId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const checkPlanSchema = z.strictObject({
  moments: z.array(
    z.strictObject({
      name: z.string().min(1),
      round: z.string().min(1),
    }),
  ),
  omitted: z.array(
    z.strictObject({
      name: z.string().min(1),
      reason: z.string().min(1),
    }),
  ),
});
export type CheckPlan = z.infer<typeof checkPlanSchema>;

export const gameFingerprintSchema = z
  .strictObject({
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    check: checkPlanSchema
      .optional()
      .describe(
        "Present only when this answering side hands out recorded rounds for a speed check.",
      ),
  })
  .meta({ title: "Game fingerprint" });
export type GameFingerprint = z.infer<typeof gameFingerprintSchema>;

export const sessionStartSchema = z
  .strictObject({
    sessionId: sessionId
      .optional()
      .describe("The session to resume. Without it, a new one starts."),
  })
  .meta({ title: "Session start" });
export type SessionStart = z.infer<typeof sessionStartSchema>;

export const spinRequestSchema = z
  .strictObject({ sessionId, requestId, bet: betSchema })
  .meta({ title: "Spin request" });
export type SpinRequest = z.infer<typeof spinRequestSchema>;

const asked = { requestId, bet: betSchema };
const closed = {
  ...asked,
  balance: moneySchema.describe("The balance after the round."),
};

export const roundAnswerSchema = z
  .discriminatedUnion("outcome", [
    z
      .strictObject({
        outcome: z.literal("settled"),
        ...closed,
        round: recordedRoundSchema,
      })
      .describe("The bet was taken and the win, which may be zero, paid."),
    z
      .strictObject({ outcome: z.literal("pending"), ...asked })
      .describe("The round is not closed yet. The client asks again."),
    z
      .strictObject({ outcome: z.literal("refused"), ...closed })
      .describe("The wallet refused the debit. Nothing was picked."),
    z
      .strictObject({ outcome: z.literal("voided"), ...closed })
      .describe("The pick failed, and the debit was rolled back."),
  ])
  .meta({ id: "RoundAnswer", title: "Round answer" });
export type RoundAnswer = z.infer<typeof roundAnswerSchema>;

export const sessionRulesSchema = z.strictObject({
  betLevels: z.array(betSchema).min(1),
  minimumSpinMs: z.int().nonnegative(),
  autoplay: z.boolean(),
  /** Whether the player may stop the reels. A server that does not say so does not allow it. */
  quickStop: z.boolean().default(false),
  turbo: z.boolean(),
});
export type SessionRules = z.infer<typeof sessionRulesSchema>;

/** The answer to a session start. */
export const sessionSchema = z
  .strictObject({
    sessionId,
    balance: moneySchema,
    currency: z.string().regex(/^[A-Z]{3}$/),
    language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/),
    rules: sessionRulesSchema,
    lastRound: roundAnswerSchema.optional(),
  })
  .meta({ title: "Session" });
export type Session = z.infer<typeof sessionSchema>;

export const errorCodes = [
  "bad-request",
  "unknown-session",
  "bet-not-allowed",
  "round-open",
  "different-game",
  "unavailable",
] as const;

export const wireErrorSchema = z
  .strictObject({
    error: z
      .enum(errorCodes)
      .describe(
        "`bad-request`: the message does not fit its schema. `unknown-session`: start a new one. `bet-not-allowed`: the bet is not one of the levels. `round-open`: another round of the session is not closed. `different-game`: the page is for another game. `unavailable`: try again later.",
      ),
    message: z.string().min(1).describe("For a log, not for the player."),
  })
  .meta({ title: "Error" });
export type WireError = z.infer<typeof wireErrorSchema>;
