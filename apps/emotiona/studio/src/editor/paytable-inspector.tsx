import { Toggle } from "@slotbench/ui/toggle";
import { Button } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { useLayoutEffect, useRef } from "react";
import type { FormEvent, ReactNode, RefObject } from "react";
import {
  createPendingBuffer,
  useStudioSelector,
  useStudioValue,
} from "../model/draft";
import type { StudioDraft } from "../model/draft";
import { useRevealField } from "../stage-kit/pending-reveal";
import { fitSession } from "../fit/fit-session";
import { geneticGeneSupport } from "../fit/fit-settings";
import { draftDimensions } from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";
import { gameView } from "../model/lines-game-view";
import {
  editModeSection,
  effectiveModeId,
  modeEditLabel,
  resolveModeDraft,
} from "../model/mode-overrides";
import type { ResolvedModeDraft } from "../model/mode-overrides";
import {
  defaultIncrement,
  editPay,
  payKey,
  payPolicies,
  readPayCell,
  paysPerLine,
  setDefaultIncrement,
} from "../model/paytable-model";
import type { PayPolicy } from "../model/paytable-model";
import { findOnReel } from "../model/reel-viewing";
import type { EditorProps } from "../model/registry";
import { SymbolGlyph } from "../stage-kit/symbol-glyph";

const policyHelp: Record<PayPolicy, string> = {
  Auto: "Allow suggestions to choose this award.",
  Locked: "Keep this exact award when suggesting a progression.",
  Bounded: "Keep suggestions within these limits.",
  Preferred: "Favor an exact amount or a ratio to the previous enabled match.",
  Disabled:
    "Remove this match award. Shorter qualifying matches can still pay.",
};

const actions: Record<PayPolicy, string> = {
  Auto: "Set automatic",
  Locked: "Apply & lock",
  Bounded: "Apply bounds",
  Preferred: "Set preference",
  Disabled: "Disable award",
};

const presets = ["0.1", "0.2", "0.5", "1", "2", "5", "10", "25", "50", "100"];

interface DefaultIncrementPending {
  readonly modeId: string;
  readonly input: string;
  readonly error: string;
  readonly revealNonce: number;
}

const defaultIncrementState = createPendingBuffer<
  LinesDraft,
  DefaultIncrementPending
>();

function applyPendingDefaultIncrement(draft: StudioDraft<LinesDraft>): boolean {
  const store = defaultIncrementState(draft);
  const current = store.state.get();
  if (!current) return true;
  const resolved = resolveModeDraft(draft.revision.get().value, current.modeId);
  if (resolved.isChild && resolved.inherited.paytable) return false;
  try {
    draft.edit(
      modeEditLabel(
        draft.revision.get().value,
        current.modeId,
        "Set default pay increment",
      ),
      (value) =>
        editModeSection(value, current.modeId, "paytable", (modeDraft) =>
          setDefaultIncrement(modeDraft, current.input),
        ),
    );
    store.discard();
    draft.setPending(false);
    return true;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    store.state.set({
      ...current,
      error: error.message,
      revealNonce: current.revealNonce + 1,
    });
    return false;
  }
}

function stageDefaultIncrement(
  draft: StudioDraft<LinesDraft>,
  modeId: string,
  input: string,
) {
  const store = defaultIncrementState(draft);
  if (draft.pending.get() && !draft.ownsPending(store.discard)) return;
  store.state.set({
    modeId,
    input,
    error: "",
    revealNonce: store.state.get()?.revealNonce ?? 0,
  });
  draft.setPendingEdit({
    stage: "game",
    section: "Paytable",
    inInspector: true,
    name: "default pay increment",
    apply: {
      label: "Set increment",
      run: () => applyPendingDefaultIncrement(draft),
    },
    discard: {
      label: "Discard",
      run: store.discard,
    },
    reveal: () => gameView(draft).set("Paytable"),
  });
}

type PayAwardErrorField = "amount" | "min" | "max" | "increment";

interface PayAwardPending {
  readonly modeId: string;
  readonly symbolId: string;
  readonly symbolName: string;
  readonly count: number;
  readonly policy: PayPolicy;
  readonly preference: "amount" | "ratio";
  readonly amount: string;
  readonly increment: string;
  readonly min: string;
  readonly max: string;
  readonly independent: boolean;
  readonly error: string;
  readonly errorField?: PayAwardErrorField | undefined;
  readonly revealNonce: number;
}

const payAwardState = createPendingBuffer<LinesDraft, PayAwardPending>();

function inferPayAwardErrorField(
  policy: PayPolicy,
  message: string,
): PayAwardErrorField {
  if (/increment/i.test(message) || policy === "Auto" || policy === "Disabled")
    return "increment";
  if (policy === "Bounded") return /max/i.test(message) ? "max" : "min";
  return "amount";
}

function applyPendingPayAward(draft: StudioDraft<LinesDraft>): boolean {
  const store = payAwardState(draft);
  const current = store.state.get();
  if (!current) return true;
  const resolved = resolveModeDraft(draft.revision.get().value, current.modeId);
  if (resolved.isChild && resolved.inherited.paytable) return false;
  try {
    draft.edit(
      modeEditLabel(
        draft.revision.get().value,
        current.modeId,
        `Edit ${current.symbolName} · ${current.count} matches`,
      ),
      (currentDraft) =>
        editModeSection(currentDraft, current.modeId, "paytable", (modeDraft) =>
          editPay(
            modeDraft,
            { symbolId: current.symbolId, count: current.count },
            {
              policy: current.policy,
              increment: current.increment,
              min: current.min,
              max: current.max,
              preference: current.preference,
              independent: current.independent,
              amount: current.amount,
            },
          ),
        ),
    );
    store.discard();
    draft.setPending(false);
    return true;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    store.state.set({
      ...current,
      error: error.message,
      errorField: inferPayAwardErrorField(current.policy, error.message),
      revealNonce: current.revealNonce + 1,
    });
    return false;
  }
}

function stagePayAward(draft: StudioDraft<LinesDraft>, next: PayAwardPending) {
  const store = payAwardState(draft);
  if (draft.pending.get() && !draft.ownsPending(store.discard)) return;
  store.state.set(next);
  draft.setPendingEdit({
    stage: "game",
    section: "Paytable",
    inInspector: true,
    name: "paytable award",
    apply: {
      label: actions[next.policy],
      run: () => applyPendingPayAward(draft),
    },
    discard: {
      label: "Discard",
      run: store.discard,
    },
    reveal: () => {
      gameView(draft).set("Paytable");
      draft.select({
        kind: "paytable",
        id: payKey({ symbolId: next.symbolId, count: next.count }),
      });
    },
  });
}

function DefaultIncrement({
  draft,
  modeId,
  readOnly,
  initial,
  restoreFocus,
}: {
  draft: EditorProps<LinesDraft>["draft"];
  modeId: string;
  readOnly: boolean;
  initial: string;
  restoreFocus: RefObject<boolean>;
}) {
  const pending = useStudioValue(draft.pending);
  const store = defaultIncrementState(draft);
  const stored = useStudioValue(store.state);
  const editing = stored !== undefined && stored.modeId === modeId;
  const input = editing ? stored.input : initial;
  const error = editing ? stored.error : "";
  const inputRef = useRef<HTMLInputElement>(null);

  useRevealField(editing, stored?.revealNonce, () => inputRef.current);

  function reset() {
    restoreFocus.current = true;
    draft.discardPending();
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly) return;
    if (applyPendingDefaultIncrement(draft)) {
      restoreFocus.current = true;
    }
  }
  return (
    <form
      className="studio-pay-default studio-symbol-form"
      noValidate
      onSubmit={submit}
    >
      <label className="studio-pay-quick-row">
        <span>Default increment (×)</span>
        <input
          ref={(element) => {
            inputRef.current = element;
            if (element && restoreFocus.current) {
              element.focus();
              restoreFocus.current = false;
            }
          }}
          inputMode="decimal"
          aria-invalid={error ? true : undefined}
          value={input}
          disabled={readOnly || (pending && !editing)}
          onChange={(event) => {
            stageDefaultIncrement(draft, modeId, event.currentTarget.value);
          }}
        />
      </label>
      {editing && (
        <div className="studio-preview-actions">
          <Button type="submit" variant="primary" wrap>
            Set increment
          </Button>
          <Button type="button" variant="secondary" wrap onClick={reset}>
            Cancel increment
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="studio-pay-error">
          {error}
        </p>
      )}
    </form>
  );
}

function PayFields({
  draft,
  openStage,
  available,
  revisionId,
  resolved,
  symbol,
  count,
  restoreFocus,
  showFooter,
  advancedOpen = false,
  setAdvancedOpen,
  children,
}: {
  draft: EditorProps<LinesDraft>["draft"];
  openStage?: EditorProps<LinesDraft>["openStage"];
  available?: EditorProps<LinesDraft>["available"];
  revisionId: number;
  resolved: ResolvedModeDraft;
  symbol: LinesSymbol;
  count: number;
  restoreFocus: RefObject<boolean>;
  showFooter: boolean;
  advancedOpen?: boolean;
  setAdvancedOpen?: (open: boolean) => void;
  children?: ReactNode;
}) {
  const value = resolved.draft;
  const readOnly = resolved.isChild && resolved.inherited.paytable;
  const cell = { symbolId: symbol.id, count };
  const current = readPayCell(value, cell);
  const basis = current.amount ?? current.rule?.previous ?? current.increment;
  const store = payAwardState(draft);
  const stored = useStudioValue(store.state);
  const editing =
    stored !== undefined &&
    stored.modeId === resolved.modeId &&
    stored.symbolId === symbol.id &&
    stored.count === count;
  const pending = useStudioValue(draft.pending);
  const fit = fitSession(draft);
  const searching =
    useStudioSelector(fit.state, (state) => state.kind === "running") ||
    useStudioSelector(fit.geneticState, (state) => state.kind === "running");
  const formRef = useRef<HTMLFormElement>(null);
  const amountInput = useRef<HTMLInputElement>(null);
  const focusAmountOnMount = useRef(false);
  const focusMinimum = useRef(false);
  const policyBeforeLock = useRef<PayPolicy | null>(null);
  const restoreIncrementFocus = useRef(false);
  const editable = !readOnly && (!pending || editing);
  const inherited = value.paytable?.increment ?? defaultIncrement;
  const initialOverride =
    current.rule?.increment ??
    (inherited === current.increment ? "" : current.increment);
  const initialMin = current.rule?.min ?? basis;
  const initialMax = current.rule?.max ?? basis;
  const initialPreference: "amount" | "ratio" = current.rule?.ratio
    ? "ratio"
    : "amount";
  const initialIndependent = current.rule?.independent === true;
  function defaultAmountFor(
    nextPolicy: PayPolicy,
    nextPreference: "amount" | "ratio",
  ) {
    if (nextPolicy === "Preferred") {
      return nextPreference === "ratio"
        ? (current.rule?.ratio ?? "2")
        : (current.rule?.target ?? basis);
    }
    return basis;
  }
  const policy = editing ? stored.policy : current.policy;
  const preference = editing ? stored.preference : initialPreference;
  const increment = editing ? stored.increment : initialOverride;
  const min = editing ? stored.min : initialMin;
  const max = editing ? stored.max : initialMax;
  const selectedAward = editing
    ? stored.amount
    : defaultAmountFor(current.policy, initialPreference);
  const independent = editing ? stored.independent : initialIndependent;
  const error = editing ? stored.error : "";
  const errorField = editing ? stored.errorField : undefined;
  const effectiveStep = increment.trim() || inherited;
  const stepSize = Number(effectiveStep);
  const numericBasis = Number(basis);
  const sliderSteps = Math.ceil((numericBasis * 2) / stepSize);
  const hasSlider =
    (policy === "Auto" || policy === "Locked") &&
    Number.isSafeInteger(sliderSteps) &&
    sliderSteps > 1;
  const sliderIndex = Math.min(
    sliderSteps,
    Math.max(1, Math.round(Number(selectedAward || basis) / stepSize) || 1),
  );
  const input = { policy, increment, min, max, preference, independent };
  let boundsError = "";
  let movedAward: string | undefined;
  if (editing && policy === "Bounded") {
    try {
      const next = editPay(value, cell, { ...input, amount: "" });
      const { amount } = readPayCell(next, cell);
      if (amount !== current.amount) movedAward = amount;
    } catch (cause) {
      if (!(cause instanceof Error)) throw cause;
      boundsError = cause.message;
    }
  }

  useRevealField(editing, stored?.revealNonce, () =>
    formRef.current?.querySelector<HTMLElement>(
      `[data-pay-field="${stored?.errorField ?? "amount"}"]`,
    ),
  );

  const revealNonce = stored?.revealNonce;
  const revealsAdvanced =
    editing &&
    (errorField === "increment" ||
      (errorField === "amount" && policy === "Preferred"));
  useLayoutEffect(() => {
    if (revealNonce && revealsAdvanced) setAdvancedOpen?.(true);
  }, [revealNonce, revealsAdvanced, setAdvancedOpen]);
  const effectivePreference = editing ? stored.preference : initialPreference;
  const notApplied =
    editing &&
    (policy !== current.policy ||
      effectivePreference !== initialPreference ||
      (policy === "Preferred" &&
        selectedAward !== defaultAmountFor("Preferred", initialPreference)) ||
      increment !== initialOverride ||
      independent !== initialIndependent);
  const rowClass = showFooter ? "studio-pay-quick-row" : undefined;

  const support = geneticGeneSupport(draft.revision.get().value);
  const fitBlocked = support.blockedReason;
  const showFit =
    !resolved.isChild &&
    Boolean(openStage) &&
    Boolean(available?.includes("optimize")) &&
    support.awards;

  function patchPending(
    patch: Partial<
      Pick<
        PayAwardPending,
        | "policy"
        | "preference"
        | "amount"
        | "increment"
        | "min"
        | "max"
        | "independent"
      >
    >,
  ) {
    if (readOnly) return;
    const next: PayAwardPending = {
      modeId: resolved.modeId,
      symbolId: symbol.id,
      symbolName: symbol.name,
      count,
      policy: patch.policy ?? policy,
      preference: patch.preference ?? preference,
      amount: patch.amount ?? selectedAward,
      increment: patch.increment ?? increment,
      min: patch.min ?? min,
      max: patch.max ?? max,
      independent: patch.independent ?? independent,
      error: "",
      errorField: undefined,
      revealNonce: stored?.revealNonce ?? 0,
    };
    stagePayAward(draft, next);
  }

  function reset() {
    policyBeforeLock.current = null;
    restoreFocus.current = true;
    draft.discardPending();
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly) return;
    if (applyPendingPayAward(draft)) {
      policyBeforeLock.current = null;
      restoreFocus.current = true;
    }
  }

  function unlock() {
    if (readOnly || draft.pending.get()) return;
    try {
      draft.edit(
        modeEditLabel(
          draft.revision.get().value,
          resolved.modeId,
          `Unlock ${symbol.name} · ${count} matches`,
        ),
        (currentDraft) =>
          editModeSection(
            currentDraft,
            resolved.modeId,
            "paytable",
            (modeDraft) =>
              editPay(modeDraft, cell, {
                ...input,
                policy: "Auto",
                amount: "",
              }),
          ),
      );
    } catch (cause) {
      if (!(cause instanceof Error)) throw cause;
    }
  }

  function lock() {
    policyBeforeLock.current = policy;
    focusAmountOnMount.current = true;
    patchPending({
      policy: "Locked",
      amount: policy === "Locked" ? selectedAward : basis,
    });
  }

  function toggleLock() {
    if (policy !== "Locked") {
      lock();
      return;
    }
    if (!editing) {
      unlock();
      return;
    }
    const restored = policyBeforeLock.current ?? "Auto";
    policyBeforeLock.current = null;
    if (
      restored === current.policy &&
      increment === initialOverride &&
      min === initialMin &&
      max === initialMax &&
      independent === initialIndependent &&
      preference === initialPreference
    ) {
      // Keep the switch mounted and focused when reversing only the lock.
      store.discard();
      draft.setPending(false);
    } else {
      patchPending({
        policy: restored,
        amount: defaultAmountFor(restored, preference),
      });
    }
  }

  const editActions = (
    <>
      {showFooter && movedAward && (
        <p role="status" className="studio-pay-help">
          Award changes from{" "}
          {current.amount ? `${current.amount}×` : "no award"} to {movedAward}×.
        </p>
      )}
      {(boundsError || error) && (
        <p role="alert" className="studio-pay-error">
          {boundsError || error}
        </p>
      )}
      {editing && (
        <div className="studio-pay-actions">
          <Button
            type="submit"
            data-tour="paytable-apply"
            variant="primary"
            wrap
            className="studio-preview-full"
            disabled={Boolean(boundsError)}
          >
            {actions[policy]}
          </Button>
          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            onClick={reset}
          >
            Cancel edit
          </Button>
        </div>
      )}
    </>
  );

  const showPresets =
    (!showFooter || editing) &&
    (policy === "Locked" ||
      (policy === "Preferred" && preference === "amount"));
  const commonAwards = (
    <div
      className="studio-preview-actions studio-pay-presets"
      role="group"
      aria-label="Common awards"
    >
      {presets.map((amount) => (
        <button
          key={amount}
          type="button"
          onClick={() => {
            patchPending({ amount });
          }}
        >
          {amount}×
        </button>
      ))}
    </div>
  );
  const policySettings = (
    <>
      <label className={rowClass}>
        <span>Optimizer control</span>
        <select
          className="studio-pay-state"
          ref={(element) => {
            if (
              element &&
              restoreFocus.current &&
              (!showFooter || advancedOpen)
            ) {
              element.focus();
              restoreFocus.current = false;
            }
          }}
          value={policy}
          onChange={(event) => {
            const selected = payPolicies.find(
              (option) => option === event.currentTarget.value,
            );
            if (selected) {
              patchPending({
                policy: selected,
                amount: defaultAmountFor(selected, preference),
              });
            }
          }}
        >
          {payPolicies.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      </label>
      {(!showFooter || editing) && (
        <p className="studio-pay-help">{policyHelp[policy]}</p>
      )}
      {policy === "Preferred" && (
        <label className={rowClass}>
          <span>Preference</span>
          <select
            value={preference}
            onChange={(event) => {
              const nextPref =
                event.currentTarget.value === "ratio" ? "ratio" : "amount";
              patchPending({
                preference: nextPref,
                amount: defaultAmountFor("Preferred", nextPref),
              });
            }}
          >
            <option value="amount">Award</option>
            <option value="ratio">Ratio to previous award</option>
          </select>
        </label>
      )}
      {((policy === "Locked" && !showFooter) || policy === "Preferred") && (
        <label className={rowClass}>
          <span>
            {policy === "Locked"
              ? "Award ×"
              : preference === "ratio"
                ? "Preferred ratio"
                : "Preferred award ×"}
          </span>
          <input
            ref={(element) => {
              amountInput.current = element;
              if (element && focusAmountOnMount.current) {
                focusAmountOnMount.current = false;
                element.focus();
              }
            }}
            className="studio-pay-multiplier"
            data-tour="paytable-amount-input"
            data-pay-field="amount"
            aria-invalid={errorField === "amount" ? true : undefined}
            name="amount"
            inputMode="decimal"
            value={selectedAward}
            onChange={(event) =>
              patchPending({ amount: event.currentTarget.value })
            }
          />
        </label>
      )}
    </>
  );
  const cellOptions = (
    <div className="studio-pay-cell-options">
      <label className={rowClass}>
        <span>Cell increment (×)</span>
        <input
          name="increment"
          data-pay-field="increment"
          aria-invalid={errorField === "increment" ? true : undefined}
          inputMode="decimal"
          placeholder={inherited}
          value={increment}
          onChange={(event) =>
            patchPending({ increment: event.currentTarget.value })
          }
        />
      </label>
      <small>Leave empty to use the default increment.</small>
      {policy !== "Disabled" && (
        <label className="studio-pay-tie">
          <input
            type="checkbox"
            checked={!independent}
            onChange={(event) =>
              patchPending({ independent: !event.currentTarget.checked })
            }
          />
          Keep equal awards tied
        </label>
      )}
    </div>
  );

  return (
    <div
      className={
        showFooter
          ? "studio-pay-inspector studio-pay-stage-fields"
          : "studio-pay-inspector"
      }
    >
      <div className="studio-pay-key">
        <SymbolGlyph symbol={symbol} />
        <div>
          <h3>
            {showFooter ? `${symbol.name} · ${count} matches` : symbol.name}
          </h3>
          <small>
            {showFooter
              ? paysPerLine(value)
                ? "Pays per line, × base wager"
                : "Pays as a multiple of the base wager"
              : `${symbol.tier} · ${symbol.enabled ? "Enabled" : "Disabled"}`}
          </small>
        </div>
      </div>
      {!showFooter && (
        <div className="studio-preview-line">
          <div className="studio-pay-summary">
            <span>{count} matches</span>
            <b>{current.amount === undefined ? "—" : `${current.amount}×`}</b>
          </div>
        </div>
      )}
      <form
        ref={formRef}
        className="studio-symbol-form studio-pay-form"
        noValidate
        onSubmit={apply}
      >
        <fieldset disabled={!editable}>
          {showFooter && (
            <>
              <div className="studio-pay-quick-row">
                {policy === "Locked" ? (
                  <label>
                    Award ×
                    <input
                      ref={(element) => {
                        amountInput.current = element;
                        if (element && focusAmountOnMount.current) {
                          focusAmountOnMount.current = false;
                          element.focus();
                        }
                      }}
                      className="studio-pay-multiplier"
                      data-tour="paytable-amount-input"
                      data-pay-field="amount"
                      data-inspector-entry=""
                      aria-invalid={errorField === "amount" ? true : undefined}
                      name="amount"
                      inputMode="decimal"
                      value={selectedAward}
                      onChange={(event) =>
                        patchPending({ amount: event.currentTarget.value })
                      }
                    />
                  </label>
                ) : (
                  <div className="studio-pay-award-display">
                    <span>Award</span>
                    <span className="studio-pay-award-value">
                      {current.amount ? `${current.amount}×` : "—"}
                    </span>
                  </div>
                )}
                {hasSlider && (
                  <input
                    className="studio-pay-award-slider"
                    type="range"
                    aria-label="Exact award slider"
                    min={1}
                    max={sliderSteps}
                    value={sliderIndex}
                    aria-valuetext={`${Number((sliderIndex * stepSize).toFixed(6))}×`}
                    data-inspector-entry=""
                    onChange={(event) => {
                      const nextAmount = String(
                        Number(
                          (
                            event.currentTarget.valueAsNumber * stepSize
                          ).toFixed(6),
                        ),
                      );
                      if (policy !== "Locked")
                        policyBeforeLock.current = policy;
                      patchPending({ policy: "Locked", amount: nextAmount });
                    }}
                  />
                )}
              </div>
              <div className="studio-pay-quick-row">
                <span>Lock</span>
                <Toggle
                  ref={(element) => {
                    if (element && restoreFocus.current && !advancedOpen) {
                      element.focus();
                      restoreFocus.current = false;
                    }
                  }}
                  data-tour="paytable-enter-exact"
                  className="button"
                  aria-label="Lock"
                  checked={policy === "Locked"}
                  onClick={toggleLock}
                  data-inspector-entry=""
                />
              </div>
              {policy !== "Bounded" && (
                <div className="studio-pay-quick-row">
                  <span>Bounds</span>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      focusMinimum.current = true;
                      patchPending({ policy: "Bounded" });
                    }}
                  >
                    Set bounds
                  </Button>
                </div>
              )}
            </>
          )}
          {policy === "Bounded" && (
            <div className="studio-pay-bound">
              {showFooter && <span aria-hidden="true">Bounds</span>}
              <label>
                <span className={showFooter ? "sr-only" : undefined}>
                  Minimum ×
                </span>
                <input
                  className="studio-pay-multiplier"
                  ref={(element) => {
                    if (element && focusMinimum.current) {
                      focusMinimum.current = false;
                      element.focus();
                    }
                  }}
                  data-inspector-entry=""
                  data-pay-field="min"
                  aria-invalid={
                    errorField === "min" || Boolean(boundsError)
                      ? true
                      : undefined
                  }
                  name="min"
                  inputMode="decimal"
                  value={min}
                  onChange={(event) =>
                    patchPending({ min: event.currentTarget.value })
                  }
                />
              </label>
              {showFooter && <span aria-hidden="true">to</span>}
              <label>
                <span className={showFooter ? "sr-only" : undefined}>
                  Maximum ×
                </span>
                <input
                  className="studio-pay-multiplier"
                  data-pay-field="max"
                  aria-invalid={
                    errorField === "max" || Boolean(boundsError)
                      ? true
                      : undefined
                  }
                  name="max"
                  inputMode="decimal"
                  value={max}
                  onChange={(event) =>
                    patchPending({ max: event.currentTarget.value })
                  }
                />
              </label>
            </div>
          )}
          {showFooter && (
            <div className="studio-pay-quick-row">
              <span>Step</span>
              <div
                className="studio-pay-steps"
                role="group"
                aria-label="Cell step"
              >
                {["0.1", "0.5", "1"].map((step) => (
                  <Button
                    key={step}
                    type="button"
                    aria-pressed={effectiveStep === step}
                    onClick={() => {
                      patchPending({ increment: step });
                    }}
                  >
                    {step}×
                  </Button>
                ))}
              </div>
            </div>
          )}
          {showFooter && policy === "Locked" && showPresets && commonAwards}
          {showFooter && editActions}
          {children}
          {showFooter ? (
            <details
              className="studio-pay-disclosure"
              open={advancedOpen}
              onToggle={(event) => setAdvancedOpen?.(event.currentTarget.open)}
            >
              <summary>
                Advanced{" "}
                <span className="studio-pay-now">
                  {notApplied && (
                    <>
                      <Chip>Not applied</Chip>{" "}
                    </>
                  )}
                  {`${policy} · ${effectiveStep}×`}
                </span>
              </summary>
              <div className="studio-pay-advanced">
                {policySettings}
                {policy === "Preferred" && showPresets && commonAwards}
                {cellOptions}
              </div>
            </details>
          ) : (
            <>
              {policySettings}
              {showPresets && commonAwards}
              {!movedAward ? null : (
                <p role="status">
                  Award changes from{" "}
                  {current.amount ? `${current.amount}×` : "no award"} to{" "}
                  {movedAward}×.
                </p>
              )}
              {!showFooter && !editing && (
                <div className="studio-pay-actions">
                  {policy !== "Locked" ? (
                    <Button
                      type="button"
                      data-tour="paytable-enter-exact"
                      variant={policy === "Auto" ? "primary" : "secondary"}
                      wrap
                      className="studio-preview-full"
                      onClick={lock}
                    >
                      Enter exact award
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      wrap
                      className="studio-preview-full"
                      onClick={unlock}
                    >
                      Unlock award
                    </Button>
                  )}
                </div>
              )}
              {cellOptions}
            </>
          )}
          {!showFooter && editActions}
        </fieldset>
      </form>
      <div className="studio-pay-actions">
        <Button
          type="button"
          variant="secondary"
          wrap
          className="studio-preview-full"
          disabled={pending}
          onClick={() => {
            if (draft.pending.get()) return;
            draft.select(
              findOnReel(draft, symbol.id) ?? {
                kind: "symbol",
                id: symbol.id,
              },
            );
            gameView(draft).set("Reels");
          }}
        >
          Find on reels →
        </Button>
        {showFit && openStage && (
          <>
            <Button
              type="button"
              variant="secondary"
              wrap
              className="studio-preview-full"
              disabled={pending || Boolean(fitBlocked)}
              onClick={() => {
                if (!searching) {
                  fit.openGeneticScope({
                    awards: true,
                    reelCounts: false,
                    baseWeights: false,
                    featureWeights: false,
                    stripArrangement: false,
                    paytableSymbolId: symbol.id,
                  });
                }
                openStage("optimize");
              }}
            >
              {searching ? "View active search" : "Fit this paytable row"}
            </Button>
            {fitBlocked && <p className="studio-pay-help">{fitBlocked}</p>}
          </>
        )}
      </div>
      {showFooter && (
        <>
          <details className="studio-pay-disclosure">
            <summary>Paytable settings</summary>
            <DefaultIncrement
              key={`${resolved.modeId}:${revisionId}`}
              draft={draft}
              modeId={resolved.modeId}
              readOnly={readOnly}
              initial={inherited}
              restoreFocus={restoreIncrementFocus}
            />
          </details>
          <div className="studio-preview-line studio-pay-footnote">
            <p className="studio-pay-help">
              {readOnly
                ? `Inherited from Base game. Override ${resolved.modeLabel} paytable to edit.`
                : "Applies to this cell only. Row suggestions are previews until you apply them."}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

export function PaytableStageInspector({
  draft,
  openStage,
  available,
  resolved,
  symbol,
  count,
  children,
  focusRequest,
  onEntryFocus,
  advancedOpen,
  setAdvancedOpen,
}: Pick<EditorProps<LinesDraft>, "draft" | "openStage" | "available"> & {
  resolved: ResolvedModeDraft;
  symbol: LinesSymbol | undefined;
  count: number;
  children: ReactNode;
  focusRequest: number;
  onEntryFocus: () => void;
  advancedOpen: boolean;
  setAdvancedOpen: (open: boolean) => void;
}) {
  const { id } = useStudioValue(draft.revision);
  const restoreFocus = useRef(false);
  const inspector = useRef<HTMLDivElement>(null);
  const symbolId = symbol?.id;
  useLayoutEffect(() => {
    const scrollBody = inspector.current?.closest(
      ".studio-preview-panel .studio-inspector-body",
    );
    if (scrollBody) scrollBody.scrollTop = 0;
  }, [resolved.modeId, symbolId, count]);
  useLayoutEffect(() => {
    const root = inspector.current;
    // The shared phone sheet handles its own opening focus.
    if (
      !focusRequest ||
      !root ||
      root.closest("[hidden], [inert], .studio-inspector-sheet")
    )
      return;
    const control =
      root.querySelector<HTMLElement>("input[data-inspector-entry]:enabled") ??
      root.querySelector<HTMLElement>("button[data-inspector-entry]:enabled");
    control?.focus();
  }, [focusRequest, symbolId, count]);
  return symbol ? (
    <div
      data-tour="paytable-inspector"
      ref={inspector}
      data-inspector-focus-request={focusRequest ? "" : undefined}
      onFocus={(event) => {
        if (focusRequest && event.target.hasAttribute("data-inspector-entry"))
          onEntryFocus();
      }}
    >
      <PayFields
        key={`${resolved.modeId}:${id}:${symbol.id}:${count}`}
        draft={draft}
        openStage={openStage}
        available={available}
        revisionId={id}
        resolved={resolved}
        symbol={symbol}
        count={count}
        restoreFocus={restoreFocus}
        showFooter
        advancedOpen={advancedOpen}
        setAdvancedOpen={setAdvancedOpen}
      >
        {children}
      </PayFields>
    </div>
  ) : (
    <p>Select an enabled symbol’s award to inspect it.</p>
  );
}

export function PaytableInspector({
  draft,
  symbolId,
  count,
}: Pick<EditorProps<LinesDraft>, "draft"> & {
  symbolId: string;
  count: number;
}) {
  const view = useStudioValue(gameView(draft));
  const { id, value: rootValue } = useStudioValue(draft.revision);
  const storedMode = useStudioValue(draft.mode);
  const resolved = resolveModeDraft(
    rootValue,
    effectiveModeId(rootValue, storedMode),
  );
  const value = resolved.draft;
  const restoreFocus = useRef(false);
  if (view === "Paytable") return null;
  const reels = draftDimensions(value).reels;
  const validCount = count >= 1 && count <= reels ? count : reels;
  const symbol = value.symbols.find(
    (item) => item.id === symbolId && item.enabled,
  );
  return symbol ? (
    <div data-tour="paytable-inspector">
      <PayFields
        key={`${resolved.modeId}:${id}:${symbolId}:${validCount}`}
        draft={draft}
        revisionId={id}
        resolved={resolved}
        symbol={symbol}
        count={validCount}
        restoreFocus={restoreFocus}
        showFooter={false}
      />
    </div>
  ) : (
    <p>Select an enabled symbol’s award to inspect it.</p>
  );
}
