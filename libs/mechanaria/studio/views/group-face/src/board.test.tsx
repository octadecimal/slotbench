import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import {
  groupsGame,
  groupsWorld,
  openStandIn,
  type StandInOptions,
} from "mechanaria-studio-editing/stand-in";
import type { Studio } from "mechanaria-studio-editing/studio";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Board, BoardLabel, opensBoard } from "./index.ts";

let observers = 0;

// The stand-in browser has neither. The lines are measured in the app's browser test.
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor() {
        observers += 1;
      }
      observe() {}
      disconnect() {}
    },
  );
  Object.defineProperty(document, "fonts", {
    value: Object.assign(new EventTarget(), { ready: Promise.resolve() }),
  });
});
afterEach(cleanup);

async function shown(options?: StandInOptions) {
  const { studio } = await openStandIn({
    document: groupsGame,
    world: groupsWorld,
    ...options,
  });
  render(
    <>
      <h1>
        <BoardLabel studio={studio} />
      </h1>
      <Board studio={studio} />
    </>,
  );
  return studio;
}

const tab = () => screen.getByRole("heading", { level: 1 });

function path(studio: Studio, title: string) {
  const node = studio.document
    .read()
    .reading.top.children.find((child) => child.title === title);
  if (!node) throw new Error(`No ${title}.`);
  return node.path;
}

/** The path of a module inside a child of the game. */
function inside(studio: Studio, title: string, name: string) {
  const node = studio.document
    .read()
    .reading.top.children.find((child) => child.title === title)
    ?.children.find((child) => child.title === name);
  if (!node) throw new Error(`No ${name} in ${title}.`);
  return node.path;
}

const open = (studio: Studio, title: string) =>
  act(() => {
    studio.selection.open({ kind: "module", path: path(studio, title) });
  });

const rows = (name: string) =>
  within(screen.getByRole("list", { name }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

describe("the game on the board", () => {
  it("has a card for each group, which opens it", async () => {
    await shown();
    expect(tab()).toHaveTextContent(/^Board$/);
    expect(
      screen.getByRole("heading", { level: 2, name: "Stand-in" }),
    ).toBeVisible();
    expect(screen.getByText("top group")).toBeVisible();
    const cabinet = screen.getByRole("article", { name: "Cabinet" });
    expect(cabinet).toHaveTextContent("Drawer · Wheel points at not set");

    await userEvent.click(
      within(cabinet).getByRole("button", { name: "Open Cabinet" }),
    );

    expect(tab()).toHaveTextContent("Board · Cabinet");
    expect(
      screen.getByRole("heading", { level: 2, name: "Cabinet" }),
    ).toHaveFocus();
  });

  it("selects a module by its name", async () => {
    const studio = await shown();
    const name = screen.getByRole("button", { name: "Turner" });
    await userEvent.click(name);
    expect(studio.selection.read().selected).toEqual({
      kind: "module",
      path: path(studio, "Turner"),
    });
    expect(name).toHaveAttribute("aria-current", "true");
  });
});

describe("a group on the board", () => {
  it("says in each edge's row what is behind it", async () => {
    const studio = await shown();
    open(studio, "Cabinet");
    expect(rows("Triggers in")).toEqual([
      "celebrate(), ends: celebrated. Answered by Celebrate.",
      "spin(speed), ends: spun. Goes to spin of Wheel.",
      "shut(), ends: closed. Goes to shut of Drawer.",
      "light, whole module. This is Lamp inside.",
    ]);
    expect(rows("Events out")).toEqual([
      "celebrated. Announced after Celebrate.",
      "clicked. Comes from tick of Wheel.",
      "spun. Comes from spun of Wheel.",
      "closed. Comes from closed of Drawer.",
    ]);
    expect(rows("Settings out")).toContain("Turns, Wheel");
  });

  it("selects a module inside by its name", async () => {
    const studio = await shown();
    open(studio, "Cabinet");
    const name = screen.getByRole("button", { name: "Lamp" });
    await userEvent.click(name);
    expect(studio.selection.read().selected).toEqual({
      kind: "module",
      path: inside(studio, "Cabinet", "Lamp"),
    });
    expect(name).toHaveAttribute("aria-current", "true");
    expect(tab()).toHaveTextContent("Board · Cabinet");
  });

  it("says when an edge has nothing", async () => {
    const studio = await shown();
    open(studio, "Turner");
    expect(screen.getAllByText("None")).toHaveLength(3);
    expect(screen.queryByRole("list", { name: "Triggers in" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Events out" })).toBeNull();
  });

  it("measures its lines without watching anew at each press", async () => {
    const studio = await shown();
    open(studio, "Cabinet");
    const watching = observers;
    await userEvent.click(screen.getByRole("button", { name: "Lamp" }));
    await userEvent.click(screen.getByRole("button", { name: "Wheel" }));
    expect(observers).toBe(watching);
  });

  it("forgets a group that left the game", async () => {
    const { studio, storage } = await openStandIn({
      document: groupsGame,
      world: groupsWorld,
    });
    render(
      <>
        <h1>
          <BoardLabel studio={studio} />
        </h1>
        <Board studio={studio} />
      </>,
    );
    open(studio, "Turner");
    const reload = (document: typeof storage.file) =>
      act(async () => {
        storage.file = document;
        await studio.document.reload();
      });

    const { cabinet } = groupsGame.frontend.children;
    await reload({
      ...groupsGame,
      frontend: { children: { cabinet }, orchestrations: {} },
    });
    expect(tab()).toHaveTextContent(/^Board$/);
    await reload(groupsGame);

    expect(tab()).toHaveTextContent(/^Board$/);
  });

  it("starts another board at its top left", async () => {
    const studio = await shown();
    // The tab's panel, which scrolls. The stand-in browser has no layout.
    const panel = screen
      .getByRole("heading", { level: 2 })
      .closest(".ui-group-face")?.parentElement;
    if (!panel) throw new Error("The board has no panel.");
    for (const edge of ["scrollTop", "scrollLeft"]) {
      Object.defineProperty(panel, edge, { writable: true, value: 40 });
    }

    open(studio, "Cabinet");

    expect([panel.scrollTop, panel.scrollLeft]).toEqual([0, 0]);
  });

  it("keeps the focus where it is after a press that opened nothing", async () => {
    let answers = false;
    const studio = await shown({ canOpen: () => answers });
    await userEvent.click(screen.getByRole("button", { name: "Open Cabinet" }));
    expect(tab()).toHaveTextContent(/^Board$/);
    answers = true;

    open(studio, "Cabinet");

    expect(tab()).toHaveTextContent("Board · Cabinet");
    expect(
      screen.getByRole("heading", { level: 2, name: "Cabinet" }),
    ).not.toHaveFocus();
  });

  it("is read-only and keeps the lines from a reader", async () => {
    const studio = await shown();
    open(studio, "Cabinet");
    expect(screen.getByText(/The inside is read-only here\./)).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Detach|Edit|Add/ }),
    ).toBeNull();
    expect(document.querySelector("svg.ui-group-face-lines")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  it("opens a group inside it, and leads back along the path", async () => {
    const studio = await shown();
    open(studio, "Cabinet");
    await userEvent.click(screen.getByRole("button", { name: "Open Drawer" }));
    expect(tab()).toHaveTextContent("Board · Drawer");
    const trail = screen.getByRole("navigation", { name: "Path" });
    expect(
      within(trail)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Stand-in", "Cabinet"]);

    await userEvent.click(
      within(trail).getByRole("button", { name: "Stand-in" }),
    );

    expect(tab()).toHaveTextContent(/^Board$/);
    expect(
      screen.getByRole("heading", { level: 2, name: "Stand-in" }),
    ).toHaveFocus();
  });

  it("marks a replaced orchestration and a linked library", async () => {
    const studio = await shown();
    open(studio, "Turner");
    expect(screen.getByText("sealed")).toBeVisible();
    expect(screen.getByText("library v1.0.0, pinned")).toBeVisible();
    expect(screen.getByText(/^Linked to the library\./)).toBeVisible();
    expect(
      screen.getByRole("article", { name: "Turn twice" }),
    ).toHaveTextContent("overridden");
    expect(
      screen.getByRole("article", { name: "Turn at the start" }),
    ).not.toHaveTextContent("overridden");
  });

  it("offers an orchestration only when a view can open it", async () => {
    const studio = await shown({
      canOpen: (target) => target.kind !== "orchestration",
    });
    open(studio, "Turner");
    expect(screen.queryByRole("button", { name: "Turn twice" })).toBeNull();
    cleanup();
    const other = await shown();
    open(other, "Turner");
    await userEvent.click(screen.getByRole("button", { name: "Turn twice" }));
    expect(other.selection.read().opened).toMatchObject({
      kind: "orchestration",
    });
    expect(tab()).toHaveTextContent("Board · Turner");
  });

  it("stays while something else is opened", async () => {
    const studio = await shown();
    open(studio, "Cabinet");
    act(() => {
      studio.selection.open({
        kind: "element",
        scene: "main",
        element: "lamp",
      });
    });
    expect(tab()).toHaveTextContent("Board · Cabinet");
  });
});

it("opens the mode map from the Orchestrations card, which says what is wrong", async () => {
  const studio = await shown();
  const card = screen.getByRole("button", { name: /^Orchestrations/ });
  expect(card).toHaveAccessibleName(
    /^Orchestrations, ?0 on the mode map, ?Has problems$/,
  );
  expect(within(card).getByRole("img", { name: "Has problems" })).toBeVisible();
  await userEvent.click(card);
  expect(studio.selection.read().opened).toEqual({ kind: "mode-map" });
});

it("opens for the game and groups only", async () => {
  const { studio } = await openStandIn({
    document: groupsGame,
    world: groupsWorld,
  });
  const cabinet = path(studio, "Cabinet");
  const lamp = inside(studio, "Cabinet", "Lamp");
  expect(opensBoard({ kind: "game" }, studio)).toBe(true);
  expect(opensBoard({ kind: "module", path: cabinet }, studio)).toBe(true);
  expect(opensBoard({ kind: "module", path: lamp }, studio)).toBe(false);
  expect(opensBoard({ kind: "mode-map" }, studio)).toBe(false);
});
