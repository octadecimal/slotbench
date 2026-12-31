import { z } from "zod";
import { betSchema, moneySchema } from "./amounts.ts";

/** The kinds of event that a round may hold. */
export const eventKinds = [
  "round-started",
  "spin-started",
  "drawn",
  "grid-revealed",
  "win-rules-evaluated",
  "grid-transformed",
  "award-applied",
  "round-completed",
] as const;
export const eventKindSchema = z.enum(eventKinds).meta({ id: "EventKind" });
export type EventKind = z.infer<typeof eventKindSchema>;

/** A recorded amount: millionths of the wager on the wire, minor units in the model. */
const amount = moneySchema;
const id = z.string().min(1);
const index = z.int().nonnegative();
const position = z.tuple([index, index]).describe("The reel, then the row.");
const dimensions = z
  .strictObject({
    reels: z.int().positive(),
    rows: z.int().positive(),
  })
  .meta({ id: "Dimensions" });

const candidate = z
  .strictObject({
    id,
    ruleId: id,
    lineId: id.nullable(),
    symbolId: id,
    positions: z.array(position),
    ways: z.exactOptional(z.int().positive()),
    base: amount,
    bonuses: z.array(z.strictObject({ position, factor: z.int().positive() })),
    multiplier: moneySchema.describe("A plain factor, not an amount."),
    amount,
    disposition: z
      .enum([
        "accepted",
        "duplicate",
        "stable-tie",
        "lower-award",
        "exclusive",
        "overlap",
        "other-rule",
      ])
      .describe("Only an `accepted` candidate is a win."),
  })
  .meta({ id: "Candidate" });
export type Candidate = z.infer<typeof candidate>;

const grid = z
  .array(z.array(id.nullable()))
  .describe("The symbols of each reel, from the top.");

const payloadSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("round-started"),
      dimensions: z.exactOptional(dimensions),
    }),
    z.strictObject({ kind: z.literal("spin-started") }),
    z.strictObject({
      kind: z.literal("drawn"),
      id,
      bound: index,
      value: index,
      rejected: index,
    }),
    z.strictObject({
      kind: z.literal("grid-revealed"),
      stops: z.array(index),
      columns: grid,
    }),
    z.strictObject({
      kind: z.literal("win-rules-evaluated"),
      candidates: z.array(candidate),
    }),
    z.strictObject({
      kind: z.literal("grid-transformed"),
      action: id,
      operation: z.enum(["cascade", "expand"], {
        error: ({ input }) =>
          `The operation ${JSON.stringify(input)} is not carried. Only "cascade" and "expand" are carried.`,
      }),
      before: grid,
      after: grid,
      positions: z.array(position),
      held: z.array(position).max(0, { error: "Held cells are not carried." }),
      drawSequences: z.array(index),
      collected: z.literal("0", {
        error: ({ input }) =>
          `Collected amount ${JSON.stringify(input)} is not carried. Only "0" is carried.`,
      }),
    }),
    z.strictObject({
      kind: z.literal("award-applied"),
      id,
      requested: amount,
    }),
    z.strictObject({
      kind: z.literal("round-completed"),
      reason: z.enum(["finished", "hard-cap"]),
    }),
  ],
  {
    error: ({ code, input }) =>
      code === "invalid_union"
        ? `The event kind ${JSON.stringify((input as { kind?: unknown }).kind)} is not carried. A round holds ${eventKinds.slice(0, -1).join(", ")} and ${eventKinds.at(-1)}.`
        : undefined,
  },
);

export const recordedEventSchema = z
  .strictObject({
    sequence: index,
    modePath: z.array(id).min(1),
    delta: amount,
    runningTotal: amount,
    payload: payloadSchema,
  })
  .meta({ id: "RecordedEvent" });
export type RecordedEvent = z.infer<typeof recordedEventSchema>;

/** One round, exactly as the math package records it. */
export const recordedRoundSchema = z
  .strictObject({
    version: z.literal(1),
    streamVersion: z.literal(1),
    evaluatorVersion: z.union([z.literal(4), z.literal(8)]),
    dimensions: z.exactOptional(dimensions),
    snapshotId: z.string().regex(/^[0-9a-f]{64}$/),
    seed: z.array(z.int().min(0).max(255)).length(32),
    wager: betSchema,
    rules: z.strictObject({
      cap: amount.nullable(),
      stepLimit: z.int().positive(),
    }),
    total: amount,
    events: z.array(recordedEventSchema).min(2),
  })
  .meta({ id: "RecordedRound", title: "Recorded round" });
export type RecordedRound = z.infer<typeof recordedRoundSchema>;
