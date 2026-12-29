import type {
  ClipSizeEntry,
  CommandResult,
  DocumentCommand,
  SequenceUsage,
} from "@slotbench/animatica-document";
import { clipEnd, type Clip } from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import { Dialog, DialogActions } from "@slotbench/ui/dialog";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { StudioIcon, type IconName } from "../../icons.tsx";
import type { AnyClipLike, SceneItem } from "../../scene-model.ts";
import { formatClipRowKb, formatSeconds } from "./format-sizes.ts";

interface KindMeta {
  readonly label: string;
  readonly icon: IconName;
}

const CLIP_KIND_META: Readonly<Record<string, KindMeta>> = {
  movement: { label: "Movement", icon: "movement" },
  effect: { label: "Live effect", icon: "effect" },
  frames: { label: "Frames", icon: "frames" },
  sequence: { label: "Sequence", icon: "sequence" },
};

export function clipKindMeta(kind: string): KindMeta {
  return CLIP_KIND_META[kind] ?? { label: kind, icon: "movement" };
}

export function clipSubtext(clip: AnyClipLike): string {
  if (clip.kind === "frames" && "count" in clip) {
    const parts = [`${clip.count.toString()} pictures`];
    if (Number.isFinite(clip.length) && clip.length > 0) {
      parts.push(formatSeconds(clip.length));
    }
    if (clip.repeat) parts.push("loops");
    return parts.join(" · ");
  }
  if (clip.kind === "movement" && "length" in clip && "hold" in clip) {
    const end = clipEnd(clip);
    const parts = [formatSeconds(clip.length + clip.hold)];
    if (!Number.isFinite(end)) parts.push("loops");
    return parts.join(" · ");
  }
  if (clip.kind === "effect" && "recipe" in clip) {
    const end = clipEnd(clip);
    const parts: string[] = [];
    if (clip.length !== null) parts.push(formatSeconds(clip.length));
    if (!Number.isFinite(end)) parts.push("loops");
    return parts.join(" · ");
  }
  if (clip.kind === "sequence" && "length" in clip) {
    return `${formatSeconds(clip.length)} · on the whole screen`;
  }
  return "";
}

function formatSequenceUsageDescription(
  usages: readonly SequenceUsage[],
): ReactNode {
  const freqWord = (count: number) =>
    count === 1 ? "once" : count === 2 ? "twice" : `${count.toString()} times`;
  return (
    <>
      The sequence{" "}
      {usages.map((u, idx) => (
        <span key={u.sequenceId}>
          {idx > 0 ? (idx === usages.length - 1 ? " and " : ", ") : null}
          <b>{u.sequenceName}</b> plays it {freqWord(u.count)}
        </span>
      ))}
      . Removing the clip takes it out of there too. The rest of the{" "}
      {usages.length === 1 ? "sequence" : "sequences"} stays as it is.
    </>
  );
}

interface PendingRemove {
  readonly clipId: string;
  readonly clipName: string;
  readonly usages: readonly SequenceUsage[];
}

type FocusTarget =
  | { readonly kind: "more"; readonly clipId: string }
  | { readonly kind: "heading" };

export function ClipList({
  selectedItem,
  clipSizeById,
  activeClipId,
  playing,
  thumbUrl,
  thumbnailUrl,
  panelHeadingRef,
  playOrToggleClip,
  openSequenceView,
  createNewSequence,
  checkCommand,
  runCommand,
  removeClipWithToast,
  sequencesUsingClip,
}: {
  readonly selectedItem: SceneItem;
  readonly clipSizeById: ReadonlyMap<string, ClipSizeEntry>;
  readonly activeClipId: string | null;
  readonly playing: boolean;
  readonly thumbUrl: string | undefined;
  readonly thumbnailUrl: (pictureId: string) => string | undefined;
  readonly panelHeadingRef: RefObject<HTMLHeadingElement | null>;
  readonly playOrToggleClip: (clipId: string) => void;
  readonly openSequenceView: (clipId: string) => void;
  readonly createNewSequence: () => void;
  readonly checkCommand: (command: DocumentCommand) => CommandResult;
  readonly runCommand: (command: DocumentCommand) => CommandResult;
  readonly removeClipWithToast: (
    clipId: string,
    clipName: string,
  ) => CommandResult;
  readonly sequencesUsingClip: (clipId: string) => readonly SequenceUsage[];
}) {
  const [menuClipId, setMenuClipId] = useState<string | null>(null);
  const [renamingClipId, setRenamingClipId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<PendingRemove | null>(
    null,
  );

  const menuRef = useRef<HTMLDivElement | null>(null);
  const moreButtonsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameRowRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusAfterCloseRef = useRef<FocusTarget | null>(null);

  const selectedKey = selectedItem.key;
  useEffect(() => {
    setMenuClipId(null);
    setRenamingClipId(null);
    setRenameError(null);
    setPendingRemove(null);
  }, [selectedKey]);

  // Focus first menu item when menu opens and close on outside click / Escape.
  useEffect(() => {
    if (!menuClipId) return;
    const menu = menuRef.current;
    const firstItem = menu?.querySelector<HTMLButtonElement>(
      'button[role="menuitem"]',
    );
    firstItem?.focus();

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target)) return;
      const moreBtn = moreButtonsRef.current.get(menuClipId);
      if (moreBtn?.contains(target)) return;
      const id = menuClipId;
      setMenuClipId(null);
      const focusable =
        target instanceof Element
          ? target.closest(
              'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
            )
          : null;
      if (!focusable) {
        const restore = () => {
          if (
            document.activeElement === document.body ||
            document.activeElement === null
          ) {
            moreButtonsRef.current.get(id)?.focus();
          }
        };
        window.addEventListener("pointerup", restore, { once: true });
        setTimeout(restore, 0);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const id = menuClipId;
        setMenuClipId(null);
        moreButtonsRef.current.get(id)?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuClipId]);

  // Focus rename input and keep row visible above phone keyboard (visualViewport) and sticky bars.
  useEffect(() => {
    if (!renamingClipId) return;
    const detailsEl = document.querySelector<HTMLElement>(".details");
    document.documentElement.dataset.renaming = "true";

    const input = renameInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
    const ensureVisible = () => {
      const row = renameRowRef.current;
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
      delete document.documentElement.dataset.renaming;
      if (detailsEl) detailsEl.style.paddingBottom = "";
      vv?.removeEventListener("resize", ensureVisible);
      vv?.removeEventListener("scroll", ensureVisible);
      window.removeEventListener("resize", ensureVisible);
    };
  }, [renamingClipId]);

  const startRename = (clip: Clip) => {
    setMenuClipId(null);
    setRenameValue(clip.name);
    setRenameError(null);
    setRenamingClipId(clip.id);
  };

  const handleRenameInput = (clipId: string, nextVal: string) => {
    setRenameValue(nextVal);
    const check = checkCommand({
      kind: "rename-clip",
      clipId,
      name: nextVal,
    });
    setRenameError(check.ok ? null : check.message);
  };

  const submitRename = (clip: Clip, fromBlur: boolean) => {
    const res = runCommand({
      kind: "rename-clip",
      clipId: clip.id,
      name: renameValue,
    });
    if (res.ok) {
      setRenamingClipId(null);
      setRenameError(null);
      if (!fromBlur) {
        requestAnimationFrame(() => {
          moreButtonsRef.current.get(clip.id)?.focus();
        });
      }
    } else if (fromBlur) {
      setRenamingClipId(null);
      setRenameError(null);
    } else {
      setRenameError(res.message);
    }
  };

  const cancelRename = (clipId: string) => {
    setRenamingClipId(null);
    setRenameError(null);
    requestAnimationFrame(() => {
      moreButtonsRef.current.get(clipId)?.focus();
    });
  };

  const nextFocusAfterRemoval = (removedClipId: string): FocusTarget => {
    const idx = selectedItem.clips.findIndex(
      (c) => c.clip.id === removedClipId,
    );
    const neighbor = selectedItem.clips[idx + 1] ?? selectedItem.clips[idx - 1];
    return neighbor
      ? { kind: "more", clipId: neighbor.clip.id }
      : { kind: "heading" };
  };

  const applyFocusTarget = (target: FocusTarget | null) => {
    if (!target) return;
    requestAnimationFrame(() => {
      if (target.kind === "more") {
        moreButtonsRef.current.get(target.clipId)?.focus();
      } else {
        panelHeadingRef.current?.focus();
      }
    });
  };

  const requestRemove = (clip: Clip) => {
    setMenuClipId(null);
    const usages = sequencesUsingClip(clip.id);
    if (usages.length === 0) {
      const target = nextFocusAfterRemoval(clip.id);
      removeClipWithToast(clip.id, clip.name);
      applyFocusTarget(target);
    } else {
      pendingFocusAfterCloseRef.current = { kind: "more", clipId: clip.id };
      setPendingRemove({
        clipId: clip.id,
        clipName: clip.name,
        usages,
      });
    }
  };

  const handleMenuKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    clipId: string,
  ) => {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]',
      ),
    );
    if (items.length === 0) return;
    const idx = items.findIndex((el) => el === document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(idx + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setMenuClipId(null);
      moreButtonsRef.current.get(clipId)?.focus();
    }
  };

  const isSceneTarget = selectedItem.target.kind === "scene";
  if (selectedItem.clips.length === 0 && !isSceneTarget) return null;

  return (
    <>
      <section className="panel-sec">
        <div className="panel-sec-h">
          <h3>Clips</h3>
          {isSceneTarget ? (
            <>
              <span className="spacer" />
              <Button
                type="button"
                variant="secondary"
                size="small"
                onClick={createNewSequence}
              >
                <StudioIcon name="plus" />
                New sequence
              </Button>
            </>
          ) : null}
        </div>
        <div className="clips">
          {selectedItem.clips.map((status) => {
            const { clip } = status;
            const isRenaming = renamingClipId === clip.id;
            const isMenuOpen = menuClipId === clip.id;
            const isPlayingThis = activeClipId === clip.id && playing;
            const meta = clipKindMeta(clip.kind);
            const sizeEntry = clipSizeById.get(clip.id);
            const isUnknownSize =
              sizeEntry === undefined || sizeEntry.bytes === "not-known";
            const sizeInfo = isUnknownSize
              ? { text: "not known" }
              : formatClipRowKb(sizeEntry.bytes);
            const isSequence = clip.kind === "sequence";
            const canClickRow =
              isSequence || (status.playable && !status.stillInLayout);
            const detail = clipSubtext(clip);

            const sheetUrl =
              clip.kind === "frames" ? thumbnailUrl(clip.sheet) : undefined;
            const frameRows =
              clip.kind === "frames"
                ? Math.max(1, Math.ceil(clip.count / Math.max(1, clip.columns)))
                : 1;

            const thumb = !status.playable ? (
              <span className="pic att" aria-hidden="true">
                <StudioIcon name="warn" className="clip-warn-icon" />
              </span>
            ) : clip.kind === "frames" && sheetUrl ? (
              <span className="pic pic-frame" aria-hidden="true">
                <img
                  src={sheetUrl}
                  alt=""
                  style={{
                    width: `${(clip.columns * 100).toString()}%`,
                    height: `${(frameRows * 100).toString()}%`,
                    maxWidth: "none",
                    objectFit: "fill",
                    objectPosition: "0 0",
                    display: "block",
                  }}
                />
              </span>
            ) : clip.kind === "movement" && thumbUrl ? (
              <span className="pic" aria-hidden="true">
                <img src={thumbUrl} alt="" />
              </span>
            ) : (
              <span className="pic" aria-hidden="true">
                <StudioIcon name={meta.icon} className="ic" />
              </span>
            );

            if (isRenaming) {
              return (
                <div className="clip ren" key={clip.id} ref={renameRowRef}>
                  {thumb}
                  <span className="tx">
                    <input
                      ref={renameInputRef}
                      id="ren"
                      value={renameValue}
                      aria-label="Name of this clip"
                      aria-invalid={renameError !== null}
                      aria-describedby={`ren-note-${clip.id}`}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(e) => {
                        handleRenameInput(clip.id, e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          submitRename(clip, false);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelRename(clip.id);
                        }
                      }}
                      onBlur={() => {
                        submitRename(clip, true);
                      }}
                    />
                    <small
                      id={`ren-note-${clip.id}`}
                      role={renameError ? "alert" : undefined}
                      className={renameError ? "bad" : undefined}
                    >
                      {renameError ?? "A game starts this clip by its name."}
                    </small>
                  </span>
                </div>
              );
            }

            return (
              <div className="crow" key={clip.id}>
                <button
                  type="button"
                  className="clip"
                  aria-pressed={!isSequence && isPlayingThis}
                  disabled={!canClickRow}
                  onClick={() => {
                    if (!canClickRow) return;
                    if (isSequence) {
                      openSequenceView(clip.id);
                    } else {
                      playOrToggleClip(clip.id);
                    }
                  }}
                >
                  {thumb}
                  <span className="tx">
                    <b title={clip.name}>{clip.name}</b>
                    <small>
                      {!status.playable ? (
                        <span className="clip-meta-text">
                          {status.problems[0]?.message ??
                            "This clip can’t be played."}
                        </span>
                      ) : status.stillInLayout &&
                        !(
                          clip.kind === "sequence" && clip.blocks.length === 0
                        ) ? (
                        <span className="clip-meta-text">
                          {status.stillReason ?? "Not shown in this layout."}
                        </span>
                      ) : (
                        <>
                          <StudioIcon name={meta.icon} className="ic" />
                          <span className="clip-meta-text">
                            {meta.label}
                            {detail ? ` · ${detail}` : ""}
                          </span>
                        </>
                      )}
                    </small>
                  </span>
                  <span
                    className={isUnknownSize ? "kb kb-unknown" : "kb"}
                    aria-label={sizeInfo.ariaLabel}
                  >
                    {sizeInfo.text}
                  </span>
                </button>
                <IconButton
                  ref={(node) => {
                    if (node) moreButtonsRef.current.set(clip.id, node);
                    else moreButtonsRef.current.delete(clip.id);
                  }}
                  type="button"
                  size="small"
                  className="more"
                  label={`More for ${clip.name}`}
                  aria-haspopup="menu"
                  aria-expanded={isMenuOpen}
                  onClick={() => {
                    setMenuClipId((prev) =>
                      prev === clip.id ? null : clip.id,
                    );
                  }}
                >
                  <StudioIcon name="more" className="ic" />
                </IconButton>
                {isMenuOpen ? (
                  <div
                    ref={menuRef}
                    className="menu"
                    role="menu"
                    onKeyDown={(e) => {
                      handleMenuKeyDown(e, clip.id);
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        startRename(clip);
                      }}
                    >
                      <StudioIcon name="pen" className="ic" />
                      Rename
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        requestRemove(clip);
                      }}
                    >
                      <StudioIcon name="bin" className="ic" />
                      Remove
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      <Dialog
        open={pendingRemove !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemove(null);
        }}
        title={pendingRemove ? `Remove “${pendingRemove.clipName}”?` : ""}
        description={
          pendingRemove
            ? formatSequenceUsageDescription(pendingRemove.usages)
            : ""
        }
        dialogProps={{
          role: "alertdialog",
          className: "remove-confirm-dialog",
          onCloseAutoFocus: (event) => {
            event.preventDefault();
            const target = pendingFocusAfterCloseRef.current;
            pendingFocusAfterCloseRef.current = null;
            applyFocusTarget(target);
          },
        }}
      >
        <DialogActions>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setPendingRemove(null);
            }}
          >
            Keep
          </Button>
          <Button
            type="button"
            className="danger"
            onClick={() => {
              if (!pendingRemove) return;
              const { clipId, clipName } = pendingRemove;
              pendingFocusAfterCloseRef.current = nextFocusAfterRemoval(clipId);
              setPendingRemove(null);
              removeClipWithToast(clipId, clipName);
            }}
          >
            {pendingRemove && pendingRemove.usages.length > 1
              ? "Remove from all"
              : "Remove from both"}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
