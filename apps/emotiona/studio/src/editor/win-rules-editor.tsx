import { Chip } from "@slotbench/ui/chip";
import { Button } from "@slotbench/ui/button";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { FieldError } from "@slotbench/ui/field-error";
import {
  maxComposedCells,
  maxComposedReels,
  maxComposedRows,
  type GridDimensions,
} from "../round-contract/composed";
import { awardUnits } from "../round-contract/resolution-exact";
import {
  activeCells,
  adjacencies,
  fullLayoutFor,
  isFullLayout,
  topologyKinds,
} from "../round-contract/topology";
import type { Layout } from "../round-contract/topology";
import {
  classicRuleKinds,
  classicWinRules,
  choice,
  directions,
  multiplierScopes,
  ruleKinds,
  withinModes,
} from "../round-contract/win-rules";
import type { WinRules } from "../round-contract/win-rules";
import { formatAmount } from "../round-player/frame";
import { signal, useStudioValue } from "../model/draft";
import type { StudioDraft } from "../model/draft";
import { gameView } from "../model/lines-game-view";
import {
  draftDimensions,
  isDefaultDimensions,
  resizeDraftDimensions,
  sameDimensions,
} from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";
import {
  editModeSection,
  linesMode,
  modeEditLabel,
  effectiveModeId,
  resolveModeDraft,
} from "../model/mode-overrides";
import type { ResolvedModeDraft } from "../model/mode-overrides";
import {
  CandidateBudget,
  LayoutFields,
  PatternFields,
} from "./topology-editor";

type Rule = WinRules["rules"][number];
type FieldIssue = { field: string; message: string };
type ApplyError = {
  message: string;
  field?: string;
  ruleId?: string;
  symbolId?: string;
};

export const gridDimensionPresets: readonly GridDimensions[] = [
  { reels: 3, rows: 3 },
  { reels: 5, rows: 3 },
  { reels: 5, rows: 4 },
  { reels: 6, rows: 4 },
  { reels: 6, rows: 5 },
  { reels: 7, rows: 7 },
];

import { winRuleLabels } from "./win-rule-labels";

export { winRuleLabels };

const labels = winRuleLabels;

function newRule(
  id: string,
  kind: Rule["kind"],
  symbol = "",
  maxCount = 5,
): Rule {
  const defaultCount = Math.max(1, Math.min(3, maxCount));
  return {
    id,
    kind,
    direction: "left-to-right",
    minimum: kind === "line" ? 1 : defaultCount,
    priority: 0,
    exclusive: false,
    overlap: true,
    within: "highest-per-path",
    symbols: kind === "line" || !symbol ? [] : [symbol],
    awards: kind === "line" ? [] : [{ count: defaultCount, amount: "5" }],
    ...(kind === "cluster" && { adjacency: "orthogonal" as const }),
    ...(kind === "pattern" && { patterns: [[]] }),
  };
}

function createWinRulesState(draft: StudioDraft<LinesDraft>) {
  const buffer = signal<WinRules | undefined>(undefined);
  const error = signal<ApplyError | undefined>(undefined);
  function discard() {
    buffer.set(undefined);
    error.set(undefined);
  }
  draft.revision.subscribe(() => {
    discard();
    if (draft.ownsPending(discard)) draft.setPending(false);
  });
  return { buffer, error, discard };
}

const states = new WeakMap<
  StudioDraft<LinesDraft>,
  ReturnType<typeof createWinRulesState>
>();

function winRulesState(draft: StudioDraft<LinesDraft>) {
  const existing = states.get(draft);
  if (existing) return existing;
  const state = createWinRulesState(draft);
  states.set(draft, state);
  return state;
}

export function winRulesBuffer(draft: StudioDraft<LinesDraft>) {
  return winRulesState(draft).buffer;
}

export function winRulesError(draft: StudioDraft<LinesDraft>) {
  return winRulesState(draft).error;
}

export function stageWinRules(
  draft: StudioDraft<LinesDraft>,
  settings: WinRules,
) {
  const { buffer, error, discard } = winRulesState(draft);
  if (draft.pending.get() && !draft.ownsPending(discard)) return;
  buffer.set(settings);
  error.set(undefined);
  const priorityInvalid = settings.rules.some(
    ({ priority }) =>
      !Number.isInteger(priority) || priority < 0 || priority > 65535,
  );
  draft.setPendingEdit({
    stage: "game",
    section: "Win Rules",
    inInspector: true,
    name: "win rule",
    apply: {
      label: "Apply win rules",
      disabled: priorityInvalid,
      reason: priorityInvalid
        ? "Enter a whole number from 0 to 65,535 for Priority in Rule settings, under Advanced."
        : undefined,
      run: () => applyPendingWinRules(draft),
    },
    discard: {
      label: "Discard rule edits",
      run: discard,
    },
    reveal: () => gameView(draft).set("Win Rules"),
    focusOnResolve: (inspectorRoot) =>
      inspectorRoot.querySelector<HTMLElement>('[data-win-field="priority"]'),
  });
}

export function ownsPendingWinRules(draft: StudioDraft<LinesDraft>) {
  return draft.ownsPending(winRulesState(draft).discard);
}

export function awardError(value: string) {
  try {
    if (BigInt(awardUnits([value], "exact")) <= 0n)
      return "Enter an award above 0×.";
  } catch {
    return "Enter a positive award with up to six decimal places.";
  }
}

/** Compare editable rules without treating different valid spellings of an award as edits. */
export function winRulesKey(settings: WinRules) {
  return JSON.stringify({
    ...settings,
    rules: settings.rules.map((rule) => ({
      ...rule,
      awards: rule.awards
        .map(({ count, amount }) => ({
          count,
          amount: awardError(amount) ? amount : awardUnits([amount], "exact"),
        }))
        .sort((a, b) => a.count - b.count),
    })),
  });
}

function wholeError(value: number, min: number, max: number) {
  if (!Number.isInteger(value) || value < min || value > max)
    return `Enter a whole number from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}.`;
}

function ruleCountLimit(
  rule: Rule,
  dimensions: GridDimensions,
  layout: Layout | undefined,
) {
  return rule.kind === "line" || rule.kind === "ways"
    ? dimensions.reels
    : activeCells(layout ?? fullLayoutFor(dimensions)).length;
}

function awardCountError(
  rule: Rule,
  index: number,
  count: number,
  max: number,
) {
  return (
    wholeError(count, rule.minimum, max) ??
    (rule.awards.some(
      (award, offset) => offset !== index && award.count === count,
    )
      ? "Use each award count once."
      : undefined)
  );
}

function minimumError(
  rule: Rule,
  max: number,
  committedMinimum: number | undefined,
) {
  return (
    wholeError(rule.minimum, 1, max) ??
    (committedMinimum !== undefined &&
    rule.minimum > committedMinimum &&
    rule.awards.some(
      ({ count }) => count >= committedMinimum && count < rule.minimum,
    )
      ? `Award counts must be at least ${rule.minimum}.`
      : undefined)
  );
}

const emptyAwards = "Add at least one grid award.";

export function firstRuleFieldIssue(
  rule: Rule,
  dimensions: GridDimensions,
  layout: Layout | undefined,
  committedMinimum: number | undefined,
): FieldIssue | undefined {
  const max = ruleCountLimit(rule, dimensions, layout);
  const minimum = minimumError(rule, max, committedMinimum);
  if (minimum) return { field: "minimum", message: minimum };
  if (rule.kind !== "line" && rule.awards.length === 0)
    return { field: "add-award", message: emptyAwards };
  for (const [index, award] of rule.awards.entries()) {
    const count = awardCountError(rule, index, award.count, max);
    if (count) return { field: `award-count-${index}`, message: count };
    const amount = awardError(award.amount);
    if (amount) return { field: `award-amount-${index}`, message: amount };
  }
  const priority = wholeError(rule.priority, 0, 65535);
  if (priority) return { field: "priority", message: priority };
}

export function applyPendingWinRules(draft: StudioDraft<LinesDraft>): boolean {
  const { buffer, error } = winRulesState(draft);
  const settings = buffer.get();
  if (!settings || !ownsPendingWinRules(draft)) return true;
  const { value } = draft.revision.get();
  const resolved = resolveModeDraft(
    value,
    effectiveModeId(value, draft.mode.get()),
  );
  if (resolved.isChild && resolved.inherited.winRules) return false;
  const committed = editableWinRules(resolved.draft.winRules, undefined);
  const dimensions = draftDimensions(resolved.draft);
  for (const rule of settings.rules) {
    const previous = committed.rules.find(
      ({ id, kind }) => id === rule.id && kind === rule.kind,
    );
    const issue = firstRuleFieldIssue(
      rule,
      dimensions,
      settings.layout,
      previous?.minimum,
    );
    if (issue) {
      error.set({ ...issue, ruleId: rule.id });
      return false;
    }
  }
  for (const { symbolId, factor } of settings.multipliers) {
    const message = wholeError(factor, 2, 16);
    if (message) {
      error.set({ field: "multiplier", message, symbolId });
      return false;
    }
  }
  try {
    commitWinRules(draft, "Apply win rules", settings, resolved.modeId);
    if (ownsPendingWinRules(draft)) draft.discardPending();
    return true;
  } catch (cause) {
    error.set({
      message:
        cause instanceof Error ? cause.message : "Check the rule settings.",
    });
    return false;
  }
}

export function editableWinRules(
  committed: WinRules | undefined,
  pending: WinRules | undefined,
): WinRules {
  if (pending) return pending;
  if (!committed) return classicWinRules;
  return {
    ...committed,
    rules: committed.rules.map((rule) => ({
      ...rule,
      awards: rule.awards.map((award) => ({
        ...award,
        amount: formatAmount(BigInt(award.amount)).slice(0, -1),
      })),
    })),
  };
}

export function commitWinRules(
  draft: StudioDraft<LinesDraft>,
  label: string,
  settings: WinRules,
  modeId: string = linesMode.id,
) {
  const rulesBody: Omit<WinRules, "layout"> = {
    between: settings.between,
    stack: settings.stack,
    wilds: settings.wilds,
    multipliers: settings.multipliers,
    rules: settings.rules.map((rule) => ({
      ...rule,
      awards: rule.awards.map((award) => ({
        ...award,
        amount: awardUnits([award.amount], "exact"),
      })),
    })),
  };
  draft.edit(
    modeEditLabel(draft.revision.get().value, modeId, label),
    (current) => {
      if (modeId !== linesMode.id) {
        return editModeSection(current, modeId, "winRules", (modeDraft) => ({
          ...modeDraft,
          winRules: rulesBody,
        }));
      }
      const dimensions = draftDimensions(current);
      const nextLayout =
        settings.layout && !isFullLayout(settings.layout, dimensions)
          ? settings.layout
          : undefined;
      const prevLayout = current.winRules?.layout;
      const layoutChanged =
        JSON.stringify(nextLayout) !== JSON.stringify(prevLayout);

      if (layoutChanged) {
        const withPrevLayout: WinRules =
          prevLayout !== undefined
            ? { ...rulesBody, layout: prevLayout }
            : rulesBody;
        const withNextRules = {
          ...current,
          winRules: withPrevLayout,
        };
        delete withNextRules.autoFreeSpinsWinRules;
        delete withNextRules.autoHoldSpinWinRules;
        delete withNextRules.autoGridEffectsWinRules;
        return resizeDraftDimensions(
          withNextRules,
          dimensions,
          nextLayout ?? fullLayoutFor(dimensions),
        );
      }

      const winRules: WinRules =
        nextLayout !== undefined
          ? { ...rulesBody, layout: nextLayout }
          : rulesBody;
      const next = { ...current, winRules };
      delete next.autoFreeSpinsWinRules;
      delete next.autoHoldSpinWinRules;
      delete next.autoGridEffectsWinRules;
      return next;
    },
  );
}

function Mode<const T extends string>({
  label,
  options,
  value,
  change,
}: {
  label: string;
  options: readonly T[];
  value: T;
  change: (value: T) => void;
}) {
  return (
    <label>
      {label}
      <select
        value={value}
        onChange={(event) => change(choice(event.currentTarget.value, options))}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {labels[option]}
          </option>
        ))}
      </select>
    </label>
  );
}

function Whole({
  label,
  field,
  value,
  min,
  max,
  change,
  validate,
  commitOnBlur = false,
  status,
}: {
  label: string;
  field: string;
  value: number;
  min: number;
  max: number;
  change: (value: number) => void;
  validate?: (value: number) => string | undefined;
  commitOnBlur?: boolean;
  status?: string | undefined;
}) {
  const errorId = useId();
  const [text, setText] = useState<string>();
  const number = text === undefined ? value : text === "" ? NaN : Number(text);
  const error = validate ? validate(number) : wholeError(number, min, max);
  function commit() {
    if (text === undefined) return;
    setText(undefined);
    if (!Object.is(number, value)) change(number);
  }
  return (
    <label>
      {label}
      <input
        type="number"
        aria-label={label}
        aria-invalid={error !== undefined}
        aria-describedby={error || status ? errorId : undefined}
        data-win-field={field}
        value={text ?? (Number.isFinite(value) ? value : "")}
        min={min}
        max={max}
        onChange={(event) => {
          if (commitOnBlur) setText(event.currentTarget.value);
          else change(event.currentTarget.valueAsNumber);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (commitOnBlur && event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
      />
      {error ? (
        field === "priority" ? (
          <span id={errorId} className="studio-win-priority-error" role="alert">
            {error}
          </span>
        ) : (
          <FieldError id={errorId}>{error}</FieldError>
        )
      ) : (
        status && (
          <small id={errorId} role="status">
            {status}
          </small>
        )
      )}
    </label>
  );
}

function Toggle({
  label,
  checked,
  change,
}: {
  label: string;
  checked: boolean;
  change: (value: boolean) => void;
}) {
  return (
    <label>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => change(event.currentTarget.checked)}
      />{" "}
      {label}
    </label>
  );
}

function Symbols({
  label,
  symbols,
  selected,
  change,
}: {
  label: string;
  symbols: readonly LinesSymbol[];
  selected: readonly string[];
  change: (next: string[]) => void;
}) {
  return (
    <fieldset className="studio-win-symbols">
      <legend>{label}</legend>
      {symbols.map(({ id, name }) => (
        <Toggle
          key={id}
          label={name}
          checked={selected.includes(id)}
          change={(enabled) =>
            change(
              enabled
                ? [...selected, id]
                : selected.filter((symbol) => symbol !== id),
            )
          }
        />
      ))}
    </fieldset>
  );
}

function AwardInput({
  value,
  label,
  field,
  onCommit,
}: {
  value: string;
  label: string;
  field: string;
  onCommit: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const errorId = useId();
  const error = awardError(text);
  function commit() {
    if (text !== value) onCommit(text.trim());
  }
  return (
    <label>
      {label}
      <input
        inputMode="decimal"
        value={text}
        aria-label={label}
        aria-invalid={error !== undefined}
        aria-describedby={error ? errorId : undefined}
        data-win-field={field}
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
      />
      <FieldError id={errorId}>{error}</FieldError>
    </label>
  );
}

const advancedKeys = [
  "kind",
  "priority",
  "within",
  "adjacency",
  "overlap",
  "exclusive",
  "patterns",
  "symbols",
  "payOnce",
] as const;

export function RuleFields({
  rule,
  symbols,
  dimensions,
  layout,
  allowTopologyRules,
  change,
  immediate,
  children,
  onRemove,
  canRemove,
  committed,
  recoveryActions,
  pending,
}: {
  rule: Rule;
  symbols: readonly LinesSymbol[];
  dimensions: GridDimensions;
  layout: Layout | undefined;
  allowTopologyRules: boolean;
  change: (patch: Partial<Rule> | ((current: Rule) => Rule)) => void;
  immediate: (label: string, patch: Partial<Rule>) => void;
  children: React.ReactNode;
  onRemove: () => void;
  canRemove: boolean;
  committed: Rule | undefined;
  recoveryActions?: ReactNode;
  pending?: boolean;
}) {
  const committedMinimum = committed?.minimum;
  const minimumErrorId = useId();
  const emptyAwardsId = useId();
  const line = rule.kind === "line";
  const ways = rule.kind === "ways";
  const payOnce = ways && rule.payOnce === true;
  const effectiveLayout = layout ?? fullLayoutFor(dimensions);
  const activeCount = activeCells(effectiveLayout).length;
  const maxCount = ruleCountLimit(rule, dimensions, layout);
  const minimumIssue = minimumError(rule, maxCount, committedMinimum);
  const isTopologyRule = topologyKinds.some((kind) => kind === rule.kind);
  const availableKinds =
    layout || allowTopologyRules || isTopologyRule
      ? ruleKinds
      : classicRuleKinds;

  const priorityInvalid = wholeError(rule.priority, 0, 65535) !== undefined;
  const notApplied =
    pending &&
    (!committed ||
      advancedKeys.some(
        (key) => JSON.stringify(rule[key]) !== JSON.stringify(committed[key]),
      ));

  return (
    <>
      <div className="studio-win-fields">
        {(line || ways) && !payOnce && (
          <Mode
            label="Direction"
            options={directions}
            value={rule.direction}
            change={(direction) =>
              immediate("Change win rule direction", { direction })
            }
          />
        )}
        {!payOnce && (
          <label>
            Minimum matches
            <select
              aria-label="Minimum matches"
              aria-invalid={minimumIssue !== undefined}
              aria-describedby={minimumIssue ? minimumErrorId : undefined}
              data-win-field="minimum"
              value={rule.minimum}
              onChange={(event) =>
                immediate("Change minimum matches", {
                  minimum: Number(event.currentTarget.value),
                })
              }
            >
              {Array.from({ length: maxCount }, (_, index) => index + 1).map(
                (count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ),
              )}
            </select>
            <FieldError id={minimumErrorId}>{minimumIssue}</FieldError>
          </label>
        )}
      </div>
      {ways && (
        <div className="studio-win-options">
          <Toggle
            label="Pay once per symbol"
            checked={payOnce}
            change={(enabled) => {
              if (enabled) {
                const existing = new Map(
                  rule.awards.map((award) => [award.count, award.amount]),
                );
                const spans =
                  dimensions.reels >= 3
                    ? Array.from({ length: dimensions.reels - 2 }, (_, idx) => {
                        const span = idx + 3;
                        return {
                          count: span,
                          amount: existing.get(span) ?? "5",
                        };
                      })
                    : rule.awards;
                change({
                  direction: "left-to-right",
                  minimum: 3,
                  within: "sum",
                  overlap: true,
                  exclusive: false,
                  payOnce: true,
                  awards: spans,
                });
              } else {
                change((current) => {
                  const next = { ...current };
                  delete next.payOnce;
                  return next;
                });
              }
            }}
          />
        </div>
      )}
      {payOnce && (
        <p className="studio-symbol-note">
          Each qualifying symbol pays once for its longest left-to-right run (3
          to {dimensions.reels} reels). Wilds, multipliers, and other win rules
          cannot be combined; use separate Pay once rules for disjoint symbol
          groups.
        </p>
      )}
      {!line && (
        <fieldset className="studio-win-awards">
          <legend>Grid awards</legend>
          {rule.awards.map((award, index) => {
            const update = (patch: Partial<typeof award>) =>
              immediate("Update grid award", {
                awards: rule.awards.map((entry, offset) =>
                  offset === index ? { ...entry, ...patch } : entry,
                ),
              });
            return (
              <div className="studio-win-fields" key={index}>
                <Whole
                  label="Award count"
                  field={`award-count-${index}`}
                  value={award.count}
                  min={rule.minimum}
                  max={maxCount}
                  change={(count) => update({ count })}
                  validate={(count) =>
                    awardCountError(rule, index, count, maxCount)
                  }
                  commitOnBlur
                />
                <AwardInput
                  key={`${rule.id}:${index}:${award.amount}`}
                  value={award.amount}
                  field={`award-amount-${index}`}
                  label={
                    rule.awards.length > 1
                      ? `Award × (${award.count} hits)`
                      : "Award ×"
                  }
                  onCommit={(amount) => update({ amount })}
                />
                <button
                  type="button"
                  onClick={() =>
                    immediate("Remove grid award", {
                      awards: rule.awards.filter(
                        (_, offset) => offset !== index,
                      ),
                    })
                  }
                >
                  Remove award
                </button>
              </div>
            );
          })}
          <button
            type="button"
            data-win-field="add-award"
            aria-describedby={
              rule.awards.length === 0 ? emptyAwardsId : undefined
            }
            disabled={rule.awards.length >= maxCount}
            onClick={() => {
              const count = Array.from(
                { length: maxCount },
                (_, index) => index + 1,
              ).find(
                (count) =>
                  count >= rule.minimum &&
                  !rule.awards.some((award) => award.count === count),
              );
              if (count !== undefined)
                immediate("Add grid award", {
                  awards: [...rule.awards, { count, amount: "5" }],
                });
            }}
          >
            Add grid award
          </button>
          <FieldError id={emptyAwardsId}>
            {rule.awards.length === 0 && emptyAwards}
          </FieldError>
        </fieldset>
      )}
      {children}
      {ways && !rule.overlap && (
        <p>
          Ways that reuse a paying cell are rejected. Allow shared positions to
          let those ways pay together.
        </p>
      )}
      <details className="studio-win-more">
        <summary>
          Advanced{" "}
          {priorityInvalid ? (
            <Chip variant="attention">Check Priority</Chip>
          ) : (
            notApplied && <Chip>Not applied</Chip>
          )}
        </summary>
        <div className="studio-win-fields">
          <Mode
            label="Match type"
            options={availableKinds}
            value={rule.kind}
            change={(kind) => {
              const nextMax =
                kind === "line" || kind === "ways"
                  ? dimensions.reels
                  : activeCount;
              change(() => ({
                ...newRule(rule.id, kind, symbols[0]?.id, nextMax),
                priority: rule.priority,
              }));
            }}
          />
          {rule.kind === "cluster" && rule.adjacency && (
            <Mode
              label="Cluster adjacency"
              options={adjacencies}
              value={rule.adjacency}
              change={(adjacency) => change({ adjacency })}
            />
          )}
          <Whole
            label="Priority"
            field="priority"
            min={0}
            max={65535}
            value={rule.priority}
            status={pending ? "Unapplied win rule changes." : undefined}
            change={(priority) => change({ priority })}
          />
          {recoveryActions && (
            <div className="studio-inline-rule-actions">{recoveryActions}</div>
          )}
          {!payOnce && (
            <Mode
              label="Within this rule"
              options={withinModes}
              value={rule.within}
              change={(within) => change({ within })}
            />
          )}
        </div>
        {!payOnce && (
          <div className="studio-win-options">
            <Toggle
              label="Allow shared positions"
              checked={rule.overlap}
              change={(overlap) => change({ overlap })}
            />
            <Toggle
              label="Exclusive across rules"
              checked={rule.exclusive}
              change={(exclusive) => change({ exclusive })}
            />
          </div>
        )}
        {rule.kind === "pattern" && rule.patterns && (
          <PatternFields
            dimensions={dimensions}
            layout={effectiveLayout}
            patterns={rule.patterns}
            change={(patterns) => change({ patterns })}
          />
        )}
        {rule.within === "sum" && (
          <p>
            {line
              ? "Sum adds distinct prefixes and wild substitutes. Allow shared positions to pay wins that use the same cells."
              : payOnce
                ? "Sum adds one award for each qualifying symbol."
                : ways
                  ? "Sum adds every qualifying way, including distinct wild substitutions."
                  : rule.kind === "scatter"
                    ? "Allow shared positions to add every qualifying scatter threshold."
                    : "Sum adds the awards for all qualifying exact counts."}
          </p>
        )}
        <Symbols
          label={
            line ? "Qualifying symbols (empty means all)" : "Qualifying symbols"
          }
          symbols={symbols}
          selected={rule.symbols}
          change={(value) => change({ symbols: value })}
        />
        <Button
          type="button"
          variant="secondary"
          disabled={!canRemove}
          onClick={onRemove}
        >
          Remove rule
        </Button>
      </details>
    </>
  );
}

export function SymbolEffects({
  symbols,
  settings,
  change,
  selected,
  select,
}: {
  symbols: readonly LinesSymbol[];
  settings: WinRules;
  change: (next: WinRules) => void;
  selected: string | undefined;
  select: (symbol: string) => void;
}) {
  const symbolId = symbols.some(({ id }) => id === selected)
    ? selected
    : symbols[0]?.id;
  if (!symbolId) return null;
  const wild = settings.wilds.find((entry) => entry.symbolId === symbolId);
  const bonus = settings.multipliers.find(
    (entry) => entry.symbolId === symbolId,
  );
  const otherWilds = settings.wilds.filter(
    (entry) => entry.symbolId !== symbolId,
  );
  const otherBonuses = settings.multipliers.filter(
    (entry) => entry.symbolId !== symbolId,
  );
  return (
    <fieldset>
      <legend>Symbol behavior</legend>
      <label>
        Symbol
        <select
          value={symbolId}
          onChange={(event) => select(event.currentTarget.value)}
        >
          {symbols.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <div className="studio-win-options">
        <Toggle
          label="Wild substitute"
          checked={wild !== undefined}
          change={(enabled) =>
            change({
              ...settings,
              wilds: enabled
                ? [...otherWilds, { symbolId, ownPay: false, excludes: [] }]
                : otherWilds,
            })
          }
        />
        <Toggle
          label="Award multiplier"
          checked={bonus !== undefined}
          change={(enabled) =>
            change({
              ...settings,
              multipliers: enabled
                ? [...otherBonuses, { symbolId, factor: 2, scope: "match" }]
                : otherBonuses,
            })
          }
        />
      </div>
      {wild && (
        <>
          <Toggle
            label="Pays as itself"
            checked={wild.ownPay}
            change={(ownPay) =>
              change({
                ...settings,
                wilds: [...otherWilds, { ...wild, ownPay }],
              })
            }
          />
          <Symbols
            label="Cannot substitute for"
            symbols={symbols.filter(({ id }) => id !== symbolId)}
            selected={wild.excludes}
            change={(excludes) =>
              change({
                ...settings,
                wilds: [...otherWilds, { ...wild, excludes }],
              })
            }
          />
        </>
      )}
      {bonus && (
        <div className="studio-win-fields">
          <Whole
            label="Multiplier (×)"
            field="multiplier"
            value={bonus.factor}
            min={2}
            max={16}
            change={(factor) =>
              change({
                ...settings,
                multipliers: [...otherBonuses, { ...bonus, factor }],
              })
            }
          />
          <Mode
            label="Multiplier scope"
            options={multiplierScopes}
            value={bonus.scope}
            change={(scope) =>
              change({
                ...settings,
                multipliers: [...otherBonuses, { ...bonus, scope }],
              })
            }
          />
        </div>
      )}
    </fieldset>
  );
}

function GridDimensionsPanel({
  draft,
  dimensions,
  activeCellCount,
  hasCustomLayout,
  isChild,
  hasPendingWinRules,
  draftPending,
}: {
  draft: StudioDraft<LinesDraft>;
  dimensions: GridDimensions;
  activeCellCount: number;
  hasCustomLayout: boolean;
  isChild: boolean;
  hasPendingWinRules: boolean;
  draftPending: boolean;
}) {
  const [resizeError, setResizeError] = useState("");
  const [reelsText, setReelsText] = useState(String(dimensions.reels));
  const [rowsText, setRowsText] = useState(String(dimensions.rows));
  const [syncedReels, setSyncedReels] = useState(dimensions.reels);
  const [syncedRows, setSyncedRows] = useState(dimensions.rows);
  if (syncedReels !== dimensions.reels) {
    setSyncedReels(dimensions.reels);
    setReelsText(String(dimensions.reels));
  }
  if (syncedRows !== dimensions.rows) {
    setSyncedRows(dimensions.rows);
    setRowsText(String(dimensions.rows));
  }
  const controlsDisabled = isChild || hasPendingWinRules || draftPending;

  function commitResize(nextDimensions: GridDimensions): boolean {
    if (
      controlsDisabled ||
      draft.pending.get() ||
      draft.mode.get() !== linesMode.id ||
      sameDimensions(dimensions, nextDimensions)
    )
      return false;
    const clamped: GridDimensions = {
      reels: Math.max(
        1,
        Math.min(maxComposedReels, Math.trunc(nextDimensions.reels)),
      ),
      rows: Math.max(
        1,
        Math.min(maxComposedRows, Math.trunc(nextDimensions.rows)),
      ),
    };
    if (sameDimensions(dimensions, clamped)) return false;
    try {
      draft.edit(`Resize grid to ${clamped.reels}×${clamped.rows}`, (current) =>
        resizeDraftDimensions(current, clamped),
      );
      setResizeError("");
      return true;
    } catch (error) {
      setResizeError(
        error instanceof Error
          ? error.message
          : "Could not resize grid dimensions.",
      );
      return false;
    }
  }

  function commitDimensionText(axis: "reels" | "rows", raw: string) {
    const trimmed = raw.trim();
    const max = axis === "reels" ? maxComposedReels : maxComposedRows;
    const current = dimensions[axis];
    const setText = axis === "reels" ? setReelsText : setRowsText;
    if (!/^-?\d+$/u.test(trimmed)) {
      setText(String(current));
      return;
    }
    const clamped = Math.max(1, Math.min(max, Number(trimmed)));
    setText(String(clamped));
    if (clamped !== current) {
      const ok = commitResize(
        axis === "reels"
          ? { ...dimensions, reels: clamped }
          : { ...dimensions, rows: clamped },
      );
      if (!ok) setText(String(current));
    }
  }

  return (
    <section
      className="studio-grid-dimensions"
      aria-label="Grid dimensions"
      data-tour="grid-dimensions"
    >
      <div className="studio-grid-dimensions-head">
        <h3>Grid Dimensions</h3>
        <span
          className="studio-grid-cell-badge"
          aria-label={`${activeCellCount} of ${maxComposedCells} active cells`}
        >
          {activeCellCount} / {maxComposedCells} cells
          {hasCustomLayout ? " · custom layout" : ""}
        </span>
      </div>
      {isChild && (
        <p className="studio-symbol-note">
          Grid dimensions and active layout are game-wide. Switch to Base game
          to resize or edit the layout.
        </p>
      )}
      {!isChild && hasPendingWinRules && (
        <p className="studio-path-warning" role="status">
          Apply or cancel pending win rule changes before resizing.
        </p>
      )}
      {!isChild && draftPending && !hasPendingWinRules && (
        <p className="studio-path-warning" role="status">
          Finish the other pending edit before resizing.
        </p>
      )}
      <div
        className="studio-grid-presets"
        role="group"
        aria-label="Grid dimension presets"
      >
        {gridDimensionPresets.map((preset) => {
          const active = sameDimensions(dimensions, preset);
          const label = `${preset.reels}×${preset.rows}`;
          return (
            <Button
              key={label}
              type="button"
              variant={active ? "quiet" : "secondary"}
              wrap
              aria-pressed={active}
              disabled={controlsDisabled}
              onClick={() => commitResize(preset)}
            >
              {label}
            </Button>
          );
        })}
      </div>
      <div className="studio-grid-steppers">
        <div className="studio-grid-stepper">
          <label htmlFor="studio-grid-reels">Reels</label>
          <div className="studio-grid-stepper-controls">
            <Button
              type="button"
              variant="secondary"
              wrap
              aria-label="Decrease reels"
              disabled={controlsDisabled || dimensions.reels <= 1}
              onClick={() =>
                commitResize({ ...dimensions, reels: dimensions.reels - 1 })
              }
            >
              −
            </Button>
            <input
              id="studio-grid-reels"
              type="number"
              min={1}
              max={maxComposedReels}
              step={1}
              value={reelsText}
              disabled={controlsDisabled}
              onChange={(event) => {
                const raw = event.currentTarget.value;
                setReelsText(raw);
                if (/^\d+$/u.test(raw)) {
                  const parsed = Number(raw);
                  if (parsed >= 1 && parsed <= maxComposedReels) {
                    commitResize({ ...dimensions, reels: parsed });
                  }
                }
              }}
              onBlur={() => commitDimensionText("reels", reelsText)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitDimensionText("reels", reelsText);
                }
              }}
            />
            <Button
              type="button"
              variant="secondary"
              wrap
              aria-label="Increase reels"
              disabled={
                controlsDisabled || dimensions.reels >= maxComposedReels
              }
              onClick={() =>
                commitResize({ ...dimensions, reels: dimensions.reels + 1 })
              }
            >
              +
            </Button>
          </div>
        </div>
        <div className="studio-grid-stepper">
          <label htmlFor="studio-grid-rows">Rows</label>
          <div className="studio-grid-stepper-controls">
            <Button
              type="button"
              variant="secondary"
              wrap
              aria-label="Decrease rows"
              disabled={controlsDisabled || dimensions.rows <= 1}
              onClick={() =>
                commitResize({ ...dimensions, rows: dimensions.rows - 1 })
              }
            >
              −
            </Button>
            <input
              id="studio-grid-rows"
              type="number"
              min={1}
              max={maxComposedRows}
              step={1}
              value={rowsText}
              disabled={controlsDisabled}
              onChange={(event) => {
                const raw = event.currentTarget.value;
                setRowsText(raw);
                if (/^\d+$/u.test(raw)) {
                  const parsed = Number(raw);
                  if (parsed >= 1 && parsed <= maxComposedRows) {
                    commitResize({ ...dimensions, rows: parsed });
                  }
                }
              }}
              onBlur={() => commitDimensionText("rows", rowsText)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitDimensionText("rows", rowsText);
                }
              }}
            />
            <Button
              type="button"
              variant="secondary"
              wrap
              aria-label="Increase rows"
              disabled={controlsDisabled || dimensions.rows >= maxComposedRows}
              onClick={() =>
                commitResize({ ...dimensions, rows: dimensions.rows + 1 })
              }
            >
              +
            </Button>
          </div>
        </div>
      </div>
      {resizeError && (
        <p role="alert" className="studio-path-warning">
          {resizeError}
        </p>
      )}
    </section>
  );
}

export function addWinRule(settings: WinRules, value: LinesDraft) {
  const id = Array.from({ length: 8 }, (_, index) => `rule-${index + 1}`).find(
    (candidate) => !settings.rules.some((rule) => rule.id === candidate),
  );
  if (!id || settings.rules.length >= 8) return;
  const dimensions = draftDimensions(value);
  const activeCount = activeCells(
    settings.layout ?? fullLayoutFor(dimensions),
  ).length;
  return newRule(
    id,
    "scatter",
    value.symbols.find(({ enabled }) => enabled)?.id,
    activeCount,
  );
}

export function RulesGridSettings({
  draft,
  value,
  resolved,
  settings,
}: {
  draft: StudioDraft<LinesDraft>;
  value: LinesDraft;
  resolved: ResolvedModeDraft;
  settings: WinRules;
}) {
  const draftPending = useStudioValue(draft.pending);
  const pendingRules = ownsPendingWinRules(draft);
  const dimensions = draftDimensions(value);
  const activeCellCount = activeCells(
    settings.layout ?? fullLayoutFor(dimensions),
  ).length;
  const hasCustomLayout =
    settings.layout !== undefined && !isFullLayout(settings.layout, dimensions);

  function changeLayout(layout: Layout | undefined) {
    if (draft.mode.get() !== linesMode.id) return;
    const next = { ...settings };
    if (layout) next.layout = layout;
    else delete next.layout;
    stageWinRules(draft, next);
  }
  return (
    <>
      <GridDimensionsPanel
        draft={draft}
        dimensions={dimensions}
        activeCellCount={activeCellCount}
        hasCustomLayout={hasCustomLayout}
        isChild={resolved.isChild}
        hasPendingWinRules={pendingRules}
        draftPending={draftPending}
      />
      {!resolved.isChild && (
        <fieldset disabled={draftPending && !pendingRules}>
          {settings.layout ? (
            <>
              <LayoutFields
                dimensions={dimensions}
                layout={settings.layout}
                change={changeLayout}
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => changeLayout(undefined)}
              >
                {isDefaultDimensions(dimensions)
                  ? "Use classic 5×3 layout"
                  : `Use full ${dimensions.reels}×${dimensions.rows} layout`}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="secondary"
              onClick={() => changeLayout(fullLayoutFor(dimensions))}
            >
              Enable custom layout
            </Button>
          )}
        </fieldset>
      )}
    </>
  );
}

export function RulesCandidateBudget({
  value,
  settings,
}: {
  value: LinesDraft;
  settings: WinRules;
}) {
  const dimensions = draftDimensions(value);
  const visible =
    settings.layout !== undefined ||
    !isDefaultDimensions(dimensions) ||
    settings.rules.some(({ kind }) =>
      topologyKinds.some((topology) => topology === kind),
    );
  return visible ? (
    <CandidateBudget
      value={value}
      settings={settings}
      dimensions={dimensions}
    />
  ) : null;
}
