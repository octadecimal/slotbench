// What the mode map shows, from the core's `modeMap`.
import type { ModeMap, KindAnswers } from "mechanaria-engine-core/game-check";
import { modeMap } from "mechanaria-engine-core/game-check";
import { blocksOf, orchestrationsIn } from "mechanaria-engine-core/graph";
import type { Lifecycle } from "mechanaria-engine-core/engine";
import type { Game } from "mechanaria-engine-core/document";
import type { Reading } from "../document/index.ts";
import type { PreviewState } from "../preview/index.ts";
import type { SampleRound } from "../rounds/index.ts";
import { eventWords, modeName } from "../round/index.ts";

export type MapAnswer = KindAnswers["by"][number];

export interface MapRow {
  readonly kind: string;
  /** In words, as in "wins evaluated". */
  readonly name: string;
  readonly answered: KindAnswers["answered"];
  /** By phase: before, main, after. */
  readonly by: readonly MapAnswer[];
  readonly claimedBy: readonly MapAnswer[];
  /** The first mode in which the same orchestrations answer this event. */
  readonly sharedWith?: string;
}

export interface MapMode {
  /** As the math names it. */
  readonly mode: string;
  readonly name: string;
  readonly rows: readonly MapRow[];
}

/** An orchestration that starts outside the round. */
export interface MapStart {
  /** What starts it, as in "input.spinPressed". */
  readonly source: string;
  readonly title: string;
  readonly at: string;
}

export interface ModeMapView {
  readonly states: readonly Lifecycle[];
  readonly modes: readonly MapMode[];
  /** Those that ask for a round, which the engine takes from Idle. */
  readonly idle: readonly MapStart[];
  readonly anytime: readonly MapStart[];
  /** An event has no answer, which is an error. */
  readonly missing: boolean;
}

const phases = ["before", "main", "after"] as const;

type MapReading = Pick<Reading, "world" | "math" | "graph">;

const maps = new WeakMap<MapReading, { game: Game; map: ModeMapView }>();

/** The map of a document, worked out once for each game and reading of it. */
export function readModeMap({
  game,
  reading,
}: {
  readonly game: Game;
  readonly reading: MapReading;
}): ModeMapView {
  const known = maps.get(reading);
  if (known?.game === game) return known.map;
  const map = workOut(game, reading);
  maps.set(reading, { game, map });
  return map;
}

function workOut(game: Game, reading: MapReading): ModeMapView {
  const map = modeMap(game, reading.world, reading.math);
  const modes = map.modes.map(({ mode, events }) => ({
    mode,
    name: modeName(mode),
    rows: events.map(rowOf),
  }));
  const shared = modes.map((mode, index) => ({
    ...mode,
    rows: mode.rows.map((row) => {
      const first = modes
        .slice(0, index)
        .find(({ rows }) => rows.some((other) => sameAnswers(row, other)));
      return first ? { ...row, sharedWith: first.name } : row;
    }),
  }));
  const asking = asksForRound(reading.graph);
  const starts = (idle: boolean) =>
    map.outside.filter(({ at }) => asking.has(at) === idle).map(startOf);
  return {
    states: map.lifecycle.map(({ state }) => state),
    modes: shared,
    idle: starts(true),
    anytime: starts(false),
    missing: modes.some(({ rows }) =>
      rows.some(({ answered }) => answered === "missing"),
    ),
  };
}

function rowOf({ kind, answered, by, claimedBy }: KindAnswers): MapRow {
  return {
    kind,
    name: eventWords(kind).name,
    answered,
    by: phases.flatMap((phase) => by.filter((one) => one.phase === phase)),
    claimedBy,
  };
}

function sameAnswers(row: MapRow, other: MapRow): boolean {
  const answers = ({ by }: MapRow) =>
    by.map(({ phase, at }) => `${phase} ${at}`).join();
  return (
    row.kind === other.kind &&
    row.answered === "answered" &&
    answers(row) === answers(other)
  );
}

function startOf({
  target,
  event,
  title,
  at,
}: ModeMap["outside"][number]): MapStart {
  return { source: `${target}.${event}`, title, at };
}

/** Where the orchestrations are that ask the server for a round. */
function asksForRound(graph: Reading["graph"]): ReadonlySet<string> {
  return new Set(
    orchestrationsIn(graph)
      .filter((one) =>
        blocksOf(one).some(
          ({ block }) =>
            block.block === "call" &&
            block.target === "network" &&
            block.trigger === "requestRound",
        ),
      )
      .map(({ at }) => at),
  );
}

/**
 * The event the player saw last: the one at the preview's step while the round is
 * presented. There is none before the round starts and after it ends.
 */
export function currentEvent(
  rounds: readonly SampleRound[],
  {
    round,
    step,
    lifecycle,
  }: Pick<PreviewState, "round" | "step" | "lifecycle">,
): { readonly mode: string; readonly kind: string } | undefined {
  if (lifecycle !== "presenting") return undefined;
  const event = rounds.find(({ id }) => id === round)?.answer.round.events[
    step - 1
  ];
  const mode = event?.modePath.at(-1);
  return event && mode !== undefined
    ? { mode, kind: event.payload.kind }
    : undefined;
}
