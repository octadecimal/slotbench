import {
  fitsType,
  sameJson,
  type Fields,
  type Json,
  type ModelReader,
} from "../contract/index.ts";
import { frozenCopy } from "./json.ts";

/**
 * The game model: what is happening now. The engine and the runner hold this. A module
 * is only ever given the `reader`, from which nothing leads back to `write`.
 *
 * A settled value and its shown value are two fields, such as `settled.win` and
 * `shown.win`. Nothing here ties them together.
 */
export interface Model {
  readonly reader: ModelReader;
  /** What each field was declared as. */
  readonly fields: Fields;
  /**
   * Sets a field, then tells its subscribers. Throws when the value is not of the
   * field's type, and when a subscriber fails, after all of them have been told.
   */
  write(field: string, value: Json): void;
  /** Sets several fields at once before notifying any subscriber. */
  writeMany(entries: Readonly<Record<string, Json>>): void;
}

interface Subscription {
  readonly fields: ReadonlySet<string>;
  readonly listener: () => void;
}

export function createModel(fields: Fields): Model {
  const subscriptions = new Set<Subscription>();
  /** Those still to be told, in order. Each is in here once, however much changed. */
  const untold = new Set<Subscription>();
  let telling = false;

  const declared = (field: string) => {
    const found = Object.hasOwn(fields, field) ? fields[field] : undefined;
    if (!found) throw new Error(`The model has no field "${field}".`);
    return found;
  };
  const fitting = (field: string, value: Json) => {
    const { type } = declared(field);
    if (fitsType(type, value)) return frozenCopy(value);
    throw new Error(`The field "${field}" takes only the type ${type}.`);
  };
  const values = new Map(
    Object.entries(fields).map(([field, { start }]) => [
      field,
      fitting(field, start),
    ]),
  );
  const read = (field: string): Json => {
    declared(field);
    return values.get(field) ?? null;
  };

  const tell = () => {
    // A write from inside a listener only adds to `untold`. This loop gets to it.
    if (telling) return;
    telling = true;
    const failures: unknown[] = [];
    for (const subscription of untold) {
      untold.delete(subscription);
      try {
        subscription.listener();
      } catch (failure) {
        failures.push(failure);
      }
    }
    telling = false;
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        `Drawing from the model failed: ${failures.map(String).join(", ")}`,
      );
    }
  };

  return {
    fields,
    reader: Object.freeze({
      read,
      subscribe(names, listener) {
        for (const name of names) declared(name);
        const subscription = { fields: new Set(names), listener };
        subscriptions.add(subscription);
        return () => {
          subscriptions.delete(subscription);
          untold.delete(subscription);
        };
      },
    } satisfies ModelReader),
    write(field, value) {
      const next = fitting(field, value);
      if (sameJson(read(field), next)) return;
      values.set(field, next);
      for (const subscription of subscriptions) {
        if (subscription.fields.has(field)) untold.add(subscription);
      }
      tell();
    },
    writeMany(entries) {
      const prepared = Object.entries(entries).map(
        ([field, value]) => [field, fitting(field, value)] as const,
      );
      const changed = new Set<string>();
      for (const [field, next] of prepared) {
        if (sameJson(read(field), next)) continue;
        values.set(field, next);
        changed.add(field);
      }
      if (changed.size === 0) return;
      for (const subscription of subscriptions) {
        for (const field of changed) {
          if (subscription.fields.has(field)) {
            untold.add(subscription);
            break;
          }
        }
      }
      tell();
    },
  };
}
