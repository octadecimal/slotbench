import { Button, IconButton } from "@slotbench/ui/button";
import { useRef } from "react";
import { StudioIcon } from "../../icons.tsx";
import type { ClipStatus } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";
import { ClipList, clipKindMeta, clipSubtext } from "./clip-list.tsx";
import {
  ElementDownloadSummary,
  SceneDownloadSummary,
} from "./download-summary.tsx";
import { EffectPanel } from "./effect-panel.tsx";
import { FramesPanel } from "./frames-panel.tsx";
import { MakeFramesPanel } from "./make-frames-panel.tsx";
import { MomentPanel } from "./moment-panel.tsx";
import { MovementPanel } from "./movement-panel.tsx";
import { SequencePanel } from "./sequence-panel.tsx";

export { clipKindMeta, clipSubtext };

function BrokenClipNotice({
  status,
  standsStillName,
}: {
  readonly status: ClipStatus;
  readonly standsStillName: string | undefined;
}) {
  const first = status.problems[0];
  const extra = status.problems.length - 1;
  return (
    <div className="warnbox">
      <strong>{status.clip.name}</strong> can’t be played.{" "}
      {first ? first.message : "This clip has a problem."}
      {extra > 0
        ? ` (${extra.toString()} more ${extra === 1 ? "problem" : "problems"}.)`
        : ""}
      {standsStillName ? ` ${standsStillName} stands still.` : ""}
    </div>
  );
}

export function DetailsPanel() {
  const studio = useStudio();
  const panelHeadingRef = useRef<HTMLHeadingElement | null>(null);

  if (!studio) return null;

  const {
    docState,
    analysis,
    layout,
    selectedItem,
    select,
    solo,
    canSolo,
    setSolo,
    activeClipId,
    openEffectId,
    openEffect,
    openMovementId,
    openFramesId,
    makeFramesTarget,
    playing,
    playOrToggleClip,
    openSequence,
    openSequenceView,
    createNewSequence,
    clipReturnTarget,
    returnFromClipToSequence,
    checkCommand,
    runCommand,
    removeClipWithToast,
    sequencesUsingClip,
    thumbnailUrl,
    pictureErrors,
    downloadSectionRef,
  } = studio;
  const { sizes } = docState;

  if (makeFramesTarget !== null) {
    return <MakeFramesPanel target={makeFramesTarget} />;
  }

  const openFramesClip =
    openFramesId !== null
      ? docState.motion?.clips.find(
          (c) => c.id === openFramesId && c.kind === "frames",
        )
      : undefined;

  if (openFramesClip && openFramesClip.kind === "frames") {
    return <FramesPanel clip={openFramesClip} />;
  }

  const openEffectClip =
    openEffectId !== null
      ? docState.motion?.clips.find(
          (c) => c.id === openEffectId && c.kind === "effect",
        )
      : undefined;

  if (openEffectClip && openEffectClip.kind === "effect") {
    return <EffectPanel clip={openEffectClip} />;
  }

  const openMovementClip =
    openMovementId !== null
      ? docState.motion?.clips.find(
          (c) => c.id === openMovementId && c.kind === "movement",
        )
      : undefined;

  if (openMovementClip && openMovementClip.kind === "movement") {
    return <MovementPanel clip={openMovementClip} />;
  }

  if (openSequence) {
    return <SequencePanel sequence={openSequence} />;
  }

  if (!selectedItem && studio.activeMoment !== null && !studio.solo) {
    return <MomentPanel />;
  }

  if (!selectedItem) {
    const noneAnimated =
      !analysis.motionUnusable &&
      analysis.movingCount === 0 &&
      !analysis.hasAnyPlayableIdle &&
      analysis.brokenClips.length === 0;

    return (
      <>
        <div className="panel-head">
          <div className="panel-title">
            <h2>{docState.title}</h2>
          </div>
          <p className="panel-sub">
            {analysis.motionUnusable
              ? "The scene is shown at rest."
              : noneAnimated
                ? "Nothing in this scene is animated yet."
                : "Nothing is selected. Click something in the scene or the list."}
          </p>
        </div>
        <div className="panel-body">
          {analysis.motionUnusable ? (
            <section className="panel-sec">
              <div className="warnbox">{analysis.motionUnusable.message}</div>
            </section>
          ) : null}
          {pictureErrors.length > 0 ? (
            <section className="panel-sec">
              <div className="warnbox">
                <strong>{pictureErrors[0]?.label}</strong> can’t be read.
                {pictureErrors.length > 1
                  ? ` (${(pictureErrors.length - 1).toString()} more.)`
                  : ""}{" "}
                {studio.canPlay
                  ? "The rest of the scene plays."
                  : "The scene is shown at rest."}
              </div>
            </section>
          ) : null}
          <section className="panel-sec">
            <div className="panel-sec-h">
              <h3>What moves</h3>
              <span className="spacer" />
              <b className="panel-count">
                {analysis.movingCount.toString()} of{" "}
                {analysis.realItems.length.toString()}
              </b>
            </div>
            {analysis.brokenClips.length > 0 ||
            analysis.unattachedProblems.length > 0 ? (
              <div className="clips">
                {analysis.brokenClips.map(({ item, targetLabel, status }) =>
                  item ? (
                    <button
                      key={`${item.key}:${status.clip.id}`}
                      type="button"
                      className="clip clip-warn"
                      onClick={() => {
                        select(item.target);
                      }}
                    >
                      <span className="pic att" aria-hidden="true">
                        <StudioIcon name="warn" className="clip-warn-icon" />
                      </span>
                      <span className="tx">
                        <b title={`${item.name} · ${status.clip.name}`}>
                          {item.name} · {status.clip.name}
                        </b>
                        <small>This clip can’t be played</small>
                      </span>
                    </button>
                  ) : (
                    <div
                      key={`orphan:${targetLabel}:${status.clip.id}`}
                      className="warnbox"
                    >
                      <strong>
                        {targetLabel} · {status.clip.name}
                      </strong>{" "}
                      can’t be played. {status.problems[0]?.message}
                      {status.problems.length > 1
                        ? ` (${(status.problems.length - 1).toString()} more ${status.problems.length - 1 === 1 ? "problem" : "problems"}.)`
                        : ""}
                    </div>
                  ),
                )}
                {analysis.unattachedProblems.map((prob, idx) => (
                  <div
                    key={`unattached:${prob.code}:${idx.toString()}`}
                    className="warnbox"
                  >
                    {prob.message}
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          <SceneDownloadSummary
            sizes={sizes}
            analysis={analysis}
            hasRigs={(docState.motion?.rigs.length ?? 0) > 0}
            downloadSectionRef={downloadSectionRef}
          />
        </div>
      </>
    );
  }

  const sub =
    selectedItem.target.kind === "scene"
      ? "Clips with no artwork of their own. Each one says where it appears."
      : selectedItem.elementKind === "symbol" && selectedItem.copiesInView > 0
        ? `${selectedItem.kindLabel}. ${selectedItem.copiesInView.toString()} ${selectedItem.copiesInView === 1 ? "copy" : "copies"} in view share these clips`
        : selectedItem.kindLabel;

  const elSizes = sizes.elements[selectedItem.key];
  const clipSizeById = new Map(sizes.clips.map((c) => [c.clipId, c]));
  const thumbUrl = selectedItem.thumbnailId
    ? thumbnailUrl(selectedItem.thumbnailId)
    : undefined;

  return (
    <>
      <div className="panel-head">
        <div className="panel-title">
          {clipReturnTarget ? (
            <Button
              type="button"
              size="small"
              variant="secondary"
              className="panel-back-seq"
              onClick={returnFromClipToSequence}
            >
              <StudioIcon name="back" />
              Back to {clipReturnTarget.sequenceName}
            </Button>
          ) : (
            <IconButton
              type="button"
              size="small"
              className="panel-back"
              label="Back"
              onClick={() => {
                select(null);
              }}
            >
              <StudioIcon name="back" />
            </IconButton>
          )}
          <h2 ref={panelHeadingRef} tabIndex={-1}>
            {selectedItem.name}
          </h2>
          <span className="spacer" />
          {selectedItem.target.kind !== "scene" ? (
            <Button
              type="button"
              variant="secondary"
              size="small"
              className="panel-solo"
              aria-pressed={solo}
              disabled={!canSolo}
              title={
                !canSolo
                  ? `${selectedItem.name} isn’t in this layout`
                  : undefined
              }
              onClick={() => {
                setSolo(!solo);
              }}
            >
              <StudioIcon name="solo" />
              Solo
            </Button>
          ) : null}
        </div>
        <p className="panel-sub">{sub}</p>
      </div>
      <div className="panel-body">
        {!selectedItem.inLayout && selectedItem.target.kind !== "scene" ? (
          <section className="panel-sec">
            <p className="panel-note">
              {selectedItem.name} isn’t in the {layout} layout.
            </p>
          </section>
        ) : null}

        <ClipList
          selectedItem={selectedItem}
          clipSizeById={clipSizeById}
          activeClipId={activeClipId}
          playing={playing}
          thumbUrl={thumbUrl}
          thumbnailUrl={thumbnailUrl}
          panelHeadingRef={panelHeadingRef}
          playOrToggleClip={playOrToggleClip}
          openEffect={openEffect}
          openSequenceView={openSequenceView}
          createNewSequence={createNewSequence}
          checkCommand={checkCommand}
          runCommand={runCommand}
          removeClipWithToast={removeClipWithToast}
          sequencesUsingClip={sequencesUsingClip}
        />

        {selectedItem.brokenClips.length > 0 ? (
          <section className="panel-sec panel-warns">
            {selectedItem.brokenClips.map((status) => (
              <BrokenClipNotice
                key={status.clip.id}
                status={status}
                standsStillName={
                  !selectedItem.moves && selectedItem.target.kind !== "scene"
                    ? selectedItem.name
                    : undefined
                }
              />
            ))}
          </section>
        ) : null}

        {elSizes && (elSizes.clipCount > 0 || elSizes.hasRig) ? (
          <ElementDownloadSummary
            selectedItem={selectedItem}
            elSizes={elSizes}
            motionPlayerBytes={sizes.motionPlayerBytes}
          />
        ) : null}

        {!selectedItem.moves && selectedItem.brokenClips.length === 0 ? (
          <section className="panel-sec">
            <p className="panel-note">Nothing here is animated yet.</p>
          </section>
        ) : null}
      </div>
    </>
  );
}
