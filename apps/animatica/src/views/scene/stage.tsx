import {
  changeEffectPlace,
  effectUsesAppearsAt,
} from "@slotbench/animatica-document";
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
  const hereLabelRef = useRef<HTMLSpanElement | null>(null);
  const labelObserverRef = useRef<ResizeObserver | null>(null);
  const hereAnchorRef = useRef<{
    readonly leftPct: number;
    readonly widthPct: number;
    readonly isScreen: boolean;
    readonly isGame: boolean;
  } | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [hoverPick, setHoverPick] = useState<Place | null>(null);

  const sceneGeneration = studio?.sceneGeneration ?? 0;
  const loadPicture = studio?.loadPicture;
  const registerLivePicture = studio?.registerLivePicture;
  const reportLiveStatus = studio?.reportLiveStatus;
  const reportParticleCount = studio?.reportParticleCount;
  const reportActiveClipChange = studio?.reportActiveClipChange;
  const reportActiveClipChangeRef = useRef(reportActiveClipChange);
  reportActiveClipChangeRef.current = reportActiveClipChange;
  const reportMomentProgress = studio?.reportMomentProgress;
  const reportMomentProgressRef = useRef(reportMomentProgress);
  reportMomentProgressRef.current = reportMomentProgress;
  const reportMomentDone = studio?.reportMomentDone;
  const reportMomentDoneRef = useRef(reportMomentDone);
  reportMomentDoneRef.current = reportMomentDone;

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
    activeMoment: studio?.activeMoment ?? null,
    examplePositionFor: studio?.examplePositionFor,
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
    activeMoment: studio?.activeMoment ?? null,
    examplePositionFor: studio?.examplePositionFor,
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
      examplePositionFor: (clipId) =>
        latestRef.current.examplePositionFor?.(clipId) ?? {
          column: Math.floor(initialScene.grid.columns / 2),
          row: Math.floor(initialScene.grid.rows / 2),
        },
      loadPicture,
      onStatus: (status) => {
        if (!cancelled) reportLiveStatus(status);
      },
      onActiveClipChange: (clipId) => {
        if (!cancelled) reportActiveClipChangeRef.current?.(clipId);
      },
      onMomentProgress: (timeMs, done) => {
        if (!cancelled) reportMomentProgressRef.current?.(timeMs, done);
      },
      onMomentDone: () => {
        if (!cancelled) reportMomentDoneRef.current?.();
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
          const activeClip = latestRef.current.motion?.clips.find(
            (c) => c.id === latestRef.current.activeClipId,
          );
          const started = created.playClip(latestRef.current.activeClipId, {
            loop:
              activeClip?.kind === "effect" || activeClip?.kind === "movement",
            keepPaused: !latestRef.current.playing,
          });
          if (!started) {
            reportActiveClipChangeRef.current?.(null);
          }
        }
        if (latestRef.current.activeMoment !== null) {
          created.setMoment(latestRef.current.activeMoment, true);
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
  const showMarks =
    (studio?.showMarks ?? true) &&
    !studio?.openSequence &&
    studio?.openMovementId === null &&
    (studio.activeMoment === null || studio.momentDone);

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

  const layoutHereLabel = useCallback(() => {
    const stageBox = stageBoxRef.current;
    const labelEl = hereLabelRef.current;
    const anchor = hereAnchorRef.current;
    if (!stageBox || !labelEl || !anchor) return;
    const margin = 6;
    if (anchor.isScreen) {
      labelEl.style.left = `${margin.toString()}px`;
      return;
    }
    const stageW = stageBox.clientWidth;
    if (stageW <= 0) return;
    const labelW = labelEl.offsetWidth;
    const idealLeft = anchor.isGame
      ? ((anchor.leftPct + anchor.widthPct / 2) / 100) * stageW - labelW / 2
      : (anchor.leftPct / 100) * stageW + margin;
    const maxLeft = Math.max(margin, stageW - margin - labelW);
    const clampedLeft = Math.max(margin, Math.min(maxLeft, idealLeft));
    labelEl.style.left = `${clampedLeft.toFixed(1)}px`;
  }, []);

  const latestLayoutRef = useRef({
    tags: layoutVisibleTags,
    here: layoutHereLabel,
  });
  latestLayoutRef.current = { tags: layoutVisibleTags, here: layoutHereLabel };

  useLayoutEffect(() => {
    layoutVisibleTags();
  }, [layoutVisibleTags]);

  const hasAnalysis = Boolean(analysis);
  useEffect(() => {
    const stageBox = stageBoxRef.current;
    if (!stageBox || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      let needTags = false;
      let needHere = false;
      for (const entry of entries) {
        if (entry.target === stageBox) {
          needTags = true;
          needHere = true;
        } else if (entry.target === hereLabelRef.current) {
          needHere = true;
        } else {
          needTags = true;
        }
      }
      if (needTags) latestLayoutRef.current.tags();
      if (needHere) latestLayoutRef.current.here();
    });
    labelObserverRef.current = observer;
    observer.observe(stageBox);
    for (const tagEl of tagNodesRef.current.values()) {
      observer.observe(tagEl);
    }
    if (hereLabelRef.current) {
      observer.observe(hereLabelRef.current);
    }
    return () => {
      observer.disconnect();
      if (labelObserverRef.current === observer) {
        labelObserverRef.current = null;
      }
    };
  }, [hasAnalysis]);

  useEffect(() => {
    if (studio?.pickingMode === null) {
      setHoverPick(null);
    }
  }, [studio?.pickingMode]);

  const openEffectId = studio?.openEffectId ?? null;
  const pickingMode = studio?.pickingMode ?? null;
  const openEffectClip =
    openEffectId !== null
      ? (studio?.docState.motion?.clips.find(
          (c): c is LiveEffect => c.id === openEffectId && c.kind === "effect",
        ) ?? undefined)
      : undefined;
  const examplePos =
    studio && openEffectClip
      ? studio.examplePositionFor(openEffectClip.id)
      : undefined;

  useLayoutEffect(() => {
    layoutHereLabel();
  }, [
    layoutHereLabel,
    openEffectClip,
    examplePos?.column,
    examplePos?.row,
    pickingMode,
    hoverPick,
    layout,
    soloMode,
  ]);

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

  const activeLayout =
    studio.layout === "portrait" && studio.docState.scene.layouts.portrait
      ? studio.docState.scene.layouts.portrait
      : studio.docState.scene.layouts.landscape;

  interface HereOverlay {
    readonly leftPct: number;
    readonly topPct: number;
    readonly widthPct: number;
    readonly heightPct: number;
    readonly isScreen: boolean;
    readonly isGame: boolean;
    readonly isPreview: boolean;
    readonly label: string;
    readonly labelStyle: CSSProperties;
  }

  const buildHereOverlay = (
    place: Place,
    isPreview: boolean,
  ): HereOverlay | null => {
    if (!openEffectClip) return null;
    if (place.kind === "element" && !analysis.drawnElementIds.has(place.id)) {
      return null;
    }
    const resolved = resolvePlace(
      sceneForDrawing(studio.docState.scene),
      place,
      place.kind === "game" ? examplePos : undefined,
      studio.layout,
    );
    if (resolved.kind !== "placed") return null;
    const { box } = resolved;
    const sceneW = activeLayout.size.width;
    const sceneH = activeLayout.size.height;
    const x0 = Math.max(0, Math.min(sceneW, box.x));
    const y0 = Math.max(0, Math.min(sceneH, box.y));
    const x1 = Math.max(0, Math.min(sceneW, box.x + box.width));
    const y1 = Math.max(0, Math.min(sceneH, box.y + box.height));
    if (x1 <= x0 || y1 <= y0) return null;

    const leftPct = (x0 / sceneW) * 100;
    const topPct = (y0 / sceneH) * 100;
    const widthPct = ((x1 - x0) / sceneW) * 100;
    const heightPct = ((y1 - y0) / sceneH) * 100;
    const bottomPct = topPct + heightPct;

    const isScreen = place.kind === "screen";
    const isGame = !isPreview && place.kind === "game";
    const prefix = effectUsesAppearsAt(openEffectClip) ? "At" : "From";
    let placeLabel = "the whole screen";
    if (place.kind === "element") {
      placeLabel = analysis.itemByKey(`element:${place.id}`)?.name ?? place.id;
    } else if (place.kind === "reel") {
      placeLabel = `Reel ${(place.column + 1).toString()}, row ${(place.row + 1).toString()}`;
    }

    let labelStyle: CSSProperties;
    if (isScreen) {
      labelStyle = { bottom: "6px" };
    } else {
      const vertStyle: CSSProperties = isGame
        ? bottomPct < 78
          ? {
              top: `clamp(6px, calc(${bottomPct.toFixed(3)}% + 5px), calc(100% - 26px))`,
            }
          : {
              bottom: `clamp(6px, calc(${(100 - topPct).toFixed(3)}% + 5px), calc(100% - 26px))`,
            }
        : heightPct >= 16
          ? {
              bottom: `clamp(6px, calc(${(100 - bottomPct).toFixed(3)}% + 6px), calc(100% - 26px))`,
            }
          : topPct > 14
            ? {
                bottom: `clamp(6px, calc(${(100 - topPct).toFixed(3)}% + 4px), calc(100% - 26px))`,
              }
            : {
                top: `clamp(6px, calc(${bottomPct.toFixed(3)}% + 4px), calc(100% - 26px))`,
              };
      labelStyle = vertStyle;
    }

    return {
      leftPct,
      topPct,
      widthPct,
      heightPct,
      isScreen,
      isGame,
      isPreview,
      label: isGame
        ? "Example. The game picks the real place"
        : isPreview
          ? placeLabel === "the whole screen"
            ? "Whole screen"
            : placeLabel
          : `${prefix} ${placeLabel}`,
      labelStyle,
    };
  };

  let hereOverlay: HereOverlay | null = null;
  if (openEffectClip && !studio.solo && studio.activeMoment === null) {
    if (pickingMode === null) {
      hereOverlay = buildHereOverlay(openEffectClip.place, false);
    } else if (pickingMode === "place" && hoverPick !== null) {
      hereOverlay = buildHereOverlay(hoverPick, true);
    }
  }
  hereAnchorRef.current = hereOverlay
    ? {
        leftPct: hereOverlay.leftPct,
        widthPct: hereOverlay.widthPct,
        isScreen: hereOverlay.isScreen,
        isGame: hereOverlay.isGame,
      }
    : null;

  const resolvePickFromClient = (
    clientX: number,
    clientY: number,
  ): Place | null => {
    if (!pickingMode || !openEffectClip) return null;
    const boxEl = stageBoxRef.current;
    if (!boxEl) return null;
    const rect = boxEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const sceneX =
      ((clientX - rect.left) / rect.width) * activeLayout.size.width;
    const sceneY =
      ((clientY - rect.top) / rect.height) * activeLayout.size.height;
    const picked = studio.pickPlaceAt(sceneX, sceneY, pickingMode);
    if (!picked) return null;
    if (
      pickingMode === "place" &&
      picked.kind === "screen" &&
      (openEffectClip.recipe.kind === "glow" ||
        openEffectClip.recipe.kind === "sheen")
    ) {
      return null;
    }
    return picked;
  };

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
      if (
        nextPlace.kind === "screen" &&
        (openEffectClip.recipe.kind === "glow" ||
          openEffectClip.recipe.kind === "sheen")
      ) {
        return;
      }
      const updated = changeEffectPlace(
        openEffectClip,
        nextPlace,
        studio.docState.scene.layouts.landscape.size.width,
      );
      studio.runCommand({
        kind: "change-clip",
        clipId: openEffectClip.id,
        clip: updated,
      });
    }
    setHoverPick(null);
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
            showMarks &&
            !openEffectClip &&
            !(studio.activeMoment !== null && !studio.momentDone)
              ? "stage-hits"
              : "stage-hits nomarks"
          }
          hidden={studio.solo}
        >
          {studio.openSequence ? (
            <div className="here all" aria-hidden="true">
              <span>
                <StudioIcon name="sequence" className="ic" />
                On the whole screen
              </span>
            </div>
          ) : selection?.kind === "scene" && !openEffectClip ? (
            <div className="here all plain" aria-hidden="true" />
          ) : null}
          {hereOverlay ? (
            <>
              {!hereOverlay.isPreview || hereOverlay.isScreen ? (
                <div
                  className={`here${hereOverlay.isScreen ? " all" : ""}${hereOverlay.isGame ? " game" : ""}${hereOverlay.isPreview ? " pick-preview" : ""}`}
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
                />
              ) : null}
              <span
                ref={(node) => {
                  const prev = hereLabelRef.current;
                  if (prev && prev !== node) {
                    labelObserverRef.current?.unobserve(prev);
                  }
                  hereLabelRef.current = node;
                  if (node && node !== prev) {
                    labelObserverRef.current?.observe(node);
                  }
                }}
                className={`here-label${hereOverlay.isGame ? " game" : ""}`}
                style={hereOverlay.labelStyle}
              >
                <StudioIcon name="pin" className="ic" />
                <span className="here-label-text">{hereOverlay.label}</span>
              </span>
            </>
          ) : null}
          {pickingMode !== null && openEffectClip ? (
            <>
              {analysis.hitBoxes.map((hit) => {
                if (pickingMode === "example") {
                  if (!hit.isSymbolCell || !hit.cell) return null;
                  const activeCell =
                    hoverPick?.kind === "reel" ? hoverPick : examplePos;
                  const isActive =
                    activeCell !== undefined &&
                    activeCell.column === hit.cell.column &&
                    activeCell.row === hit.cell.row;
                  return (
                    <div
                      key={`pick:${hit.key}`}
                      className="hit place"
                      aria-hidden="true"
                      data-active={isActive ? "true" : undefined}
                      style={{
                        left: `${hit.leftPct.toFixed(3)}%`,
                        top: `${hit.topPct.toFixed(3)}%`,
                        width: `${hit.widthPct.toFixed(3)}%`,
                        height: `${hit.heightPct.toFixed(3)}%`,
                      }}
                    />
                  );
                }
                const reelCell = hit.isSymbolCell ? hit.cell : undefined;
                const isPickableElement =
                  !hit.isSymbolCell &&
                  hit.item.target.kind === "element" &&
                  hit.item.elementKind !== "background" &&
                  hit.item.elementKind !== "reels";
                if (!reelCell && !isPickableElement) return null;
                const activePlace = hoverPick ?? openEffectClip.place;
                const isActive = reelCell
                  ? activePlace.kind === "reel" &&
                    activePlace.column === reelCell.column &&
                    activePlace.row === reelCell.row
                  : activePlace.kind === "element" &&
                    hit.item.target.kind === "element" &&
                    activePlace.id === hit.item.target.id;
                return (
                  <div
                    key={`pick:${hit.key}`}
                    className="hit place"
                    aria-hidden="true"
                    data-active={isActive ? "true" : undefined}
                    style={{
                      left: `${hit.leftPct.toFixed(3)}%`,
                      top: `${hit.topPct.toFixed(3)}%`,
                      width: `${hit.widthPct.toFixed(3)}%`,
                      height: `${hit.heightPct.toFixed(3)}%`,
                    }}
                  >
                    {!reelCell ? (
                      <span className="tag">{hit.item.name}</span>
                    ) : null}
                  </div>
                );
              })}
              <div
                className="stage-pick-layer"
                role="region"
                aria-label={
                  pickingMode === "example"
                    ? "Pick an example place on the reels"
                    : "Pick a place on the scene"
                }
                onPointerMove={(event) => {
                  setHoverPick(
                    resolvePickFromClient(event.clientX, event.clientY),
                  );
                }}
                onPointerLeave={() => {
                  setHoverPick(null);
                }}
                onPointerDown={(event) => {
                  if (event.pointerType === "mouse" && event.button !== 0)
                    return;
                  setHoverPick(
                    resolvePickFromClient(event.clientX, event.clientY),
                  );
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  event.preventDefault();
                  const picked = resolvePickFromClient(
                    event.clientX,
                    event.clientY,
                  );
                  if (picked) {
                    pickPlace(picked);
                  }
                }}
              />
            </>
          ) : (
            analysis.hitBoxes.map((hit) => {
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
                        const prev = tagNodesRef.current.get(hit.key);
                        if (prev && prev !== node) {
                          labelObserverRef.current?.unobserve(prev);
                        }
                        if (node) {
                          tagNodesRef.current.set(hit.key, node);
                          if (node !== prev) {
                            labelObserverRef.current?.observe(node);
                          }
                        } else {
                          tagNodesRef.current.delete(hit.key);
                        }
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
            })
          )}
        </div>
      </div>
    </div>
  );
}
