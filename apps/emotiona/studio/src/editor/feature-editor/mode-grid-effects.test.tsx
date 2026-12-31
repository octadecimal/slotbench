import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { LinesDraft } from "../../model/lines-draft";
import { orchardFreeSpins } from "../../model/orchard-free-spins";
import { PerModeGridEffectsCard } from "./mode-grid-effects";

const draft: LinesDraft = {
  ...orchardFreeSpins,
  gridEffects: {
    repeat: "cascade",
    limit: 4,
    cascadeMultipliers: [1, 2, 3, 5],
    refill: orchardFreeSpins.symbols.map(
      ({ id }) => [id, 1] as [string, number],
    ),
    actions: [],
  },
};

function Harness() {
  const [value, setValue] = useState(draft);
  return (
    <PerModeGridEffectsCard
      value={value}
      freeSpins={value.freeSpins}
      holdSpin={undefined}
      symbols={value.symbols}
      edit={(_label, change) => {
        setValue((current) => change(current) as LinesDraft);
      }}
    />
  );
}

describe("PerModeGridEffectsCard with cascade multipliers", () => {
  it("summarizes only what Free Spins inherits, through override and revert", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const press = (name: string) =>
      user.click(screen.getByRole("button", { name }));
    const inherited = () =>
      screen.getByText(/Inherits Base game Grid effects/).textContent;

    expect(screen.getByLabelText("Winning grid 4 multiplier")).toHaveValue(5);
    await press("Free Spins");
    expect(inherited()).toContain("Cascade · up to 4");
    expect(inherited()).not.toContain("×");

    await press("Override in Free Spins");
    expect(
      screen.queryByRole("checkbox", { name: "Pay more with each cascade" }),
    ).toBeNull();
    await press("Inherit from Base");
    expect(inherited()).not.toContain("×");

    await press("Base game");
    expect(screen.getByLabelText("Winning grid 4 multiplier")).toHaveValue(5);
  });
});
