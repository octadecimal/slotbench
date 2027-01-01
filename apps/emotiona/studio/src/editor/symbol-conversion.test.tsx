import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { StudioHost } from "../studio/host";
import { studioRegistry } from "../studio/production";

it("offers symbol conversion under Free Spins, warns on a repeated symbol and samples stage crossings", async () => {
  const user = userEvent.setup();
  render(<StudioHost registry={studioRegistry} viewer="conversion-unit" />);
  await user.click(screen.getByRole("button", { name: "Start 5×3 Lines" }));
  await user.click(screen.getByRole("button", { name: "Features" }));
  await user.click(screen.getByRole("button", { name: "Enable Free Spins" }));
  const inspector = within(
    screen.getByRole("complementary", { name: "Inspector" }),
  );

  await user.click(
    inspector.getByRole("checkbox", { name: "Convert symbol types" }),
  );
  const chosen = () =>
    [
      "Marker",
      "First symbol",
      "Second symbol",
      "Third symbol",
      "Fourth symbol",
      "Destination",
    ].map(
      (name) =>
        inspector.getByRole<HTMLSelectElement>("combobox", { name }).value,
    );
  const first = chosen();
  expect(new Set(first).size).toBe(6);
  const flow = screen.getByRole("group", { name: "Feature flow" });
  expect(flow).toHaveTextContent("8 spins");
  expect(flow).toHaveTextContent("+2 spins each stage");
  expect(flow).not.toHaveTextContent("Retrigger");
  await user.click(screen.getByRole("tab", { name: "Rules" }));
  const rules = screen.getByRole("list", { name: "Ordered feature rules" });
  expect(rules).toHaveTextContent("Stages");
  expect(rules).not.toHaveTextContent("Retrigger");
  await user.click(screen.getByRole("tab", { name: "Flow" }));
  await user.click(screen.getByText("Details"));
  const details = screen.getByText("Details").closest("details")!;
  expect(details).toHaveTextContent(
    "Starts at 8 on entry and adds +2 for each new stage.",
  );
  expect(details).toHaveTextContent("Stays at 1×");
  expect(details).toHaveTextContent("conversion-progress");
  expect(details).not.toHaveTextContent("retrigger");

  // A repeated symbol is reported; no other field moves.
  const firstField = inspector.getByRole("combobox", { name: "First symbol" });
  await user.selectOptions(firstField, first[5]!);
  expect(chosen()).toEqual([first[0], first[5], ...first.slice(2)]);
  expect(inspector.getByRole("status")).toHaveTextContent(
    "Choose six different symbols.",
  );
  await user.selectOptions(firstField, first[1]!);
  expect(inspector.queryByRole("status")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Test round →" }));
  const replay = screen.getByRole("region", {
    name: "Free Spins sample replay",
  });
  const step = within(replay).getByRole("button", { name: "Step →" });
  await user.click(step);
  await user.click(step);
  expect(replay).toHaveTextContent("New stage added 2 spins");
  expect(replay).toHaveTextContent("3 of 12 markers");
  expect(replay).toHaveTextContent(/\S+ shows as \S+\./u);
  await user.click(step);
  await user.click(step);
  expect(replay).toHaveTextContent("6 of 12 markers");
  expect(replay).toHaveTextContent(/\S+, \S+ show as \S+\./u);
  expect(replay).not.toHaveTextContent("Retrigger");

  await user.click(screen.getByRole("button", { name: "Edit trigger" }));
  await user.click(
    within(screen.getByRole("group", { name: "Feature flow" })).getByRole(
      "button",
      { name: /Entry trigger/u },
    ),
  );
  await user.click(
    inspector.getByRole("checkbox", { name: "Convert symbol types" }),
  );
  expect(screen.getByRole("group", { name: "Feature flow" })).toHaveTextContent(
    "Retrigger +3",
  );
});
