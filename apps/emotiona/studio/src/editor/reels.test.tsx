import dropsDefinition from "../../../../../libs/emotiona/contract/tests/fixtures/symbol-drops-v8.json";
import { previewDefinition } from "../library/imports";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { resolveLines } from "../round-contract/resolution";
import { classicWinRules } from "../round-contract/win-rules";
import { createStudioDraft } from "../model/draft";
import { fitSession } from "../fit/fit-session";
import {
  decodeLinesDraft,
  linesAuthoringJson,
  resizeDraftDimensions,
} from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import { orchardFreeSpins } from "../model/orchard-free-spins";
import { studioRegistry } from "../studio/production";
import { StudioHost } from "../studio/host";
import { StudioShell } from "../studio/shell";

async function renderReelsInShell(initial = decodeLinesDraft(orchardLines)) {
  const user = userEvent.setup();
  const draft = createStudioDraft(initial, decodeLinesDraft, "base");
  const source = studioRegistry.sources[0]!;
  render(
    <StudioShell
      available={["game", "targets", "optimize"]}
      draft={draft}
      registry={studioRegistry}
      source={source}
      modes={studioRegistry.modes(initial)}
      stage="game"
      visible
      onStage={() => undefined}
      exitButton={null}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Reels" }));
  await screen.findByRole("group", { name: "Reel bank" });
  return { user, draft, initial };
}

it("counts the full strip in Composition and updates it after replacing a stop", async () => {
  const { user } = await renderReelsInShell();
  const reel = screen.getByRole("img", { name: /^Reel 1 composition/u });
  expect(reel).toHaveAccessibleName(/Diamond 1 of 10/u);
  await user.click(
    screen.getByRole("button", { name: /^Reel 1, stop 3, Diamond/u }),
  );
  await user.selectOptions(
    screen.getByLabelText("Symbol", { exact: true }),
    "cherry",
  );
  expect(reel).toHaveAccessibleName(/Diamond 0 of 10/u);
});

it("resizes a mixed bank atomically and shows a two-stop strip in all three rows", async () => {
  const { user, draft, initial } = await renderReelsInShell();
  const inspector = screen.getByRole("complementary", { name: "Inspector" });
  await user.click(await within(inspector).findByText("Configure lengths"));
  await user.selectOptions(
    within(inspector).getByLabelText("Resize scope"),
    "all",
  );
  const lengths = [6, 72, 100, 48, 120];
  for (const [reel, length] of lengths.entries()) {
    fireEvent.change(
      within(inspector).getByLabelText(`Reel ${reel + 1} length`),
      {
        target: { value: String(length) },
      },
    );
  }
  await user.click(
    within(inspector).getByRole("button", { name: "Apply lengths" }),
  );
  expect(
    draft.revision.get().value.strips.map((strip) => strip.length),
  ).toEqual(lengths);
  expect(draft.history.get().position).toBe(1);
  expect(screen.getByText("5 reels · mixed lengths · cyclic")).toBeVisible();
  expect(draft.revision.get().value.strips[0]).toEqual(
    initial.strips[0]?.slice(0, 6),
  );
  await user.selectOptions(
    within(inspector).getByLabelText("Resize scope"),
    "one",
  );
  fireEvent.change(within(inspector).getByLabelText("Reel 1 length"), {
    target: { value: "2" },
  });
  await user.click(
    within(inspector).getByRole("button", { name: "Apply lengths" }),
  );
  const bank = within(screen.getByRole("group", { name: "Reel bank" }));
  expect(
    bank.getByRole("button", { name: /Reel 1, stop 1, Cherry, visible top/ }),
  ).toBeVisible();
  expect(
    bank.getByRole("button", { name: /Reel 1, stop 2, Bell, visible middle/ }),
  ).toBeVisible();
  expect(
    bank.getByRole("button", {
      name: /Reel 1, stop 1, Cherry, visible bottom/,
    }),
  ).toBeVisible();
});

it("scrubs across the seam without changing the draft, then swaps and undoes one revision", async () => {
  const { user, draft } = await renderReelsInShell();
  const hash = async () =>
    (await resolveLines(linesAuthoringJson(draft.revision.get().value)))
      .mathHash;
  const originalHash = await hash();
  draft.recordEstimate(draft.revision.get());

  const board = screen.getByRole("group", { name: "Reel bank" });
  const slider = screen.getByRole("slider", { name: "Center stop" });
  fireEvent.input(slider, { target: { value: "10" } });
  expect(
    await within(board).findByRole("button", {
      name: "Reel 1, stop 1, Cherry, visible bottom, wrap",
    }),
  ).toBeVisible();
  expect(await hash()).toBe(originalHash);
  expect(draft.revision.get().id).toBe(0);
  expect(draft.estimatesStale.get()).toBe(false);
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();

  await user.click(
    within(board).getByRole("button", { name: /^Reel 1, stop 9, Seven/ }),
  );
  await user.click(screen.getByRole("button", { name: "Swap this stop" }));
  await user.click(
    within(board).getByRole("button", { name: /^Reel 1, stop 10, Cherry/ }),
  );
  expect(draft.revision.get().value.strips[0]?.slice(-2)).toEqual([
    "cherry",
    "seven",
  ]);
  expect(await hash()).not.toBe(originalHash);
  expect(draft.history.get().position).toBe(1);
  expect(draft.estimatesStale.get()).toBe(true);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await hash()).toBe(originalHash);
  expect(draft.estimatesStale.get()).toBe(false);
  expect(slider).toHaveValue("10");
});

it("clears applied limits on one reel and restores them on undo", async () => {
  const initial = decodeLinesDraft({
    ...orchardLines,
    lockedStops: [{ reel: 0, stop: 0 }],
    reelConstraints: [{ reel: 0, counts: [{ symbolId: "bell", count: 2 }] }],
    reelWeights: [0, 1].map((reel) => ({
      reel,
      rows: [
        {
          symbolId: "diamond",
          weight: 7,
          minSeparation: 1,
          maxStack: 1,
          maxVisible: 2,
        },
      ],
    })),
  });
  const { user, draft } = await renderReelsInShell(initial);
  const inspector = screen.getByRole("complementary", { name: "Inspector" });
  await user.click(within(inspector).getByText("Weights and arrangement"));
  const clear = within(inspector).getByRole("button", {
    name: "Clear arrangement limits",
  });
  const addAdjacentDiamond = (current: typeof initial) => ({
    ...current,
    strips: current.strips.map((strip, reel) =>
      reel === 0
        ? strip.map((id, stop) => (stop === 3 ? "diamond" : id))
        : strip,
    ),
  });
  expect(() => decodeLinesDraft(addAdjacentDiamond(initial))).toThrow(
    /violates an applied cyclic/,
  );
  await user.click(clear);
  const cleared = draft.revision.get().value;
  expect(cleared.strips).toEqual(initial.strips);
  expect(cleared.lockedStops).toEqual(initial.lockedStops);
  expect(cleared.reelConstraints).toEqual(initial.reelConstraints);
  expect(cleared.cellWeights).toEqual(initial.cellWeights);
  expect(cleared.reelWeights?.[1]).toEqual(initial.reelWeights?.[1]);
  expect(within(inspector).getByLabelText("Diamond weight")).toHaveValue(7);
  expect(() => decodeLinesDraft(addAdjacentDiamond(cleared))).not.toThrow();
  act(() => draft.undo());
  expect(draft.revision.get().value).toEqual(initial);
  expect(
    within(inspector).getByRole("button", { name: "Clear arrangement limits" }),
  ).toBeVisible();
});

it("portals the reel inspector on header selection, toggles scroll modes, and rebuilds a strip", async () => {
  const { user, draft, initial } = await renderReelsInShell();
  const bank = within(screen.getByRole("group", { name: "Reel bank" }));
  const inspector = within(
    screen.getByRole("complementary", { name: "Inspector" }),
  );

  // Header shows One reel / Move together without Draw source clutter.
  expect(screen.getByRole("radio", { name: "Move together" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  expect(screen.getByRole("radio", { name: "One reel" })).toHaveAttribute(
    "aria-checked",
    "false",
  );

  // Selecting Reel 3 marks the header and updates the portaled inspector.
  await user.click(bank.getByRole("button", { name: "Reel 3, 10 stops" }));
  expect(inspector.getByRole("heading", { name: /^Reel 3$/ })).toBeVisible();
  expect(
    bank.getByRole("button", { name: "Reel 3, 10 stops" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    bank.getByRole("button", { name: "Reel 1, 10 stops" }),
  ).toHaveAttribute("aria-pressed", "false");

  // One reel shifts only the active reel.
  await user.click(screen.getByRole("radio", { name: "One reel" }));
  await user.click(screen.getByRole("button", { name: "Next center stop" }));
  expect(screen.getByText(/Reel 3 · stop 3 of 10 at centre/)).toBeVisible();
  expect(
    bank.getByRole("button", { name: /^Reel 1, stop 2,.*visible middle/ }),
  ).toBeVisible();

  // Strip length + Rebuild this reel updates only Reel 3 and undoes cleanly.
  const lengthInput = inspector.getByLabelText("Strip length");
  expect(lengthInput).toHaveValue(10);
  await user.clear(lengthInput);
  await user.type(lengthInput, "6");
  await user.click(
    inspector.getByRole("button", { name: "Rebuild this reel" }),
  );
  expect(draft.revision.get().value.strips[2]?.length).toBe(6);
  expect(draft.revision.get().value.strips[0]).toEqual(initial.strips[0]);
  expect(inspector.getByText("Rebuilt reel 3 from weights.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(draft.revision.get().value.strips[2]?.length).toBe(10);

  // Relocated Draw source disclosure switches to independent cells and back.
  await user.click(inspector.getByText("Draw source"));
  await user.selectOptions(
    inspector.getByLabelText("Draw source"),
    "independent",
  );
  expect(draft.revision.get().value.source).toBe("independent");
  expect(screen.queryByRole("group", { name: "Reel bank" })).toBeNull();
  await user.selectOptions(inspector.getByLabelText("Draw source"), "cyclic");
  expect(draft.revision.get().value.source).toBe("cyclic");
});

it.each([false, true])(
  "blocks Independent cells with reel shift enabled (zero weights: %s)",
  async (zeroWeights) => {
    const base = decodeLinesDraft(orchardLines);
    const cyclic = zeroWeights
      ? {
          ...base,
          cellWeights: base.symbols.map(({ id }): [string, number] => [id, 0]),
        }
      : base;
    const initial = decodeLinesDraft({
      ...cyclic,
      winRules: classicWinRules,
      gridEffects: {
        repeat: "none",
        limit: 0,
        actions: [],
        reelShift: { marker: "cherry", reels: [1] },
      },
    });
    const { user, draft } = await renderReelsInShell(initial);
    const inspector = within(
      screen.getByRole("complementary", { name: "Inspector" }),
    );
    await user.click(inspector.getByText("Draw source"));
    const source = inspector.getByLabelText("Draw source");
    expect(source).toHaveAccessibleDescription(
      "Reel shift requires cyclic reel strips. Turn off Reel shift to use independent cells.",
    );
    expect(
      within(source).getByRole("option", { name: "Independent cells" }),
    ).toBeDisabled();
    expect(() =>
      fireEvent.change(source, { target: { value: "independent" } }),
    ).not.toThrow();
    expect(source).toHaveValue("cyclic");
    expect(draft.history.get().position).toBe(0);
    expect(
      screen.queryByRole("button", { name: "Apply weights and switch source" }),
    ).toBeNull();

    act(() => draft.edit("Disable reel shift", () => cyclic));
    expect(source).not.toHaveAccessibleDescription();
    await user.selectOptions(source, "independent");
    if (zeroWeights) {
      expect(
        screen.getByRole("button", { name: "Apply weights and switch source" }),
      ).toBeVisible();
    } else {
      expect(draft.revision.get().value.source).toBe("independent");
    }
  },
);

it("lists the stops that can enter next with symbol drops", async () => {
  const initial = previewDefinition(JSON.stringify(dropsDefinition));
  await renderReelsInShell(initial);
  expect(
    screen.getByText(/^Reel 1 can refill from above: stop/u),
  ).toHaveTextContent(/stop 6 · P, then stop 5 · B, then stop 4 · A/u);
  const inspector = within(
    screen.getByRole("complementary", { name: "Inspector" }),
  );
  fireEvent.click(inspector.getByText("Draw source"));
  expect(inspector.getByLabelText("Draw source")).toHaveAccessibleDescription(
    "Symbol drops requires cyclic reel strips. Turn off Symbol drops to use independent cells.",
  );
});

it("enables Fit this reel and Fit arrangement on Free Spins with CappedContinuation and pre-selects genetic scopes", async () => {
  const user = userEvent.setup();
  const realGame = decodeLinesDraft({
    ...orchardFreeSpins,
    maximumReturnPolicy: { version: 1, kind: "capped-continuation" },
  });
  const draft = createStudioDraft(realGame, decodeLinesDraft, "base");
  const onStage = vi.fn();
  render(
    <StudioShell
      available={["game", "targets", "optimize"]}
      draft={draft}
      registry={studioRegistry}
      source={studioRegistry.sources[0]!}
      modes={studioRegistry.modes(realGame)}
      stage="game"
      visible
      onStage={onStage}
      exitButton={null}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Reels" }));
  const bank = within(screen.getByRole("group", { name: "Reel bank" }));
  await user.click(
    bank.getAllByRole("button", { name: /Reel 1, stop 1,/u })[0]!,
  );
  const inspector = within(
    screen.getByRole("complementary", { name: "Inspector" }),
  );
  const fitReelBtn = inspector.getByRole("button", { name: "Fit this reel" });
  const fitArrBtn = inspector.getByRole("button", { name: "Fit arrangement" });
  expect(fitReelBtn).toBeEnabled();
  expect(fitArrBtn).toBeEnabled();

  await user.click(fitReelBtn);
  expect(onStage).toHaveBeenCalledWith("optimize");
  const session = fitSession(draft);
  expect(session.strategy.get()).toBe("genetic");
  expect(session.geneticScope.get()).toMatchObject({
    awards: false,
    reelCounts: true,
    stripArrangement: false,
    reel: 0,
  });

  await user.click(fitArrBtn);
  expect(session.strategy.get()).toBe("genetic");
  expect(session.geneticScope.get()).toMatchObject({
    awards: false,
    reelCounts: false,
    stripArrangement: true,
    reel: 0,
  });
});

it("renders dynamic visible windows, staggered inactive markers, per-reel maxVisible limits, and active-cell independent copy", async () => {
  const staggered = resizeDraftDimensions(
    decodeLinesDraft(orchardLines),
    { reels: 5, rows: 5 },
    { heights: [3, 4, 5, 4, 3], inactive: [] },
  );
  const { user } = await renderReelsInShell(staggered);

  const bank = screen.getByRole("group", { name: "Reel bank" });
  expect(bank.style.getPropertyValue("--grid-reels")).toBe("5");
  expect(bank.style.getPropertyValue("--window-rows")).toBe("5");
  expect(
    within(bank).getByRole("button", {
      name: /Reel 1,.*visible row 4, inactive/u,
    }),
  ).toHaveAttribute("data-inactive", "true");

  const inspector = within(
    screen.getByRole("complementary", { name: "Inspector" }),
  );
  await user.click(inspector.getByText("Weights and arrangement"));
  expect(inspector.getByLabelText("Maximum in 3 visible rows")).toHaveAttribute(
    "max",
    "3",
  );

  // Switching to Reel 3 (height 5) updates maxVisible label and max attribute to 5.
  await user.click(
    within(bank).getByRole("button", { name: /Reel 3, 10 stops/u }),
  );
  expect(inspector.getByLabelText("Maximum in 5 visible rows")).toHaveAttribute(
    "max",
    "5",
  );

  // Independent draw source copy reflects actual active cell count (19), never hardcoded "15 cells".
  await user.click(inspector.getByText("Draw source"));
  await user.selectOptions(
    inspector.getByLabelText("Draw source"),
    "independent",
  );
  expect(
    screen.getByText(
      /Each of the 19 active cells draws separately from the same weights\./u,
    ),
  ).toBeVisible();
});

it("names only missing symbols in Composition and heads the selected symbol", async () => {
  const user = userEvent.setup();
  render(<StudioHost registry={studioRegistry} viewer="reels-composition" />);
  await user.click(screen.getByRole("button", { name: "Start 5×3 Lines" }));
  await user.click(screen.getByRole("button", { name: "Reels" }));
  const composition = screen.getByRole("region", { name: "Composition" });
  expect(composition).not.toHaveTextContent("symbols");
  expect(composition).not.toHaveTextContent("all six");
  expect(screen.getByText("Selected symbol")).toBeVisible();
  expect(screen.queryByText(/enabled paylines/u)).toBeNull();
});
