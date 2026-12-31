import {
  FRAMES_DEFAULTS,
  FRAMES_SUBJECT_MAX_CHARS,
  SCENE_ART_EXAMPLES,
  SCENE_ART_FIELD_MAX_CHARS,
  freeFramesClipName,
  type FramesKind,
} from "@slotbench/animatica-document";
import { Button, IconButton } from "@slotbench/ui/button";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";
import { StudioIcon } from "../../icons.tsx";
import {
  fetchPictureMakerState,
  OFFERED_FRAMES_KINDS,
  resumePictureMaker,
  retryPictureMakerVersion,
  startPictureMaker,
  stopPictureMaker,
  type PictureMakerRunView,
  type PictureMakerStateView,
  type PictureMakerVersionView,
} from "../../storage.ts";
import { useStudio, type MakeFramesTarget } from "../../studio-context.tsx";
import { formatKb, formatMb } from "./format-sizes.ts";

const KIND_COPY: Record<
  FramesKind,
  {
    readonly question: string;
    readonly placeholder: string;
    readonly picks: readonly string[];
    readonly kindNote: string;
    readonly fallbackBad: string;
  }
> = {
  turn: {
    question: "What turns?",
    placeholder: "A gold coin with a honeycomb on it",
    picks: ["A silver coin with a bee", "A blue gem", "A golden star"],
    kindNote: "one picture, turned all the way round.",
    fallbackBad: "It was cut off at the edge.",
  },
  burst: {
    question: "What bursts?",
    placeholder: "Honey splashing out from the middle",
    picks: ["Golden sparks flying out", "A puff of dust", "Petals scattering"],
    kindNote: "a few pictures that fade out at the end.",
    fallbackBad: "It hardly moved.",
  },
};

function runSessionKey(sceneTitle: string): string {
  return `animatica:pm-run:${sceneTitle}`;
}

function readKnownRunId(sceneTitle: string): string | undefined {
  try {
    const raw = window.sessionStorage.getItem(runSessionKey(sceneTitle));
    return raw && raw.length > 0 ? raw : undefined;
  } catch {
    return undefined;
  }
}

function writeKnownRunId(sceneTitle: string, runId: string | null): void {
  try {
    if (runId === null) {
      window.sessionStorage.removeItem(runSessionKey(sceneTitle));
    } else {
      window.sessionStorage.setItem(runSessionKey(sceneTitle), runId);
    }
  } catch {
    // Ignore sessionStorage failures.
  }
}

function CandidateSheetThumb({
  version,
}: {
  readonly version: PictureMakerVersionView;
}) {
  if (!version.previewUrl) return null;
  const cols = Math.max(1, version.columns ?? 1);
  const count = Math.max(1, version.count ?? 1);
  const rows = Math.max(1, Math.ceil(count / cols));
  return (
    <span className="cand-thumb" aria-hidden="true">
      <img
        src={version.previewUrl}
        alt=""
        style={{
          width: `${(cols * 100).toString()}%`,
          height: `${(rows * 100).toString()}%`,
        }}
      />
    </span>
  );
}

export function MakeFramesPanel({
  target,
}: {
  readonly target: MakeFramesTarget;
}) {
  const studio = useStudio();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const stopBtnRef = useRef<HTMLButtonElement | null>(null);
  const resumeBtnRef = useRef<HTMLButtonElement | null>(null);
  const stoppedBoxRef = useRef<HTMLDivElement | null>(null);
  const statusHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const firstReadyCandRef = useRef<HTMLButtonElement | null>(null);
  const styleInputRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingFocusRef = useRef<"stop" | "stopped" | "style" | null>(null);
  const prevWaitingRef = useRef(false);
  const kind = target.kind;
  const copy = KIND_COPY[kind];
  const sceneTitle = studio?.docState.title ?? "";
  const initialName = studio
    ? freeFramesClipName(
        studio.docState.motion,
        target.forEffectId ? "coin" : FRAMES_DEFAULTS[kind].defaultName,
      )
    : FRAMES_DEFAULTS[kind].defaultName;

  const [clipName, setClipName] = useState(initialName);
  const [subject, setSubject] = useState("");
  const [styleInput, setStyleInput] = useState(studio?.sceneArtStyle ?? "");
  const [editingStyle, setEditingStyle] = useState(!studio?.sceneArtStyle);
  const [pmState, setPmState] = useState<PictureMakerStateView | null>(null);
  const [knownRunId, setKnownRunId] = useState<string | undefined>(() =>
    sceneTitle ? readKnownRunId(sceneTitle) : undefined,
  );
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const [queuedStartPending, setQueuedStartPending] = useState(false);
  const [restartedBanner, setRestartedBanner] = useState(false);

  const knownRunIdRef = useRef(knownRunId);
  knownRunIdRef.current = knownRunId;
  const hasTouchedFormRef = useRef(false);
  const pendingStartRef = useRef<
    Parameters<typeof startPictureMaker>[0] | null
  >(null);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [kind, target.forEffectId]);

  useEffect(() => {
    if (studio?.sceneArtStyle && !editingStyle) {
      setStyleInput(studio.sceneArtStyle);
    }
  }, [editingStyle, studio?.sceneArtStyle]);

  const syncFromState = useCallback(
    (next: PictureMakerStateView) => {
      setPmState(next);
      if (next.restarted && next.run === null) {
        setRestartedBanner(true);
      }
      const run = next.run;
      const matchesTarget =
        run !== null &&
        run.kind === kind &&
        (run.forEffectId ?? undefined) === target.forEffectId;
      const ownRun =
        run !== null &&
        OFFERED_FRAMES_KINDS[run.kind] &&
        (knownRunIdRef.current === run.runId
          ? run.status === "running" ||
            run.status === "waiting-queue" ||
            matchesTarget
          : knownRunIdRef.current === undefined &&
            !hasTouchedFormRef.current &&
            run.status !== "running" &&
            run.status !== "waiting-queue" &&
            matchesTarget);
      if (ownRun) {
        if (knownRunIdRef.current !== run.runId) {
          knownRunIdRef.current = run.runId;
          setKnownRunId(run.runId);
          if (sceneTitle) writeKnownRunId(sceneTitle, run.runId);
        }
        setClipName(run.clipName);
        setSubject(run.subject);
        if (run.style) {
          setStyleInput(run.style);
          setEditingStyle(false);
        }
        setSelectedIndex((prev) => {
          if (prev !== null && run.versions[prev]?.status === "ready") {
            return prev;
          }
          // Finding 14: a stopped set NEVER chooses a version by itself.
          if (run.status === "ready") {
            const firstReady = run.versions.find((v) => v.status === "ready");
            return firstReady ? firstReady.index : null;
          }
          return null;
        });
      }
    },
    [kind, sceneTitle, target.forEffectId],
  );

  const pollState = useCallback(async () => {
    const polledRunId = knownRunIdRef.current;
    try {
      const next = await fetchPictureMakerState(polledRunId);
      if (polledRunId === knownRunIdRef.current) syncFromState(next);
    } catch {
      // Keep the last picture maker state until the next successful poll.
    }
  }, [syncFromState]);

  const submitStart = useCallback(
    async (
      request: Parameters<typeof startPictureMaker>[0],
      expectedRunId?: string | null,
    ) => {
      hasTouchedFormRef.current = true;
      setRestartedBanner(false);
      pendingStartRef.current = request;
      setSubmitting(true);
      setQueuedStartPending(false);
      try {
        const res = await startPictureMaker(request, expectedRunId);
        if (res.ok) {
          knownRunIdRef.current = res.run.runId;
          setKnownRunId(res.run.runId);
          if (sceneTitle) writeKnownRunId(sceneTitle, res.run.runId);
          setPmState({
            configured: true,
            hostState: res.run.status === "waiting-queue" ? "busy" : "ready",
            run: res.run,
          });
        } else if (res.why === "busy") {
          if (res.run && res.run.runId !== knownRunIdRef.current) {
            knownRunIdRef.current = undefined;
            setKnownRunId(undefined);
            if (sceneTitle) writeKnownRunId(sceneTitle, null);
          }
          setPmState({
            configured: true,
            hostState: "busy",
            run: res.run ?? null,
          });
          setQueuedStartPending(true);
          return;
        } else if (res.why === "away") {
          void pollState();
        } else {
          setActionError(res.message);
        }
      } catch {
        setActionError("Could not reach the studio’s server.");
      } finally {
        setSubmitting(false);
      }
      pendingStartRef.current = null;
    },
    [pollState, sceneTitle],
  );

  useEffect(() => {
    void pollState();
  }, [pollState]);

  // Determine whether the server currently holds our run or another tab's busy run.
  const serverRun = pmState?.run ?? null;
  const serverRunMatchesTarget =
    serverRun !== null &&
    serverRun.kind === kind &&
    (serverRun.forEffectId ?? undefined) === target.forEffectId;
  const isOwnRun =
    serverRun !== null &&
    OFFERED_FRAMES_KINDS[serverRun.kind] &&
    knownRunId === serverRun.runId &&
    (serverRun.status === "running" ||
      serverRun.status === "waiting-queue" ||
      serverRunMatchesTarget);

  const ownRun: PictureMakerRunView | null = isOwnRun ? serverRun : null;
  const otherTabBusy =
    serverRun !== null &&
    !isOwnRun &&
    (serverRun.status === "running" || serverRun.status === "waiting-queue");

  const isHostBusy =
    otherTabBusy ||
    ownRun?.status === "waiting-queue" ||
    (pmState?.hostState === "busy" && ownRun === null && queuedStartPending);

  const isWaiting =
    ownRun?.status === "running" ||
    ownRun?.status === "waiting-queue" ||
    otherTabBusy ||
    queuedStartPending;

  const isStopped =
    ownRun?.status === "stopped" || (ownRun === null && restartedBanner);

  const isAway =
    ownRun === null &&
    !otherTabBusy &&
    !restartedBanner &&
    pmState !== null &&
    (!pmState.configured || pmState.hostState === "away");

  const showCandidatesSection =
    ownRun !== null || otherTabBusy || queuedStartPending || restartedBanner;

  // Poll while waiting or busy; never stop the run on unmount (leaving the panel does not stop it).
  useEffect(() => {
    if (!isWaiting) return;
    const timer = window.setInterval(() => {
      void pollState();
    }, 350);
    return () => {
      window.clearInterval(timer);
    };
  }, [isWaiting, pollState]);

  useEffect(() => {
    const request = pendingStartRef.current;
    if (!queuedStartPending || submitting || !request || !pmState) return;
    if (pmState.hostState === "busy") return;
    const run = pmState.run;
    if (
      pmState.hostState === "ready" &&
      (run === null || !OFFERED_FRAMES_KINDS[run.kind])
    ) {
      pendingFocusRef.current = "stop";
      void submitStart(request, run?.runId ?? null);
    } else {
      pendingStartRef.current = null;
      setQueuedStartPending(false);
    }
  }, [pmState, queuedStartPending, submitStart, submitting]);

  // Audition selected candidate live on the existing Pixi canvas; clear on unmount.
  const selectedVersion =
    ownRun && selectedIndex !== null
      ? ownRun.versions[selectedIndex]
      : undefined;
  const setCandidatePreview = studio?.setCandidatePreview;

  useEffect(() => {
    if (!setCandidatePreview) return;
    if (
      selectedVersion &&
      selectedVersion.status === "ready" &&
      selectedVersion.previewUrl !== undefined &&
      selectedVersion.count !== undefined &&
      selectedVersion.columns !== undefined &&
      selectedVersion.fps !== undefined &&
      selectedVersion.size !== undefined
    ) {
      setCandidatePreview({
        url: selectedVersion.previewUrl,
        count: selectedVersion.count,
        columns: selectedVersion.columns,
        fps: selectedVersion.fps,
        repeat: (ownRun?.kind ?? kind) === "turn",
        size: selectedVersion.size,
      });
    } else {
      setCandidatePreview(null);
    }
  }, [kind, ownRun?.kind, selectedVersion, setCandidatePreview]);

  useEffect(() => {
    return () => {
      setCandidatePreview?.(null);
    };
  }, [setCandidatePreview]);

  // Finding 14: keep focus on what takes a disappearing control's place, never dropping to BODY
  // and never stealing focus away while the person is working elsewhere.
  useEffect(() => {
    const active = document.activeElement;
    const lostToBody = active === null || active === document.body;
    const pending = pendingFocusRef.current;

    if (pending === "style" && editingStyle && styleInputRef.current) {
      pendingFocusRef.current = null;
      styleInputRef.current.focus({ preventScroll: true });
    } else if (pending === "stop" && isWaiting) {
      pendingFocusRef.current = null;
      (
        stopBtnRef.current ??
        statusHeadingRef.current ??
        headingRef.current
      )?.focus({ preventScroll: true });
    } else if (pending === "stopped" && isStopped) {
      pendingFocusRef.current = null;
      (
        resumeBtnRef.current ??
        stoppedBoxRef.current ??
        firstReadyCandRef.current ??
        headingRef.current
      )?.focus({ preventScroll: true });
    } else if (prevWaitingRef.current && !isWaiting && lostToBody) {
      (
        firstReadyCandRef.current ??
        resumeBtnRef.current ??
        stoppedBoxRef.current ??
        headingRef.current
      )?.focus({ preventScroll: true });
    } else if (submitting && lostToBody) {
      (statusHeadingRef.current ?? headingRef.current)?.focus({
        preventScroll: true,
      });
    }
    prevWaitingRef.current = isWaiting;
  }, [editingStyle, isStopped, isWaiting, ownRun?.status, submitting]);

  if (!studio) return null;

  const { docState, closeMakeFrames, keepCandidateVersion, saveSceneArtStyle } =
    studio;

  const effectiveStyle = editingStyle
    ? styleInput.trim()
    : (studio.sceneArtStyle ?? styleInput.trim());

  const canSubmit =
    !isWaiting &&
    !isAway &&
    !submitting &&
    subject.trim().length > 0 &&
    effectiveStyle.length > 0;

  const handleStart = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    setActionError(null);
    pendingFocusRef.current = "stop";
    setSelectedIndex(null);
    saveSceneArtStyle(effectiveStyle);
    setEditingStyle(false);
    headingRef.current?.focus({ preventScroll: true });
    await submitStart({
      kind,
      clipName: clipName.trim() || FRAMES_DEFAULTS[kind].defaultName,
      subject: subject.trim(),
      style: effectiveStyle,
      ...(target.forEffectId !== undefined
        ? { forEffectId: target.forEffectId }
        : {}),
    });
  };

  const handleStop = async () => {
    if (!ownRun) return;
    setActionError(null);
    pendingFocusRef.current = "stopped";
    const res = await stopPictureMaker(ownRun.runId);
    if (res.ok) {
      setPmState((prev) => (prev ? { ...prev, run: res.run } : null));
    }
  };

  const handleResume = async () => {
    if (!ownRun) return;
    setActionError(null);
    pendingFocusRef.current = "stop";
    const res = await resumePictureMaker(ownRun.runId);
    if (res.ok) {
      setPmState((prev) => (prev ? { ...prev, run: res.run } : null));
    } else if (res.why === "away") {
      pendingFocusRef.current = null;
      void pollState();
    } else {
      pendingFocusRef.current = null;
      setActionError(res.message);
    }
  };

  const handleRetry = async (index: number) => {
    if (!ownRun) return;
    setActionError(null);
    pendingFocusRef.current = "stop";
    const res = await retryPictureMakerVersion(ownRun.runId, index);
    if (res.ok) {
      setPmState((prev) => (prev ? { ...prev, run: res.run } : null));
    } else {
      pendingFocusRef.current = null;
      setActionError(res.message);
    }
  };

  const handleKeep = async () => {
    if (!ownRun || selectedIndex === null || keeping) return;
    setActionError(null);
    setKeeping(true);
    const res = await keepCandidateVersion({
      runId: ownRun.runId,
      index: selectedIndex,
      clipName: clipName.trim() || ownRun.clipName,
      style: ownRun.style,
    });
    setKeeping(false);
    if (res.ok) {
      if (sceneTitle) writeKnownRunId(sceneTitle, null);
      setKnownRunId(undefined);
    } else {
      setActionError(res.message);
    }
  };

  const versions: readonly PictureMakerVersionView[] =
    ownRun?.versions ??
    [0, 1, 2, 3].map((i) => ({
      index: i,
      seed: 0,
      status: "pending" as const,
    }));

  const readyCount = versions.filter((v) => v.status === "ready").length;
  const failedCount = versions.filter((v) => v.status === "failed").length;
  const settledCount = readyCount + failedCount;
  const remainingCount = 4 - settledCount;

  const sectionHeading = isHostBusy
    ? "Waiting for its turn"
    : isWaiting
      ? `${settledCount.toString()} of 4 ready. You can keep working`
      : isStopped
        ? `${readyCount.toString()} of 4 made`
        : failedCount > 0
          ? `${readyCount.toString()} ${readyCount === 1 ? "version" : "versions"}, ${failedCount.toString()} failed`
          : `${readyCount.toString()} versions ready`;

  const totalBytes =
    docState.sizes.totalBytes === "not-known"
      ? undefined
      : docState.sizes.totalBytes;
  const budgetBytes = docState.sizes.budgetBytes;

  const showFooter = showCandidatesSection && !isWaiting;

  return (
    <>
      <div className="panel-head">
        <div className="panel-title">
          <IconButton
            type="button"
            size="small"
            className="panel-back"
            label="Back"
            onClick={closeMakeFrames}
          >
            <StudioIcon name="back" />
          </IconButton>
          <h2 ref={headingRef} tabIndex={-1}>
            New clip: {clipName.trim() || "unnamed"}
          </h2>
        </div>
        <p className="panel-sub">
          {target.forEffectName ? (
            <>
              For <b>{target.forEffectName}</b>. Describe the picture, then pick
              a version.
            </>
          ) : (
            "The scene. Describe the picture, then pick a version."
          )}
        </p>
      </div>

      <div className="panel-body make-frames-panel">
        <section className="panel-sec">
          <form
            className="make-frames-form"
            onChange={() => {
              hasTouchedFormRef.current = true;
            }}
            onSubmit={(e) => {
              void handleStart(e);
            }}
          >
            <label>
              <span className="eyebrow make-label">Name</span>
              <input
                className="field mono"
                id="g-name"
                value={clipName}
                autoComplete="off"
                onChange={(e) => {
                  setClipName(e.currentTarget.value);
                }}
              />
            </label>

            <label>
              <span className="eyebrow make-label">{copy.question}</span>
              <textarea
                className="field"
                id="g-text"
                rows={showCandidatesSection ? 2 : 3}
                maxLength={FRAMES_SUBJECT_MAX_CHARS}
                placeholder={copy.placeholder}
                value={subject}
                onChange={(e) => {
                  setSubject(e.currentTarget.value);
                }}
              />
            </label>

            {!showCandidatesSection ? (
              <div className="picks">
                {copy.picks.map((pick) => (
                  <button
                    key={pick}
                    type="button"
                    onClick={() => {
                      hasTouchedFormRef.current = true;
                      setSubject(pick);
                    }}
                  >
                    {pick}
                  </button>
                ))}
              </div>
            ) : null}

            <div className="note make-kind-note">
              <StudioIcon name="frames" className="ic" />
              <span>
                Will be made as <b>Frames</b>: {copy.kindNote}
              </span>
            </div>

            {editingStyle || !effectiveStyle ? (
              <>
                <label>
                  <span className="eyebrow make-label">
                    How is this scene drawn?
                  </span>
                  <textarea
                    ref={styleInputRef}
                    className="field"
                    id="g-style"
                    rows={2}
                    maxLength={SCENE_ART_FIELD_MAX_CHARS}
                    placeholder="Style, light, contrast, outlines"
                    value={styleInput}
                    onChange={(e) => {
                      setStyleInput(e.currentTarget.value);
                    }}
                  />
                </label>
                <div className="picks">
                  {SCENE_ART_EXAMPLES.map(([label, text]) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => {
                        hasTouchedFormRef.current = true;
                        setStyleInput(text);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="note">
                  Asked once for each scene, so new pictures belong to it.
                </p>
              </>
            ) : (
              <div className="stl">
                <span className="eyebrow">Drawn like this scene</span>
                <Button
                  type="button"
                  size="small"
                  onClick={() => {
                    hasTouchedFormRef.current = true;
                    pendingFocusRef.current = "style";
                    setStyleInput(effectiveStyle);
                    setEditingStyle(true);
                  }}
                >
                  Change
                </Button>
                <p>{effectiveStyle}</p>
              </div>
            )}

            {isAway ? (
              <div className="warnbox" role="status">
                <b>The picture maker doesn’t answer.</b> Clips you already have
                still play, and you can change them.
              </div>
            ) : null}

            {actionError ? (
              <div className="warnbox" role="alert">
                {actionError}
              </div>
            ) : null}

            <div className="make-actions">
              <Button
                type="submit"
                variant={
                  (showCandidatesSection && !isWaiting) || isAway
                    ? "secondary"
                    : "primary"
                }
                disabled={!canSubmit}
              >
                <StudioIcon name="spark" className="ic" />
                {isHostBusy
                  ? "Waiting…"
                  : isWaiting
                    ? "Making…"
                    : showCandidatesSection
                      ? "Make 4 more"
                      : "Make 4 versions"}
              </Button>
              {isWaiting && ownRun ? (
                <Button
                  ref={stopBtnRef}
                  type="button"
                  onClick={() => {
                    void handleStop();
                  }}
                >
                  Stop
                </Button>
              ) : null}
              {isAway ? (
                <Button
                  type="button"
                  onClick={() => {
                    void pollState();
                  }}
                >
                  Check again
                </Button>
              ) : null}
            </div>
          </form>
        </section>

        {showCandidatesSection ? (
          <section className="panel-sec">
            <div className="panel-sec-h">
              <h3 ref={statusHeadingRef} tabIndex={-1}>
                {sectionHeading}
              </h3>
              <span className="spacer" />
              {isWaiting && !isHostBusy && remainingCount > 0 ? (
                <span role="status">
                  about {(remainingCount * 20).toString()} s left
                </span>
              ) : null}
            </div>

            {isHostBusy ? (
              <p className="note" style={{ marginBottom: "8px" }}>
                The picture maker is making something else.
                {ownRun?.status === "waiting-queue"
                  ? " This starts by itself afterwards."
                  : null}
              </p>
            ) : null}

            {isStopped ? (
              <div
                ref={stoppedBoxRef}
                tabIndex={-1}
                className="warnbox"
                style={{ marginBottom: "8px" }}
              >
                {ownRun?.stopReason === "user" ? (
                  <>
                    <b>Stopped.</b> What was ready is kept.
                  </>
                ) : (
                  <>
                    <b>The connection to the picture maker broke off.</b> What
                    was ready is kept. Nothing is sent again by itself.
                  </>
                )}
                {ownRun && remainingCount > 0 ? (
                  <Button
                    ref={resumeBtnRef}
                    type="button"
                    size="small"
                    variant="secondary"
                    className="make-resume-btn"
                    onClick={() => {
                      void handleResume();
                    }}
                  >
                    Make the other {remainingCount.toString()}
                  </Button>
                ) : null}
              </div>
            ) : null}

            <div className="cands">
              {(() => {
                const firstReadyIdx = versions.findIndex(
                  (item) => item.status === "ready",
                );
                return versions.map((v, i) => {
                  if (v.status === "ready") {
                    const active = selectedIndex === i;
                    return (
                      <button
                        key={i}
                        ref={
                          i === firstReadyIdx ? firstReadyCandRef : undefined
                        }
                        type="button"
                        className="cand"
                        aria-pressed={active}
                        onClick={() => {
                          setSelectedIndex(i);
                        }}
                      >
                        <span className="pic" data-on="Playing in the scene">
                          <CandidateSheetThumb version={v} />
                        </span>
                        <span className="cap">
                          <b>Version {(i + 1).toString()}</b>
                          <span className="muted">
                            {(v.count ?? 0).toString()} pictures · adds{" "}
                            {v.bytes !== undefined
                              ? formatKb(v.bytes)
                              : "not known"}
                          </span>
                        </span>
                      </button>
                    );
                  }
                  if (v.status === "failed") {
                    return (
                      <div key={i} className="cand fail">
                        <div className="pic" aria-hidden="true">
                          <StudioIcon name="warn" className="ic" />
                        </div>
                        <div className="cap">
                          <b className="bad">
                            <StudioIcon name="warn" className="ic" />
                            Didn’t work
                          </b>
                          <span className="muted">
                            {v.error ?? copy.fallbackBad}
                          </span>
                          <Button
                            type="button"
                            size="small"
                            variant="secondary"
                            className="make-retry-btn"
                            disabled={isWaiting}
                            onClick={() => {
                              void handleRetry(i);
                            }}
                          >
                            Try again
                          </Button>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={i}
                      className="cand"
                      aria-label={`Version ${(i + 1).toString()}, ${isStopped ? "not made" : "not ready"}`}
                    >
                      <div
                        className={`pic ${isStopped || isHostBusy ? "none" : "skel"}`}
                      />
                      <div className="cap">
                        <b>
                          {isStopped
                            ? "Not made"
                            : isHostBusy
                              ? "Waiting"
                              : v.status === "working"
                                ? "Being drawn"
                                : "Waiting its turn"}
                        </b>
                        <span className="muted">
                          Version {(i + 1).toString()}
                        </span>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          </section>
        ) : (
          <section className="panel-sec">
            <p className="note">
              You see what each version adds to the download before you keep
              one.
            </p>
          </section>
        )}
      </div>

      {showFooter ? (
        <div className="pfoot">
          <Button
            type="button"
            variant="primary"
            disabled={
              keeping || !selectedVersion || selectedVersion.status !== "ready"
            }
            onClick={() => {
              void handleKeep();
            }}
          >
            {target.forEffectName
              ? `Use in ${target.forEffectName}`
              : "Use this version"}
          </Button>
          <span className="note">
            {selectedVersion &&
            selectedVersion.status === "ready" &&
            selectedVersion.bytes !== undefined
              ? totalBytes !== undefined
                ? `Adds ${formatKb(selectedVersion.bytes)}. Game ${formatMb(totalBytes + selectedVersion.bytes)} of ${formatMb(budgetBytes)} MB`
                : `Adds ${formatKb(selectedVersion.bytes)}`
              : "Pick one to see it in the scene"}
          </span>
        </div>
      ) : null}
    </>
  );
}
