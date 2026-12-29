import { mustPass, type Json } from "mechanaria-engine-core/contract";
import { settledOfRound } from "mechanaria-engine-core/engine";
import type { Graph } from "mechanaria-engine-core/graph";
import {
  checkRecordedRound,
  eventsInMinorUnits,
  type RecordedEvent,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { messageOf } from "./cards.ts";
import { element } from "./element.ts";

/** Recorded rounds as JSON, by the names that a person chooses from. */
export type Rounds = Readonly<Record<string, unknown>>;

export interface RoundForm {
  /** Undefined when nothing in the graph answers an event of these rounds. */
  readonly form: HTMLFormElement | undefined;
  /** Cuts short what answers the last event, and sends no more by itself. */
  readonly cut: () => void;
}

/**
 * Writes the settled values of a recorded round (for fields declared in the graph)
 * in one step.
 */
export function writeRoundSettled(
  graph: Graph,
  round: RecordedRound,
  bet: string,
): void {
  const settled = settledOfRound(round, bet);
  const entries: Record<string, Json> = {};
  for (const [field, value] of Object.entries(settled)) {
    if (field in graph.model.fields) entries[field] = value;
  }
  if (Object.keys(entries).length > 0) {
    graph.model.writeMany(entries);
  }
}

/**
 * Sends the events of a recorded round to a graph after writing its settled values,
 * and does not go on to the end of the round after a snap, as the engine does.
 */
export function createRoundForm(
  graph: Graph,
  rounds: Rounds,
  note: (what: string) => void,
): RoundForm {
  const checked = Object.entries(rounds).map(
    ([name, json]) =>
      [
        name,
        mustPass(`The round "${name}"`, checkRecordedRound(json)),
      ] as const,
  );
  const isAnswered = (event: RecordedEvent) =>
    graph.answersTo(event).phases.some((phase) => phase.length > 0);
  if (!checked.some(([, { events }]) => events.some(isAnswered))) {
    return { form: undefined, cut: () => {} };
  }

  const choice = element(
    "select",
    {},
    ...checked.map(([name]) => element("option", {}, name)),
  );
  const bet = element("input", {
    type: "text",
    value: "100",
    required: true,
    pattern: "[1-9][0-9]*",
    title: "In minor units",
  });
  const next = element("button", {}, "Next event");
  const whole = element("button", {}, "Whole round");
  const form = element(
    "form",
    { ariaLabel: "Send a round" },
    element("label", {}, "round", choice),
    element("label", {}, "bet", bet),
    next,
    whole,
  );

  let events: readonly RecordedEvent[] = [];
  let sent = 0;
  let cut = () => {};
  const clearSettled = () => {
    const entries: Record<string, Json> = {};
    if ("settled.bet" in graph.model.fields) entries["settled.bet"] = "0";
    if ("settled.win" in graph.model.fields) entries["settled.win"] = "0";
    if ("settled.winMultiple" in graph.model.fields)
      entries["settled.winMultiple"] = { numerator: "0", denominator: "1" };
    if ("settled.celebrates" in graph.model.fields)
      entries["settled.celebrates"] = false;
    if (Object.keys(entries).length > 0) {
      graph.model.writeMany(entries);
    }
  };
  const syncSettled = () => {
    const round = checked[choice.selectedIndex]?.[1];
    if (!round || !bet.checkValidity()) return;
    try {
      writeRoundSettled(graph, round, bet.value);
    } catch (error) {
      clearSettled();
      note(`failed: ${messageOf(error)}`);
    }
  };
  form.addEventListener("change", () => {
    events = [];
    sent = 0;
    syncSettled();
  });

  /** Says whether what answers the event came to its end. */
  const sendNext = async () => {
    const [event, ...following] = events.slice(sent);
    if (!event) return false;
    const { phases, claimed } = graph.answersTo(event, following);
    sent += 1 + claimed;
    const { kind } = event.payload;
    const more = claimed > 0 ? `, which claims ${claimed} more` : "";
    note(`event ${sent - claimed} of ${events.length}: ${kind}${more}`);
    const run = graph.start(phases);
    cut = run.cancel;
    if ((await run.done) === "finished") return true;
    note(`cut short: ${kind}`);
    return false;
  };

  const send = async (all: boolean) => {
    if (sent >= events.length) {
      const round = checked[choice.selectedIndex]?.[1];
      if (!round) return;
      writeRoundSettled(graph, round, bet.value);
      events = mustPass("The bet", eventsInMinorUnits(round, bet.value));
      sent = 0;
    }
    while ((await sendNext()) && all && sent < events.length);
    if (sent >= events.length) note("the round has ended");
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const busy = (is: boolean) => {
      for (const one of [choice, bet, next, whole]) one.disabled = is;
    };
    busy(true);
    send(event.submitter === whole)
      .catch((error: unknown) => note(`failed: ${messageOf(error)}`))
      .finally(() => busy(false));
  });
  return { form, cut: () => cut() };
}
