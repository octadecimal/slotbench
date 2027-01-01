import { Button } from "@slotbench/ui/button";
import { Toggle } from "@slotbench/ui/toggle";
import { useId, useRef, useState } from "react";
import { useStudioSelector, useStudioValue } from "../model/draft";
import { fitSession } from "../fit/fit-session";
import {
  fitArrangementHelp,
  fitCountScope,
  geneticGeneSupport,
} from "../fit/fit-settings";
import { gameView } from "../model/lines-game-view";
import type { LinesDraft, LinesSymbol, ReelStop } from "../model/lines-draft";
import {
  editModeSection,
  effectiveModeId,
  modeEditLabel,
  resolveModeDraft,
} from "../model/mode-overrides";
import type { ResolvedModeDraft } from "../model/mode-overrides";
import {
  countStops,
  maxReelLength,
  reelConstraints,
  resizeReels,
  setReelConstraints,
} from "../model/reel-constraints";
import {
  changeStop,
  isLocked,
  stopId,
  toggleStopLock,
} from "../model/reel-edits";
import type { StopEdit } from "../model/reel-edits";
import { ReelFrequencyControls } from "./reel-frequency-controls";
import { ReelLengthControls } from "./reel-length-controls";
import { reelWeightRows, regenerateReel } from "../model/reel-weighting";
import {
  findOnReel,
  reelViewing,
  selectedStop,
  stopSelection,
  wrap,
} from "../model/reel-viewing";
import type { EditorProps } from "../model/registry";
import { SymbolGlyph } from "../stage-kit/symbol-glyph";
import { SymbolDetails } from "./symbol-inspector";

interface Notice {
  readonly kind: "ok" | "error";
  readonly message: string;
}

function RebuildReelForm({
  length,
  pending,
  onRebuild,
}: {
  length: number;
  pending: boolean;
  onRebuild: (nextLength: number) => void;
}) {
  const [lengthText, setLengthText] = useState(String(length));
  const inputRef = useRef<HTMLInputElement>(null);

  function submit() {
    const input = inputRef.current;
    if (input && !input.reportValidity()) return;
    const parsed = Number(lengthText);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > maxReelLength)
      return;
    onRebuild(parsed);
  }

  return (
    <form
      className="studio-reel-rebuild"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label className="studio-reel-stop-field">
        <span>Strip length</span>
        <input
          ref={inputRef}
          type="number"
          min={1}
          max={maxReelLength}
          step={1}
          required
          disabled={pending}
          value={lengthText}
          onChange={(event) => setLengthText(event.currentTarget.value)}
        />
      </label>
      <Button
        type="submit"
        variant="secondary"
        wrap
        className="studio-preview-full"
        disabled={pending}
      >
        Rebuild this reel
      </Button>
    </form>
  );
}

function DrawSourceDisclosure({
  source,
  disabled,
  strictStopsOption,
  defaultOpen,
  onChangeSource,
}: {
  source: "cyclic" | "independent";
  disabled: boolean;
  /** The grid option that reads stops in order and so needs reel strips. */
  strictStopsOption?: "Reel shift" | "Symbol drops" | undefined;
  defaultOpen?: boolean;
  onChangeSource: (source: string) => void;
}) {
  const description = useId();
  return (
    <details className="studio-reel-lengths" open={defaultOpen}>
      <summary>Draw source</summary>
      <label className="studio-reel-field">
        Source
        <select
          aria-label="Draw source"
          aria-describedby={strictStopsOption ? description : undefined}
          value={source}
          disabled={disabled}
          onChange={(event) => onChangeSource(event.target.value)}
        >
          <option value="cyclic">Cyclic reel strips</option>
          <option
            value="independent"
            disabled={strictStopsOption !== undefined}
          >
            Independent cells
          </option>
        </select>
      </label>
      {strictStopsOption && (
        <p className="studio-symbol-note" id={description}>
          {strictStopsOption} requires cyclic reel strips. Turn off{" "}
          {strictStopsOption} to use independent cells.
        </p>
      )}
    </details>
  );
}

function StopControls({
  draft,
  resolved,
  position,
  symbol,
  inWindow,
  pending,
}: {
  draft: EditorProps<LinesDraft>["draft"];
  resolved: ResolvedModeDraft;
  position: ReelStop;
  symbol: LinesSymbol;
  inWindow: boolean;
  pending: boolean;
}) {
  const { reel, stop } = position;
  const value = resolved.draft;
  const [problem, setProblem] = useState("");
  const strip = value.strips[reel] ?? [];
  const rules = reelConstraints(value, reel);
  const locked = isLocked(value, position);
  const readOnly = resolved.isChild && resolved.inherited.reels;
  const disabled = pending || readOnly;

  function edit(
    label: string,
    change: (current: LinesDraft) => LinesDraft,
    nextStop = stop,
  ) {
    if (readOnly || draft.pending.get()) return;
    const before = draft.revision.get();
    try {
      draft.edit(
        modeEditLabel(before.value, resolved.modeId, label),
        (current) => editModeSection(current, resolved.modeId, "reels", change),
      );
      if (draft.revision.get() !== before)
        draft.select(stopSelection({ reel, stop: nextStop }));
      setProblem("");
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setProblem(error.message);
    }
  }

  function insert(side: "above" | "below") {
    edit(
      `Insert reel stop ${side}`,
      (current) => changeStop(current, position, { kind: "insert", side }),
      side === "above" ? stop + 1 : stop,
    );
  }

  return (
    <div className="studio-reel-stop-editor">
      <div className="studio-reel-stop-title">
        <span className="studio-reel-stop-tile">
          <SymbolGlyph symbol={symbol} />
        </span>
        <div>
          <h2 className="ui-heading">
            Reel {reel + 1} · stop {stop + 1}
          </h2>
          <small>
            {symbol.name} ·{" "}
            {inWindow ? "in the visible window" : "outside the visible window"}
          </small>
        </div>
      </div>
      <label className="studio-reel-stop-field">
        <span>Symbol</span>
        <span className="studio-reel-symbol-field">
          <SymbolGlyph symbol={symbol} />
          <select
            aria-label="Symbol"
            value={symbol.id}
            disabled={disabled || locked}
            onChange={(event) => {
              const symbolId = event.currentTarget.value;
              edit("Change reel stop symbol", (current) =>
                changeStop(current, position, { kind: "replace", symbolId }),
              );
            }}
          >
            {value.symbols
              .filter(({ id, enabled }) => enabled || id === symbol.id)
              .map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
        </span>
      </label>
      <label className="studio-reel-stop-field">
        <span>Lock stop</span>
        <Toggle
          aria-label="Lock stop"
          checked={locked}
          disabled={disabled}
          onClick={() =>
            edit(locked ? "Unlock reel stop" : "Lock reel stop", (current) =>
              toggleStopLock(current, position),
            )
          }
        />
      </label>
      <div className="studio-reel-stop-field">
        <span>Neighbours</span>
        <div className="studio-reel-neighbours">
          {([-1, 1] as const).map((delta) => {
            const neighbour = value.symbols.find(
              ({ id }) => id === strip[wrap(stop + delta, strip.length)],
            );
            const side = delta === -1 ? "above" : "below";
            return (
              neighbour && (
                <span key={side} title={`${neighbour.name} ${side}`}>
                  <SymbolGlyph symbol={neighbour} />
                  {side}
                </span>
              )
            );
          })}
        </div>
      </div>
      <div className="studio-reel-stop-actions">
        <Button
          type="button"
          variant="secondary"
          wrap
          disabled={
            disabled ||
            rules.fixed !== undefined ||
            strip.length >= (rules.max ?? maxReelLength)
          }
          onClick={() => insert("above")}
        >
          <span aria-hidden="true">+</span> Insert above
        </Button>
        <Button
          type="button"
          variant="secondary"
          wrap
          disabled={
            disabled ||
            rules.fixed !== undefined ||
            strip.length >= (rules.max ?? maxReelLength)
          }
          onClick={() => insert("below")}
        >
          <span aria-hidden="true">+</span> Insert below
        </Button>
        <Button
          type="button"
          variant="secondary"
          wrap
          disabled={
            disabled ||
            locked ||
            rules.fixed !== undefined ||
            strip.length <= (rules.min ?? 1)
          }
          onClick={() =>
            edit(
              "Remove reel stop",
              (current) => changeStop(current, position, { kind: "remove" }),
              Math.min(stop, strip.length - 2),
            )
          }
        >
          Remove
        </Button>
      </div>
      {problem && (
        <p role="alert" className="studio-reel-notice-error">
          {problem}
        </p>
      )}
      <div className="studio-reel-stop-settings">
        <p className="ui-eyebrow">Reel {reel + 1}</p>
        <div className="studio-reel-stop-field">
          <span>Length</span>
          <span className="studio-reel-length-value">
            <output>{strip.length}</output>
            <span>
              bounds {rules.min ?? 1} to {rules.max ?? maxReelLength}
            </span>
          </span>
        </div>
        <label className="studio-reel-stop-field">
          <span>Lock reel</span>
          <Toggle
            aria-label="Lock reel"
            checked={rules.fixed !== undefined}
            disabled={disabled}
            onClick={() =>
              edit(
                rules.fixed === undefined
                  ? "Lock reel length"
                  : "Unlock reel length",
                (current) => {
                  const { fixed, ...bounds } = reelConstraints(current, reel);
                  return setReelConstraints(
                    current,
                    fixed === undefined
                      ? { ...bounds, fixed: strip.length }
                      : bounds,
                  );
                },
              )
            }
          />
        </label>
      </div>
    </div>
  );
}

function ReelSymbolSummary({
  draft,
  inspect,
  openStage,
  available,
  resolved,
  revisionId,
  pending,
  reel,
  position,
  symbol,
  stopControls = false,
  headed = false,
}: {
  draft: EditorProps<LinesDraft>["draft"];
  inspect: EditorProps<LinesDraft>["inspect"];
  openStage: EditorProps<LinesDraft>["openStage"];
  available: EditorProps<LinesDraft>["available"];
  resolved: ResolvedModeDraft;
  revisionId: number;
  pending: boolean;
  reel: number;
  position: ReelStop | undefined;
  symbol: LinesSymbol;
  stopControls?: boolean;
  headed?: boolean;
}) {
  const value = resolved.draft;
  const readOnly = resolved.isChild && resolved.inherited.reels;
  const fit = fitSession(draft);
  const searching =
    useStudioSelector(fit.state, (state) => state.kind === "running") ||
    useStudioSelector(fit.geneticState, (state) => state.kind === "running");
  const view = reelViewing(draft);
  const strip = value.strips[reel] ?? [];
  const count = countStops(strip, symbol.id);
  const totalWeight = value.symbols
    .filter(({ enabled }) => enabled)
    .reduce((sum, item) => sum + item.weight.value, 0);
  const weightTarget =
    totalWeight > 0 && symbol.enabled
      ? ((100 * symbol.weight.value) / totalWeight).toFixed(1)
      : "0.0";
  const actualShare =
    strip.length > 0 ? ((100 * count) / strip.length).toFixed(2) : "0.00";
  const eachStopShare =
    strip.length > 0 ? (100 / strip.length).toFixed(2) : "0.00";
  const hasSymbolOnBank = value.strips.some((item) => item.includes(symbol.id));
  const locked = position ? isLocked(value, position) : false;
  const rules = reelConstraints(value, reel);
  const countLocked = rules.counts.some(
    ({ symbolId }) => symbolId === symbol.id,
  );
  const support = geneticGeneSupport(draft.revision.get().value);
  const showFit =
    !resolved.isChild && available.includes("optimize") && support.reelCounts;
  const fitBlocked = support.blockedReason;
  const scope = { kind: "reel", reel } as const;
  const fitExcluded = fitCountScope(value, scope).excluded.length > 0;

  function arm(action: StopEdit) {
    if (readOnly || !position || draft.pending.get()) return;
    view.tool.set({ action, from: position, revision: revisionId });
  }

  const line = headed ? undefined : "studio-preview-line";
  const identity = (
    <>
      <div className={line}>
        <div className="studio-reel-key">
          <SymbolGlyph symbol={symbol} />
          <div>
            <h3>{symbol.name}</h3>
            <small>
              {symbol.tier} · {symbol.enabled ? "Enabled" : "Disabled"}
              {position
                ? ` · Stop ${position.stop + 1}${locked ? " · Locked" : ""}`
                : ""}
            </small>
          </div>
        </div>
      </div>
      <div className={line ?? "studio-reel-symbol-stats"}>
        <dl
          className="studio-reel-stats"
          aria-label={`${symbol.name} stops per reel`}
        >
          <div className="studio-reel-stat">
            <dt>Stops</dt>
            <dd>
              {count} / {strip.length}
            </dd>
          </div>
          <div className="studio-reel-stat">
            <dt>Actual share</dt>
            <dd>{actualShare}%</dd>
          </div>
          <div className="studio-reel-stat">
            <dt>Weight target</dt>
            <dd>{weightTarget}%</dd>
          </div>
        </dl>
        <p className="studio-symbol-note">
          {count === 0 ? "Absent from this reel. " : ""}
          Each stop represents {eachStopShare}%.
        </p>
      </div>
    </>
  );

  return (
    <>
      {headed ? (
        <div className="studio-reel-symbol-part">
          <p className="ui-eyebrow">Selected symbol</p>
          {identity}
        </div>
      ) : (
        identity
      )}
      <div className="studio-reel-primary-actions">
        {hasSymbolOnBank && (
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={() => {
              if (draft.pending.get()) return;
              view.tool.set(null);
              const next = findOnReel(draft, symbol.id);
              if (next) inspect(next);
            }}
          >
            Next {symbol.name}
          </Button>
        )}
        {position && (
          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            disabled={readOnly || pending || locked}
            onClick={() => arm("swap")}
          >
            Swap this stop
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          wrap
          className="studio-preview-full"
          disabled={pending}
          onClick={() => {
            if (draft.pending.get()) return;
            view.tool.set(null);
            draft.select({ kind: "symbol", id: symbol.id });
            gameView(draft).set("Symbols");
          }}
        >
          Edit distribution
        </Button>
      </div>
      {position && (
        <div className="studio-preview-line">
          <div className="studio-reel-secondary-actions">
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={readOnly || pending || locked}
              onClick={() => arm("move")}
            >
              Move this stop
            </Button>
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={readOnly || pending}
              onClick={() => arm("copy")}
            >
              Copy this stop
            </Button>
            {!stopControls && (
              <Button
                type="button"
                variant="secondary"
                wrap
                disabled={readOnly || pending}
                onClick={() => {
                  if (readOnly || draft.pending.get()) return;
                  view.tool.set(null);
                  draft.edit(
                    modeEditLabel(
                      draft.revision.get().value,
                      resolved.modeId,
                      locked ? "Unlock reel stop" : "Lock reel stop",
                    ),
                    (current) =>
                      editModeSection(
                        current,
                        resolved.modeId,
                        "reels",
                        (modeDraft) => toggleStopLock(modeDraft, position),
                      ),
                  );
                }}
              >
                {locked ? "Unlock stop" : "Lock stop"}
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={readOnly || pending}
              onClick={() => {
                if (readOnly || draft.pending.get()) return;
                draft.edit(
                  modeEditLabel(
                    draft.revision.get().value,
                    resolved.modeId,
                    countLocked ? "Unlock symbol count" : "Lock symbol count",
                  ),
                  (current) =>
                    editModeSection(
                      current,
                      resolved.modeId,
                      "reels",
                      (modeDraft) =>
                        setReelConstraints(modeDraft, {
                          ...rules,
                          counts: countLocked
                            ? rules.counts.filter(
                                ({ symbolId }) => symbolId !== symbol.id,
                              )
                            : [...rules.counts, { symbolId: symbol.id, count }],
                        }),
                    ),
                );
              }}
            >
              {countLocked ? "Unlock count" : "Lock count"}
            </Button>
            {showFit && (
              <Button
                type="button"
                variant="secondary"
                wrap
                disabled={
                  pending || Boolean(fitBlocked) || (fitExcluded && !searching)
                }
                onClick={() => {
                  if (!searching) {
                    fit.openGeneticScope({
                      awards: false,
                      reelCounts: true,
                      baseWeights: false,
                      featureWeights: false,
                      stripArrangement: false,
                      reel,
                    });
                  }
                  openStage("optimize");
                }}
              >
                {searching ? "View active search" : "Fit this reel"}
              </Button>
            )}
            {showFit && !searching && (
              <Button
                type="button"
                variant="secondary"
                wrap
                disabled={pending || Boolean(fitBlocked)}
                onClick={() => {
                  fit.openGeneticScope({
                    awards: false,
                    reelCounts: false,
                    baseWeights: false,
                    featureWeights: false,
                    stripArrangement: true,
                    reel,
                  });
                  openStage("optimize");
                }}
              >
                Fit arrangement
              </Button>
            )}
          </div>
          {showFit && fitBlocked && (
            <p className="studio-symbol-note">{fitBlocked}</p>
          )}
          {showFit && !fitBlocked && fitExcluded && (
            <p className="studio-symbol-note">
              This reel has applied arrangement limits. {fitArrangementHelp}
            </p>
          )}
        </div>
      )}
    </>
  );
}

export function ReelsStageInspector(
  props: EditorProps<LinesDraft> & {
    resolved: ResolvedModeDraft;
    reel: number;
    position: ReelStop | undefined;
    stopInWindow: boolean;
    settingUpIndependent: boolean;
    onChangeSource: (source: string) => void;
  },
) {
  const {
    draft,
    inspect,
    openStage,
    available,
    resolved,
    reel,
    position,
    stopInWindow,
    settingUpIndependent,
    onChangeSource,
  } = props;
  const { id, value: rootValue } = useStudioValue(draft.revision);
  const value = resolved.draft;
  const readOnly = resolved.isChild && resolved.inherited.reels;
  const pending = useStudioValue(draft.pending);
  const selection = useStudioValue(draft.selection);
  const [notice, setNotice] = useState<{
    reel: number;
    notice: Notice;
  }>();
  const source = value.source ?? "cyclic";
  const activeReel = position ? position.reel : reel;
  const strip = value.strips[activeReel] ?? [];
  const stopSymbolId = position
    ? value.strips[position.reel]?.[position.stop]
    : undefined;
  const selectedSymbolId =
    stopSymbolId ??
    (selection?.kind === "symbol" ? selection.id : undefined) ??
    value.symbols.find(({ enabled }) => enabled)?.id ??
    value.symbols[0]?.id;
  const symbol = value.symbols.find((item) => item.id === selectedSymbolId);
  const visibleNotice = notice?.reel === activeReel ? notice.notice : undefined;

  if (source === "independent" || settingUpIndependent) {
    return (
      <div className="studio-reel-inspector">
        <DrawSourceDisclosure
          source={source}
          disabled={readOnly || pending || settingUpIndependent}
          defaultOpen
          onChangeSource={onChangeSource}
        />
        <div className="studio-preview-line">
          <SymbolDetails {...props} />
        </div>
      </div>
    );
  }

  function rebuild(nextLength: number) {
    if (readOnly || draft.pending.get()) return;
    try {
      draft.edit(
        modeEditLabel(
          rootValue,
          resolved.modeId,
          `Rebuild reel ${activeReel + 1}`,
        ),
        (current) =>
          editModeSection(current, resolved.modeId, "reels", (modeDraft) => {
            const currentStrip = modeDraft.strips[activeReel];
            if (!currentStrip) return modeDraft;
            if (nextLength === currentStrip.length) {
              return regenerateReel(
                modeDraft,
                activeReel,
                reelWeightRows(modeDraft, activeReel),
              );
            }
            const fill =
              modeDraft.symbols.find(({ enabled }) => enabled)?.id ?? "";
            const resized = resizeReels(
              modeDraft,
              new Map([[activeReel, nextLength]]),
              fill,
            );
            return regenerateReel(
              resized,
              activeReel,
              reelWeightRows(resized, activeReel),
            );
          }),
      );
      setNotice({
        reel: activeReel,
        notice: {
          kind: "ok",
          message: `Rebuilt reel ${activeReel + 1} from weights.`,
        },
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setNotice({
        reel: activeReel,
        notice: { kind: "error", message: error.message },
      });
    }
  }

  return (
    <div className="studio-reel-inspector">
      {position && symbol ? (
        <StopControls
          key={`${resolved.modeId}:${stopId(position)}`}
          draft={draft}
          resolved={resolved}
          position={position}
          symbol={symbol}
          inWindow={stopInWindow}
          pending={pending}
        />
      ) : (
        <h2>Reel {activeReel + 1}</h2>
      )}
      <RebuildReelForm
        key={`${resolved.modeId}:${id}:${activeReel}:${strip.length}`}
        length={strip.length}
        pending={readOnly || pending}
        onRebuild={rebuild}
      />
      <p className="studio-symbol-note">
        {readOnly
          ? `Inherited from Base game. Override ${resolved.modeLabel} reels to edit.`
          : "Replaces this strip using symbol weights. Other reels stay intact."}
      </p>
      {visibleNotice && (
        <p
          className={
            visibleNotice.kind === "error"
              ? "studio-reel-notice-error"
              : "studio-reel-notice"
          }
          role={visibleNotice.kind === "error" ? "alert" : "status"}
        >
          {visibleNotice.message}
        </p>
      )}
      {symbol && (
        <ReelSymbolSummary
          headed
          draft={draft}
          inspect={inspect}
          openStage={openStage}
          available={available}
          resolved={resolved}
          revisionId={id}
          pending={pending}
          reel={activeReel}
          position={position}
          symbol={symbol}
          stopControls
        />
      )}
      <div className="studio-reel-disclosures">
        <DrawSourceDisclosure
          source={source}
          disabled={readOnly || pending}
          strictStopsOption={
            value.gridEffects?.reelShift
              ? "Reel shift"
              : value.gridEffects?.symbolDrops
                ? "Symbol drops"
                : undefined
          }
          onChangeSource={onChangeSource}
        />
        <ReelLengthControls
          draft={draft}
          value={value}
          modeId={resolved.modeId}
          readOnly={readOnly}
          reel={activeReel}
          pending={pending}
          revision={id}
        />
        <details className="studio-reel-lengths">
          <summary>Weights and arrangement</summary>
          <ReelFrequencyControls
            key={`${resolved.modeId}:${id}:${activeReel}`}
            draft={draft}
            value={value}
            modeId={resolved.modeId}
            readOnly={readOnly}
            pending={pending}
            reel={activeReel}
          />
        </details>
      </div>
    </div>
  );
}

export function ReelInspector(
  props: EditorProps<LinesDraft> & { position: ReelStop },
) {
  const { draft, inspect, openStage, available, position } = props;
  const view = useStudioValue(gameView(draft));
  const { id, value: rootValue } = useStudioValue(draft.revision);
  const storedMode = useStudioValue(draft.mode);
  const resolved = resolveModeDraft(
    rootValue,
    effectiveModeId(rootValue, storedMode),
  );
  const value = resolved.draft;
  const pending = useStudioValue(draft.pending);
  const symbolId = value.strips[position.reel]?.[position.stop];
  const symbol = value.symbols.find((item) => item.id === symbolId);
  if (view === "Reels" || !symbol) return null;

  return (
    <div className="studio-reel-inspector">
      <ReelSymbolSummary
        draft={draft}
        inspect={inspect}
        openStage={openStage}
        available={available}
        resolved={resolved}
        revisionId={id}
        pending={pending}
        reel={position.reel}
        position={position}
        symbol={symbol}
      />
    </div>
  );
}

export function useSelectedStop(draft: EditorProps<LinesDraft>["draft"]) {
  const selection = useStudioValue(draft.selection);
  const { value } = useStudioValue(draft.revision);
  const storedMode = useStudioValue(draft.mode);
  const active = resolveModeDraft(
    value,
    effectiveModeId(value, storedMode),
  ).draft;
  return selectedStop(active, selection);
}
