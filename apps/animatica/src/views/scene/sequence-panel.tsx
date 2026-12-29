import {
  BLOCK_MIN_START_FROM_END_MS,
  sequenceLengthSliderRange,
} from "@slotbench/animatica-document";
import type { Clip, Sequence } from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { useEffect, useRef, useState } from "react";
import { StudioIcon } from "../../icons.tsx";
import { selectionKey } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";
import { clipKindMeta } from "./clip-list.tsx";
import { formatClipRowKb } from "./format-sizes.ts";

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

export function SequencePanel({ sequence }: { readonly sequence: Sequence }) {
  const studio = useStudio();
  const [renameValue, setRenameValue] = useState(sequence.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const renamingNewSequence = studio?.renamingNewSequence ?? false;

  useEffect(() => {
    if (!renamingNewSequence) return;
    setRenameValue(sequence.name);
    setRenameError(null);
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [renamingNewSequence, sequence.id, sequence.name]);

  if (!studio) return null;

  const {
    docState,
    analysis,
    selectedBlockId,
    closeSequenceView,
    clearRenamingNewSequence,
    checkCommand,
    runCommand,
    runGestureCommand,
    endGesture,
    selectBlock,
    openBlockOwnClip,
    thumbnailUrl,
  } = studio;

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

  const lengthRange = sequenceLengthSliderRange(sequence);
  const maxStartMs = Math.max(0, sequence.length - BLOCK_MIN_START_FROM_END_MS);

  const blockMeta = targetClip ? clipKindMeta(targetClip.kind) : undefined;
  const subjectInfo = selectedBlock
    ? clipSubjectInfo(targetClip, itemNameByKey, itemThumbByKey, thumbnailUrl)
    : undefined;

  return (
    <>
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
              {targetClip && blockMeta ? (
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
                        Open to adjust the clip itself
                      </span>
                    </small>
                  </span>
                </button>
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
                  min={0}
                  max={maxStartMs}
                  step={50}
                  value={Math.min(selectedBlock.start, maxStartMs)}
                  onChange={(e) => {
                    runGestureCommand(
                      {
                        kind: "move-sequence-block",
                        clipId: sequence.id,
                        blockId: selectedBlock.id,
                        start: Number(e.target.value),
                      },
                      `slider-b-at-${selectedBlock.id}`,
                    );
                  }}
                  onPointerUp={endGesture}
                  onBlur={endGesture}
                />
                <output htmlFor="s-b-at">
                  {(selectedBlock.start / 1000).toFixed(2)} s
                </output>
              </div>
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
                  step={100}
                  value={sequence.length}
                  onChange={(e) => {
                    runGestureCommand(
                      {
                        kind: "set-sequence-length",
                        clipId: sequence.id,
                        length: Number(e.target.value),
                      },
                      `slider-q-len-${sequence.id}`,
                    );
                  }}
                  onPointerUp={endGesture}
                  onBlur={endGesture}
                />
                <output htmlFor="s-q-len">
                  {(sequence.length / 1000).toFixed(1)} s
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
      </div>
    </>
  );
}
