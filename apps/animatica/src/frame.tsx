import type { SceneStore } from "@slotbench/animatica-document";
import { Button, IconButton } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { ToastHost } from "@slotbench/ui/toast";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import mark from "./brand/mark-small.svg";
import { StudioIcon } from "./icons.tsx";
import { StudioProvider, useStudio } from "./studio-context.tsx";
import { TruncatedName } from "./truncated-name.tsx";
import { views } from "./views.ts";
import type { ViewRegion, ViewRegistry } from "./views.ts";

function TopBar({ registry }: { readonly registry: ViewRegistry }) {
  const studio = useStudio();
  const title = studio?.docState.title;
  const revisionId = studio?.docState.scene.revisionId;
  const saveState = studio?.docState.saveState;
  const lastSaveError = studio?.lastSaveError ?? null;

  return (
    <header className="top-bar">
      <div className="brand">
        <img src={mark} width="24" height="24" alt="" />
        <span>Animatica</span>
      </div>
      {title !== undefined ? (
        <>
          <span className="crumb" aria-hidden="true">
            /
          </span>
          <TruncatedName as="h1" className="game-name" name={title} />
          {lastSaveError !== null ? (
            <Chip className="saved not-saved">Not saved</Chip>
          ) : saveState?.status === "saved" ? (
            <Chip className="saved">Saved</Chip>
          ) : null}
          <span className="spacer" />
          <span
            className="scene-chip"
            title="The artwork comes from this Scenaria scene"
          >
            <span className="scene-dot" aria-hidden="true" />
            <span>Scene</span>
            <TruncatedName as="b" name={title} />
            {revisionId !== undefined ? (
              <span className="revision">rev {revisionId}</span>
            ) : null}
          </span>
        </>
      ) : null}
      <span className="spacer" />
      <View region="top" registry={registry} />
      <IconButton
        label="Undo"
        type="button"
        title="Undo (Ctrl+Z)"
        disabled={!studio?.docState.canUndo}
        onClick={() => {
          studio?.undo();
        }}
      >
        <StudioIcon name="undo" />
      </IconButton>
      <IconButton
        label="Redo"
        type="button"
        title="Redo (Ctrl+Shift+Z)"
        disabled={!studio?.docState.canRedo}
        onClick={() => {
          studio?.redo();
        }}
      >
        <StudioIcon name="redo" />
      </IconButton>
    </header>
  );
}

function View({
  region,
  registry,
}: {
  readonly region: ViewRegion;
  readonly registry: ViewRegistry;
}) {
  const entries = registry[region];
  if (!entries?.length) return null;
  return (
    <>
      {entries.map((Component, index) => (
        <Component key={index} />
      ))}
    </>
  );
}

export function Frame({
  registry = views,
  railOpen: controlledRailOpen,
  onRailOpenChange,
}: {
  readonly registry?: ViewRegistry;
  readonly railOpen?: boolean;
  readonly onRailOpenChange?: (next: boolean) => void;
} = {}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const railOpen = controlledRailOpen ?? uncontrolledOpen;
  const setRailOpen = (next: boolean) => {
    if (onRailOpenChange) onRailOpenChange(next);
    else setUncontrolledOpen(next);
  };
  const railRef = useRef<HTMLElement | null>(null);
  const prevRailOpenRef = useRef(railOpen);
  const savedScrollYRef = useRef<number | null>(null);
  const restoreScrollOnCloseRef = useRef(false);

  useLayoutEffect(() => {
    const prev = prevRailOpenRef.current;
    prevRailOpenRef.current = railOpen;
    if (prev === railOpen) return;

    const toggleEl =
      railRef.current?.parentElement?.querySelector(".elements-toggle") ?? null;
    const isPhoneRail =
      toggleEl !== null && getComputedStyle(toggleEl).display !== "none";
    if (!isPhoneRail) {
      savedScrollYRef.current = null;
      restoreScrollOnCloseRef.current = false;
      return;
    }

    if (railOpen) {
      const align = () => {
        const bar = document.querySelector(".top-bar")?.getBoundingClientRect();
        const target =
          railRef.current
            ?.querySelector(".rail-row")
            ?.getBoundingClientRect() ??
          railRef.current?.getBoundingClientRect();
        if (!bar || !target) return;
        const delta = target.top - bar.height;
        if (Math.abs(delta) > 0.5) {
          window.scrollTo({
            top: Math.max(0, window.scrollY + delta),
            behavior: "instant",
          });
        }
      };
      align();
      const raf = requestAnimationFrame(align);
      return () => {
        cancelAnimationFrame(raf);
      };
    }

    if (restoreScrollOnCloseRef.current && savedScrollYRef.current !== null) {
      window.scrollTo({
        top: savedScrollYRef.current,
        behavior: "instant",
      });
    }
    savedScrollYRef.current = null;
    restoreScrollOnCloseRef.current = false;
    return undefined;
  }, [railOpen]);

  const studio = useStudio();
  const sceneSize = studio?.analysis.sceneSize;
  const frameStyle:
    (CSSProperties & { "--scene-w": number; "--scene-h": number }) | undefined =
    sceneSize
      ? { "--scene-w": sceneSize.width, "--scene-h": sceneSize.height }
      : undefined;

  const frameClasses = [
    "studio-frame",
    studio?.solo ? "solo" : undefined,
    studio?.selectedItem ? "has-selection" : undefined,
    studio && !studio.analysis.hasPortraitLayout ? "no-portrait" : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={frameClasses}
      data-layout={studio?.layout ?? "landscape"}
      style={frameStyle}
    >
      <TopBar registry={registry} />
      <nav
        ref={railRef}
        id="scene-elements"
        className="scene-rail"
        aria-label="Scene elements"
        data-open={railOpen}
      >
        <div className="rail-body">
          <View region="rail" registry={registry} />
        </div>
        <div className="rail-foot">
          <span className="rail-dot" aria-hidden="true" />
          <span>Front to back, as in Scenaria. The artwork belongs to it.</span>
        </div>
      </nav>
      <div className="scene-toolbar" role="toolbar" aria-label="Scene view">
        <Button
          className="elements-toggle"
          type="button"
          size="small"
          aria-label="Elements"
          aria-controls="scene-elements"
          aria-expanded={railOpen}
          onClick={() => {
            if (!railOpen) {
              savedScrollYRef.current = window.scrollY;
              restoreScrollOnCloseRef.current = false;
            } else {
              restoreScrollOnCloseRef.current = true;
            }
            setRailOpen(!railOpen);
          }}
        >
          <StudioIcon name="list" />
          <span className="lng">Elements</span>
        </Button>
        <View region="toolbar" registry={registry} />
      </div>
      <main className="stage" aria-label="Scene">
        <View region="scene" registry={registry} />
      </main>
      <section className="time-strip" aria-label="Time">
        <View region="time" registry={registry} />
      </section>
      <section className="moments-bar" aria-label="Game moments">
        <View region="moments" registry={registry} />
      </section>
      <aside className="details" aria-label="Details">
        <View region="details" registry={registry} />
      </aside>
      <div className="save-alert-host">
        <div
          className={
            studio?.lastSaveError !== null &&
            studio?.lastSaveError !== undefined
              ? "save-error-toast"
              : "sr-only"
          }
        >
          {studio?.lastSaveError !== null &&
          studio?.lastSaveError !== undefined ? (
            <StudioIcon name="warn" className="ic" />
          ) : null}
          <span role="alert" aria-live="assertive">
            {studio?.lastSaveError ?? ""}
          </span>
          {studio?.lastSaveError !== null &&
          studio?.lastSaveError !== undefined ? (
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={studio.isSaving}
              onClick={() => {
                void studio.retrySave();
              }}
            >
              Try again
            </Button>
          ) : null}
        </div>
      </div>
      <ToastHost />
    </div>
  );
}

export function App({
  store,
  registry = views,
}: {
  readonly store?: SceneStore;
  readonly registry?: ViewRegistry;
} = {}) {
  const [railOpen, setRailOpen] = useState(false);
  const closeRail = useCallback(() => {
    setRailOpen(false);
  }, []);

  return (
    <StudioProvider
      {...(store !== undefined ? { store } : {})}
      onSelectItem={closeRail}
    >
      <Frame
        registry={registry}
        railOpen={railOpen}
        onRailOpenChange={setRailOpen}
      />
    </StudioProvider>
  );
}
