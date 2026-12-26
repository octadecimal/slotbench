import { Button, buttonClassName } from "@slotbench/ui/button";
import { useEffect, useId, useRef, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import { createPendingBuffer, useStudioValue } from "../model/draft";
import { useRevealField } from "../stage-kit/pending-reveal";
import {
  changeSymbolParticipation,
  symbolRemovalBlocker,
  clusteringRange,
  decodeSymbol,
  draftDimensions,
  fitPolicies,
  symbolReferences,
  tiers,
  weightRange,
} from "../model/lines-draft";
import type {
  LinesDraft,
  LinesSymbol,
  SymbolSetting,
} from "../model/lines-draft";
import { gameView } from "../model/lines-game-view";
import type { GameView } from "../model/lines-game-view";
import { effectiveModeId, resolveModeDraft } from "../model/mode-overrides";
import { payKey } from "../model/paytable-model";
import { findOnReel, reelViewing } from "../model/reel-viewing";
import type { EditorProps } from "../model/registry";
import { StatusRow } from "@slotbench/ui/status";
import { SymbolGlyph } from "../stage-kit/symbol-glyph";
import { selectGameView } from "./select-game-view";
import { useSelectedSymbol } from "./symbols-library";
import "../stage-kit/attention-row.css";
import { AssetUpload } from "./asset-upload";
import { selectScenarioRule } from "./lines-scenario";
import { symbolPays } from "./symbol-pays";
import { winRuleLabels } from "./win-rule-labels";
import type { GameAsset } from "../stage-kit/asset-client";
import {
  assetFormatLabels,
  artworkFits,
  withoutArtwork,
} from "../model/theme-kit";
import type { SymbolArtworkRef } from "../model/theme-kit";

type Draft = EditorProps<LinesDraft>["draft"];

interface SymbolFitDraft {
  readonly value: string;
  readonly policy: string;
  readonly min: string;
  readonly max: string;
}

interface SymbolSettingsPending {
  readonly symbolId: string;
  readonly symbolName: string;
  readonly name: string;
  readonly icon: string;
  readonly color: string;
  readonly tier: string;
  readonly groups: string;
  readonly weight: SymbolFitDraft;
  readonly clustering: SymbolFitDraft;
  readonly error: string;
  readonly errorField?: string | undefined;
  readonly revealNonce: number;
}

const symbolSettingsState = createPendingBuffer<
  LinesDraft,
  SymbolSettingsPending
>();

function fitDraftFromSetting(setting: SymbolSetting): SymbolFitDraft {
  return {
    value: String(setting.value),
    policy: setting.policy,
    min: String(setting.min),
    max: String(setting.max),
  };
}

function fieldError(message: string, field: string): Error {
  return Object.assign(new Error(message), { field });
}

function validateText(raw: string, max: number, field: string): string {
  const trimmed = raw.trim();
  if (!trimmed || raw.length > max) {
    throw fieldError(`Enter text between 1 and ${max} characters.`, field);
  }
  return trimmed;
}

function parseSettingNumber(
  raw: string,
  range: typeof weightRange,
  label: string,
  field: string,
): number {
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) {
    throw fieldError(
      `Enter a whole number from ${range.min} to ${range.max} for ${label}.`,
      field,
    );
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < range.min || value > range.max) {
    throw fieldError(
      `Enter a whole number from ${range.min} to ${range.max} for ${label}.`,
      field,
    );
  }
  return value;
}

function parseFitDraft(
  draft: SymbolFitDraft,
  name: "weight" | "clustering",
  label: string,
  range: typeof weightRange,
  previous: SymbolSetting,
) {
  const value = parseSettingNumber(draft.value, range, label, name);
  const min =
    draft.policy === "Bounded"
      ? parseSettingNumber(draft.min, range, `${label} minimum`, `${name}Min`)
      : previous.min;
  const max =
    draft.policy === "Bounded"
      ? parseSettingNumber(draft.max, range, `${label} maximum`, `${name}Max`)
      : previous.max;
  if (min > max) {
    throw fieldError("The value must be within its fit bounds.", `${name}Min`);
  }
  if (draft.policy === "Bounded" && (value < min || value > max)) {
    throw fieldError(
      "The value must be within its fit bounds.",
      value > max ? `${name}Max` : `${name}Min`,
    );
  }
  return { value, policy: draft.policy, min, max };
}

function applyPendingSymbolSettings(draft: Draft): boolean {
  const store = symbolSettingsState(draft);
  const current = store.state.get();
  if (!current) return true;
  const symbol = draft.revision
    .get()
    .value.symbols.find((item) => item.id === current.symbolId);
  if (!symbol) {
    store.discard();
    draft.setPending(false);
    return true;
  }
  try {
    const name = validateText(current.name, 48, "name");
    const icon = validateText(current.icon, 12, "icon");
    const groups = current.groups
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (groups.length > 16) {
      throw fieldError("Expected a list with at most 16 entries.", "groups");
    }
    for (const group of groups) validateText(group, 32, "groups");
    const updated = {
      ...symbol,
      name,
      icon,
      color: current.color,
      tier: current.tier,
      groups,
      weight: parseFitDraft(
        current.weight,
        "weight",
        "Rarity weight",
        weightRange,
        symbol.weight,
      ),
      clustering: parseFitDraft(
        current.clustering,
        "clustering",
        "Clustering (%)",
        clusteringRange,
        symbol.clustering,
      ),
    };
    const decoded = decodeSymbol(updated);
    if (JSON.stringify(decoded) !== JSON.stringify(symbol)) {
      draft.edit(`Edit ${symbol.name}`, (value) => ({
        ...value,
        symbols: value.symbols.map((item) =>
          item.id === symbol.id ? decoded : item,
        ),
      }));
    }
    store.discard();
    draft.setPending(false);
    return true;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const explicitField =
      "field" in error && typeof error.field === "string"
        ? error.field
        : "name";
    store.state.set({
      ...current,
      error: error.message,
      errorField: explicitField,
      revealNonce: current.revealNonce + 1,
    });
    return false;
  }
}

function stageSymbolSettings(draft: Draft, next: SymbolSettingsPending) {
  const store = symbolSettingsState(draft);
  if (draft.pending.get() && !draft.ownsPending(store.discard)) return;
  store.state.set(next);
  draft.setPendingEdit({
    stage: "game",
    section: "Symbols",
    inInspector: true,
    name: "symbol settings",
    apply: {
      label: "Apply changes",
      run: () => applyPendingSymbolSettings(draft),
    },
    discard: {
      label: "Discard",
      run: store.discard,
    },
    reveal: () => {
      gameView(draft).set("Symbols");
      draft.select({ kind: "symbol", id: next.symbolId });
    },
  });
}

function FitFields({
  name,
  label,
  value,
  range,
  errorField,
  onChange,
}: {
  name: "weight" | "clustering";
  label: string;
  value: SymbolFitDraft;
  range: typeof weightRange;
  errorField?: string | undefined;
  onChange: (next: SymbolFitDraft) => void;
}) {
  return (
    <fieldset className="studio-symbol-fit">
      <legend>{label}</legend>
      <div className="studio-symbol-fit-inputs">
        <label>
          Value
          <input
            name={name}
            aria-label={label}
            aria-invalid={errorField === name ? true : undefined}
            type="number"
            required
            {...range}
            step={1}
            value={value.value}
            onChange={(event) =>
              onChange({ ...value, value: event.currentTarget.value })
            }
          />
        </label>
        <label>
          Fit permission
          <select
            name={`${name}Policy`}
            aria-label={`${label} fit permission`}
            value={value.policy}
            onChange={(event) =>
              onChange({ ...value, policy: event.currentTarget.value })
            }
          >
            {fitPolicies.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
      </div>
      {value.policy === "Bounded" && (
        <div className="studio-symbol-fit-inputs">
          <label>
            Minimum
            <input
              name={`${name}Min`}
              aria-label={`${label} minimum`}
              aria-invalid={errorField === `${name}Min` ? true : undefined}
              type="number"
              required
              {...range}
              step={1}
              value={value.min}
              onChange={(event) =>
                onChange({ ...value, min: event.currentTarget.value })
              }
            />
          </label>
          <label>
            Maximum
            <input
              name={`${name}Max`}
              aria-label={`${label} maximum`}
              aria-invalid={errorField === `${name}Max` ? true : undefined}
              type="number"
              required
              {...range}
              step={1}
              value={value.max}
              onChange={(event) =>
                onChange({ ...value, max: event.currentTarget.value })
              }
            />
          </label>
        </div>
      )}
    </fieldset>
  );
}

function SymbolFields({
  draft,
  symbol,
  onReset,
}: {
  draft: Draft;
  symbol: LinesSymbol;
  onReset: () => void;
}) {
  const pending = useStudioValue(draft.pending);
  const store = symbolSettingsState(draft);
  const stored = useStudioValue(store.state);
  const editing = stored !== undefined && stored.symbolId === symbol.id;
  const formRef = useRef<HTMLFormElement>(null);

  const values: SymbolSettingsPending = editing
    ? stored
    : {
        symbolId: symbol.id,
        symbolName: symbol.name,
        name: symbol.name,
        icon: symbol.icon,
        color: symbol.color,
        tier: symbol.tier,
        groups: symbol.groups.join(", "),
        weight: fitDraftFromSetting(symbol.weight),
        clustering: fitDraftFromSetting(symbol.clustering),
        error: "",
        errorField: undefined,
        revealNonce: 0,
      };

  useRevealField(editing, stored?.revealNonce, () =>
    formRef.current?.querySelector<HTMLElement>(
      `[name="${stored?.errorField ?? "name"}"]`,
    ),
  );

  function patchPending(
    patch: Partial<
      Pick<
        SymbolSettingsPending,
        "name" | "icon" | "color" | "tier" | "groups" | "weight" | "clustering"
      >
    >,
  ) {
    stageSymbolSettings(draft, {
      ...values,
      ...patch,
      error: "",
      errorField: undefined,
    });
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    applyPendingSymbolSettings(draft);
  }

  return (
    <form
      ref={formRef}
      className="studio-symbol-form"
      noValidate
      onSubmit={apply}
    >
      <label>
        Name
        <input
          name="name"
          maxLength={48}
          aria-invalid={values.errorField === "name" ? true : undefined}
          value={values.name}
          onChange={(event) =>
            patchPending({ name: event.currentTarget.value })
          }
          required
        />
      </label>
      <div className="studio-symbol-fit-inputs">
        <label>
          Icon or text
          <input
            name="icon"
            maxLength={12}
            aria-invalid={values.errorField === "icon" ? true : undefined}
            value={values.icon}
            onChange={(event) =>
              patchPending({ icon: event.currentTarget.value })
            }
            required
          />
        </label>
        <label>
          Color
          <input
            name="color"
            type="color"
            value={values.color}
            onChange={(event) =>
              patchPending({ color: event.currentTarget.value })
            }
          />
        </label>
      </div>
      <label>
        Tier
        <select
          name="tier"
          value={values.tier}
          onChange={(event) =>
            patchPending({ tier: event.currentTarget.value })
          }
        >
          {tiers.map((tier) => (
            <option key={tier}>{tier}</option>
          ))}
        </select>
      </label>
      <label>
        Groups
        <input
          name="groups"
          aria-invalid={values.errorField === "groups" ? true : undefined}
          value={values.groups}
          onChange={(event) =>
            patchPending({ groups: event.currentTarget.value })
          }
          maxLength={542}
          aria-describedby="studio-symbol-group-hint"
        />
      </label>
      <small id="studio-symbol-group-hint">
        Separate group names with commas. Symbols can share groups.
      </small>
      <FitFields
        name="weight"
        label="Rarity weight"
        value={values.weight}
        range={weightRange}
        errorField={values.errorField}
        onChange={(weight) => patchPending({ weight })}
      />
      <FitFields
        name="clustering"
        label="Clustering (%)"
        value={values.clustering}
        range={clusteringRange}
        errorField={values.errorField}
        onChange={(clustering) => patchPending({ clustering })}
      />
      {values.error && <p role="alert">{values.error}</p>}
      <div className="studio-preview-actions">
        <button
          type="submit"
          className="studio-symbol-primary"
          disabled={!pending || !editing}
        >
          Apply changes
        </button>
        <button type="button" disabled={!pending || !editing} onClick={onReset}>
          Reset
        </button>
      </div>
    </form>
  );
}

function counted(count: number, one: string) {
  return `${count} ${one}${count === 1 ? "" : "s"}`;
}

function RemoveSymbol({
  value,
  symbol,
  draft,
  openStage,
}: {
  value: LinesDraft;
  symbol: LinesSymbol;
  draft: Draft;
  openStage: EditorProps<LinesDraft>["openStage"];
}) {
  const whyId = useId();
  const blocker = symbolRemovalBlocker(value, symbol.id);
  const heading = symbol.enabled ? "Disable or delete" : "Enable or delete";
  const { awards, stopCount } = symbolReferences(value, symbol.id);
  const hasReferences = stopCount > 0 || awards.length > 0;
  const pending = useStudioValue(draft.pending);
  const [action, setAction] = useState<"disable" | "delete" | null>(null);
  const [replacement, setReplacement] = useState("");
  const [error, setError] = useState("");
  const alternatives = value.symbols.filter(
    ({ id, enabled }) => enabled && id !== symbol.id,
  );
  const target = alternatives.find(({ id }) => id === replacement);
  const targetAwards = new Set(
    symbolReferences(value, replacement).awards.map(({ count }) => count),
  );
  const retained = awards
    .filter(({ count }) => targetAwards.has(count))
    .map(({ count }) => count);

  function fix(section: GameView, modeId: string) {
    if (draft.pending.get()) return;
    draft.finishEdit();
    draft.setMode(modeId);
    selectGameView(draft, section);
    openStage("game");
  }

  function change() {
    if (!action) return;
    try {
      draft.edit(
        `${action === "delete" ? "Delete" : "Disable"} ${symbol.name}`,
        (current) =>
          changeSymbolParticipation(current, symbol.id, action, replacement),
      );
    } catch (error) {
      if (error instanceof Error) setError(error.message);
      else throw error;
    }
  }

  return (
    <section className="studio-symbol-impact" aria-label={heading}>
      <h4>{heading}</h4>
      {blocker && (
        <StatusRow
          className="studio-attention-row"
          status="attention"
          statusLabel=""
          label={<span id={whyId}>{blocker.message}</span>}
          trailing={
            blocker.section && (
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={() => {
                  if (blocker.section) fix(blocker.section, blocker.modeId);
                }}
              >
                Open{" "}
                {blocker.section === "Win Rules"
                  ? "Win rules"
                  : blocker.section}
              </Button>
            )
          }
        />
      )}
      <p>
        {counted(
          stopCount,
          value.source === "independent" ? "stored cyclic stop" : "reel stop",
        )}{" "}
        · {counted(awards.length, "award")} ·{" "}
        {counted(symbol.groups.length, "group")}
      </p>
      {action && !blocker ? (
        <div className="studio-symbol-form">
          {hasReferences && (
            <>
              <label>
                Replacement symbol
                <select
                  value={replacement}
                  onChange={(event) => {
                    setReplacement(event.currentTarget.value);
                    setError("");
                  }}
                >
                  <option value="">Choose a symbol</option>
                  {alternatives.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {target ? (
                <p>
                  Stops and unmatched awards move to {target.name}.
                  {retained.length > 0 &&
                    ` ${target.name} keeps its existing awards for ${retained.join(", ")} matches.`}
                </p>
              ) : (
                <p>
                  Choose an enabled replacement to avoid leaving orphaned
                  references.
                </p>
              )}
            </>
          )}
          {action === "delete" && (
            <p>Deleting {symbol.name} also removes its group memberships.</p>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="studio-symbol-actions">
            <Button
              type="button"
              variant={action === "delete" ? "danger" : "secondary"}
              disabled={pending || (hasReferences && !target)}
              onClick={change}
            >
              {hasReferences ? "Remap and " : ""}
              {action === "delete" ? "delete" : "disable"} {symbol.name}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setAction(null);
                setError("");
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="studio-symbol-actions">
          {symbol.enabled ? (
            <Button
              type="button"
              variant="secondary"
              disabled={pending || Boolean(blocker)}
              aria-describedby={blocker && whyId}
              onClick={() => setAction("disable")}
            >
              Disable
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() =>
                draft.edit(`Enable ${symbol.name}`, (current) => ({
                  ...current,
                  symbols: current.symbols.map((item) =>
                    item.id === symbol.id ? { ...item, enabled: true } : item,
                  ),
                }))
              }
            >
              Enable
            </Button>
          )}
          <Button
            type="button"
            variant="danger"
            disabled={pending || Boolean(blocker)}
            aria-describedby={blocker && whyId}
            onClick={() => setAction("delete")}
          >
            Delete symbol
          </Button>
        </div>
      )}
    </section>
  );
}

function InspectorFields({
  draft,
  symbol,
  value,
  openStage,
}: {
  draft: Draft;
  symbol: LinesSymbol;
  value: LinesDraft;
  openStage: EditorProps<LinesDraft>["openStage"];
}) {
  return (
    <>
      <SymbolFields
        draft={draft}
        symbol={symbol}
        onReset={() => draft.discardPending()}
      />
      <RemoveSymbol
        value={value}
        symbol={symbol}
        draft={draft}
        openStage={openStage}
      />
    </>
  );
}

function SymbolSlider({
  label,
  field,
  symbol,
  setting,
  range,
  unit,
  meta,
  pending,
  draft,
}: {
  label: "Weight" | "Clustering";
  field: "weight" | "clustering";
  symbol: LinesSymbol;
  setting: SymbolSetting;
  range: typeof weightRange;
  unit: "" | "%";
  meta: string;
  pending: boolean;
  draft: Draft;
}) {
  const sliderId = useId();
  const [typedValue, setTypedValue] = useState<string | null>(null);
  const [numericError, setNumericError] = useState(false);
  const policyButton = useRef<HTMLButtonElement>(null);
  const numericInput = useRef<HTMLInputElement>(null);
  const rangeInput = useRef<HTMLInputElement>(null);
  const editRef = useRef<ReturnType<Draft["beginEdit"]> | null>(null);
  const slideRef = useRef<{ pointerId: number } | null>(null);

  useEffect(() => {
    return () => {
      editRef.current?.commit();
      editRef.current = null;
    };
  }, []);

  function finish(cancel = false) {
    if (cancel) editRef.current?.cancel();
    else editRef.current?.commit();
    editRef.current = null;
  }

  function completeSlide(pointerId: number, canceled: boolean) {
    if (slideRef.current?.pointerId !== pointerId) return;
    slideRef.current = null;
    finish(canceled);
  }

  function updateValue(
    nextValue: number,
    policy: SymbolSetting["policy"] = "Locked",
  ) {
    if (draft.pending.get()) return;
    if (!editRef.current?.active()) {
      editRef.current = draft.beginEdit(`Adjust ${symbol.name} ${field}`);
    }
    editRef.current.update((current) => {
      const target = current.symbols.find((item) => item.id === symbol.id);
      if (
        target &&
        target[field].value === nextValue &&
        target[field].policy === policy
      ) {
        return current;
      }
      return {
        ...current,
        symbols: current.symbols.map((item) =>
          item.id === symbol.id
            ? {
                ...item,
                [field]: {
                  ...item[field],
                  value: nextValue,
                  policy,
                },
              }
            : item,
        ),
      };
    });
  }

  const locked = setting.policy === "Locked";
  const nextPolicy = locked ? "Auto" : "Locked";
  const pillText =
    setting.policy === "Locked"
      ? "◆ Locked"
      : setting.policy === "Auto"
        ? "Auto"
        : setting.policy === "Bounded"
          ? "↔ Bounded"
          : "★ Preferred";
  const pillClass =
    setting.policy === "Locked"
      ? "studio-symbol-pill studio-symbol-pill-locked"
      : buttonClassName({
          variant: setting.policy === "Auto" ? "quiet" : "secondary",
          wrap: true,
          className: "studio-symbol-pill",
        });

  function commitTyped(policy?: SymbolSetting["policy"]) {
    if (draft.pending.get()) return;
    const input = numericInput.current;
    if (typedValue !== null && input) {
      if (input.value === "" || !input.validity.valid) {
        setNumericError(true);
        return;
      }
      if (input.valueAsNumber !== setting.value || policy !== undefined) {
        updateValue(input.valueAsNumber, policy);
        finish();
      }
      setTypedValue(null);
      setNumericError(false);
    } else if (policy !== undefined) {
      updateValue(setting.value, policy);
      finish();
    }
  }

  return (
    <div className="studio-symbol-slider">
      <div className="studio-symbol-control-row">
        <label className="ui-label" htmlFor={sliderId}>
          {label}
        </label>
        <span className="studio-symbol-readout">
          <input
            ref={numericInput}
            type="number"
            aria-label={`${label} value`}
            aria-invalid={numericError || undefined}
            aria-describedby={`${sliderId}-limits`}
            data-cancel-on-escape={typedValue !== null || undefined}
            {...range}
            step={1}
            value={typedValue ?? setting.value}
            disabled={pending}
            onChange={(event) => {
              setTypedValue(event.currentTarget.value);
              if (
                numericError &&
                event.currentTarget.value !== "" &&
                event.currentTarget.validity.valid
              ) {
                setNumericError(false);
              }
            }}
            onBlur={(event) => {
              if (
                event.relatedTarget !== policyButton.current &&
                event.relatedTarget !== rangeInput.current
              ) {
                commitTyped();
              } else if (
                typedValue !== null &&
                (event.currentTarget.value === "" ||
                  !event.currentTarget.validity.valid)
              ) {
                setNumericError(true);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitTyped();
              } else if (event.key === "Escape" && typedValue !== null) {
                event.preventDefault();
                event.stopPropagation();
                setTypedValue(null);
                setNumericError(false);
              }
            }}
          />
          {unit && (
            <span
              aria-hidden="true"
              style={
                {
                  "--symbol-number-length": String(typedValue ?? setting.value)
                    .length,
                } as CSSProperties
              }
            >
              {unit}
            </span>
          )}
        </span>
        <input
          id={sliderId}
          ref={rangeInput}
          type="range"
          data-tour={
            field === "weight"
              ? "symbol-weight-slider"
              : "symbol-clustering-slider"
          }
          min={range.min}
          max={range.max}
          step={1}
          value={setting.value}
          aria-valuetext={`${setting.value}${unit}`}
          style={
            {
              "--symbol-slider-fill": `${(100 * (setting.value - range.min)) / (range.max - range.min)}%`,
            } as CSSProperties
          }
          disabled={pending}
          onPointerDown={(event) => {
            if (event.button !== 0 || slideRef.current || pending) return;
            finish();
            slideRef.current = { pointerId: event.pointerId };
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerUp={(event) => completeSlide(event.pointerId, false)}
          onPointerCancel={(event) => completeSlide(event.pointerId, true)}
          onLostPointerCapture={(event) => completeSlide(event.pointerId, true)}
          onBlur={(event) => {
            if (!slideRef.current) finish();
            if (
              event.relatedTarget !== policyButton.current &&
              event.relatedTarget !== numericInput.current
            ) {
              commitTyped();
            }
          }}
          onChange={(event) => {
            setTypedValue(null);
            setNumericError(false);
            updateValue(Number(event.currentTarget.value));
            if (!slideRef.current) finish();
          }}
        />
      </div>
      <p
        id={`${sliderId}-limits`}
        className={numericError ? "ui-field-error" : "studio-preview-sr-only"}
        role={numericError ? "alert" : undefined}
      >
        Enter a whole number from {range.min} to {range.max}
        {unit}.
      </p>
      <div className="studio-symbol-slider-meta">
        <small>{meta}</small>
        <button
          ref={policyButton}
          type="button"
          className={pillClass}
          aria-label={`${label}: ${pillText}`}
          aria-pressed={locked}
          disabled={pending}
          onPointerDown={(event) => {
            if (
              event.button === 0 &&
              document.activeElement === numericInput.current
            ) {
              event.preventDefault();
              event.currentTarget.focus();
            }
          }}
          onBlur={(event) => {
            if (
              event.relatedTarget !== numericInput.current &&
              event.relatedTarget !== rangeInput.current
            ) {
              commitTyped();
            }
          }}
          onClick={() => commitTyped(nextPolicy)}
        >
          {pillText}
        </button>
      </div>
    </div>
  );
}

function SymbolArtworkCard({
  draft,
  symbol,
  defaultFit,
}: {
  draft: Draft;
  symbol: LinesSymbol;
  defaultFit: NonNullable<SymbolArtworkRef["fit"]>;
}) {
  const pending = useStudioValue(draft.pending);
  const headingId = useId();
  const { artwork } = symbol;
  const fit = artwork?.fit ?? defaultFit;

  function edit(label: string, change: (symbol: LinesSymbol) => LinesSymbol) {
    draft.edit(label, (current) => ({
      ...current,
      symbols: current.symbols.map((item) =>
        item.id === symbol.id ? change(item) : item,
      ),
    }));
  }

  function attach({ assetId, mimeType, width, height }: GameAsset) {
    edit(`Upload ${symbol.name} artwork`, (item) => ({
      ...item,
      artwork: {
        assetId,
        mimeType,
        width,
        height,
        ...(item.artwork?.fit && { fit: item.artwork.fit }),
      },
    }));
  }

  return (
    <section
      className="studio-symbol-artwork studio-preview-line"
      aria-labelledby={headingId}
    >
      <h4 id={headingId}>Custom artwork</h4>
      {artwork && (
        <>
          <div className="studio-symbol-artwork-current">
            <SymbolGlyph symbol={symbol} />
            <small>
              {assetFormatLabels[artwork.mimeType]} · {artwork.width} ×{" "}
              {artwork.height} px
            </small>
          </div>
          <div
            className="studio-theme-choices"
            role="group"
            aria-label="Artwork fit"
          >
            {artworkFits.map((option) => (
              <Button
                key={option}
                type="button"
                variant="secondary"
                wrap
                aria-pressed={fit === option}
                disabled={pending}
                onClick={() => {
                  if (artwork.fit === option) return;
                  edit(`Set ${symbol.name} artwork fit`, (item) =>
                    item.artwork
                      ? { ...item, artwork: { ...item.artwork, fit: option } }
                      : item,
                  );
                }}
              >
                {option === "contain" ? "Contain" : "Cover"}
              </Button>
            ))}
          </div>
        </>
      )}
      <AssetUpload
        draft={draft}
        label={artwork ? "Replace artwork" : "Upload artwork"}
        unsavedMessage="Save this game to upload custom symbol artwork."
        onUploaded={attach}
      />
      {artwork && (
        <Button
          type="button"
          variant="secondary"
          wrap
          disabled={pending}
          onClick={() => edit(`Remove ${symbol.name} artwork`, withoutArtwork)}
        >
          Remove artwork
        </Button>
      )}
    </section>
  );
}

function SymbolDetailsBody({
  draft,
  revisionId,
  value,
  symbol,
  openStage,
}: {
  draft: Draft;
  revisionId: number;
  value: LinesDraft;
  symbol: LinesSymbol;
  openStage: EditorProps<LinesDraft>["openStage"];
}) {
  const pending = useStudioValue(draft.pending);
  const storedMode = useStudioValue(draft.mode);
  const storedSettings = useStudioValue(symbolSettingsState(draft).state);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    if (
      storedSettings?.symbolId === symbol.id &&
      storedSettings.revealNonce > 0
    ) {
      setSettingsOpen(true);
    }
  }, [storedSettings?.symbolId, storedSettings?.revealNonce, symbol.id]);

  const totalEnabledWeight = value.symbols
    .filter(({ enabled }) => enabled)
    .reduce((sum, { weight }) => sum + weight.value, 0);
  const targetShare =
    totalEnabledWeight > 0
      ? ((100 * symbol.weight.value) / totalEnabledWeight).toFixed(1)
      : "0.0";
  const { draft: active } = resolveModeDraft(
    value,
    effectiveModeId(value, storedMode),
  );
  const dimensions = draftDimensions(active);
  const maxMatches = dimensions.reels;
  const payGroups = symbolPays(active, symbol.id);
  const linePays = payGroups.filter(
    ({ rule }) => !rule || rule.kind === "line",
  );
  const gridPays = payGroups.filter(({ rule }) => rule && rule.kind !== "line");
  const symbolAwards = linePays.flatMap(({ pays }) => pays);
  const gridRule = gridPays[0]?.rule;
  const stops = active.strips.map(
    (strip) => strip.filter((id) => id === symbol.id).length,
  );
  const symbolIndex = value.symbols.findIndex(({ id }) => id === symbol.id);

  function findOnReels() {
    if (draft.pending.get()) return;
    reelViewing(draft).tool.set(null);
    draft.select(
      findOnReel(draft, symbol.id) ?? { kind: "symbol", id: symbol.id },
    );
    gameView(draft).set("Reels");
    openStage("game");
  }

  function editAwards() {
    if (draft.pending.get()) return;
    const targetAward =
      symbolAwards.find(({ count }) => count === maxMatches) ??
      symbolAwards.reduce<(typeof symbolAwards)[number] | undefined>(
        (best, item) => (!best || item.count > best.count ? item : best),
        undefined,
      );
    reelViewing(draft).tool.set(null);
    draft.select(
      targetAward
        ? {
            kind: "paytable",
            id: payKey({ symbolId: symbol.id, count: targetAward.count }),
          }
        : { kind: "symbol", id: symbol.id },
    );
    gameView(draft).set("Paytable");
    openStage("game");
  }

  return (
    <div className="studio-symbol-inspector">
      <div className="studio-symbol-key">
        <span className="studio-symbol-key-tile">
          <SymbolGlyph symbol={symbol} />
        </span>
        <div>
          <h3>{symbol.name}</h3>
          <small>
            {symbol.tier} · symbol {symbolIndex + 1} of {value.symbols.length}
            {!symbol.enabled && " · Disabled"}
          </small>
        </div>
      </div>
      <div
        className="studio-symbol-controls"
        data-tour="symbol-inspector-sliders"
      >
        <SymbolSlider
          label="Weight"
          field="weight"
          symbol={symbol}
          setting={symbol.weight}
          range={weightRange}
          unit=""
          meta={
            symbol.enabled
              ? `${targetShare}% target share`
              : "Disabled on reels"
          }
          pending={pending}
          draft={draft}
        />
        <SymbolSlider
          label="Clustering"
          field="clustering"
          symbol={symbol}
          setting={symbol.clustering}
          range={clusteringRange}
          unit="%"
          meta="Prefer adjacent stops"
          pending={pending}
          draft={draft}
        />
        <label className="studio-symbol-control-row ui-label">
          Tier
          <select
            aria-label="Symbol tier"
            value={symbol.tier}
            disabled={pending}
            onChange={(event) => {
              const tier = tiers.find(
                (option) => option === event.currentTarget.value,
              );
              if (!tier || tier === symbol.tier || draft.pending.get()) return;
              draft.edit(`Change ${symbol.name} tier`, (current) => ({
                ...current,
                symbols: current.symbols.map((item) =>
                  item.id === symbol.id ? { ...item, tier } : item,
                ),
              }));
            }}
          >
            {tiers.map((tier) => (
              <option key={tier}>{tier}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="studio-symbol-usage">
        <section className="studio-symbol-reference">
          <div className="studio-symbol-reference-head">
            <h4 className="ui-eyebrow">Pays</h4>
            {linePays.length > 0 && (
              <Button type="button" disabled={pending} onClick={editAwards}>
                Open in Paytable →
              </Button>
            )}
            {gridRule && (
              <Button
                type="button"
                disabled={pending}
                onClick={() => {
                  if (draft.pending.get()) return;
                  selectScenarioRule(draft, gridRule.id, symbol.id);
                  gameView(draft).set("Win Rules");
                  openStage("game");
                }}
              >
                Open in Win Rules →
              </Button>
            )}
          </div>
          {payGroups.length > 0 ? (
            payGroups.map(({ rule, pays }) => (
              <div
                key={rule?.id ?? "classic"}
                className="studio-symbol-reference"
              >
                {rule && (rule.kind !== "line" || payGroups.length > 1) && (
                  <p className="ui-label">
                    {winRuleLabels[rule.kind]} · {rule.id}
                  </p>
                )}
                <dl className="studio-symbol-awards">
                  {[...pays]
                    .sort((a, b) => a.count - b.count)
                    .map(({ count, pay }) => (
                      <div key={count}>
                        <dt className="ui-label">
                          {count} {count === 1 ? "match" : "matches"}
                        </dt>
                        <dd>{pay}</dd>
                      </div>
                    ))}
                </dl>
              </div>
            ))
          ) : (
            <p className="ui-label">No pays</p>
          )}
        </section>
        <section className="studio-symbol-reference">
          <div className="studio-symbol-reference-head">
            <h4 className="ui-eyebrow">
              {active.source === "independent"
                ? "Cell weights"
                : "Stops per reel"}
            </h4>
            <Button type="button" disabled={pending} onClick={findOnReels}>
              Open in Reels →
            </Button>
          </div>
          {active.source === "cyclic" && (
            <dl
              className="studio-symbol-stops"
              aria-label={`${symbol.name} stops per reel`}
            >
              {stops.map((count, index) => (
                <div key={index} data-empty={count === 0 || undefined}>
                  <dt className="ui-label">R{index + 1}</dt>
                  <dd>{count}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      </div>
      <SymbolArtworkCard
        draft={draft}
        symbol={symbol}
        defaultFit={value.themeKit?.defaultArtworkFit ?? "contain"}
      />
      <details
        className="studio-symbol-settings"
        open={settingsOpen}
        onToggle={(event) => setSettingsOpen(event.currentTarget.open)}
      >
        <summary>Symbol settings</summary>
        <div className="studio-symbol-settings-body">
          <InspectorFields
            key={`${symbol.id}:${revisionId}`}
            symbol={symbol}
            value={value}
            draft={draft}
            openStage={openStage}
          />
        </div>
      </details>
    </div>
  );
}

export function SymbolDetails({ draft, openStage }: EditorProps<LinesDraft>) {
  const symbol = useSelectedSymbol(draft);
  const { id, value } = useStudioValue(draft.revision);
  if (!symbol) return <p>Select a symbol to inspect it.</p>;
  return (
    <SymbolDetailsBody
      key={symbol.id}
      draft={draft}
      revisionId={id}
      value={value}
      symbol={symbol}
      openStage={openStage}
    />
  );
}

export const SymbolInspector = SymbolDetails;
