import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Chip } from "@slotbench/ui/chip";
import { settingAt } from "mechanaria-studio-editing/reading";
import type { Studio } from "mechanaria-studio-editing/studio";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { Page } from "../../src/page.tsx";
import type { View } from "../../src/view.ts";

const fixtureViews: readonly View[] = [
  {
    id: "modules",
    title: "Modules",
    place: "rail",
    Component(props) {
      if (Object.keys(props).join() !== "studio")
        throw new Error("A view only receives its studio.");
      const { selection, document } = props.studio;
      const at = { link: "frontend/children/hud", name: "bet.root" };
      const move = (element: string) => {
        const problems = document.run({
          command: "set-reference",
          at,
          target: { scene: "pocket-table", element },
        });
        if (problems.length) throw new Error(JSON.stringify(problems));
      };
      return (
        <div style={{ minHeight: 900 }}>
          <button type="button" onClick={() => move("balance-readout")}>
            Move bet readout
          </button>
          <button type="button" onClick={() => move("bet-readout")}>
            Repair bet readout
          </button>
          <SaveFixture studio={props.studio} />
          <button
            type="button"
            onClick={() => selection.open({ kind: "sound", sound: "line-win" })}
          >
            Open sound
          </button>
          <button
            type="button"
            onClick={() => selection.open({ kind: "mode-map" })}
          >
            Open mode map
          </button>
          <button
            type="button"
            onClick={() => selection.startPick({ at, title: "Bet readout" })}
          >
            Pick a readout
          </button>
        </div>
      );
    },
  },
  {
    id: "scenes",
    title: "Scenes",
    place: "rail",
    Component: () => <div style={{ minHeight: 900 }}>Scene graph</div>,
  },
  {
    id: "mode-map",
    title: "Mode map",
    place: "centre",
    opens: (target) => target.kind === "mode-map",
    Component: () => <p>Mode map view</p>,
  },
  {
    id: "board",
    title: "Board",
    place: "centre",
    Component: () => <p>Board view</p>,
  },
  {
    id: "inspector",
    title: "Inspector",
    place: "inspector",
    opens: (target) =>
      target.kind === "sound" ||
      target.kind === "math" ||
      target.kind === "scenes",
    Component: () => <p>Inspector view</p>,
  },
  {
    id: "issues",
    title: "Issues",
    place: "inspector",
    Label: ({ studio }) => {
      const { errors } = useReadable(studio.document).reading;
      return (
        <>
          Issues
          {errors.length > 0 && <Chip variant="danger">{errors.length}</Chip>}
        </>
      );
    },
    opens: (target) => target.kind === "problems",
    Component: ({ studio }) => (
      <p>{useReadable(studio.document).reading.errors.length} problems</p>
    ),
  },
  {
    id: "round",
    title: "Round",
    place: "dock",
    Component: () => <p>Round view</p>,
  },
  {
    id: "orchestration",
    title: "Orchestration",
    place: "dock",
    Component: () => <p>Orchestration view</p>,
  },
  {
    id: "sound-bank",
    title: "Sound bank",
    place: "dock",
    opens: (target, studio) =>
      target.kind === "sound" &&
      Object.hasOwn(studio.document.read().game.sounds, target.sound),
    Component: () => <p>Sound bank view</p>,
  },
];

function SaveFixture({ studio }: { readonly studio: Studio }) {
  const { reading } = useReadable(studio.document);
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState("");
  const at = { link: "frontend/children/reelSet", name: "stagger" };
  const stagger = settingAt(reading.top, at)?.value;
  if (typeof stagger !== "number") return null;
  const apply = () => {
    if (draft === undefined) return;
    if (!draft.trim() || !Number.isFinite(Number(draft))) {
      setError("Enter a number.");
      return;
    }
    const problems = studio.document.run({
      command: "set-setting",
      at,
      value: Number(draft),
    });
    setError(problems.map(({ message }) => message).join(" "));
    if (!problems.length) setDraft(undefined);
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
    >
      <label>
        Reel stagger
        <input
          value={draft ?? String(stagger)}
          onChange={(event) => {
            const entered = event.currentTarget.value;
            setDraft(entered === String(stagger) ? undefined : entered);
            setError("");
          }}
          onBlur={apply}
          onKeyDown={(event) => {
            if (
              draft !== undefined &&
              (event.ctrlKey || event.metaKey) &&
              event.key.toLowerCase() === "z"
            ) {
              event.stopPropagation();
            }
          }}
        />
      </label>
      {error && <span>{error}</span>}
      <button type="submit">Apply stagger</button>
    </form>
  );
}
const root = document.querySelector("#root");
if (!root) throw new Error("The test page has no root.");
createRoot(root).render(
  <StrictMode>
    <Page extraViews={fixtureViews} />
  </StrictMode>,
);
