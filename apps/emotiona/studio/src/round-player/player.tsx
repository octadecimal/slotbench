import { useEffect, useId, useMemo, useState } from "react";
import { dispositionLabel } from "../round-contract/win-rules";
import { maximumReturnLabels } from "../round-contract/maximum-return";
import { isActive } from "../round-contract/topology";
import type { Layout } from "../round-contract/topology";
import { useDisplayFormatters } from "../preferences/format";
import { formatWagerModeName } from "../model/wager-modes";
import { eventTitle, formatReturnOnCost, projectFrame } from "./frame";
import type { PlaybackEvent, RoundPlayback } from "./source";
import "./player.css";

function Stat({ label, value }: { label: string; value: string }) {
  const id = useId();
  return (
    <div>
      <dt id={id}>{label}</dt>
      <dd aria-labelledby={id}>{value}</dd>
    </div>
  );
}

function EventDetails({ event }: { event: PlaybackEvent }) {
  const { formatPayout: formatAmount } = useDisplayFormatters();
  const { payload } = event;
  switch (payload.kind) {
    case "award-applied": {
      const awardId = "id" in payload ? payload.id : payload.lineId;
      const isFullGrid = /^feat-\d+-full-grid$/u.test(awardId);
      const lockMatch = /^feat-\d+-lock-(\d+)-(\d+)$/u.exec(awardId);
      return (
        <>
          {isFullGrid && <Stat label="Award source" value="Full-grid bonus" />}
          {lockMatch && (
            <Stat
              label="Award source"
              value={`Deferred locked coin (${Number(lockMatch[1]) + 1},${Number(lockMatch[2]) + 1})`}
            />
          )}
          {"requested" in payload && payload.requested !== event.delta && (
            <Stat
              label="Award requested"
              value={formatAmount(payload.requested)}
            />
          )}
          <Stat label="Award credited" value={formatAmount(event.delta)} />
        </>
      );
    }
    case "drawn":
      return (
        <>
          <Stat
            label="Accepted draw"
            value={`${payload.value} (range 0–${payload.bound - 1})`}
          />
          <Stat label="Rejected words" value={String(payload.rejected)} />
        </>
      );
    case "grid-transformed": {
      const featureHeldCount = payload.heldCells
        ? payload.heldCells.filter((c) => c.scope === "feature").length
        : 0;
      const spinHeldCount = payload.heldCells
        ? payload.heldCells.length - featureHeldCount
        : payload.held.length;
      return (
        <>
          <Stat
            label="Changed cells"
            value={String(payload.positions.length)}
          />
          <Stat label="Held cells" value={String(payload.held.length)} />
          {featureHeldCount > 0 && (
            <Stat label="Sticky (feature)" value={String(featureHeldCount)} />
          )}
          {payload.heldCells && spinHeldCount > 0 && (
            <Stat label="Held (spin)" value={String(spinHeldCount)} />
          )}
          {payload.drawSequences.length > 0 && (
            <Stat
              label="Draw events"
              value={payload.drawSequences
                .map((sequence) => sequence + 1)
                .join(", ")}
            />
          )}
          {payload.lockedValues && payload.lockedValues.length > 0 && (
            <Stat
              label="Locked coins"
              value={`${payload.lockedValues.length} (${formatAmount(
                payload.lockedValues.reduce((sum, [, amt]) => sum + amt, 0n),
              )})`}
            />
          )}
          {payload.collected > 0n && (
            <Stat
              label="Coin value collected"
              value={formatAmount(payload.collected)}
            />
          )}
        </>
      );
    }
    case "win-rules-evaluated":
      return payload.candidates.map((candidate) => (
        <Stat
          key={candidate.id}
          label={[
            candidate.ruleId,
            candidate.lineId,
            candidate.symbolId,
            "ways" in candidate && candidate.ways && candidate.ways > 1
              ? `${candidate.ways} ways`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          value={
            formatAmount(candidate.amount) +
            " · " +
            (candidate.disposition === "accepted"
              ? "Accepted"
              : dispositionLabel[candidate.disposition])
          }
        />
      ));
    case "wins-evaluated":
      return payload.wins.map(({ lineId, amount }) => (
        <Stat key={lineId} label={lineId} value={formatAmount(amount)} />
      ));
    case "variable-set":
      return <Stat label="Scope" value={payload.scope} />;
    default:
      return null;
  }
}

function Grid({
  columns,
  label,
  layout,
  accepted,
  changed,
  held,
  featureHeld,
  lockedValues,
}: {
  columns: (string | null)[][];
  label: string;
  layout?: Layout;
  accepted?: ReadonlySet<string>;
  changed?: ReadonlySet<string>;
  held?: ReadonlySet<string>;
  featureHeld?: ReadonlySet<string>;
  lockedValues?: ReadonlyMap<string, bigint>;
}) {
  const { formatPayout: formatAmount } = useDisplayFormatters();
  const colCount = columns.length;
  const rowCount =
    columns.reduce((max, column) => Math.max(max, column.length), 0) || 3;
  const dense = colCount >= 6 || rowCount >= 5;
  return (
    <div className="round-player-grid-wrap">
      <table
        aria-label={label}
        className="round-player-grid"
        data-dense={dense ? "true" : undefined}
      >
        <tbody>
          {Array.from({ length: rowCount }, (_, row) => (
            <tr key={row}>
              {columns.map((column, reel) => {
                const inactive =
                  layout !== undefined && !isActive(layout, [reel, row]);
                if (inactive) {
                  return (
                    <td
                      key={reel}
                      data-inactive="true"
                      aria-label="Inactive cell"
                    />
                  );
                }
                const rawSymbol = column[row] ?? null;
                const isEmpty = rawSymbol === null;
                const symbol = rawSymbol ?? "—";
                const spokenSymbol = rawSymbol ?? "Empty";
                const position = `${reel},${row}`;
                const win = accepted?.has(position);
                const edited = changed?.has(position);
                const coinAmount = lockedValues?.get(position);
                const coinLabel =
                  coinAmount !== undefined
                    ? formatAmount(coinAmount)
                    : undefined;
                const isFeatureSticky =
                  featureHeld?.has(position) || coinAmount !== undefined;
                const sticky = held?.has(position) || isFeatureSticky;
                return (
                  <td
                    key={reel}
                    data-empty={isEmpty ? "true" : undefined}
                    data-accepted={win ?? false}
                    data-changed={edited}
                    data-held={sticky}
                    data-hold-scope={
                      isFeatureSticky ? "feature" : sticky ? "spin" : undefined
                    }
                    data-locked-value={coinLabel}
                    aria-label={
                      coinLabel
                        ? `${spokenSymbol}, locked coin ${coinLabel}`
                        : win
                          ? `${spokenSymbol}, accepted position`
                          : edited
                            ? `${spokenSymbol}, changed cell`
                            : isFeatureSticky
                              ? `${spokenSymbol}, feature sticky held cell`
                              : sticky
                                ? `${spokenSymbol}, held cell`
                                : isEmpty
                                  ? "Empty cell"
                                  : undefined
                    }
                  >
                    {win && <span aria-hidden="true">✓ </span>}
                    {symbol}
                    {coinLabel && (
                      <span className="round-player-coin">{coinLabel}</span>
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
}

export function RoundPlayer({ playback }: { playback: RoundPlayback }) {
  // A new trace starts paused at its first event, even if the old one was playing.
  const [identity, setIdentity] = useState({ playback, revision: 0 });
  if (identity.playback !== playback) {
    setIdentity({ playback, revision: identity.revision + 1 });
  }
  return <PlaybackSession key={identity.revision} playback={playback} />;
}

function PlaybackSession({ playback }: { playback: RoundPlayback }) {
  const { formatPayout: formatAmount } = useDisplayFormatters();
  const wagerModeTitle = playback.wagerMode
    ? `${formatWagerModeName(playback.wagerMode)} · ${formatAmount(BigInt(playback.wagerMode.cost))}`
    : undefined;
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [announcement, setAnnouncement] = useState("");
  const last = playback.events.length - 1;
  const current = playback.events[cursor];
  const titleId = useId();
  const frame = useMemo(
    () => current && projectFrame(playback, current),
    [playback, current],
  );
  const eventOptions = useMemo(
    () =>
      playback.events.map((event) => (
        <option key={event.sequence} value={event.sequence}>
          {event.sequence + 1}. {eventTitle(event.payload)}
          {event.delta > 0n ? ` (+${formatAmount(event.delta)})` : ""}
        </option>
      )),
    [formatAmount, playback.events],
  );

  useEffect(() => {
    if (!playing || cursor === last) return;
    const timeout = window.setTimeout(() => {
      const next = cursor + 1;
      setCursor(next);
      if (next === last) setPlaying(false);
    }, 900 / speed);
    return () => window.clearTimeout(timeout);
  }, [cursor, last, playing, speed]);

  function seek(next: number, announce = false) {
    const event = playback.events[next];
    setAnnouncement(
      announce && event
        ? `Event ${next + 1} of ${last + 1}, ${eventTitle(event.payload)}`
        : "",
    );
    setPlaying(false);
    setCursor(next);
  }

  function togglePlayback() {
    setAnnouncement("");
    if (!playing && cursor === last) setCursor(0);
    setPlaying(!playing);
  }

  if (!current || !frame) return null;
  const {
    grid,
    reveal,
    forced,
    positions,
    removed,
    variables,
    held,
    featureHeld,
    lockedValues,
  } = frame;
  const change =
    current.payload.kind === "grid-transformed" ? current.payload : undefined;
  const changed = new Set(change?.positions.map(String));
  const beforeHighlight = change?.operation === "cascade" ? removed : changed;

  return (
    <section className="round-player" aria-labelledby={titleId}>
      <header className="round-player-heading">
        <h2 id={titleId}>
          {playback.label}
          {playback.wagerMode && (
            <span className="round-player-wager-badge">
              {" · "}
              {wagerModeTitle}
            </span>
          )}
        </h2>
        <span>
          Event {cursor + 1} of {last + 1}
        </span>
      </header>
      <div className="round-player-display">
        <div className="round-player-board">
          {grid ? (
            <>
              {forced && (
                <strong className="round-player-forced">Forced grid</strong>
              )}
              {change && (
                <>
                  <h4>Before action</h4>
                  <Grid
                    columns={change.before}
                    label="Grid before action"
                    {...(playback.layout !== undefined && {
                      layout: playback.layout,
                    })}
                    changed={beforeHighlight}
                  />
                  <h4>After action</h4>
                </>
              )}
              <Grid
                key={reveal}
                columns={grid.columns}
                label="Visible grid"
                {...(playback.layout !== undefined && {
                  layout: playback.layout,
                })}
                accepted={positions}
                changed={changed}
                held={held}
                featureHeld={featureHeld}
                lockedValues={lockedValues}
              />
              <dl className="round-player-stats">
                {"stops" in grid && (
                  <Stat label="Accepted stops" value={grid.stops.join(", ")} />
                )}
              </dl>
            </>
          ) : (
            <p className="round-player-empty">Waiting for a grid reveal.</p>
          )}
        </div>
        <div className="round-player-detail">
          <h3>{eventTitle(current.payload)}</h3>
          <span role="status" className="sr-only">
            {announcement}
          </span>
          <dl className="round-player-stats">
            <Stat
              label="Round total"
              value={formatAmount(current.runningTotal)}
            />
            {playback.wagerMode && (
              <>
                <Stat label="Wager mode" value={wagerModeTitle ?? ""} />
                <Stat
                  label="Return on cost"
                  value={formatReturnOnCost(
                    current.runningTotal,
                    playback.wager,
                  )}
                />
              </>
            )}
            <Stat label="Mode" value={current.modePath.join(" › ")} />
            <EventDetails event={current} />
            {current.payload.kind === "round-completed" &&
              playback.maximumReturn && (
                <>
                  <Stat
                    label="Maximum return policy"
                    value={
                      maximumReturnLabels[playback.maximumReturn.policy.kind]
                    }
                  />
                  <Stat
                    label="Raw round award"
                    value={formatAmount(playback.maximumReturn.rawAward)}
                  />
                  <Stat
                    label="Credited round award"
                    value={formatAmount(playback.maximumReturn.creditedAward)}
                  />
                  {playback.kind !== "scenario" && (
                    <Stat
                      label="Pool eligibility"
                      value={
                        playback.maximumReturn.poolEligible
                          ? "Eligible"
                          : "Excluded"
                      }
                    />
                  )}
                </>
              )}
          </dl>
          {Object.entries(variables).map(([scope, entries]) =>
            entries && entries.size > 0 ? (
              <div key={scope} className="round-player-variables">
                <h4>{scope} state</h4>
                <dl className="round-player-stats">
                  {[...entries].map(([id, variable]) => (
                    <Stat
                      key={id}
                      label={id}
                      value={
                        variable.type === "amount"
                          ? formatAmount(variable.value)
                          : String(variable.value)
                      }
                    />
                  ))}
                </dl>
              </div>
            ) : null,
          )}
        </div>
      </div>
      <label className="round-player-seek">
        Round event
        <input
          type="range"
          min={0}
          max={last}
          value={cursor}
          aria-valuetext={`Event ${cursor + 1} of ${last + 1}, ${eventTitle(current.payload)}`}
          onChange={(event) => seek(event.currentTarget.valueAsNumber)}
        />
      </label>
      <div className="round-player-controls">
        <button
          type="button"
          onClick={() => seek(cursor - 1, true)}
          disabled={cursor === 0}
        >
          Previous
        </button>
        <button
          type="button"
          className="round-player-play"
          onClick={togglePlayback}
        >
          {playing ? "Pause" : cursor === last ? "Replay" : "Play"}
        </button>
        <button
          type="button"
          onClick={() => seek(cursor + 1, true)}
          disabled={cursor === last}
        >
          Next
        </button>
        <button type="button" onClick={() => seek(0, true)}>
          Restart
        </button>
        <label>
          Speed
          <select
            value={speed}
            onChange={(event) => setSpeed(Number(event.currentTarget.value))}
          >
            <option value={0.5}>0.5×</option>
            <option value={1}>1×</option>
            <option value={2}>2×</option>
            <option value={4}>4×</option>
          </select>
        </label>
      </div>
      <label className="round-player-stream">
        Event stream
        <select
          size={5}
          value={cursor}
          onChange={(event) => seek(Number(event.currentTarget.value))}
        >
          {eventOptions}
        </select>
      </label>
    </section>
  );
}
