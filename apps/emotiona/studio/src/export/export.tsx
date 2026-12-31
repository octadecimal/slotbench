import { fieldClassName } from "@slotbench/ui/field";
import { Button, IconButton, buttonClassName } from "@slotbench/ui/button";
import { panelClassName } from "@slotbench/ui/panel";
import { InspectorTabs } from "../stage-kit/inspector-tabs";
import { TabPanel as SegmentedPanel } from "@slotbench/ui/tabs";
import { Skeleton } from "@slotbench/ui/skeleton";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  GenerationEvidenceError,
  GenerationOwnerError,
  GenerationRequestError,
  generationMessage,
  readGenerationInput,
} from "../runs/client";
import { readRunDraft, type RunDraftIdentity } from "../runs/draft-identity";
import { useRunComparison } from "../runs/draft-notice";
import { useLinkedRuns } from "../runs/draft-runs";
import { formatRunLabel, formatRunLabels } from "../runs/run-label";
import { useGenerationSelection } from "../runs/selection";
import type { SavedGenerationRun } from "../runs/selection";
import { changeSectionAutomatically } from "../model/automatic-section";
import { useStudioValue } from "../model/draft";
import { exportChrome, exportView, exportViews } from "../model/export-view";
import type { ExportView } from "../model/export-view";
import { StageInspector, useStageInspector } from "../stage-kit/inspector-slot";
import type { LinesDraft } from "../model/lines-draft";
import type { EditorProps } from "../model/registry";
import {
  activeWagerMode,
  formatWagerModeBadge,
  formatWagerMultiple,
} from "../model/wager-modes";
import { useTourHost } from "../stage-kit/signals";
import { PlaytestIcon, StageIcon, StrokeIcon } from "../stage-kit/icons";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { downloadPackage, reviewRun } from "./client";
import type { PackageKind, Readiness, Supplements } from "./client";
import { SendResult } from "./send-result";
import { MismatchFact, ReadinessChecks, runChecks } from "./readiness";
import { exportVerdict, type ExportFlow } from "./verdict";
import {
  EventInspector,
  openingEventIndex,
  RoundReplay,
  useExportRound,
} from "./round";
import {
  PackageFileInspector,
  PackageFiles,
  PackageStatus,
  packageFiles,
} from "./package";
import { ParSheetWorkspace } from "./par-sheet-view";
import { RoundCounterAnalysisPanel } from "../runs/round-counter-panel";
import "./export.css";
import "./readiness.css";

const exportTabTourIds: Readonly<Record<ExportView, string>> = {
  Readiness: "export-tab-readiness",
  Package: "export-tab-package",
  "PAR sheet": "export-tab-par-sheet",
  "Round replay": "export-tab-replay",
};

const views = exportViews;
const kinds = [
  { id: "verified", label: "Verified" },
  { id: "development", label: "Development" },
] as const;
const supplementOptions = [
  { id: "mathReport", label: "Math report" },
  { id: "replayEvidence", label: "Replay evidence" },
  { id: "visualKit", label: "Visual kit" },
] as const;

function artworkFileCount(count: number) {
  return `${count} artwork ${count === 1 ? "file" : "files"}`;
}

function visualKitHint(review: Readiness) {
  if (!review.visualKitAvailable)
    return "Not available. This run is not linked to a saved game with a theme or artwork.";
  return review.visualKitAssetCount
    ? `Theme, symbol styles and ${artworkFileCount(review.visualKitAssetCount)}.`
    : "Theme and symbol styles. This game has no uploaded artwork.";
}

type GenerationSelection = NonNullable<
  ReturnType<typeof useGenerationSelection>
>;

function OfflineVerifierLink() {
  return (
    <a
      href="/verify"
      target="_blank"
      rel="noopener noreferrer"
      className={buttonClassName({ variant: "secondary", wrap: true })}
    >
      Open Offline Verifier
    </a>
  );
}

function RunSelector({
  selection,
  run,
  disabled,
  readiness = false,
}: {
  selection: GenerationSelection | null;
  run: SavedGenerationRun | null | undefined;
  disabled?: boolean | undefined;
  readiness?: boolean;
}) {
  return (
    <select
      aria-label="Generation run"
      disabled={disabled}
      className={
        readiness
          ? fieldClassName("studio-export-readiness-picker")
          : "studio-export-select"
      }
      data-empty={!run || undefined}
      value={run?.id ?? ""}
      onChange={(event) => {
        const id = event.currentTarget.value;
        selection?.select(
          selection.saved.find((saved) => saved.id === id) ?? null,
        );
      }}
    >
      <option value="">Select a retained run</option>
      {(() => {
        const labels = formatRunLabels(
          (selection?.saved ?? []).map((saved) => ({
            ...saved,
            source: "Run",
          })),
        );
        return selection?.saved.map(({ id }) => (
          <option key={id} value={id}>
            {labels.get(id) ?? `Run ${id.slice(0, 8)}`}
          </option>
        ));
      })()}
    </select>
  );
}

export function Export({
  draft,
  stage,
  openStage,
  openPlaytest,
  gameTitle,
  shellSections,
  draftSave,
  draftBlocker,
}: EditorProps<LinesDraft>) {
  const selection = useGenerationSelection();
  const tourHost = useTourHost();
  const viewSignal = exportView(draft);
  const run = selection?.current;
  const settled = selection?.settled ?? true;
  const runKey =
    selection && run
      ? `${selection.owner}/${run.id}/${run.inputDigest}/${run.resultDigest}`
      : null;
  const previousRunKey = useRef<string | null>(runKey);
  useLayoutEffect(() => {
    if (tourHost?.active) {
      previousRunKey.current = runKey;
      return;
    }
    if (
      viewSignal.get() !== "PAR sheet" &&
      ((runKey === null && settled) ||
        (previousRunKey.current !== null && previousRunKey.current !== runKey))
    )
      changeSectionAutomatically(() => viewSignal.set("Readiness"));
    previousRunKey.current = runKey;
  }, [viewSignal, runKey, settled, tourHost?.active]);
  if (stage !== "export") return null;
  if (selection && run) {
    return (
      <div className="studio-export-flow" data-run>
        <ReviewRun
          key={runKey ?? run.id}
          run={run}
          owner={selection.owner}
          draft={draft}
          selection={selection}
          openStage={openStage}
          draftSave={draftSave}
          draftBlocker={draftBlocker}
          {...(openPlaytest ? { openPlaytest } : {})}
          {...(gameTitle !== undefined ? { gameTitle } : {})}
          {...(shellSections ? { shellSections } : {})}
        />
      </div>
    );
  }
  return (
    <DraftExport
      draft={draft}
      selection={selection}
      run={run}
      openStage={openStage}
      {...(openPlaytest ? { openPlaytest } : {})}
      {...(gameTitle !== undefined ? { gameTitle } : {})}
      {...(shellSections ? { shellSections } : {})}
    />
  );
}

function DraftExport({
  draft,
  selection,
  run,
  openStage,
  openPlaytest,
  gameTitle,
  shellSections,
}: {
  draft: EditorProps<LinesDraft>["draft"];
  selection: GenerationSelection | null;
  run: SavedGenerationRun | null | undefined;
  openStage: EditorProps<LinesDraft>["openStage"];
  openPlaytest?: EditorProps<LinesDraft>["openPlaytest"];
  gameTitle?: string;
  shellSections?: boolean | undefined;
}) {
  const viewSignal = exportView(draft);
  const view = useStudioValue(viewSignal);
  const revision = useStudioValue(draft.revision);
  const activeWager = activeWagerMode(revision.value);
  const effectiveDraftView = view === "PAR sheet" ? "PAR sheet" : "Readiness";
  return (
    <div className="studio-export-flow">
      {revision.value.gridEffects?.roundCounter && (
        <RoundCounterAnalysisPanel draft={revision.value} showPackageDownload />
      )}
      {!(shellSections && effectiveDraftView === "PAR sheet") && (
        <div className="studio-export-top">
          <div className="studio-export-meta">
            <strong>Export</strong>
            {activeWager && (
              <small className="studio-export-digests">
                {formatWagerMultiple(activeWager.cost)} {activeWager.label}
              </small>
            )}
          </div>
          <div className="studio-preview-actions">
            {openPlaytest && (
              <Button
                type="button"
                variant="secondary"
                wrap
                onClick={() => openPlaytest({ fromStage: "export" })}
              >
                ▶ Playtest
              </Button>
            )}
            <OfflineVerifierLink />
            <RunSelector selection={selection} run={run} />
          </div>
        </div>
      )}
      {shellSections && effectiveDraftView === "PAR sheet" && (
        <div className="studio-export-readiness-run studio-export-section-run studio-export-phone-only">
          <RunSelector selection={selection} run={run} readiness />
        </div>
      )}
      {!shellSections && (
        <nav aria-label="Export views">
          {views.map((name) => {
            const runOnly = name === "Package" || name === "Round replay";
            return (
              <button
                key={name}
                type="button"
                data-tour={exportTabTourIds[name]}
                aria-pressed={effectiveDraftView === name}
                disabled={runOnly}
                onClick={() => viewSignal.set(name)}
              >
                {name}
              </button>
            );
          })}
        </nav>
      )}
      {effectiveDraftView === "PAR sheet" ? (
        <ParSheetWorkspace
          source={{
            kind: "draft",
            draft,
            ...(gameTitle !== undefined ? { gameTitle } : {}),
          }}
          openStage={openStage}
          {...(shellSections && { chromeDraft: draft })}
          desktopAccessory={({ disabled }) => (
            <RunSelector
              selection={selection}
              run={run}
              disabled={disabled}
              readiness
            />
          )}
        />
      ) : (
        <>
          <section className="studio-preview-card">
            <h2>Readiness</h2>
            <p className="studio-export-muted">
              Select a retained Generation run to review its export evidence.
            </p>
            <div>
              <Button type="button" wrap onClick={() => openStage("generate")}>
                Go to Generate
              </Button>
            </div>
          </section>
          <StageInspector title="Export settings">
            <div className="studio-export-inspector">
              <p className="studio-export-hint">
                Select a retained Generation run to configure package settings
                and download an archive.
              </p>
            </div>
          </StageInspector>
        </>
      )}
    </div>
  );
}

function ReviewRun({
  draft,
  run,
  owner,
  selection,
  openStage,
  openPlaytest,
  gameTitle,
  shellSections,
  draftSave,
  draftBlocker,
}: {
  draft: EditorProps<LinesDraft>["draft"];
  run: SavedGenerationRun;
  owner: string;
  selection: GenerationSelection;
  openStage: EditorProps<LinesDraft>["openStage"];
  openPlaytest?: EditorProps<LinesDraft>["openPlaytest"];
  gameTitle?: string;
  shellSections?: boolean | undefined;
  draftSave: EditorProps<LinesDraft>["draftSave"];
  draftBlocker: EditorProps<LinesDraft>["draftBlocker"];
}) {
  const [state, setState] = useState<
    { data: Readiness } | { error: string } | null
  >(null);
  const [attempt, setAttempt] = useState(0);
  const [input, setInput] = useState<RunDraftIdentity | null>();
  // The visual kit becomes available once this run has its game.
  const linkedRuns = useLinkedRuns();

  useEffect(() => {
    const controller = new AbortController();
    void readGenerationInput(run.id, controller.signal)
      .then((artifact) =>
        artifact.digest === run.inputDigest
          ? readRunDraft(artifact.data)
          : null,
      )
      .catch(() => null)
      .then((identity) => {
        if (!controller.signal.aborted) setInput(identity);
      });
    void reviewRun(run, owner, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState((previous) =>
            previous && "data" in previous
              ? previous
              : { error: generationMessage(error) },
          );
      },
    );
    return () => controller.abort();
  }, [run, owner, attempt, linkedRuns]);

  const invalidate = useCallback((error: string) => setState({ error }), []);

  if (state && "data" in state) {
    return (
      <RunEvidence
        review={state.data}
        run={run}
        owner={owner}
        draft={draft}
        input={input}
        selection={selection}
        openStage={openStage}
        draftSave={draftSave}
        draftBlocker={draftBlocker}
        {...(openPlaytest ? { openPlaytest } : {})}
        {...(gameTitle !== undefined ? { gameTitle } : {})}
        {...(shellSections ? { shellSections } : {})}
        invalidate={invalidate}
      />
    );
  }

  return (
    <>
      <div className="studio-export-top">
        <strong>{formatRunLabel({ ...run, source: "Run" })}</strong>
        <div className="studio-preview-actions">
          {openPlaytest && (
            <Button
              type="button"
              variant="secondary"
              wrap
              data-tour="export-playtest-run"
              onClick={() => openPlaytest({ fromStage: "export" })}
            >
              ▶ Playtest run
            </Button>
          )}
          <OfflineVerifierLink />
          <RunSelector selection={selection} run={run} />
        </div>
      </div>
      <section className="studio-preview-card">
        <h2>Readiness</h2>
        {state ? (
          <>
            <p role="alert">
              <strong>Export blocked.</strong> {state.error}
            </p>
            <div>
              <Button
                type="button"
                variant="secondary"
                wrap
                onClick={() => {
                  setState(null);
                  setAttempt(attempt + 1);
                }}
              >
                Recheck run
              </Button>
            </div>
          </>
        ) : (
          <Skeleton label="Checking frozen run evidence…" rows={3} />
        )}
      </section>
      <StageInspector title="Export settings">
        <div className="studio-export-inspector">
          {state ? (
            <div className="studio-export-note warn">
              Verification failure blocks export. Recheck or rebuild this run
              before packaging.
            </div>
          ) : (
            <p className="studio-export-hint">
              Waiting for frozen run evidence.
            </p>
          )}
        </div>
      </StageInspector>
    </>
  );
}

function RunEvidence({
  review,
  run,
  owner,
  draft,
  input,
  selection,
  openStage,
  openPlaytest,
  gameTitle,
  shellSections,
  draftSave,
  draftBlocker,
  invalidate,
}: {
  review: Readiness;
  run: SavedGenerationRun;
  owner: string;
  draft: EditorProps<LinesDraft>["draft"];
  input: RunDraftIdentity | null | undefined;
  selection: GenerationSelection;
  openStage: EditorProps<LinesDraft>["openStage"];
  openPlaytest?: EditorProps<LinesDraft>["openPlaytest"];
  gameTitle?: string;
  shellSections?: boolean | undefined;
  draftSave: EditorProps<LinesDraft>["draftSave"];
  draftBlocker: EditorProps<LinesDraft>["draftBlocker"];
  invalidate: (message: string) => void;
}) {
  const { openInspector, closeInspector } = useStageInspector();
  const tourHost = useTourHost();
  const viewSignal = exportView(draft);
  const view = useStudioValue(viewSignal);
  const setView = (next: ExportView) => {
    if (next === "Package") setInspectorTab("File");
    if (next === "Round replay") setInspectorTab("Event");
    viewSignal.set(next);
  };
  const [kind, setKind] = useState<PackageKind>(
    review.blocked.verified === null ? "verified" : "development",
  );
  const [options, setOptions] = useState<Supplements>({
    mathReport: true,
    replayEvidence: true,
    visualKit: false,
  });
  const [selectedFile, setSelectedFile] = useState("manifest.json");
  const tabsId = useId();
  const [inspectorTab, setInspectorTab] = useState<
    "File" | "Package" | "Event"
  >("File");
  const [selectedOrdinal, setSelectedOrdinal] = useState<number | undefined>(
    () => {
      if (tourHost?.active) {
        const highest = review.rounds.reduce<
          Readiness["rounds"][number] | undefined
        >(
          (best, item) =>
            !best || BigInt(item.payout) > BigInt(best.payout) ? item : best,
          undefined,
        );
        if (highest && highest.payout !== "0") return highest.ordinal;
      }
      return (
        review.rounds.find(({ payout }) => payout !== "0")?.ordinal ??
        review.rounds[0]?.ordinal
      );
    },
  );
  // Null until an event is chosen: the round then shows its opening one.
  const [chosenEvent, setEventIndex] = useState<number | null>(null);
  const [replayAttempt, setReplayAttempt] = useState(0);
  const [flow, setFlow] = useState<ExportFlow>("idle");
  const [verified, setVerified] = useState(false);
  const pending = flow === "saving" || flow === "checking";
  const request = useRef<{
    controller: AbortController;
    visualKit: boolean;
  } | null>(null);
  useLayoutEffect(
    () => () => {
      const cancelled = request.current;
      if (!cancelled) return;
      // Activity hides this view and preserves its state during Playtest.
      request.current = null;
      cancelled.controller.abort();
      setFlow("idle");
    },
    [],
  );
  useLayoutEffect(() => {
    if (review.visualKitAvailable) return;
    const cancelled = request.current;
    if (!cancelled?.visualKit) return;
    request.current = null;
    cancelled.controller.abort();
    setVerified(false);
    setFlow("idle");
  }, [review.visualKitAvailable]);

  const selectedRound = review.rounds.find(
    (item) => item.ordinal === selectedOrdinal,
  );
  const replayState = useExportRound(
    run,
    owner,
    review,
    view === "Round replay" ? selectedRound : undefined,
    replayAttempt,
  );
  const eventIndex =
    chosenEvent ??
    (replayState && "replay" in replayState
      ? openingEventIndex(replayState.replay.events)
      : 0);

  const { value } = useStudioValue(draft.revision);
  // An edit clears what the last press reported.
  const reported = useRef(value);
  useEffect(() => {
    if (reported.current === value) return;
    reported.current = value;
    setFlow((current) =>
      current === "saving" || current === "checking" ? current : "idle",
    );
  }, [value]);

  // Once the draft is saved, by any route, a failed save is over.
  if (flow === "save-failed" && !draftSave) setFlow("idle");

  // A visual kit choice does not survive a recheck that says it is unavailable.
  if (options.visualKit && !review.visualKitAvailable) {
    setOptions((current) =>
      current.visualKit ? { ...current, visualKit: false } : current,
    );
    setVerified(false);
    if (!pending) setFlow("idle");
  }
  const effectiveOptions: Supplements =
    options.visualKit && !review.visualKitAvailable
      ? { ...options, visualKit: false }
      : options;

  const comparison = useRunComparison(
    value,
    input === undefined
      ? undefined
      : {
          mathHash: review.mathHash,
          payoutPlan:
            input?.mathHash === review.mathHash ? input.payoutPlan : null,
        },
  );
  const verdict = exportVerdict({
    checks: runChecks(review),
    match:
      comparison.match === "changed"
        ? comparison.change === "math"
          ? "version"
          : "plan"
        : comparison.match,
    kind,
    blocked: review.blocked[kind] !== null,
    blocker: draftBlocker,
    unsaved: draftSave ? (draftSave.neverSaved ? "never" : "edits") : undefined,
    flow,
  });
  const { action, mismatch } = verdict;

  const download = async () => {
    if (request.current || draft.pending.get() || review.blocked[kind] !== null)
      return;
    // The run, package type and options are the ones chosen at this press.
    const controller = new AbortController();
    const activeRequest = {
      controller,
      visualKit: effectiveOptions.visualKit,
    };
    request.current = activeRequest;
    setVerified(false);
    if (viewSignal.get() === "Package") setInspectorTab("Package");
    // Set once the check starts, so a later edit is not reported as saved.
    let checked: typeof value | undefined;
    let wasClean = false;
    // Undo, autosave and redo return to the checked revision but leave it dirty.
    const edited = () =>
      draft.pending.get() ||
      draft.revision.get().value !== checked ||
      (wasClean && draft.dirty.get());
    try {
      if (draftSave) {
        setFlow("saving");
        const outcome = await draftSave.save().catch(() => "failed" as const);
        if (controller.signal.aborted) return;
        if (outcome !== "saved") {
          setFlow(outcome === "failed" ? "save-failed" : "idle");
          return;
        }
        // An edit or undo during the save leaves the draft unsaved again.
        if (draft.dirty.get() || draft.pending.get()) {
          setFlow("idle");
          return;
        }
      }
      checked = draft.revision.get().value;
      wasClean = !draft.dirty.get();
      setFlow("checking");
      await downloadPackage(
        run,
        owner,
        kind,
        effectiveOptions,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setVerified(true);
      setFlow(edited() ? "idle" : "done");
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        error instanceof GenerationEvidenceError ||
        error instanceof GenerationOwnerError ||
        (error instanceof GenerationRequestError &&
          [401, 403, 404, 409, 422].includes(error.status))
      )
        invalidate(generationMessage(error));
      else setFlow(edited() ? "idle" : "check-failed");
    } finally {
      if (request.current === activeRequest) request.current = null;
    }
  };
  // The shell keeps the action it was given, so it reads the latest handler.
  const press = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    press.current = () => {
      if (action.intent === "blocker") draftBlocker?.open();
      else if (action.intent === "generate") openStage("generate");
      else void download();
    };
  });
  const runPrimary = useCallback(() => press.current(), []);

  const readiness = view === "Readiness";
  const phone = usePhoneLayout();
  const actionLabel = action.label;
  const actionIntent = action.intent;
  const reasonText = action.reason?.text;
  const reasonTone = action.reason?.tone;
  const math = review.mathHash.slice(0, 8);
  const plan = review.planHash.slice(0, 8);
  const showDownload = view !== "PAR sheet";
  useLayoutEffect(() => {
    if (!shellSections || !showDownload) return;
    const chrome = exportChrome(draft);
    const reason = reasonText && (
      <span
        id="export-action-reason"
        className="ui-label studio-export-action-reason"
        data-tone={reasonTone}
      >
        {reasonText}
      </span>
    );
    chrome.set({
      subtitle: `${!readiness && review.wagerMode ? `${formatWagerModeBadge(review.wagerMode)} · ` : ""}Math ${math} · payout plan ${plan}`,
      actions: {
        primary: {
          label: actionLabel,
          ...(actionIntent === "download" && {
            icon: (
              <StageIcon
                stage="export"
                className="studio-export-download-icon"
              />
            ),
          }),
          onClick: runPrimary,
          disabled: actionIntent === "busy",
          whilePending: actionIntent === "blocker",
          ...(reasonText && { describedBy: "export-action-reason" }),
        },
        accessory: ({ phone, disabled }) =>
          phone ? (
            <>
              {reason}
              <IconButton
                type="button"
                variant="secondary"
                label="Package settings"
                disabled={disabled}
                onClick={() => {
                  setInspectorTab("Package");
                  openInspector();
                }}
              >
                <StrokeIcon>
                  <path d="M4 7h16M4 12h16M4 17h10" />
                </StrokeIcon>
              </IconButton>
            </>
          ) : (
            <>
              <RunSelector
                run={run}
                selection={selection}
                disabled={disabled}
                readiness
              />
              {reason}
            </>
          ),
        running: actionIntent === "busy",
      },
    });
    return () => chrome.set(undefined);
  }, [
    actionIntent,
    actionLabel,
    draft,
    math,
    openInspector,
    plan,
    readiness,
    reasonText,
    reasonTone,
    review.wagerMode,
    run,
    runPrimary,
    showDownload,
    selection,
    shellSections,
  ]);

  function changeKind(next: PackageKind) {
    setKind(next);
    setVerified(false);
    setFlow("idle");
  }

  function changeOptions(next: Supplements) {
    setOptions(next);
    setVerified(false);
    setFlow("idle");
  }

  const files =
    view === "Package" ? packageFiles(run, review, kind, effectiveOptions) : [];
  const file = files.find(({ name }) => name === selectedFile) ?? files[0];
  const activeInspectorTab =
    inspectorTab === "Package"
      ? "Package"
      : view === "Package"
        ? "File"
        : "Event";

  const packageOptions = (
    <ReadinessPackage
      review={review}
      kind={kind}
      options={effectiveOptions}
      pending={pending}
      onKindChange={changeKind}
      onOptionsChange={changeOptions}
      showContents={readiness}
      onPlaytest={
        openPlaytest ? () => openPlaytest({ fromStage: "export" }) : undefined
      }
    />
  );

  function openSampleReplay() {
    const first = review.rounds[0];
    if (first) setSelectedOrdinal(first.ordinal);
    setEventIndex(null);
    setView("Round replay");
    if (phone) closeInspector();
  }

  return (
    <>
      {!readiness && (!shellSections || phone) && (
        <div className="studio-export-readiness-run studio-export-section-run">
          <RunSelector
            selection={selection}
            run={run}
            disabled={pending}
            readiness
          />
          <span className="ui-label">
            {review.wagerMode && (
              <>{formatWagerModeBadge(review.wagerMode)} · </>
            )}
            Math <code>{math}</code>
          </span>
          {!shellSections && showDownload && (
            <Button
              type="button"
              variant="primary"
              disabled={actionIntent === "busy"}
              onClick={runPrimary}
            >
              {actionLabel}
            </Button>
          )}
        </div>
      )}
      {!shellSections && (
        <nav aria-label="Export views">
          {views.map((name) => (
            <button
              key={name}
              type="button"
              data-tour={exportTabTourIds[name]}
              aria-pressed={view === name}
              onClick={() => setView(name)}
            >
              {name}
            </button>
          ))}
        </nav>
      )}
      {readiness && (
        <div className="studio-export-readiness">
          {(!shellSections || phone) && (
            <div
              className="studio-export-readiness-run"
              data-shell={shellSections || undefined}
            >
              <RunSelector
                selection={selection}
                run={run}
                disabled={pending}
                readiness
              />
              <span className="ui-label">
                Math <code>{math}</code>
              </span>
              {!shellSections && (
                <Button
                  type="button"
                  variant="primary"
                  disabled={actionIntent === "busy"}
                  onClick={runPrimary}
                >
                  {actionLabel}
                </Button>
              )}
            </div>
          )}
          <ReadinessChecks
            review={review}
            verdict={verdict}
            integrity={verified ? "passed" : "skipped"}
            onInspectPackage={() => setView("Package")}
            onReviewMissing={() => openStage("generate")}
            onGenerate={
              actionIntent === "generate"
                ? undefined
                : () => openStage("generate")
            }
          />
          {review.blocked[kind] === null && <SendResult review={review} />}
        </div>
      )}
      {!readiness && mismatch && comparison.match !== "checking" && (
        <div
          className={panelClassName({ className: "studio-export-mismatch" })}
          role="status"
        >
          <MismatchFact
            mismatch={mismatch}
            onGenerate={
              actionIntent === "generate"
                ? undefined
                : () => openStage("generate")
            }
          />
        </div>
      )}
      {view === "Package" && (
        <>
          <PackageStatus
            review={review}
            kind={kind}
            pending={flow === "checking"}
            save={verdict.save}
            onReadiness={() => setView("Readiness")}
            onGenerate={() => openStage("generate")}
          />
          <PackageFiles
            key={run.id}
            run={run}
            owner={owner}
            review={review}
            files={files}
            file={file}
            onSelect={(name) => {
              setSelectedFile(name);
              setInspectorTab("File");
              openInspector();
            }}
            onReplay={openSampleReplay}
          />
        </>
      )}
      {view === "PAR sheet" && (
        <ParSheetWorkspace
          source={{
            kind: "run",
            run,
            owner,
            ...(gameTitle !== undefined ? { gameTitle } : {}),
          }}
          openStage={openStage}
          {...(shellSections && { chromeDraft: draft })}
          runSubtitle={`Math ${math} · payout plan ${plan}`}
          packageSettings={
            <ReadinessPackage
              review={review}
              kind={kind}
              options={effectiveOptions}
              pending={pending}
              onKindChange={changeKind}
              onOptionsChange={changeOptions}
              showContents={false}
              onPlaytest={
                openPlaytest
                  ? () => openPlaytest({ fromStage: "export" })
                  : undefined
              }
            />
          }
          desktopAccessory={({ disabled }) => (
            <RunSelector
              selection={selection}
              run={run}
              disabled={disabled}
              readiness
            />
          )}
        />
      )}
      {view === "Round replay" && (
        <RoundReplay
          review={review}
          draft={draft}
          ordinal={selectedOrdinal}
          onSelectOrdinal={(next) => {
            setSelectedOrdinal(next);
            setEventIndex(null);
          }}
          index={eventIndex}
          onSelectIndex={setEventIndex}
          onInspectEvent={(next) => {
            setEventIndex(next);
            setInspectorTab("Event");
            openInspector();
          }}
          onRetry={() => setReplayAttempt((attempt) => attempt + 1)}
          replayState={replayState}
        />
      )}
      {view === "Round replay" &&
        (verdict.save || review.blocked[kind] !== null) && (
          <PackageStatus
            review={review}
            kind={kind}
            pending={flow === "checking"}
            save={verdict.save}
            onReadiness={() => setView("Readiness")}
            onGenerate={() => openStage("generate")}
          />
        )}
      {view !== "PAR sheet" && (
        <StageInspector
          title={
            view === "Round replay" ? "Event inspector" : "Export settings"
          }
        >
          {readiness ? (
            packageOptions
          ) : (
            <>
              <InspectorTabs
                ariaLabel="Export inspector view"
                tabsId={tabsId}
                value={activeInspectorTab}
                onChange={setInspectorTab}
                options={[
                  {
                    value: view === "Package" ? "File" : "Event",
                    label: view === "Package" ? "File" : "Event",
                  },
                  { value: "Package", label: "Package" },
                ]}
              />
              {view === "Round replay" ? (
                <SegmentedPanel
                  tabsId={tabsId}
                  name="Event"
                  active={activeInspectorTab === "Event"}
                >
                  {activeInspectorTab === "Event" && (
                    <EventInspector
                      review={review}
                      runId={run.id}
                      replayState={replayState}
                      index={eventIndex}
                      ordinal={selectedOrdinal}
                      onViewPackage={() => {
                        setSelectedFile("events.ndjson");
                        setView("Package");
                      }}
                    />
                  )}
                </SegmentedPanel>
              ) : (
                <SegmentedPanel
                  tabsId={tabsId}
                  name="File"
                  active={activeInspectorTab === "File"}
                >
                  {" "}
                  <PackageFileInspector
                    file={file}
                    run={run}
                    owner={owner}
                    review={review}
                    onReplay={openSampleReplay}
                  />
                </SegmentedPanel>
              )}
              <SegmentedPanel
                tabsId={tabsId}
                name="Package"
                active={activeInspectorTab === "Package"}
              >
                {packageOptions}
              </SegmentedPanel>
            </>
          )}
        </StageInspector>
      )}
    </>
  );
}

function ReadinessPackage({
  review,
  kind,
  options,
  pending,
  onKindChange,
  onOptionsChange,
  onPlaytest,
  showContents,
}: {
  review: Readiness;
  kind: PackageKind;
  options: Supplements;
  pending: boolean;
  onKindChange: (kind: PackageKind) => void;
  onOptionsChange: (options: Supplements) => void;
  onPlaytest: (() => void) | undefined;
  showContents: boolean;
}) {
  const files = [
    ["Game definition", "Frozen"],
    ["Rounds and weights", review.rounds.length.toLocaleString()],
    ["Verification record", "Manifest"],
    ...supplementOptions
      .filter(
        ({ id }) =>
          options[id] && (id !== "visualKit" || review.visualKitAvailable),
      )
      .map(({ id, label }) => [
        label,
        id === "visualKit" && review.visualKitAssetCount
          ? artworkFileCount(review.visualKitAssetCount)
          : "JSON",
      ]),
  ];
  return (
    <div className="studio-export-readiness-package">
      <div>
        <h2 className="ui-heading">Package</h2>
        <p className="ui-label">
          <code>emotiona-rounds.tar</code>
        </p>
      </div>
      <div>
        <fieldset className="studio-export-package-type" disabled={pending}>
          <legend className="studio-preview-sr-only">Type</legend>
          <div className="studio-export-package-type-line">
            <span aria-hidden="true" className="ui-label">
              Type
            </span>
            <div className="ui-segments">
              {kinds.map(({ id, label }) => (
                <label
                  key={id}
                  className="studio-export-package-kind"
                  title={review.blocked[id] ?? undefined}
                >
                  <input
                    className="studio-export-package-input"
                    type="radio"
                    name="export-kind"
                    value={id}
                    checked={kind === id && review.blocked[id] === null}
                    disabled={review.blocked[id] !== null}
                    onChange={() => onKindChange(id)}
                  />
                  <span className={buttonClassName()}>{label}</span>
                </label>
              ))}
            </div>
          </div>
        </fieldset>
        {kind === "development" && review.blocked.development === null && (
          <p className="ui-label">
            Development only. The manifest discloses any distinct-seed
            shortfall.
          </p>
        )}
        {review.blocked[kind] && (
          <p className="ui-label">{review.blocked[kind]}</p>
        )}
        <fieldset
          className="studio-export-package-options"
          disabled={pending || review.blocked[kind] !== null}
        >
          <legend className="studio-preview-sr-only">Include</legend>
          {supplementOptions.map(({ id, label }) => {
            const unavailable =
              id === "visualKit" && !review.visualKitAvailable;
            const hint = id === "visualKit" ? visualKitHint(review) : undefined;
            return (
              <label
                key={id}
                className="studio-export-package-option"
                title={hint}
              >
                <input
                  className="studio-export-package-input"
                  type="checkbox"
                  aria-label={label}
                  checked={options[id] && !unavailable}
                  disabled={unavailable}
                  aria-describedby={
                    hint ? "export-readiness-visual-kit" : undefined
                  }
                  onChange={(event) =>
                    onOptionsChange({
                      ...options,
                      [id]: event.currentTarget.checked,
                    })
                  }
                />
                <span>{label}</span>
                <span
                  aria-hidden="true"
                  className="studio-export-package-toggle"
                />
                {hint && (
                  <small
                    id="export-readiness-visual-kit"
                    className={
                      showContents
                        ? "studio-preview-sr-only"
                        : "ui-label studio-export-option-detail"
                    }
                  >
                    {hint}
                  </small>
                )}
              </label>
            );
          })}
        </fieldset>
      </div>
      {showContents ? (
        <div className="studio-export-package-contents">
          <h3 className="ui-eyebrow">Contents</h3>
          <ul>
            {files.map(([name, detail]) => (
              <li key={name}>
                <StrokeIcon size={14}>
                  <path d="M7 3h7l4 4v14H7zM14 3v4h4" />
                </StrokeIcon>
                {name}
                <span className="ui-label">{detail}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="ui-label">
          Core files and check status are always included.
        </p>
      )}
      <div className="studio-export-readiness-links">
        {onPlaytest && (
          <Button
            type="button"
            variant="secondary"
            data-tour="export-playtest-run"
            onClick={onPlaytest}
          >
            <PlaytestIcon /> Playtest run
          </Button>
        )}
        <a
          className={buttonClassName()}
          href="/verify"
          aria-label="Open Offline Verifier"
          target="_blank"
          rel="noopener noreferrer"
        >
          Offline verifier{" "}
          <StrokeIcon size={14}>
            <path d="M14 5h5v5M19 5l-8 8M11 6H6v12h12v-5" />
          </StrokeIcon>
        </a>
      </div>
    </div>
  );
}
