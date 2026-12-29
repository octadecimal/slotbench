import { effectUsesAppearsAt } from "@slotbench/animatica-document";
import { resolvePlace, type LiveEffect, type Place } from "@slotbench/motion";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { StudioIcon } from "../../icons.tsx";
import {
  createLivePicture,
  type LivePictureController,
} from "../../live-picture.ts";
import {
  placeTagRects,
  sameSelection,
  sceneForDrawing,
  type Rect,
  type TagPlacementInput,
} from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";

export function SceneStage() {
  const studio = useStudio();
  const stageBoxRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<LivePictureController | null>(null);
  const tagNodesRef = useRef<Map<string, HTMLSpanElement>>(new Map());
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);

  const sceneGeneration = studio?.sceneGeneration ?? 0;
  const loadPicture = studio?.loadPicture;
  const registerLivePicture = studio?.registerLivePicture;
  const reportLiveStatus = studio?.reportLiveStatus;
  const reportParticleCount = studio?.reportParticleCount;
  const reportActiveClipChange = studio?.reportActiveClipChange;
  const reportActiveClipChangeRef = useRef(reportActiveClipChange);
  reportActiveClipChangeRef.current = reportActiveClipChange;

  // Keep latest values in refs for initial mount without tearing down the canvas on layout/play/clip changes.
  const latestRef = useRef({
    scene: studio?.docState.scene,
    motion: studio?.docState.motion,
    playableClipIds: studio?.analysis.playableClipIds,
    playableIdleClipIds: studio?.analysis.playableIdleClipIds,
    pictureLabels: studio?.analysis.pictureLabels,
    layout: studio?.layout ?? "landscape",
    playing: studio?.playing ?? false,
    soloTarget: studio?.soloTarget ?? null,
    activeClipId: studio?.activeClipId ?? null,
  });
  latestRef.current = {
    scene: studio?.docState.scene,
    motion: studio?.docState.motion,
    playableClipIds: studio?.analysis.playableClipIds,
    playableIdleClipIds: studio?.analysis.playableIdleClipIds,
    pictureLabels: studio?.analysis.pictureLabels,
    layout: studio?.layout ?? "landscape",
    playing: studio?.playing ?? false,
    soloTarget: studio?.soloTarget ?? null,
    activeClipId: studio?.activeClipId ?? null,
  };

  useEffect(() => {
    const host = canvasHostRef.current;
    const initialScene = latestRef.current.scene;
    if (
      !host ||
      sceneGeneration <= 0 ||
      !initialScene ||
      !loadPicture ||
      !registerLivePicture ||
      !reportLiveStatus
    ) {
      return;
    }

    let cancelled = false;
    let instance: LivePictureController | null = null;

    void createLivePicture({
      container: host,
      scene: initialScene,
      motion: latestRef.current.motion,
      playableClipIds: latestRef.current.playableClipIds ?? new Set<string>(),
      playableIdleClipIds:
        latestRef.current.playableIdleClipIds ?? new Set<string>(),
      pictureLabels:
        latestRef.current.pictureLabels ?? new Map<string, string>(),
      layout: latestRef.current.layout,
      playing: latestRef.current.playing,
      loadPicture,
      onStatus: (status) => {
        if (!cancelled) reportLiveStatus(status);
      },
      onActiveClipChange: (clipId) => {
        if (!cancelled) reportActiveClipChangeRef.current?.(clipId);
      },
      onParticleCount: (count) => {
        if (!cancelled) reportParticleCount?.(count);
      },
    })
      .then((created) => {
        if (cancelled) {
          created.destroy();
          return;
        }
        instance = created;
        controllerRef.current = created;
        registerLivePicture(created);
        // Apply any layout/playing/motion/solo/clip changes that happened while textures decoded.
        created.setLayout(latestRef.current.layout);
        created.setPlaying(latestRef.current.playing);
        created.update(
          latestRef.current.motion,
          latestRef.current.playableClipIds ?? new Set<string>(),
          latestRef.current.playableIdleClipIds ?? new Set<string>(),
        );
        created.setSoloTarget(latestRef.current.soloTarget);
        if (latestRef.current.activeClipId !== null) {
          const started = created.playClip(latestRef.current.activeClipId, {
            loop: Boolean(
              latestRef.current.motion?.clips.find(
                (c) =>
                  c.id === latestRef.current.activeClipId &&
                  c.kind === "effect",
              ),
            ),
          });
          if (!started) {
            reportActiveClipChangeRef.current?.(null);
          }
        }
      })
      .catch(() => {
        if (cancelled) return;
        reportLiveStatus({
          pictureErrors: [],
          canPlay: false,
          drawError: "The scene can’t be drawn in this browser.",
        });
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
  }, [
    loadPicture,
    registerLivePicture,
    reportLiveStatus,
    reportParticleCount,
    sceneGeneration,
  ]);

  // Synchronously switch layout or solo box dimensions after DOM updates so there is no stretched or blank frame.
  const layout = studio?.layout;
  const soloMode = studio?.solo;
  useLayoutEffect(() => {
    if (!layout) return;
    controllerRef.current?.setLayout(layout);
  }, [layout]);

  useLayoutEffect(() => {
    if (soloMode === undefined) return;
    controllerRef.current?.resize();
  }, [soloMode]);

  const playing = studio?.playing;
  useEffect(() => {
    if (playing === undefined) return;
    controllerRef.current?.setPlaying(playing);
  }, [playing]);

  const analysis = studio?.analysis;
  const selection = studio?.selection ?? null;
  const showMarks = studio?.showMarks ?? true;

  const layoutVisibleTags = useCallback(() => {
    const stageBox = stageBoxRef.current;
    if (!stageBox || !analysis || !showMarks) return;

    const stageW = stageBox.clientWidth;
    const stageH = stageBox.clientHeight;
    if (stageW <= 0 || stageH <= 0) return;

    const figureObstacles: { readonly key: string; readonly rect: Rect }[] = [];
    const tagInputs: TagPlacementInput[] = [];
    const hitOrigins = new Map<
      string,
      { readonly x: number; readonly y: number }
    >();

    let reelsMinX = Infinity;
    let reelsMinY = Infinity;
    let reelsMaxX = -Infinity;
    let reelsMaxY = -Infinity;

    for (const hit of analysis.hitBoxes) {
      const elRect: Rect = {
        x: (hit.leftPct / 100) * stageW,
        y: (hit.topPct / 100) * stageH,
        width: (hit.widthPct / 100) * stageW,
        height: (hit.heightPct / 100) * stageH,
      };
      if (hit.isSymbolCell) {
        reelsMinX = Math.min(reelsMinX, elRect.x);
        reelsMinY = Math.min(reelsMinY, elRect.y);
        reelsMaxX = Math.max(reelsMaxX, elRect.x + elRect.width);
        reelsMaxY = Math.max(reelsMaxY, elRect.y + elRect.height);
        continue;
      }
      if (hit.item.elementKind === "prop") {
        figureObstacles.push({ key: hit.key, rect: elRect });
      }

      const tagEl = tagNodesRef.current.get(hit.key);
      if (!tagEl) continue;

      const selected = sameSelection(selection, hit.item.target);
      const active =
        selected || hoveredKey === hit.key || focusedKey === hit.key;
      const priority = active
        ? 3
        : hit.item.hasBrokenClip
          ? 2
          : hit.item.moves
            ? 1
            : 0;

      hitOrigins.set(hit.key, { x: elRect.x, y: elRect.y });
      tagInputs.push({
        key: hit.key,
        elementKind: hit.item.elementKind,
        elementRect: elRect,
        tagSize: {
          width: tagEl.offsetWidth,
          height: tagEl.offsetHeight,
        },
        priority,
      });
    }

    const stageRect = stageBox.getBoundingClientRect();
    const pinObstacles: Rect[] = [];
    for (const pinEl of stageBox.querySelectorAll<HTMLElement>(
      ".stage-hits .hit .pin:not(.pin-hidden)",
    )) {
      const pr = pinEl.getBoundingClientRect();
      if (pr.width <= 0 || pr.height <= 0) continue;
      pinObstacles.push({
        x: pr.left - stageRect.left,
        y: pr.top - stageRect.top,
        width: pr.width,
        height: pr.height,
      });
    }

    const reelsRect: Rect | undefined =
      Number.isFinite(reelsMinX) && reelsMaxX > reelsMinX
        ? {
            x: reelsMinX,
            y: reelsMinY,
            width: reelsMaxX - reelsMinX,
            height: reelsMaxY - reelsMinY,
          }
        : undefined;

    const placements = placeTagRects(
      { width: stageW, height: stageH },
      tagInputs,
      figureObstacles,
      pinObstacles,
      reelsRect,
    );

    for (const [key, pos] of placements) {
      const tagEl = tagNodesRef.current.get(key);
      const origin = hitOrigins.get(key);
      if (!tagEl || !origin) continue;
      tagEl.style.left = `${(pos.x - origin.x).toFixed(1)}px`;
      tagEl.style.top = `${(pos.y - origin.y).toFixed(1)}px`;
    }
  }, [analysis, focusedKey, hoveredKey, selection, showMarks]);

  useLayoutEffect(() => {
    layoutVisibleTags();
  }, [layoutVisibleTags]);

  useEffect(() => {
    const stageBox = stageBoxRef.current;
    if (!stageBox || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      layoutVisibleTags();
    });
    observer.observe(stageBox);
    return () => {
      observer.disconnect();
    };
  }, [layoutVisibleTags]);

  if (!studio || !analysis) return null;

  const { select } = studio;
  const { width, height } = analysis.sceneSize;
  const boxStyle: CSSProperties & {
    "--scene-w": number;
    "--scene-h": number;
  } = {
    "--scene-w": width,
    "--scene-h": height,
  };

  const openEffectId = studio.openEffectId;
  const pickingMode = studio.pickingMode;
  const openEffectClip =
    openEffectId !== null
      ? (studio.docState.motion?.clips.find(
          (c): c is LiveEffect => c.id === openEffectId && c.kind === "effect",
        ) ?? undefined)
      : undefined;
  const examplePos = openEffectClip
    ? studio.examplePositionFor(openEffectClip.id)
    : undefined;

  const activeLayout =
    studio.layout === "portrait" && studio.docState.scene.layouts.portrait
      ? studio.docState.scene.layouts.portrait
      : studio.docState.scene.layouts.landscape;

  let hereOverlay: {
    readonly leftPct: number;
    readonly topPct: number;
    readonly widthPct: number;
    readonly heightPct: number;
    readonly isScreen: boolean;
    readonly isGame: boolean;
    readonly label: string;
  } | null = null;

  if (openEffectClip && pickingMode === null && !studio.solo) {
    const resolved = resolvePlace(
      sceneForDrawing(studio.docState.scene),
      openEffectClip.place,
      openEffectClip.place.kind === "game" ? examplePos : undefined,
      studio.layout,
    );
    if (resolved.kind === "placed") {
      const { box } = resolved;
      const isScreen = openEffectClip.place.kind === "screen";
      const isGame = openEffectClip.place.kind === "game";
      const prefix = effectUsesAppearsAt(openEffectClip) ? "At" : "From";
      let placeLabel = "the whole screen";
      if (openEffectClip.place.kind === "element") {
        const elId = openEffectClip.place.id;
        placeLabel = analysis.itemByKey(`element:${elId}`)?.name ?? elId;
      } else if (openEffectClip.place.kind === "reel") {
        placeLabel = `Reel ${(openEffectClip.place.column + 1).toString()}, row ${(openEffectClip.place.row + 1).toString()}`;
      }
      hereOverlay = {
        leftPct: (box.x / activeLayout.size.width) * 100,
        topPct: (box.y / activeLayout.size.height) * 100,
        widthPct: (box.width / activeLayout.size.width) * 100,
        heightPct: (box.height / activeLayout.size.height) * 100,
        isScreen,
        isGame,
        label: isGame
          ? "Example. The game picks the real place"
          : `${prefix} ${placeLabel}`,
      };
    }
  }

  const pickPlace = (nextPlace: Place) => {
    if (!openEffectClip) return;
    if (pickingMode === "example") {
      if (nextPlace.kind === "reel") {
        studio.setExamplePositionFor(openEffectClip.id, {
          column: nextPlace.column,
          row: nextPlace.row,
        });
      }
    } else if (pickingMode === "place") {
      studio.runCommand({
        kind: "change-clip",
        clipId: openEffectClip.id,
        clip: { ...openEffectClip, place: nextPlace },
      });
    }
    studio.setPickingMode(null);
  };

  return (
    <div className="stage-wrap">
      {studio.solo && studio.selectedItem ? (
        <div className="solotag">
          <span className="chip chip-own">
            <StudioIcon name="solo" className="ic" />
            Solo · {studio.selectedItem.name}
          </span>
        </div>
      ) : null}
      <div className="stage-box" ref={stageBoxRef} style={boxStyle}>
        <div className="stage-canvas" ref={canvasHostRef} aria-hidden="true" />
        {studio.drawError ? (
          <div className="stage-draw-error" role="alert">
            <section className="opening-card">
              <h2 className="opening-warning">{studio.drawError}</h2>
              <p>
                Turn on hardware acceleration or try a browser with WebGL, then
                reload the page.
              </p>
            </section>
          </div>
        ) : null}
        <div
          className={
            showMarks && !openEffectClip ? "stage-hits" : "stage-hits nomarks"
          }
          hidden={studio.solo}
          onClick={(event) => {
            if (
              pickingMode === "place" &&
              event.target === event.currentTarget
            ) {
              pickPlace({ kind: "screen" });
            }
          }}
        >
          {selection?.kind === "scene" && !openEffectClip ? (
            <div className="here all plain" aria-hidden="true" />
          ) : null}
          {hereOverlay ? (
            <div
              className={`here${hereOverlay.isScreen ? " all" : ""}${hereOverlay.isGame ? " game" : ""}`}
              style={
                hereOverlay.isScreen
                  ? undefined
                  : {
                      left: `${hereOverlay.leftPct.toFixed(3)}%`,
                      top: `${hereOverlay.topPct.toFixed(3)}%`,
                      width: `${hereOverlay.widthPct.toFixed(3)}%`,
                      height: `${hereOverlay.heightPct.toFixed(3)}%`,
                    }
              }
            >
              <span>
                <StudioIcon name="pin" className="ic" />
                {hereOverlay.label}
              </span>
            </div>
          ) : null}
          {pickingMode !== null && openEffectClip
            ? analysis.hitBoxes
                .filter((hit) =>
                  pickingMode === "example"
                    ? hit.isSymbolCell && hit.cell !== undefined
                    : (hit.isSymbolCell && hit.cell !== undefined) ||
                      (!hit.isSymbolCell &&
                        hit.item.target.kind === "element" &&
                        hit.item.elementKind !== "reels"),
                )
                .map((hit) => {
                  const cell = hit.cell;
                  const isReel = hit.isSymbolCell && cell !== undefined;
                  const targetPlace: Place = isReel
                    ? {
                        kind: "reel",
                        column: cell.column,
                        row: cell.row,
                      }
                    : {
                        kind: "element",
                        id:
                          hit.item.target.kind === "element"
                            ? hit.item.target.id
                            : "",
                      };
                  const currentPlace =
                    pickingMode === "example" && examplePos
                      ? { kind: "reel" as const, ...examplePos }
                      : openEffectClip.place;
                  const isCurrent =
                    targetPlace.kind === currentPlace.kind &&
                    (targetPlace.kind === "reel" && currentPlace.kind === "reel"
                      ? targetPlace.column === currentPlace.column &&
                        targetPlace.row === currentPlace.row
                      : targetPlace.kind === "element" &&
                          currentPlace.kind === "element"
                        ? targetPlace.id === currentPlace.id
                        : false);
                  const label = isReel
                    ? `Reel ${(cell.column + 1).toString()}, row ${(cell.row + 1).toString()}`
                    : hit.item.name;
                  return (
                    <button
                      key={`pick:${hit.key}`}
                      type="button"
                      className="hit place"
                      style={{
                        left: `${hit.leftPct.toFixed(3)}%`,
                        top: `${hit.topPct.toFixed(3)}%`,
                        width: `${hit.widthPct.toFixed(3)}%`,
                        height: `${hit.heightPct.toFixed(3)}%`,
                      }}
                      aria-label={label}
                      aria-pressed={isCurrent}
                      onClick={(event) => {
                        event.stopPropagation();
                        pickPlace(targetPlace);
                      }}
                    >
                      {!isReel ? <span className="tag">{label}</span> : null}
                    </button>
                  );
                })
            : analysis.hitBoxes.map((hit) => {
            const selected = sameSelection(selection, hit.item.target);
            const active =
              selected || hoveredKey === hit.key || focusedKey === hit.key;
            const alwaysShowTag =
              !hit.isSymbolCell && (hit.item.moves || hit.item.hasBrokenClip);
            const showTag = !hit.isSymbolCell && (alwaysShowTag || active);
            const showPin = hit.isSymbolCell || !alwaysShowTag;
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
                onPointerEnter={(event) => {
                  if (event.pointerType !== "touch") {
                    setHoveredKey(hit.key);
                  }
                }}
                onPointerLeave={(event) => {
                  if (event.pointerType !== "touch") {
                    setHoveredKey((prev) => (prev === hit.key ? null : prev));
                  }
                }}
                onFocus={() => {
                  setFocusedKey(hit.key);
                }}
                onBlur={() => {
                  setFocusedKey((prev) => (prev === hit.key ? null : prev));
                }}
                onClick={() => {
                  select(hit.item.target);
                }}
              >
                {showTag ? (
                  <span
                    className="tag"
                    aria-hidden="true"
                    ref={(node) => {
                      if (node) tagNodesRef.current.set(hit.key, node);
                      else tagNodesRef.current.delete(hit.key);
                    }}
                  >
                    <i className={hit.item.moves ? "mark" : "mark off"} />
                    <span className="tag-name">{hit.item.name}</span>
                    <span className="tag-meta">
                      {" "}
                      ·{" "}
                      {hit.item.clipCount > 0
                        ? hit.item.clipCount.toString()
                        : "still"}
                    </span>
                    {hit.item.hasBrokenClip ? (
                      <span className="tag-warn">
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
                      </span>
                    ) : null}
                  </span>
                ) : null}
                {showPin ? (
                  <span
                    className={[
                      "pin",
                      hit.item.moves ? undefined : "off",
                      showTag ? "pin-hidden" : undefined,
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    aria-hidden="true"
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
