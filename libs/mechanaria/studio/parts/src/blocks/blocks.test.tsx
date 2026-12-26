import "@testing-library/jest-dom/vitest";
import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { BlockList, BlockRow } from "./blocks.tsx";

it("names a row with its parts apart, and nests lists by branch", async () => {
  const select = vi.fn();
  render(
    <BlockList>
      <BlockRow
        kind="together"
        words={[{ verb: "together" }]}
        onSelect={() => {}}
      >
        <BlockList label="branch 1">
          <BlockRow
            kind="call"
            words={[{ verb: "call" }, { code: "a.b()" }]}
            then="wait for done"
            selected
            onSelect={select}
          />
        </BlockList>
      </BlockRow>
    </BlockList>,
  );
  const row = screen.getByRole("button", {
    name: "call a.b(), wait for done",
  });
  expect(row).toHaveAttribute("aria-current", "true");
  expect(row).toHaveAttribute("title", "call a.b(), wait for done");
  expect(
    within(screen.getByRole("list", { name: "branch 1" })).getByRole("button"),
  ).toBe(row);
  await userEvent.click(row);
  expect(select).toHaveBeenCalledOnce();
});

it("sets a fixed text in a row apart from the names around it", () => {
  render(
    <BlockList>
      <BlockRow
        kind="call"
        words={[{ verb: "call" }, { code: 'audio.play("Line win", 2)' }]}
        onSelect={() => {}}
      />
    </BlockList>,
  );
  expect(screen.getByText('"Line win"')).toHaveClass("ui-block-text");
});
