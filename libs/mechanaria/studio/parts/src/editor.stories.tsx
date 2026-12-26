import { Button, IconButton } from "@slotbench/ui/button";
import { Chip, Dot } from "@slotbench/ui/chip";
import { Field, SelectField } from "@slotbench/ui/field";
import { useState } from "react";
import type { CSSProperties } from "react";
import { Dock } from "./dock/index.ts";
import type { DockMode } from "./dock/index.ts";
import { Icon } from "./icon/index.ts";
import {
  Banner,
  CheckMark,
  CheckRow,
  FaceRow,
  KeyValueRow,
  Note,
  OrchestrationButton,
  PickingBanner,
  PropertyRow,
  ReferenceButton,
  ReferenceRow,
  Section,
  SceneDot,
  Subheading,
  OverrideRow,
} from "./inspector/index.ts";
import { Tree } from "./tree/index.ts";
import type { TreeNode } from "./tree/index.ts";

export default { title: "Editor parts", parameters: { layout: "fullscreen" } };

const panel: CSSProperties = {
  background: "var(--color-chrome)",
  overflow: "auto",
  minHeight: 0,
};
const heading: CSSProperties = {
  padding: "10px 12px 4px",
  color: "var(--color-muted)",
  fontSize: 11,
  letterSpacing: ".07em",
  textTransform: "uppercase",
};
const tabs = [
  {
    value: "round",
    label: "Round",
    content: <Note style={{ padding: 10 }}>Start of the recorded round.</Note>,
  },
  {
    value: "orch",
    label: "Orchestration",
    content: (
      <div style={{ padding: 10 }}>
        <OrchestrationButton aria-current="true">
          Celebrate big win
        </OrchestrationButton>
        <OrchestrationButton>Clear wins</OrchestrationButton>
      </div>
    ),
  },
  {
    value: "sounds",
    label: (
      <>
        Sound bank <Chip>11</Chip>
      </>
    ),
    content: <Note style={{ padding: 10 }}>Sound bank</Note>,
  },
] as const;

function Summary() {
  return (
    <>
      <Section title="Game document">
        <KeyValueRow label="Modules">9 in 2 groups</KeyValueRow>
        <KeyValueRow label="Orchestrations">11</KeyValueRow>
        <KeyValueRow label="Sound bank">11 sounds</KeyValueRow>
        <Subheading>Links</Subheading>
        <KeyValueRow
          label={
            <>
              <Dot
                style={{
                  display: "inline-block",
                  width: 8,
                  height: 8,
                  marginRight: 6,
                  color: "var(--color-emotiona)",
                }}
              />
              Math
            </>
          }
        >
          Lantern Tide v3, pinned
        </KeyValueRow>
        <KeyValueRow
          label={
            <>
              <SceneDot
                style={{
                  display: "inline-block",
                  marginRight: 6,
                }}
              />
              Scenes
            </>
          }
        >
          Scenaria rev 41
        </KeyValueRow>
      </Section>
      <Section title="Checks">
        <CheckRow
          title="Events answered"
          status="error"
          actions={
            <Button type="button" size="small" variant="secondary">
              Show the error
            </Button>
          }
        >
          8 of 9 recorded events have an orchestration.
        </CheckRow>
        <CheckRow title="References" status="ok">
          Every reference points at a scene element.
        </CheckRow>
        <CheckRow title="Sounds" status="warning">
          Button click is not used.
        </CheckRow>
        <CheckRow title="Look" status="warning">
          Line highlighter draws in code. The rest comes from Scenaria.
        </CheckRow>
        <CheckRow title="Runtime" status="skipped">
          The round has not started.
        </CheckRow>
        <CheckRow title="Placeholder" status="skipped" hideMark>
          Not replaced yet.
        </CheckRow>
      </Section>
    </>
  );
}

function Settings({
  sealed = false,
  readOnly = false,
}: {
  readonly sealed?: boolean;
  readonly readOnly?: boolean;
}) {
  const [value, setValue] = useState(sealed ? "25" : "140");
  const standard = sealed ? "20" : "120";
  const label = sealed ? "Big win at" : "Stop stagger";
  const id = sealed ? "big-win" : "stop-stagger";
  return (
    <Section
      title={sealed ? "Settings it exposes" : "Settings"}
      aside={
        readOnly && (
          <Chip style={{ marginLeft: "auto" }}>read-only, linked</Chip>
        )
      }
    >
      {!sealed && (
        <PropertyRow label="Spin speed" htmlFor="spin-speed" unit="cells/s">
          <Field
            id="spin-speed"
            type="number"
            defaultValue={28}
            disabled={readOnly}
          />
        </PropertyRow>
      )}
      <PropertyRow
        label={label}
        htmlFor={id}
        unit={sealed ? "× bet" : "ms"}
        changed={value !== standard}
        {...(!readOnly && { onRevert: () => setValue(standard) })}
      >
        <Field
          id={id}
          type="number"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          disabled={readOnly}
        />
      </PropertyRow>
      {sealed ? (
        <PropertyRow label="Count-up time" htmlFor="count-up" unit="s">
          <Field id="count-up" type="number" defaultValue={1.2} />
        </PropertyRow>
      ) : (
        <>
          <PropertyRow label="Stop bounce" htmlFor="stop-bounce" unit="cells">
            <Field
              id="stop-bounce"
              type="number"
              defaultValue={0.12}
              disabled={readOnly}
            />
          </PropertyRow>
          <PropertyRow label="Anticipation" htmlFor="anticipation">
            <SelectField
              id="anticipation"
              defaultValue="Last two reels"
              disabled={readOnly}
            >
              <option>Off</option>
              <option>Last reel</option>
              <option>Last two reels</option>
            </SelectField>
          </PropertyRow>
          <PropertyRow label="Turbo stagger" htmlFor="turbo-stagger" unit="ms">
            <Field
              id="turbo-stagger"
              type="number"
              defaultValue={40}
              disabled={readOnly}
            />
          </PropertyRow>
        </>
      )}
    </Section>
  );
}

function Reels({
  root,
  pick,
  clear,
}: {
  readonly root: string;
  readonly pick: (part: string) => void;
  readonly clear: () => void;
}) {
  const [overridden, setOverridden] = useState(true);
  const target = (part: string) => (
    <IconButton
      type="button"
      size="small"
      label={`Pick ${part}`}
      onClick={() => pick(part)}
    >
      <Icon name="target" />
    </IconButton>
  );
  return (
    <>
      <Section
        title="Scene references"
        aside={
          <Chip
            style={{
              marginLeft: "auto",
              color: "var(--color-scenaria)",
              background: "var(--color-scenaria-soft)",
            }}
          >
            into Scenaria
          </Chip>
        }
        fold="closed"
        foldedNote={
          <Note style={{ marginTop: 4 }}>
            Each part is the element with that name under the root. Nothing to
            wire.
          </Note>
        }
        beforeFold={{
          content: (
            <PropertyRow label="Root">
              <ReferenceButton
                icon={"el-reels"}
                source={root ? "scene" : undefined}
                missing={!root}
                onClick={() => pick("root")}
              >
                {root || "Not set"}
              </ReferenceButton>
              {target("root")}
              {root && (
                <IconButton
                  type="button"
                  size="small"
                  label="Clear root"
                  onClick={clear}
                >
                  <Icon name="close" />
                </IconButton>
              )}
            </PropertyRow>
          ),
          foldTitle: "5 parts",
          foldAside: (
            <>
              <span>
                {root ? (overridden ? 4 : 5) : 0} found by name
                {overridden && (
                  <>
                    , <strong>1 re-pointed</strong>
                  </>
                )}
              </span>
              {!root && (
                <Chip variant="attention">
                  <Icon name="warn" style={{ width: 12, height: 12 }} />
                  {overridden ? 4 : 5} not found
                </Chip>
              )}
            </>
          ),
        }}
      >
        {["cells", "mask", "spin blur", "stop flash", "anticipation glow"].map(
          (part) => {
            const changed = overridden && part === "anticipation glow";
            const found = root !== "" || changed;
            return (
              <ReferenceRow
                key={part}
                label={part}
                changed={changed}
                actions={
                  <>
                    {found &&
                      (changed ? (
                        <Chip variant="good">re-pointed</Chip>
                      ) : (
                        "by name"
                      ))}
                    {target(part)}
                    {changed && (
                      <IconButton
                        type="button"
                        size="small"
                        label="Find by name"
                        onClick={() => setOverridden(false)}
                      >
                        <Icon name="reset" />
                      </IconButton>
                    )}
                  </>
                }
              >
                {found ? (
                  <>
                    <SceneDot />
                    <span>
                      {changed ? "Overlays › Anticipation glow" : part}
                    </span>
                  </>
                ) : (
                  <Chip variant="attention">not found</Chip>
                )}
              </ReferenceRow>
            );
          },
        )}
        <Note boxed={overridden}>
          {overridden
            ? "Moved to Overlays so it draws in front of the reel frame in this game."
            : "Each part is the element with that name under the root. Nothing to wire."}
        </Note>
      </Section>
      <Section title="2 sounds" fold="closed" aside="from the sound bank">
        <PropertyRow label="spin loop">
          <ReferenceButton icon="sound">Reel spin</ReferenceButton>
        </PropertyRow>
        <PropertyRow label="stop">
          <ReferenceButton icon="sound">Reel stop</ReferenceButton>
        </PropertyRow>
      </Section>
      <Settings />
      <Section title="Look">
        <CheckRow status="ok">
          All of it comes from scene elements. This module brings no art,
          colours or fonts.
        </CheckRow>
      </Section>
      <Section title="What it offers" fold="closed">
        <FaceRow kind="trigger" name="spin()">
          finishes with spinning
        </FaceRow>
        <FaceRow kind="trigger" name="anticipate(reel)">
          no finish event
        </FaceRow>
        <FaceRow kind="event" name="reelStopped(reel)">
          event
        </FaceRow>
        <FaceRow kind="read" name="cellBounds(reel, row)">
          read
        </FaceRow>
      </Section>
    </>
  );
}

function Group() {
  return (
    <>
      <Section title="Library link">
        <KeyValueRow label="Pinned version">
          <strong>v1.2.0</strong>
        </KeyValueRow>
        <Subheading>Overrides in this game</Subheading>
        <OverrideRow>Setting “Big win at”: 25 × bet (library: 20)</OverrideRow>
        <OverrideRow>
          Orchestration “Celebrate big win” replaced in this game
        </OverrideRow>
        <OverrideRow>3 scene references set</OverrideRow>
      </Section>
      <Settings sealed />
      <Section title="Scene references">
        <PropertyRow label="Line highlighter">
          <ReferenceButton icon="scene" source="scene">
            Reels › Win lines
          </ReferenceButton>
        </PropertyRow>
        <PropertyRow label="Win counter">
          <ReferenceButton icon="el-text" source="scene">
            HUD › Win readout
          </ReferenceButton>
        </PropertyRow>
        <Note>One root per module inside. Their parts are found by name.</Note>
      </Section>
      <Section title="Public face">
        <FaceRow kind="trigger" name="showLine(win)">
          finishes with lineShown
        </FaceRow>
        <FaceRow kind="trigger" name="celebrate(amount)">
          finishes with celebrated
        </FaceRow>
        <FaceRow kind="trigger" name="clear()">
          finishes with cleared
        </FaceRow>
        <FaceRow kind="event" name="lineShown">
          event
        </FaceRow>
        <FaceRow kind="event" name="celebrated">
          event
        </FaceRow>
        <FaceRow kind="event" name="cleared">
          event
        </FaceRow>
        <FaceRow kind="module" name="counter">
          whole module (Win counter)
        </FaceRow>
      </Section>
    </>
  );
}

type Entry = "Shell" | "References" | "Sealed group";

function PartsStudy({ entry }: { readonly entry: Entry }) {
  const [active, setActive] = useState<(typeof tabs)[number]["value"]>("round");
  const [mode, setMode] = useState<DockMode>(
    entry === "Sealed group" ? "hidden" : "normal",
  );
  const [selected, setSelected] = useState(
    entry === "References" ? "reels" : entry === "Sealed group" ? "win" : "",
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    new Set(["game", "reels-scene"]),
  );
  const [root, setRoot] = useState("Reels › Reel area");
  const [picking, setPicking] = useState("");
  const [inside, setInside] = useState(entry === "Sealed group");
  const modules: readonly TreeNode[] = [
    {
      id: "game",
      label: "Lantern Tide",
      icon: "group",
      kind: "game",
      children: [
        {
          id: "reels",
          label: "Reels",
          icon: "module",
          ...(root === "" && {
            trailing: <CheckMark status="warning" />,
          }),
        },
        {
          id: "win",
          label: "Win presentation",
          icon: "group",
          badge: <Chip>v1.2.0</Chip>,
          action: {
            label: "Open",
            run: () => {
              setSelected("win");
              setInside(true);
            },
          },
          children: [
            { id: "lines", label: "Line highlighter", icon: "module" },
            { id: "counter", label: "Win counter", icon: "module" },
            { id: "celebrate", label: "Celebrate big win", icon: "orch" },
          ],
        },
        {
          id: "orchestrations",
          label: "Orchestrations",
          icon: "orch",
          kind: 6,
          trailing: <CheckMark status="error" />,
        },
      ],
    },
  ];
  const scene: readonly TreeNode[] = [
    {
      id: "reels-scene",
      label: "Reels",
      icon: "scene",
      source: "scene",
      emphasized: true,
      kind: "front",
      children: [
        {
          id: "frame",
          label: "Reel frame",
          icon: "el-frame",
          source: "scene",
          picking: !!picking,
          count: 1,
          countIcon: "link",
          countLabel: "Controlled by Reels",
        },
        {
          id: "area",
          label: "Reel area",
          icon: "el-reels",
          source: "scene",
          picking: !!picking,
          ...(selected === "reels" &&
            root !== "" && { linked: "name", tag: "root" }),
          children: [
            {
              id: "cells",
              label: "Cells",
              icon: "el-reels",
              source: "scene",
              picking: !!picking,
              ...(selected === "reels" && { linked: "name", tag: "cells" }),
            },
          ],
        },
        {
          id: "glow",
          label: "Anticipation glow",
          icon: "el-glow",
          source: "scene",
          picking: !!picking,
          ...(selected === "reels" && {
            linked: "override",
            tag: "anticipation glow ↷",
          }),
          ...(selected !== "reels" && {
            count: 1,
            countIcon: "link",
            countLabel: "Controlled by Reels",
          }),
        },
      ],
    },
    {
      id: "night",
      label: "Night harbor",
      icon: "scene",
      source: "scene",
      emphasized: true,
      dimmed: true,
    },
  ];
  const onExpand = (id: string, open: boolean) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <div
      style={{
        minWidth: 1180,
        height: "100vh",
        display: "grid",
        gridTemplateColumns: "276px minmax(0, 1fr) 320px",
        gridTemplateRows:
          mode === "maximized"
            ? "0 minmax(0, 1fr)"
            : `minmax(0, 1fr) ${mode === "hidden" ? 37 : 300}px`,
        font: "400 13px/20px var(--font-sans)",
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") setPicking("");
      }}
    >
      <aside
        className="ui-scroll-thin"
        style={{
          ...panel,
          gridRow: "1 / 3",
          borderRight: "1px solid var(--color-line)",
        }}
      >
        <h2 style={heading}>Modules</h2>
        <Tree
          aria-label="Module graph"
          nodes={modules}
          selected={selected}
          expanded={expanded}
          onExpand={onExpand}
          onSelect={setSelected}
        />
        <h3 style={heading}>Systems</h3>
        <Tree
          aria-label="Systems"
          nodes={[
            { id: "stage", label: "stage", icon: "system", monospace: true },
          ]}
          selected={selected}
          expanded={expanded}
          onExpand={onExpand}
          onSelect={setSelected}
        />
        <h2 style={heading}>Scenes</h2>
        {picking && (
          <PickingBanner onCancel={() => setPicking("")}>
            Pick the element for <strong>Reels › {picking}</strong>.
          </PickingBanner>
        )}
        <h3 style={heading}>On stage now</h3>
        <Tree
          aria-label="On stage now"
          nodes={scene.filter((node) => !node.dimmed)}
          selected={selected}
          expanded={expanded}
          onExpand={onExpand}
          onSelect={(id) => {
            if (picking) {
              setRoot(
                id === "area"
                  ? "Reels › Reel area"
                  : id === "frame"
                    ? "Reels › Reel frame"
                    : "Overlays › Anticipation glow",
              );
              setPicking("");
            } else setSelected(id);
          }}
        />
        <h3 style={heading}>Off stage</h3>
        <Tree
          aria-label="Off stage"
          nodes={scene.filter((node) => node.dimmed)}
          selected={selected}
          expanded={expanded}
          onExpand={onExpand}
          onSelect={setSelected}
        />
      </aside>
      <main
        style={{ overflow: "hidden", padding: mode === "maximized" ? 0 : 16 }}
      >
        {inside && (
          <Banner>
            Linked to the library. Nothing inside is reachable from outside
            unless it is exposed on an edge. The inside is read-only here. This
            game keeps only its overrides.
          </Banner>
        )}
      </main>
      <aside
        aria-label="Inspector"
        className="ui-scroll-thin"
        style={{
          ...panel,
          gridArea: "1 / 3 / 3",
          borderLeft: "1px solid var(--color-line)",
        }}
      >
        {selected === "reels" ? (
          <Reels root={root} pick={setPicking} clear={() => setRoot("")} />
        ) : selected === "win" ? (
          <Group />
        ) : selected === "counter" || selected === "lines" ? (
          <Settings readOnly />
        ) : (
          <Summary />
        )}
      </aside>
      <div style={{ minHeight: 0, gridArea: "2 / 2" }}>
        <Dock
          label="Editor dock"
          tabs={tabs}
          active={active}
          onTab={setActive}
          mode={mode}
          onMode={setMode}
        />
      </div>
    </div>
  );
}

export const Shell = { render: () => <PartsStudy entry="Shell" /> };
export const References = { render: () => <PartsStudy entry="References" /> };
export const SealedGroup = {
  render: () => <PartsStudy entry="Sealed group" />,
};
