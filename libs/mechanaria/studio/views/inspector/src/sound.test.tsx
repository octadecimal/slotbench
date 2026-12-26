import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import {
  openStandIn,
  standInAudio,
  standInGame,
  standInWorld,
} from "mechanaria-studio-editing/stand-in";
import type { Target } from "mechanaria-studio-editing/selection";
import { afterEach, expect, it } from "vitest";
import { Inspector, opensInspector } from "./index.ts";

afterEach(cleanup);

const document = {
  ...standInGame,
  sounds: {
    ...standInGame.sounds,
    ping: {
      title: "Ping",
      kind: "effect",
      loops: true,
      volume: 0.6,
      placeholder: true,
    },
    theme: { title: "Table music", kind: "music" },
  },
  scenes: { main: { revision: "1", plays: ["ping"] } },
  frontend: {
    ...standInGame.frontend,
    orchestrations: {
      ...standInGame.frontend.orchestrations,
      started: {
        title: "Round started",
        on: { round: "round-started" },
        do: [
          {
            block: "call",
            target: "audio",
            trigger: "play",
            with: { sound: { value: "ping" } },
          },
        ],
      },
    },
  },
} as const;

async function show(
  sound: string,
  canOpen: (target: Target) => boolean = () => true,
) {
  const opened = await openStandIn({
    document,
    world: { ...standInWorld, systems: [standInAudio] },
    canOpen,
  });
  act(() => opened.studio.selection.select({ kind: "sound", sound }));
  const view = render(<Inspector studio={opened.studio} />);
  return { ...opened, ...view };
}

it("opens for a sound", () => {
  expect(opensInspector({ kind: "sound", sound: "ping" })).toBe(true);
});

it("says what a sound is, its file and its volume", async () => {
  const { container } = await show("ping");
  expect(screen.getByRole("heading", { name: "Ping" })).toBeVisible();
  expect(container).toHaveTextContent(
    "Effect · 0:01 · loops. Defined once, in this game's sound bank.",
  );
  expect(screen.getByRole("region", { name: "File" })).toHaveTextContent(
    "Placeholder",
  );
  expect(screen.getByText("60%")).toBeVisible();
});

it("says that a sound has no file, and gives no length", async () => {
  const { container } = await show("theme");
  expect(container).toHaveTextContent(
    "Music. Defined once, in this game's sound bank.",
  );
  expect(screen.getByRole("region", { name: "File" })).toHaveTextContent(
    "No file",
  );
});

it("leads to all that uses a sound", async () => {
  const user = userEvent.setup();
  const { studio, container } = await show("ping");
  const used = screen.getByRole("region", { name: "Used by" });
  expect(
    [...used.querySelectorAll("button")].map((button) => button.textContent),
  ).toEqual(["Lamp · Sound", "Round started", "main · while on stage"]);
  await user.click(screen.getByRole("button", { name: "Lamp · Sound" }));
  expect(studio.selection.read().selected).toEqual({
    kind: "module",
    path: "frontend/children/meter//children/lamp/",
  });
  // The pressed button went with its panel.
  expect(container.firstElementChild).toHaveFocus();
});

it("shows a use that no view can open as text", async () => {
  const { container } = await show(
    "ping",
    (target) => target.kind === "module" || target.kind === "sound",
  );
  expect(container.querySelectorAll("button")).toHaveLength(1);
  expect(screen.getByRole("region", { name: "Used by" })).toHaveTextContent(
    "Round started",
  );
});

it("keeps the focus when undo takes away the use that has it", async () => {
  const { studio, container } = await show("theme");
  act(() => {
    studio.document.run({
      command: "set-reference",
      at: { link: "frontend/children/button", name: "press" },
      target: { sound: "theme" },
    });
  });
  screen.getByRole("button", { name: /^Button/ }).focus();
  act(() => studio.document.undo());
  expect(screen.queryByRole("button")).toBeNull();
  expect(container.firstElementChild).toHaveFocus();
});

it("says that nobody uses a sound", async () => {
  await show("theme");
  expect(screen.getByRole("region", { name: "Used by" })).toHaveTextContent(
    "Not usedNo module, orchestration or scene plays it.",
  );
});

it("says that the selected sound is gone", async () => {
  await show("nothing");
  expect(
    screen.getByRole("heading", { name: "This sound is gone" }),
  ).toBeVisible();
});
