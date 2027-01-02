import { Chip } from "@slotbench/ui/chip";
import { multiplier } from "../model/paytable-model";
import { Button, IconButton } from "@slotbench/ui/button";
import { Panel, PanelFooter, PanelHeader } from "@slotbench/ui/panel";
import { InspectorTabs } from "../stage-kit/inspector-tabs";
import { TabPanel as SegmentedPanel } from "@slotbench/ui/tabs";
import type { ReactNode } from "react";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { SavedGenerationRun } from "../runs/selection";
import { useStudioValue, type StudioDraft } from "../model/draft";
import { StageInspector, useStageInspector } from "../stage-kit/inspector-slot";
import type { LinesDraft } from "../model/lines-draft";
import type { Stage, StageActions } from "../model/registry";
import { exportChrome } from "../model/export-view";
import { StrokeIcon } from "../stage-kit/icons";
import { StatusIcon } from "@slotbench/ui/status";
import { useStudioSavedGameId } from "../stage-kit/saved-game-id";
import { formatWagerModeBadge } from "../model/wager-modes";
import { Skeleton } from "@slotbench/ui/skeleton";
import {
  PAR_SHEET_ABSENT,
  copyParSheetMarkdown,
  defaultParSheetOptions,
  downloadParSheetFile,
  fetchParSheet,
  formatParDecimal,
  formatParOneIn,
  formatParPercent,
  formatParShareDecimal,
  formatParShareMultiple,
  formatParWagerMultiple,
  parSheetMessage,
  printParSheetPdf,
  serializeDraftForParSheet,
  visualDraftForParSheet,
  type ParSheet,
  type ParSheetDistributionSummary,
  type ParSheetFormat,
  type ParSheetGridSelection,
  type ParSheetModeSpec,
  type ParSheetMultiplierConfig,
  type ParSheetNaturalDistribution,
  type ParSheetOptions,
  type ParSheetTarget,
} from "./par-sheet-client";
import { VisualKitPreview } from "./par-sheet-visual-preview";

const parSheetSections = [
  "Summary & Math",
  "Modes & Reels",
  "Paytable & Rules",
  "Contributions & Tail",
] as const;

const downloadFormats = [
  ["markdown", "Markdown", "md"],
  ["csv", "CSV", "csv"],
  ["html", "HTML", "html"],
] as const;

type ParSheetSection = (typeof parSheetSections)[number];
const phoneSectionLabels: Record<ParSheetSection, string> = {
  "Summary & Math": "Summary",
  "Modes & Reels": "Modes",
  "Paytable & Rules": "Paytable",
  "Contributions & Tail": "Tail",
};

type ParSheetChrome = {
  readonly chromeDraft?: StudioDraft<LinesDraft>;
  readonly runSubtitle?: string;
  readonly packageSettings?: ReactNode;
  readonly desktopAccessory?: NonNullable<StageActions["accessory"]>;
};

type ParSheetAction = "print" | "markdown" | "csv" | "html" | "copy-markdown";

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly sheet: ParSheet; readonly etag: string }
  | { readonly kind: "error"; readonly message: string };

export type ParSheetSource =
  | {
      readonly kind: "draft";
      readonly draft: StudioDraft<LinesDraft>;
      readonly gameTitle?: string;
    }
  | {
      readonly kind: "run";
      readonly run: SavedGenerationRun;
      readonly owner: string;
      readonly gameTitle?: string;
    };

function formatModeLabel(modeId: string, isBase: boolean): string {
  if (isBase && modeId === "base") return "Base Game";
  if (modeId === "free-spins") return "Free Spins";
  if (modeId === "hold-spin") return "Hold & Spin";
  return modeId
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatModePath(path: readonly string[]): string {
  return path.join(" → ");
}

function formatSelection(select: ParSheetGridSelection): string {
  switch (select.kind) {
    case "all":
      return "All cells";
    case "random":
      return "Random";
    case "symbol":
      return `Symbol: ${select.id}`;
    case "position":
      return `(${select.column}, ${select.row})`;
  }
}

function formatMultiplierConfig(config: ParSheetMultiplierConfig): string {
  const parts = [`${config.initial}× start`];
  if (config.increment > 0) {
    parts.push(`+${config.increment}× / ${config.stepOn}`);
  } else {
    parts.push("fixed");
  }
  if (config.resetPerSpin) parts.push("resets per spin");
  if (config.multiplyCoins) parts.push("multiplies coins");
  return parts.join(", ");
}

function formatNaturalNote(natural: ParSheetNaturalDistribution): string {
  switch (natural.status) {
    case "enumerated": {
      const capNote = natural.clippedAtCap ? "clipped at cap" : "unclipped";
      const uncapped = natural.uncappedMaximum
        ? `, uncapped max ${formatParWagerMultiple(natural.uncappedMaximum)}`
        : "";
      return `Enumerated (${natural.combinations} combinations, ${capNote}${uncapped})`;
    }
    case "multi-spin":
      return `Multi-spin evaluator (v${natural.evaluatorVersion}); single-spin natural enumeration does not apply.`;
    case "combination-limit-exceeded":
      return `Not enumerated (${natural.combinations} combinations exceeds enumeration limit ${natural.limit}).`;
    case "unsupported-evaluator":
      return `Not enumerated (evaluator v${natural.evaluatorVersion} does not support exact natural enumeration).`;
  }
}

function activeDistributions(sheet: ParSheet): readonly {
  readonly id: string;
  readonly label: string;
  readonly summary: ParSheetDistributionSummary;
}[] {
  const list: {
    readonly id: string;
    readonly label: string;
    readonly summary: ParSheetDistributionSummary;
  }[] = [];
  if (sheet.natural.status === "enumerated") {
    list.push({
      id: "natural",
      label: "Natural",
      summary: sheet.natural.summary,
    });
  }
  if (sheet.planned) {
    list.push({ id: "planned", label: "Planned", summary: sheet.planned });
  }
  if (sheet.finalPool) {
    list.push({
      id: "final-pool",
      label: "Final Pool",
      summary: sheet.finalPool,
    });
  }
  return list;
}

function primaryDistribution(
  sheet: ParSheet,
): ParSheetDistributionSummary | undefined {
  return (
    sheet.finalPool ??
    sheet.planned ??
    (sheet.natural.status === "enumerated" ? sheet.natural.summary : undefined)
  );
}

function ParEvidenceChip({
  sheet,
  isDraft = false,
}: {
  sheet: ParSheet | null;
  isDraft?: boolean;
}) {
  if (sheet?.scope === "draft-spec" || (!sheet && isDraft)) {
    return <Chip>Draft Math Spec — unverified</Chip>;
  }
  if (!sheet) return <Chip>Run PAR sheet</Chip>;

  const eligibility = sheet.verification?.eligibility;
  if (sheet.scope === "verified-run" && eligibility === "verified") {
    return (
      <Chip variant="good">
        <StrokeIcon size={15}>
          <path d="m5 12 5 5 10-10" />
        </StrokeIcon>
        Verified Run
      </Chip>
    );
  }

  const development =
    eligibility === "development" ||
    (sheet.scope === "development-run" && eligibility !== "blocked");
  return (
    <Chip variant="attention">
      {development ? "Development Run" : "Run PAR sheet · unverified"}
    </Chip>
  );
}

function paytableCounts(mode: ParSheetModeSpec): readonly number[] {
  const counts = new Set<number>();
  for (const row of mode.paytable) {
    for (const key of Object.keys(row.payouts)) {
      const parsed = Number(key);
      if (Number.isSafeInteger(parsed)) counts.add(parsed);
    }
  }
  return Array.from(counts).sort((a, b) => a - b);
}

export function ParSheetWorkspace({
  source,
  openStage,
  ...chrome
}: {
  readonly source: ParSheetSource;
  readonly openStage: (stage: Stage) => void;
} & ParSheetChrome) {
  if (source.kind === "draft") {
    return (
      <DraftParSheetWorkspace
        draft={source.draft}
        {...(source.gameTitle !== undefined
          ? { gameTitle: source.gameTitle }
          : {})}
        openStage={openStage}
        {...chrome}
      />
    );
  }
  return (
    <RunParSheetWorkspace
      run={source.run}
      owner={source.owner}
      {...(source.gameTitle !== undefined
        ? { gameTitle: source.gameTitle }
        : {})}
      openStage={openStage}
      {...chrome}
    />
  );
}

function DraftParSheetWorkspace({
  draft,
  gameTitle,
  openStage,
  ...chrome
}: {
  readonly draft: StudioDraft<LinesDraft>;
  readonly gameTitle?: string;
  readonly openStage: (stage: Stage) => void;
} & ParSheetChrome) {
  const revision = useStudioValue(draft.revision);
  const gameId = useStudioSavedGameId();
  const serialized = useMemo(
    () => serializeDraftForParSheet(revision.value),
    [revision.value],
  );
  const target = useMemo<ParSheetTarget | null>(() => {
    if (!serialized.ok) return null;
    return {
      kind: "draft",
      draft: serialized.draft,
      ...(gameTitle !== undefined ? { title: gameTitle } : {}),
      ...(serialized.cap !== undefined ? { cap: serialized.cap } : {}),
      ...(gameId !== undefined ? { gameId } : {}),
      visualDraft: visualDraftForParSheet(revision.value),
    };
  }, [serialized, revision.value, gameId, gameTitle]);

  return (
    <ParSheetViewBody
      target={target}
      isDraft
      {...(!serialized.ok ? { serializationError: serialized.message } : {})}
      requestKey={`draft:${revision.id}:${gameTitle ?? ""}`}
      openStage={openStage}
      {...chrome}
    />
  );
}

function RunParSheetWorkspace({
  run,
  owner,
  gameTitle,
  openStage,
  ...chrome
}: {
  readonly run: SavedGenerationRun;
  readonly owner: string;
  readonly gameTitle?: string;
  readonly openStage: (stage: Stage) => void;
} & ParSheetChrome) {
  const target = useMemo<ParSheetTarget>(
    () => ({
      kind: "run",
      run,
      owner,
      ...(gameTitle !== undefined ? { title: gameTitle } : {}),
    }),
    [run, owner, gameTitle],
  );

  return (
    <ParSheetViewBody
      target={target}
      isDraft={false}
      requestKey={`run:${owner}:${run.id}:${run.inputDigest}:${run.resultDigest}:${gameTitle ?? ""}`}
      openStage={openStage}
      {...chrome}
    />
  );
}

function ParSheetViewBody({
  target,
  isDraft,
  serializationError,
  requestKey,
  openStage,
  chromeDraft,
  runSubtitle,
  packageSettings,
  desktopAccessory,
}: {
  readonly target: ParSheetTarget | null;
  readonly isDraft: boolean;
  readonly serializationError?: string;
  readonly requestKey: string;
  readonly openStage: (stage: Stage) => void;
} & ParSheetChrome) {
  const { openInspector } = useStageInspector();
  const phone = usePhoneLayout();
  const tabsId = useId();
  const [inspectorTab, setInspectorTab] = useState<"sheet" | "package">(
    "sheet",
  );
  const [options, setOptions] = useState<ParSheetOptions>(
    defaultParSheetOptions,
  );
  const [section, setSection] = useState<ParSheetSection>("Summary & Math");
  const [selectedModeId, setSelectedModeId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [activeAction, setActiveAction] = useState<ParSheetAction | null>(null);
  const [actionStatus, setActionStatus] = useState<{
    readonly message: string;
    readonly failed: boolean;
  } | null>(null);
  const actionControllerRef = useRef<AbortController | null>(null);
  const printCleanupControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      actionControllerRef.current?.abort();
      actionControllerRef.current = null;
      printCleanupControllerRef.current?.abort();
      printCleanupControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    return () => {
      actionControllerRef.current?.abort();
      actionControllerRef.current = null;
      setActiveAction(null);
    };
  }, [target, requestKey, options]);

  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    setLoadState({ kind: "loading" });
    setActionStatus(null);
    void fetchParSheet(target, options, controller.signal).then(
      ({ sheet, etag }) => {
        if (controller.signal.aborted) return;
        setLoadState({ kind: "ready", sheet, etag });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadState({ kind: "error", message: parSheetMessage(error) });
      },
    );
    return () => controller.abort();
  }, [target, requestKey, options, attempt]);

  const sheet = loadState.kind === "ready" ? loadState.sheet : null;
  const activeMode = useMemo(() => {
    if (!sheet || sheet.modes.length === 0) return null;
    return (
      sheet.modes.find((mode) => mode.modeId === selectedModeId) ??
      sheet.modes[0] ??
      null
    );
  }, [sheet, selectedModeId]);

  const runExportAction = useCallback(
    async (action: ParSheetAction) => {
      if (!target || !sheet || actionControllerRef.current) return;
      const controller = new AbortController();
      actionControllerRef.current = controller;
      setActiveAction(action);
      setActionStatus(null);
      try {
        if (action === "print") {
          printCleanupControllerRef.current?.abort();
          const printController = new AbortController();
          printCleanupControllerRef.current = printController;
          const abortPendingPrint = () => printController.abort();
          controller.signal.addEventListener("abort", abortPendingPrint, {
            once: true,
          });
          try {
            await printParSheetPdf(target, options, printController.signal);
          } finally {
            controller.signal.removeEventListener("abort", abortPendingPrint);
          }
          if (!controller.signal.aborted) {
            setActionStatus({
              message: "Print dialog opened.",
              failed: false,
            });
          }
        } else if (action === "copy-markdown") {
          await copyParSheetMarkdown(target, options, controller.signal);
          if (!controller.signal.aborted) {
            setActionStatus({
              message: "Markdown copied to clipboard.",
              failed: false,
            });
          }
        } else {
          const format: Exclude<ParSheetFormat, "json"> = action;
          const { filename } = await downloadParSheetFile(
            target,
            format,
            options,
            controller.signal,
          );
          if (!controller.signal.aborted) {
            setActionStatus({
              message: `Download started (${filename}).`,
              failed: false,
            });
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setActionStatus({
            message: parSheetMessage(error),
            failed: true,
          });
        }
      } finally {
        if (actionControllerRef.current === controller) {
          actionControllerRef.current = null;
        }
        if (!controller.signal.aborted) {
          setActiveAction(null);
        }
      }
    },
    [target, sheet, options],
  );

  const printLabel =
    activeAction === "print" ? "Preparing print…" : "Print / Save PDF";
  useLayoutEffect(() => {
    if (!chromeDraft) return;
    const chrome = exportChrome(chromeDraft);
    chrome.set({
      subtitle: runSubtitle ?? "Draft Math Spec — unverified",
      actions: {
        primary: isDraft
          ? { label: "Go to Generate", onClick: () => openStage("generate") }
          : {
              label: printLabel,
              disabled: !sheet || activeAction !== null,
              onClick: () => void runExportAction("print"),
            },
        ...(isDraft && !phone
          ? {
              secondary: [
                {
                  label: activeAction === "print" ? printLabel : "Print",
                  disabled: !sheet || activeAction !== null,
                  onClick: () => void runExportAction("print"),
                },
              ],
            }
          : {}),
        accessory: (props) =>
          props.phone ? (
            <IconButton
              type="button"
              variant="secondary"
              label="Export & Print"
              disabled={props.disabled}
              onClick={openInspector}
            >
              <StrokeIcon>
                <path d="M4 7h16M4 12h16M4 17h10" />
              </StrokeIcon>
            </IconButton>
          ) : (
            desktopAccessory?.(props)
          ),
        running: activeAction !== null,
      },
    });
    return () => chrome.set(undefined);
  }, [
    activeAction,
    chromeDraft,
    desktopAccessory,
    isDraft,
    openInspector,
    openStage,
    phone,
    printLabel,
    runExportAction,
    runSubtitle,
    sheet,
  ]);

  return (
    <div className="studio-par-sheet" data-testid="par-sheet-workspace">
      {serializationError ? (
        <Panel className="studio-par-card">
          <div className="studio-par-header">
            <div className="studio-par-title-block">
              <ParEvidenceChip sheet={null} isDraft />
              <h2>PAR sheet unavailable for current draft</h2>
            </div>
            {!chromeDraft && (
              <div className="studio-par-header-actions">
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => openStage("generate")}
                >
                  Go to Generate
                </Button>
              </div>
            )}
          </div>
          <p role="alert" className="studio-export-note warn">
            {serializationError}
          </p>
        </Panel>
      ) : loadState.kind === "loading" ? (
        <Panel className="studio-par-card">
          <div className="studio-par-header">
            <div className="studio-par-title-block">
              {isDraft && <ParEvidenceChip sheet={null} isDraft />}
              <h2>PAR sheet</h2>
            </div>
            {isDraft && !chromeDraft && (
              <div className="studio-par-header-actions">
                <Button
                  type="button"
                  variant="secondary"
                  className="studio-par-touch"
                  onClick={() => openStage("generate")}
                >
                  Go to Generate
                </Button>
              </div>
            )}
          </div>
          <p role="status" className="studio-export-muted">
            Generating deterministic PAR sheet…
          </p>
          <Skeleton
            rows={3}
            rowWidths={[100]}
            showIcon={false}
            className="studio-par-skeleton"
          />
        </Panel>
      ) : loadState.kind === "error" ? (
        <Panel className="studio-par-card">
          <div className="studio-par-header">
            <div className="studio-par-title-block">
              {isDraft && <ParEvidenceChip sheet={null} isDraft />}
              <h2>PAR sheet</h2>
            </div>
            <div className="studio-par-header-actions">
              {isDraft && !chromeDraft && (
                <Button
                  type="button"
                  variant="secondary"
                  className="studio-par-touch"
                  onClick={() => openStage("generate")}
                >
                  Go to Generate
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                className="studio-par-touch"
                onClick={() => setAttempt((prev) => prev + 1)}
              >
                Retry PAR sheet
              </Button>
            </div>
          </div>
          <p role="alert" className="studio-export-note warn">
            {loadState.message}
          </p>
        </Panel>
      ) : (
        <section className="studio-par-card studio-par-ready">
          <div className="studio-par-header">
            <div className="studio-par-title-block">
              <div className="studio-par-title-row">
                <h2>{loadState.sheet.metadata.title}</h2>
                <ParEvidenceChip sheet={loadState.sheet} />
                {loadState.sheet.metadata.wagerMode && (
                  <span className="studio-par-badge draft">
                    {formatWagerModeBadge(loadState.sheet.metadata.wagerMode)}
                  </span>
                )}
              </div>
              <small className="studio-par-submeta">
                Evaluator v{loadState.sheet.metadata.evaluatorVersion} ·{" "}
                {loadState.sheet.metadata.dimensions.reels}×
                {loadState.sheet.metadata.dimensions.rows}
                {loadState.sheet.metadata.layout
                  ? ` (${loadState.sheet.metadata.layout.activeCells}/${loadState.sheet.metadata.layout.totalCells} active)`
                  : ""}{" "}
                {loadState.sheet.metadata.wagerMultiple
                  ? `· Wager ${loadState.sheet.metadata.wagerMultiple} `
                  : ""}
                · Cap {loadState.sheet.metadata.capMultiple ?? "Uncapped"} ·{" "}
                {loadState.sheet.modes.length}{" "}
                {loadState.sheet.modes.length === 1 ? "mode" : "modes"}
              </small>
            </div>
            {!chromeDraft && (
              <div className="studio-par-header-actions">
                <Button
                  type="button"
                  variant="secondary"
                  className="studio-export-inspect-btn studio-par-touch"
                  onClick={openInspector}
                >
                  Export &amp; Print
                </Button>
                {isDraft && !chromeDraft && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="studio-par-touch"
                    onClick={() => openStage("generate")}
                  >
                    Go to Generate
                  </Button>
                )}
              </div>
            )}
          </div>

          <div
            role="group"
            aria-label="PAR sheet sections"
            className="ui-segments studio-par-sections"
          >
            {parSheetSections.map((item) => (
              <Button
                key={item}
                type="button"
                className="studio-par-section-btn"
                aria-label={item}
                aria-pressed={section === item}
                onClick={() => setSection(item)}
              >
                <span className="studio-export-desktop-only">{item}</span>
                <span className="studio-export-phone-only">
                  {phoneSectionLabels[item]}
                </span>
              </Button>
            ))}
          </div>

          <div
            className="studio-par-body"
            role="region"
            aria-label="PAR sheet preview"
            tabIndex={0}
          >
            {section === "Summary & Math" && (
              <div className="studio-par-stack">
                {options.includeVisualKit && (
                  <VisualKitPreview visuals={loadState.sheet.visuals} />
                )}
                <SummaryMathSection
                  sheet={loadState.sheet}
                  includeLedger={options.includePayoutLedger}
                />
              </div>
            )}
            {section === "Modes & Reels" && activeMode && (
              <ModesReelsSection
                sheet={loadState.sheet}
                activeMode={activeMode}
                includeStrips={options.includeReelStrips}
                onSelectMode={setSelectedModeId}
              />
            )}
            {section === "Paytable & Rules" && activeMode && (
              <PaytableRulesSection
                sheet={loadState.sheet}
                activeMode={activeMode}
                onSelectMode={setSelectedModeId}
              />
            )}
            {section === "Contributions & Tail" && (
              <ContributionsTailSection sheet={loadState.sheet} />
            )}
          </div>
        </section>
      )}

      <StageInspector title="PAR sheet export">
        <InspectorTabs
          ariaLabel="Export inspector view"
          tabsId={tabsId}
          value={inspectorTab}
          onChange={setInspectorTab}
          options={[
            { value: "sheet", label: "PAR sheet" },
            { value: "package", label: "Package" },
          ]}
        />
        <SegmentedPanel
          tabsId={tabsId}
          name="sheet"
          active={inspectorTab === "sheet"}
        >
          <ParSheetInspector
            sheet={sheet}
            isDraft={isDraft}
            disabled={!target || Boolean(serializationError)}
            showPrint={!chromeDraft || (isDraft && phone)}
            options={options}
            activeAction={activeAction}
            status={actionStatus}
            onOptionsChange={(next) => {
              setOptions(next);
            }}
            onAction={(action) => void runExportAction(action)}
          />
        </SegmentedPanel>
        <SegmentedPanel
          tabsId={tabsId}
          name="package"
          active={inspectorTab === "package"}
        >
          {packageSettings ?? (
            <p className="studio-export-hint">
              Select a retained run to configure package settings.
            </p>
          )}
        </SegmentedPanel>
      </StageInspector>
    </div>
  );
}

function ModePills({
  modes,
  activeModeId,
  onSelect,
}: {
  readonly modes: readonly ParSheetModeSpec[];
  readonly activeModeId: string;
  readonly onSelect: (modeId: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label="PAR sheet modes"
      className="ui-segments studio-par-mode-pills"
    >
      {modes.map((mode) => (
        <Button
          key={mode.modeId}
          type="button"
          className="studio-par-mode-pill"
          aria-pressed={mode.modeId === activeModeId}
          onClick={() => onSelect(mode.modeId)}
        >
          {formatModeLabel(mode.modeId, mode.isBase)}
        </Button>
      ))}
    </div>
  );
}

const verdicts = {
  verified: { word: "Verified", status: "passed" },
  development: { word: "Development", status: "attention" },
  blocked: { word: "Blocked", status: "failed" },
} as const;

/** A panel of figures: its title and evidence, the figures, then what they lack. */
function ParPanel({
  title,
  evidence,
  notes = [],
  children,
}: {
  readonly title: string;
  readonly evidence?: ReactNode;
  readonly notes?: readonly (string | false)[];
  readonly children: ReactNode;
}) {
  const titleId = useId();
  const lines = notes.filter((note): note is string => Boolean(note));
  return (
    <Panel className="studio-par-panel" aria-labelledby={titleId}>
      <PanelHeader className="studio-par-panel-header">
        <h3 id={titleId} className="ui-heading">
          {title}
        </h3>
        {evidence}
      </PanelHeader>
      {children}
      {lines.length > 0 && (
        <PanelFooter>
          {lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </PanelFooter>
      )}
    </Panel>
  );
}

/** Where the appendix checkboxes are, as a panel footer words it. */
function appendixPlace(phone: boolean): string {
  return phone ? "in Export & Print" : "in the inspector";
}

function SummaryMathSection({
  sheet,
  includeLedger,
}: {
  readonly sheet: ParSheet;
  readonly includeLedger: boolean;
}) {
  const phone = usePhoneLayout();
  const distributions = activeDistributions(sheet);
  const primary = primaryDistribution(sheet);
  const { verification } = sheet;
  const ledgerSource =
    sheet.finalPool?.payoutLedger ??
    sheet.planned?.payoutLedger ??
    (sheet.natural.status === "enumerated"
      ? sheet.natural.summary.payoutLedger
      : undefined);

  return (
    <div className="studio-par-stack">
      <dl className="studio-par-kpis">
        <div>
          <dt>RTP</dt>
          <dd>{formatParPercent(primary?.rtp)}</dd>
        </div>
        <div>
          <dt>Hit rate</dt>
          <dd>{formatParPercent(primary?.hitRate)}</dd>
        </div>
        <div>
          <dt>Volatility index</dt>
          <dd>{formatParDecimal(primary?.volatilityIndex, 2)}</dd>
        </div>
        <div>
          <dt>Max win</dt>
          <dd>
            {primary?.maxObservedMultiple ??
              sheet.metadata.capMultiple ??
              PAR_SHEET_ABSENT}
          </dd>
        </div>
      </dl>

      <ParPanel
        title="Distribution metrics"
        evidence={
          verification && (
            <div className="studio-par-evidence">
              <StatusIcon status={verdicts[verification.eligibility].status} />
              <span>
                <strong>
                  Verification: {verdicts[verification.eligibility].word}
                </strong>
                {` · ${verification.retainedSeeds.toLocaleString()} retained · ${verification.searchedSeeds.toLocaleString()}/${verification.seedBudget.toLocaleString()} searched · ${verification.coveredBuckets}/${verification.totalBuckets} buckets`}
              </span>
            </div>
          )
        }
        notes={
          distributions.length > 0
            ? [
                sheet.natural.status !== "enumerated" &&
                  `Natural: ${formatNaturalNote(sheet.natural)}`,
                !includeLedger &&
                  `Exact payout ledger is off. Turn it on under Include appendices ${appendixPlace(phone)}.`,
              ]
            : []
        }
      >
        {distributions.length > 0 ? (
          <div className="studio-par-table-wrap">
            <table className="studio-par-table studio-par-metrics">
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  {distributions.map((dist) => (
                    <th key={dist.id} scope="col" className="num">
                      {dist.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Coverage</th>
                  {distributions.map((dist) => (
                    <td
                      key={dist.id}
                      className="num"
                      data-distribution={dist.id}
                    >
                      {formatParPercent(dist.summary.coverage)}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">RTP</th>
                  {distributions.map((dist) => (
                    <td
                      key={dist.id}
                      className="num"
                      data-distribution={dist.id}
                    >
                      {formatParPercent(dist.summary.rtp, 4)}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Hit rate</th>
                  {distributions.map((dist) => (
                    <td
                      key={dist.id}
                      className="num"
                      data-distribution={dist.id}
                    >
                      {formatParPercent(dist.summary.hitRate)}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Std. deviation</th>
                  {distributions.map((dist) => (
                    <td
                      key={dist.id}
                      className="num"
                      data-distribution={dist.id}
                    >
                      {formatParDecimal(dist.summary.standardDeviation, 4)}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Volatility index (95%)</th>
                  {distributions.map((dist) => (
                    <td
                      key={dist.id}
                      className="num"
                      data-distribution={dist.id}
                    >
                      {formatParDecimal(dist.summary.volatilityIndex, 4)}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Coeff. of variation</th>
                  {distributions.map((dist) => (
                    <td
                      key={dist.id}
                      className="num"
                      data-distribution={dist.id}
                    >
                      {formatParDecimal(dist.summary.coefficientOfVariation, 4)}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th scope="row">Skewness</th>
                  {distributions.map((dist) => (
                    <td
                      key={dist.id}
                      className="num"
                      data-distribution={dist.id}
                    >
                      {formatParDecimal(dist.summary.skewness, 4)}
                    </td>
                  ))}
                </tr>
                {phone ? (
                  (["p50", "p95", "p99"] as const).map((key) => (
                    <tr key={key}>
                      <th scope="row">{key.toUpperCase()}</th>
                      {distributions.map((dist) => (
                        <td
                          key={dist.id}
                          className="num"
                          data-distribution={dist.id}
                        >
                          {dist.summary.quantiles
                            ? formatParWagerMultiple(
                                dist.summary.quantiles[key],
                              )
                            : PAR_SHEET_ABSENT}
                        </td>
                      ))}
                    </tr>
                  ))
                ) : (
                  <tr>
                    <th scope="row">P50 / P95 / P99</th>
                    {distributions.map((dist) => (
                      <td
                        key={dist.id}
                        className="num"
                        data-distribution={dist.id}
                      >
                        {dist.summary.quantiles
                          ? `${formatParWagerMultiple(dist.summary.quantiles.p50)} / ${formatParWagerMultiple(dist.summary.quantiles.p95)} / ${formatParWagerMultiple(dist.summary.quantiles.p99)}`
                          : PAR_SHEET_ABSENT}
                      </td>
                    ))}
                  </tr>
                )}
                <tr>
                  <th scope="row">Cap frequency</th>
                  {distributions.map((dist) => (
                    <td
                      key={dist.id}
                      className="num"
                      data-distribution={dist.id}
                    >
                      {formatParPercent(dist.summary.capFrequency, 4)}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        ) : (
          <p className="studio-par-absent">
            {formatNaturalNote(sheet.natural)}
          </p>
        )}
      </ParPanel>

      {includeLedger && ledgerSource && ledgerSource.length > 0 && (
        <details className="studio-par-details studio-par-panel" open>
          <summary className="studio-par-touch">
            Exact payout ledger{" "}
            <span className="studio-export-muted">
              ({ledgerSource.length} entries)
            </span>
          </summary>
          <div className="studio-par-table-wrap">
            <table className="studio-par-table studio-par-wide">
              <thead>
                <tr>
                  <th scope="col">Payout</th>
                  <th scope="col" className="num">
                    Probability
                  </th>
                  <th scope="col" className="num">
                    1 in N
                  </th>
                  <th scope="col" className="num">
                    RTP
                  </th>
                  <th scope="col" className="num">
                    Var. share
                  </th>
                </tr>
              </thead>
              <tbody>
                {ledgerSource.map((entry) => (
                  <tr key={entry.payout}>
                    <td>{entry.multiple}</td>
                    <td className="num">
                      {formatParPercent(entry.probability, 4)}
                    </td>
                    <td className="num">{formatParOneIn(entry.oneIn)}</td>
                    <td className="num">{formatParPercent(entry.rtp, 4)}</td>
                    <td className="num">
                      {formatParPercent(entry.varianceShare, 2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

function ModesReelsSection({
  sheet,
  activeMode,
  includeStrips,
  onSelectMode,
}: {
  readonly sheet: ParSheet;
  readonly activeMode: ParSheetModeSpec;
  readonly includeStrips: boolean;
  readonly onSelectMode: (modeId: string) => void;
}) {
  const phone = usePhoneLayout();
  const { inheritance, source, gridEffects } = activeMode;
  const reelShift = gridEffects?.reelShift;
  const symbolDrops = gridEffects?.symbolDrops;
  return (
    <div className="studio-par-stack">
      <ModePills
        modes={sheet.modes}
        activeModeId={activeMode.modeId}
        onSelect={onSelectMode}
      />

      {!activeMode.isBase && (
        <div className="studio-par-inheritance">
          <span>
            Symbols: <strong>{inheritance.symbols}</strong>
          </span>
          <span>
            Reels/Source: <strong>{inheritance.source}</strong>
          </span>
          <span>
            Lines: <strong>{inheritance.lines}</strong>
          </span>
          <span>
            Paytable: <strong>{inheritance.awards}</strong>
          </span>
          <span>
            Win Rules: <strong>{inheritance.winRules}</strong>
          </span>
          {inheritance.gridEffects && (
            <span>
              Grid Effects: <strong>{inheritance.gridEffects}</strong>
            </span>
          )}
        </div>
      )}

      {source.kind === "cyclic" ? (
        <>
          <ParPanel
            title="Symbols by reel"
            evidence={
              <div className="studio-par-evidence">
                <span>
                  Strip lengths:{" "}
                  <strong>{source.stripLengths.join(" · ")}</strong>
                </span>
                <span>
                  Total cycle: <code>{source.totalCycle}</code>
                </span>
              </div>
            }
            notes={[
              !includeStrips &&
                `Ordered reel strips are off. Turn on Full reel strips under Include appendices ${appendixPlace(phone)}.`,
            ]}
          >
            <div className="studio-par-table-wrap">
              <table className="studio-par-table studio-par-wide">
                <thead>
                  <tr>
                    <th scope="col">Symbol</th>
                    {source.stripLengths.map((len, idx) => (
                      <th key={idx} scope="col" className="num">
                        R{idx + 1} ({len})
                      </th>
                    ))}
                    <th scope="col" className="num">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {source.symbolMatrix.map((row) => (
                    <tr key={row.symbolId}>
                      <td>{row.symbolId}</td>
                      {row.counts.map((count, idx) => (
                        <td key={idx} className="num">
                          {count} ({formatParPercent(row.probabilities[idx], 1)}
                          )
                        </td>
                      ))}
                      <td className="num">{row.totalStops}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ParPanel>
          {includeStrips && source.orderedStrips && (
            <details className="studio-par-details studio-par-panel" open>
              <summary className="studio-par-touch">
                Ordered reel strips{" "}
                <span className="studio-export-muted">
                  ({source.orderedStrips.length} reels)
                </span>
              </summary>
              <div className="studio-par-strips">
                {source.orderedStrips.map((strip, idx) => (
                  <div key={idx} className="studio-par-strip-row">
                    <strong>Reel {idx + 1}</strong>
                    <code>{strip.join(", ")}</code>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      ) : (
        <>
          <ParPanel
            title="Symbols by weight"
            evidence={
              <div className="studio-par-evidence">
                <span>
                  Source: <strong>Independent cell weights</strong>
                </span>
                <span>
                  Total weight: <strong>{source.totalWeight}</strong>
                </span>
              </div>
            }
          >
            <div className="studio-par-table-wrap">
              <table className="studio-par-table">
                <thead>
                  <tr>
                    <th scope="col">Symbol</th>
                    <th scope="col" className="num">
                      Weight
                    </th>
                    <th scope="col" className="num">
                      Probability
                    </th>
                    <th scope="col" className="num">
                      1 in N
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {source.weights.map((entry) => (
                    <tr key={entry.symbolId}>
                      <td>{entry.symbolId}</td>
                      <td className="num">{entry.weight}</td>
                      <td className="num">
                        {formatParPercent(entry.probability, 2)}
                      </td>
                      <td className="num">{formatParOneIn(entry.oneIn)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ParPanel>
        </>
      )}

      {gridEffects && (
        <div className="studio-par-subcard">
          <h4>
            {reelShift
              ? "Grid effects · Reel shift"
              : symbolDrops
                ? "Grid effects · Symbol drops"
                : gridEffects.untilNoWin
                  ? `Grid effects · ${gridEffects.repeat} · Until no win (safety bound ${gridEffects.limit} falls)`
                  : `Grid effects · ${gridEffects.repeat} (limit ${gridEffects.limit})`}
          </h4>
          {reelShift && (
            <p className="studio-par-note">
              Marker {reelShift.marker} can shift{" "}
              {reelShift.reels.length === 1 ? "reel" : "reels"}{" "}
              {reelShift.reels.map((reel) => reel + 1).join(", ")} down when it
              is just above the grid. Score the initial grid and score again
              only if a reel moves.
            </p>
          )}
          {symbolDrops && (
            <p className="studio-par-note">
              Collector {symbolDrops.collector}. Values{" "}
              {symbolDrops.values
                .map(
                  ([symbol, amount]) =>
                    `${symbol} ${multiplier(BigInt(amount))}×`,
                )
                .join(", ")}
              . Value symbols leave{" "}
              {symbolDrops.leave ? "only when collected" : "always"}. A run with
              the same first three tiles pays only what it adds.
            </p>
          )}
          {gridEffects.cascadeMultipliers && (
            <p className="studio-par-note">
              Cascade multipliers:{" "}
              {gridEffects.cascadeMultipliers
                .map((step) => `×${String(step)}`)
                .join(", ")}{" "}
              for each winning grid in turn. The last holds, and the next spin
              starts again.
            </p>
          )}
          {gridEffects.untilNoWin && (
            <p className="studio-par-note">
              Repeats until a losing grid; fails the round without crediting if
              a win remains after fall {gridEffects.limit} (unlike ordinary
              settling limits).
            </p>
          )}
          {gridEffects.actions.length > 0 && (
            <div className="studio-par-table-wrap">
              <table className="studio-par-table">
                <thead>
                  <tr>
                    <th scope="col">Action</th>
                    <th scope="col">Kind</th>
                    <th scope="col">Target</th>
                    <th scope="col">Scope</th>
                    <th scope="col" className="num">
                      Coin EV
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {gridEffects.actions.map((action) => (
                    <tr key={action.id}>
                      <td>{action.id}</td>
                      <td>{action.kind}</td>
                      <td>
                        {formatSelection(action.select)}
                        {action.marker !== undefined &&
                          `, times visible ${action.marker} on the starting grid`}
                      </td>
                      <td>{action.scope ?? PAR_SHEET_ABSENT}</td>
                      <td className="num">
                        {action.coinValues
                          ? formatParShareMultiple(
                              action.coinValues.expectedValue,
                              2,
                            )
                          : PAR_SHEET_ABSENT}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PaytableRulesSection({
  sheet,
  activeMode,
  onSelectMode,
}: {
  readonly sheet: ParSheet;
  readonly activeMode: ParSheetModeSpec;
  readonly onSelectMode: (modeId: string) => void;
}) {
  const counts = paytableCounts(activeMode);
  return (
    <div className="studio-par-stack">
      <ModePills
        modes={sheet.modes}
        activeModeId={activeMode.modeId}
        onSelect={onSelectMode}
      />

      <div className="studio-par-table-wrap">
        <table className="studio-par-table">
          <thead>
            <tr>
              <th scope="col">Symbol</th>
              <th scope="col">Roles</th>
              {counts.map((count) => (
                <th key={count} scope="col" className="num">
                  {count}×
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {activeMode.paytable.map((row) => (
              <tr key={row.symbolId}>
                <td>{row.symbolId}</td>
                <td>
                  {row.roles.length > 0
                    ? row.roles.join(", ")
                    : PAR_SHEET_ABSENT}
                </td>
                {counts.map((count) => (
                  <td key={count} className="num">
                    {row.payouts[String(count)]?.multiple ?? PAR_SHEET_ABSENT}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {activeMode.winRules && (
        <div className="studio-par-subcard">
          <h4>
            Win rules · between: {activeMode.winRules.between} · stack:{" "}
            {activeMode.winRules.stack}
          </h4>
          {activeMode.winRules.rules.length > 0 && (
            <div className="studio-par-table-wrap">
              <table className="studio-par-table">
                <thead>
                  <tr>
                    <th scope="col">Rule</th>
                    <th scope="col">Kind</th>
                    <th scope="col">Direction</th>
                    <th scope="col" className="num">
                      Min
                    </th>
                    <th scope="col">Within</th>
                  </tr>
                </thead>
                <tbody>
                  {activeMode.winRules.rules.map((rule) => (
                    <tr key={rule.id}>
                      <td>{rule.id}</td>
                      <td>
                        {rule.payOnce
                          ? `${rule.kind} · Pay once per symbol`
                          : rule.kind}
                      </td>
                      <td>{rule.direction}</td>
                      <td className="num">{rule.minimum}</td>
                      <td>{rule.within}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {sheet.features.length > 0 && (
        <div className="studio-par-subcard">
          <h4>Features ({sheet.features.length})</h4>
          <div className="studio-par-table-wrap">
            <table className="studio-par-table">
              <thead>
                <tr>
                  <th scope="col">Mode</th>
                  <th scope="col">Trigger</th>
                  <th scope="col">Behavior</th>
                  <th scope="col">Multiplier</th>
                </tr>
              </thead>
              <tbody>
                {sheet.features.map((feature) => (
                  <tr key={feature.modeId}>
                    <td>{formatModeLabel(feature.modeId, false)}</td>
                    <td>
                      {feature.trigger.entryThreshold}+{" "}
                      {feature.trigger.symbolId} ({feature.trigger.timing})
                    </td>
                    <td>{featureBehaviorText(feature.behavior)}</td>
                    <td>
                      {feature.behavior.kind === "symbol-conversion"
                        ? "None"
                        : formatMultiplierConfig(feature.behavior.multiplier)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeMode.lines.length > 0 && (
        <details className="studio-par-details">
          <summary className="studio-par-touch">
            Paylines ({activeMode.lines.length})
          </summary>
          <div className="studio-par-table-wrap">
            <table className="studio-par-table">
              <thead>
                <tr>
                  <th scope="col">Line ID</th>
                  <th scope="col">Rows</th>
                </tr>
              </thead>
              <tbody>
                {activeMode.lines.map((line) => (
                  <tr key={line.id}>
                    <td>{line.id}</td>
                    <td>
                      <code>[{line.rows.join(", ")}]</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

function featureBehaviorText(
  behavior: ParSheet["features"][number]["behavior"],
) {
  if (behavior.kind === "symbol-conversion")
    return `${behavior.initialSpins} spins; every ${behavior.stageMarkers} markers turn ${behavior.sources.join(", then ")} into ${behavior.destination} and add ${behavior.stageSpins} spins`;
  if (behavior.kind === "additive")
    return `${behavior.initialSpins} spins (+${behavior.retriggerSpins} on ${behavior.retriggerThreshold}+)`;
  return `${behavior.initialSpins} respins (reset${behavior.fullGridBonusMultiple ? `, full grid ${behavior.fullGridBonusMultiple}` : ""})`;
}

function featureMetrics(
  feature: NonNullable<ParSheet["breakdown"]>["featurePerformance"][number],
) {
  return [
    ["Entry", formatParPercent(feature.entryProbability, 3)],
    ["1 in N", formatParOneIn(feature.oneIn)],
    ["Visits / rnd", formatParShareDecimal(feature.visitsPerRound, 4)],
    ["Avg win", formatParShareMultiple(feature.avgWinPerEntry, 2)],
    ["RTP", formatParPercent(feature.rtp, 4)],
  ] as const;
}

function ContributionsTailSection({ sheet }: { readonly sheet: ParSheet }) {
  const phone = usePhoneLayout();
  const primary = primaryDistribution(sheet);
  return (
    <div className="studio-par-stack">
      {primary && (
        <>
          <div className="studio-par-subcard">
            <h4>Tail odds</h4>
            <div className="studio-par-table-wrap">
              <table className="studio-par-table">
                <thead>
                  <tr>
                    <th scope="col">Threshold</th>
                    <th scope="col" className="num">
                      Probability
                    </th>
                    <th scope="col" className="num">
                      1 in N
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {primary.tailOdds.map((row) => (
                    <tr key={row.label}>
                      <td>{row.label}</td>
                      <td className="num">
                        {formatParPercent(row.probability, 4)}
                      </td>
                      <td className="num">{formatParOneIn(row.oneIn)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="studio-par-subcard">
            <h4>Payout bands</h4>
            <div className="studio-par-table-wrap">
              <table className="studio-par-table">
                <thead>
                  <tr>
                    <th scope="col">Band</th>
                    <th scope="col" className="num">
                      Prob.
                    </th>
                    <th scope="col" className="num">
                      RTP
                    </th>
                    <th scope="col" className="num">
                      Mean
                    </th>
                    <th scope="col" className="num">
                      Var. share
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {primary.payoutBands.map((band) => (
                    <tr key={band.label}>
                      <td>{band.label}</td>
                      <td className="num">
                        {formatParPercent(band.probability, 2)}
                      </td>
                      <td className="num">{formatParPercent(band.rtp, 2)}</td>
                      <td className="num">
                        {formatParShareMultiple(band.mean, 2)}
                      </td>
                      <td className="num">
                        {formatParPercent(band.varianceShare, 2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {sheet.breakdown ? (
        <>
          <div className="studio-par-subcard">
            <h4>Mode RTP attribution</h4>
            <div className="studio-par-table-wrap">
              <table className="studio-par-table">
                <thead>
                  <tr>
                    <th scope="col">Mode path</th>
                    <th scope="col" className="num">
                      RTP
                    </th>
                    <th scope="col" className="num">
                      Share of RTP
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sheet.breakdown.modeRtp.map((entry) => (
                    <tr key={entry.modePath.join("/")}>
                      <td>{formatModePath(entry.modePath)}</td>
                      <td className="num">{formatParPercent(entry.rtp, 4)}</td>
                      <td className="num">
                        {formatParPercent(entry.shareOfRtp, 2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {sheet.breakdown.featurePerformance.length > 0 && (
            <section
              className="studio-par-subcard"
              aria-label="Feature performance"
            >
              <h4>Feature performance</h4>
              {phone ? (
                <ul className="studio-par-feature-list">
                  {sheet.breakdown.featurePerformance.map((feature) => (
                    <li key={feature.modePath.join("/")}>
                      <strong>{formatModePath(feature.modePath)}</strong>
                      <dl>
                        {featureMetrics(feature).map(([label, value]) => (
                          <div key={label}>
                            <dt>{label}</dt>
                            <dd>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="studio-par-table-wrap">
                  <table className="studio-par-table">
                    <thead>
                      <tr>
                        <th scope="col">Feature</th>
                        {[
                          "Entry",
                          "1 in N",
                          "Visits / rnd",
                          "Avg win",
                          "RTP",
                        ].map((label) => (
                          <th key={label} scope="col" className="num">
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sheet.breakdown.featurePerformance.map((feature) => (
                        <tr key={feature.modePath.join("/")}>
                          <td>{formatModePath(feature.modePath)}</td>
                          {featureMetrics(feature).map(([label, value]) => (
                            <td key={label} className="num">
                              {value}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {sheet.breakdown.featurePerformance.map(
            ({ modePath, conversion }) =>
              conversion && (
                <section
                  key={modePath.join("/")}
                  className="studio-par-subcard"
                  aria-label="Symbol conversion"
                >
                  <h4>Symbol conversion</h4>
                  <ul className="studio-par-feature-list">
                    <li>
                      <strong>{formatModePath(modePath)}</strong>
                      <dl>
                        {conversion.stageProbability.map((share, stage) => (
                          <div key={stage}>
                            <dt>Reaches stage {stage + 1}</dt>
                            <dd>{formatParPercent(share, 3)}</dd>
                          </div>
                        ))}
                        <div>
                          <dt>Added spins / rnd</dt>
                          <dd>
                            {formatParShareDecimal(
                              conversion.spinsGrantedPerRound,
                              4,
                            )}
                          </dd>
                        </div>
                      </dl>
                    </li>
                  </ul>
                </section>
              ),
          )}

          {sheet.breakdown.symbolRtp.length > 0 && (
            <details className="studio-par-details">
              <summary className="studio-par-touch">
                Symbol RTP ({sheet.breakdown.symbolRtp.length})
              </summary>
              <div className="studio-par-table-wrap">
                <table className="studio-par-table">
                  <thead>
                    <tr>
                      <th scope="col">Symbol</th>
                      <th scope="col" className="num">
                        RTP
                      </th>
                      <th scope="col" className="num">
                        Share of RTP
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sheet.breakdown.symbolRtp.map((entry) => (
                      <tr key={entry.symbolId}>
                        <td>{entry.symbolId}</td>
                        <td className="num">
                          {formatParPercent(entry.rtp, 4)}
                        </td>
                        <td className="num">
                          {formatParPercent(entry.shareOfRtp, 2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      ) : (
        <p className="studio-export-muted">
          Mode, feature, and symbol RTP attribution appears once a retained
          Generation run is selected.
        </p>
      )}
    </div>
  );
}

function ParSheetInspector({
  sheet,
  isDraft,
  disabled,
  showPrint,
  options,
  activeAction,
  status,
  onOptionsChange,
  onAction,
}: {
  readonly sheet: ParSheet | null;
  readonly isDraft: boolean;
  readonly disabled: boolean;
  readonly showPrint: boolean;
  readonly options: ParSheetOptions;
  readonly activeAction: ParSheetAction | null;
  readonly status: {
    readonly message: string;
    readonly failed: boolean;
  } | null;
  readonly onOptionsChange: (next: ParSheetOptions) => void;
  readonly onAction: (action: ParSheetAction) => void;
}) {
  const downloadId = useId();
  const busy = activeAction !== null;
  const actionsDisabled = disabled || busy || !sheet;

  return (
    <div className="studio-par-inspector">
      <div>
        <ParEvidenceChip sheet={sheet} isDraft={isDraft} />
        {sheet?.verification &&
          sheet.verification.blockingReasons.length > 0 && (
            <p className="studio-par-inspector-detail">
              {sheet.verification.blockingReasons[0]}
            </p>
          )}
        {sheet?.verification &&
          sheet.verification.blockingReasons.length === 0 &&
          sheet.verification.seedShortfalls.length > 0 && (
            <p className="studio-par-inspector-detail">
              Discloses {sheet.verification.seedShortfalls.length} distinct-seed{" "}
              {sheet.verification.seedShortfalls.length === 1
                ? "shortfall"
                : "shortfalls"}
              .
            </p>
          )}
        {((isDraft && !sheet) || sheet?.scope === "draft-spec") && (
          <p className="studio-par-inspector-detail">
            Snapshot-only specification prior to pool verification.
          </p>
        )}
      </div>

      {sheet && (
        <dl className="studio-par-digests">
          <div>
            <dt>Math</dt>
            <dd title={sheet.metadata.mathHash}>
              <code>{sheet.metadata.mathHash.slice(0, 12)}</code>
            </dd>
          </div>
          {sheet.metadata.planHash && (
            <div>
              <dt>Payout plan</dt>
              <dd title={sheet.metadata.planHash}>
                <code>{sheet.metadata.planHash.slice(0, 12)}</code>
              </dd>
            </div>
          )}
          {sheet.metadata.runHash && (
            <div>
              <dt>Run hash</dt>
              <dd title={sheet.metadata.runHash}>
                <code>{sheet.metadata.runHash.slice(0, 12)}</code>
              </dd>
            </div>
          )}
          {sheet.metadata.distributionHash && (
            <div>
              <dt>Distribution</dt>
              <dd title={sheet.metadata.distributionHash}>
                <code>{sheet.metadata.distributionHash.slice(0, 12)}</code>
              </dd>
            </div>
          )}
        </dl>
      )}

      <div className="studio-export-line">
        <fieldset
          className="studio-export-fieldset"
          disabled={disabled || busy}
        >
          <legend>Include appendices</legend>
          <label className="studio-export-checkbox studio-par-touch">
            <input
              type="checkbox"
              checked={options.includeReelStrips}
              onChange={(event) =>
                onOptionsChange({
                  ...options,
                  includeReelStrips: event.currentTarget.checked,
                })
              }
            />
            Full reel strips
          </label>
          <label className="studio-export-checkbox studio-par-touch">
            <input
              type="checkbox"
              checked={options.includePayoutLedger}
              onChange={(event) =>
                onOptionsChange({
                  ...options,
                  includePayoutLedger: event.currentTarget.checked,
                })
              }
            />
            Exact payout ledger
          </label>
          <label className="studio-export-checkbox studio-par-touch">
            <input
              type="checkbox"
              checked={options.includeVisualKit}
              onChange={(event) =>
                onOptionsChange({
                  ...options,
                  includeVisualKit: event.currentTarget.checked,
                })
              }
            />
            Include visual theme &amp; artwork
          </label>
        </fieldset>
      </div>

      {showPrint && (
        <div className="studio-export-line studio-par-actions">
          <Button
            type="button"
            variant="secondary"
            className="studio-par-touch"
            disabled={actionsDisabled}
            onClick={() => onAction("print")}
          >
            {activeAction === "print" ? "Preparing print…" : "Print / Save PDF"}
          </Button>
        </div>
      )}

      <div className="studio-export-line studio-par-downloads">
        <div
          role="group"
          aria-labelledby={downloadId}
          className="studio-par-download"
        >
          <h3 id={downloadId} className="ui-heading">
            Download
          </h3>
          <div className="studio-par-formats">
            {downloadFormats.map(([format, name, extension]) => (
              <Button
                key={format}
                type="button"
                variant="secondary"
                className="studio-par-touch"
                aria-label={
                  activeAction === format
                    ? undefined
                    : `Download ${name} (.${extension})`
                }
                disabled={actionsDisabled}
                onClick={() => onAction(format)}
              >
                {activeAction === format ? "Downloading…" : name}
              </Button>
            ))}
          </div>
        </div>
        <Button
          type="button"
          className="studio-par-copy studio-par-touch"
          disabled={actionsDisabled}
          onClick={() => onAction("copy-markdown")}
        >
          <StrokeIcon size={14}>
            <path d="M9 9h11v11H9zM5 15H4V4h11v1" />
          </StrokeIcon>
          {activeAction === "copy-markdown" ? "Copying…" : "Copy Markdown"}
        </Button>
      </div>

      {status && (
        <p
          role={status.failed ? "alert" : "status"}
          className={`studio-export-note${status.failed ? " warn" : ""}`}
        >
          {status.message}
        </p>
      )}
    </div>
  );
}
