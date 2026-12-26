import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { Target } from "mechanaria-studio-editing/selection";
import { openStandIn, standInGame } from "mechanaria-studio-editing/stand-in";
import { afterEach, expect, it } from "vitest";
import { Inspector } from "./index.ts";

afterEach(cleanup);

const lamp = { link: "frontend/children/meter", name: "lamp.sound" };
const button = { link: "frontend/children/button", name: "press" };
const document = {
  ...standInGame,
  sounds: {
    ...standInGame.sounds,
    theme: { title: "Theme", kind: "music" },
  },
} as const;

async function show(target: Target) {
  const opened = await openStandIn({ document });
  act(() => opened.studio.selection.select(target));
  const view = render(
    <>
      <p>Beside</p>
      <input aria-label="Elsewhere" />
      <Inspector studio={opened.studio} />
    </>,
  );
  const panel = view.container.querySelector(".studio-inspector-panel");
  const use = (reference: typeof lamp) =>
    act(() => {
      opened.studio.document.run({
        command: "set-reference",
        at: reference,
        target: { sound: "theme" },
      });
    });
  return { ...opened, panel, use };
}

const theme = { kind: "sound", sound: "theme" } as const;
/** Makes a change, and waits for what the page does about it. */
const settle = (change: () => void) =>
  act(() => {
    change();
    return Promise.resolve();
  });
const inButton = () => screen.getByRole("button", { name: /^Button/ });

it("keeps the focus after a button that opens another panel", async () => {
  const user = userEvent.setup();
  const { panel } = await show({
    kind: "module",
    path: "frontend/children/meter//children/lamp/",
  });
  await user.click(screen.getByRole("button", { name: "Meter" }));
  expect(panel).toHaveFocus();
});

it("keeps the focus when the selected sound goes", async () => {
  const { studio, storage, panel, use } = await show(theme);
  use(button);
  inButton().focus();
  storage.file = standInGame;
  await act(() => studio.document.reload());
  expect(
    screen.getByRole("heading", { name: "This sound is gone" }),
  ).toBeVisible();
  expect(panel).toHaveFocus();
});

it("keeps the focus when a change removes the use that has it", async () => {
  const { studio, panel, use } = await show(theme);
  use(button);
  inButton().focus();
  await settle(() => studio.document.undo());
  expect(screen.queryByRole("button")).toBeNull();
  expect(panel).toHaveFocus();
});

it("leaves the focus on a use when an earlier one goes", async () => {
  const { studio, use } = await show(theme);
  use(button);
  use(lamp);
  const later = inButton();
  later.focus();
  await settle(() => studio.document.undo());
  expect(screen.getAllByRole("button")).toEqual([later]);
  expect(later).toHaveFocus();
});

it("takes no focus from outside the panel", async () => {
  const user = userEvent.setup();
  const { studio, use } = await show(theme);
  use(button);
  await user.click(inButton().closest("section")!);
  await user.click(screen.getByRole("textbox"));
  await settle(() => studio.selection.select({ kind: "game" }));
  expect(screen.getByRole("textbox")).toHaveFocus();
});

it("takes no focus after a press beside the panel", async () => {
  const user = userEvent.setup();
  const { studio, use } = await show(theme);
  use(button);
  inButton().focus();
  await user.click(screen.getByText("Beside"));
  await settle(() => studio.document.undo());
  expect(globalThis.document.body).toHaveFocus();
});
