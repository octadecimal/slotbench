import "@testing-library/jest-dom/vitest";
import { act, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { openStudio } from "mechanaria-studio-editing/open-studio";
import {
  openStandIn,
  standInGame,
  standInMath,
  standInRound,
  standInScenes,
  standInWorld,
  type StandInOptions,
} from "mechanaria-studio-editing/stand-in";
import type { SystemDescriptor } from "mechanaria-studio-editing/core";
import type { PreviewState } from "mechanaria-studio-editing/preview";
import { createStore } from "mechanaria-studio-editing/store";
import { expect, it } from "vitest";
import { Inspector, opensInspector } from "./index.ts";

const withSounds = {
  ...standInGame,
  scenes: { main: { revision: "1", plays: ["ping", "tick"] } },
};

const row = (label: string) =>
  screen.getByText(label, { exact: true }).closest(".ui-key-value-row");

async function sceneStudio(options?: StandInOptions) {
  const support = await openStandIn(options);
  support.studio.selection.select({ kind: "scene", scene: "main" });
  render(<Inspector studio={support.studio} />);
  return support;
}

it("shows the panels for a scene, a system, the math and the scenes", () => {
  for (const target of [
    { kind: "scene", scene: "main" },
    { kind: "system", name: "stage" },
    { kind: "math" },
    { kind: "scenes" },
  ] as const)
    expect(opensInspector(target)).toBe(true);
});

it("says what a scene holds, where it is on stage and what it plays", async () => {
  const user = userEvent.setup();
  const { studio, preview } = await sceneStudio({ document: withSounds });
  expect(screen.getByRole("heading", { name: "main" })).toBeVisible();
  expect(screen.getByText("Scenaria scene")).toBeVisible();
  expect(screen.getByText("7 elements, one tree. Revision 1.")).toBeVisible();
  expect(row("On stage at step 0")).toHaveTextContent(
    "Yes, 1 of 1 from the front",
  );
  act(() => preview.set({ step: 2, onStage: ["over", "main"] }));
  expect(row("On stage at step 2")).toHaveTextContent(
    "Yes, 2 of 2 from the front",
  );
  act(() => preview.set({ onStage: [] }));
  expect(row("On stage at step 2")).toHaveTextContent("No");
  expect(screen.getByText("game document")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Tick" }));
  expect(studio.selection.read().selected).toEqual({
    kind: "sound",
    sound: "tick",
  });
});

it("names a scene's sounds as text while no view shows a sound", async () => {
  await sceneStudio({ document: withSounds, canOpen: () => false });
  expect(screen.getByText("Ping")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it("says that a scene without sounds is silent", async () => {
  await sceneStudio();
  expect(screen.getByText(/^Nothing\. This scene is silent/)).toBeVisible();
});

async function systemStudio(offers: Partial<SystemDescriptor>) {
  const support = await openStandIn();
  const opened = await openStudio({
    ...support,
    scenes: createStore(standInScenes),
    rounds: [standInRound],
    math: standInMath,
    canOpen: () => true,
    world: {
      ...standInWorld,
      systems: [
        {
          name: "stage",
          about: "The ordered list of scenes on screen.",
          triggers: {},
          events: {},
          reads: {},
          ...offers,
        },
      ],
    },
  });
  if (!opened.ok) throw new Error("The stand-in game did not open");
  opened.value.selection.select({ kind: "system", name: "stage" });
  render(<Inspector studio={opened.value} />);
  return screen.getByRole("region", { name: "What it offers" });
}

it("says what a system offers", async () => {
  const offers = await systemStudio({
    triggers: { transition: { with: {}, finishes: "transitioned" } },
    events: { transitioned: { with: {} } },
    reads: { scenes: { with: {}, gives: "text" } },
  });
  expect(screen.getByRole("heading", { name: "stage" })).toBeVisible();
  expect(screen.getByText("System")).toBeVisible();
  expect(
    screen.getByText(
      "The ordered list of scenes on screen. Provided by the engine, one of each, always there. An orchestration calls it the same way it calls a module.",
    ),
  ).toBeVisible();
  expect(offers).toHaveTextContent("transition()finishes with transitioned");
  expect(offers).toHaveTextContent("transitionedevent");
  expect(offers).toHaveTextContent("scenes()read");
});

it("says of a system that offers nothing only what is true of it", async () => {
  const offers = await systemStudio({});
  expect(offers).toHaveTextContent(/Nothing to call\.$/);
});

it("does not say where a scene is before the preview has a round", async () => {
  const { studio } = await openStandIn();
  const { round, ...before } = studio.preview.read();
  const state = createStore<PreviewState>({
    ...before,
    picture: "building",
    onStage: [],
  });
  studio.selection.select({ kind: "scene", scene: "main" });
  render(
    <Inspector
      studio={{
        ...studio,
        preview: {
          ...studio.preview,
          read: state.read,
          subscribe: state.subscribe,
        },
      }}
    />,
  );
  expect(row("On stage")).toHaveTextContent("Not known until the preview runs");
  if (!round) throw new Error("The stand-in preview has a round");
  act(() =>
    state.set({ ...before, round, picture: "current", onStage: ["main"] }),
  );
  expect(row("On stage at step 0")).toHaveTextContent("Yes, 1 of 1");
});

it("gives no total of the elements while the studio lacks a linked scene", async () => {
  const { studio } = await openStandIn({
    document: {
      ...standInGame,
      scenes: { main: { revision: "1" }, "harbor/day": { revision: "2" } },
    },
  });
  studio.selection.select({ kind: "scenes" });
  render(<Inspector studio={studio} />);
  expect(screen.getByText(/^Working on 2 revisions\./)).toBeVisible();
  expect(row("Elements")).toHaveTextContent(
    "ElementsNot known, the studio does not have harbor/day",
  );
});

it("shows the math identity and the figures of its package", async () => {
  const { studio } = await openStandIn();
  studio.selection.select({ kind: "math" });
  render(<Inspector studio={studio} />);
  expect(screen.getByRole("heading", { name: "Math package" })).toBeVisible();
  expect(screen.getByText("Emotiona")).toBeVisible();
  const { identity } = standInMath;
  expect(screen.getByTitle(identity)).toHaveTextContent(
    `${identity.slice(0, 7)}…`,
  );
  expect(row("Modes")).toHaveTextContent("base");
  expect(row("Grid")).toHaveTextContent("3 × 3");
  expect(row("Symbols")).toHaveTextContent("1 id");
  expect(row("Event kinds")).toHaveTextContent("2");
});

it("gives no figures of another math package", async () => {
  const other = "f".repeat(64);
  const { studio } = await openStandIn({
    document: { ...standInGame, math: { identity: other } },
  });
  studio.selection.select({ kind: "math" });
  render(<Inspector studio={studio} />);
  expect(screen.getByTitle(other)).toBeVisible();
  expect(screen.queryByText("Grid")).toBeNull();
  expect(screen.getByText(/another math package/)).toBeVisible();
});

it("counts the game's scenes and their elements", async () => {
  const { studio } = await openStandIn();
  studio.selection.select({ kind: "scenes" });
  render(<Inspector studio={studio} />);
  expect(screen.getByRole("heading", { name: "Scenes" })).toBeVisible();
  expect(screen.getByText("Scenaria")).toBeVisible();
  expect(
    screen.getByText(
      "Working on rev 1. The source of truth for how the game looks. A release pins a revision.",
    ),
  ).toBeVisible();
  expect(row("Elements")).toHaveTextContent("7");
  expect(
    screen.getAllByText("Scenes", { exact: true })[1]?.parentElement,
  ).toHaveTextContent("Scenes1");
});

it("says nothing about revisions where no scene is linked", async () => {
  const { studio } = await openStandIn();
  // The stand-in's modules need a scene, so the test brings a game without one.
  const state = studio.document.read();
  const unlinked = { ...state, game: { ...state.game, scenes: {} } };
  const without = {
    ...studio,
    document: { ...studio.document, read: () => unlinked },
  };
  without.selection.select({ kind: "scenes" });
  render(<Inspector studio={without} />);
  expect(
    screen.getByText("The source of truth for how the game looks."),
  ).toBeVisible();
  act(() => without.selection.select({ kind: "game" }));
  expect(row("Scenes")?.lastElementChild).toHaveTextContent(/^Scenaria$/);
});
