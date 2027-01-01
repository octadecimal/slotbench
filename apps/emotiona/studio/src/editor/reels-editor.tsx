import { Panel, panelClassName } from "@slotbench/ui/panel";
import { Button } from "@slotbench/ui/button";
import {
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { isActive } from "../round-contract/topology";
import { useStudioValue } from "../model/draft";
import { StageInspector } from "../stage-kit/inspector-slot";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { editStops, stopId } from "../model/reel-edits";
import { ReelFrequencyControls } from "./reel-frequency-controls";
import { ReelsStageInspector } from "./reel-inspector";
import { ReelScrollMode } from "./reel-scroll-mode";
import { cellWeightRows, decodeReelSource } from "../model/reel-source";
import type { ReelSource } from "../model/reel-source";
import {
  reelViewing,
  selectedStop,
  stopSelection,
  wrap,
} from "../model/reel-viewing";
import { draftDimensions, reelHeightFor } from "../model/lines-draft";
import type { LinesDraft, LinesSymbol, ReelStop } from "../model/lines-draft";
import { ModeInheritanceBar } from "../stage-kit/mode-inheritance-bar";
import {
  editModeSection,
  effectiveModeId,
  modeEditLabel,
  resolveModeDraft,
} from "../model/mode-overrides";
import type { EditorProps } from "../model/registry";
import { emitTourEvent } from "../stage-kit/signals";
import { SymbolGlyph } from "../stage-kit/symbol-glyph";
import "./reels.css";

const windowRows = ["top", "middle", "bottom"];
const dragStep = 24;
const tapSlop = 8;

function ReelComposition({
  strips,
  symbols,
}: Pick<LinesDraft, "strips" | "symbols">) {
  const rows = strips.map((strip) => {
    const counts = new Map<string, number>();
    for (const symbol of strip)
      counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
    const entries = symbols
      .filter((symbol) => symbol.enabled || counts.has(symbol.id))
      .map((symbol: LinesSymbol) => ({
        ...symbol,
        count: counts.get(symbol.id) ?? 0,
      }));
    return {
      strip,
      entries,
      missing: entries.filter(({ count }) => count === 0),
    };
  });
  const gaps = rows.some(({ missing }) => missing.length > 0);
  return (
    <Panel className="studio-reel-composition" aria-label="Composition">
      <header>
        <h2 className="ui-heading">Composition</h2>
        <span>stops per symbol on each reel</span>
      </header>
      <div className="studio-reel-composition-rows">
        {rows.map(({ strip, entries, missing }, reel) => {
          return (
            <div className="studio-reel-composition-row" key={reel}>
              <b>R{reel + 1}</b>
              <div
                className="studio-reel-composition-bar"
                role="img"
                aria-label={`Reel ${reel + 1} composition: ${entries.map(({ name, count }) => `${name} ${count} of ${strip.length}`).join(", ")}`}
              >
                {entries
                  .filter(({ count }) => count > 0)
                  .map(({ id, name, color, count }) => (
                    <span
                      key={id}
                      style={{ flexGrow: count, backgroundColor: color }}
                      title={`${name}: ${count} of ${strip.length} stops`}
                    />
                  ))}
              </div>
              {gaps && (
                <span title={missing.map(({ name }) => name).join(", ")}>
                  {missing.length === 1
                    ? `no ${missing[0]?.name}`
                    : missing.length > 1
                      ? `${missing.length} symbols absent`
                      : ""}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

function visibleRowLabel(visibleIndex: number, visibleRows: number): string {
  if (visibleRows === 3) {
    return windowRows[visibleIndex] ?? `row ${visibleIndex + 1}`;
  }
  return `row ${visibleIndex + 1}`;
}

export function ReelsEditor(props: EditorProps<LinesDraft>) {
  const { draft, inspect } = props;
  const phone = usePhoneLayout();
  const { value, id } = useStudioValue(draft.revision);
  const storedMode = useStudioValue(draft.mode);
  const resolved = resolveModeDraft(value, effectiveModeId(value, storedMode));
  const active = resolved.draft;
  const readOnly = resolved.isChild && resolved.inherited.reels;
  const selection = useStudioValue(draft.selection);
  const pending = useStudioValue(draft.pending);
  const view = reelViewing(draft);
  const reel = useStudioValue(view.activeReel);
  const centers = useStudioValue(view.centers);
  const armedTool = useStudioValue(view.tool);
  const tool = !readOnly && armedTool?.revision === id ? armedTool : null;
  const [problem, setProblem] = useState<{
    tool: typeof tool;
    message: string;
  }>();
  const drag = useRef<{
    pointer: number;
    reel: number;
    x: number;
    y: number;
    steps: number;
    moved: boolean;
    enabled: boolean;
    tap: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const dimensions = draftDimensions(active);
  const layout = active.winRules?.layout;
  const visibleRows = dimensions.rows;
  const centerRow = Math.floor((visibleRows - 1) / 2);
  const contextRows = visibleRows >= 6 ? 1 : 2;
  const rowOffsets = Array.from(
    { length: visibleRows + contextRows * 2 },
    (_, index) => index - contextRows - centerRow,
  );
  const bankStyle = {
    "--grid-reels": dimensions.reels,
    "--window-offset": contextRows,
    "--window-rows": visibleRows,
  } as CSSProperties;
  const lengths = active.strips.map((strip) => strip.length);
  const length = lengths[reel] ?? 1;
  const center = wrap(centers[reel] ?? 1, length);
  const symbols = useMemo(
    () => new Map(active.symbols.map((symbol) => [symbol.id, symbol])),
    [active.symbols],
  );
  const shift = active.gridEffects?.reelShift;
  const preceding = wrap(center - centerRow - 1, length);
  const precedingSymbol = active.strips[reel]?.[preceding];
  const drops = active.gridEffects?.symbolDrops;
  // The first drop fills from the stops above the window, nearest first.
  const entering = drops
    ? Array.from({ length: Math.min(dimensions.rows, length) }, (_, above) => {
        const stop = wrap(center - centerRow - 1 - above, length);
        const id = active.strips[reel]?.[stop] ?? "";
        return `stop ${stop + 1} · ${symbols.get(id)?.name ?? id}`;
      })
    : [];
  const locked = new Set(active.lockedStops?.map(stopId));
  const selected = selection?.kind === "reel-stop" ? selection.id : undefined;
  const position = selectedStop(active, selection);
  const matchingSymbol = position
    ? active.strips[position.reel]?.[position.stop]
    : selection?.kind === "symbol"
      ? selection.id
      : undefined;
  const source: ReelSource = active.source ?? "cyclic";
  const [sourceSetupRevision, setSourceSetupRevision] = useState<string>();
  const sourceSetupKey = `${resolved.modeId}:${id}`;
  const settingUpIndependent =
    !readOnly && sourceSetupRevision === sourceSetupKey;

  function beginDrag(
    event: PointerEvent<HTMLElement>,
    column: number,
    enabled = true,
  ) {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClick.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      reel: column,
      x: event.clientX,
      y: event.clientY,
      steps: 0,
      moved: false,
      enabled,
      tap: true,
    };
  }

  function moveDrag(event: PointerEvent<HTMLElement>) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId || (event.buttons & 1) === 0)
      return;
    const dy = current.y - event.clientY;
    const dx = current.x - event.clientX;
    if (Math.abs(dx) > tapSlop || Math.abs(dy) > tapSlop) current.tap = false;
    if (!current.enabled) return;
    if (!current.moved) {
      if (Math.abs(dy) < dragStep || Math.abs(dy) < Math.abs(dx)) return;
      current.moved = true;
      suppressClick.current = true;
      view.activeReel.set(current.reel);
    }
    const steps = Math.trunc(dy / dragStep);
    const delta = steps - current.steps;
    view.shift(current.reel, delta);
    if (delta !== 0) emitTourEvent({ type: "reels:scrub" });
    current.steps = steps;
  }

  function endDrag(event: PointerEvent<HTMLElement>) {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  }

  function finishStopPointer(
    event: PointerEvent<HTMLButtonElement>,
    position: ReelStop,
    row: number,
  ) {
    const current = drag.current;
    endDrag(event);
    if (current?.pointer !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    const { left, right, top, bottom } =
      event.currentTarget.getBoundingClientRect();
    if (!current.tap || x < left || x > right || y < top || y > bottom) {
      suppressClick.current = true;
      return;
    }
    if (event.pointerType !== "touch") return;

    // Touch can release over a stop without a synthesized click after the sheet scrolls.
    suppressClick.current = true;
    choose(position, row);
  }

  function changeSource(rawSource: string) {
    if (readOnly) return;
    const nextSource = decodeReelSource(rawSource);
    if (nextSource === "independent" && (shift || drops)) return;
    if (
      nextSource === "independent" &&
      !cellWeightRows(active).some(([, weight]) => weight > 0)
    ) {
      setSourceSetupRevision(sourceSetupKey);
      return;
    }
    draft.edit(
      modeEditLabel(value, resolved.modeId, "Change draw source"),
      (current) =>
        editModeSection(current, resolved.modeId, "reels", (modeDraft) => ({
          ...modeDraft,
          source: nextSource,
        })),
    );
    if (
      nextSource === "independent" &&
      draft.selection.get()?.kind === "reel-stop"
    )
      draft.select(null);
  }

  function selectReelHeader(column: number) {
    if (draft.pending.get()) return;
    setProblem(undefined);
    view.tool.set(null);
    view.activeReel.set(column);
    if (selection?.kind === "reel-stop") {
      draft.select(
        matchingSymbol ? { kind: "symbol", id: matchingSymbol } : null,
      );
    }
    emitTourEvent({ type: "reels:inspect" });
  }

  function choose(stopPosition: ReelStop, row: number) {
    if (draft.pending.get()) return;
    if (tool) {
      try {
        const labels = {
          swap: "Swap reel stops",
          move: "Move reel stop",
          copy: "Copy reel stop",
        };
        draft.edit(
          modeEditLabel(value, resolved.modeId, labels[tool.action]),
          (current) =>
            editModeSection(current, resolved.modeId, "reels", (modeDraft) =>
              editStops(modeDraft, tool.action, tool.from, stopPosition),
            ),
        );
        view.tool.set(null);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        setProblem({ tool, message: error.message });
        return;
      }
    }
    setProblem(undefined);
    view.activeReel.set(stopPosition.reel);
    view.shift(stopPosition.reel, row);
    inspect(stopSelection(stopPosition));
  }

  return (
    <>
      <StageInspector title="Inspector">
        <ReelsStageInspector
          {...props}
          resolved={resolved}
          reel={reel}
          position={position}
          stopInWindow={
            position !== undefined &&
            rowOffsets.some((row) => {
              const index = row + centerRow;
              return (
                index >= 0 &&
                index < visibleRows &&
                (!layout || isActive(layout, [position.reel, index])) &&
                wrap(
                  (centers[position.reel] ?? 1) + row,
                  lengths[position.reel] ?? 1,
                ) === position.stop
              );
            })
          }
          settingUpIndependent={settingUpIndependent}
          onChangeSource={changeSource}
        />
      </StageInspector>
      <section
        className="studio-reels"
        aria-label="Reels"
        data-tour="reels-workspace"
      >
        <ModeInheritanceBar
          draft={draft}
          resolved={resolved}
          section="reels"
          onTransition={() => {
            setSourceSetupRevision(undefined);
            view.tool.set(null);
          }}
        />
        {settingUpIndependent && (
          <div className="studio-reel-lengths">
            <ReelFrequencyControls
              key={`${resolved.modeId}:${id}`}
              draft={draft}
              value={active}
              modeId={resolved.modeId}
              readOnly={readOnly}
              pending={pending}
              reel={reel}
              onCloseSourceSetup={() => setSourceSetupRevision(undefined)}
            />
          </div>
        )}
        {source === "independent" ? (
          <div className="studio-reel-lengths">
            <ReelFrequencyControls
              key={`${resolved.modeId}:${id}`}
              draft={draft}
              value={active}
              modeId={resolved.modeId}
              readOnly={readOnly}
              pending={pending}
              reel={reel}
            />
          </div>
        ) : (
          <>
            {(phone || !props.available.includes("targets")) && (
              <div className="studio-reels-header">
                <h2 className="ui-heading">Reel strips</h2>
                <ReelScrollMode draft={draft} disabled={pending} />
              </div>
            )}
            {shift?.reels.includes(reel) && precedingSymbol && (
              <p className="studio-note">
                Reel {reel + 1} preceding stop {preceding + 1} ·{" "}
                {symbols.get(precedingSymbol)?.name ?? precedingSymbol}
                {precedingSymbol === shift.marker && " · shift marker"}
              </p>
            )}
            {drops && (
              <p className="studio-note">
                Reel {reel + 1} can refill from above:{" "}
                {entering.join(", then ")}
              </p>
            )}

            <div
              className={panelClassName({
                className: "studio-reel-strip-panel",
              })}
            >
              <div className="studio-reel-bank-scroll">
                <div
                  className="studio-reel-bank"
                  style={bankStyle}
                  role="group"
                  aria-label="Reel bank"
                  data-tour="reels-bank"
                >
                  <div className="studio-reel-window" aria-hidden="true" />
                  {active.strips.map((strip, column) => {
                    const colHeight = reelHeightFor(active, column);
                    const heightNote =
                      layout && colHeight !== visibleRows
                        ? ` · ${colHeight}r`
                        : "";
                    return (
                      <div className="studio-reel-column" key={column}>
                        <button
                          type="button"
                          className="studio-reel-heading"
                          data-tour={`reels-header-${column}`}
                          aria-label={`Reel ${column + 1}, ${strip.length} stops${layout && colHeight !== visibleRows ? `, ${colHeight} visible rows` : ""}`}
                          aria-pressed={column === reel}
                          onClick={() => selectReelHeader(column)}
                        >
                          <b>R{column + 1}</b>
                          <small>
                            {strip.length}
                            <span> stops</span>
                            {heightNote}
                          </small>
                        </button>
                        {rowOffsets.map((row) => {
                          const stop = wrap(
                            (centers[column] ?? 1) + row,
                            strip.length,
                          );
                          const key = stopId({ reel: column, stop });
                          const symbolId = strip[stop];
                          const symbol =
                            symbolId === undefined
                              ? undefined
                              : symbols.get(symbolId);
                          if (!symbol) return null;
                          const visibleIndex = row + centerRow;
                          const inWindow =
                            visibleIndex >= 0 && visibleIndex < visibleRows;
                          const cellActive =
                            !inWindow ||
                            !layout ||
                            isActive(layout, [column, visibleIndex]);
                          const visible = inWindow
                            ? visibleRowLabel(visibleIndex, visibleRows)
                            : undefined;
                          const isLocked = locked.has(key);
                          return (
                            <button
                              className="studio-reel-stop"
                              key={row}
                              type="button"
                              data-tour="reels-stop"
                              aria-label={`Reel ${column + 1}, stop ${stop + 1}, ${symbol.name}${visible ? `, visible ${visible}` : strip.length < rowOffsets.length ? `, offset ${row}` : ""}${inWindow && !cellActive ? ", inactive" : ""}${stop === 0 ? ", wrap" : ""}${isLocked ? ", locked" : ""}`}
                              aria-pressed={selected === key}
                              data-visible={inWindow && cellActive}
                              data-inactive={
                                inWindow && !cellActive ? "true" : undefined
                              }
                              data-wrap={stop === 0}
                              data-match={
                                selection?.kind === "symbol" &&
                                matchingSymbol === symbol.id
                              }
                              disabled={pending}
                              onPointerDown={(event) =>
                                beginDrag(event, column, !tool)
                              }
                              onPointerMove={moveDrag}
                              onPointerUp={(event) =>
                                finishStopPointer(
                                  event,
                                  { reel: column, stop },
                                  row,
                                )
                              }
                              onPointerCancel={endDrag}
                              onLostPointerCapture={endDrag}
                              onClick={(event) => {
                                if (event.detail > 0 && suppressClick.current) {
                                  suppressClick.current = false;
                                  return;
                                }
                                choose({ reel: column, stop }, row);
                              }}
                            >
                              <span
                                className="studio-reel-stop-number"
                                aria-hidden="true"
                              >
                                {stop + 1}
                              </span>
                              <SymbolGlyph symbol={symbol} />
                              {inWindow && !cellActive && (
                                <span
                                  className="studio-reel-stop-inactive"
                                  aria-hidden="true"
                                >
                                  ×
                                </span>
                              )}
                              {isLocked && (
                                <span
                                  className="studio-reel-stop-lock"
                                  aria-hidden="true"
                                >
                                  <svg
                                    width="12"
                                    height="12"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                  >
                                    <rect
                                      x="5"
                                      y="11"
                                      width="14"
                                      height="9"
                                      rx="2"
                                    />
                                    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                                  </svg>
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="studio-reel-scrubber" data-tour="reels-scrubber">
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  aria-label="Previous center stop"
                  onClick={() => {
                    view.shift(reel, -1);
                    emitTourEvent({ type: "reels:scrub" });
                  }}
                >
                  ↑
                </Button>
                <div className="studio-reel-scrubber-center">
                  <span className="studio-reel-scrubber-label">
                    Reel {reel + 1} · stop {center + 1} of {length} at centre
                  </span>
                  {!tool && (
                    <button
                      type="button"
                      className="studio-reel-drag"
                      aria-label="Drag to scroll"
                      onKeyDown={(event) => {
                        if (
                          event.key !== "ArrowUp" &&
                          event.key !== "ArrowDown"
                        )
                          return;
                        event.preventDefault();
                        view.shift(reel, event.key === "ArrowUp" ? -1 : 1);
                        emitTourEvent({ type: "reels:scrub" });
                      }}
                      onPointerDown={(event) => beginDrag(event, reel)}
                      onPointerMove={moveDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      onLostPointerCapture={endDrag}
                    >
                      <span>Drag a strip or use ↑ ↓</span>
                      <span>Drag</span>
                    </button>
                  )}
                  <input
                    className="studio-reel-slider"
                    aria-label="Center stop"
                    type="range"
                    min={1}
                    max={length}
                    value={center + 1}
                    style={
                      {
                        "--reel-progress": `${length > 1 ? (100 * center) / (length - 1) : 0}%`,
                      } as CSSProperties
                    }
                    disabled={length === 1}
                    onChange={(event) => {
                      const delta =
                        event.currentTarget.valueAsNumber - center - 1;
                      view.shift(reel, delta);
                      if (delta !== 0) emitTourEvent({ type: "reels:scrub" });
                    }}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  aria-label="Next center stop"
                  onClick={() => {
                    view.shift(reel, 1);
                    emitTourEvent({ type: "reels:scrub" });
                  }}
                >
                  ↓
                </Button>
              </div>
            </div>
            {tool ? (
              <div className="studio-preview-actions">
                <p role="status">
                  {tool.action === "copy"
                    ? "Choose a destination stop on any reel."
                    : `Choose a second stop on reel ${tool.from.reel + 1} to ${tool.action}.`}
                  {tool.action === "move" &&
                    " Move follows strip order. Moving between stop 1 and the last stop shifts the whole strip."}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  onClick={() => view.tool.set(null)}
                >
                  Cancel {tool.action}
                </Button>
              </div>
            ) : null}
            {tool && problem?.tool === tool && (
              <p role="alert">{problem.message}</p>
            )}
            <ReelComposition strips={active.strips} symbols={active.symbols} />
          </>
        )}
      </section>
    </>
  );
}
