import { Button } from "@slotbench/ui/button";
import { Skeleton } from "@slotbench/ui/skeleton";
import { readRecordedRound } from "../breakdown";
import type { RecordedEvent } from "../breakdown";
import type { SampleSelection } from "../sampling";
import type { Analysis } from "../evidence";
import { isActive } from "../../round-contract/topology";
import type { Layout } from "../../round-contract/topology";
import { useState, useEffect } from "react";
import type { Result } from "./grouping";
import { generationMessage } from "../../runs/client";
import { multiplier } from "../../model/live-mix-display";
import type { LinesDraft } from "../../model/lines-draft";
import { BreakdownError, Facts, SymbolBadge } from "./parts";
import { displayId, matchSymbol, modePathLabel, neutral } from "./grouping";

type Ledger = Awaited<ReturnType<typeof readRecordedRound>>;

export function EventInspector({
  selection: { owner, run },
  analysis,
  reference,
  layout,
  onClose,
  draft,
  breakdown = false,
}: {
  selection: SampleSelection;
  analysis: Analysis;
  reference: RecordedEvent;
  layout?: Layout;
  onClose: () => void;
  draft?: LinesDraft | undefined;
  breakdown?: boolean;
}) {
  const [state, setState] = useState<Result<Ledger>>();
  const [attempt, setAttempt] = useState(0);
  const { ordinal, sequence } = reference;
  const [index, setIndex] = useState(sequence);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void readRecordedRound(
      { owner, run },
      analysis,
      { ordinal, sequence },
      signal,
    ).then(
      (data) => {
        if (!signal.aborted) setState({ data });
      },
      (error: unknown) => {
        if (!signal.aborted) setState({ error: generationMessage(error) });
      },
    );
    return () => controller.abort();
  }, [owner, run, analysis, ordinal, sequence, attempt]);
  if (!state)
    return breakdown ? (
      <Skeleton
        rows={2}
        label="Loading recorded round…"
        className="breakdown-skeleton"
      />
    ) : (
      <p role="status">Loading recorded round…</p>
    );
  if ("error" in state)
    return breakdown ? (
      <BreakdownError
        title="Could not open this round"
        description="The breakdown stays on screen."
        error={state.error}
        retry={() => {
          setState(undefined);
          setAttempt((n) => n + 1);
        }}
      />
    ) : (
      <p role="alert">{state.error}</p>
    );
  const { data } = state;
  const event = data[index];
  if (!event) return null;
  const { payload } = event;
  let grid: (string | null)[][] | undefined;
  let lockedValues = new Map<string, bigint>();
  for (const frame of data.slice(0, index + 1)) {
    switch (frame.payload.kind) {
      case "feature-entered":
      case "feature-exited":
        grid = undefined;
        lockedValues = new Map();
        break;
      case "spin-started":
        grid = undefined;
        break;
      case "grid-revealed":
      case "cells-revealed":
        grid = frame.payload.columns;
        if (
          "lockedValues" in frame.payload &&
          frame.payload.lockedValues !== undefined
        ) {
          lockedValues = new Map(
            frame.payload.lockedValues.map(([pos, amt]) => [String(pos), amt]),
          );
        }
        break;
      case "grid-transformed":
        grid = frame.payload.after;
        if (frame.payload.lockedValues !== undefined) {
          lockedValues = new Map(
            frame.payload.lockedValues.map(([pos, amt]) => [String(pos), amt]),
          );
        }
        break;
    }
  }
  const name =
    payload.kind.charAt(0).toUpperCase() +
    payload.kind.slice(1).replaceAll("-", " ");
  const symbolName = (id: string) =>
    breakdown ? (matchSymbol(id, draft)?.name ?? id) : id;
  const controls = (
    <div className="analysis-event-actions">
      <Button
        type="button"
        variant="secondary"
        wrap={!breakdown}
        className={breakdown ? undefined : "analysis-small-btn"}
        aria-label="Previous event"
        disabled={index === 0}
        onClick={() => setIndex(index - 1)}
      >
        {breakdown ? "‹ Previous" : "Previous event"}
      </Button>
      {breakdown && (
        <small aria-live="polite">
          {index + 1} of {data.length}
        </small>
      )}
      <Button
        type="button"
        variant="secondary"
        wrap={!breakdown}
        className={breakdown ? undefined : "analysis-small-btn"}
        aria-label="Next event"
        disabled={index === data.length - 1}
        onClick={() => setIndex(index + 1)}
      >
        {breakdown ? "Next ›" : "Next event"}
      </Button>
    </div>
  );
  return (
    <div className="analysis-event-inspector">
      <div className="analysis-kv-row">
        <h3>{breakdown ? name : "Recorded event"}</h3>
        <Button
          type="button"
          variant={breakdown ? "quiet" : "secondary"}
          wrap={!breakdown}
          className={breakdown ? undefined : "analysis-small-btn"}
          onClick={onClose}
        >
          Clear
        </Button>
      </div>
      {breakdown ? (
        <>
          <p className="breakdown-footnote" title={event.modePath.join(" › ")}>
            Seed {ordinal} · {modePathLabel(event.modePath, draft)}
          </p>
          {controls}
        </>
      ) : (
        <>
          <p>
            Seed {ordinal} · event {index + 1} of {data.length}
          </p>
          <h4 className="analysis-event-name">{name}</h4>
          <p>{event.modePath.join(" / ")}</p>
        </>
      )}
      {grid &&
        (() => {
          const colCount = grid.length;
          const rowCount =
            grid.reduce((max, column) => Math.max(max, column.length), 0) || 3;
          const dense = colCount >= 6 || rowCount >= 5;
          const applicableLayout =
            layout !== undefined &&
            layout.heights.length === colCount &&
            layout.heights.every((height) => height >= 1 && height <= rowCount)
              ? layout
              : undefined;
          return (
            <div className="analysis-event-grid-wrap">
              <table
                className="analysis-event-grid"
                data-dense={dense ? "true" : undefined}
              >
                <caption>Recorded grid</caption>
                <tbody>
                  {Array.from({ length: rowCount }, (_, row) => (
                    <tr key={row}>
                      {grid.map((column, col) => {
                        const raw = column[row] ?? null;
                        const locked = lockedValues.get(`${col},${row}`);
                        const inactive =
                          raw === null &&
                          locked === undefined &&
                          applicableLayout !== undefined &&
                          !isActive(applicableLayout, [col, row]);
                        if (inactive) {
                          return (
                            <td
                              key={col}
                              className="is-inactive"
                              data-inactive="true"
                              aria-label="Inactive cell"
                            />
                          );
                        }
                        return (
                          <td
                            key={col}
                            data-empty={raw === null ? "true" : undefined}
                            title={breakdown ? (raw ?? undefined) : undefined}
                            aria-label={
                              breakdown && locked !== undefined
                                ? "Coin " + multiplier(locked)
                                : breakdown && raw
                                  ? symbolName(raw)
                                  : undefined
                            }
                          >
                            {breakdown && locked !== undefined ? (
                              <span className="breakdown-coin">
                                <strong>{multiplier(locked)}</strong>
                                <small>Coin</small>
                              </span>
                            ) : breakdown && raw ? (
                              <SymbolBadge
                                symbol={matchSymbol(raw, draft)}
                                label={symbolName(raw)}
                                color={neutral}
                              />
                            ) : (
                              <>
                                {raw ?? "—"}
                                {locked !== undefined
                                  ? ` (${multiplier(locked)})`
                                  : ""}
                              </>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })()}
      {breakdown && !grid && (
        <p className="breakdown-event-no-grid">
          {data
            .slice(index + 1)
            .some(({ payload: upcoming }) => upcoming.kind === "grid-revealed")
            ? "No grid yet. The next spin reveals one."
            : "No grid at this event."}
        </p>
      )}
      {payload.kind === "award-applied" &&
        (breakdown ? (
          <>
            <Facts
              figures
              items={[
                { label: "Requested", value: multiplier(payload.requested) },
                { label: "Credited", value: multiplier(event.delta) },
              ]}
            />
            {"id" in payload && /^feat-\d+-full-grid$/u.test(payload.id) && (
              <p>Full-grid bonus</p>
            )}
            {"id" in payload && /^feat-\d+-lock-\d+-\d+$/u.test(payload.id) && (
              <p>Deferred locked coin</p>
            )}
          </>
        ) : (
          <p>
            {"id" in payload && /^feat-\d+-full-grid$/u.test(payload.id)
              ? "Full-grid bonus · "
              : "id" in payload && /^feat-\d+-lock-\d+-\d+$/u.test(payload.id)
                ? "Deferred locked coin · "
                : ""}
            Requested {multiplier(payload.requested)} · Credited{" "}
            {multiplier(event.delta)}
          </p>
        ))}
      {payload.kind === "variable-set" &&
        (breakdown ? (
          <Facts
            items={[
              {
                label: "Variable",
                value: <span title={payload.id}>{displayId(payload.id)}</span>,
              },
              {
                label: "Change",
                value:
                  String(payload.previous?.value ?? "—") +
                  " → " +
                  String(payload.value.value),
              },
            ]}
          />
        ) : (
          <p>
            {payload.id} · {String(payload.previous?.value ?? "—")} →{" "}
            {String(payload.value.value)}
          </p>
        ))}
      {payload.kind === "grid-transformed" &&
        (breakdown ? (
          <Facts
            items={[
              {
                label: "Action",
                value: (
                  <span title={payload.action}>
                    {payload.action === "carry-lock"
                      ? "Carry locked coins"
                      : displayId(payload.action)}
                  </span>
                ),
              },
              ...(payload.lockedValues?.length
                ? [
                    {
                      label: "Locked coins",
                      value:
                        payload.lockedValues.length +
                        ", worth " +
                        multiplier(
                          payload.lockedValues.reduce(
                            (sum, [, amount]) => sum + amount,
                            0n,
                          ),
                        ),
                    },
                  ]
                : []),
              ...(!payload.lockedValues?.length &&
              payload.heldCells?.some((cell) => cell.scope === "feature")
                ? [
                    {
                      label: "Sticky cells",
                      value: payload.heldCells.filter(
                        (cell) => cell.scope === "feature",
                      ).length,
                    },
                  ]
                : []),
              ...(payload.subtotal !== undefined
                ? [
                    {
                      label: "Coins before markers",
                      value: multiplier(payload.subtotal),
                    },
                    { label: "Visible markers", value: payload.markerCount },
                  ]
                : []),
              ...(payload.collected > 0n
                ? [{ label: "Collected", value: multiplier(payload.collected) }]
                : []),
            ]}
          />
        ) : (
          <p>
            {payload.action} · {payload.operation}
            {payload.lockedValues &&
              payload.lockedValues.length > 0 &&
              ` · ${payload.lockedValues.length} locked coins (${multiplier(
                payload.lockedValues.reduce((acc, [, amt]) => acc + amt, 0n),
              )})`}
            {payload.heldCells &&
              (!payload.lockedValues || payload.lockedValues.length === 0) &&
              payload.heldCells.some((c) => c.scope === "feature") &&
              ` · ${payload.heldCells.filter((c) => c.scope === "feature").length} sticky`}
            {payload.markerCount !== undefined &&
              ` · ×${payload.markerCount} markers`}
            {payload.collected > 0n && ` · +${multiplier(payload.collected)}`}
          </p>
        ))}
      {payload.kind === "win-rules-evaluated" &&
        (() => {
          const accepted = payload.candidates.filter(
            (candidate) => candidate.disposition === "accepted",
          );
          if (
            !accepted.length ||
            (!breakdown &&
              !accepted.some(
                (candidate) =>
                  "ways" in candidate && candidate.ways && candidate.ways > 1,
              ))
          )
            return null;
          const values = accepted
            .map((candidate) =>
              "ways" in candidate && candidate.ways && candidate.ways > 1
                ? symbolName(candidate.symbolId) +
                  (breakdown
                    ? ", " + candidate.ways + " ways"
                    : " (" + candidate.ways + " ways)")
                : symbolName(candidate.symbolId),
            )
            .join(breakdown ? " · " : ", ");
          return breakdown ? (
            <Facts
              items={[
                {
                  label: "Accepted",
                  value: (
                    <span
                      title={accepted
                        .map(({ symbolId }) => symbolId)
                        .join(", ")}
                    >
                      {values}
                    </span>
                  ),
                },
              ]}
            />
          ) : (
            <p>{values}</p>
          );
        })()}
      {breakdown ? (
        <Facts
          items={[
            { label: "Running total", value: multiplier(event.runningTotal) },
          ]}
        />
      ) : (
        <>
          <p>Running total {multiplier(event.runningTotal)}</p>
          {controls}
        </>
      )}
    </div>
  );
}
