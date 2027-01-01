import { buttonClassName } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { Panel } from "@slotbench/ui/panel";
import { Button } from "@slotbench/ui/button";
import { InspectorTabs } from "../stage-kit/inspector-tabs";
import { TabPanel as SegmentedPanel } from "@slotbench/ui/tabs";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { GridDimensions } from "../round-contract/composed";
import { isActive } from "../round-contract/topology";
import type { Layout } from "../round-contract/topology";
import {
  betweenModes,
  choice,
  stackingModes,
  dispositionLabel,
} from "../round-contract/win-rules";
import type { WinRules } from "../round-contract/win-rules";
import { formatAmount } from "../round-player/frame";
import { signal, useStudioValue } from "../model/draft";
import { StageInspector, useStageInspector } from "../stage-kit/inspector-slot";
import {
  activeLines,
  draftDimensions,
  draftActiveCellCount,
  isDefaultDimensions,
  linesAuthoringJson,
} from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { evaluateScenario } from "./lines-scenario-client";
import type { ScenarioResult } from "./lines-scenario-client";
import { ModeInheritanceBar } from "../stage-kit/mode-inheritance-bar";
import {
  effectiveModeId,
  linesMode,
  resolveModeDraft,
} from "../model/mode-overrides";
import { PathBoard, PathOverlay } from "./path-board";
import type { EditorProps } from "../model/registry";
import { emitTourEvent } from "../stage-kit/signals";
import { SymbolGlyph } from "../stage-kit/symbol-glyph";
import {
  commitWinRules,
  editableWinRules,
  winRuleLabels,
  winRulesBuffer,
  addWinRule,
  firstRuleFieldIssue,
  ownsPendingWinRules,
  RulesCandidateBudget,
  RulesGridSettings,
  RuleFields,
  stageWinRules,
  SymbolEffects,
  winRulesError,
  winRulesKey,
} from "./win-rules-editor";

type Draft = EditorProps<LinesDraft>["draft"];
type Rule = WinRules["rules"][number];

const classicSample = [
  ["diamond", "cherry", "bell"],
  ["diamond", "diamond", "bell"],
  ["diamond", "cherry", "diamond"],
  ["star", "diamond", "star"],
  ["diamond", "star", "lemon"],
];

function buildSampleColumns(
  dimensions: GridDimensions,
  palette: readonly LinesSymbol[],
  layout?: Layout,
): (string | null)[][] {
  const symbolIds = new Set(palette.map(({ id }) => id));
  const fallback = palette[0]?.id ?? "";
  const primary = symbolIds.has("diamond") ? "diamond" : fallback;
  if (
    isDefaultDimensions(dimensions) &&
    ["diamond", "cherry", "bell", "star", "lemon"].every((id) =>
      symbolIds.has(id),
    )
  ) {
    return classicSample.map((column, reel) =>
      column.map((id, row) =>
        layout && !isActive(layout, [reel, row]) ? null : id,
      ),
    );
  }
  const bottom = Math.max(0, dimensions.rows - 1);
  return Array.from({ length: dimensions.reels }, (_, reel) =>
    Array.from({ length: dimensions.rows }, (_, row) => {
      if (layout && !isActive(layout, [reel, row])) return null;
      if (row === 0) return primary;
      const valleyRow =
        dimensions.reels > 1
          ? Math.round(
              (1 - Math.abs((2 * reel) / (dimensions.reels - 1) - 1)) * bottom,
            )
          : 0;
      if (row === valleyRow) return primary;
      return palette[(reel + row) % palette.length]?.id ?? fallback;
    }),
  );
}

function columnsMatchShape(
  columns: readonly (readonly (string | null)[])[],
  dimensions: GridDimensions,
  layout?: Layout,
): boolean {
  if (columns.length !== dimensions.reels) return false;
  for (let reel = 0; reel < dimensions.reels; reel++) {
    const column = columns[reel];
    if (!column || column.length !== dimensions.rows) return false;
    for (let row = 0; row < dimensions.rows; row++) {
      const active = !layout || isActive(layout, [reel, row]);
      if (active && column[row] === null) return false;
      if (!active && column[row] !== null) return false;
    }
  }
  return true;
}

function createScenarioView() {
  return {
    columns: signal<readonly (readonly (string | null)[])[] | undefined>(
      undefined,
    ),
    brush: signal("diamond"),
    trace: signal<string | undefined>(undefined),
    selectedRuleId: signal<string | undefined>(undefined),
  };
}

const views = new WeakMap<Draft, ReturnType<typeof createScenarioView>>();

function scenarioView(draft: Draft) {
  const existing = views.get(draft);
  if (existing) return existing;
  const view = createScenarioView();
  views.set(draft, view);
  return view;
}

export function selectScenarioRule(
  draft: Draft,
  ruleId: string,
  symbolId: string,
) {
  const view = scenarioView(draft);
  view.selectedRuleId.set(ruleId);
  view.brush.set(symbolId);
}

function ruleTitle(
  rule: Rule,
  symbols: ReadonlyMap<string, LinesSymbol>,
): string {
  const single =
    rule.symbols.length === 1 ? symbols.get(rule.symbols[0] ?? "")?.name : "";
  switch (rule.kind) {
    case "line":
      return single ? `${single} line wins` : "Line wins";
    case "ways":
      return single ? `${single} ways` : "All ways";
    case "scatter":
      return single ? `${single} scatter` : "Scatter";
    case "count":
      return single ? `${single} count` : "Symbol count";
    case "cluster":
      return single ? `${single} cluster` : "Cluster";
    case "pattern":
      return single ? `${single} patterns` : "Custom patterns";
  }
}

function ruleSubtitle(rule: Rule, activeLineCount: number): string {
  const direction = (
    winRuleLabels[rule.direction] ?? rule.direction
  ).toLowerCase();
  switch (rule.kind) {
    case "line":
      return rule.direction === "left-to-right"
        ? `Base lines · ${activeLineCount} enabled`
        : `Base lines · ${activeLineCount} enabled · ${direction}`;
    case "ways":
      return `Consecutive reels · ${direction}`;
    case "scatter":
      return `${rule.minimum} or more anywhere`;
    case "count":
      return `Exact count anywhere`;
    case "cluster":
      return `Connected · ${rule.adjacency === "diagonal" ? "edges & corners" : "edges only"}`;
    case "pattern": {
      const count = rule.patterns?.length ?? 0;
      return `Custom · ${count} ${count === 1 ? "pattern" : "patterns"}`;
    }
  }
}

function ruleIconSymbol(
  rule: Rule,
  symbols: ReadonlyMap<string, LinesSymbol>,
  palette: readonly LinesSymbol[],
): LinesSymbol | undefined {
  const explicit = rule.symbols[0] ? symbols.get(rule.symbols[0]) : undefined;
  return explicit ?? symbols.get("diamond") ?? palette[0];
}

function ruleDescription(
  rule: Rule,
  symbols: ReadonlyMap<string, LinesSymbol>,
): string {
  const names = rule.symbols
    .map((id) => symbols.get(id)?.name ?? id)
    .join(", ");
  switch (rule.kind) {
    case "scatter":
      return `${rule.minimum} or more ${names || "qualifying symbols"} anywhere pay once.`;
    case "count":
      return `Exact counts of ${names || "qualifying symbols"} anywhere on the grid pay.`;
    case "cluster":
      return `Connected groups of ${rule.minimum}+ ${names || "qualifying symbols"} (${rule.adjacency === "diagonal" ? "edges and corners" : "edges only"}) pay at their exact size.`;
    case "pattern":
      return `Matching ${names || "qualifying symbols"} on configured active cell patterns pay regardless of paylines.`;
    case "ways":
      if (rule.payOnce)
        return `Each of ${names || "the qualifying symbols"} pays once for its longest run of consecutive reels from the left. Any active row counts.`;
      return `Count ${names || "qualifying symbols"} on consecutive reels. Multiply counts per reel and pay the longest qualifying match.`;
    case "line":
      return "Each enabled line uses its longest match. A disabled award pays zero.";
  }
}

type Evaluation = { body: string } & (
  { result: ScenarioResult } | { error: string }
);

export function LinesScenario({
  draft,
  editLines,
  openPaytable,
}: {
  draft: Draft;
  editLines: () => void;
  openPaytable: () => void;
}) {
  const { value: rootValue } = useStudioValue(draft.revision);
  const storedMode = useStudioValue(draft.mode);
  const resolved = resolveModeDraft(
    rootValue,
    effectiveModeId(rootValue, storedMode),
  );
  const value = resolved.draft;
  const readOnly = resolved.isChild && resolved.inherited.winRules;
  const { active, openInspector, closeInspector, recoveryActions } =
    useStageInspector();
  const phone = usePhoneLayout();
  const views = scenarioView(draft);
  const buffer = winRulesBuffer(draft);
  const bufferedRules = useStudioValue(buffer);
  const draftPending = useStudioValue(draft.pending);
  const ownsPending = ownsPendingWinRules(draft);
  const pendingRules = ownsPending ? bufferedRules : undefined;
  const settings = editableWinRules(
    value.winRules,
    readOnly ? undefined : pendingRules,
  );
  const painted = useStudioValue(views.columns);
  const selectedBrush = useStudioValue(views.brush);
  const selectedTrace = useStudioValue(views.trace);
  const selectedRuleId = useStudioValue(views.selectedRuleId);
  const [attempt, setAttempt] = useState(0);
  const [evaluation, setEvaluation] = useState<Evaluation>();
  const [ruleError, setRuleError] = useState("");
  const [selectedSymbol, selectSymbol] = useState<string>();
  const [pane, setCurrentPane] = useState<
    "rule" | "grid" | "symbols" | "matches"
  >("rule");
  const applyError = useStudioValue(winRulesError(draft));
  const [settingsPane, setSettingsPane] = useState<"rule" | "grid" | "symbols">(
    "rule",
  );
  function setPane(next: typeof pane) {
    if (next !== "matches") setSettingsPane(next);
    setCurrentPane(next);
  }
  const tabsId = useId();
  const inspectorRef = useRef<HTMLDivElement>(null);

  const revealApplyError = useEffectEvent(() => {
    if (!applyError?.field) return;
    if (applyError.ruleId) {
      views.selectedRuleId.set(applyError.ruleId);
      setPane("rule");
    } else if (applyError.symbolId) {
      selectSymbol(applyError.symbolId);
      setPane("symbols");
    }
    openInspector();
    let frame: number;
    let attempts = 0;
    function focusError() {
      const input = inspectorRef.current?.querySelector<HTMLElement>(
        `[data-win-field="${field}"]`,
      );
      if (input && input === document.activeElement) return;
      if (input?.isConnected) {
        const details = input.closest("details");
        if (details) details.open = true;
        input.focus();
      }
      // The shell moves the inspector into the phone dialog, whose tabs receive initial focus.
      if (++attempts < 12) frame = requestAnimationFrame(focusError);
    }
    const field = applyError.field;
    frame = requestAnimationFrame(focusError);
    return () => cancelAnimationFrame(frame);
  });
  useEffect(() => revealApplyError(), [applyError, active]);
  const palette = value.symbols.filter(({ enabled }) => enabled);
  const fallback = palette[0]?.id ?? "";
  const symbols = new Map(palette.map((symbol) => [symbol.id, symbol]));
  const brush = symbols.has(selectedBrush) ? selectedBrush : fallback;
  const dimensions = draftDimensions(value);
  const layout = value.winRules?.layout;
  const layoutKey = layout
    ? `${layout.heights.join(",")}:${layout.inactive.map(([c, r]) => `${c},${r}`).join(";")}`
    : "full";
  const shapeKey = `${dimensions.reels}x${dimensions.rows}:${layoutKey}`;
  const rawColumns =
    painted && columnsMatchShape(painted, dimensions, layout)
      ? painted
      : buildSampleColumns(dimensions, palette, layout);
  const activeColumns = rawColumns.map((column, reel) =>
    column.map((id, row) => {
      if (layout && !isActive(layout, [reel, row])) return null;
      return id !== null && symbols.has(id) ? id : fallback;
    }),
  );
  const body = `{"draft":${linesAuthoringJson(rootValue)},"columns":${JSON.stringify(activeColumns)},"modeId":${JSON.stringify(resolved.modeId)}}`;

  useEffect(() => {
    const stored = views.columns.get();
    if (stored && !columnsMatchShape(stored, dimensions, layout)) {
      views.columns.set(undefined);
      views.trace.set(undefined);
    }
  }, [shapeKey, views, dimensions, layout]);

  useEffect(() => {
    const controller = new AbortController();
    void evaluateScenario(body, controller.signal, dimensions).then(
      (result) => {
        if (!controller.signal.aborted) setEvaluation({ body, result });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setEvaluation({
            body,
            error:
              error instanceof Error
                ? error.message
                : "Try evaluating the grid again.",
          });
      },
    );
    return () => controller.abort();
  }, [body, attempt, dimensions]);

  const current = evaluation?.body === body ? evaluation : undefined;
  const evaluating = !current;
  const result = current && "result" in current ? current.result : undefined;
  const displayResult =
    result ??
    (evaluating && evaluation && "result" in evaluation
      ? evaluation.result
      : undefined);
  const trace = displayResult?.trace ?? [];
  const candidates = displayResult?.candidates;
  const ruleWinners =
    candidates?.filter(({ disposition }) => disposition === "accepted") ?? [];
  const selectedCandidate = candidates?.find(({ id }) => id === selectedTrace);
  const winners = trace.flatMap((line) => {
    const match = line.matches.find(
      ({ disposition }) => disposition === "accepted",
    );
    return match ? [{ lineId: line.lineId, match }] : [];
  });
  const selectedLine = trace
    .flatMap((line) =>
      line.matches.map((match, index) => ({
        ...match,
        key: `line:${line.lineId}:${index}`,
      })),
    )
    .find(({ key }) => key === selectedTrace);

  const activeRule =
    settings.rules.find((rule) => rule.id === selectedRuleId) ??
    settings.rules[0];
  const committed = editableWinRules(value.winRules, undefined);
  const committedRule = committed.rules.find(
    ({ id, kind }) => id === activeRule?.id && kind === activeRule.kind,
  );
  const committedRuleIds = new Set(
    value.winRules?.rules.map((rule) => rule.id) ?? [],
  );
  const isClassic = value.winRules === undefined;
  const activeLineCount = activeLines(value.lines).length;

  const lineNames = new Map(
    value.lines.map(({ id }, index) => [id, `Line ${index + 1}`]),
  );
  const shortLineNames = new Map(
    value.lines.map(({ id }, index) => [id, `L${index + 1}`]),
  );

  function ruleAmount(rule: Rule): bigint | undefined {
    if (!displayResult) return undefined;
    if (isClassic)
      return rule.kind === "line" &&
        rule.id === editableWinRules(undefined, undefined).rules[0]?.id
        ? displayResult.total
        : undefined;
    if (!committedRuleIds.has(rule.id)) return undefined;
    return ruleWinners
      .filter((candidate) => candidate.ruleId === rule.id)
      .reduce((sum, candidate) => sum + candidate.amount, 0n);
  }

  function ruleSummary(rule: Rule): string {
    if (rule.kind !== "line" && isClassic)
      return "Apply win rules to test this rule.";
    if (!result)
      return evaluating ? "Evaluating grid…" : "Could not evaluate this grid.";
    if (isClassic) {
      return (
        winners
          .map(
            ({ lineId, match }) =>
              `${shortLineNames.get(lineId) ?? lineId} ${formatAmount(match.amount)}`,
          )
          .join(" + ") || "No qualifying win"
      );
    }
    if (!committedRuleIds.has(rule.id)) {
      return "Apply win rules to evaluate this rule.";
    }
    const matching = ruleWinners.filter(
      (candidate) => candidate.ruleId === rule.id,
    );
    if (matching.length === 0) return "No qualifying win";
    return matching
      .map((candidate) =>
        candidate.lineId
          ? `${shortLineNames.get(candidate.lineId) ?? candidate.lineId} ${formatAmount(candidate.amount)}`
          : `${symbols.get(candidate.symbolId)?.name ?? candidate.symbolId} · ${candidate.positions.length} positions · ${formatAmount(candidate.amount)}`,
      )
      .join(" + ");
  }

  const scopedRuleWinners =
    !isClassic && activeRule && committedRuleIds.has(activeRule.id)
      ? ruleWinners.filter((candidate) => candidate.ruleId === activeRule.id)
      : ruleWinners;

  const overlays = [
    ...winners.map(({ match }) => match.positions),
    ...scopedRuleWinners
      .filter(({ lineId }) => lineId !== null)
      .map(({ positions }) => positions),
  ];
  const pickedPositions =
    selectedCandidate?.positions ?? selectedLine?.positions;
  const highlighted = pickedPositions
    ? [pickedPositions]
    : [...overlays, ...scopedRuleWinners.map(({ positions }) => positions)];
  const overlayLines = pickedPositions ? [] : overlays.slice(0, -1);
  const overlaySelected = pickedPositions ?? overlays.at(-1);
  const modeLocked = readOnly || (draftPending && !ownsPending);

  function openPane(next: typeof pane) {
    setPane(next);
    openInspector();
  }

  function changeSettings(next: WinRules) {
    if (modeLocked) return;
    stageWinRules(draft, next);
    setRuleError("");
  }

  function nextRule(
    current: WinRules,
    patch: Partial<Rule> | ((rule: Rule) => Rule),
  ): WinRules {
    return {
      ...current,
      rules: current.rules.map((rule) =>
        rule.id !== activeRule?.id
          ? rule
          : typeof patch === "function"
            ? patch(rule)
            : { ...rule, ...patch },
      ),
    };
  }

  function immediate(label: string, patch: Partial<Rule>) {
    if (
      modeLocked ||
      !activeRule ||
      (draft.pending.get() && !ownsPendingWinRules(draft))
    )
      return;
    const next = nextRule(settings, patch);
    const updated = nextRule(committed, patch);
    const pendingRule = next.rules.find(({ id }) => id === activeRule.id);
    const updatedRule = updated.rules.find(({ id }) => id === activeRule.id);
    const pendingIssue =
      pendingRule &&
      firstRuleFieldIssue(
        pendingRule,
        dimensions,
        next.layout,
        committedRule?.minimum,
      );
    if (
      !committedRule ||
      !updatedRule ||
      !pendingRule ||
      firstRuleFieldIssue(
        updatedRule,
        dimensions,
        committed.layout,
        committedRule.minimum,
      ) ||
      ((patch.awards || patch.minimum !== undefined) &&
        pendingIssue &&
        pendingIssue.field !== "priority")
    ) {
      changeSettings(next);
      return;
    }
    try {
      const updatedKey = winRulesKey(updated);
      if (updatedKey !== winRulesKey(committed))
        commitWinRules(draft, label, updated, resolved.modeId);
      if (pendingRules !== undefined) {
        if (winRulesKey(next) !== updatedKey) stageWinRules(draft, next);
        else if (ownsPendingWinRules(draft)) draft.discardPending();
      }
      setRuleError("");
    } catch (cause) {
      setRuleError(
        cause instanceof Error ? cause.message : "Check the rule settings.",
      );
    }
  }

  const ruleTitles = new Map(
    editableWinRules(value.winRules, undefined).rules.map((rule) => [
      rule.id,
      ruleTitle(rule, symbols),
    ]),
  );
  const activeRuleAward = activeRule ? ruleAmount(activeRule) : undefined;

  return (
    <>
      <section
        className="studio-game-section studio-paths studio-win-rules"
        data-tour="win-rules-workspace"
        aria-label="Painted scenario"
      >
        {value.gridEffects?.symbolDrops && (
          <p className="studio-note">
            Single-board evaluation. A painted grid has no stop history, so
            nothing drops.
          </p>
        )}
        {value.gridEffects?.reelShift && (
          <p className="studio-note">
            Single-grid evaluation. A painted grid has no preceding reel stops.
          </p>
        )}
        <ModeInheritanceBar
          draft={draft}
          resolved={resolved}
          section="winRules"
          onTransition={() => {
            buffer.set(undefined);
            setRuleError("");
          }}
        />
        {pendingRules && (
          <div className="studio-win-not-applied">
            <Chip>Not applied</Chip> Apply or discard win rules first.
          </div>
        )}
        <Panel>
          <header className="studio-game-panel-heading">
            <h2 className="ui-heading">Test grid</h2>
            <span className="studio-game-spacer" />
            <div className="studio-path-award-summary">
              <span
                className={`studio-path-spinner${evaluating ? " is-active" : ""}`}
                aria-hidden="true"
              />
              <small>Round award</small>
              <output
                className="studio-path-big-win"
                aria-label="Scenario award"
                aria-busy={evaluating || undefined}
                data-evaluating={evaluating ? "true" : undefined}
              >
                {displayResult ? formatAmount(displayResult.total) : "—"}
              </output>
            </div>
          </header>
          <div className="studio-game-panel-body">
            <PathBoard
              label="Scenario grid"
              tourTarget="win-rules-grid"
              dimensions={dimensions}
              overlay={
                <PathOverlay
                  dimensions={dimensions}
                  lines={overlayLines}
                  {...(overlaySelected && {
                    selected: overlaySelected,
                    traceKey: overlaySelected
                      .map(([reel, row]) => `${reel}${row}`)
                      .join("-"),
                    connectSelected: selectedCandidate
                      ? selectedCandidate.lineId !== null
                      : true,
                  })}
                />
              }
              cell={(reel, row, index) => {
                if (layout && !isActive(layout, [reel, row]))
                  return (
                    <span
                      key={index}
                      className="studio-inactive-cell"
                      role="img"
                      aria-label={`Inactive reel ${reel + 1}, row ${row + 1}`}
                    />
                  );
                const currentId = activeColumns[reel]?.[row] ?? "";
                const symbol = symbols.get(currentId);
                const paying = highlighted.some((positions) =>
                  positions.some(
                    ([column, position]) => column === reel && position === row,
                  ),
                );
                return (
                  <button
                    key={index}
                    type="button"
                    aria-label={`Reel ${reel + 1}, row ${row + 1}, ${symbol?.name ?? "empty"}${paying ? ", paying" : ""}`}
                    data-paying={paying}
                    data-rejected={
                      paying &&
                      (selectedCandidate?.disposition ??
                        selectedLine?.disposition ??
                        "accepted") !== "accepted"
                    }
                    onClick={() => {
                      emitTourEvent({ type: "win-rules:interact" });
                      if (currentId === brush) return;
                      views.columns.set(
                        activeColumns.map((column, colIndex) =>
                          colIndex === reel
                            ? column.map((id, rowIndex) =>
                                rowIndex === row ? brush : id,
                              )
                            : column,
                        ),
                      );
                    }}
                  >
                    {symbol && <SymbolGlyph symbol={symbol} />}
                  </button>
                );
              }}
            />
            <div className="studio-path-heading studio-path-paint-row">
              <div
                className="studio-preview-actions studio-path-brush"
                role="group"
                aria-label="Paint symbol"
              >
                <small className="studio-game-desktop">Paint</small>
                {palette.map((symbol) => (
                  <button
                    key={symbol.id}
                    type="button"
                    className={
                      brush === symbol.id
                        ? buttonClassName({ wrap: true })
                        : undefined
                    }
                    aria-label={`Paint ${symbol.name}`}
                    title={symbol.name}
                    aria-pressed={brush === symbol.id}
                    onClick={() => views.brush.set(symbol.id)}
                  >
                    <SymbolGlyph symbol={symbol} />
                  </button>
                ))}
              </div>
              <Button
                type="button"
                variant="secondary"
                className="studio-win-reset-grid"
                aria-label="Reset grid"
                onClick={() => {
                  views.columns.set(
                    buildSampleColumns(dimensions, palette, layout),
                  );
                  views.trace.set(undefined);
                }}
              >
                <span aria-hidden="true">↻</span>
                <span className="studio-game-desktop">Reset grid</span>
              </Button>
            </div>
            <p className="studio-path-tip">
              Choose a symbol, then select a position. This grid may never
              occur, and doesn't count toward seed quotas.
            </p>
            {evaluating && (
              <span className="studio-preview-sr-only" role="status">
                Evaluating grid…
              </span>
            )}
            {current && "error" in current && (
              <div>
                <p role="alert" className="studio-path-warning">
                  Could not evaluate this grid. Your rules are unchanged.
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  onClick={() => {
                    setEvaluation(undefined);
                    setAttempt((value) => value + 1);
                  }}
                >
                  Try again
                </Button>
              </div>
            )}
          </div>
        </Panel>
        {applyError && (
          <p role="alert" className="studio-path-warning">
            {applyError.field
              ? "Check the highlighted fields before applying win rules."
              : applyError.message}
          </p>
        )}
        <Panel>
          <header className="studio-game-panel-heading">
            <h2 className="ui-heading">Rules</h2>
            <small>
              {settings.rules.length}{" "}
              {settings.rules.length === 1 ? "rule" : "rules"}
            </small>
            <span className="studio-game-spacer" />
            {!resolved.isChild &&
              isDefaultDimensions(dimensions) &&
              value.winRules &&
              !value.freeSpins &&
              !value.holdSpin &&
              !value.gridEffects && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={draftPending}
                  onClick={() => {
                    if (
                      draft.pending.get() ||
                      draft.mode.get() !== linesMode.id
                    )
                      return;
                    draft.edit("Restore classic line wins", (current) => ({
                      ...current,
                      winRules: undefined,
                    }));
                  }}
                >
                  Restore classic line wins
                </Button>
              )}
            <Button
              type="button"
              variant="secondary"
              disabled={modeLocked || settings.rules.length >= 8}
              onClick={() => {
                const rule = addWinRule(settings, value);
                if (!rule) return;
                changeSettings({
                  ...settings,
                  rules: [...settings.rules, rule],
                });
                views.selectedRuleId.set(rule.id);
                views.trace.set(undefined);
                openPane("rule");
              }}
            >
              <span aria-hidden="true">+</span> Add rule
            </Button>
          </header>
          <div
            className="studio-path-ruleset"
            role="group"
            aria-label="Win rules"
            data-tour="win-rules-cards"
          >
            {settings.rules.map((rule) => {
              const glyph = ruleIconSymbol(rule, symbols, palette);
              const amt = ruleAmount(rule);
              const selected = activeRule?.id === rule.id;
              return (
                <button
                  key={rule.id}
                  type="button"
                  className="studio-path-rule"
                  aria-pressed={selected}
                  onClick={() => {
                    views.selectedRuleId.set(rule.id);
                    views.trace.set(undefined);
                    emitTourEvent({ type: "win-rules:interact" });
                    openPane("rule");
                  }}
                >
                  {glyph && <SymbolGlyph symbol={glyph} />}
                  <span className="studio-path-rule-body">
                    <b>{ruleTitle(rule, symbols)}</b>
                    <small>{ruleSubtitle(rule, activeLineCount)}</small>
                  </span>
                  <span className="studio-path-rule-amt">
                    {amt !== undefined ? formatAmount(amt) : "—"}
                  </span>
                </button>
              );
            })}
          </div>
        </Panel>
        <Panel
          className="studio-win-settings"
          aria-label="Settings across rules"
        >
          <div className="studio-win-resolution">
            <label>
              Across rules
              <select
                aria-label="Award resolution"
                disabled={modeLocked}
                value={settings.between}
                onChange={(event) => {
                  const between = choice(
                    event.currentTarget.value,
                    betweenModes,
                  );
                  if (between !== settings.between)
                    changeSettings({ ...settings, between });
                }}
              >
                <option value="sum">Add all awards</option>
                <option value="highest">Highest only</option>
                <option value="priority">First paying rule by priority</option>
              </select>
            </label>
            <label>
              Stack multipliers
              <select
                disabled={modeLocked}
                value={settings.stack}
                onChange={(event) => {
                  const stack = choice(
                    event.currentTarget.value,
                    stackingModes,
                  );
                  if (stack !== settings.stack)
                    changeSettings({ ...settings, stack });
                }}
              >
                {stackingModes.map((stack) => (
                  <option key={stack} value={stack}>
                    {winRuleLabels[stack]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button
            type="button"
            className="studio-game-detail-row"
            onClick={() => openPane("symbols")}
          >
            <span>Symbol behavior</span>
            <b>
              {settings.wilds.length || settings.multipliers.length
                ? `${settings.wilds.length} wild · ${settings.multipliers.length} multiplier`
                : "No wilds or multipliers"}
            </b>
            <span aria-hidden="true">›</span>
          </button>
          <button
            type="button"
            className="studio-game-detail-row"
            onClick={() => openPane("grid")}
          >
            <span>Grid and layout</span>
            <b>
              {dimensions.reels}×{dimensions.rows} ·{" "}
              {draftActiveCellCount(value)} cells
            </b>
            <span aria-hidden="true">›</span>
          </button>
          <RulesCandidateBudget value={value} settings={settings} />
          <button
            type="button"
            className="studio-game-detail-row studio-game-phone"
            onClick={() => openPane("matches")}
          >
            <span>Matches</span>
            <b>{ruleWinners.length + winners.length} paid</b>
            <span aria-hidden="true">›</span>
          </button>
        </Panel>
      </section>
      <StageInspector title="Inspector">
        <div
          ref={inspectorRef}
          className="studio-path-inspector studio-win-inspector"
        >
          <InspectorTabs
            ariaLabel="Win rules inspector views"
            tabsId={tabsId}
            value={pane === "matches" ? "matches" : "rule"}
            onChange={(tab) =>
              setCurrentPane(tab === "matches" ? "matches" : settingsPane)
            }
            options={[
              { value: "rule", label: "Rule settings" },
              { value: "matches", label: "Matches" },
            ]}
          />
          <SegmentedPanel
            tabsId={tabsId}
            name="rule"
            active={pane !== "matches"}
          >
            {settingsPane === "grid" ? (
              <>
                <h2 className="ui-heading">Grid and layout</h2>
                <RulesGridSettings
                  draft={draft}
                  value={value}
                  resolved={resolved}
                  settings={settings}
                />
              </>
            ) : settingsPane === "symbols" ? (
              <fieldset disabled={modeLocked}>
                <h2 className="ui-heading">Symbol behavior</h2>
                <SymbolEffects
                  symbols={palette}
                  settings={settings}
                  change={changeSettings}
                  selected={selectedSymbol}
                  select={selectSymbol}
                />
              </fieldset>
            ) : settingsPane === "rule" ? (
              activeRule && (
                <>
                  <div className="studio-win-inspector-heading">
                    {(() => {
                      const glyph = ruleIconSymbol(
                        activeRule,
                        symbols,
                        palette,
                      );
                      return glyph && <SymbolGlyph symbol={glyph} />;
                    })()}
                    <div>
                      <h2 className="ui-heading">
                        {ruleTitle(activeRule, symbols)}
                      </h2>
                      <small>
                        {pendingRules &&
                        !editableWinRules(value.winRules, undefined).rules.some(
                          ({ id }) => id === activeRule.id,
                        )
                          ? "Not applied"
                          : "Enabled"}{" "}
                        · rule {settings.rules.indexOf(activeRule) + 1}
                      </small>
                    </div>
                  </div>
                  <p>{ruleDescription(activeRule, symbols)}</p>
                  <fieldset className="studio-win-editor" disabled={modeLocked}>
                    <RuleFields
                      key={activeRule.id}
                      rule={activeRule}
                      symbols={palette}
                      dimensions={dimensions}
                      layout={settings.layout}
                      allowTopologyRules={
                        !isDefaultDimensions(dimensions) ||
                        Boolean(
                          value.freeSpins ||
                          value.holdSpin ||
                          value.gridEffects,
                        )
                      }
                      change={(patch) => {
                        const updated = nextRule(settings, patch);
                        const enablesPayOnce = updated.rules.some(
                          (r) => r.kind === "ways" && r.payOnce === true,
                        );
                        changeSettings(
                          enablesPayOnce && updated.between !== "sum"
                            ? { ...updated, between: "sum" }
                            : updated,
                        );
                      }}
                      immediate={immediate}
                      onRemove={() =>
                        changeSettings({
                          ...settings,
                          rules: settings.rules.filter(
                            ({ id }) => id !== activeRule.id,
                          ),
                        })
                      }
                      canRemove={settings.rules.length > 1}
                      committed={committedRule}
                      recoveryActions={recoveryActions}
                      pending={pendingRules !== undefined}
                    >
                      <div className="studio-win-result">
                        <span>On the test grid</span>
                        <b>
                          {activeRuleAward !== undefined
                            ? formatAmount(activeRuleAward)
                            : "—"}
                        </b>
                        <p>{ruleSummary(activeRule)}</p>
                      </div>
                      {activeRule.kind === "line" && (
                        <button
                          type="button"
                          className="studio-game-detail-row"
                          disabled={pendingRules !== undefined}
                          onClick={() => {
                            closeInspector();
                            editLines();
                          }}
                        >
                          <span>Active lines</span>
                          <b>{activeLineCount}</b>
                          <span aria-hidden="true">›</span>
                        </button>
                      )}
                      {(activeRule.kind === "line" ||
                        activeRule.kind === "ways") && (
                        <button
                          type="button"
                          className="studio-game-detail-row"
                          disabled={pendingRules !== undefined}
                          onClick={() => {
                            closeInspector();
                            openPaytable();
                          }}
                        >
                          <span>Awards</span>
                          <b>Paytable</b>
                          <span aria-hidden="true">›</span>
                        </button>
                      )}
                    </RuleFields>
                  </fieldset>
                  {ruleError && (
                    <p role="alert" className="studio-path-warning">
                      {ruleError}
                    </p>
                  )}
                </>
              )
            ) : null}
          </SegmentedPanel>
          <SegmentedPanel
            tabsId={tabsId}
            name="matches"
            active={pane === "matches"}
          >
            <section
              className="studio-scenario-trace"
              aria-label="Evaluation trace"
            >
              <h2 className="ui-heading">Matches on the test grid</h2>
              <p>Select one to show only its path.</p>
              {trace.length === 0 && !candidates?.length && (
                <p>No matches on this grid.</p>
              )}
              {candidates?.map((candidate) => (
                <div key={candidate.id}>
                  <button
                    type="button"
                    aria-pressed={selectedTrace === candidate.id}
                    onClick={() => {
                      views.trace.set(
                        selectedTrace === candidate.id
                          ? undefined
                          : candidate.id,
                      );
                      if (phone) closeInspector();
                    }}
                  >
                    {lineNames.get(candidate.lineId ?? "") ??
                      ruleTitles.get(candidate.ruleId) ??
                      "Rule"}{" "}
                    ·{" "}
                    {symbols.get(candidate.symbolId)?.name ??
                      candidate.symbolId}{" "}
                    · {candidate.positions.length} positions ·{" "}
                    {formatAmount(candidate.amount)} ·{" "}
                    {dispositionLabel[candidate.disposition]}
                  </button>
                  {candidate.bonuses.length > 0 && (
                    <small>
                      {formatAmount(candidate.base)} at{" "}
                      {candidate.multiplier.toString()}× · bonuses{" "}
                      {candidate.bonuses
                        .map(
                          ({ position: [reel, row], factor }) =>
                            `${factor}× at reel ${reel + 1}, row ${row + 1}`,
                        )
                        .join(" · ")}
                    </small>
                  )}
                </div>
              ))}
              {trace.map((line) => (
                <div key={line.lineId}>
                  {line.matches.length === 0 ? (
                    <p>
                      {lineNames.get(line.lineId)} · {line.matchedPrefix}{" "}
                      matching · No qualifying award
                    </p>
                  ) : (
                    line.matches.map((match, index) => {
                      const key = `line:${line.lineId}:${index}`;
                      return (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={selectedTrace === key}
                          onClick={() => {
                            views.trace.set(
                              selectedTrace === key ? undefined : key,
                            );
                            if (phone) closeInspector();
                          }}
                        >
                          {lineNames.get(line.lineId)} ·{" "}
                          {symbols.get(match.symbolId)?.name ?? match.symbolId}{" "}
                          × {match.count} · {formatAmount(match.amount)} ·{" "}
                          {match.disposition === "accepted"
                            ? "Paid"
                            : match.disposition === "stable-tie"
                              ? "Shorter tied match"
                              : "Lower award"}
                        </button>
                      );
                    })
                  )}
                </div>
              ))}
            </section>
          </SegmentedPanel>
        </div>
      </StageInspector>
    </>
  );
}
