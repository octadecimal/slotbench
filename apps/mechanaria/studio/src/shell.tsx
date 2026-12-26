import { Button } from "@slotbench/ui/button";
import { Dot } from "@slotbench/ui/chip";
import { Panel, PanelBody, PanelHeader } from "@slotbench/ui/panel";
import { TabPanel, Tabs } from "@slotbench/ui/tabs";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Dock } from "mechanaria-studio-parts/dock";
import type { DockMode } from "mechanaria-studio-parts/dock";
import { Icon } from "mechanaria-studio-parts/icon";
import { CheckMark } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { FileNotice } from "./file-notice.tsx";
import {
  FileStatus,
  SaveControls,
  useFileShortcuts,
} from "./save-controls.tsx";
import type { View } from "./view.ts";

const mark = new URL("./mark.svg", import.meta.url).href;

export function Shell({
  studio,
  views,
  tools,
  children,
}: {
  readonly studio: Studio | undefined;
  readonly views: readonly View[];
  readonly tools: ReactNode;
  readonly children: ReactNode;
}) {
  const centreId = useId();
  const inspectorId = useId();
  const saveButton = useRef<HTMLButtonElement>(null);
  useFileShortcuts(studio?.document);
  const [dockMode, setDockMode] = useState<DockMode>("normal");
  const [active, setActive] = useState<Partial<Record<View["place"], string>>>(
    {},
  );

  useEffect(() => {
    if (!studio) return;
    const { selection } = studio;
    let { opened: last, selected: before } = selection.read();
    return selection.subscribe(() => {
      const { opened, selected } = selection.read();
      const chosen = selected !== before;
      before = selected;
      if (!opened || opened === last) {
        // What is selected shows again, over another tab of the inspector.
        const view =
          chosen &&
          views.find(
            (view) =>
              view.place === "inspector" && view.opens?.(selected, studio),
          );
        if (view) setActive((now) => ({ ...now, inspector: view.id }));
        return;
      }
      last = opened;
      const matches: Partial<Record<View["place"], string>> = {};
      for (const view of views) {
        if (matches[view.place] === undefined && view.opens?.(opened, studio)) {
          matches[view.place] = view.id;
        }
      }
      setActive((current) => ({ ...current, ...matches }));
      setDockMode((mode) =>
        (mode === "hidden" && matches.dock) ||
        (mode === "maximized" && matches.centre)
          ? "normal"
          : mode,
      );
    });
  }, [studio, views]);

  // Opening from one tab can show another. The focus goes along to its tab.
  useLayoutEffect(() => {
    const panel = document.activeElement?.closest('[role="tabpanel"][hidden]');
    const id = panel?.getAttribute("aria-labelledby");
    if (!id) return;
    const tabs = document.getElementById(id)?.parentElement;
    tabs?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [active]);

  const forPlace = (place: View["place"]) =>
    studio
      ? views
          .filter((view) => view.place === place)
          .map(({ id, title, Label, Component }) => ({
            value: id,
            label: Label ? <Label studio={studio} /> : title,
            content: <Component studio={studio} />,
          }))
      : [];
  const select = (place: View["place"], value: string) =>
    setActive((current) => ({ ...current, [place]: value }));
  const centre = [
    { value: "preview", label: "Preview", content: children },
    ...forPlace("centre"),
  ];
  const rail = forPlace("rail");
  const inspector = forPlace("inspector");
  const dock = forPlace("dock");
  const inspectorTab = active.inspector ?? inspector[0]?.value;
  return (
    <main
      className="studio-shell"
      aria-label="Mechanaria studio"
      data-dock={dockMode}
    >
      <header className="studio-header">
        <div className="studio-top">
          <div className="studio-brand">
            <img src={mark} alt="" />
            Mechanaria
          </div>
          {studio && <GameBar studio={studio} saveButton={saveButton} />}
        </div>
        {studio && (
          <FileNotice
            file={studio.document}
            onLoaded={() => saveButton.current?.focus()}
          />
        )}
      </header>
      <aside className="studio-rail" aria-label="Game structure">
        {rail.length ? (
          rail.map(({ value, content }) => (
            <div className="studio-rail-view ui-scroll-thin" key={value}>
              {content}
            </div>
          ))
        ) : (
          <>
            <RailPanel
              title="Modules"
              description="What the game does. Kept in the game document."
            />
            <RailPanel
              title="Scenes"
              description="How it looks. Read-only here for now."
            />
          </>
        )}
      </aside>
      <section
        className="studio-centre"
        hidden={dockMode === "maximized"}
        aria-label="Centre"
      >
        <div className="studio-tabs">
          <Tabs
            appearance="underline"
            ariaLabel="Centre"
            tabsId={centreId}
            options={centre}
            value={active.centre ?? "preview"}
            onChange={(tab) => select("centre", tab)}
          />
          <div
            className="studio-controls"
            hidden={(active.centre ?? "preview") !== "preview"}
          >
            {tools}
          </div>
        </div>
        {centre.map(({ value, content }) => (
          <TabPanel
            key={value}
            className="studio-tabpanel ui-scroll-thin"
            tabsId={centreId}
            name={value}
            active={(active.centre ?? "preview") === value}
          >
            {content}
          </TabPanel>
        ))}
      </section>
      <aside className="studio-inspector" aria-label="Inspector">
        <div className="studio-tabs">
          {inspectorTab && (
            <Tabs
              appearance="underline"
              ariaLabel="Inspector"
              tabsId={inspectorId}
              options={inspector}
              value={inspectorTab}
              onChange={(tab) => select("inspector", tab)}
            />
          )}
        </div>
        {inspector.map(({ value, content }) => (
          <TabPanel
            key={value}
            className="studio-tabpanel ui-scroll-thin"
            tabsId={inspectorId}
            name={value}
            active={inspectorTab === value}
          >
            {content}
          </TabPanel>
        ))}
      </aside>
      <Dock
        className="studio-dock"
        label="Dock"
        tabs={dock}
        active={active.dock ?? dock[0]?.value ?? ""}
        onTab={(tab) => select("dock", tab)}
        mode={dockMode}
        onMode={setDockMode}
      />
    </main>
  );
}

function RailPanel({
  title,
  description,
}: {
  readonly title: string;
  readonly description: string;
}) {
  return (
    <Panel className="studio-rail-panel" aria-label={title}>
      <PanelHeader className="studio-rail-heading">
        <h2 className="ui-eyebrow">{title}</h2>
      </PanelHeader>
      <PanelBody className="studio-rail-body">{description}</PanelBody>
    </Panel>
  );
}

function GameBar({
  studio,
  saveButton,
}: {
  readonly studio: Studio;
  readonly saveButton: Ref<HTMLButtonElement>;
}) {
  const {
    game,
    reading: { errors },
  } = useReadable(studio.document);
  const { playing, picture } = useReadable(studio.preview);
  const revisions = Object.entries(game.scenes);
  const errorCount = errors.length
    ? `${errors.length} error${errors.length === 1 ? "" : "s"}`
    : "No errors";
  const issueCount = (
    <>
      <CheckMark status={errors.length ? "error" : "ok"} aria-hidden="true" />
      {errorCount}
    </>
  );
  const problemTarget = { kind: "problems" } as const;
  return (
    <>
      <span className="studio-muted">/</span>
      <h1 className="studio-title" title={game.title}>
        {game.title}
      </h1>
      <FileStatus file={studio.document} />
      <div className="studio-sources">
        <span className="ui-eyebrow">This game links to</span>
        <SourceLink studio={studio} kind="math">
          <Dot className="studio-math-dot" /> Math{" "}
          <code title={game.math.identity}>
            {game.math.identity.slice(0, 7)}
          </code>
        </SourceLink>
        <SourceLink studio={studio} kind="scenes">
          <Dot className="studio-scenes-dot" /> Scenes{" "}
          {revisions.length === 1 && (
            <code>rev {revisions[0]?.[1].revision}</code>
          )}
        </SourceLink>
      </div>
      <SaveControls file={studio.document} saveButton={saveButton} />
      {/* Says the count when it changes, which a button does not. */}
      <span className="ui-sr-only" role="status">
        {errorCount}
      </span>
      {studio.selection.canOpen(problemTarget) ? (
        <Button
          className="studio-issues"
          onClick={() => studio.selection.open(problemTarget)}
        >
          {issueCount}
        </Button>
      ) : (
        <span className="studio-issues">{issueCount}</span>
      )}
      <Button
        variant="primary"
        disabled={errors.length > 0 || picture === "none"}
        onClick={() =>
          playing ? studio.preview.pause() : studio.preview.play()
        }
      >
        <Icon name={playing ? "pause" : "play"} />{" "}
        {playing ? "Pause" : "Play round"}
      </Button>
    </>
  );
}

function SourceLink({
  studio,
  kind,
  children,
}: {
  readonly studio: Studio;
  readonly kind: "math" | "scenes";
  readonly children: ReactNode;
}) {
  return studio.selection.canOpen({ kind }) ? (
    <Button
      className="studio-source"
      onClick={() => studio.selection.open({ kind })}
    >
      {children}
    </Button>
  ) : (
    <span className="studio-source">{children}</span>
  );
}
