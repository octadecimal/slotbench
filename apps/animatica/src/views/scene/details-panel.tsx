import { IconButton } from "@slotbench/ui/button";
import { StudioIcon } from "../../icons.tsx";
import type { ClipStatus } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";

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
  if (!studio) return null;

  const { docState, analysis, selectedItem, select, pictureErrors } = studio;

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
                        <b>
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

  return (
    <>
      <div className="panel-head">
        <div className="panel-title">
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
          <h2>{selectedItem.name}</h2>
        </div>
        <p className="panel-sub">{sub}</p>
      </div>
      <div className="panel-body">
        {!selectedItem.inLayout ? (
          <section className="panel-sec">
            <p className="panel-note">
              {selectedItem.name} isn’t in the {analysis.layout} layout.
            </p>
          </section>
        ) : null}
        {selectedItem.brokenClips.length > 0 ? (
          <section className="panel-sec panel-warns">
            {selectedItem.brokenClips.map((status, idx) => (
              <BrokenClipNotice
                key={status.clip.id}
                status={status}
                standsStillName={
                  !selectedItem.moves &&
                  idx === selectedItem.brokenClips.length - 1
                    ? selectedItem.name
                    : undefined
                }
              />
            ))}
          </section>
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
