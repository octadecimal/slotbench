import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { CheckRow, PropertyRow, Section } from "./inspector.tsx";

it("folds the reference rows while leaving the root reachable", async () => {
  const user = userEvent.setup();
  const revert = vi.fn();
  render(
    <Section
      title="Scene references"
      fold="closed"
      beforeFold={{
        content: (
          <PropertyRow label="Root" changed onRevert={revert}>
            <button type="button">Reel area</button>
          </PropertyRow>
        ),
        foldTitle: "5 parts",
      }}
    >
      <button type="button">Cells</button>
    </Section>,
  );
  const fold = screen.getByRole("button", { name: "5 parts", expanded: false });
  expect(screen.queryByRole("button", { name: "Cells" })).toBeNull();
  await user.click(fold);
  expect(screen.getByRole("button", { name: "Cells" })).toBeTruthy();
  await user.click(fold);
  expect(screen.queryByRole("button", { name: "Cells" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Revert Root" }));
  expect(revert).toHaveBeenCalledOnce();
});

it("takes fold state from the caller and shows the note only while folded", async () => {
  const user = userEvent.setup();
  const onOpenChange = vi.fn();
  const section = (open: boolean) => (
    <Section
      title="Parts"
      open={open}
      onOpenChange={onOpenChange}
      foldedNote={<button>Folded note</button>}
    >
      <button>Cells</button>
    </Section>
  );
  const { rerender } = render(section(false));
  await user.click(
    screen.getByRole("button", { name: "Parts", expanded: false }),
  );
  expect(onOpenChange).toHaveBeenCalledWith(true);
  expect(screen.queryByRole("button", { name: "Cells" })).toBeNull();
  expect(screen.getByRole("button", { name: "Folded note" })).toBeTruthy();
  rerender(section(true));
  expect(screen.getByRole("button", { name: "Cells" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Folded note" })).toBeNull();
});

it("places a field error below the controls", () => {
  render(
    <PropertyRow label="Speed" htmlFor="speed" error="Choose a positive speed.">
      <input id="speed" aria-describedby="speed-error" />
    </PropertyRow>,
  );
  expect(
    screen.getByRole("textbox", {
      name: "Speed",
      description: "Choose a positive speed.",
    }),
  ).toBeTruthy();
  expect(
    screen.getByRole("alert").previousElementSibling?.querySelector("input"),
  ).toBe(screen.getByRole("textbox"));
});

it("can leave the mark of a check unread", () => {
  render(
    <>
      <CheckRow status="skipped" title="Read">
        Read.
      </CheckRow>
      <CheckRow status="warning" title="Unread" hideMark>
        Unread.
      </CheckRow>
    </>,
  );
  expect(screen.getByRole("img", { name: "skipped" })).toBeTruthy();
  expect(screen.queryByRole("img", { name: "warning" })).toBeNull();
});
