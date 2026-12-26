import { Button } from "@slotbench/ui/button";
import { Panel, panelClassName } from "@slotbench/ui/panel";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  useId,
} from "react";
import { useStudioValue } from "../model/draft";
import type { StudioSelection } from "../model/draft";
import { StageInspector } from "../stage-kit/inspector-slot";
import { StrokeIcon } from "../stage-kit/icons";
import { StatusIcon, StatusRow } from "@slotbench/ui/status";
import { draftDimensions } from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";
import { ModeInheritanceBar } from "../stage-kit/mode-inheritance-bar";
import {
  editModeSection,
  effectiveModeId,
  linesMode,
  modeEditLabel,
  resolveModeDraft,
} from "../model/mode-overrides";
import {
  changedKey,
  changedOf,
  highlightOf,
  previewOf,
} from "../model/proposal-preview";
import { PaytableStageInspector } from "./paytable-inspector";
import {
  applyPayRow,
  payKey,
  payRowIssues,
  paytableAttentionLabel,
  progressions,
  proposePayRow,
  readPayCell,
} from "../model/paytable-model";
import type { Progression } from "../model/paytable-model";
import type { EditorProps } from "../model/registry";
import { SymbolGlyph } from "../stage-kit/symbol-glyph";
import "./paytable.css";

function LockIcon() {
  return (
    <StrokeIcon size={14}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </StrokeIcon>
  );
}

export function paySelection(selected: StudioSelection | null) {
  if (selected?.kind !== "paytable") return;
  const [symbolId, count] = selected.id.split(":");
  if (symbolId && /^[1-8]$/u.test(count ?? ""))
    return { symbolId, count: Number(count) };
}

function display(amount: string | undefined) {
  return amount === undefined ? "—" : `${amount}×`;
}

function toNumber(amount: string) {
  const [numerator, denominator = "1"] = amount.split("/");
  return Number(numerator) / Number(denominator);
}

function RowShape({
  amounts,
  color,
}: {
  amounts: readonly (string | undefined)[];
  color: string;
}) {
  const values = amounts.map((amount) =>
    amount === undefined ? undefined : toNumber(amount),
  );
  const max = Math.max(1, ...values.map((value) => value ?? 0));
  const points = values.flatMap((value, index) =>
    value === undefined
      ? []
      : [
          [
            4 + (56 * index) / Math.max(1, values.length - 1),
            18 - (14 * value) / max,
          ],
        ],
  );
  return (
    <svg width="64" height="20" viewBox="0 0 64 20" aria-hidden="true">
      <polyline
        points={points.map((point) => point.join(",")).join(" ")}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {points.map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="2.5" fill={color} />
      ))}
    </svg>
  );
}

function moveCell(event: KeyboardEvent<HTMLButtonElement>) {
  const column =
    event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  const row = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (!column && !row) return;
  event.preventDefault();
  const cell = event.currentTarget.closest("td");
  const current = cell?.closest("tr");
  if (!cell || !current) return;
  const target = row
    ? row < 0
      ? current.previousElementSibling
      : current.nextElementSibling
    : current;
  if (!(target instanceof HTMLTableRowElement)) return;
  target.cells[cell.cellIndex + column]
    ?.querySelector<HTMLButtonElement>("[data-tour='paytable-cell']")
    ?.focus();
}

function Curve({
  symbol,
  counts,
  current,
  proposed,
  selected,
}: {
  symbol: LinesSymbol;
  counts: readonly number[];
  current: readonly (string | undefined)[];
  proposed: ReadonlyMap<number, string> | undefined;
  selected: number;
}) {
  const next = counts.map(
    (count, index) => proposed?.get(count) ?? current[index],
  );
  const max = Math.max(
    0.1,
    ...[...current, ...next].map((amount) => toNumber(amount ?? "0")),
  );
  const x = (index: number) =>
    counts.length <= 1
      ? 140
      : 20 + (index * 240) / Math.max(1, counts.length - 1);
  const y = (amount: string) => 69 - (49 * toNumber(amount)) / max;
  const points = (row: typeof current) =>
    row
      .flatMap((amount, index) =>
        amount === undefined ? [] : [`${x(index)},${y(amount)}`],
      )
      .join(" ");
  const compact = counts.length >= 6;
  return (
    <svg className="studio-pay-curve" viewBox="0 0 280 84" aria-hidden="true">
      {proposed && (
        <polyline
          points={points(current)}
          fill="none"
          stroke={symbol.color}
          strokeWidth="2"
          opacity=".45"
        />
      )}
      <polyline
        points={points(next)}
        fill="none"
        stroke={symbol.color}
        strokeWidth="2"
        strokeDasharray={proposed ? "5 4" : undefined}
      />
      {counts.map((count, index) => {
        const amount = next[index];
        return (
          <g
            key={count}
            transform={`translate(${x(index)} 0)`}
            textAnchor="middle"
            fontSize={compact ? "10" : "12"}
          >
            {amount !== undefined && (
              <>
                <circle
                  cy={y(amount)}
                  r={count === selected ? 5 : 3.5}
                  fill={symbol.color}
                />
                <text y={y(amount) - 10} fill="var(--color-foreground)">
                  {display(amount)}
                </text>
              </>
            )}
            <text y="83" fill="var(--color-muted)">
              {count}×
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function Paytable({
  draft,
  inspect,
  openStage,
  available,
}: EditorProps<LinesDraft>) {
  const { id, value: rootValue } = useStudioValue(draft.revision);
  const storedMode = useStudioValue(draft.mode);
  const resolved = resolveModeDraft(
    rootValue,
    effectiveModeId(rootValue, storedMode),
  );
  const value = resolved.draft;
  const readOnly = resolved.isChild && resolved.inherited.paytable;
  const selected = useStudioValue(draft.selection);
  const pending = useStudioValue(draft.pending);
  // A waiting chat proposal is only drawn here; nothing is edited or locked.
  const proposal = useStudioValue(previewOf(draft));
  const pointed = useStudioValue(highlightOf(draft));
  const changes = useStudioValue(changedOf(draft));
  const paid = readOnly ? linesMode.id : resolved.modeId;
  const offered = new Map(
    proposal && !proposal.stale
      ? proposal.awards
          .filter(({ modeId }) => modeId === paid)
          .map((award) => [
            changedKey(paid, award.symbolId, award.count),
            award,
          ])
      : [],
  );
  const [preview, setPreview] = useState<{
    revision: number;
    modeId: string;
    selection: StudioSelection | null;
    shape: Progression;
  }>();
  const [focusRequest, setFocusRequest] = useState(0);
  // Held here so the phone sheet keeps it when it closes.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [applyError, setApplyError] = useState("");
  const reasonId = useId();
  const errorId = useId();
  const shapes = useRef<HTMLDivElement>(null);
  const restoreShape = useRef<Progression>(undefined);
  useLayoutEffect(() => {
    if (!restoreShape.current) return;
    shapes.current
      ?.querySelector<HTMLButtonElement>(
        `[data-shape="${restoreShape.current}"]`,
      )
      ?.focus();
    restoreShape.current = undefined;
  }, [id]);
  const issues = useMemo(() => payRowIssues(value), [value]);
  const selection = paySelection(selected);
  const symbols = value.symbols.filter(({ enabled }) => enabled);
  const symbol =
    symbols.find(({ id }) => id === (selection?.symbolId ?? selected?.id)) ??
    symbols[0];
  const dimensions = draftDimensions(value);
  const reels = dimensions.reels;
  const lowCounts = new Set([
    ...value.awards.map(({ count }) => count),
    ...(value.paytable?.rules.map(({ count }) => count) ?? []),
  ]);
  const defaultMinCount = reels <= 3 ? Math.min(2, reels) : 3;
  const counts = Array.from({ length: reels }, (_, index) => index + 1).filter(
    (count) => count >= defaultMinCount || lowCounts.has(count),
  );
  const shape =
    !readOnly &&
    preview?.revision === id &&
    preview.modeId === resolved.modeId &&
    preview.selection === selected
      ? preview.shape
      : undefined;
  const result =
    shape && symbol ? proposePayRow(value, symbol, shape) : undefined;
  const proposed = result?.values;
  const activeCount =
    selection && counts.includes(selection.count) ? selection.count : reels;

  function pick(symbolId: string, count: number) {
    setPreview(undefined);
    setApplyError("");
    inspect({ kind: "paytable", id: payKey({ symbolId, count }) });
  }

  function closePreview() {
    shapes.current
      ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      ?.focus();
    setPreview(undefined);
    setApplyError("");
  }

  function apply() {
    if (
      readOnly ||
      !symbol ||
      !proposed?.size ||
      draft.pending.get() ||
      draft.revision.get().id !== id
    )
      return;
    try {
      restoreShape.current = shape;
      draft.edit(
        modeEditLabel(
          rootValue,
          resolved.modeId,
          `Fit ${symbol.name} paytable row`,
        ),
        (current) =>
          editModeSection(current, resolved.modeId, "paytable", (modeDraft) =>
            applyPayRow(modeDraft, symbol.id, proposed),
          ),
      );
      closePreview();
    } catch (error) {
      restoreShape.current = undefined;
      if (!(error instanceof Error)) throw error;
      setApplyError(error.message);
    }
  }

  return (
    <>
      <StageInspector title="Inspector">
        <PaytableStageInspector
          draft={draft}
          openStage={openStage}
          available={available}
          resolved={resolved}
          symbol={symbol}
          count={activeCount}
          focusRequest={focusRequest}
          advancedOpen={advancedOpen}
          setAdvancedOpen={setAdvancedOpen}
          onEntryFocus={() => setFocusRequest(0)}
        >
          {symbol && (
            <section className="studio-pay-progression">
              <h3 className="ui-eyebrow">Suggest the {symbol.name} row</h3>
              <div
                className="studio-pay-progression-tabs"
                role="group"
                ref={shapes}
                aria-label="Progression shapes"
              >
                {progressions.map((option) => (
                  <Button
                    key={option}
                    data-shape={option}
                    type="button"
                    disabled={readOnly || pending}
                    aria-pressed={shape === option}
                    onClick={() => {
                      if (readOnly) return;
                      setApplyError("");
                      setPreview({
                        revision: id,
                        modeId: resolved.modeId,
                        selection: selected,
                        shape: option,
                      });
                    }}
                  >
                    {option}
                  </Button>
                ))}
              </div>
              <Curve
                symbol={symbol}
                counts={counts}
                current={counts.map(
                  (count) =>
                    readPayCell(value, { symbolId: symbol.id, count }).amount,
                )}
                proposed={proposed}
                selected={activeCount}
              />
              {shape ? (
                <div className="studio-pay-pending">
                  {result?.error && (
                    <p role="alert" id={errorId}>
                      {result.error}
                    </p>
                  )}
                  {applyError && <p role="alert">{applyError}</p>}
                  {result?.tied && (
                    <p className="studio-symbol-note">
                      Existing equal awards are kept tied. Clear “Keep equal
                      awards tied” under Advanced to let that award move within
                      match and tier order.
                    </p>
                  )}
                  <div className="studio-pay-pending-row">
                    <small aria-live="polite" id={reasonId}>
                      {proposed?.size
                        ? `${proposed.size} of ${counts.length} would change`
                        : "No awards would change."}
                    </small>
                    <div className="studio-pay-pending-actions">
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={pending}
                        onClick={closePreview}
                      >
                        Cancel preview
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={!proposed?.size || pending}
                        aria-describedby={result?.error ? errorId : reasonId}
                        onClick={apply}
                      >
                        Apply to row
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="studio-pay-pending-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled
                    aria-describedby={reasonId}
                  >
                    Apply to row
                  </Button>
                  <small className="ui-label" id={reasonId}>
                    {readOnly
                      ? `Inherited from Base game. Override ${resolved.modeLabel} paytable to edit.`
                      : pending
                        ? "Apply or cancel this edit first."
                        : "Choose a shape above to preview it first. Locked cells stay as they are."}
                  </small>
                </div>
              )}
            </section>
          )}
        </PaytableStageInspector>
      </StageInspector>
      <section className="studio-paytable" aria-label="Paytable editor">
        <ModeInheritanceBar
          draft={draft}
          resolved={resolved}
          section="paytable"
          onTransition={() => {
            setPreview(undefined);
            setApplyError("");
          }}
        />
        <div
          className={panelClassName({ className: "studio-pay-table-panel" })}
        >
          <div className="studio-pay-matrix" data-tour="paytable-matrix">
            <table aria-label="Paytable">
              <thead>
                <tr>
                  <th scope="col">
                    Symbol<span className="studio-pay-phone"> · matches</span>
                  </th>
                  {counts.map((count) => (
                    <th key={count} scope="col">
                      {count}
                      <span className="studio-pay-desktop"> matches</span>
                    </th>
                  ))}
                  <th className="studio-pay-shape" scope="col">
                    Shape
                  </th>
                  <th className="studio-pay-flag" scope="col">
                    <span className="sr-only">Status</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {symbols.map((row) => {
                  const cells = counts.map((count) =>
                    readPayCell(value, { symbolId: row.id, count }),
                  );
                  const warning = issues.has(row.id) ? (
                    <StatusIcon
                      status="attention"
                      label="Row needs attention"
                    />
                  ) : null;
                  return (
                    <tr key={row.id}>
                      <th scope="row">
                        <button
                          type="button"
                          onClick={() => pick(row.id, activeCount)}
                          disabled={pending}
                        >
                          <SymbolGlyph symbol={row} /> <span>{row.name}</span>
                          <span className="studio-pay-phone">{warning}</span>
                        </button>
                      </th>
                      {counts.map((count, index) => {
                        const cell = cells[index];
                        if (!cell) return null;
                        const { amount, policy, rule } = cell;
                        const bounds =
                          policy === "Bounded" && rule?.min && rule.max
                            ? `${rule.min}–${rule.max}×`
                            : undefined;
                        const next =
                          row === symbol ? proposed?.get(count) : undefined;
                        const key = changedKey(paid, row.id, count);
                        const offer = offered.get(key);
                        const offerText =
                          offer && (offer.after ? `${offer.after}×` : "Off");
                        const locksOnly =
                          offer !== undefined && offer.before === offer.after;
                        const peek =
                          pointed?.kind === "award" &&
                          changedKey(
                            pointed.modeId,
                            pointed.symbolId,
                            pointed.count,
                          ) === key
                            ? pointed.to
                            : undefined;
                        return (
                          <td key={count}>
                            <button
                              type="button"
                              data-tour="paytable-cell"
                              aria-label={`${row.name}, ${count} matches, ${display(amount)}, ${policy}${next ? `, proposed ${next}×` : ""}${offerText ? `, proposed ${offerText}${locksOnly ? " · locked" : ""}, not applied` : ""}`}
                              aria-pressed={
                                row === symbol && count === activeCount
                              }
                              data-proposed={next !== undefined}
                              data-preview={offer ? true : undefined}
                              data-peek-to={peek}
                              data-changed={
                                (changes?.revision === id &&
                                  changes.awards.has(key)) ||
                                undefined
                              }
                              disabled={pending}
                              title={bounds ? `Bounded ${bounds}` : undefined}
                              onClick={(event) => {
                                pick(row.id, count);
                                if (event.detail === 0) {
                                  setFocusRequest((request) => request + 1);
                                }
                              }}
                              onKeyDown={moveCell}
                            >
                              {policy === "Locked" && <LockIcon />}
                              {bounds && (
                                <span
                                  className="studio-pay-range"
                                  aria-hidden="true"
                                >
                                  {bounds}
                                </span>
                              )}
                              {offer ? (
                                <span className="studio-pay-offer">
                                  {locksOnly ? (
                                    <LockIcon />
                                  ) : (
                                    <s>{display(amount)}</s>
                                  )}{" "}
                                  <u>{offerText}</u>
                                </span>
                              ) : (
                                display(next ?? amount)
                              )}
                            </button>
                          </td>
                        );
                      })}
                      <td className="studio-pay-shape">
                        <RowShape
                          amounts={cells.map(({ amount }) => amount)}
                          color={row.color}
                        />
                      </td>
                      <td className="studio-pay-flag">{warning}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="studio-pay-legend" aria-label="Award policy legend">
            <span>
              <LockIcon /> locked
            </span>
            <span>1–2× bounded</span>
            <span>Arrow keys move between cells. Enter edits.</span>
          </div>
        </div>
        {issues.size > 0 && (
          <Panel
            className="studio-pay-issues"
            aria-label="Paytable progression issues"
          >
            <h2 className="ui-heading">
              {paytableAttentionLabel(issues.size)}
            </h2>
            {symbols.map((row) => {
              const error = issues.get(row.id);
              return (
                error && (
                  <StatusRow
                    key={row.id}
                    status="attention"
                    label={error.message}
                    statusLabel=""
                    trailing={
                      <Button
                        type="button"
                        variant="secondary"
                        aria-label={`Show ${row.name}`}
                        disabled={pending}
                        onClick={() => pick(row.id, error.count)}
                      >
                        Show
                      </Button>
                    }
                  />
                )
              );
            })}
          </Panel>
        )}
      </section>
    </>
  );
}
