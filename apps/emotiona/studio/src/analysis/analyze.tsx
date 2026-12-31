import { SelectField } from "@slotbench/ui/field";
import { Chip } from "@slotbench/ui/chip";
import { Button } from "@slotbench/ui/button";
import { panelClassName } from "@slotbench/ui/panel";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { readRunDraft, type RunDraftIdentity } from "../runs/draft-identity";
import { useRunDraftStatus } from "../runs/draft-notice";
import { formatRunLabels } from "../runs/run-label";
import {
  useGenerationSelection,
  verifyGenerationSelection,
  type SavedGenerationRun,
} from "../runs/selection";
import { changeSectionAutomatically } from "../model/automatic-section";
import { useStudioValue } from "../model/draft";
import { StageInspector } from "../stage-kit/inspector-slot";
import { analyzeView } from "../model/analyze-view";
import type { LinesDraft } from "../model/lines-draft";
import type { EditorProps, StageAction, StageActions } from "../model/registry";
import { generationMessage } from "../runs/client";
import { StrokeIcon } from "../stage-kit/icons";
import { useTourHost } from "../stage-kit/signals";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { CompareRuns, type CompareRunsInspectorState } from "./compare-runs";
import type { Analysis } from "./evidence";
import {
  ParameterSweep,
  type ParameterSweepInspectorState,
} from "./parameter-sweep";
import { readAnalysisRun } from "./read-run";
import { RoundCounterAnalysisPanel } from "../runs/round-counter-panel";
import { AnalysisReport } from "./view";
import { analyzeActionState } from "../model/analyze-actions";
import "./experiments.css";
import "./sample-views.css";

function RunPicker({ disabled = false }: { disabled?: boolean }) {
  const selection = useGenerationSelection();
  const label = useId();
  const [issue, setIssue] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function select(id: string) {
    const run = selection?.saved.find((item) => item.id === id);
    if (!selection || !run || run.id === selection.current?.id) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setIssue("");
    setPending(true);
    try {
      const report = await verifyGenerationSelection(
        run,
        selection.owner,
        controller.signal,
      );
      if (!controller.signal.aborted) selection.select(run, report);
    } catch (error) {
      if (!controller.signal.aborted) setIssue(generationMessage(error));
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  if (!selection) return null;
  const { current, saved } = selection;
  const options =
    current && !saved.some(({ id }) => id === current.id)
      ? [current, ...saved]
      : saved;
  const labels = formatRunLabels(
    options.map((run) => ({
      id: run.id,
      createdAt: run.createdAt,
      seedBudget: run.seedBudget,
      retained: run.retained,
    })),
  );
  return (
    <div className="analyze-run-field">
      <label htmlFor={label}>Run</label>
      <SelectField
        id={label}
        value={current?.id ?? ""}
        disabled={
          disabled || selection.settled === false || pending || !options.length
        }
        onChange={(event) => void select(event.currentTarget.value)}
      >
        {!current && (
          <option value="" disabled>
            {options.length ? "Choose a run" : "None selected"}
          </option>
        )}
        {options.map(({ id }) => (
          <option key={id} value={id}>
            {labels.get(id) ?? id.slice(0, 8)}
          </option>
        ))}
      </SelectField>
      {issue && <span role="alert">{issue}</span>}
    </div>
  );
}

function MatchChip({
  matches,
  message,
  phone = false,
}: {
  matches: boolean;
  message: string;
  phone?: boolean;
}) {
  return matches ? (
    <Chip variant="good" role="status" title={message}>
      <StrokeIcon>
        <path d="m5 12 4.5 4.5L19 7.5" />
      </StrokeIcon>
      {phone ? "Matches plan" : "Matches current plan"}
    </Chip>
  ) : null;
}

function SelectedAnalysis({
  run,
  owner,
  draft,
  empty,
  shellSections,
  available,
  openStage,
}: {
  run: SavedGenerationRun | null;
  owner: string;
  draft: EditorProps<LinesDraft>["draft"];
  empty: ReactNode;
  shellSections?: boolean | undefined;
  available: EditorProps<LinesDraft>["available"];
  openStage: EditorProps<LinesDraft>["openStage"];
}) {
  const selection = useGenerationSelection();
  const revision = useStudioValue(draft.revision);
  const phone = usePhoneLayout();
  const draftPending = useStudioValue(draft.pending);
  const view = useStudioValue(analyzeView(draft));
  const [compareInspection, setCompareInspection] = useState(0);
  const [compareState, setCompareState] =
    useState<CompareRunsInspectorState | null>(null);
  const [sweepState, setSweepState] =
    useState<ParameterSweepInspectorState | null>(null);
  const handleCompareState = useCallback(
    (next: CompareRunsInspectorState | null) => {
      setCompareState(next);
    },
    [],
  );
  const handleSweepState = useCallback((next: ParameterSweepInspectorState) => {
    setSweepState(next);
  }, []);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    run: SavedGenerationRun;
    attempt: number;
    data:
      | { analysis: Analysis; frozen: RunDraftIdentity | null }
      | { issue: string };
  }>();
  // The same evidence under a new run object, such as one that gains its
  // history details, keeps the results on screen while they are read again.
  const state =
    loaded &&
    loaded.run.id === run?.id &&
    loaded.run.inputDigest === run.inputDigest &&
    loaded.run.resultDigest === run.resultDigest &&
    loaded.attempt === attempt
      ? loaded.data
      : null;
  useEffect(() => {
    if (!run) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readAnalysisRun(run, owner, signal)
      .then(({ analysis, input }) => {
        if (!signal.aborted) {
          setLoaded({
            run,
            attempt,
            data: { analysis, frozen: readRunDraft(input.data) },
          });
        }
      })
      .catch((error: unknown) => {
        if (!signal.aborted) {
          setLoaded({
            run,
            attempt,
            data: {
              issue:
                error instanceof Error
                  ? error.message
                  : "Could not load the selected generation evidence.",
            },
          });
        }
      });
    return () => controller.abort();
  }, [run, owner, attempt]);
  const waiting =
    run &&
    (state && "issue" in state ? (
      <div className="studio-preview-card">
        <p role="alert">{state.issue}</p>
        <Button
          type="button"
          variant="secondary"
          wrap
          onClick={() => setAttempt((value) => value + 1)}
        >
          Retry analysis
        </Button>
      </div>
    ) : (
      <p role="status">Loading generation evidence…</p>
    ));
  const current = state && "analysis" in state ? state : null;
  const status = useRunDraftStatus(draft, current?.frozen ?? null);
  const matches = status.matches && view === "Overview";
  const canReview = Boolean(current && available.includes("export"));
  const review = useMemo<StageAction | undefined>(
    () =>
      canReview
        ? {
            label: "Review for export",
            onClick: () => openStage("export"),
            icon: (
              <StrokeIcon>
                <path d="M5 12h14m-6-6 6 6-6 6" />
              </StrokeIcon>
            ),
          }
        : undefined,
    [canReview, openStage],
  );
  const fallback = useMemo<StageActions | undefined>(
    () =>
      review
        ? {
            primary: review,
            accessory: ({ phone, disabled }) =>
              phone ? null : (
                <div className="analyze-run-field">
                  <MatchChip matches={matches} message={status.message} />
                  <RunPicker disabled={disabled} />
                </div>
              ),
          }
        : undefined,
    [review, matches, status.message],
  );
  useLayoutEffect(() => {
    const actions = analyzeActionState(draft);
    actions.set({ ...actions.get(), activeView: view, fallback });
    return () => {
      const current = actions.get();
      if (current.fallback === fallback && current.activeView === view) {
        actions.set({ ...current, activeView: undefined, fallback: undefined });
      }
    };
  }, [draft, fallback, view]);
  const picker =
    (phone || !review) && selection ? (
      <>
        <RunPicker disabled={draftPending} />
        <MatchChip matches={matches} message={status.message} phone={phone} />
      </>
    ) : null;
  const phoneResults =
    phone && current && (view === "Overview" || view === "Distribution");
  const openGenerate = available.includes("generate")
    ? () => openStage("generate")
    : undefined;
  return (
    <>
      {revision.value.gridEffects?.roundCounter && (
        <RoundCounterAnalysisPanel draft={revision.value} />
      )}
      {!phoneResults && picker && (
        <div className="analyze-run-field">{picker}</div>
      )}
      {view === "Parameter Sweep" && !run && selection?.settled !== false && (
        <div
          className={panelClassName({ className: "sweep-locked-description" })}
        >
          <p role="status">
            <strong>Generate or select a result first</strong> to unlock
            analysis of saved runs. You can sweep a parameter or open Compare
            runs now.
          </p>
          {openGenerate && (
            <Button type="button" variant="secondary" onClick={openGenerate}>
              Open Generate
            </Button>
          )}
        </div>
      )}
      {current && !status.matches && (
        <p className="studio-preview-card" role="status">
          {status.message}
          {status.changed &&
            " Review and replay use the frozen run. Generate again to use the current draft."}
        </p>
      )}
      <AnalysisReport
        {...(run &&
          current && {
            analysis: current.analysis,
            runId: run.id,
            selection: { owner, run },
          })}
        draft={revision.value}
        report={selection?.report}
        phoneControls={phoneResults ? picker : undefined}
        studioDraft={draft}
        compareState={compareState}
        compareInspection={compareInspection}
        sweepState={sweepState}
        empty={run ? waiting : empty}
        review={review}
        {...(shellSections ? { shellSections } : {})}
        experiments={{
          compare: (
            <CompareRuns
              baseline={run}
              draft={shellSections ? draft : undefined}
              review={review}
              onOpenGenerate={openGenerate}
              onInspectorStateChange={handleCompareState}
              onInspectDifferences={() =>
                setCompareInspection((value) => value + 1)
              }
            />
          ),
          sweep: (
            <ParameterSweep
              owner={owner}
              draft={draft}
              onInspectorStateChange={handleSweepState}
              inspectorSettings={shellSections ?? false}
            />
          ),
        }}
      />
    </>
  );
}

export function Analyze({
  available,
  openStage,
  draft,
  shellSections,
}: EditorProps<LinesDraft>) {
  const selection = useGenerationSelection();
  const tourHost = useTourHost();
  const run = selection?.current ?? null;
  const settled = selection?.settled ?? true;
  const runKey = selection
    ? run
      ? `${selection.owner}/${run.id}/${run.inputDigest}/${run.resultDigest}`
      : selection.owner
    : null;
  const previousRunKey = useRef<string | null>(settled ? runKey : null);
  useLayoutEffect(() => {
    if (!settled) return;
    if (
      !tourHost?.active &&
      previousRunKey.current !== null &&
      runKey !== null &&
      previousRunKey.current !== runKey
    ) {
      changeSectionAutomatically(() =>
        analyzeView(draft).set(run ? "Overview" : "Parameter Sweep"),
      );
    }
    previousRunKey.current = runKey;
  }, [draft, run, runKey, settled, tourHost?.active]);
  const empty = (
    <section className="studio-preview-card">
      <h2>Choose a generation result</h2>
      <p>
        Open a saved result in Generate to inspect its complete rounds and
        weighted returns.
      </p>
      {available.includes("generate") && (
        <Button type="button" wrap onClick={() => openStage("generate")}>
          Open Generate
        </Button>
      )}
    </section>
  );
  if (!selection) {
    const draftVal = draft.revision.get().value;
    return (
      <>
        {draftVal.gridEffects?.roundCounter && (
          <RoundCounterAnalysisPanel draft={draftVal} />
        )}
        {empty}
        <StageInspector width="narrow" title="Range inspector">
          <p className="analysis-inspector-empty">
            Choose a generation result to inspect its payout ranges and session
            replays.
          </p>
        </StageInspector>
      </>
    );
  }
  return (
    <>
      <SelectedAnalysis
        key={runKey ?? selection.owner}
        owner={selection.owner}
        run={run}
        draft={draft}
        empty={empty}
        available={available}
        openStage={openStage}
        {...(shellSections ? { shellSections } : {})}
      />
    </>
  );
}
