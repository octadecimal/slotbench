import { useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { StudioIcon } from "../../icons.tsx";
import {
  createLivePicture,
  type LivePictureController,
} from "../../live-picture.ts";
import { sameSelection } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";

export function SceneStage() {
  const studio = useStudio();
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<LivePictureController | null>(null);

  const scene = studio?.docState.scene;
  const loadPicture = studio?.loadPicture;
  const registerLivePicture = studio?.registerLivePicture;

  // Keep latest values in refs for initial mount without tearing down the canvas on layout/play changes.
  const latestRef = useRef({
    motion: studio?.docState.motion,
    playableIdleClipIds: studio?.analysis.playableIdleClipIds,
    layout: studio?.layout ?? "landscape",
    playing: studio?.playing ?? false,
  });
  latestRef.current = {
    motion: studio?.docState.motion,
    playableIdleClipIds: studio?.analysis.playableIdleClipIds,
    layout: studio?.layout ?? "landscape",
    playing: studio?.playing ?? false,
  };

  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host || !scene || !loadPicture || !registerLivePicture) return;

    let cancelled = false;
    let instance: LivePictureController | null = null;

    void createLivePicture({
      container: host,
      scene,
      motion: latestRef.current.motion,
      playableIdleClipIds:
        latestRef.current.playableIdleClipIds ?? new Set<string>(),
      layout: latestRef.current.layout,
      playing: latestRef.current.playing,
      loadPicture,
    })
      .then((created) => {
        if (cancelled) {
          created.destroy();
          return;
        }
        instance = created;
        controllerRef.current = created;
        registerLivePicture(created);
        // Apply any layout/playing changes that happened while textures decoded.
        created.setLayout(latestRef.current.layout);
        created.setPlaying(latestRef.current.playing);
      })
      .catch(() => {
        // Initialization aborted or WebGL unavailable; rest UI stays intact.
      });

    return () => {
      cancelled = true;
      if (instance) {
        instance.destroy();
        instance = null;
      }
      controllerRef.current = null;
      registerLivePicture(null);
    };
  }, [loadPicture, registerLivePicture, scene]);

  // Synchronously switch layout after DOM box updates so there is no stretched or blank frame.
  const layout = studio?.layout;
  useLayoutEffect(() => {
    if (!layout) return;
    controllerRef.current?.setLayout(layout);
  }, [layout]);

  const playing = studio?.playing;
  useEffect(() => {
    if (playing === undefined) return;
    controllerRef.current?.setPlaying(playing);
  }, [playing]);

  if (!studio) return null;

  const { analysis, selection, select, showMarks } = studio;
  const { width, height } = analysis.sceneSize;
  const boxStyle: CSSProperties & {
    "--scene-w": number;
    "--scene-h": number;
  } = {
    "--scene-w": width,
    "--scene-h": height,
  };

  return (
    <div className="stage-wrap">
      <div className="stage-box" style={boxStyle}>
        <div className="stage-canvas" ref={canvasHostRef} aria-hidden="true" />
        <div className={showMarks ? "stage-hits" : "stage-hits nomarks"}>
          {selection?.kind === "scene" ? (
            <div className="here all plain" aria-hidden="true" />
          ) : null}
          {analysis.hitBoxes.map((hit) => {
            const selected = sameSelection(selection, hit.item.target);
            const classes = [
              "hit",
              selected ? (hit.isPrimaryCopy ? "sel" : "same") : undefined,
            ]
              .filter(Boolean)
              .join(" ");
            const statusPart = hit.item.moves
              ? `${hit.item.clipCount.toString()} clip${hit.item.clipCount === 1 ? "" : "s"}`
              : "still";
            const warnPart = hit.item.hasBrokenClip ? ", can’t play" : "";
            const cellPart = hit.cell
              ? `, reel ${(hit.cell.column + 1).toString()} row ${(hit.cell.row + 1).toString()}`
              : "";
            const ariaLabel = `${hit.item.name}, ${hit.item.kindLabel.toLowerCase()}, ${statusPart}${warnPart}${cellPart}`;

            return (
              <button
                key={hit.key}
                type="button"
                className={classes}
                data-target={hit.item.key}
                data-kind={hit.item.elementKind}
                style={{
                  left: `${hit.leftPct.toFixed(3)}%`,
                  top: `${hit.topPct.toFixed(3)}%`,
                  width: `${hit.widthPct.toFixed(3)}%`,
                  height: `${hit.heightPct.toFixed(3)}%`,
                }}
                tabIndex={hit.isPrimaryCopy ? 0 : -1}
                aria-label={ariaLabel}
                aria-pressed={selected}
                onClick={() => {
                  select(hit.item.target);
                }}
              >
                {hit.isSymbolCell ? (
                  <span
                    className={hit.item.moves ? "pin" : "pin off"}
                    aria-hidden="true"
                  />
                ) : (
                  <span
                    className={`tag anchor-${hit.tagAnchor}`}
                    aria-hidden="true"
                  >
                    <i className={hit.item.moves ? "mark" : "mark off"} />
                    {hit.item.name} ·{" "}
                    {hit.item.clipCount > 0
                      ? hit.item.clipCount.toString()
                      : "still"}
                    {hit.item.hasBrokenClip ? (
                      <>
                        {" "}
                        ·{" "}
                        <i className="wn">
                          <StudioIcon name="warn" className="tag-warn-icon" />
                        </i>
                        <span
                          className={
                            hit.compactWarnOnPhone
                              ? "warn-text compact-phone"
                              : "warn-text"
                          }
                        >
                          can’t play
                        </span>
                      </>
                    ) : null}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
