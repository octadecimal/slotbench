import "@testing-library/jest-dom/vitest";
import { act, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { openStandIn, standInGame } from "mechanaria-studio-editing/stand-in";
import { expect, it } from "vitest";
import { Inspector, opensInspector } from "./index.ts";

const row = (label: string) => screen.getByText(label).parentElement;
const check = (title: string) => screen.getByText(title).parentElement;

it("shows the game when nothing is selected", async () => {
  const { studio } = await openStandIn();
  render(<Inspector studio={studio} />);
  expect(opensInspector({ kind: "game" })).toBe(true);
  expect(screen.getByRole("heading", { name: "Stand-in" })).toBeInTheDocument();
  expect(row("Modules")).toHaveTextContent("3 in 1 group");
  expect(row("Orchestrations")).toHaveTextContent("2");
  expect(row("Sound bank")).toHaveTextContent("3 sounds");
  expect(row("Math")).toHaveTextContent("1111111, pinned");
  expect(row("Scenes")).toHaveTextContent("Scenaria rev 1");
  expect(check("Events answered")).toHaveTextContent(
    "2 of 2 recorded events have an orchestration.",
  );
  expect(check("References")).toHaveTextContent(
    "Every reference points at a scene element.",
  );
  expect(check("Sounds")).toHaveTextContent("Every sound is used.");
  expect(check("Look")).toHaveTextContent(
    "Lamp draws in code. The rest comes from Scenaria.",
  );
  expect(screen.queryByRole("button", { name: "Show the error" })).toBeNull();
});

it("shows what is wrong and leads to the list", async () => {
  const user = userEvent.setup();
  const { studio } = await openStandIn({
    document: {
      ...standInGame,
      sounds: {
        ...standInGame.sounds,
        coin: { title: "Coin shower", kind: "effect" },
        drum: { title: "Drum", kind: "effect" },
      },
      frontend: { ...standInGame.frontend, orchestrations: {} },
    },
  });
  act(() => {
    studio.document.run({
      command: "clear-reference",
      at: { link: "frontend/children/button", name: "root" },
    });
  });
  render(<Inspector studio={studio} />);
  const events = check("Events answered");
  if (!events) throw new Error("There is no row.");
  expect(events).toHaveTextContent("0 of 2 recorded events");
  expect(check("References")).toHaveTextContent("1 not set.");
  expect(check("Sounds")).toHaveTextContent(
    "Coin shower and Drum are not used.",
  );
  act(() => studio.selection.select({ kind: "game" }));
  await user.click(
    within(events).getByRole("button", { name: "Show the error" }),
  );
  expect(studio.selection.read()).toEqual({
    selected: { kind: "game" },
    opened: { kind: "problems" },
  });
});

it("words a reference that is gone apart from one not set", async () => {
  const { studio } = await openStandIn();
  const { game, reading } = studio.document.read();
  const references = "frontend/children/button/references";
  // A change cannot bring an error, so the test brings its own.
  const state = {
    ...studio.document.read(),
    game,
    reading: {
      ...reading,
      warnings: [{ rule: 30, at: `${references}/root`, message: "Why." }],
      errors: [{ rule: 18, at: `${references}/press/sound`, message: "Why." }],
    },
  };
  render(
    <Inspector
      studio={{
        ...studio,
        document: { ...studio.document, read: () => state },
      }}
    />,
  );
  expect(check("References")).toHaveTextContent(
    "1 not set, 1 points at something that is gone.",
  );
});

it("says nothing of groups it lacks, and counts what the groups hold", async () => {
  const { button } = standInGame.frontend.children;
  const { studio } = await openStandIn({
    document: {
      ...standInGame,
      frontend: {
        ...standInGame.frontend,
        children: { button },
      },
    },
  });
  render(<Inspector studio={studio} />);
  expect(row("Modules")?.lastElementChild).toHaveTextContent(/^1$/);
});

it("counts the orchestrations inside groups", async () => {
  const { studio } = await openStandIn({
    document: {
      ...standInGame,
      frontend: {
        ...standInGame.frontend,
        children: {
          ...standInGame.frontend.children,
          own: {
            title: "Own",
            group: {
              orchestrations: {
                wait: {
                  title: "Wait",
                  do: [{ block: "wait-for-time", ms: 1 }],
                },
              },
            },
          },
        },
      },
    },
  });
  render(<Inspector studio={studio} />);
  expect(row("Orchestrations")?.lastElementChild).toHaveTextContent(/^3$/);
});

it.each([
  ["1", "1", "Scenaria rev 1"],
  ["1", "2", "Scenaria 2 revisions"],
])("names the revision of scenes at %s and %s", async (one, two, words) => {
  const { studio } = await openStandIn({
    document: {
      ...standInGame,
      scenes: { main: { revision: one }, other: { revision: two } },
    },
  });
  render(<Inspector studio={studio} />);
  expect(row("Scenes")).toHaveTextContent(words);
});
