import {
  momentRowIsLit,
  type MomentPlayRow,
} from "@slotbench/animatica-document";
import { Button } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { useEffect, useRef, useState } from "react";
import { StudioIcon } from "../../icons.tsx";
import { useStudio } from "../../studio-context.tsx";

export function MomentPanel() {
  const studio = useStudio();
  const whenRef = useRef<HTMLUListElement | null>(null);
  const missingListRef = useRef<HTMLDivElement | null>(null);
  const [showAllMissing, setShowAllMissing] = useState(false);

  const plan = studio?.currentMomentPlan ?? null;
  const playing = studio?.playing ?? false;
  const momentDone = studio?.momentDone ?? false;
  const registerHighlight = studio?.registerMomentHighlightListener;
  const planRef = useRef(plan);
  planRef.current = plan;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const lastTimeMsRef = useRef(0);

  useEffect(() => {
    setShowAllMissing(false);
  }, [plan?.moment]);

  useEffect(() => {
    const list = whenRef.current;
    const currentPlan = planRef.current;
    if (!list || !currentPlan) return;
    const isIdle = currentPlan.moment === "idle";
    const items = list.children;
    for (let i = 0; i < currentPlan.playRows.length; i++) {
      const li = items[i];
      const row = currentPlan.playRows[i];
      if (!(li instanceof HTMLElement) || !row) continue;
      li.classList.toggle(
        "on",
        momentRowIsLit(row, lastTimeMsRef.current, isIdle, momentDone, playing),
      );
    }
  }, [plan, playing, momentDone]);

  useEffect(() => {
    if (!registerHighlight) return;
    let lastActiveKey = "";
    registerHighlight((timeMs, done) => {
      lastTimeMsRef.current = timeMs;
      const list = whenRef.current;
      const currentPlan = planRef.current;
      if (!list || !currentPlan) return;
      const isIdle = currentPlan.moment === "idle";
      const isPlaying = playingRef.current;
      let activeKey = "";
      const rows = currentPlan.playRows;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row) continue;
        if (momentRowIsLit(row, timeMs, isIdle, done, isPlaying)) {
          activeKey += `${String(i)};`;
        }
      }
      if (activeKey === lastActiveKey) return;
      lastActiveKey = activeKey;
      const items = list.children;
      for (let i = 0; i < rows.length; i++) {
        const li = items[i];
        const row = rows[i];
        if (!(li instanceof HTMLElement) || !row) continue;
        li.classList.toggle(
          "on",
          momentRowIsLit(row, timeMs, isIdle, done, isPlaying),
        );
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
              className="moment-again"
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
            <p className="note">Nothing here has a clip for this moment yet.</p>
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
                {plan.moment === "big win"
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
            <div className="clips" ref={missingListRef}>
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
                  miss.target.kind === "scene" ? "The scene" : miss.target.name;
                return (
                  <button
                    key={miss.key}
                    type="button"
                    className="clip sug"
                    onClick={() => {
                      if (miss.isSequenceCreate) {
                        createBigWinSequence();
                      } else {
                        select(miss.target, { focusHeading: true });
                      }
                    }}
                  >
                    <span className="pic" aria-hidden="true">
                      {thumbUrl ? (
                        <img className="clip-thumb-img" src={thumbUrl} alt="" />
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
                    requestAnimationFrame(() => {
                      const rows =
                        missingListRef.current?.querySelectorAll<HTMLButtonElement>(
                          ".clip.sug",
                        );
                      rows?.[4]?.focus();
                    });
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
