import {
  BLOCK_MIN_LENGTH_MS,
  BLOCK_MIN_START_FROM_END_MS,
  SEQUENCE_MAX_LENGTH_MS,
  SEQUENCE_MIN_LENGTH_MS,
  SEQUENCE_STEP_MS,
  blockLengthSliderRange,
  blockStartSliderRange,
  clipNeedsBlockPlace,
  roundToSequenceStepMs,
  sequenceLengthSliderRange,
} from "@slotbench/animatica-document";
import type { Clip, Place, Sequence } from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { StudioIcon } from "../../icons.tsx";
import { selectionKey } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";
import { clipKindMeta } from "./clip-list.tsx";
import { formatClipRowKb, formatSeconds } from "./format-sizes.ts";

function clipSubjectInfo(
  clip: Clip | undefined,
  itemNameByKey: ReadonlyMap<string, string>,
  itemThumbByKey: ReadonlyMap<string, string | undefined>,
  thumbnailUrl: (id: string) => string | undefined,
): {
  readonly subjectName: string;
  readonly thumbUrl: string | undefined;
} {
  if (!clip) {
    return { subjectName: "Missing clip", thumbUrl: undefined };
  }
  if (clip.kind === "movement") {
    const key = selectionKey(clip.target);
    const subjectName = itemNameByKey.get(key) ?? clip.target.id;
    const picId = itemThumbByKey.get(key);
    return {
      subjectName,
      thumbUrl: picId ? thumbnailUrl(picId) : undefined,
    };
  }
  return {
    subjectName: "The scene",
    thumbUrl: clip.kind === "frames" ? thumbnailUrl(clip.sheet) : undefined,
  };
}

function encodePlaceValue(place: Place | undefined): string {
  if (place?.kind === "game") return "game";
  if (place?.kind === "reel") {
    return `${place.column.toString()}.${place.row.toString()}`;
  }
  return "0.0";
}

function decodePlaceValue(value: string): Place {
  if (value === "game") return { kind: "game" };
  const [colStr, rowStr] = value.split(".");
  return {
    kind: "reel",
    column: Number(colStr ?? 0),
    row: Number(rowStr ?? 0),
  };
}

export function SequencePanel({ sequence }: { readonly sequence: Sequence }) {
  const studio = useStudio();
  const [renameValue, setRenameValue] = useState(sequence.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [markerMenuIndex, setMarkerMenuIndex] = useState<number | null>(null);
  const [renamingMarkerIndex, setRenamingMarkerIndex] = useState<number | null>(
    null,
  );
  const [markerRenameValue, setMarkerRenameValue] = useState("");
  const [markerRenameError, setMarkerRenameError] = useState<string | null>(
    null,
  );

  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const markerMenuRef = useRef<HTMLDivElement | null>(null);
  const markerMoreButtonsRef = useRef<Map<number, HTMLButtonElement>>(
    new Map(),
  );
  const markerRenameInputRef = useRef<HTMLInputElement | null>(null);
  const markerRenameRowRef = useRef<HTMLDivElement | null>(null);

  const renamingNewSequence = studio?.renamingNewSequence ?? false;

  useEffect(() => {
    setMarkerMenuIndex(null);
    setRenamingMarkerIndex(null);
    setMarkerRenameError(null);
  }, [sequence.id]);

  useEffect(() => {
    if (!renamingNewSequence) return;
    setRenameValue(sequence.name);
    setRenameError(null);
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [renamingNewSequence, sequence.id, sequence.name]);

  // Focus first marker menu item and close on outside click / Escape.
  useEffect(() => {
    if (markerMenuIndex === null) return;
    const firstItem = markerMenuRef.current?.querySelector<HTMLButtonElement>(
      'button[role="menuitem"]',
    );
    firstItem?.focus();

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (markerMenuRef.current?.contains(target)) return;
      const moreBtn = markerMoreButtonsRef.current.get(markerMenuIndex);
      if (moreBtn?.contains(target)) return;
      setMarkerMenuIndex(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const idx = markerMenuIndex;
        setMarkerMenuIndex(null);
        markerMoreButtonsRef.current.get(idx)?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [markerMenuIndex]);

  // Focus marker rename input and keep it visible above the phone keyboard.
  useEffect(() => {
    if (renamingMarkerIndex === null) return;
    const detailsEl = document.querySelector<HTMLElement>(".details");
    const input = markerRenameInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
    const ensureVisible = () => {
      const row = markerRenameRowRef.current;
      if (!row) return;
      const vv = window.visualViewport;
      const visibleHeight = vv ? vv.height : window.innerHeight;
      const visibleTop = vv ? vv.offsetTop : 0;
      const visibleBottom = visibleTop + visibleHeight;
      const kbInset = Math.max(0, window.innerHeight - visibleHeight);
      if (detailsEl) {
        detailsEl.style.paddingBottom =
          kbInset > 0 ? `${Math.ceil(kbInset + 80).toString()}px` : "";
      }
      row.scrollIntoView({ block: "nearest", behavior: "auto" });
      const rect = row.getBoundingClientRect();
      if (rect.bottom > visibleBottom - 8) {
        window.scrollBy({
          top: rect.bottom - (visibleBottom - 16),
          behavior: "auto",
        });
      } else if (rect.top < visibleTop + 8) {
        window.scrollBy({
          top: rect.top - (visibleTop + 16),
          behavior: "auto",
        });
      }
    };
    ensureVisible();
    const raf = requestAnimationFrame(ensureVisible);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", ensureVisible);
    vv?.addEventListener("scroll", ensureVisible);
    window.addEventListener("resize", ensureVisible);
    return () => {
      cancelAnimationFrame(raf);
      if (detailsEl) detailsEl.style.paddingBottom = "";
      vv?.removeEventListener("resize", ensureVisible);
      vv?.removeEventListener("scroll", ensureVisible);
      window.removeEventListener("resize", ensureVisible);
    };
  }, [renamingMarkerIndex]);

  const [openedSliderRange, setOpenedSliderRange] = useState<{
    readonly seqId: string;
    readonly minMs: number;
    readonly maxMs: number;
  }>(() => ({
    seqId: sequence.id,
    minMs: Math.min(SEQUENCE_MIN_LENGTH_MS, sequence.length),
    maxMs: Math.max(SEQUENCE_MAX_LENGTH_MS, sequence.length),
  }));

  const effectiveOpenedMinMs =
    openedSliderRange.seqId === sequence.id
      ? Math.min(openedSliderRange.minMs, sequence.length)
      : Math.min(SEQUENCE_MIN_LENGTH_MS, sequence.length);

  const effectiveOpenedMaxMs =
    openedSliderRange.seqId === sequence.id
      ? Math.max(openedSliderRange.maxMs, sequence.length)
      : Math.max(SEQUENCE_MAX_LENGTH_MS, sequence.length);

  useEffect(() => {
    setOpenedSliderRange((prev) => {
      if (prev.seqId !== sequence.id) {
        return {
          seqId: sequence.id,
          minMs: Math.min(SEQUENCE_MIN_LENGTH_MS, sequence.length),
          maxMs: Math.max(SEQUENCE_MAX_LENGTH_MS, sequence.length),
        };
      }
      const nextMin = Math.min(prev.minMs, sequence.length);
      const nextMax = Math.max(prev.maxMs, sequence.length);
      if (nextMin !== prev.minMs || nextMax !== prev.maxMs) {
        return { seqId: sequence.id, minMs: nextMin, maxMs: nextMax };
      }
      return prev;
    });
  }, [sequence.id, sequence.length]);

  const currentSelectedBlock = studio?.selectedBlockId
    ? sequence.blocks.find((b) => b.id === studio.selectedBlockId)
    : undefined;
  const selectedBlockKey = currentSelectedBlock
    ? `${sequence.id}:${currentSelectedBlock.id}`
    : null;

  const [openedBlockRange, setOpenedBlockRange] = useState<{
    readonly key: string | null;
    readonly startMinMs: number;
    readonly startMaxMs: number;
    readonly lenMinMs: number;
    readonly lenMaxMs: number;
  }>(() => ({
    key: selectedBlockKey,
    startMinMs: 0,
    startMaxMs: currentSelectedBlock
      ? Math.max(
          0,
          sequence.length - BLOCK_MIN_START_FROM_END_MS,
          currentSelectedBlock.start,
        )
      : Math.max(0, sequence.length - BLOCK_MIN_START_FROM_END_MS),
    lenMinMs: currentSelectedBlock
      ? Math.min(BLOCK_MIN_LENGTH_MS, currentSelectedBlock.length)
      : BLOCK_MIN_LENGTH_MS,
    lenMaxMs: currentSelectedBlock
      ? Math.max(
          BLOCK_MIN_LENGTH_MS,
          sequence.length - currentSelectedBlock.start,
        )
      : sequence.length,
  }));

  useEffect(() => {
    if (!currentSelectedBlock || !selectedBlockKey) {
      setOpenedBlockRange((prev) =>
        prev.key === null ? prev : { ...prev, key: null },
      );
      return;
    }
    const naturalStartMax = Math.max(
      0,
      sequence.length - BLOCK_MIN_START_FROM_END_MS,
      currentSelectedBlock.start,
    );
    const naturalLenMin = Math.min(
      BLOCK_MIN_LENGTH_MS,
      currentSelectedBlock.length,
    );
    const naturalLenMax = Math.max(
      naturalLenMin,
      sequence.length - currentSelectedBlock.start,
    );
    setOpenedBlockRange((prev) => {
      if (prev.key !== selectedBlockKey) {
        return {
          key: selectedBlockKey,
          startMinMs: 0,
          startMaxMs: naturalStartMax,
          lenMinMs: naturalLenMin,
          lenMaxMs: naturalLenMax,
        };
      }
      const nextStartMin = Math.min(
        prev.startMinMs,
        currentSelectedBlock.start,
      );
      const nextStartMax = Math.max(prev.startMaxMs, naturalStartMax);
      const nextLenMin = Math.min(prev.lenMinMs, naturalLenMin);
      const nextLenMax = Math.max(prev.lenMaxMs, naturalLenMax);
      if (
        nextStartMin !== prev.startMinMs ||
        nextStartMax !== prev.startMaxMs ||
        nextLenMin !== prev.lenMinMs ||
        nextLenMax !== prev.lenMaxMs
      ) {
        return {
          key: selectedBlockKey,
          startMinMs: nextStartMin,
          startMaxMs: nextStartMax,
          lenMinMs: nextLenMin,
          lenMaxMs: nextLenMax,
        };
      }
      return prev;
    });
  }, [currentSelectedBlock, selectedBlockKey, sequence.length]);

  const sliderGestureRef = useRef<{
    readonly owner: string;
    readonly sliderId: string;
    readonly mode: "pointer" | "key";
    readonly pointerId?: number;
    readonly key?: string;
  } | null>(null);

  useEffect(() => {
    if (!studio) return;
    const onPointerUp = (e: PointerEvent) => {
      const g = sliderGestureRef.current;
      if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
      sliderGestureRef.current = null;
      studio.endGesture(g.owner);
    };
    const onPointerCancel = (e: PointerEvent) => {
      const g = sliderGestureRef.current;
      if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
      sliderGestureRef.current = null;
      studio.cancelGesture(g.owner);
    };
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    return () => {
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
    };
  }, [studio]);

  if (!studio) return null;

  const {
    docState,
    analysis,
    selectedBlockId,
    closeSequenceView,
    clearRenamingNewSequence,
    checkCommand,
    runCommand,
    beginGesture,
    hasActiveGesture,
    runGestureCommand,
    endGesture,
    cancelGesture,
    selectBlock,
    openBlockOwnClip,
    getSequenceTimeMs,
    sequenceTimeMsRef,
    thumbnailUrl,
  } = studio;

  const SLIDER_KEYS = new Set([
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
    "Home",
    "End",
    "PageUp",
    "PageDown",
  ]);

  const handleSliderPointerDown = (
    sliderId: string,
    e: ReactPointerEvent<HTMLInputElement>,
  ) => {
    if (e.button !== 0) return;
    if (hasActiveGesture()) {
      e.preventDefault();
      return;
    }
    const owner = `slider-ptr:${sliderId}:${e.pointerId.toString()}`;
    if (beginGesture(owner)) {
      sliderGestureRef.current = {
        owner,
        sliderId,
        mode: "pointer",
        pointerId: e.pointerId,
      };
    }
  };

  const handleSliderPointerUp = (
    sliderId: string,
    e: ReactPointerEvent<HTMLInputElement>,
  ) => {
    const g = sliderGestureRef.current;
    if (
      g &&
      g.mode === "pointer" &&
      g.sliderId === sliderId &&
      g.pointerId === e.pointerId
    ) {
      sliderGestureRef.current = null;
      endGesture(g.owner);
    }
  };

  const handleSliderLostPointerCapture = (
    sliderId: string,
    e: ReactPointerEvent<HTMLInputElement>,
  ) => {
    const g = sliderGestureRef.current;
    if (
      g &&
      g.mode === "pointer" &&
      g.sliderId === sliderId &&
      g.pointerId === e.pointerId
    ) {
      sliderGestureRef.current = null;
      cancelGesture(g.owner);
    }
  };

  const handleSliderKeyDown = (
    sliderId: string,
    e: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (!SLIDER_KEYS.has(e.key)) return;
    if (!e.repeat) {
      if (hasActiveGesture()) {
        e.preventDefault();
        return;
      }
      const owner = `slider-key:${sliderId}:${e.key}`;
      if (beginGesture(owner)) {
        sliderGestureRef.current = {
          owner,
          sliderId,
          mode: "key",
          key: e.key,
        };
      }
    } else {
      const g = sliderGestureRef.current;
      if (
        !g ||
        g.mode !== "key" ||
        g.sliderId !== sliderId ||
        g.key !== e.key
      ) {
        e.preventDefault();
      }
    }
  };

  const handleSliderKeyUp = (
    sliderId: string,
    e: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    const g = sliderGestureRef.current;
    if (g && g.mode === "key" && g.sliderId === sliderId && g.key === e.key) {
      sliderGestureRef.current = null;
      endGesture(g.owner);
    }
  };

  const handleSliderBlur = (sliderId: string) => {
    const g = sliderGestureRef.current;
    if (g && g.sliderId === sliderId) {
      sliderGestureRef.current = null;
      endGesture(g.owner);
    }
  };

  const applySliderCommand = (
    sliderId: string,
    cmd: Parameters<typeof runCommand>[0],
  ) => {
    const g = sliderGestureRef.current;
    if (g && g.sliderId === sliderId) {
      if (!hasActiveGesture()) return;
      runGestureCommand(cmd, g.owner);
    } else if (!hasActiveGesture()) {
      runCommand(cmd);
    }
  };

  const sizeEntry = docState.sizes.clips.find((c) => c.clipId === sequence.id);
  const sizeInfo =
    sizeEntry === undefined || sizeEntry.bytes === "not-known"
      ? { text: "not known" }
      : formatClipRowKb(sizeEntry.bytes);

  const itemNameByKey = new Map(analysis.items.map((it) => [it.key, it.name]));
  const itemThumbByKey = new Map(
    analysis.items.map((it) => [it.key, it.thumbnailId]),
  );

  const selectedBlock = selectedBlockId
    ? sequence.blocks.find((b) => b.id === selectedBlockId)
    : undefined;
  const targetClip = selectedBlock
    ? docState.motion?.clips.find((c) => c.id === selectedBlock.clipId)
    : undefined;

  const seqStatus = analysis.items
    .find((it) => it.target.kind === "scene")
    ?.clips.find((c) => c.clip.id === sequence.id);

  const handleRenameInput = (nextVal: string) => {
    setRenameValue(nextVal);
    const check = checkCommand({
      kind: "rename-clip",
      clipId: sequence.id,
      name: nextVal,
    });
    setRenameError(check.ok ? null : check.message);
  };

  const commitRename = (fromBlur: boolean) => {
    const res = runCommand({
      kind: "rename-clip",
      clipId: sequence.id,
      name: renameValue,
    });
    if (res.ok) {
      setRenameError(null);
      clearRenamingNewSequence();
    } else if (fromBlur) {
      setRenameError(null);
      clearRenamingNewSequence();
    } else {
      setRenameError(res.message);
    }
  };

  const startMarkerRename = (idx: number, currentName: string) => {
    setMarkerMenuIndex(null);
    setMarkerRenameValue(currentName);
    setMarkerRenameError(null);
    setRenamingMarkerIndex(idx);
  };

  const handleMarkerRenameInput = (idx: number, nextVal: string) => {
    setMarkerRenameValue(nextVal);
    const check = checkCommand({
      kind: "rename-sequence-marker",
      clipId: sequence.id,
      markerIndex: idx,
      name: nextVal,
    });
    setMarkerRenameError(check.ok ? null : check.message);
  };

  const submitMarkerRename = (idx: number, fromBlur: boolean) => {
    const res = runCommand({
      kind: "rename-sequence-marker",
      clipId: sequence.id,
      markerIndex: idx,
      name: markerRenameValue,
    });
    if (res.ok) {
      setRenamingMarkerIndex(null);
      setMarkerRenameError(null);
      if (!fromBlur) {
        requestAnimationFrame(() => {
          markerMoreButtonsRef.current.get(idx)?.focus();
        });
      }
    } else if (fromBlur) {
      setRenamingMarkerIndex(null);
      setMarkerRenameError(null);
    } else {
      setMarkerRenameError(res.message);
    }
  };

  const cancelMarkerRename = (idx: number) => {
    setRenamingMarkerIndex(null);
    setMarkerRenameError(null);
    requestAnimationFrame(() => {
      markerMoreButtonsRef.current.get(idx)?.focus();
    });
  };

  const handleMarkerMenuKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    idx: number,
  ) => {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]',
      ),
    );
    if (items.length === 0) return;
    const currentIdx = items.findIndex((el) => el === document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIdx + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setMarkerMenuIndex(null);
      markerMoreButtonsRef.current.get(idx)?.focus();
    }
  };

  const lengthRange = sequenceLengthSliderRange(sequence, {
    minMs: effectiveOpenedMinMs,
    maxMs: effectiveOpenedMaxMs,
  });
  const activeBlockBounds =
    selectedBlock &&
    openedBlockRange.key === `${sequence.id}:${selectedBlock.id}`
      ? openedBlockRange
      : undefined;
  const blockStartRange = selectedBlock
    ? blockStartSliderRange(sequence, selectedBlock, {
        ...(activeBlockBounds !== undefined
          ? {
              minMs: activeBlockBounds.startMinMs,
              maxMs: activeBlockBounds.startMaxMs,
            }
          : {}),
      })
    : {
        min: 0,
        max: Math.max(0, sequence.length - BLOCK_MIN_START_FROM_END_MS),
      };
  const blockLenRange = selectedBlock
    ? blockLengthSliderRange(sequence, selectedBlock, {
        ...(activeBlockBounds !== undefined
          ? {
              minMs: activeBlockBounds.lenMinMs,
              maxMs: activeBlockBounds.lenMaxMs,
            }
          : {}),
      })
    : { min: BLOCK_MIN_LENGTH_MS, max: sequence.length };
  const maxStartMs = blockStartRange.max;
  const maxBlockLenMs = blockLenRange.max;

  const blockMeta = targetClip ? clipKindMeta(targetClip.kind) : undefined;
  const subjectInfo = selectedBlock
    ? clipSubjectInfo(targetClip, itemNameByKey, itemThumbByKey, thumbnailUrl)
    : undefined;
  const showPlaceSelect =
    targetClip !== undefined && clipNeedsBlockPlace(targetClip);
  const matchingMarker = selectedBlock
    ? sequence.markers.find((m) => m.at === selectedBlock.start)
    : undefined;

  const gridCols = docState.scene.grid.columns;
  const gridRows = docState.scene.grid.rows;

  return (
    <div className="seq-panel">
      <div className="panel-head">
        <div className="panel-title">
          <IconButton
            type="button"
            size="small"
            className="panel-back"
            label="Back"
            onClick={closeSequenceView}
          >
            <StudioIcon name="back" />
          </IconButton>
          {renamingNewSequence ? (
            <div className="seq-rename-head">
              <input
                ref={renameInputRef}
                id="ren"
                className="field"
                value={renameValue}
                aria-label="Name of this clip"
                aria-invalid={renameError !== null}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => {
                  handleRenameInput(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitRename(false);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setRenameError(null);
                    clearRenamingNewSequence();
                  }
                }}
                onBlur={() => {
                  commitRename(true);
                }}
              />
              {renameError ? (
                <small role="alert" className="seq-rename-err">
                  {renameError}
                </small>
              ) : null}
            </div>
          ) : (
            <h2 tabIndex={-1}>{sequence.name}</h2>
          )}
          <span className="spacer" />
          <Chip title="What this clip adds to the game's download">
            {sizeInfo.text}
          </Chip>
        </div>
        <p className="panel-sub">
          The scene · Sequence. Several clips, arranged in time.
        </p>
      </div>
      <div className="panel-body">
        {seqStatus && !seqStatus.playable && seqStatus.problems.length > 0 ? (
          <section className="panel-sec">
            <div className="warnbox">{seqStatus.problems[0]?.message}</div>
          </section>
        ) : null}
        <section className="panel-sec">
          {selectedBlock && subjectInfo ? (
            <>
              <div className="panel-sec-h">
                <h3>Selected block</h3>
                <span className="spacer" />
                <Button
                  type="button"
                  size="small"
                  onClick={() => {
                    const res = runCommand({
                      kind: "remove-sequence-block",
                      clipId: sequence.id,
                      blockId: selectedBlock.id,
                    });
                    if (res.ok) selectBlock(null);
                  }}
                >
                  Remove
                </Button>
              </div>
              {targetClip && targetClip.kind !== "sequence" && blockMeta ? (
                <button
                  type="button"
                  className="clip"
                  onClick={() => {
                    openBlockOwnClip(selectedBlock);
                  }}
                >
                  <span className="pic" aria-hidden="true">
                    {subjectInfo.thumbUrl ? (
                      <img src={subjectInfo.thumbUrl} alt="" />
                    ) : (
                      <StudioIcon name={blockMeta.icon} className="ic" />
                    )}
                  </span>
                  <span className="tx">
                    <b>
                      {subjectInfo.subjectName} · {targetClip.name}
                    </b>
                    <small>
                      <StudioIcon name={blockMeta.icon} className="ic" />
                      <span className="clip-meta-text">
                        Show the clip itself
                      </span>
                    </small>
                  </span>
                </button>
              ) : targetClip?.kind === "sequence" ? (
                <div className="clip clip-warn">
                  <span className="pic att" aria-hidden="true">
                    <StudioIcon name="warn" className="clip-warn-icon" />
                  </span>
                  <span className="tx">
                    <b>{targetClip.name}</b>
                    <small>
                      <span className="clip-meta-text">
                        A sequence cannot contain another sequence.
                      </span>
                    </small>
                  </span>
                </div>
              ) : (
                <div className="clip clip-warn">
                  <span className="pic att" aria-hidden="true">
                    <StudioIcon name="warn" className="clip-warn-icon" />
                  </span>
                  <span className="tx">
                    <b>missing clip</b>
                    <small>
                      <span className="clip-meta-text">
                        The block’s clip is missing.
                      </span>
                    </small>
                  </span>
                </div>
              )}
              <div style={{ height: 6 }} />
              <div className="f">
                <label htmlFor="s-b-at">Starts</label>
                <input
                  type="range"
                  id="s-b-at"
                  min={blockStartRange.min}
                  max={maxStartMs}
                  step={SEQUENCE_STEP_MS}
                  value={Math.min(selectedBlock.start, maxStartMs)}
                  onPointerDown={(e) => {
                    handleSliderPointerDown(`s-b-at-${selectedBlock.id}`, e);
                  }}
                  onPointerUp={(e) => {
                    handleSliderPointerUp(`s-b-at-${selectedBlock.id}`, e);
                  }}
                  onLostPointerCapture={(e) => {
                    handleSliderLostPointerCapture(
                      `s-b-at-${selectedBlock.id}`,
                      e,
                    );
                  }}
                  onKeyDown={(e) => {
                    handleSliderKeyDown(`s-b-at-${selectedBlock.id}`, e);
                  }}
                  onKeyUp={(e) => {
                    handleSliderKeyUp(`s-b-at-${selectedBlock.id}`, e);
                  }}
                  onChange={(e) => {
                    applySliderCommand(`s-b-at-${selectedBlock.id}`, {
                      kind: "move-sequence-block",
                      clipId: sequence.id,
                      blockId: selectedBlock.id,
                      start: Number(e.target.value),
                    });
                  }}
                  onBlur={() => {
                    handleSliderBlur(`s-b-at-${selectedBlock.id}`);
                  }}
                />
                <output htmlFor="s-b-at">
                  {(selectedBlock.start / 1000).toFixed(2)} s
                </output>
              </div>
              <div className="f">
                <label htmlFor="s-b-len">Lasts</label>
                <input
                  type="range"
                  id="s-b-len"
                  min={blockLenRange.min}
                  max={maxBlockLenMs}
                  step={SEQUENCE_STEP_MS}
                  value={Math.min(selectedBlock.length, maxBlockLenMs)}
                  onPointerDown={(e) => {
                    handleSliderPointerDown(`s-b-len-${selectedBlock.id}`, e);
                  }}
                  onPointerUp={(e) => {
                    handleSliderPointerUp(`s-b-len-${selectedBlock.id}`, e);
                  }}
                  onLostPointerCapture={(e) => {
                    handleSliderLostPointerCapture(
                      `s-b-len-${selectedBlock.id}`,
                      e,
                    );
                  }}
                  onKeyDown={(e) => {
                    handleSliderKeyDown(`s-b-len-${selectedBlock.id}`, e);
                  }}
                  onKeyUp={(e) => {
                    handleSliderKeyUp(`s-b-len-${selectedBlock.id}`, e);
                  }}
                  onChange={(e) => {
                    applySliderCommand(`s-b-len-${selectedBlock.id}`, {
                      kind: "resize-sequence-block",
                      clipId: sequence.id,
                      blockId: selectedBlock.id,
                      length: Number(e.target.value),
                    });
                  }}
                  onBlur={() => {
                    handleSliderBlur(`s-b-len-${selectedBlock.id}`);
                  }}
                />
                <output htmlFor="s-b-len">
                  {formatSeconds(Math.min(selectedBlock.length, maxBlockLenMs))}
                </output>
              </div>
              {showPlaceSelect ? (
                <>
                  <div className="f bpl">
                    <label className="fl" htmlFor="bpl">
                      Appears at
                    </label>
                    <select
                      id="bpl"
                      className="field bsel"
                      value={encodePlaceValue(selectedBlock.place)}
                      onChange={(e) => {
                        runCommand({
                          kind: "set-sequence-block-place",
                          clipId: sequence.id,
                          blockId: selectedBlock.id,
                          place: decodePlaceValue(e.target.value),
                        });
                      }}
                    >
                      {Array.from({ length: gridCols }, (_, col) =>
                        Array.from({ length: gridRows }, (_, row) => (
                          <option
                            key={`${col.toString()}.${row.toString()}`}
                            value={`${col.toString()}.${row.toString()}`}
                          >
                            Reel {(col + 1).toString()}, row{" "}
                            {(row + 1).toString()}
                          </option>
                        )),
                      )}
                      <option value="game">Where the game picks</option>
                    </select>
                  </div>
                  {selectedBlock.place?.kind === "game" ? (
                    <p className="panel-note">
                      The game has to say where, or the whole sequence doesn’t
                      play. Here it plays at an example place.
                    </p>
                  ) : null}
                </>
              ) : null}
              {matchingMarker ? (
                <p className="panel-note">
                  Starts on the marker <b>{matchingMarker.name}</b>.
                </p>
              ) : null}
            </>
          ) : (
            <>
              <div className="panel-sec-h">
                <h3>Whole sequence</h3>
              </div>
              <div className="f">
                <label htmlFor="s-q-len">Lasts</label>
                <input
                  type="range"
                  id="s-q-len"
                  min={lengthRange.min}
                  max={lengthRange.max}
                  step={SEQUENCE_STEP_MS}
                  value={sequence.length}
                  onPointerDown={(e) => {
                    handleSliderPointerDown(`s-q-len-${sequence.id}`, e);
                  }}
                  onPointerUp={(e) => {
                    handleSliderPointerUp(`s-q-len-${sequence.id}`, e);
                  }}
                  onLostPointerCapture={(e) => {
                    handleSliderLostPointerCapture(`s-q-len-${sequence.id}`, e);
                  }}
                  onKeyDown={(e) => {
                    handleSliderKeyDown(`s-q-len-${sequence.id}`, e);
                  }}
                  onKeyUp={(e) => {
                    handleSliderKeyUp(`s-q-len-${sequence.id}`, e);
                  }}
                  onChange={(e) => {
                    applySliderCommand(`s-q-len-${sequence.id}`, {
                      kind: "set-sequence-length",
                      clipId: sequence.id,
                      length: Number(e.target.value),
                    });
                  }}
                  onBlur={() => {
                    handleSliderBlur(`s-q-len-${sequence.id}`);
                  }}
                />
                <output htmlFor="s-q-len">
                  {sequence.length % 100 === 0
                    ? `${(sequence.length / 1000).toFixed(1)} s`
                    : `${(sequence.length / 1000).toFixed(2)} s`}
                </output>
              </div>
              <p className="panel-note">
                {sequence.blocks.length > 0
                  ? "Select a block to change when it starts."
                  : "Add a clip under the scene."}
              </p>
            </>
          )}
        </section>

        <section className="panel-sec">
          <div className="panel-sec-h">
            <h3>Markers</h3>
            <span className="spacer" />
            <Button
              type="button"
              size="small"
              onClick={() => {
                const liveMs = getSequenceTimeMs();
                const tMs =
                  liveMs !== null ? liveMs : sequenceTimeMsRef.current;
                const at = Math.max(
                  0,
                  Math.min(sequence.length, roundToSequenceStepMs(tMs)),
                );
                runCommand({
                  kind: "add-sequence-marker",
                  clipId: sequence.id,
                  at,
                });
              }}
            >
              <StudioIcon name="plus" />
              Add
            </Button>
          </div>
          {sequence.markers.length === 0 ? (
            <p className="panel-note">No markers yet.</p>
          ) : (
            sequence.markers.map((marker, idx) => {
              const isRenaming = renamingMarkerIndex === idx;
              const isMenuOpen = markerMenuIndex === idx;
              if (isRenaming) {
                return (
                  <div
                    key={idx.toString()}
                    ref={markerRenameRowRef}
                    className="mrow mren ren"
                  >
                    <StudioIcon name="flag" className="ic" />
                    <div>
                      <input
                        ref={markerRenameInputRef}
                        id="mren"
                        value={markerRenameValue}
                        aria-label="Name of this marker"
                        aria-invalid={markerRenameError !== null}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(e) => {
                          handleMarkerRenameInput(idx, e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            submitMarkerRename(idx, false);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            cancelMarkerRename(idx);
                          }
                        }}
                        onBlur={() => {
                          submitMarkerRename(idx, true);
                        }}
                      />
                      <small
                        id="mrenn"
                        role={markerRenameError ? "alert" : undefined}
                        className={markerRenameError ? "bad" : undefined}
                      >
                        {markerRenameError ?? ""}
                      </small>
                    </div>
                  </div>
                );
              }
              return (
                <div key={idx.toString()} className="mrow">
                  <div className="kv">
                    <span>
                      <StudioIcon name="flag" className="ic" />
                      <span className="kv-name">{marker.name}</span>
                    </span>
                    <b>{(marker.at / 1000).toFixed(2)} s</b>
                  </div>
                  <IconButton
                    ref={(node) => {
                      if (node) markerMoreButtonsRef.current.set(idx, node);
                      else markerMoreButtonsRef.current.delete(idx);
                    }}
                    type="button"
                    size="small"
                    className="more"
                    label={`More for ${marker.name}`}
                    aria-haspopup="menu"
                    aria-expanded={isMenuOpen}
                    onClick={() => {
                      setMarkerMenuIndex((prev) => (prev === idx ? null : idx));
                    }}
                  >
                    <StudioIcon name="more" className="ic" />
                  </IconButton>
                  {isMenuOpen ? (
                    <div
                      ref={markerMenuRef}
                      className="menu"
                      role="menu"
                      onKeyDown={(e) => {
                        handleMarkerMenuKeyDown(e, idx);
                      }}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          startMarkerRename(idx, marker.name);
                        }}
                      >
                        <StudioIcon name="pen" className="ic" />
                        Rename
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMarkerMenuIndex(null);
                          runCommand({
                            kind: "remove-sequence-marker",
                            clipId: sequence.id,
                            markerIndex: idx,
                          });
                        }}
                      >
                        <StudioIcon name="bin" className="ic" />
                        Remove
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
          <p className="panel-note">
            Sounds in Mechanaria can start on a marker by its name.
          </p>
        </section>
      </div>
    </div>
  );
}
