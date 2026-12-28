import { Button, IconButton } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { useState } from "react";
import mark from "./brand/mark-small.svg";
import { views } from "./views.ts";
import type { ViewRegion, ViewRegistry } from "./views.ts";

// Demo data for the header before Slice 5 wires real scene and download sizes.
const DEMO_HEADER = {
  name: "Honey Hollow",
  revision: 18,
  totalMb: "3.11",
  budgetMb: "4.00",
  animationKb: 91,
} as const;

const iconPath = {
  undo: "M6 3L2.5 6.5 6 10M3 6.5h6a4 4 0 0 1 0 8H7",
  redo: "M10 3l3.5 3.5L10 10M13 6.5H7a4 4 0 0 0 0 8h2",
  list: "M2 4h12M2 8h12M2 12h12",
};

function Icon({ name }: { readonly name: keyof typeof iconPath }) {
  return (
    <svg className="frame-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={iconPath[name]} />
    </svg>
  );
}

function TopBar({ registry }: { readonly registry: ViewRegistry }) {
  const { name, revision, totalMb, budgetMb, animationKb } = DEMO_HEADER;
  return (
    <header className="top-bar">
      <div className="brand">
        <img src={mark} width="24" height="24" alt="" />
        <span>Animatica</span>
      </div>
      <span className="crumb" aria-hidden="true">
        /
      </span>
      <h1 className="game-name">{name}</h1>
      <Chip className="saved">Saved</Chip>
      <span className="spacer" />
      <span className="scene-chip">
        <span className="scene-dot" aria-hidden="true" />
        Scene <b>{name}</b>
        <span className="revision">rev {revision.toString()}</span>
      </span>
      <span className="spacer" />
      <button
        className="download-meter"
        type="button"
        aria-label={`Game download, ${totalMb} of ${budgetMb} megabytes. Show what it is made of`}
      >
        <span className="meter-detail">Download</span>
        <span className="download-bar" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <strong>{totalMb}</strong>
        <span className="meter-muted">of {budgetMb} MB</span>
        <span className="meter-muted meter-detail">
          · animation {animationKb.toString()} KB
        </span>
      </button>
      <View region="top" registry={registry} />
      <IconButton label="Undo" type="button" disabled>
        <Icon name="undo" />
      </IconButton>
      <IconButton label="Redo" type="button" disabled>
        <Icon name="redo" />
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
}: {
  readonly registry?: ViewRegistry;
} = {}) {
  const [railOpen, setRailOpen] = useState(false);

  return (
    <div className="studio-frame">
      <TopBar registry={registry} />
      <nav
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
          aria-controls="scene-elements"
          aria-expanded={railOpen}
          onClick={() => {
            setRailOpen((open) => !open);
          }}
        >
          <Icon name="list" />
          Elements
        </Button>
        <View region="toolbar" registry={registry} />
      </div>
      <main className="stage" aria-label="Scene">
        <View region="scene" registry={registry} />
      </main>
      <section
        className="time-strip"
        aria-label="Time"
        hidden={!registry.time?.length}
      >
        <View region="time" registry={registry} />
      </section>
      <section className="moments-bar" aria-label="Game moments">
        <View region="moments" registry={registry} />
      </section>
      <aside className="details" aria-label="Details">
        <View region="details" registry={registry} />
      </aside>
    </div>
  );
}
