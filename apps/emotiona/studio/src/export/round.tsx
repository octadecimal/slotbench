import { Panel, PanelBody, PanelHeader } from "@slotbench/ui/panel";
import { Button, IconButton } from "@slotbench/ui/button";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { generationMessage, isCount } from "../runs/client";
import type { SavedGenerationRun } from "../runs/selection";
import { useStudioValue } from "../model/draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";
import type { EditorProps } from "../model/registry";
import { SymbolGlyph } from "../stage-kit/symbol-glyph";
import { themeKitStage } from "../model/theme-kit";
import "../stage-kit/theme-kit.css";
import { useDisplayFormatters } from "../preferences/format";
import { formatWagerModeName } from "../model/wager-modes";
import { emitTourEvent } from "../stage-kit/signals";
import { StrokeIcon } from "../stage-kit/icons";
import { RoundPicker } from "./round-picker";
import { ErrorState } from "@slotbench/ui/error-state";
import { Skeleton } from "@slotbench/ui/skeleton";
import { percentage, readReplay, searchedRoundCount } from "./client";
import type { Readiness, Replay } from "./client";

type Event = Replay["events"][number];

export type ExportRoundState = { replay: Replay } | { error: string } | null;

const eventNames = {
  "round-started": "Round started",
  "spin-started": "Spin started",
  "feature-entered": "Feature entered",
  "feature-exited": "Feature exited",
  drawn: "Random draw",
  "grid-revealed": "Grid revealed",
  "cells-revealed": "Cells revealed",
  "grid-transformed": "Grid transformed",
  "variable-set": "Variable set",
  "win-rules-evaluated": "Win rules evaluated",
  "award-applied": "Award applied",
  "round-completed": "Round completed",
} satisfies Record<Event["payload"]["kind"], string>;

export function eventName({ payload }: Event) {
  const name = eventNames[payload.kind];
  switch (payload.kind) {
    case "grid-transformed":
      return `${name} · ${payload.operation}`;
    case "variable-set":
      return `${name} · ${payload.id}`;
    case "round-completed":
      return payload.reason === "hard-cap" ? `${name} · Hard cap` : name;
    default:
      return name;
  }
}

function eventDeltaLabel(
  event: Event,
  multiplier: (micros: bigint) => string,
): string | null {
  if (event.payload.kind === "award-applied" || event.delta > 0n) {
    return `+${multiplier(event.delta)}`;
  }
  if (event.payload.kind === "round-completed") {
    return `${multiplier(event.runningTotal)} total`;
  }
  return null;
}

type Grid = (string | null)[][];

function classicPositions(
  definition: readonly unknown[],
  grid: Grid,
  id: string,
  amount: bigint,
) {
  const lines: unknown = definition[8];
  const awards: unknown = definition[9];
  if (!Array.isArray(lines) || !Array.isArray(awards)) return [];
  const line: unknown = lines.find(
    (entry: unknown) => Array.isArray(entry) && entry[0] === id,
  );
  if (!Array.isArray(line) || !Array.isArray(line[1])) return [];
  const rows: unknown[] = line[1];
  if (rows.length !== 5 || !rows.every((row) => isCount(row, 2))) return [];
  const symbol = grid[0]?.[rows[0] ?? -1];
  const prefix = rows.findIndex((row, reel) => grid[reel]?.[row] !== symbol);
  const limit = prefix === -1 ? 5 : prefix;
  const count = (awards as unknown[]).reduce<number>(
    (max, award) =>
      Array.isArray(award) &&
      award[0] === symbol &&
      isCount(award[1], limit) &&
      award[2] === amount.toString()
        ? Math.max(max, award[1])
        : max,
    0,
  );
  return rows.slice(0, count).map((row, reel) => [reel, row]);
}

function frame(review: Readiness, events: Replay["events"], event: Event) {
  let grid: Grid | undefined;
  let wins:
    Extract<Event["payload"], { kind: "win-rules-evaluated" }> | undefined;
  let cascadeRemoved: readonly [number, number][] = [];
  let spinMultiplier: bigint | undefined;
  let lockedValues = new Map<string, bigint>();
  for (let index = 0; index <= event.sequence; index++) {
    const payload = events[index]?.payload;
    switch (payload?.kind) {
      case "spin-started":
      case "feature-entered":
        grid = undefined;
        wins = undefined;
        cascadeRemoved = [];
        spinMultiplier = undefined;
        break;
      case "feature-exited":
        grid = undefined;
        wins = undefined;
        cascadeRemoved = [];
        spinMultiplier = undefined;
        lockedValues = new Map();
        break;
      case "variable-set":
        if (payload.scope === "spin" && payload.id === "current-multiplier") {
          spinMultiplier =
            payload.value.type === "counter"
              ? BigInt(payload.value.value)
              : undefined;
        }
        break;
      case "grid-revealed":
      case "cells-revealed":
        grid = payload.columns;
        cascadeRemoved = [];
        if (payload.lockedValues) {
          lockedValues = new Map(
            payload.lockedValues.map(([[col, row], amount]) => [
              `${col},${row}`,
              amount,
            ]),
          );
        }
        break;
      case "grid-transformed": {
        const heldKeys = new Set(
          payload.heldCells !== undefined
            ? payload.heldCells.map((cell) => cell.position.join(","))
            : payload.held.map((pos) => pos.join(",")),
        );
        cascadeRemoved =
          payload.operation === "cascade"
            ? (wins?.candidates
                .filter(({ disposition }) => disposition === "accepted")
                .flatMap(({ positions }) => positions)
                .filter((pos) => !heldKeys.has(pos.join(",")))
                .map(([col, row]): [number, number] => [col, row]) ?? [])
            : [];
        grid = payload.after;
        wins = undefined;
        if (payload.lockedValues) {
          lockedValues = new Map(
            payload.lockedValues.map(([[col, row], amount]) => [
              `${col},${row}`,
              amount,
            ]),
          );
        }
        break;
      }
      case "win-rules-evaluated":
        wins = payload;
        cascadeRemoved = [];
        break;
    }
  }
  const { payload } = event;
  const accepted = wins?.candidates.filter(
    ({ disposition }) => disposition === "accepted",
  );
  const award =
    payload.kind === "award-applied"
      ? accepted?.find(({ id }) => id === payload.id)
      : undefined;
  const positions =
    payload.kind === "win-rules-evaluated"
      ? accepted?.flatMap(({ positions }) => positions)
      : payload.kind === "award-applied" && grid
        ? accepted
          ? award?.positions
          : classicPositions(
              review.baseDefinition,
              grid,
              payload.id,
              payload.requested,
            )
        : [];
  const removedPositions =
    payload.kind === "grid-transformed" && payload.operation === "cascade"
      ? cascadeRemoved
      : [];
  return {
    grid,
    award,
    spinMultiplier,
    line:
      payload.kind === "award-applied" && (!accepted || award?.lineId)
        ? positions
        : undefined,
    positions: new Set(positions?.map((position) => position.join(","))),
    removedPositions,
    lockedValues,
  };
}

const fallbackGlyphs: Record<
  string,
  { icon: string; name: string; color: string }
> = {
  cherry: { icon: "🍒", name: "Cherry", color: "var(--color-symbol-cherry)" },
  lemon: { icon: "🍋", name: "Lemon", color: "var(--color-symbol-lemon)" },
  bell: { icon: "🔔", name: "Bell", color: "var(--color-symbol-bell)" },
  star: { icon: "⭐", name: "Star", color: "var(--color-symbol-star)" },
  diamond: {
    icon: "💎",
    name: "Diamond",
    color: "var(--color-symbol-diamond)",
  },
  seven: { icon: "7️⃣", name: "Seven", color: "var(--color-symbol-seven)" },
};

const syntheticSetting = {
  value: 1,
  policy: "Auto" as const,
  min: 1,
  max: 1,
};

function resolveSymbol(
  symbolId: string,
  draftSymbols: readonly LinesSymbol[],
): LinesSymbol {
  const existing = draftSymbols.find((item) => item.id === symbolId);
  if (existing) return existing;
  const fallback = fallbackGlyphs[symbolId.toLowerCase()];
  return {
    id: symbolId,
    name: fallback?.name ?? symbolId,
    icon: fallback?.icon ?? symbolId,
    color: fallback?.color ?? "var(--color-muted)",
    tier: "Low",
    groups: [],
    enabled: true,
    weight: syntheticSetting,
    clustering: syntheticSetting,
  };
}

export function JsonPreview({ value }: { value: unknown }) {
  return (
    <pre className="studio-export-code">{JSON.stringify(value, null, 2)}</pre>
  );
}

export function useExportRound(
  run: SavedGenerationRun,
  owner: string,
  review: Readiness,
  round: Readiness["rounds"][number] | undefined,
  attempt = 0,
): ExportRoundState {
  const key = round
    ? `${owner}/${run.id}/${run.inputDigest}/${run.resultDigest}/${round.ordinal}/${attempt}`
    : null;
  const [loaded, setLoaded] = useState<{
    key: string;
    state: Exclude<ExportRoundState, null>;
  } | null>(null);

  useEffect(() => {
    if (!round || !key) return;
    const controller = new AbortController();
    void readReplay(run, owner, review, round, controller.signal).then(
      (replay) => {
        if (!controller.signal.aborted) setLoaded({ key, state: { replay } });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setLoaded({ key, state: { error: generationMessage(error) } });
      },
    );
    return () => controller.abort();
  }, [run, owner, review, round, key]);

  return key && loaded?.key === key ? loaded.state : null;
}

export function RoundFile({
  run,
  owner,
  review,
}: {
  run: SavedGenerationRun;
  owner: string;
  review: Readiness;
}) {
  const round = useExportRound(run, owner, review, review.rounds[0]);
  if (round && "error" in round) return <p role="alert">{round.error}</p>;
  if (round && "replay" in round)
    return <JsonPreview value={round.replay.raw} />;
  return (
    <p role="status" className="studio-export-hint">
      {review.rounds.length
        ? "Replaying sample retained round…"
        : "No retained rounds."}
    </p>
  );
}

function revealsGrid({ payload }: Event) {
  return payload.kind === "grid-revealed" || payload.kind === "cells-revealed";
}

/** A newly opened round starts where its board first has something to show. */
export function openingEventIndex(events: readonly Event[]): number {
  return Math.max(0, events.findIndex(revealsGrid));
}

/** The board of an event without a grid, sized from the round's first one. */
function emptyBoard(events: Replay["events"], index: number) {
  const first = events.find(revealsGrid);
  const next = events.findIndex(
    (event, position) => position > index && revealsGrid(event),
  );
  const columns =
    first &&
    (first.payload.kind === "grid-revealed" ||
      first.payload.kind === "cells-revealed")
      ? first.payload.columns
      : undefined;
  return {
    columns: columns?.length || 5,
    rows: Math.max(3, ...(columns ?? []).map((column) => column.length)),
    title: !first
      ? "This round recorded no grid"
      : next < 0
        ? "No grid at this event"
        : "No grid yet",
    detail: !first
      ? "Step through its events instead."
      : next < 0
        ? undefined
        : `Event ${next + 1} reveals the next one.`,
  };
}

function ReplayGrid({
  draft,
  grid,
  positions,
  line,
  lockedValues,
  empty,
}: {
  empty: ReturnType<typeof emptyBoard>;
  draft: EditorProps<LinesDraft>["draft"];
  grid: Grid | undefined;
  positions: ReadonlySet<string>;
  line: readonly (readonly number[])[] | undefined;
  lockedValues: ReadonlyMap<string, bigint>;
}) {
  const { formatPayout: multiplier } = useDisplayFormatters();
  const { value } = useStudioValue(draft.revision);
  const stage = themeKitStage(value.themeKit);
  if (!grid) {
    return (
      <div
        {...stage}
        className="studio-export-grid"
        style={
          {
            ...stage.style,
            "--export-grid-cols": empty.columns,
            "--export-grid-rows": empty.rows,
          } as CSSProperties
        }
        data-empty-board
      >
        <div className="studio-export-no-grid">
          <strong>{empty.title}</strong>
          {empty.detail && <span>{empty.detail}</span>}
        </div>
      </div>
    );
  }
  const columns = Math.max(1, grid.length);
  const rows = Math.max(3, ...grid.map((column) => column.length));
  return (
    <div
      {...stage}
      className="studio-export-grid"
      style={
        {
          ...stage.style,
          "--export-grid-cols": columns,
          "--export-grid-rows": rows,
        } as CSSProperties
      }
      data-has-win={positions.size > 0 || undefined}
      role="table"
      aria-label="Revealed grid"
    >
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} role="row" className="studio-export-grid-row">
          {grid.map((column, reel) => {
            const symbolId = column[row];
            const win = positions.has(`${reel},${row}`);
            if (symbolId === null || symbolId === undefined) {
              return (
                <div
                  key={reel}
                  role="cell"
                  className="studio-export-tile empty"
                  data-win={win ? "true" : undefined}
                >
                  <span className="studio-export-empty-dot" aria-hidden="true">
                    ·
                  </span>
                  <span className="studio-preview-sr-only">Empty</span>
                  {win && (
                    <>
                      {" "}
                      <span className="studio-preview-sr-only">Win</span>
                    </>
                  )}
                </div>
              );
            }
            const symbol = resolveSymbol(symbolId, value.symbols);
            const lockedAmount = lockedValues.get(`${reel},${row}`);
            return (
              <div
                key={reel}
                role="cell"
                className="studio-export-tile"
                data-win={win ? "true" : undefined}
                data-locked={lockedAmount !== undefined ? "true" : undefined}
              >
                <SymbolGlyph symbol={symbol} />
                {lockedAmount !== undefined && (
                  <span className="studio-export-tile-coin">
                    {multiplier(lockedAmount)}
                  </span>
                )}
                <span className="studio-preview-sr-only">{symbol.name}</span>
                {win && (
                  <>
                    {" "}
                    <span className="studio-preview-sr-only">Win</span>
                  </>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {line && line.length > 1 && (
        <svg
          className="studio-export-replay-line"
          viewBox={`0 0 ${columns} ${rows}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline
            points={line
              .map(([column = 0, row = 0]) => `${column + 0.5},${row + 0.5}`)
              .join(" ")}
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      )}
    </div>
  );
}

function eventLabel(id: string): string {
  if (id === "hold-spin") return "Hold & Spin";
  if (id === "base") return "Base game";
  return id
    .replace(/[-_]+/gu, " ")
    .replace(/\b\w/gu, (letter) => letter.toUpperCase());
}

function awardEvidence(
  event: Event,
  replayFrame: ReturnType<typeof frame>,
  format: (amount: bigint) => string,
) {
  if (event.payload.kind !== "award-applied") return null;
  const { award, line, spinMultiplier } = replayFrame;
  const lineId = award?.lineId ?? (line?.length ? event.payload.id : undefined);
  const match = award
    ? `${eventLabel(award.symbolId)} · ${award.positions.length} matched cells`
    : null;
  return {
    match,
    line: lineId ? eventLabel(lineId) : null,
    multiplier: award
      ? spinMultiplier !== undefined &&
        spinMultiplier > 1n &&
        event.payload.requested === award.amount * spinMultiplier
        ? `${award.multiplier * spinMultiplier}×`
        : `${award.multiplier}×`
      : null,
    amount: format(event.delta),
    requested:
      event.delta !== event.payload.requested
        ? format(event.payload.requested)
        : null,
  };
}

function ReplayEventStream({
  events,
  index,
  format,
  onSelect,
}: {
  events: Replay["events"];
  index: number;
  format: (amount: bigint) => string;
  onSelect: (index: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const groups: { mode: string; rows: { event: Event; index: number }[] }[] =
    [];
  for (const [position, event] of events.entries()) {
    const mode = event.modePath.at(-1) ?? "base";
    const previous = groups.at(-1);
    if (previous?.mode === mode) previous.rows.push({ event, index: position });
    else groups.push({ mode, rows: [{ event, index: position }] });
  }

  useLayoutEffect(() => {
    const viewport = list.current;
    const active = selected.current;
    if (!viewport || !active) return;
    const heading = active.parentElement?.firstElementChild;
    const top = viewport.getBoundingClientRect().top + viewport.clientTop;
    const bottom = top + viewport.clientHeight;
    const row = active.getBoundingClientRect();
    const safeTop = top + (heading?.getBoundingClientRect().height ?? 0);
    if (row.top < safeTop) viewport.scrollTop += row.top - safeTop;
    else if (row.bottom > bottom) viewport.scrollTop += row.bottom - bottom;
  }, [events, index]);

  return (
    <Panel className="studio-export-event-panel">
      <PanelHeader>
        <h2 className="ui-heading">Event stream</h2>
        <span className="ui-label">{events.length} events</span>
      </PanelHeader>
      <div
        ref={list}
        className="studio-export-events"
        role="group"
        aria-label="Event stream"
      >
        {groups.map(({ mode, rows }) => (
          <div key={rows[0]?.event.sequence}>
            <div className="ui-eyebrow studio-export-event-mode">
              {eventLabel(mode)}
            </div>
            {rows.map(({ event, index: position }) => {
              const active = position === index;
              const delta = eventDeltaLabel(event, format);
              return (
                <button
                  key={event.sequence}
                  ref={active ? selected : undefined}
                  type="button"
                  className={`studio-export-event${active ? " selected" : ""}`}
                  aria-pressed={active}
                  onClick={() => {
                    onSelect(position);
                    if (!active) emitTourEvent({ type: "export:replay-step" });
                  }}
                >
                  <span className="studio-export-event-num">
                    {String(position + 1).padStart(2, "0")}
                  </span>
                  <span className="studio-export-event-name">
                    {eventName(event)}
                  </span>
                  {delta && <small>{delta}</small>}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </Panel>
  );
}

export function RoundReplay({
  review,
  draft,
  ordinal,
  onSelectOrdinal,
  index,
  onSelectIndex,
  onInspectEvent,
  onRetry,
  replayState,
}: {
  review: Readiness;
  draft: EditorProps<LinesDraft>["draft"];
  ordinal: number | undefined;
  onSelectOrdinal: (ordinal: number) => void;
  index: number;
  onSelectIndex: (index: number) => void;
  onInspectEvent: (index: number) => void;
  onRetry: () => void;
  replayState: ExportRoundState;
}) {
  const { formatPayout: multiplier } = useDisplayFormatters();
  const round = review.rounds.find((item) => item.ordinal === ordinal);
  if (!round) {
    return (
      <Panel className="studio-export-replay-empty">
        <h2 className="ui-heading">No retained rounds</h2>
        <p>This run kept no rounds, so there is nothing to replay.</p>
      </Panel>
    );
  }
  const events =
    replayState && "replay" in replayState ? replayState.replay.events : null;
  const safeIndex = events
    ? Math.min(Math.max(0, index), Math.max(0, events.length - 1))
    : 0;
  const event = events?.[safeIndex];
  const title = event ? eventName(event) : null;
  const frameState = events && event ? frame(review, events, event) : undefined;

  const award =
    event && frameState ? awardEvidence(event, frameState, multiplier) : null;
  return (
    <div className="studio-export-replay">
      <Panel
        className="studio-export-replay-board"
        data-tour="export-replay-board"
      >
        <PanelHeader className="studio-export-replay-header">
          <RoundPicker
            rounds={review.rounds}
            searched={searchedRoundCount(review.targets.checkpoint)}
            selected={round}
            onSelect={onSelectOrdinal}
          />
          {events && (
            <span className="ui-label">
              Event {safeIndex + 1} / {events.length}
            </span>
          )}
        </PanelHeader>
        <PanelBody className="studio-export-replay-body">
          {!replayState && (
            <>
              <p role="status" className="studio-export-hint">
                Loading deterministic replay…
              </p>
              <Skeleton
                rows={15}
                rowWidths={[100]}
                showIcon={false}
                className="studio-export-replay-skeleton"
              />
            </>
          )}
          {replayState && "error" in replayState && (
            <ErrorState
              title={`Could not replay round #${String(round.ordinal).padStart(5, "0")}`}
              description={replayState.error}
              details={replayState.error}
              onRetry={onRetry}
              retryLabel="Retry round"
            />
          )}
          {events && event && title && frameState && (
            <>
              <ReplayGrid
                draft={draft}
                grid={frameState.grid}
                positions={frameState.positions}
                line={frameState.line}
                lockedValues={frameState.lockedValues}
                empty={emptyBoard(events, safeIndex)}
              />
              <div className="studio-export-replay-result">
                <div className="studio-export-replay-result-text" role="status">
                  {event.delta > 0n && (
                    <span className="ui-figure">
                      +{multiplier(event.delta)}
                    </span>
                  )}
                  <div>
                    <strong>{title}</strong>
                    {award && (
                      <p className="ui-label">
                        {[award.match, award.line ? `${award.line} line` : null]
                          .filter(Boolean)
                          .join(" · ") || `Award ${award.amount}`}
                      </p>
                    )}
                    {frameState.removedPositions.length > 0 && (
                      <p className="ui-label">
                        Removed before refill:{" "}
                        {frameState.removedPositions
                          .map(([col, row]) => `R${col + 1}·${row + 1}`)
                          .join(", ")}
                      </p>
                    )}
                  </div>
                  <div className="studio-export-replay-total">
                    <span className="studio-preview-sr-only">
                      Running total {multiplier(event.runningTotal)}
                    </span>
                    <strong aria-hidden="true">
                      {multiplier(event.runningTotal)}
                    </strong>
                    <span className="ui-label" aria-hidden="true">
                      total
                    </span>
                  </div>
                </div>
                <IconButton
                  type="button"
                  className="studio-export-inspect-btn"
                  label="Inspect event"
                  onClick={() => onInspectEvent(safeIndex)}
                >
                  <span aria-hidden="true">›</span>
                </IconButton>
              </div>
              <div className="studio-export-bar">
                <IconButton
                  type="button"
                  variant="secondary"
                  className="studio-export-restart"
                  label="Restart"
                  title="Restart"
                  data-tour="export-replay-restart"
                  disabled={safeIndex === 0}
                  onClick={() => onSelectIndex(0)}
                >
                  <StrokeIcon size={16}>
                    <path d="M5 9a7 7 0 1 1 0 6M5 4v5h5" />
                  </StrokeIcon>
                </IconButton>
                <Button
                  type="button"
                  variant="secondary"
                  className="studio-export-back"
                  disabled={safeIndex === 0}
                  onClick={() => onSelectIndex(safeIndex - 1)}
                >
                  ← Back
                </Button>
                <input
                  className="studio-export-range"
                  type="range"
                  aria-label="Event position"
                  min={0}
                  max={Math.max(0, events.length - 1)}
                  value={safeIndex}
                  aria-valuetext={`Event ${safeIndex + 1} of ${events.length}: ${title}`}
                  onChange={(change) => {
                    onSelectIndex(change.currentTarget.valueAsNumber);
                    emitTourEvent({ type: "export:replay-step" });
                  }}
                />
                <Button
                  type="button"
                  variant="secondary"
                  className="studio-export-next"
                  data-tour="export-replay-next"
                  disabled={safeIndex >= events.length - 1}
                  onClick={() => {
                    onSelectIndex(safeIndex + 1);
                    emitTourEvent({ type: "export:replay-step" });
                  }}
                >
                  Next →
                </Button>
              </div>
            </>
          )}
        </PanelBody>
      </Panel>
      {events && (
        <ReplayEventStream
          events={events}
          index={safeIndex}
          format={multiplier}
          onSelect={onInspectEvent}
        />
      )}
    </div>
  );
}

export function EventInspector({
  review,
  runId,
  replayState,
  index,
  ordinal,
  onViewPackage,
}: {
  review: Readiness;
  runId: string;
  replayState: ExportRoundState;
  index: number;
  ordinal: number | undefined;
  onViewPackage: () => void;
}) {
  const { formatPayout } = useDisplayFormatters();
  if (ordinal === undefined) {
    return <p className="studio-export-hint">No retained rounds.</p>;
  }
  if (!replayState) {
    return (
      <div className="studio-export-inspector">
        <p className="studio-export-hint">Waiting for replay evidence.</p>
      </div>
    );
  }
  if ("error" in replayState) {
    return (
      <div className="studio-export-inspector">
        <h3 className="ui-heading">No event selected</h3>
        <p className="ui-label">Try the round again, or choose another one.</p>
        <h4 className="ui-eyebrow">Selected run</h4>
        <dl className="studio-export-file-facts">
          <div>
            <dt>Run</dt>
            <dd>
              <code>{runId.slice(0, 12)}</code>
            </dd>
          </div>
          <div>
            <dt>Weighted RTP</dt>
            <dd>{percentage(review.assignedRtp)}</dd>
          </div>
          <div>
            <dt>Hit rate</dt>
            <dd>{percentage(review.assignedHitRate)}</dd>
          </div>
          <div>
            <dt>Retained rounds</dt>
            <dd>{review.rounds.length.toLocaleString()}</dd>
          </div>
        </dl>
      </div>
    );
  }
  const { events, raw } = replayState.replay;
  const firstPayload = events[0]?.payload;
  const wagerMode =
    firstPayload?.kind === "round-started" ? firstPayload.wagerMode : undefined;
  const wagerCost = wagerMode ? BigInt(wagerMode.cost) : 1_000_000n;
  const safeIndex = Math.min(
    Math.max(0, index),
    Math.max(0, events.length - 1),
  );
  const event = events[safeIndex];
  const award =
    event?.payload.kind === "award-applied"
      ? awardEvidence(event, frame(review, events, event), formatPayout)
      : null;
  const rawEvents: unknown = raw.events;
  const wire: unknown = Array.isArray(rawEvents)
    ? rawEvents[safeIndex]
    : undefined;
  const returnOnCost =
    wagerMode && event
      ? `${(Number(event.runningTotal) / Number(wagerCost)).toFixed(2)}× cost`
      : null;
  return (
    <div className="studio-export-inspector">
      {wagerMode && (
        <p className="studio-export-hint">
          <strong>
            {formatWagerModeName(wagerMode)} ·{" "}
            {formatPayout(BigInt(wagerMode.cost))}
          </strong>
          {returnOnCost ? ` · Running ${returnOnCost}` : ""}
        </p>
      )}
      {event && (
        <>
          <div>
            <h3 className="ui-heading">{eventName(event)}</h3>
            <p className="ui-label">
              Event {safeIndex + 1} of {events.length}
              {ordinal !== undefined && ` · round #${ordinal}`}
            </p>
          </div>
          <dl className="studio-export-event-facts">
            <div className="ui-well">
              <dt>Mode</dt>
              <dd>{eventLabel(event.modePath.at(-1) ?? "base")}</dd>
            </div>
            <div className="ui-well">
              <dt>Change</dt>
              <dd>{formatPayout(event.delta)}</dd>
            </div>
            <div className="ui-well">
              <dt>Total</dt>
              <dd>{formatPayout(event.runningTotal)}</dd>
            </div>
          </dl>
          {award && (
            <dl className="studio-export-file-facts">
              <div>
                <dt>Award</dt>
                <dd>
                  {award.match ? `${award.match} · ` : ""}
                  {award.amount}
                </dd>
              </div>
              {award.requested && (
                <div>
                  <dt>Requested</dt>
                  <dd>{award.requested}</dd>
                </div>
              )}
              {award.line && (
                <div>
                  <dt>Line</dt>
                  <dd>{award.line}</dd>
                </div>
              )}
              {award.multiplier && (
                <div>
                  <dt>Multiplier</dt>
                  <dd>{award.multiplier}</dd>
                </div>
              )}
            </dl>
          )}
          <h4 className="ui-eyebrow">Event record</h4>
          <JsonPreview value={wire} />
          <p className="studio-export-hint">
            Deterministic event stream. Grid positions are zero-based by reel
            and row.
          </p>
        </>
      )}
      <Button type="button" variant="secondary" onClick={onViewPackage}>
        View package
      </Button>
    </div>
  );
}
