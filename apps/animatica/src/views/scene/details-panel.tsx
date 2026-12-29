import type { SequenceUsage } from "@slotbench/animatica-document";
import { clipEnd, type Clip } from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import { Dialog, DialogActions } from "@slotbench/ui/dialog";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { StudioIcon, type IconName } from "../../icons.tsx";
import type { AnyClipLike, ClipStatus } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";
import {
  barSegments,
  formatKb,
  formatMb,
  formatOverBudget,
  formatSeconds,
} from "./format-sizes.ts";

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
    return formatSeconds(clip.length);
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

interface PendingRemove {
  readonly clipId: string;
  readonly clipName: string;
  readonly usages: readonly SequenceUsage[];
}

export function DetailsPanel() {
  const studio = useStudio();
  const [menuClipId, setMenuClipId] = useState<string | null>(null);
  const [renamingClipId, setRenamingClipId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<PendingRemove | null>(
    null,
  );

  const menuRef = useRef<HTMLDivElement | null>(null);
  const moreButtonsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const panelHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameRowRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusAfterCloseRef = useRef<
    | { readonly kind: "more"; readonly clipId: string }
    | { readonly kind: "heading" }
    | null
  >(null);

  const selectedKey = studio?.selectedItem?.key ?? null;

  // Close menus & rename when selection changes.
  useEffect(() => {
    setMenuClipId(null);
    setRenamingClipId(null);
    setRenameError(null);
  }, [selectedKey]);

  // Focus first item when menu opens, and handle outside click / Escape.
  useEffect(() => {
    if (!menuClipId) return;
    const firstBtn =
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    firstBtn?.focus();

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target)) return;
      const moreBtn = moreButtonsRef.current.get(menuClipId);
      if (moreBtn?.contains(target)) return;
      setMenuClipId(null);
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

  if (!studio) return null;

  const {
    docState,
    analysis,
    selectedItem,
    select,
    solo,
    canSolo,
    setSolo,
    activeClipId,
    playing,
    playOrToggleClip,
    checkCommand,
    runCommand,
    removeClipWithToast,
    sequencesUsingClip,
    thumbnailUrl,
    pictureErrors,
    downloadSectionRef,
  } = studio;
  const { sizes } = docState;

  if (!selectedItem) {
    const noneAnimated =
      !analysis.motionUnusable &&
      analysis.movingCount === 0 &&
      !analysis.hasAnyPlayableIdle &&
      analysis.brokenClips.length === 0;
    const { artPct, clientPct, aniPct } = barSegments(sizes);
    const totalText =
      sizes.totalBytes === "not-known"
        ? `at least ${formatMb(sizes.knownTotalBytes)}`
        : formatMb(sizes.totalBytes);
    const topClips = [...sizes.clips]
      .sort((a, b) => {
        const av = a.bytes === "not-known" ? -1 : a.bytes;
        const bv = b.bytes === "not-known" ? -1 : b.bytes;
        return bv - av;
      })
      .slice(0, 4);
    const showLargestParts =
      topClips.length > 0 ||
      sizes.rigsBytes > 0 ||
      (docState.motion?.rigs.length ?? 0) > 0;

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

          <section className="panel-sec" ref={downloadSectionRef}>
            <div className="panel-sec-h">
              <h3>Game download</h3>
              <span className="spacer" />
              <b>
                {totalText} of {formatMb(sizes.budgetBytes)} MB
              </b>
            </div>
            <div
              className="bar"
              style={{ height: 12, marginBottom: 8 }}
              aria-hidden="true"
            >
              <i className="b-art" style={{ width: `${artPct.toFixed(2)}%` }} />
              <i
                className="b-ply"
                style={{ width: `${clientPct.toFixed(2)}%` }}
              />
              <i className="b-ani" style={{ width: `${aniPct.toFixed(2)}%` }} />
            </div>
            {sizes.overBudgetBytes > 0 ? (
              <div className="warnbox" style={{ marginBottom: 8 }}>
                <b>
                  {formatOverBudget(sizes.overBudgetBytes)} over the budget.
                </b>{" "}
                The game still works. It only takes longer to load.
              </div>
            ) : null}
            <div className="kv">
              <span>
                <i className="sw b-art" aria-hidden="true" />
                Artwork, from Scenaria
              </span>
              <b>
                {sizes.artworkBytes === "not-known"
                  ? "not known"
                  : `${formatMb(sizes.artworkBytes)} MB`}
              </b>
            </div>
            <div className="kv">
              <span>
                <i className="sw b-ply" aria-hidden="true" />
                Game code and player
              </span>
              <b>
                {sizes.clientBytes === "not-known"
                  ? "not known yet"
                  : formatKb(sizes.clientBytes)}
              </b>
            </div>
            <div className="kv">
              <span>
                <i className="sw b-ani" aria-hidden="true" />
                Animation
              </span>
              <b>
                {sizes.animationBytes === "not-known"
                  ? "not known"
                  : formatKb(sizes.animationBytes)}
              </b>
            </div>
            <p className="panel-note" style={{ marginTop: 4 }}>
              Sounds are not counted here.
              {sizes.totalBytes !== "not-known"
                ? ` About ${(sizes.totalBytes / 1_250_000).toFixed(1)} s to load at 10 Mb/s.`
                : sizes.incompleteReasons.length > 0
                  ? ` ${sizes.incompleteReasons.join(" ")}`
                  : ""}
            </p>
          </section>

          {showLargestParts ? (
            <section className="panel-sec">
              <div className="panel-sec-h">
                <h3>Largest animation parts</h3>
              </div>
              {topClips.map((entry) => {
                const ownerName =
                  analysis.itemByKey(entry.targetKey)?.name ?? entry.targetKey;
                const meta = clipKindMeta(entry.kind);
                return (
                  <div className="kv" key={entry.clipId}>
                    <span>
                      <StudioIcon name={meta.icon} className="ic" />
                      {ownerName} · {entry.name}
                    </span>
                    <b>
                      {entry.bytes === "not-known"
                        ? "not known"
                        : formatKb(entry.bytes)}
                    </b>
                  </div>
                );
              })}
              {sizes.rigsBytes > 0 ||
              (docState.motion?.rigs.length ?? 0) > 0 ? (
                <div className="kv">
                  <span>
                    <StudioIcon name="bones" className="ic" />
                    Bending meshes, all pictures
                  </span>
                  <b>{formatKb(sizes.rigsBytes)}</b>
                </div>
              ) : null}
            </section>
          ) : null}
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

  const elSizes = sizes.elements[selectedItem.key];
  const clipSizeById = new Map(sizes.clips.map((c) => [c.clipId, c]));
  const thumbUrl = selectedItem.thumbnailId
    ? thumbnailUrl(selectedItem.thumbnailId)
    : undefined;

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

  const nextFocusAfterRemoval = (
    removedClipId: string,
  ):
    | { readonly kind: "more"; readonly clipId: string }
    | { readonly kind: "heading" } => {
    const idx = selectedItem.clips.findIndex(
      (c) => c.clip.id === removedClipId,
    );
    const neighbor = selectedItem.clips[idx + 1] ?? selectedItem.clips[idx - 1];
    return neighbor
      ? { kind: "more", clipId: neighbor.clip.id }
      : { kind: "heading" };
  };

  const applyFocusTarget = (
    target:
      | { readonly kind: "more"; readonly clipId: string }
      | { readonly kind: "heading" }
      | null,
  ) => {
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
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]',
      ) ?? []),
    ];
    if (items.length === 0) return;
    const currentIdx =
      document.activeElement instanceof HTMLButtonElement
        ? items.indexOf(document.activeElement)
        : -1;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIdx + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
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
          <h2 ref={panelHeadingRef} tabIndex={-1}>
            {selectedItem.name}
          </h2>
          <span className="spacer" />
          {selectedItem.target.kind !== "scene" ? (
            <Button
              type="button"
              variant="secondary"
              size="small"
              aria-pressed={solo}
              disabled={!canSolo}
              title={
                !canSolo
                  ? `${selectedItem.name} isn’t in this layout`
                  : undefined
              }
              onClick={() => {
                setSolo(!solo);
              }}
            >
              <StudioIcon name="solo" />
              Solo
            </Button>
          ) : null}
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
        {selectedItem.clips.length > 0 ? (
          <section className="panel-sec">
            <div className="panel-sec-h">
              <h3>Clips</h3>
            </div>
            <div className="clips">
              {selectedItem.clips.map((status) => {
                const { clip } = status;
                const isRenaming = renamingClipId === clip.id;
                const isMenuOpen = menuClipId === clip.id;
                const isPlayingThis = activeClipId === clip.id && playing;
                const meta = clipKindMeta(clip.kind);
                const sizeEntry = clipSizeById.get(clip.id);
                const sizeText =
                  sizeEntry === undefined || sizeEntry.bytes === "not-known"
                    ? "not known"
                    : formatKb(sizeEntry.bytes);
                const canClickPlay = status.playable && !status.stillInLayout;
                const detail = clipSubtext(clip);

                const thumb = !status.playable ? (
                  <span className="pic att" aria-hidden="true">
                    <StudioIcon name="warn" className="clip-warn-icon" />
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
                          {renameError ??
                            "A game starts this clip by its name."}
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
                      aria-pressed={isPlayingThis}
                      disabled={!canClickPlay}
                      onClick={() => {
                        if (canClickPlay) playOrToggleClip(clip.id);
                      }}
                    >
                      {thumb}
                      <span className="tx">
                        <b>{clip.name}</b>
                        <small>
                          {!status.playable ? (
                            (status.problems[0]?.message ??
                            "This clip can’t be played.")
                          ) : status.stillInLayout ? (
                            (status.stillReason ??
                            "Not visible in this layout.")
                          ) : (
                            <>
                              <StudioIcon name={meta.icon} className="ic" />
                              {meta.label}
                              {detail ? ` · ${detail}` : ""}
                            </>
                          )}
                        </small>
                      </span>
                      <span className="kb">{sizeText}</span>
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
                        className="menu"
                        role="menu"
                        ref={menuRef}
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

        {elSizes && (elSizes.clipCount > 0 || elSizes.hasRig) ? (
          <section className="panel-sec">
            <div className="panel-sec-h">
              <h3>Adds to the download</h3>
              <span className="spacer" />
              <b>
                {elSizes.totalBytes === "not-known"
                  ? "not known"
                  : formatKb(elSizes.totalBytes)}
              </b>
            </div>
            {elSizes.hasRig ? (
              <div className="kv">
                <span>
                  {elSizes.hasExtraRigPictures
                    ? "The bending picture and its extra pictures, downloaded once"
                    : "Bending mesh, sent once"}
                </span>
                <b>
                  {elSizes.meshBytes === "not-known"
                    ? "not known"
                    : elSizes.meshBytes > 0
                      ? formatKb(elSizes.meshBytes)
                      : "none yet"}
                </b>
              </div>
            ) : null}
            <div className="kv">
              <span>
                {elSizes.clipCount.toString()}{" "}
                {elSizes.clipCount === 1 ? "clip" : "clips"}
              </span>
              <b>
                {elSizes.clipsBytes === "not-known"
                  ? "not known"
                  : formatKb(elSizes.clipsBytes)}
              </b>
            </div>
            {elSizes.hasSharedPicture ? (
              <p className="panel-note" style={{ marginTop: 4 }}>
                Some pictures are shared with other clips, so they aren’t
                counted in each clip’s row.
              </p>
            ) : elSizes.hasRig &&
              elSizes.meshBytes !== "not-known" &&
              elSizes.meshBytes > 0 ? (
              <p className="panel-note" style={{ marginTop: 4 }}>
                The mesh is already paid for.
              </p>
            ) : selectedItem.target.kind === "scene" ? (
              <p className="panel-note" style={{ marginTop: 4 }}>
                Frames clips are the costly ones here. Effects and sequences add
                almost nothing.
              </p>
            ) : null}
            {elSizes.soleAnimation &&
            sizes.motionPlayerBytes !== "not-known" ? (
              <p className="panel-note" style={{ marginTop: 4 }}>
                Without it, the game wouldn't need the animation player either:{" "}
                {formatKb(sizes.motionPlayerBytes)} less.
              </p>
            ) : null}
          </section>
        ) : null}

        {!selectedItem.moves && selectedItem.brokenClips.length === 0 ? (
          <section className="panel-sec">
            <p className="panel-note">Nothing here is animated yet.</p>
          </section>
        ) : null}
      </div>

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
