import { Button } from "@slotbench/ui/button";
import { SelectField } from "@slotbench/ui/field";
import { panelClassName } from "@slotbench/ui/panel";
import { Chip } from "@slotbench/ui/chip";
import { Toggle } from "@slotbench/ui/toggle";
import { Segmented as SegmentedRadioGroup } from "@slotbench/ui/segmented";
import { useState, type CSSProperties } from "react";
import { isActive } from "../round-contract/topology";
import { signal, useStudioValue } from "../model/draft";
import { StageInspector, useStageInspector } from "../stage-kit/inspector-slot";
import {
  activeLines,
  draftDimensions,
  maxComposedLines,
} from "../model/lines-draft";
import type { DraftLine, LinesDraft } from "../model/lines-draft";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { classicWinRules } from "../round-contract/win-rules";
import { ModeInheritanceBar } from "../stage-kit/mode-inheritance-bar";
import {
  editModeSection,
  effectiveModeId,
  linesMode,
  modeEditLabel,
  resolveModeDraft,
} from "../model/mode-overrides";
import type { ResolvedModeDraft } from "../model/mode-overrides";
import { PathBoard, PathOverlay, pathPositions } from "./path-board";
import {
  generatePaths,
  maxLineSetCount,
  mirrorPath,
  newPathId,
  pathCoverage,
  pathPreset,
  possiblePathCount,
  unusedPath,
} from "../model/path-set";
import { reelViewing, wrap } from "../model/reel-viewing";
import type { EditorProps } from "../model/registry";
import { emitTourEvent } from "../stage-kit/signals";
import { showDraftEditToast } from "../stage-kit/draft-edit-toast";
import { SymbolGlyph } from "../stage-kit/symbol-glyph";

type Draft = EditorProps<LinesDraft>["draft"];
const lenses = ["Selected", "All", "Coverage"] as const;
type Lens = (typeof lenses)[number];

function createPathView() {
  return { selected: signal("valley"), lens: signal<Lens>("Selected") };
}

const views = new WeakMap<Draft, ReturnType<typeof createPathView>>();

function pathView(draft: Draft) {
  const existing = views.get(draft);
  if (existing) return existing;
  const view = createPathView();
  views.set(draft, view);
  return view;
}

function sameRows(a: readonly number[], b: readonly number[]) {
  return a.length === b.length && a.every((row, reel) => row === b[reel]);
}

function replacePaths(
  draft: Draft,
  modeId: string,
  label: string,
  lines: readonly DraftLine[],
) {
  draft.edit(
    modeEditLabel(draft.revision.get().value, modeId, label),
    (value) => {
      const previous = resolveModeDraft(value, modeId).draft.lines;
      const same =
        previous.length === lines.length &&
        previous.every((line, index) => {
          const next = lines[index];
          return (
            next &&
            line.id === next.id &&
            (line.enabled !== false) === (next.enabled !== false) &&
            sameRows(line.rows, next.rows)
          );
        });
      return same
        ? value
        : editModeSection(value, modeId, "lines", (modeDraft) => ({
            ...modeDraft,
            lines,
          }));
    },
  );
}

function heatStyle(count: number, max: number) {
  return {
    backgroundColor: `color-mix(in srgb, var(--color-secondary) ${4 + (30 * count) / Math.max(1, max)}%, transparent)`,
  };
}

function LineSetSettings({
  draft,
  resolved,
}: {
  draft: Draft;
  resolved: ResolvedModeDraft;
}) {
  const value = resolved.draft;
  const readOnly = resolved.isChild && resolved.inherited.lines;
  const dimensions = draftDimensions(value);
  const layout = value.winRules?.layout;
  const maxGeneratable = maxLineSetCount(dimensions, layout);
  const [count, setCount] = useState(() =>
    String(Math.min(20, Math.max(1, maxGeneratable))),
  );
  const [generateError, setGenerateError] = useState("");
  const requested = Number(count);
  const validCount =
    Number.isInteger(requested) &&
    requested >= 1 &&
    requested <= maxGeneratable;
  const coverage = pathCoverage(value.lines, dimensions);
  const activeCoverage = layout
    ? coverage.filter((_, index) =>
        isActive(layout, [
          index % dimensions.reels,
          Math.floor(index / dimensions.reels),
        ]),
      )
    : coverage;
  const min = activeCoverage.length > 0 ? Math.min(...activeCoverage) : 0;
  const max = activeCoverage.length > 0 ? Math.max(...activeCoverage) : 0;
  return (
    <div className="studio-path-inspector studio-line-set">
      <h2>Line coverage</h2>
      <p>Enabled lines through each position</p>
      <div
        className="studio-path-heat"
        style={{ "--grid-reels": dimensions.reels } as CSSProperties}
        role="group"
        aria-label="Enabled line coverage"
      >
        {coverage.map((number, index) => {
          const reel = index % dimensions.reels;
          const row = Math.floor(index / dimensions.reels);
          const inactive =
            layout !== undefined && !isActive(layout, [reel, row]);
          return (
            <span
              key={index}
              className={inactive ? "studio-path-heat-inactive" : undefined}
              style={inactive ? undefined : heatStyle(number, max)}
              aria-label={`Reel ${reel + 1}, row ${row + 1}: ${inactive ? "inactive" : number}`}
            >
              {inactive ? "—" : number}
            </span>
          );
        })}
      </div>
      <div className="studio-path-row">
        <small>Min {min}</small>
        <small>Max {max}</small>
      </div>
      <div className="studio-preview-line">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (readOnly || !validCount || draft.pending.get()) return;
            const before = draft.revision.get();
            try {
              replacePaths(
                draft,
                resolved.modeId,
                "Generate distinct lines",
                generatePaths(requested, dimensions, layout),
              );
              setGenerateError("");
              showDraftEditToast(
                draft,
                before,
                `Generated ${requested} ${requested === 1 ? "line" : "lines"}`,
              );
            } catch (error) {
              setGenerateError(
                error instanceof Error
                  ? error.message
                  : "Could not generate the requested lines.",
              );
            }
          }}
        >
          <h3 className="ui-eyebrow">Generate a set</h3>
          <label>
            Unique lines
            <input
              type="number"
              min={1}
              max={maxGeneratable}
              step={1}
              required
              disabled={readOnly}
              aria-invalid={!validCount}
              value={count}
              onChange={(event) => {
                setCount(event.currentTarget.value);
                setGenerateError("");
              }}
            />
          </label>
          <Button
            type="submit"
            variant="secondary"
            wrap
            className="studio-preview-full"
            disabled={readOnly || !validCount}
          >
            Generate lines
          </Button>
          {!validCount && (
            <p className="studio-path-warning">
              Enter a whole number from 1 to {maxGeneratable}.
            </p>
          )}
          {generateError && (
            <p role="alert" className="studio-path-warning">
              {generateError}
            </p>
          )}
          <p>
            {readOnly
              ? `Inherited from Base game. Override ${resolved.modeLabel} paylines to edit.`
              : "Replaces this set. Favors even coverage and shorter steps. Undo restores the previous set."}
          </p>
        </form>
      </div>
    </div>
  );
}

export function Paylines({
  draft,
  testRules,
}: {
  draft: Draft;
  testRules: () => void;
}) {
  const { value: rootValue } = useStudioValue(draft.revision);
  const storedMode = useStudioValue(draft.mode);
  const resolved = resolveModeDraft(
    rootValue,
    effectiveModeId(rootValue, storedMode),
  );
  const value = resolved.draft;
  const readOnly = resolved.isChild && resolved.inherited.lines;
  const dimensions = draftDimensions(value);
  const layout = value.winRules?.layout;
  const centerRow = Math.floor((dimensions.rows - 1) / 2);
  const totalPossible = possiblePathCount(dimensions, layout);
  const centers = useStudioValue(reelViewing(draft).centers);
  const independent = value.source === "independent";
  const view = pathView(draft);
  const selectedId = useStudioValue(view.selected);
  const lens = useStudioValue(view.lens);
  const [error, setError] = useState("");
  const pending = useStudioValue(draft.pending);
  const [setSheet, setSetSheet] = useState(false);
  const phone = usePhoneLayout();
  const { openInspector, stageId } = useStageInspector();
  const selected =
    value.lines.find((line) => line.id === selectedId) ?? value.lines[0];
  const enabled = activeLines(value.lines);
  const coverage = pathCoverage(value.lines, dimensions);
  const max = Math.max(0, ...coverage);
  const availablePath = unusedPath(value.lines, dimensions, layout);
  const canAdd = !readOnly && value.lines.length < maxComposedLines;
  const selectedIndex = selected ? value.lines.indexOf(selected) + 1 : 0;
  const matching =
    selected &&
    enabled.find(
      (line) => line.id !== selected.id && sameRows(line.rows, selected.rows),
    );
  const duplicateIds = new Set(
    value.lines
      .filter((line) =>
        enabled.some(
          (other) => other.id !== line.id && sameRows(other.rows, line.rows),
        ),
      )
      .map((line) => line.id),
  );
  const hasEnabledDuplicates = enabled.some((line) =>
    duplicateIds.has(line.id),
  );

  function change(label: string, lines: readonly DraftLine[]) {
    if (readOnly || draft.pending.get()) return false;
    try {
      replacePaths(draft, resolved.modeId, label, lines);
      setError("");
      return true;
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Could not change the paths.",
      );
      return false;
    }
  }

  function update(line: DraftLine, label: string) {
    change(
      label,
      value.lines.map((item) => (item.id === line.id ? line : item)),
    );
  }

  function toggle(line: DraftLine) {
    const enabled = line.enabled === false;
    update({ ...line, enabled }, enabled ? "Enable line" : "Disable line");
    emitTourEvent({ type: "paylines:overlay" });
  }

  function add(rows: readonly number[], copy = false) {
    const id = newPathId(value.lines);
    if (
      change(copy ? "Duplicate line" : "Add line", [
        ...value.lines,
        { id, rows, enabled: !copy },
      ])
    )
      view.selected.set(id);
  }

  function removeSelected() {
    if (!selected) return;
    change(
      "Remove line",
      value.lines.filter((line) => line !== selected),
    );
  }

  function lineBoard(boardLens: Lens, sheet = false) {
    return (
      <PathBoard
        label={sheet ? "Edit selected payline positions" : "Payline positions"}
        {...(!sheet && { tourTarget: "paylines-board" })}
        dimensions={dimensions}
        overlay={
          boardLens !== "Coverage" && (
            <PathOverlay
              dimensions={dimensions}
              lines={
                boardLens === "All"
                  ? enabled
                      .filter((line) => line !== selected)
                      .map(({ rows }) => pathPositions(rows))
                  : []
              }
              {...(selected && {
                selected: pathPositions(selected.rows),
                traceKey: `${selected.id}:${selected.rows.join("")}`,
              })}
            />
          )
        }
        cell={(reel, row, index) => {
          if (layout && !isActive(layout, [reel, row])) {
            return (
              <span
                key={index}
                className="studio-inactive-cell"
                role="img"
                aria-label={`Inactive reel ${reel + 1}, row ${row + 1}`}
              />
            );
          }
          const strip = independent ? undefined : value.strips[reel];
          const id =
            strip?.[wrap((centers[reel] ?? 1) + row - centerRow, strip.length)];
          const symbol = value.symbols.find((symbol) => symbol.id === id);
          const count = coverage[index] ?? 0;
          const onPath = selected?.rows[reel] === row;
          return (
            <button
              key={index}
              type="button"
              disabled={readOnly || !selected}
              aria-pressed={onPath}
              data-muted={
                !onPath && boardLens !== "Coverage" ? "true" : undefined
              }
              aria-label={`Reel ${reel + 1}, row ${row + 1}${boardLens === "Coverage" ? `, ${count} enabled paths` : ""}`}
              style={
                boardLens === "Coverage" ? heatStyle(count, max) : undefined
              }
              onClick={() => {
                if (readOnly || !selected || selected.rows[reel] === row)
                  return;
                update(
                  {
                    ...selected,
                    rows: selected.rows.map((previous, index) =>
                      index === reel ? row : previous,
                    ),
                  },
                  "Move line position",
                );
              }}
            >
              {boardLens === "Coverage" ? (
                <span className="studio-path-heatval">{count}</span>
              ) : symbol ? (
                <SymbolGlyph symbol={symbol} />
              ) : null}
            </button>
          );
        }}
      />
    );
  }

  const loadPreset = (
    <SelectField
      aria-label="Load preset"
      disabled={readOnly}
      value=""
      onChange={(event) => {
        const count = Number(event.currentTarget.value);
        if (count === 5 || count === 10 || count === 20) {
          const before = draft.revision.get();
          if (
            change(
              `Load ${count}-line preset`,
              pathPreset(count, dimensions, layout),
            )
          ) {
            showDraftEditToast(draft, before, `Loaded ${count}-line preset`);
          }
        }
      }}
    >
      <option value="" disabled>
        Load preset
      </option>
      {[5, 10, 20].map((count) => (
        <option
          key={count}
          value={count}
          disabled={count > 5 && totalPossible < count}
        >
          {count} lines
        </option>
      ))}
    </SelectField>
  );
  const addLine = (inInspector = false) => (
    <Button
      type="button"
      variant="secondary"
      data-tour={inInspector ? undefined : "paylines-add-line"}
      disabled={!canAdd || !availablePath}
      onClick={() => {
        if (availablePath) add(availablePath);
      }}
    >
      <span aria-hidden="true">+</span> Add line
    </Button>
  );
  const test = (
    <button
      type="button"
      className={
        stageId
          ? "studio-game-detail-row studio-game-phone"
          : "button button-secondary"
      }
      onClick={testRules}
    >
      Test in Win rules <span aria-hidden="true">›</span>
    </button>
  );
  const description = `${enabled.length} of ${value.lines.length} on · ${totalPossible.toLocaleString("en-US")} possible`;
  const duplicate = matching ? value.lines.indexOf(matching) + 1 : undefined;
  const noLines = value.lines.length === 0;
  const payRules = (value.winRules ?? classicWinRules).rules;
  const pays = (
    <section className="studio-path-payment">
      <h2 className="ui-heading">How this game pays</h2>
      <p>Ways, clusters and scatters use the grid directly.</p>
      {payRules.map((rule) => {
        const symbol = value.symbols.find(({ id }) => id === rule.symbols[0]);
        return (
          <button
            type="button"
            key={rule.id}
            className="studio-game-detail-row"
            onClick={testRules}
          >
            {symbol && <SymbolGlyph symbol={symbol} />}
            <b>
              {symbol?.name ? `${symbol.name} ` : ""}
              {rule.kind === "line" ? "Line wins" : rule.kind}
            </b>
            <span className="studio-game-spacer" />
            <span aria-hidden="true">›</span>
          </button>
        );
      })}
    </section>
  );
  const changeSet = (
    <Button
      type="button"
      variant="secondary"
      onClick={() => {
        setSetSheet(true);
        openInspector();
      }}
    >
      Change set
    </Button>
  );
  const moveError = error && (
    <p className="studio-path-warning" role="alert">
      {error}
    </p>
  );

  return (
    <section
      className="studio-game-section studio-paths studio-paylines"
      data-tour="paylines-editor"
      aria-label="Payline editor"
    >
      <ModeInheritanceBar
        draft={draft}
        resolved={resolved}
        section="lines"
        onTransition={() => setError("")}
      />
      {phone && !noLines && (
        <div className="studio-paylines-change-set">{changeSet}</div>
      )}
      {selected ? (
        <>
          <div className={panelClassName()}>
            <header className="studio-game-panel-heading studio-paylines-board-heading">
              <h2 className="ui-heading">Line {selectedIndex}</h2>
              <Chip>{selected.enabled === false ? "Off" : "On"}</Chip>
              <span className="studio-game-spacer" />
              <SegmentedRadioGroup
                className="studio-paylines-overlay"
                ariaLabel="Path overlay"
                data-tour="paylines-overlay-controls"
                value={lens}
                options={lenses.map((name) => ({
                  value: name,
                  label: name,
                  attributes: {
                    "data-tour":
                      name === "All"
                        ? "paylines-overlay-toggle"
                        : name === "Coverage"
                          ? "paylines-coverage-toggle"
                          : undefined,
                  },
                }))}
                onChange={(name) => {
                  view.lens.set(name);
                  emitTourEvent({ type: "paylines:overlay" });
                }}
              />
            </header>
            <div className="studio-game-panel-body">
              {lineBoard(lens)}
              <p className="studio-path-tip">
                {lens === "Coverage"
                  ? `Counts include enabled lines. Select a position to move line ${selectedIndex}.`
                  : "Select a position on each reel to redraw the path."}
                {independent && " Each position draws an independent cell."}
              </p>
              {(!phone || !setSheet) && moveError}
              {hasEnabledDuplicates && (
                <p className="studio-path-warning">
                  Some enabled lines share the same path.
                </p>
              )}
            </div>
          </div>
          <div
            className={panelClassName({ className: "studio-paylines-list" })}
          >
            <header className="studio-game-panel-heading">
              <h3 className="ui-heading">
                {resolved.modeId === linesMode.id
                  ? "Base lines"
                  : `${resolved.modeLabel} lines`}
              </h3>
              <small>{description}</small>
              <span className="studio-game-spacer" />
              {!phone && loadPreset}
              {addLine()}
            </header>
            <div
              className="studio-payline-list-header studio-game-desktop"
              aria-hidden="true"
            >
              <span>Line</span>
              <span>Path</span>
              <span>Row on each reel</span>
              <span>Status</span>
            </div>
            <div
              className="studio-path-list"
              role="group"
              aria-label="Base lines"
            >
              {value.lines.map((line, index) => {
                const off = line.enabled === false;
                const duplicateOf = duplicateIds.has(line.id)
                  ? value.lines.findIndex(
                      (other) =>
                        other.id !== line.id &&
                        other.enabled !== false &&
                        sameRows(other.rows, line.rows),
                    ) + 1
                  : 0;
                const sameId = `payline-same-${line.id}`;
                const blocked = off && duplicateOf > 0;
                return (
                  <div
                    className="studio-payline-row"
                    key={line.id}
                    data-selected={line === selected || undefined}
                  >
                    <button
                      type="button"
                      className="studio-payline-select"
                      aria-pressed={line === selected}
                      data-disabled={off}
                      data-duplicate={duplicateOf > 0 || undefined}
                      aria-label={`Line ${index + 1} ${off ? "disabled" : "enabled"}`}
                      onClick={() => {
                        view.selected.set(line.id);
                        setSetSheet(false);
                        setError("");
                        emitTourEvent({ type: "paylines:overlay" });
                        openInspector();
                      }}
                    >
                      <b>Line {index + 1}</b>
                      <PathOverlay
                        dimensions={dimensions}
                        lines={[]}
                        selected={pathPositions(line.rows)}
                        mini
                      />
                      <span className="studio-game-desktop">
                        {line.rows.map((row) => row + 1).join(" · ")}
                      </span>
                      <span>
                        {duplicateOf > 0 && (
                          <small className="studio-game-desktop" id={sameId}>
                            Same as line {duplicateOf}{" "}
                          </small>
                        )}
                        {phone && (off ? "Off" : "On")}
                      </span>
                    </button>
                    {!phone && (
                      <span className="studio-payline-status">
                        <Toggle
                          aria-label={`Line ${index + 1}`}
                          checked={!off}
                          aria-describedby={blocked ? sameId : undefined}
                          disabled={readOnly || pending || blocked}
                          onClick={() => toggle(line)}
                        />
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
            {(phone || !stageId) && test}
          </div>
        </>
      ) : (
        <div className={panelClassName({ className: "studio-paylines-empty" })}>
          <h2 className="ui-heading">This game has no paylines</h2>
          <p>
            {payRules.some(({ kind }) => kind === "ways")
              ? `It pays matching symbols on consecutive reels, in ${totalPossible.toLocaleString("en-US")} ways.`
              : "The win rules pay using positions on the grid."}{" "}
            Add lines only if a win rule needs them.
          </p>
          <div className="studio-preview-actions">
            {addLine()}
            {phone ? changeSet : loadPreset}
          </div>
          {moveError}
        </div>
      )}
      {phone && noLines && (
        <div
          className={panelClassName({ className: "studio-game-panel-body" })}
        >
          {pays}
        </div>
      )}
      <StageInspector title="Inspector">
        <div className="studio-path-inspector studio-paylines-inspector">
          {phone && setSheet ? (
            <>
              <h2 className="ui-heading">Change the set</h2>
              <p>{description}</p>
              {loadPreset}
              <LineSetSettings draft={draft} resolved={resolved} />
              {moveError}
            </>
          ) : (
            <>
              {selected ? (
                <>
                  <div className="studio-path-row">
                    <div className="studio-payline-icon">
                      <PathOverlay
                        dimensions={dimensions}
                        lines={[]}
                        selected={pathPositions(selected.rows)}
                        mini
                      />
                    </div>
                    <div className="studio-game-spacer">
                      <h2 className="ui-heading">Line {selectedIndex}</h2>
                      <p>
                        {selected.enabled === false ? "Off" : "On"} ·{" "}
                        {resolved.modeLabel}
                      </p>
                    </div>
                  </div>
                  {phone && lineBoard("Selected", true)}
                  {phone && (
                    <p>Select a position on each reel to redraw the path.</p>
                  )}
                  <label className="studio-line-toggle">
                    On
                    <Toggle
                      aria-label="On"
                      checked={selected.enabled !== false}
                      disabled={
                        readOnly ||
                        pending ||
                        (duplicate !== undefined && selected.enabled === false)
                      }
                      onClick={() => toggle(selected)}
                    />
                  </label>
                  {duplicate !== undefined && (
                    <p className="studio-path-warning">
                      Same path as enabled line {duplicate}. Change this path
                      before enabling it.
                    </p>
                  )}
                  {!phone && (
                    <div className="studio-payline-positions">
                      {selected.rows.map((row, index) => (
                        <span key={index}>
                          R{index + 1}
                          <b>{row + 1}</b>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="studio-preview-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!canAdd}
                      onClick={() => add(selected.rows, true)}
                    >
                      Duplicate
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={readOnly}
                      onClick={() => {
                        const rows = mirrorPath(
                          selected.rows,
                          dimensions,
                          layout,
                        );
                        if (!sameRows(rows, selected.rows))
                          update({ ...selected, rows }, "Mirror line");
                      }}
                    >
                      Mirror
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      disabled={readOnly || value.lines.length <= 1}
                      onClick={removeSelected}
                    >
                      Remove
                    </Button>
                  </div>
                  {phone && moveError}
                </>
              ) : (
                <>
                  {pays}
                  {phone && (
                    <div className="studio-preview-actions">
                      {addLine(true)}
                      {loadPreset}
                    </div>
                  )}
                </>
              )}
              {(!phone || !selected) && (
                <LineSetSettings draft={draft} resolved={resolved} />
              )}
            </>
          )}
        </div>
      </StageInspector>
    </section>
  );
}
