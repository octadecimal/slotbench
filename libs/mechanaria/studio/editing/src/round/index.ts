// A recorded round as steps. Step 0 is before the first event, and step n is after the
// first n events.
import {
  sameJson,
  type Fields,
  type Json,
} from "mechanaria-engine-core/contract";
import { own } from "mechanaria-engine-core/document";
import {
  answersTo,
  orchestrationsIn,
  type ResolvedGroup,
  type Written,
} from "mechanaria-engine-core/graph";
import { formatMoney } from "mechanaria-engine-core/money";
import {
  betSchema,
  moneySchema,
  recordedEventSchema,
  toMinorUnits,
} from "mechanaria-engine-core/wire";

/** What a round's session says about how money is written. */
interface MoneyWords {
  readonly currency: string;
  readonly language: string;
}

/**
 * The parts of a sample round that are read here. A kind of event that this code does not
 * know is shown by its own name.
 */
export interface PlayedRound {
  readonly session: MoneyWords;
  readonly answer: {
    readonly bet: string;
    readonly round: {
      readonly wager: string;
      readonly events: readonly PlayedEvent[];
    };
  };
}

export interface PlayedEvent {
  readonly modePath: readonly string[];
  readonly delta: string;
  readonly runningTotal: string;
  readonly payload: { readonly kind: string };
}

export interface Orchestrated {
  readonly at: string;
  readonly title: string;
  /** It has blocks. One without them answers the event with nothing. */
  readonly runs: boolean;
}

export interface RoundStep {
  readonly kind: string;
  /** In words, as in "wins evaluated". */
  readonly name: string;
  /** For a mark, as in "wins". */
  readonly short: string;
  readonly mode: string;
  /** What the event recorded. */
  readonly detail: string;
  /** The orchestrations that answer it. */
  readonly answers: readonly Orchestrated[];
  /** Those of an earlier event that claimed it. Then its own are not started. */
  readonly claimedBy: readonly Orchestrated[];
}

export interface RoundSteps {
  /** The event at `events[i]` is the last one shown at step `i + 1`. */
  readonly events: readonly RoundStep[];
  /** The steps the player can be at. A claim is passed in one go. */
  readonly stops: readonly number[];
  /** The events of one mode in a row, from `from` to `to`, both counted. */
  readonly bands: readonly {
    readonly mode: string;
    readonly from: number;
    readonly to: number;
  }[];
}

const words: Readonly<Record<string, EventWords>> = {
  "round-started": { name: "round started", short: "begin" },
  "spin-started": { name: "spin started", short: "spin" },
  drawn: { name: "stop drawn", short: "draw" },
  "grid-revealed": { name: "grid revealed", short: "grid" },
  "win-rules-evaluated": { name: "wins evaluated", short: "wins" },
  "grid-transformed": { name: "grid transformed", short: "fall" },
  "award-applied": { name: "award applied", short: "award" },
  "round-completed": { name: "round completed", short: "end" },
};

export interface EventWords {
  /** As in "wins evaluated". */
  readonly name: string;
  /** For a mark, as in "wins". */
  readonly short: string;
}

/** What a kind of event is called. A kind that is not known goes by its own name. */
export function eventWords(kind: string): EventWords {
  return own(words, kind) ?? { name: kind, short: kind };
}

/** An amount in minor units as the player reads it, when it can be written. */
export function moneyText(
  amount: Json,
  { currency, language }: MoneyWords,
): string | undefined {
  const read = moneySchema.safeParse(amount);
  // `Intl` throws for a currency that is not three letters.
  if (!read.success || !/^[A-Za-z]{3}$/.test(currency)) return undefined;
  return formatMoney(read.data, { currency, language }) || undefined;
}

function writeMoney(amount: Json, words: MoneyWords): string {
  return moneyText(amount, words) ?? "?";
}

export function readRound(
  { session, answer }: PlayedRound,
  graph: ResolvedGroup,
): RoundSteps {
  const { bet, round } = answer;
  const money = (recorded: string) => {
    // The conversion throws for what is not a number, and divides by the wager.
    const readable =
      moneySchema.safeParse(recorded).success &&
      betSchema.safeParse(bet).success &&
      betSchema.safeParse(round.wager).success;
    const minor = readable
      ? toMinorUnits(recorded, bet, round.wager)
      : undefined;
    return minor === undefined ? "?" : writeMoney(minor, session);
  };
  const written = orchestrationsIn(graph);
  const owned = written.map(({ at, orchestration, group }) => ({
    name: at,
    orchestration,
    // Only the names and claims of the answers are asked for, never a call.
    scope: { targets: {}, orchestrations: group.group.orchestrations },
  }));
  const described = (at: string) => written.find((one) => one.at === at);

  const events = round.events;
  const answered: Orchestrated[][] = events.map(() => []);
  const claimed: Orchestrated[][] = events.map(() => []);
  const stops = [0];
  for (let at = 0; at < events.length;) {
    const [event, ...following] = events
      .slice(at)
      .map(({ payload }) => ({ payload: { kind: payload.kind } }));
    if (!event) break;
    const found = answersTo(event, following, owned);
    for (const { name, given } of found.phases.flat()) {
      const one = described(name);
      if (!one) continue;
      const orchestrated = toOrchestrated(one);
      answered[at]?.push(orchestrated);
      for (let next = 1; next <= (given.claimed?.length ?? 0); next += 1) {
        claimed[at + next]?.push(orchestrated);
      }
    }
    at += 1 + found.claimed;
    stops.push(at);
  }

  const steps = events.map((event, index): RoundStep => {
    const { kind } = event.payload;
    // An opening is the same kind of event as a fall, and is called by what it does.
    const opens =
      kind === "grid-transformed" &&
      "operation" in event.payload &&
      event.payload.operation === "expand";
    return {
      kind,
      ...eventWords(kind),
      ...(opens && { name: "reels opened", short: "open" }),
      mode: modeName(event.modePath.at(-1) ?? ""),
      detail: detailOf(event, money),
      answers: answered[index] ?? [],
      claimedBy: claimed[index] ?? [],
    };
  });
  const bands: { mode: string; from: number; to: number }[] = [];
  steps.forEach(({ mode }, index) => {
    const last = bands.at(-1);
    const before = events[index - 1]?.modePath;
    const here = events[index]?.modePath ?? [];
    if (last && before && sameJson([...before], [...here])) last.to = index;
    else bands.push({ mode, from: index, to: index });
  });
  return { events: steps, stops, bands };
}

function toOrchestrated({ at, orchestration }: Written): Orchestrated {
  return { at, title: orchestration.title, runs: "do" in orchestration };
}

/** What a mode is called, from the name that the math gives it. */
export function modeName(mode: string): string {
  if (mode === "base") return "Base game";
  const spaced = mode.replaceAll("-", " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const payloadSchema = recordedEventSchema.shape.payload;

const cellsChange = (count: number) =>
  `${count} ${count === 1 ? "cell changes" : "cells change"}`;

function detailOf(
  { payload, delta, runningTotal }: PlayedEvent,
  money: (recorded: string) => string,
): string {
  const read = payloadSchema.safeParse(payload);
  if (!read.success) return recordedIn(payload);
  const event = read.data;
  switch (event.kind) {
    case "round-started":
      return "The round begins. Nothing has been paid.";
    case "spin-started":
      return "The reels start to spin.";
    case "drawn":
      return `${event.id} drew ${event.value} out of 0 to ${event.bound - 1}`;
    case "grid-revealed":
      return `The reels stop at ${event.stops.join(", ")}`;
    case "win-rules-evaluated": {
      const paid = event.candidates.filter(
        ({ disposition }) => disposition === "accepted",
      );
      if (!paid.length) return "No wins";
      return paid
        .map(
          ({ symbolId, lineId, amount }) =>
            `${symbolId}${lineId === null ? "" : ` on line ${lineId}`} pays ${money(amount)}`,
        )
        .join(", ");
    }
    case "grid-transformed":
      if (event.operation === "expand") {
        return event.positions.length
          ? `${cellsChange(event.positions.length)} as the reels open`
          : "The reels open, and no cell changes";
      }
      return event.positions.length
        ? `${cellsChange(event.positions.length)} by ${event.operation}`
        : `The grid transforms by ${event.operation}`;
    case "award-applied":
      return `+${money(delta)}, ${money(runningTotal)} in this round`;
    case "round-completed": {
      const why = event.reason === "hard-cap" ? "The round hit its cap. " : "";
      return `${why}The round pays ${money(runningTotal)}`;
    }
  }
}

/** What an event holds, when its kind or its form is not known here. */
function recordedIn(payload: PlayedEvent["payload"]): string {
  const rest = Object.entries(payload).filter(([name]) => name !== "kind");
  return rest.length
    ? rest
        .map(([name, value]) => `${name} = ${JSON.stringify(value)}`)
        .join(", ")
    : "It recorded nothing else.";
}

/** One value of the game model, in words. Missing when the preview does not have it. */
export interface ModelValue {
  readonly name: string;
  readonly settled: string | undefined;
  readonly shown: string | undefined;
  /** The model has a shown field for it, so the player should come to see it. */
  readonly isShown: boolean;
  /** Both are there, and the player has not seen the settled one yet. */
  readonly behind: boolean;
}

export function modelValues(
  values: Readonly<
    Record<string, { readonly settled: Json; readonly shown: Json }>
  >,
  fields: Fields,
  session: MoneyWords,
): ModelValue[] {
  return Object.entries(values).map(([name, { settled, shown }]) => {
    const shownField = own(fields, `shown.${name}`);
    const field = shownField ?? own(fields, `settled.${name}`);
    const isThere = (value: Json | undefined): value is Json =>
      value !== undefined && value !== null;
    const write = (value: Json | undefined) => {
      if (!isThere(value)) return undefined;
      if (field?.type === "money") return writeMoney(value, session);
      return typeof value === "string" ? value : JSON.stringify(value);
    };
    return {
      name,
      settled: write(settled),
      shown: write(shown),
      isShown: shownField !== undefined,
      behind: isThere(settled) && isThere(shown) && !sameJson(settled, shown),
    };
  });
}

/** Whether the player has seen every settled value that there is to see. */
export function allShown(values: readonly ModelValue[]): boolean {
  const seen = values.filter(({ isShown }) => isShown);
  return (
    seen.length > 0 &&
    seen.every(
      ({ settled, shown, behind }) =>
        settled !== undefined && shown !== undefined && !behind,
    )
  );
}

/** What a step shows, as in "Step 3 · Base game · wins evaluated". */
export function stepName(step: number, { events }: RoundSteps): string {
  const event = events[step - 1];
  return event
    ? `Step ${step} · ${event.mode} · ${event.name}`
    : `Step ${step}`;
}
