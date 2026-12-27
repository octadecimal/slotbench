import { Button, IconButton } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { useState } from "react";
import mark from "./brand/mark-small.svg";
import { views } from "./views.ts";
import type { ViewRegion } from "./views.ts";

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

function TopBar() {
  // The frame uses the approved demo's header. Scene and size data are wired in later.
  const name = "Honey Hollow";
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
        <span className="revision">rev 18</span>
      </span>
      <span className="spacer" />
      <span className="download-meter">
        <span className="meter-detail">Download</span>
        <span className="download-bar" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <strong>3.11</strong>
        <span className="meter-muted">of 4.00 MB</span>
        <span className="meter-muted meter-detail">· animation 91 KB</span>
      </span>
      <IconButton label="Undo" type="button" disabled>
        <Icon name="undo" />
      </IconButton>
      <IconButton label="Redo" type="button" disabled>
        <Icon name="redo" />
      </IconButton>
    </header>
  );
}

function View({ region }: { readonly region: ViewRegion }) {
  const Component = views[region];
  return Component ? <Component /> : null;
}

export function Frame() {
  const [railOpen, setRailOpen] = useState(false);

  return (
    <div className="studio-frame">
      <TopBar />
      <nav
        id="scene-elements"
        className="scene-rail"
        aria-label="Scene elements"
        data-open={railOpen}
      >
        <View region="rail" />
      </nav>
      <div className="scene-toolbar" role="group" aria-label="Scene view">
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
      </div>
      <main className="stage" aria-label="Scene">
        <View region="scene" />
      </main>
      <section className="time-strip" aria-label="Time" hidden={!views.time}>
        <View region="time" />
      </section>
      <section className="moments-bar" aria-label="Game moments">
        <View region="moments" />
      </section>
      <aside className="details" aria-label="Details">
        <View region="details" />
      </aside>
    </div>
  );
}
