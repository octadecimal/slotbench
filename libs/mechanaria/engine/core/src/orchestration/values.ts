import {
  fitsType,
  sameJson,
  type Condition,
  type Json,
  type Value,
} from "../contract/index.ts";
import { own } from "../document/index.ts";
import type { Model } from "../model/index.ts";

/** What a path may start with. */
export interface Sources {
  readonly model: Model;
  /** `event`, `claimed` and the items of the `for-each` blocks around it. */
  readonly local: Readonly<Record<string, Json>>;
}

/** What a value comes to, or undefined when its path leads nowhere. */
export function valueOf(value: Value, sources: Sources): Json | undefined {
  if ("value" in value) return value.value;
  const { model, local } = sources;
  const words = value.from.split(".");

  const [first = "", ...rest] = words;
  if (Object.hasOwn(local, first)) return inside(local[first], rest);

  for (let length = words.length; length > 0; length -= 1) {
    const field = words.slice(0, length).join(".");
    if (Object.hasOwn(model.fields, field)) {
      return inside(model.reader.read(field), words.slice(length));
    }
  }
  return undefined;
}

function inside(
  value: Json | undefined,
  [word, ...rest]: readonly string[],
): Json | undefined {
  if (word === undefined || value === undefined) return value;
  if (typeof value !== "object" || value === null) return undefined;
  return inside(step(value, word), rest);
}

function step(
  value: readonly Json[] | { readonly [key: string]: Json },
  word: string,
): Json | undefined {
  if (!isList(value)) return own(value, word);
  if (word === "count") return value.length;
  return /^(0|[1-9][0-9]*)$/.test(word) ? value[Number(word)] : undefined;
}

/** `Array.isArray` does not recognize a readonly list. */
function isList(value: unknown): value is readonly Json[] {
  return Array.isArray(value);
}

/** What a value comes to. Throws when its path leads nowhere. */
export function needed(value: Value, sources: Sources): Json {
  const found = valueOf(value, sources);
  if (found !== undefined) return found;
  throw new Error(
    `There is nothing at "${"from" in value ? value.from : "value"}".`,
  );
}

/** Whether a condition is true. It asks the model and never a module. */
export function holds(
  { left, is, right }: Condition,
  sources: Sources,
): boolean {
  const ours = needed(left, sources);
  const theirs = needed(right, sources);
  if (is === "equal") return sameJson(ours, theirs);
  if (is === "not-equal") return !sameJson(ours, theirs);
  const order = compare(ours, theirs);
  switch (is) {
    case "above":
      return order > 0;
    case "at-least":
      return order >= 0;
    case "below":
      return order < 0;
    case "at-most":
      return order <= 0;
  }
}

function compare(left: Json, right: Json): number {
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  if (isMoney(left) && isMoney(right)) {
    const difference = BigInt(left) - BigInt(right);
    return difference > 0n ? 1 : difference < 0n ? -1 : 0;
  }
  if (isWinMultiple(left) && isWinMultiple(right)) {
    const a = BigInt(left.numerator) * BigInt(right.denominator);
    const b = BigInt(right.numerator) * BigInt(left.denominator);
    return a > b ? 1 : a < b ? -1 : 0;
  }
  throw new Error(
    `${JSON.stringify(left)} and ${JSON.stringify(right)} have no order.`,
  );
}

function isMoney(value: Json): value is string {
  return fitsType("money", value);
}

function isWinMultiple(
  value: Json,
): value is { readonly numerator: string; readonly denominator: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const entries = Object.entries(value);
  const num = entries.find(([k]) => k === "numerator")?.[1];
  const den = entries.find(([k]) => k === "denominator")?.[1];
  return (
    num !== undefined &&
    den !== undefined &&
    isMoney(num) &&
    isMoney(den) &&
    BigInt(den) > 0n
  );
}
