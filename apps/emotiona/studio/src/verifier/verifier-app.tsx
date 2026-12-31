import { emptyStateClassName } from "@slotbench/ui/empty-state";
import { Status } from "@slotbench/ui/status";
import { Chip, Dot } from "@slotbench/ui/chip";
import { Button, buttonClassName } from "@slotbench/ui/button";
import { panelClassName } from "@slotbench/ui/panel";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, KeyboardEvent } from "react";
import {
  OFFLINE_BOUNDARY,
  computePoolStats,
  verifyArchive,
  type PoolStats,
  type VerificationResult,
} from "@emotiona/consumer";
import { Brand } from "../brand";
import {
  CheckInspectorContent,
  PhoneCheckSheet,
  type VerifierInspectorTab,
} from "./check-inspector";
import {
  defaultSelectedCheck,
  getVerdict,
  listChecks,
  type CheckStageId,
} from "./checks-model";
import { Dropzone } from "./dropzone";
import { MAX_VERIFY_ARCHIVE_BYTES, formatBytes } from "./format";
import { ArchiveFilesPanel } from "./archive-files";
import { PoolPanel } from "./pool";
import { SectionChrome } from "./section-chrome";
import { OfflinePlaytest } from "./offline-playtest";
import {
  RoundCounterOfflinePlaytest,
  RoundCounterPoolPanel,
} from "./round-counter-verifier";
import { RoundReplay } from "./round-replay";
import { BUNDLED_SAMPLES, type BundledSample } from "./samples";
import { Scorecard } from "./scorecard";
import { useIsPhone } from "./use-is-phone";
import {
  CheckIcon,
  CloseIcon,
  OfflineIcon,
  PanelIcon,
  UploadIcon,
} from "./verifier-icons";
import { VisualKitProvider } from "./visual-kit";

export type VerifierSectionId =
  "checks" | "pool" | "replay" | "playtest" | "files";

const SECTIONS: readonly {
  readonly id: VerifierSectionId;
  readonly label: string;
}[] = [
  { id: "checks", label: "Checks" },
  { id: "pool", label: "Pool" },
  { id: "replay", label: "Round replay" },
  { id: "playtest", label: "Playtest" },
  { id: "files", label: "Files" },
];

const UNAVAILABLE_HEADINGS = {
  pool: "The pool can't be shown",
  replay: "Rounds can't be replayed",
  playtest: "Playtest can't run",
  files: "The files can't be shown",
};

const DEFAULT_TITLE = "Offline Archive Verifier — Emotiona";

interface LoadedArchiveState {
  readonly id: number;
  readonly filename: string;
  readonly byteLength: number;
  readonly sampleId: string | null;
  readonly result: VerificationResult;
  readonly stats: PoolStats | null;
}

function makeClientRejection(message: string): VerificationResult {
  return {
    ok: false,
    error: { stage: "container", message },
    report: {
      ok: false,
      archiveKind: undefined,
      archiveVersion: undefined,
      checks: {
        container: { status: "fail", message },
        digests: { status: "skipped", message: "not reached" },
        canonicalJson: { status: "skipped", message: "not reached" },
        identities: { status: "skipped", message: "not reached" },
        distributionMath: { status: "skipped", message: "not reached" },
        supplements: { status: "skipped", message: "not reached" },
        eventLedger: { status: "skipped", message: "not reached" },
      },
      offlineBoundary: OFFLINE_BOUNDARY,
    },
  };
}

export function VerifierApp() {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const readTokenRef = useRef(0);
  const loadSeqRef = useRef(0);
  const tabRefs = useRef<
    Partial<Record<VerifierSectionId, HTMLButtonElement | null>>
  >({});
  const sheetTriggerRef = useRef<HTMLButtonElement | null>(null);
  const wasSheetVisibleRef = useRef(false);

  const isPhone = useIsPhone();
  const [loaded, setLoaded] = useState<LoadedArchiveState | null>(null);
  const [sectionInspector, setSectionInspector] = useState<HTMLElement | null>(
    null,
  );
  const [playtestDock, setPlaytestDock] = useState<HTMLElement | null>(null);
  const [hasPlaytestControls, setHasPlaytestControls] = useState(false);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [activeSection, setActiveSection] =
    useState<VerifierSectionId>("checks");
  const [selectedStage, setSelectedStage] = useState<CheckStageId>("container");
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] =
    useState<VerifierInspectorTab>("check");
  const [phoneSheetOpen, setPhoneSheetOpen] = useState(false);
  const [selectedPoolIndex, setSelectedPoolIndex] = useState(0);

  useEffect(() => {
    return () => {
      readTokenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (loaded === null) {
      document.title = DEFAULT_TITLE;
      return;
    }
    const verdict = getVerdict(loaded.result);
    if (verdict.tone === "failed") {
      document.title = `Verification failed — ${DEFAULT_TITLE}`;
    } else if (verdict.tone === "development") {
      document.title = `Development archive — ${DEFAULT_TITLE}`;
    } else {
      document.title = `Verified archive — ${DEFAULT_TITLE}`;
    }
    return () => {
      document.title = DEFAULT_TITLE;
    };
  }, [loaded]);

  const commitResult = useCallback(
    (
      filename: string,
      byteLength: number,
      result: VerificationResult,
      sampleId: string | null,
    ): void => {
      const nextId = loadSeqRef.current + 1;
      loadSeqRef.current = nextId;
      const checks = listChecks(result.report);
      const stats =
        result.ok && result.archive.kind !== "round-counter-package"
          ? computePoolStats(result.archive)
          : null;
      setLoaded({
        id: nextId,
        filename,
        byteLength,
        sampleId,
        result,
        stats,
      });
      setActiveSection("checks");
      setSelectedStage(defaultSelectedCheck(checks, result.ok));
      setInspectorOpen(true);
      setInspectorTab("check");
      setPhoneSheetOpen(false);
      setSelectedPoolIndex(0);
    },
    [],
  );

  const handleClear = useCallback((): void => {
    readTokenRef.current += 1;
    setReading(false);
    setDragging(false);
    setLoaded(null);
    setActiveSection("checks");
    setPhoneSheetOpen(false);
    setInspectorTab("check");
    setSelectedPoolIndex(0);
  }, []);

  const processFile = useCallback(
    async (file: File): Promise<void> => {
      const token = readTokenRef.current + 1;
      readTokenRef.current = token;
      // Clear any previous archive immediately so stale state never remains
      // while a replacement file is being read or if it fails.
      setLoaded(null);
      setActiveSection("checks");
      setPhoneSheetOpen(false);
      setSelectedPoolIndex(0);

      if (file.size === 0) {
        setReading(false);
        commitResult(
          file.name,
          file.size,
          makeClientRejection("Selected file is empty (0 bytes)."),
          null,
        );
        return;
      }
      if (file.size > MAX_VERIFY_ARCHIVE_BYTES) {
        setReading(false);
        commitResult(
          file.name,
          file.size,
          makeClientRejection(
            `Archive (${formatBytes(file.size)}) exceeds the ${formatBytes(MAX_VERIFY_ARCHIVE_BYTES)} offline verifier limit.`,
          ),
          null,
        );
        return;
      }
      setReading(true);
      try {
        const buffer = await file.arrayBuffer();
        if (token !== readTokenRef.current) return;
        const bytes = new Uint8Array(buffer);
        const result = verifyArchive(bytes, {
          maxArchiveBytes: MAX_VERIFY_ARCHIVE_BYTES,
        });
        commitResult(file.name, bytes.byteLength, result, null);
      } catch {
        if (token !== readTokenRef.current) return;
        commitResult(
          file.name,
          file.size,
          makeClientRejection("Could not read the selected file from disk."),
          null,
        );
      } finally {
        if (token === readTokenRef.current) {
          setReading(false);
        }
        if (inputRef.current) {
          inputRef.current.value = "";
        }
      }
    },
    [commitResult],
  );

  function handleInputChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    void processFile(file);
  }

  function handleChooseFile(): void {
    inputRef.current?.click();
  }

  function handleLoadSample(sample: BundledSample): void {
    readTokenRef.current += 1;
    setReading(false);
    setDragging(false);
    const bytes = sample.getBytes();
    const result = verifyArchive(bytes, {
      maxArchiveBytes: MAX_VERIFY_ARCHIVE_BYTES,
    });
    commitResult(sample.filename, bytes.byteLength, result, sample.id);
  }

  function handleDragOver(event: DragEvent<HTMLElement>): void {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dragging) setDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLElement>): void {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return;
    }
    setDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLElement>): void {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (!file) return;
    void processFile(file);
  }

  function handleSelectStage(
    stage: CheckStageId,
    trigger: HTMLButtonElement,
  ): void {
    setSelectedStage(stage);
    setInspectorTab("check");
    if (isPhone) {
      sheetTriggerRef.current = trigger;
      setPhoneSheetOpen(true);
    } else {
      setInspectorOpen(true);
    }
  }

  const handleClosePhoneSheet = useCallback((): void => {
    setPhoneSheetOpen(false);
  }, []);

  function jumpToReplay(poolIndex: number): void {
    setSelectedPoolIndex(poolIndex);
    setPhoneSheetOpen(false);
    setActiveSection("replay");
  }

  function handleTabListKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const enabled = SECTIONS;
    const currentIndex = enabled.findIndex(
      (section) => section.id === activeSection,
    );
    if (currentIndex < 0) return;

    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % enabled.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + enabled.length) % enabled.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = enabled.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const target = enabled[nextIndex]!;
    setPhoneSheetOpen(false);
    setActiveSection(target.id);
    tabRefs.current[target.id]?.focus();
  }

  const verdict = loaded ? getVerdict(loaded.result) : null;
  const checks = loaded ? listChecks(loaded.result.report) : [];
  const selectedCheck =
    checks.find((row) => row.id === selectedStage) ?? checks[0] ?? null;
  const matchedSample =
    loaded?.sampleId !== null && loaded?.sampleId !== undefined
      ? BUNDLED_SAMPLES.find((sample) => sample.id === loaded.sampleId)
      : undefined;
  const showDesktopInspector = !isPhone && loaded !== null && inspectorOpen;
  const checkDetails =
    activeSection === "checks" || loaded?.result.ok === false;
  const showPlaytestDock =
    isPhone &&
    activeSection === "playtest" &&
    loaded?.result.ok === true &&
    hasPlaytestControls;
  const chrome = {
    isPhone,
    inspector: showDesktopInspector && !checkDetails ? sectionInspector : null,
    dock: showPlaytestDock ? playtestDock : null,
    openInspector: () => setInspectorOpen(true),
    closeInspector: () => setInspectorOpen(false),
  };
  const phoneSheetVisible =
    isPhone &&
    loaded !== null &&
    activeSection === "checks" &&
    phoneSheetOpen &&
    selectedCheck !== null;

  useEffect(() => {
    if (phoneSheetOpen && (!isPhone || activeSection !== "checks")) {
      setPhoneSheetOpen(false);
    }
  }, [phoneSheetOpen, isPhone, activeSection]);

  useEffect(() => {
    const wasVisible = wasSheetVisibleRef.current;
    wasSheetVisibleRef.current = phoneSheetVisible;
    if (!wasVisible || phoneSheetVisible) return;

    const trigger = sheetTriggerRef.current;
    sheetTriggerRef.current = null;
    if (loaded === null) return;

    const active = document.activeElement;
    const focusLost =
      active === null || active === document.body || !active.isConnected;
    if (!focusLost) return;

    if (trigger && trigger.isConnected) {
      trigger.focus();
      return;
    }
    const activeTab = tabRefs.current[activeSection];
    if (activeTab && activeTab.isConnected) {
      activeTab.focus();
    }
  }, [phoneSheetVisible, loaded, activeSection]);

  const isFailed = loaded !== null && !loaded.result.ok;
  const announcement =
    loaded !== null && verdict !== null
      ? `${loaded.filename}: ${verdict.announcement}`
      : "";

  const subtitleParts: string[] = [];
  if (loaded !== null) {
    subtitleParts.push(formatBytes(loaded.byteLength));
    if (loaded.result.report.archiveVersion !== undefined) {
      subtitleParts.push(`archive v${loaded.result.report.archiveVersion}`);
    }
    if (matchedSample !== undefined) {
      subtitleParts.push(matchedSample.label);
    }
    subtitleParts.push("checked in this browser");
  }

  function renderStatusChip() {
    if (verdict === null) return null;
    if (verdict.tone === "failed") {
      return (
        <Chip className="verifier-chip-failed">
          <CloseIcon size={14} className="verifier-chip-danger-icon" />
          <span>{verdict.chipLabel}</span>
        </Chip>
      );
    }
    if (verdict.tone === "development") {
      return (
        <Chip variant="attention">
          <Dot />
          <span>{verdict.chipLabel}</span>
        </Chip>
      );
    }
    return (
      <Chip variant="good">
        <CheckIcon size={14} />
        <span>{verdict.chipLabel}</span>
      </Chip>
    );
  }

  function renderSectionTabs() {
    return (
      <div
        className={
          isPhone
            ? "ui-strip verifier-phone-strip"
            : "ui-segments verifier-desktop-segments"
        }
        role="tablist"
        aria-label="Verifier sections"
        onKeyDown={handleTabListKeyDown}
      >
        {SECTIONS.map((section) => {
          const selected = activeSection === section.id;
          return (
            <button
              key={section.id}
              ref={(node) => {
                tabRefs.current[section.id] = node;
              }}
              id={`verifier-tab-${section.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`verifier-panel-${section.id}`}
              onClick={() => {
                setPhoneSheetOpen(false);
                setActiveSection(section.id);
              }}
            >
              {section.label}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className={`verifier-shell${loaded ? " is-loaded" : " is-empty"}${showDesktopInspector ? " has-inspector" : ""}${isPhone ? " is-phone" : ""}`}
    >
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept=".tar,application/x-tar"
        className="verifier-file-input"
        tabIndex={-1}
        onChange={handleInputChange}
        aria-label="Choose an Emotiona .tar archive"
      />

      <div
        className="verifier-sr-only"
        role={isFailed ? "alert" : "status"}
        aria-live={isFailed ? "assertive" : "polite"}
        aria-atomic="true"
      >
        {announcement}
      </div>

      <header className="verifier-top">
        <Brand />
        <Chip className="verifier-top-badge">Offline verifier</Chip>
        <span className="verifier-spacer" />
        {!isPhone && (
          <Chip className="verifier-offline-chip">
            <OfflineIcon size={14} />
            <span>Runs in this browser · nothing is uploaded</span>
          </Chip>
        )}
        <a
          className={buttonClassName({
            variant: "secondary",
            className: "verifier-signin-link",
          })}
          href="/sign-in"
        >
          {isPhone ? "Sign in" : "Sign in to Studio"}
        </a>
      </header>

      {loaded === null ? (
        <Dropzone
          isPhone={isPhone}
          reading={reading}
          dragging={dragging}
          onChooseFile={handleChooseFile}
          onLoadSample={handleLoadSample}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        />
      ) : (
        <>
          {isPhone && renderSectionTabs()}

          <main
            className={`verifier-main${dragging ? " is-dragging" : ""}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {!isPhone && (
              <div className="verifier-shead">
                <div className="verifier-shead-copy">
                  <div className="verifier-shead-title-row">
                    <h1 className="ui-title verifier-shead-filename">
                      {loaded.filename}
                    </h1>
                    {renderStatusChip()}
                  </div>
                  <div className="verifier-shead-sub">
                    {subtitleParts.join(" · ")}
                  </div>
                </div>
                <div className="verifier-shead-actions">
                  <Button type="button" onClick={handleClear}>
                    Clear
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={handleChooseFile}
                  >
                    <UploadIcon size={14} />
                    <span>Load another</span>
                  </Button>
                </div>
              </div>
            )}

            <div className="verifier-work">
              {!isPhone && (
                <div className="verifier-section-bar">
                  {renderSectionTabs()}
                  {!inspectorOpen && (
                    <Button
                      type="button"
                      className="verifier-reopen-insp"
                      onClick={() => setInspectorOpen(true)}
                    >
                      <PanelIcon size={14} />
                      <span>Inspector</span>
                    </Button>
                  )}
                </div>
              )}

              {isPhone && activeSection !== "checks" && (
                <div className="verifier-phone-file-bar ui-label">
                  <span className="verifier-trunc">{loaded.filename}</span>
                  {renderStatusChip()}
                  <span className="verifier-spacer" />
                  <span className="verifier-nowrap">
                    {formatBytes(loaded.byteLength)}
                  </span>
                </div>
              )}

              {loaded.result.ok &&
              (loaded.stats !== null ||
                loaded.result.archive.kind === "round-counter-package") ? (
                <VisualKitProvider
                  key={loaded.id}
                  visualKit={
                    loaded.result.archive.kind === "run-package"
                      ? loaded.result.archive.visualKit
                      : undefined
                  }
                >
                  <SectionChrome.Provider value={chrome}>
                    {activeSection === "checks" && (
                      <div
                        id="verifier-panel-checks"
                        role="tabpanel"
                        aria-labelledby="verifier-tab-checks"
                        className="verifier-tabpanel"
                      >
                        <Scorecard
                          filename={loaded.filename}
                          byteLength={loaded.byteLength}
                          result={loaded.result}
                          stats={loaded.stats}
                          selectedStage={selectedStage}
                          onSelectStage={handleSelectStage}
                          isPhone={isPhone}
                        />
                      </div>
                    )}

                    {activeSection === "pool" && (
                      <div
                        id="verifier-panel-pool"
                        role="tabpanel"
                        aria-labelledby="verifier-tab-pool"
                        className="verifier-tabpanel"
                      >
                        {loaded.result.archive.kind ===
                        "round-counter-package" ? (
                          <RoundCounterPoolPanel
                            archive={loaded.result.archive}
                            onInspectRound={jumpToReplay}
                          />
                        ) : (
                          <PoolPanel
                            archive={loaded.result.archive}
                            stats={loaded.stats!}
                            onInspectRound={jumpToReplay}
                          />
                        )}
                      </div>
                    )}

                    {activeSection === "replay" && (
                      <div
                        id="verifier-panel-replay"
                        role="tabpanel"
                        aria-labelledby="verifier-tab-replay"
                        className="verifier-tabpanel"
                      >
                        <RoundReplay
                          archive={loaded.result.archive}
                          selectedPoolIndex={selectedPoolIndex}
                          onSelectPoolIndex={setSelectedPoolIndex}
                        />
                      </div>
                    )}

                    <div
                      id="verifier-panel-playtest"
                      role="tabpanel"
                      aria-labelledby="verifier-tab-playtest"
                      className="verifier-tabpanel"
                      hidden={activeSection !== "playtest"}
                    >
                      {loaded.result.archive.kind ===
                      "round-counter-package" ? (
                        <RoundCounterOfflinePlaytest
                          archive={loaded.result.archive}
                          onInspectRound={jumpToReplay}
                        />
                      ) : (
                        <OfflinePlaytest
                          archive={loaded.result.archive}
                          stats={loaded.stats!}
                          onInspectRound={jumpToReplay}
                          visible={activeSection === "playtest"}
                          onControlsAvailable={setHasPlaytestControls}
                        />
                      )}
                    </div>

                    {activeSection === "files" && (
                      <div
                        id="verifier-panel-files"
                        role="tabpanel"
                        aria-labelledby="verifier-tab-files"
                        className="verifier-tabpanel"
                      >
                        <ArchiveFilesPanel
                          files={loaded.result.archive.files}
                        />
                      </div>
                    )}
                  </SectionChrome.Provider>
                </VisualKitProvider>
              ) : activeSection === "checks" ? (
                <div
                  id="verifier-panel-checks"
                  role="tabpanel"
                  aria-labelledby="verifier-tab-checks"
                  className="verifier-tabpanel"
                >
                  <Scorecard
                    key={loaded.id}
                    filename={loaded.filename}
                    byteLength={loaded.byteLength}
                    result={loaded.result}
                    stats={null}
                    selectedStage={selectedStage}
                    onSelectStage={handleSelectStage}
                    isPhone={isPhone}
                  />
                </div>
              ) : (
                <div
                  id={"verifier-panel-" + activeSection}
                  role="tabpanel"
                  aria-labelledby={"verifier-tab-" + activeSection}
                  className="verifier-tabpanel verifier-unavailable"
                >
                  <div
                    className={panelClassName({
                      className: "verifier-failed-panel",
                    })}
                  >
                    <div className={emptyStateClassName()}>
                      <Status
                        status="failed"
                        className="verifier-verdict-status"
                      />
                      <h2 className="ui-heading">
                        {UNAVAILABLE_HEADINGS[activeSection]}
                      </h2>
                      <p className="verifier-text-secondary">
                        {checks.find((check) => check.status === "fail")
                          ?.message ?? "Verification failed for this archive."}
                      </p>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setActiveSection("checks");
                          tabRefs.current.checks?.focus();
                        }}
                      >
                        See the checks
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </main>

          {showDesktopInspector && checkDetails && selectedCheck !== null && (
            <aside
              className="verifier-inspector"
              aria-label="Verification check details"
            >
              <CheckInspectorContent
                check={selectedCheck}
                result={loaded.result}
                byteLength={loaded.byteLength}
                stats={loaded.stats}
                activeTab={inspectorTab}
                onTabChange={setInspectorTab}
                onClose={() => setInspectorOpen(false)}
                onReplayFirstRound={
                  loaded.result.ok ? () => jumpToReplay(0) : undefined
                }
              />
            </aside>
          )}

          {showDesktopInspector && !checkDetails && (
            <aside
              ref={setSectionInspector}
              className="verifier-inspector"
              aria-label="Section details"
            />
          )}

          {isPhone && showPlaytestDock && (
            <div
              ref={setPlaytestDock}
              className="verifier-dock verifier-spin-dock"
            />
          )}
          {isPhone && !showPlaytestDock && (
            <div className="verifier-dock">
              <Button
                type="button"
                variant="secondary"
                className="verifier-dock-primary"
                onClick={handleChooseFile}
              >
                <UploadIcon size={14} />
                <span>Load another</span>
              </Button>
              <Button type="button" onClick={handleClear}>
                Clear
              </Button>
            </div>
          )}

          {isPhone && selectedCheck !== null && (
            <PhoneCheckSheet
              open={phoneSheetVisible}
              check={selectedCheck}
              result={loaded.result}
              byteLength={loaded.byteLength}
              stats={loaded.stats}
              activeTab={inspectorTab}
              onTabChange={setInspectorTab}
              onClose={handleClosePhoneSheet}
              onReplayFirstRound={
                loaded.result.ok ? () => jumpToReplay(0) : undefined
              }
            />
          )}
        </>
      )}
    </div>
  );
}
