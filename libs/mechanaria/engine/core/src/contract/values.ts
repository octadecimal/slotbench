import { z } from "zod";

export type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [key: string]: Json };

/**
 * A key that can be any text. JavaScript loses one that is called `__proto__`, so the
 * schemas refuse it, and `check` looks for it before Zod drops it.
 */
const keySchema = z.string().regex(/^(?!__proto__$)/);

export const jsonSchema: z.ZodType<Json> = z
  .lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(jsonSchema),
      z.record(keySchema, jsonSchema),
    ]),
  )
  .meta({ id: "Json" });

type Entries = readonly (readonly [string, Json])[];

/** The items of a list or the entries of an object, or undefined for anything else. */
function inside(value: Json): Entries | undefined {
  return typeof value === "object" && value !== null
    ? Object.entries(value)
    : undefined;
}

/** Whether two values hold the same. The order of an object's names does not count. */
export function sameJson(left: Json, right: Json): boolean {
  if (left === right) return true;
  const ours = inside(left);
  const theirs = inside(right);
  if (!ours || !theirs || ours.length !== theirs.length) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const other = new Map(theirs);
  return ours.every(([name, value]) => {
    const match = other.get(name);
    return match !== undefined && sameJson(value, match);
  });
}

/** The name of a trigger, event, setting, child and so on, as in `countUpTime`. */
export const nameSchema = z.string().regex(/^[a-z][A-Za-z0-9]*$/);

/** A model field, as in `shown.win`. */
export const fieldNameSchema = z
  .string()
  .regex(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)*$/);

/** The name of a module or group library, as in `mechanaria-reels-frontend`. */
export const libraryNameSchema = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

/** One exact version. A range is never allowed. */
export const versionSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/);

/** The kind of a recorded event, exactly as the math writes it, as in `grid-revealed`. */
export const roundEventSchema = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

export const soundIdSchema = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

/** Scenaria makes these ids, so any text will do. */
export const sceneIdSchema = keySchema.min(1);

/** A key of the game's text table. */
export const wordKeySchema = keySchema.min(1);

/** An amount in whole minor units, as in `"1250"`. */
export const moneySchema = z.string().regex(/^(0|[1-9][0-9]*)$/);

export const valueTypeSchema = z
  .enum([
    "boolean",
    "number",
    "text",
    "money",
    "data",
    "scene",
    "element",
    "sound",
  ])
  .describe(
    "`money` is a string of digits, in whole minor units. `data` is any JSON, such as a grid. `scene` and `sound` are ids. `element` is a scene id and an element id, as in `{ scene, element }`.",
  )
  .meta({ id: "ValueType" });
export type ValueType = z.infer<typeof valueTypeSchema>;

const fits: Readonly<Record<ValueType, z.ZodType>> = {
  boolean: z.boolean(),
  number: z.number(),
  text: z.string(),
  money: moneySchema,
  data: jsonSchema,
  scene: sceneIdSchema,
  element: z.strictObject({ scene: sceneIdSchema, element: z.string().min(1) }),
  sound: soundIdSchema,
};

export function fitsType(type: ValueType, value: unknown): boolean {
  return fits[type].safeParse(value).success;
}

/** What a trigger, an event or a read is given, by name. */
export const parametersSchema = z
  .record(
    nameSchema,
    z.strictObject({
      type: valueTypeSchema,
      about: z.string().optional(),
      optional: z.boolean().default(false),
    }),
  )
  .default({});
export type Parameters = z.infer<typeof parametersSchema>;

export const fieldsSchema = z
  .record(
    fieldNameSchema,
    z.strictObject({
      type: valueTypeSchema,
      about: z.string().optional(),
      start: jsonSchema.describe("The value before anything sets it."),
    }),
  )
  .default({});
/** Model fields, by name. */
export type Fields = z.infer<typeof fieldsSchema>;

export const soundSchema = z.strictObject({
  title: z.string().min(1),
  kind: z.enum(["music", "ambience", "effect"]),
  loops: z.boolean().default(false),
  volume: z.number().min(0).max(1).default(1),
  vary: z
    .strictObject({
      pitch: z
        .number()
        .min(0)
        .max(0.2)
        .describe("The share by which the speed may be higher or lower."),
      decibels: z
        .number()
        .min(0)
        .max(6)
        .describe("By how many decibels it may be louder or softer."),
    })
    .optional()
    .describe("How much one playing of it differs from another, by chance."),
});
export type Sound = z.infer<typeof soundSchema>;
