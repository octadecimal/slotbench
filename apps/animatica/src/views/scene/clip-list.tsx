import {
  createReadyEffect,
  freeEffectName,
  READY_EFFECTS,
  type ClipSizeEntry,
  type CommandResult,
  type DocumentCommand,
  type ReadyEffectKind,
  type SequenceUsage,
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
import {
  chooseInitialPicturePlace,
  type AnyClipLike,
  type SceneItem,
} from "../../scene-model.ts";
import { OFFERED_FRAMES_KINDS } from "../../storage.ts";
import { useStudio } from "../../studio-context.tsx";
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

function formatRemoveUsageDescription(
  seqUsages: readonly SequenceUsage[],
  effectNames: readonly string[],
): ReactNode {
  const freqWord = (count: number) =>
    count === 1 ? "once" : count === 2 ? "twice" : `${count.toString()} times`;
  const seqPart =
    seqUsages.length > 0 ? (
      <>
        The sequence{" "}
        {seqUsages.map((u, idx) => (
          <span key={u.sequenceId}>
            {idx > 0 ? (idx === seqUsages.length - 1 ? " and " : ", ") : null}
            <b>{u.sequenceName}</b> plays it {freqWord(u.count)}
          </span>
        ))}
        . Removing the clip takes it out of there too. The rest of the{" "}
        {seqUsages.length === 1 ? "sequence" : "sequences"} stays as it is.
      </>
    ) : null;
  const fxPart =
    effectNames.length > 0 ? (
      <>
        {seqPart ? " " : null}
        The {effectNames.length === 1 ? "effect" : "effects"}{" "}
        {effectNames.map((name, idx) => (
          <span key={name}>
            {idx > 0 ? (idx === effectNames.length - 1 ? " and " : ", ") : null}
            <b>{name}</b>
          </span>
        ))}{" "}
        {effectNames.length === 1 ? "uses" : "use"} these pictures.{" "}
        {effectNames.length === 1 ? "It keeps" : "They keep"} playing with them
        as before; the pictures go away only when nothing uses them.
      </>
    ) : null;
  return (
    <>
      {seqPart}
      {fxPart}
    </>
  );
}

interface PendingRemove {
  readonly clipId: string;
  readonly clipName: string;
  readonly usages: readonly SequenceUsage[];
  readonly effectNames: readonly string[];
}

type FocusTarget =
  | { readonly kind: "more"; readonly clipId: string }
  | { readonly kind: "heading" };

function ReadyEffectIcon({ kind }: { readonly kind: ReadyEffectKind }) {
  switch (kind) {
    case "burst":
      return (
        <svg viewBox="0 0 40 40" className="rp" aria-hidden="true">
          <circle cx="20" cy="20" r="4.2" fill="#fff4e6" />
          <circle cx="20" cy="10" r="2.6" fill="#ffc53a" />
          <circle cx="29" cy="15" r="2.6" fill="#ffc53a" />
          <circle cx="28" cy="26" r="2.6" fill="#ffc53a" />
          <circle cx="19" cy="30" r="2.4" fill="#ffc53a" />
          <circle cx="11" cy="25" r="2.6" fill="#ffc53a" />
          <circle cx="12" cy="14" r="2.4" fill="#ffc53a" />
          <circle cx="35" cy="21" r="1.5" fill="#ff8a2b" opacity=".6" />
          <circle cx="26" cy="5" r="1.4" fill="#ff8a2b" opacity=".6" />
          <circle cx="7" cy="8" r="1.5" fill="#ff8a2b" opacity=".6" />
          <circle cx="5" cy="22" r="1.4" fill="#ff8a2b" opacity=".6" />
          <circle cx="13" cy="35" r="1.5" fill="#ff8a2b" opacity=".6" />
          <circle cx="31" cy="34" r="1.5" fill="#ff8a2b" opacity=".6" />
        </svg>
      );
    case "coins":
      return (
        <svg viewBox="0 0 40 40" className="rp" aria-hidden="true">
          <circle
            cx="14"
            cy="15"
            r="6"
            fill="#ffc53a"
            stroke="#8d5208"
            strokeWidth="1.5"
          />
          <circle
            cx="29"
            cy="26"
            r="7"
            fill="#ffc53a"
            stroke="#8d5208"
            strokeWidth="1.5"
          />
          <ellipse cx="30" cy="9" rx="2.5" ry="5" fill="#d98a1c" />
          <ellipse cx="13" cy="33" rx="3" ry="5" fill="#d98a1c" />
        </svg>
      );
    case "sparkle":
      return (
        <svg viewBox="0 0 40 40" className="rp" aria-hidden="true">
          <path
            d="M20 7l3 10 10 3-10 3-3 10-3-10-10-3 10-3zM32 5l1 4 4 1-4 1-1 4-1-4-4-1 4-1z"
            fill="#fff6d8"
          />
        </svg>
      );
    case "embers":
      return (
        <svg viewBox="0 0 40 40" className="rp" aria-hidden="true">
          <circle cx="12" cy="31" r="2.6" fill="#ff8a2b" />
          <circle cx="22" cy="22" r="2" fill="#ff8a2b" opacity=".8" />
          <circle cx="29" cy="30" r="2.2" fill="#ffb469" />
          <circle cx="17" cy="12" r="1.5" fill="#ff8a2b" opacity=".5" />
          <circle cx="30" cy="11" r="1.4" fill="#ffb469" opacity=".45" />
        </svg>
      );
    case "sheen":
      return (
        <svg viewBox="0 0 40 40" className="rp" aria-hidden="true">
          <rect x="6" y="9" width="28" height="22" rx="4" fill="#7a4524" />
          <path d="M19 9h7l-6 22h-7z" fill="#fff4e6" opacity=".75" />
        </svg>
      );
    case "glow":
      return (
        <svg viewBox="0 0 40 40" className="rp" aria-hidden="true">
          <circle cx="20" cy="20" r="16" fill="#ffb52e" opacity=".18" />
          <circle cx="20" cy="20" r="12" fill="#ffb52e" opacity=".3" />
          <circle cx="20" cy="20" r="7" fill="#7a4524" />
        </svg>
      );
  }
}

export function ClipList({
  selectedItem,
  clipSizeById,
  activeClipId,
  playing,
  thumbUrl,
  thumbnailUrl,
  panelHeadingRef,
  playOrToggleClip,
  openEffect,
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
  readonly openEffect: (clipId: string) => void;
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
  const studio = useStudio();
  const [menuClipId, setMenuClipId] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [renamingClipId, setRenamingClipId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<PendingRemove | null>(
    null,
  );

  const menuRef = useRef<HTMLDivElement | null>(null);
  const newButtonRef = useRef<HTMLButtonElement | null>(null);
  const newDialogRef = useRef<HTMLDivElement | null>(null);
  const moreButtonsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const clipButtonsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameRowRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusAfterCloseRef = useRef<FocusTarget | null>(null);

  // Finding 14: restore focus to the clip's row or "New" button when returning from Frames or MakeFrames.
  useEffect(() => {
    const target = studio?.consumePendingReturnFocus();
    if (!target) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active !== null && active !== document.body) return;
      if (target.kind === "clip") {
        (
          clipButtonsRef.current.get(target.clipId) ??
          newButtonRef.current ??
          panelHeadingRef.current
        )?.focus({ preventScroll: true });
      } else {
        (newButtonRef.current ?? panelHeadingRef.current)?.focus({
          preventScroll: true,
        });
      }
    });
  }, [panelHeadingRef, studio]);

  const selectedKey = selectedItem.key;
  useEffect(() => {
    setMenuClipId(null);
    setNewOpen(false);
    setRenamingClipId(null);
    setRenameError(null);
    setPendingRemove(null);
  }, [selectedKey]);

  useEffect(() => {
    if (!newOpen) return;
    const first =
      newDialogRef.current?.querySelector<HTMLButtonElement>(".addb button");
    first?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setNewOpen(false);
        newButtonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [newOpen]);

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
    const effectNames =
      clip.kind === "frames" && studio
        ? studio.effectsUsingFramesClip(clip.id).map((fx) => fx.name)
        : [];
    if (usages.length === 0 && effectNames.length === 0) {
      const target = nextFocusAfterRemoval(clip.id);
      removeClipWithToast(clip.id, clip.name);
      applyFocusTarget(target);
    } else {
      pendingFocusAfterCloseRef.current = { kind: "more", clipId: clip.id };
      setPendingRemove({
        clipId: clip.id,
        clipName: clip.name,
        usages,
        effectNames,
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
  const handlePickReadyEffect = (kind: ReadyEffectKind, baseName: string) => {
    const existingNames = selectedItem.clips.map((c) => c.clip.name);
    const name = freeEffectName(existingNames, baseName);
    const id = `fx-${kind}-${Date.now().toString(36)}`;
    let clip = createReadyEffect(
      kind,
      id,
      name,
      studio?.docState.scene.layouts.landscape.size,
    );
    if (kind === "glow" || kind === "sheen") {
      if (selectedItem.target.kind === "element") {
        clip = {
          ...clip,
          place: { kind: "element", id: selectedItem.target.id },
        };
      } else if (studio) {
        clip = {
          ...clip,
          place: chooseInitialPicturePlace(
            studio.docState.scene,
            studio.layout,
          ),
        };
      } else {
        clip = { ...clip, place: { kind: "reel", column: 0, row: 0 } };
      }
    }
    setNewOpen(false);
    const res = runCommand({ kind: "add-clip", clip });
    if (res.ok) {
      openEffect(clip.id);
    }
  };

  const newButtonRect = newOpen
    ? newButtonRef.current?.getBoundingClientRect()
    : undefined;

  return (
    <>
      <section className="panel-sec">
        <div className="panel-sec-h">
          <h3>Clips</h3>
          {isSceneTarget ? (
            <>
              <span className="spacer" />
              <Button
                ref={newButtonRef}
                type="button"
                variant="secondary"
                size="small"
                aria-haspopup="dialog"
                aria-expanded={newOpen}
                onClick={() => {
                  setNewOpen((prev) => !prev);
                }}
              >
                <StudioIcon name="plus" />
                New
              </Button>
            </>
          ) : null}
        </div>
        {newOpen ? (
          <div className="fx-new">
            <div
              className="addscr"
              onClick={() => {
                setNewOpen(false);
                newButtonRef.current?.focus();
              }}
            />
            <div
              ref={newDialogRef}
              className="addl newl"
              role="dialog"
              aria-label="New clip for the scene"
              style={
                newButtonRect &&
                typeof window !== "undefined" &&
                window.innerWidth > 760
                  ? {
                      right: `${(window.innerWidth - newButtonRect.right).toString()}px`,
                      top: `${(newButtonRect.bottom + 6).toString()}px`,
                      bottom: "auto",
                    }
                  : undefined
              }
            >
              <div className="addh">
                <b>New clip for the scene</b>
                <span className="muted">
                  Everything can be changed afterwards
                </span>
                <IconButton
                  type="button"
                  size="small"
                  label="Close"
                  onClick={() => {
                    setNewOpen(false);
                    newButtonRef.current?.focus();
                  }}
                >
                  <StudioIcon name="x" />
                </IconButton>
              </div>
              <div className="addb">
                <div className="addg" role="group" aria-label="Live effects">
                  <span className="eyebrow">Live effects</span>
                  {READY_EFFECTS.map((item) => (
                    <button
                      key={item.kind}
                      type="button"
                      onClick={() => {
                        handlePickReadyEffect(item.kind, item.baseName);
                      }}
                    >
                      <ReadyEffectIcon kind={item.kind} />
                      <span>
                        <b>{item.label}</b>
                        <small>{item.description}</small>
                      </span>
                    </button>
                  ))}
                </div>
                <div className="addg" role="group" aria-label="Small pictures">
                  <span className="eyebrow">Small pictures</span>
                  {OFFERED_FRAMES_KINDS.turn && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewOpen(false);
                        studio?.openMakeFrames("turn");
                      }}
                    >
                      <svg
                        viewBox="-60 -60 120 120"
                        className="rp"
                        aria-hidden="true"
                      >
                        <ellipse
                          rx="36"
                          ry="42"
                          fill="#ffc53a"
                          stroke="#8d5208"
                          strokeWidth="5"
                        />
                        <path
                          d="M0-24L18-12v24L0 24-18 12V-12z"
                          fill="#fff0b0"
                        />
                      </svg>
                      <span>
                        <b>Something that turns</b>
                        <small>A coin, a gem or a star. Also for effects</small>
                      </span>
                    </button>
                  )}
                  {OFFERED_FRAMES_KINDS.burst && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewOpen(false);
                        studio?.openMakeFrames("burst");
                      }}
                    >
                      <svg
                        viewBox="-175 -175 350 350"
                        className="rp"
                        aria-hidden="true"
                      >
                        <circle cx="0" cy="0" r="56" fill="#ffb52e" />
                        <circle cx="-78" cy="-58" r="24" fill="#ffd25e" />
                        <circle cx="86" cy="-42" r="20" fill="#ffd25e" />
                        <circle cx="64" cy="76" r="22" fill="#e88a1a" />
                        <circle cx="-70" cy="72" r="18" fill="#ffb52e" />
                      </svg>
                      <span>
                        <b>Burst or splash</b>
                        <small>A few pictures, played once</small>
                      </span>
                    </button>
                  )}
                  <p className="note" style={{ padding: "2px 8px 4px" }}>
                    These cost the most to download.
                  </p>
                </div>
                <div className="addg" role="group" aria-label="Several clips">
                  <span className="eyebrow">Several clips</span>
                  <button
                    type="button"
                    onClick={() => {
                      setNewOpen(false);
                      createNewSequence();
                    }}
                  >
                    <span className="rp rpi" aria-hidden="true">
                      <StudioIcon name="sequence" className="ic" />
                    </span>
                    <span>
                      <b>Sequence</b>
                      <small>
                        Clips of the scene and its elements, arranged in time
                      </small>
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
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
            const isEffect = clip.kind === "effect";
            const isMovement = clip.kind === "movement";
            const isFrames = clip.kind === "frames";
            const isSequence = clip.kind === "sequence";
            const canClickRow =
              isEffect ||
              isMovement ||
              isFrames ||
              isSequence ||
              (status.playable && !status.stillInLayout);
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
              <div className="crow" key={clip.id} data-clip-id={clip.id}>
                <button
                  ref={(el) => {
                    if (el) clipButtonsRef.current.set(clip.id, el);
                    else clipButtonsRef.current.delete(clip.id);
                  }}
                  type="button"
                  className="clip"
                  aria-pressed={
                    !isEffect && !isFrames && !isSequence && isPlayingThis
                  }
                  disabled={!canClickRow}
                  onClick={() => {
                    if (!canClickRow) return;
                    if (isEffect) {
                      openEffect(clip.id);
                    } else if (isSequence) {
                      openSequenceView(clip.id);
                    } else if (isFrames && studio?.openFrames) {
                      studio.openFrames(clip.id);
                    } else if (
                      clip.kind === "movement" &&
                      studio?.openMovement
                    ) {
                      studio.openMovement(clip.id);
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
            ? formatRemoveUsageDescription(
                pendingRemove.usages,
                pendingRemove.effectNames,
              )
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
            {pendingRemove && pendingRemove.usages.length === 0
              ? "Remove"
              : pendingRemove && pendingRemove.usages.length > 1
                ? "Remove from all"
                : "Remove from both"}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
