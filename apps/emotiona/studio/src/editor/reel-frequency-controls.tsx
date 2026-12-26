import { Button } from "@slotbench/ui/button";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { maxCellWeight } from "../round-contract/independent";
import { createPendingBuffer, useStudioValue } from "../model/draft";
import type { StudioDraft } from "../model/draft";
import { useRevealField } from "../stage-kit/pending-reveal";
import { draftActiveCellCount, reelHeightFor } from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { gameView } from "../model/lines-game-view";
import {
  editModeSection,
  linesMode,
  modeEditLabel,
  resolveModeDraft,
} from "../model/mode-overrides";
import {
  countStops,
  maxReelLength,
  reelConstraints,
} from "../model/reel-constraints";
import { cellWeightRows } from "../model/reel-source";
import {
  clearArrangementLimits,
  hasArrangementLimits,
  regenerateReel,
  reelWeightRows,
} from "../model/reel-weighting";
import type { ReelWeight } from "../model/reel-weighting";

interface Props {
  draft: StudioDraft<LinesDraft>;
  value: LinesDraft;
  modeId?: string;
  readOnly?: boolean;
  pending: boolean;
  reel: number;
  onCloseSourceSetup?: () => void;
}

const percent = (count: number, total: number) =>
  total > 0 ? `${((100 * count) / total).toFixed(2)}%` : "—";

interface ReelArrangementDraft {
  readonly symbolId: string;
  readonly minSeparation: string;
  readonly maxStack: string;
  readonly maxVisible: string;
}

interface ReelFrequencyPending {
  readonly modeId: string;
  readonly reel: number;
  readonly settingUpSource: boolean;
  readonly independent: boolean;
  readonly weights: Readonly<Record<string, string>>;
  readonly arrangement: readonly ReelArrangementDraft[];
  readonly selectedSymbolId: string;
  readonly error: string;
  readonly errorField?: string | undefined;
  readonly revealNonce: number;
  readonly onCloseSourceSetup?: (() => void) | undefined;
}

const reelFrequencyState = createPendingBuffer<
  LinesDraft,
  ReelFrequencyPending
>();

function parseWhole(
  raw: string,
  min: number,
  max: number,
  label: string,
  field: string,
): number {
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (
    !/^\d+$/u.test(trimmed) ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw Object.assign(
      new Error(
        `Enter a whole number from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")} for ${label}.`,
      ),
      { field },
    );
  }
  return value;
}

function applyPendingReelFrequencies(draft: StudioDraft<LinesDraft>): boolean {
  const store = reelFrequencyState(draft);
  const current = store.state.get();
  if (!current) return true;
  const resolved = resolveModeDraft(draft.revision.get().value, current.modeId);
  if (resolved.isChild && resolved.inherited.reels) return false;
  const modeDraft = resolved.draft;
  const symbols = modeDraft.symbols.filter(({ enabled }) => enabled);
  let selectedSymbolId = current.selectedSymbolId;
  try {
    const parsedWeights: Record<string, number> = {};
    let total = 0;
    for (const symbol of symbols) {
      const weight = parseWhole(
        current.weights[symbol.id] ?? "0",
        0,
        maxCellWeight,
        `${symbol.name} weight`,
        `weight:${symbol.id}`,
      );
      parsedWeights[symbol.id] = weight;
      total += weight;
    }
    if (total === 0) {
      throw Object.assign(
        new Error("Enter at least one positive relative weight."),
        { field: symbols[0] ? `weight:${symbols[0].id}` : undefined },
      );
    }
    const parsedArrangement: ReelWeight[] = [];
    if (!current.independent) {
      const reelHeight = reelHeightFor(modeDraft, current.reel);
      for (const row of current.arrangement) {
        selectedSymbolId = row.symbolId;
        const symbolName =
          symbols.find(({ id }) => id === row.symbolId)?.name ?? row.symbolId;
        parsedArrangement.push({
          symbolId: row.symbolId,
          weight: parsedWeights[row.symbolId] ?? 0,
          minSeparation: parseWhole(
            row.minSeparation,
            0,
            maxReelLength - 1,
            `${symbolName} minimum stops between matches`,
            "minSeparation",
          ),
          maxStack: parseWhole(
            row.maxStack,
            1,
            maxReelLength,
            `${symbolName} maximum stack`,
            "maxStack",
          ),
          maxVisible: parseWhole(
            row.maxVisible,
            0,
            reelHeight,
            `${symbolName} maximum in visible rows`,
            "maxVisible",
          ),
        });
      }
      selectedSymbolId = current.selectedSymbolId;
    }
    const baseLabel = current.settingUpSource
      ? "Switch to independent cells"
      : current.independent
        ? "Apply independent weights"
        : `Regenerate reel ${current.reel + 1}`;
    draft.edit(
      modeEditLabel(draft.revision.get().value, current.modeId, baseLabel),
      (draftValue) =>
        editModeSection(draftValue, current.modeId, "reels", (activeDraft) =>
          current.independent
            ? {
                ...activeDraft,
                source: "independent",
                cellWeights: symbols.map(({ id }) => [
                  id,
                  parsedWeights[id] ?? 0,
                ]),
              }
            : regenerateReel(activeDraft, current.reel, parsedArrangement),
        ),
    );
    const closeSetup = current.onCloseSourceSetup;
    store.discard();
    draft.setPending(false);
    if (closeSetup) {
      if (draft.selection.get()?.kind === "reel-stop") draft.select(null);
      closeSetup();
    }
    return true;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const explicitField =
      "field" in error && typeof error.field === "string"
        ? error.field
        : undefined;
    store.state.set({
      ...current,
      selectedSymbolId,
      error: error.message,
      errorField:
        explicitField ?? (symbols[0] ? `weight:${symbols[0].id}` : undefined),
      revealNonce: current.revealNonce + 1,
    });
    return false;
  }
}

function stageReelFrequencies(
  draft: StudioDraft<LinesDraft>,
  next: ReelFrequencyPending,
) {
  const store = reelFrequencyState(draft);
  if (draft.pending.get() && !draft.ownsPending(store.discard)) return;
  store.state.set(next);
  draft.setPendingEdit({
    stage: "game",
    section: "Reels",
    inInspector: !next.independent,
    name: next.independent ? "independent weights" : "reel frequencies",
    apply: {
      label: next.settingUpSource
        ? "Apply weights and switch source"
        : next.independent
          ? "Apply weights"
          : "Regenerate unlocked stops",
      run: () => applyPendingReelFrequencies(draft),
    },
    discard: {
      label: "Discard",
      run: store.discard,
    },
    reveal: () => gameView(draft).set("Reels"),
  });
}

export function ReelFrequencyControls({
  draft,
  value,
  modeId = linesMode.id,
  readOnly = false,
  pending,
  reel,
  onCloseSourceSetup,
}: Props) {
  const settingUpSource = onCloseSourceSetup !== undefined;
  const independent = value.source === "independent" || settingUpSource;
  const symbols = value.symbols.filter(({ enabled }) => enabled);
  const strip = value.strips[reel] ?? [];
  const initialNumbers = independent
    ? Object.fromEntries(cellWeightRows(value))
    : Object.fromEntries(
        reelWeightRows(value, reel).map((row) => [row.symbolId, row.weight]),
      );
  const initialWeights: Record<string, string> = Object.fromEntries(
    Object.entries(initialNumbers).map(([id, weight]) => [id, String(weight)]),
  );
  const initialArrangement: ReelArrangementDraft[] = reelWeightRows(
    value,
    reel,
  ).map((row) => ({
    symbolId: row.symbolId,
    minSeparation: String(row.minSeparation),
    maxStack: String(row.maxStack),
    maxVisible: String(row.maxVisible),
  }));
  const store = reelFrequencyState(draft);
  const stored = useStudioValue(store.state);
  const editing =
    stored !== undefined &&
    stored.modeId === modeId &&
    stored.reel === reel &&
    stored.independent === independent &&
    stored.settingUpSource === settingUpSource;
  const [localSelected, setLocalSelected] = useState(symbols[0]?.id ?? "");
  const selected = editing ? stored.selectedSymbolId : localSelected;
  const weights = editing ? stored.weights : initialWeights;
  const arrangement = editing ? stored.arrangement : initialArrangement;
  const problem = editing ? stored.error : "";
  const errorField = editing ? stored.errorField : undefined;
  const formRef = useRef<HTMLFormElement>(null);

  useRevealField(editing, stored?.revealNonce, () =>
    stored?.errorField
      ? formRef.current?.querySelector<HTMLElement>(
          `[data-reel-freq-field="${stored.errorField}"]`,
        )
      : formRef.current?.querySelector<HTMLElement>("input:enabled"),
  );

  const rule = arrangement.find(({ symbolId }) => symbolId === selected);
  const numericWeight = (id: string) => {
    const raw = (weights[id] ?? "0").trim();
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  };
  const total = symbols.reduce((sum, { id }) => sum + numericWeight(id), 0);
  const appliedTotal = Object.values(initialNumbers).reduce(
    (sum, weight) => sum + weight,
    0,
  );
  const reelHeight = reelHeightFor(value, reel);
  const activeCellCount = draftActiveCellCount(value);
  const locks = reelConstraints(value, reel).counts;
  const appliedLimits =
    !independent &&
    value.reelWeights
      ?.find((entry) => entry.reel === reel)
      ?.rows.some((row) => hasArrangementLimits(row, reelHeight));

  function updatePending(
    patch: Partial<
      Pick<ReelFrequencyPending, "weights" | "arrangement" | "selectedSymbolId">
    >,
  ) {
    if (readOnly) return;
    stageReelFrequencies(draft, {
      modeId,
      reel,
      settingUpSource,
      independent,
      weights: patch.weights ?? weights,
      arrangement: patch.arrangement ?? arrangement,
      selectedSymbolId: patch.selectedSymbolId ?? selected,
      error: "",
      errorField: undefined,
      revealNonce: stored?.revealNonce ?? 0,
      onCloseSourceSetup,
    });
  }

  function changeRule(
    key: "minSeparation" | "maxStack" | "maxVisible",
    text: string,
  ) {
    updatePending({
      arrangement: arrangement.map((row) =>
        row.symbolId === selected ? { ...row, [key]: text } : row,
      ),
    });
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || (draft.pending.get() && !editing)) return;
    if (!editing) {
      stageReelFrequencies(draft, {
        modeId,
        reel,
        settingUpSource,
        independent,
        weights,
        arrangement,
        selectedSymbolId: selected,
        error: "",
        errorField: undefined,
        revealNonce: 0,
        onCloseSourceSetup,
      });
    }
    applyPendingReelFrequencies(draft);
  }

  return (
    <form
      ref={formRef}
      className="studio-reel-freq-form"
      noValidate
      onSubmit={apply}
    >
      <fieldset disabled={readOnly || (pending && !editing)}>
        <legend>
          {settingUpSource
            ? "Set independent weights"
            : independent
              ? "Independent weights"
              : `Reel ${reel + 1} frequencies`}
        </legend>
        {settingUpSource && (
          <p role="status">
            Set at least one weight above zero to switch to independent cells.
          </p>
        )}
        <p className="studio-symbol-note">
          {independent
            ? `Each of the ${activeCellCount} ${activeCellCount === 1 ? "active cell" : "active cells"} draws separately from the same weights.`
            : "Regenerate unlocked stops at the current length. Position and count locks can change the achieved shares."}
        </p>
        <div className="studio-reel-fields">
          {symbols.map(({ id, name }) => {
            const count = countStops(strip, id);
            const locked = locks.some(({ symbolId }) => symbolId === id);
            const fieldKey = `weight:${id}`;
            return (
              <div className="studio-reel-frequency" key={id}>
                <label className="studio-reel-field">
                  {name} weight
                  <input
                    type="number"
                    min={0}
                    max={maxCellWeight}
                    step={1}
                    required
                    data-reel-freq-field={fieldKey}
                    aria-invalid={errorField === fieldKey ? true : undefined}
                    value={weights[id] ?? "0"}
                    onChange={(event) => {
                      updatePending({
                        weights: {
                          ...weights,
                          [id]: event.target.value,
                        },
                      });
                    }}
                  />
                </label>
                <small>Requested {percent(numericWeight(id), total)}</small>
                {!settingUpSource && (
                  <small>
                    {independent
                      ? `Applied ${percent(initialNumbers[id] ?? 0, appliedTotal)}`
                      : `Achieved ${count}/${strip.length} (${percent(count, strip.length)})${locked ? " · count locked" : ""}`}
                  </small>
                )}
              </div>
            );
          })}
        </div>
        {!independent && rule && (
          <>
            <label className="studio-reel-field">
              Arrangement symbol
              <select
                value={selected}
                onChange={(event) => {
                  const nextId = event.target.value;
                  setLocalSelected(nextId);
                  if (editing) updatePending({ selectedSymbolId: nextId });
                }}
              >
                {symbols.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <div className="studio-reel-fields">
              <label className="studio-reel-field">
                Minimum stops between matches
                <input
                  type="number"
                  min={0}
                  max={maxReelLength - 1}
                  step={1}
                  required
                  data-reel-freq-field="minSeparation"
                  aria-invalid={
                    errorField === "minSeparation" ? true : undefined
                  }
                  value={rule.minSeparation}
                  onChange={(event) =>
                    changeRule("minSeparation", event.target.value)
                  }
                />
              </label>
              <label className="studio-reel-field">
                Maximum stack
                <input
                  type="number"
                  min={1}
                  max={maxReelLength}
                  step={1}
                  required
                  data-reel-freq-field="maxStack"
                  aria-invalid={errorField === "maxStack" ? true : undefined}
                  value={rule.maxStack}
                  onChange={(event) =>
                    changeRule("maxStack", event.target.value)
                  }
                />
              </label>
              <label className="studio-reel-field">
                Maximum in {reelHeight} visible{" "}
                {reelHeight === 1 ? "row" : "rows"}
                <input
                  type="number"
                  min={0}
                  max={reelHeight}
                  step={1}
                  required
                  data-reel-freq-field="maxVisible"
                  aria-invalid={errorField === "maxVisible" ? true : undefined}
                  value={rule.maxVisible}
                  onChange={(event) =>
                    changeRule("maxVisible", event.target.value)
                  }
                />
              </label>
            </div>
            <p className="studio-symbol-note">
              Regeneration applies these limits to later edits on this reel,
              including across the wrap seam.
            </p>
          </>
        )}
        <Button type="submit" wrap className="studio-preview-full">
          {settingUpSource
            ? "Apply weights and switch source"
            : independent
              ? "Apply weights"
              : "Regenerate unlocked stops"}
        </Button>
        {onCloseSourceSetup && (
          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            onClick={() => {
              if (editing) draft.discardPending();
              onCloseSourceSetup();
            }}
          >
            Cancel source change
          </Button>
        )}
        {appliedLimits && (
          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            disabled={pending}
            onClick={() =>
              draft.edit(
                modeEditLabel(
                  draft.revision.get().value,
                  modeId,
                  `Clear reel ${reel + 1} arrangement limits`,
                ),
                (current) =>
                  editModeSection(current, modeId, "reels", (modeDraft) =>
                    clearArrangementLimits(modeDraft, reel),
                  ),
              )
            }
          >
            Clear arrangement limits
          </Button>
        )}
        {editing && !settingUpSource && (
          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            onClick={() => draft.discardPending()}
          >
            Restore applied frequencies
          </Button>
        )}
        {problem && <p role="alert">{problem}</p>}
      </fieldset>
    </form>
  );
}
