import "@testing-library/jest-dom/vitest";
import { act, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { openStandIn, standInGame } from "mechanaria-studio-editing/stand-in";
import { expect, it } from "vitest";
import { Issues, IssuesLabel, opensIssues } from "./index.ts";

const button = "frontend/children/button";
/** The button alone, which has nothing to fix. */
const sound = {
  ...standInGame,
  sounds: { click: standInGame.sounds.click },
  frontend: {
    ...standInGame.frontend,
    children: { button: standInGame.frontend.children.button },
  },
};

it("opens for the problems only", async () => {
  const { studio } = await openStandIn();
  expect(opensIssues({ kind: "problems" })).toBe(true);
  expect(opensIssues({ kind: "game" })).toBe(false);
  expect(studio.selection.canOpen({ kind: "problems" })).toBe(true);
});

it("says that there is nothing to fix", async () => {
  const { studio } = await openStandIn({ document: sound });
  render(
    <>
      <Issues studio={studio} />
      <IssuesLabel studio={studio} />
    </>,
  );
  expect(screen.getByText("Nothing to fix.")).toBeVisible();
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.getByText("0")).not.toHaveClass("ui-chip-danger");
});

it("counts the rows, red with errors", async () => {
  const { studio } = await openStandIn({
    document: {
      ...sound,
      frontend: { ...sound.frontend, orchestrations: {} },
    },
  });
  const { container } = render(<IssuesLabel studio={studio} />);
  expect(screen.getByText("2")).toHaveClass("ui-chip-danger");
  expect(container).toHaveTextContent("Issues 2, 2 errors");
});

it("counts one more for a cleared root, and one less after undo", async () => {
  const user = userEvent.setup();
  const { studio } = await openStandIn({ document: sound });
  render(
    <>
      <Issues studio={studio} />
      <IssuesLabel studio={studio} />
    </>,
  );
  act(() => {
    studio.document.run({
      command: "clear-reference",
      at: { link: button, name: "root" },
    });
  });
  expect(screen.getByRole("listitem")).toHaveTextContent(
    "Button · root is not set",
  );
  expect(screen.getByRole("img", { name: "warning" })).toBeVisible();
  expect(screen.getByText("1")).not.toHaveClass("ui-chip-danger");
  const show = screen.getByRole("button", {
    name: "Show the module: Button · root is not set",
  });
  await user.click(show);
  expect(studio.selection.read().selected).toEqual({
    kind: "module",
    path: `${button}/`,
  });
  expect(show).toHaveFocus();
  // The row that has the focus goes away.
  act(() => studio.document.undo());
  expect(screen.getByText("Nothing to fix.").parentElement).toHaveFocus();
  expect(screen.getByText("0")).toBeVisible();
});

it("leaves the focus where it went before a row goes away", async () => {
  const user = userEvent.setup();
  const { studio } = await openStandIn({ document: sound });
  render(
    <>
      <Issues studio={studio} />
      <input aria-label="Elsewhere" />
    </>,
  );
  act(() => {
    studio.document.run({
      command: "clear-reference",
      at: { link: button, name: "root" },
    });
  });
  await user.click(screen.getByRole("button", { name: /Show the module/ }));
  await user.click(screen.getByRole("textbox"));
  act(() => studio.document.undo());
  expect(screen.getByRole("textbox")).toHaveFocus();
});

it("lets go of the focus after a press beside the list", async () => {
  const user = userEvent.setup();
  const { studio } = await openStandIn({ document: sound });
  render(
    <>
      <p>Beside</p>
      <Issues studio={studio} />
    </>,
  );
  act(() => {
    studio.document.run({
      command: "clear-reference",
      at: { link: button, name: "root" },
    });
  });
  await user.click(screen.getByRole("button", { name: /Show the module/ }));
  await user.click(screen.getByText("Beside"));
  expect(document.body).toHaveFocus();
  act(() => studio.document.undo());
  expect(document.body).toHaveFocus();
});

it("skips a place that cannot be shown", async () => {
  const user = userEvent.setup();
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
                look: {
                  title: "Look",
                  do: [{ block: "wait-for-time", ms: 1 }],
                },
              },
            },
          },
        },
      },
    },
    canOpen: ({ kind }) => kind === "module",
  });
  act(() => {
    studio.document.run({
      command: "clear-reference",
      at: { link: "frontend/children/button", name: "root" },
    });
  });
  const { game, reading } = studio.document.read();
  const at = "frontend/children/own/group/orchestrations/look";
  // A change cannot bring an error, so the test brings its own.
  const broken = {
    ...studio,
    document: {
      ...studio.document,
      read: (() => {
        const state = {
          ...studio.document.read(),
          game,
          reading: {
            ...reading,
            errors: [{ rule: 6, at: `${at}/do/0`, message: "Why." }],
          },
        };
        return () => state;
      })(),
    },
  };
  render(<Issues studio={broken} />);
  await user.click(
    screen.getByRole("button", {
      name: "Show the group: Look · names something it cannot reach",
    }),
  );
  expect(studio.selection.read().selected).toEqual({
    kind: "module",
    path: "frontend/children/own/group",
  });
});

it("has no button where no view shows the place", async () => {
  const { studio } = await openStandIn({
    canOpen: (target) => target.kind === "problems",
  });
  render(<Issues studio={studio} />);
  expect(screen.getByRole("listitem")).toHaveTextContent("draws in code");
  expect(screen.queryByRole("button")).toBeNull();
});

it("goes to the nearest place that can be shown", async () => {
  const user = userEvent.setup();
  const { studio } = await openStandIn({
    document: {
      ...sound,
      frontend: {
        ...sound.frontend,
        orchestrations: {
          ...sound.frontend.orchestrations,
          look: {
            title: "Look",
            do: [{ block: "run", orchestration: "started" }],
          },
        },
      },
      sounds: {
        ...sound.sounds,
        coin: { title: "Coin shower", kind: "effect" },
      },
    },
    canOpen: (target) => target.kind === "sound",
  });
  render(<Issues studio={studio} />);
  await user.click(
    screen.getByRole("button", {
      name: "Show in the bank: Coin shower is not used",
    }),
  );
  expect(studio.selection.read().selected).toEqual({
    kind: "sound",
    sound: "coin",
  });
});

it.each(["game", "group"])(
  "leads from a problem in a block of the %s to that block",
  async (where) => {
    const user = userEvent.setup();
    const owner = where === "game" ? "frontend" : "frontend/children/own/group";
    const at = `${owner}/orchestrations/look`;
    const look = {
      title: "Look",
      do: [{ block: "wait-for-time" as const, ms: 1 }],
    };
    const orchestrations =
      where === "game"
        ? { orchestrations: { look } }
        : {
            children: {
              ...standInGame.frontend.children,
              own: { title: "Own", group: { orchestrations: { look } } },
            },
          };
    const opened = await openStandIn({
      document: {
        ...standInGame,
        frontend: { ...standInGame.frontend, ...orchestrations },
      },
    });
    const state = opened.studio.document.read();
    // A change cannot bring an error, so the test brings its own.
    const broken = {
      ...state,
      reading: {
        ...state.reading,
        errors: [{ rule: 6, at: `${at}/do/0/with/sound`, message: "Why." }],
        warnings: [],
      },
    };
    render(
      <Issues
        studio={{
          ...opened.studio,
          document: { ...opened.studio.document, read: () => broken },
        }}
      />,
    );
    await user.click(
      screen.getByRole("button", {
        name: "Show the action: Look · names something it cannot reach",
      }),
    );
    expect(opened.studio.selection.read().selected).toEqual({
      kind: "block",
      at: `${at}/do/0`,
    });
  },
);
