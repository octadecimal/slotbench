import { type MomentPlayRow } from "@slotbench/animatica-document";
import { Button } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { useEffect, useRef, useState } from "react";
import { StudioIcon } from "../../icons.tsx";
import { useStudio } from "../../studio-context.tsx";

export function MomentPanel() {
  const studio = useStudio();
  const whenRef = useRef<HTMLUListElement | null>(null);
  const [showAllMissing, setShowAllMissing] = useState(false);

  const plan = studio?.currentMomentPlan ?? null;
  const registerHighlight = studio?.registerMomentHighlightListener;

  useEffect(() => {
    setShowAllMissing(false);
  }, [plan?.moment]);

  useEffect(() => {
    if (!registerHighlight) return;
    let lastActiveKey = "";
    registerHighlight((timeMs, done) => {
      const list = whenRef.current;
      if (!list) return;
      const tSec = timeMs / 1000;
      let activeKey = "";
      const items = list.children;
      if (!done) {
        for (let i = 0; i < items.length; i++) {
          const li = items[i];
          if (!(li instanceof HTMLElement)) continue;
          const at = Number(li.dataset.at ?? "0");
          const end = Number(li.dataset.end ?? "0");
          if (tSec >= at && tSec < end) {
            activeKey += `${at.toString()}:${end.toString()};`;
          }
        }
      }
      if (activeKey === lastActiveKey) return;
      lastActiveKey = activeKey;
      for (let i = 0; i < items.length; i++) {
        const li = items[i];
        if (!(li instanceof HTMLElement)) continue;
        const at = Number(li.dataset.at ?? "0");
        const end = Number(li.dataset.end ?? "0");
        li.classList.toggle("on", !done && tSec >= at && tSec < end);
      }
    });
    return () => {
      registerHighlight(null);
    };
  }, [registerHighlight, plan?.moment]);

  if (!studio || !plan) return null;

  const {
    analysis,
    thumbnailUrl,
    startMoment,
    openMomentClip,
    select,
    createBigWinSequence,
  } = studio;

  const isIdle = plan.moment === "idle";
  const firstGameEffect = plan.plays.find((p) => p.gamePickedPlace)?.clip.name;

  const visibleMissing =
    showAllMissing || plan.missing.length <= 5
      ? plan.missing
      : plan.missing.slice(0, 4);

  const handleRowClick = (row: MomentPlayRow) => {
    openMomentClip(row);
  };

  return (
    <>
      <div className="panel-head">
        <div className="panel-title">
          <h2>Moment: {plan.moment}</h2>
          <span className="spacer" />
          {!isIdle ? (
            <Button
              type="button"
              variant="secondary"
              size="small"
              onClick={() => {
                startMoment(plan.moment);
              }}
            >
              <StudioIcon name="play" />
              Again
            </Button>
          ) : null}
        </div>
        <p className="panel-sub">
          What Mechanaria would play across the scene. Change the timing there.
        </p>
      </div>
      <div className="panel-body">
        <section className="panel-sec">
          <div className="panel-sec-h">
            <h3>Plays</h3>
            <span className="spacer" />
            <Chip className="chip-mec">
              {plan.moment === "win" ? "Timing and places" : "Timing"} from
              Mechanaria
            </Chip>
          </div>
          {plan.playRows.length > 0 ? (
            <ul className="when" id="when" ref={whenRef}>
              {plan.playRows.map((row) => {
                const subjectName =
                  row.target.kind === "scene" ? "The scene" : row.target.name;
                return (
                  <li
                    key={row.key}
                    data-at={(row.startMs / 1000).toString()}
                    data-end={(row.endMs / 1000).toString()}
                  >
                    <time>
                      {isIdle
                        ? "repeats"
                        : `${(row.startMs / 1000).toFixed(1)} s`}
                    </time>
                    <button
                      type="button"
                      onClick={() => {
                        handleRowClick(row);
                      }}
                    >
                      {subjectName} · <b>{row.clip.name}</b>
                    </button>
                    <span className="muted">
                      {row.count > 1
                        ? `${row.count.toString()} ${row.target.kind === "scene" ? "places" : "copies"}`
                        : ""}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="note">
              Nothing here has a clip for this moment yet.
            </p>
          )}
          {plan.moment === "win" &&
          plan.usesGamePickedPlace &&
          firstGameEffect ? (
            <p className="note" style={{ marginTop: 6 }}>
              The game picked the {plan.winningPlaces.length.toString()} places
              for <b>{firstGameEffect}</b>: where the win landed.
            </p>
          ) : null}
          {plan.moment === "big win" && plan.sequence ? (
            <p className="note" style={{ marginTop: 6 }}>
              Mechanaria plays one clip here, the sequence{" "}
              <b>{plan.sequence.name}</b> on the scene. These are the clips
              inside it.
            </p>
          ) : null}
        </section>

        {plan.missing.length > 0 ? (
          <section className="panel-sec">
            <div className="panel-sec-h">
              <h3>
                {plan.missing.length === 1
                  ? "No clip yet"
                  : "No clip yet, so they stay still"}
              </h3>
              <span className="spacer" />
              {plan.missing.length > visibleMissing.length || showAllMissing ? (
                <b className="muted" style={{ fontWeight: 500 }}>
                  {plan.missing.length.toString()}
                </b>
              ) : null}
            </div>
            <div className="clips">
              {visibleMissing.map((miss) => {
                const targetKey =
                  miss.target.kind === "scene"
                    ? "scene"
                    : `${miss.target.kind}:${miss.target.id}`;
                const item = analysis.itemByKey(targetKey);
                const thumbUrl = item?.thumbnailId
                  ? thumbnailUrl(item.thumbnailId)
                  : undefined;
                const subjectName =
                  miss.target.kind === "scene"
                    ? "The scene"
                    : miss.target.name;
                return (
                  <button
                    key={miss.key}
                    type="button"
                    className="clip sug"
                    onClick={() => {
                      if (miss.isSequenceCreate) {
                        createBigWinSequence();
                      } else {
                        select(miss.target);
                      }
                    }}
                  >
                    <span className="pic" aria-hidden="true">
                      {thumbUrl ? (
                        <img
                          className="clip-thumb-img"
                          src={thumbUrl}
                          alt=""
                        />
                      ) : (
                        <StudioIcon
                          name={miss.isSequenceCreate ? "sequence" : "plus"}
                        />
                      )}
                    </span>
                    <span className="tx">
                      <b>
                        {subjectName} · {miss.clipName}
                      </b>
                      <small>
                        {miss.isSequenceCreate ? "Make this clip" : "Show it"}
                      </small>
                    </span>
                  </button>
                );
              })}
              {plan.missing.length > visibleMissing.length ? (
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  className="allm"
                  onClick={() => {
                    setShowAllMissing(true);
                  }}
                >
                  Show all {plan.missing.length.toString()}
                </Button>
              ) : null}
            </div>
          </section>
        ) : null}

        <section className="panel-sec">
          <p className="note">
            You are looking at a sample moment. The real rules are in
            Mechanaria’s game document. Nothing you do here changes them.
          </p>
        </section>
      </div>
    </>
  );
}
