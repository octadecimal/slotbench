import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStudioDraft } from "../model/draft";
import {
  decodeLinesDraft,
  draftDimensions,
  linesAuthoringJson,
  resizeDraftDimensions,
} from "../model/lines-draft";
import * as scenarioClient from "./lines-scenario-client";
import { orchardLines } from "../model/lines-starter";
import { prismClusters } from "../model/showcase-starters";
import { orchardFreeSpins } from "../model/orchard-free-spins";
import { studioRegistry } from "../studio/production";
import { StudioHost } from "../studio/host";
import { StudioShell } from "../studio/shell";
import { winRulesBuffer } from "./win-rules-editor";

async function renderWinRules(initial = decodeLinesDraft(orchardLines)) {
  vi.spyOn(scenarioClient, "evaluateScenario").mockResolvedValue({
    total: 0n,
    trace: [],
    candidates: undefined,
  });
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
  await user.click(screen.getByRole("button", { name: "Win rules" }));
  await screen.findByRole("region", { name: "Painted scenario" });
  return { user, draft };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WinRulesEditor Grid Dimensions and buffer synchronization", () => {
  it("resizes via presets and steppers as single undoable edits and omits full layout", async () => {
    const { user, draft } = await renderWinRules();
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    const panel = screen.getByRole("region", { name: "Grid dimensions" });

    expect(within(panel).getByText("15 / 64 cells")).toBeVisible();
    expect(within(panel).getByRole("button", { name: "5×3" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(within(panel).getByRole("button", { name: "6×4" }));
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 6,
      rows: 4,
    });
    expect(draft.revision.get().value.strips).toHaveLength(6);
    expect(draft.revision.get().value.winRules?.layout).toBeUndefined();
    expect(within(panel).getByText("24 / 64 cells")).toBeVisible();
    expect(linesAuthoringJson(draft.revision.get().value)).toContain(
      '"evaluatorVersion":8',
    );
    expect(linesAuthoringJson(draft.revision.get().value)).not.toContain(
      '"layout"',
    );

    await user.click(
      within(panel).getByRole("button", { name: "Increase reels" }),
    );
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 7,
      rows: 4,
    });
    expect(within(panel).getByText("28 / 64 cells")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 6,
      rows: 4,
    });

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 5,
      rows: 3,
    });
    expect(draft.revision.get().value.dimensions).toBeUndefined();

    await user.click(screen.getByRole("button", { name: "Redo" }));
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 6,
      rows: 4,
    });
  });

  it("disables Grid Dimensions while winRulesBuffer has uncommitted edits and resets buffer on Undo/Redo", async () => {
    const { user, draft } = await renderWinRules();
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    const panel = screen.getByRole("region", { name: "Grid dimensions" });

    // Commit a non-default resize first so Undo has a previous revision.
    await user.click(within(panel).getByRole("button", { name: "5×4" }));
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 5,
      rows: 4,
    });

    await user.selectOptions(
      screen.getByLabelText("Award resolution"),
      "highest",
    );

    expect(
      within(panel).getByText(
        "Apply or cancel pending win rule changes before resizing.",
      ),
    ).toBeVisible();
    expect(within(panel).getByRole("button", { name: "6×4" })).toBeDisabled();
    expect(
      within(panel).getByRole("button", { name: "Increase reels" }),
    ).toBeDisabled();
    expect(winRulesBuffer(draft).get()).toBeDefined();

    // Undo resets winRulesBuffer cleanly.
    act(() => draft.undo());
    expect(winRulesBuffer(draft).get()).toBeUndefined();
    expect(draft.pending.get()).toBe(false);
    expect(within(panel).getByRole("button", { name: "6×4" })).toBeEnabled();
  });

  it("migrates paylines, reel weights, and patterns atomically on Apply win rules and omits full layout", async () => {
    const initial = decodeLinesDraft({
      ...orchardLines,
      reelWeights: [
        {
          reel: 1,
          rows: [
            {
              symbolId: "diamond",
              weight: 8,
              minSeparation: 0,
              maxStack: 120,
              maxVisible: 3,
            },
          ],
        },
      ],
    });
    const { user, draft } = await renderWinRules(initial);
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    await user.click(
      screen.getByRole("button", { name: "Enable custom layout" }),
    );

    // Applying without changing heights/cells omits full rectangular layout.
    await user.click(screen.getByRole("button", { name: "Apply win rules" }));
    expect(draft.revision.get().value.winRules?.layout).toBeUndefined();

    // Shrinking Reel 2 to 2 rows and masking [2, 2] atomically migrates paylines and maxVisible.
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    await user.click(
      screen.getByRole("button", { name: "Enable custom layout" }),
    );
    await user.selectOptions(screen.getByLabelText("Reel 2 rows"), "2");
    await user.click(
      screen.getByRole("button", { name: "Layout reel 3, row 3" }),
    );
    await user.click(screen.getByRole("button", { name: "Apply win rules" }));

    const next = draft.revision.get().value;
    expect(next.winRules?.layout).toEqual({
      heights: [3, 2, 3, 3, 3],
      inactive: [[2, 2]],
    });
    expect(next.reelWeights?.[0]?.rows[0]?.maxVisible).toBe(2);
    expect(next.lines.every((line) => (line.rows[1] ?? 0) < 2)).toBe(true);
    expect(next.lines.every((line) => line.rows[2] !== 2)).toBe(true);
  });

  it("allows ways/pattern/cluster without custom layout on non-5×3 and hides Restore classic line wins", async () => {
    const { user, draft } = await renderWinRules();
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    const panel = screen.getByRole("region", { name: "Grid dimensions" });

    await user.click(within(panel).getByRole("button", { name: "6×4" }));
    await user.click(
      within(screen.getByRole("group", { name: "Win rules" })).getByRole(
        "button",
        { name: /Line wins/u },
      ),
    );

    const matchType = screen.getByLabelText("Match type");
    expect(
      within(matchType).getByRole("option", { name: "Consecutive reel ways" }),
    ).toBeInTheDocument();
    expect(
      within(matchType).getByRole("option", { name: "Custom patterns" }),
    ).toBeInTheDocument();
    expect(
      within(matchType).getByRole("option", { name: "Connected clusters" }),
    ).toBeInTheDocument();

    await user.click(screen.getByText("Advanced"));
    await user.selectOptions(matchType, "pattern");
    expect(screen.getByRole("group", { name: "Edit pattern 1" })).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Pattern 1 reel 1, row 1" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Pattern 1 reel 2, row 2" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Pattern 1 reel 6, row 4" }),
    );
    await user.click(screen.getByRole("button", { name: "Apply win rules" }));

    expect(draft.revision.get().value.winRules?.rules[0]?.kind).toBe("pattern");
    expect(draft.revision.get().value.winRules?.layout).toBeUndefined();
    expect(
      screen.queryByRole("button", { name: "Restore classic line wins" }),
    ).toBeNull();
  });

  it("surfaces resize errors inline without mutating the draft", async () => {
    // A 3× grid multiplier with product stacking fits on 5×3 (15 cells) but overflows u64 on 7×7 (49 cells).
    const initial = decodeLinesDraft({
      ...orchardLines,
      winRules: {
        between: "sum",
        stack: "product",
        wilds: [],
        multipliers: [{ symbolId: "diamond", factor: 3, scope: "grid" }],
        rules: [
          {
            id: "rule-1",
            kind: "line",
            direction: "left-to-right",
            minimum: 3,
            priority: 0,
            exclusive: false,
            overlap: true,
            within: "highest-per-path",
            symbols: [],
            awards: [],
          },
        ],
      },
    });
    const { user, draft } = await renderWinRules(initial);
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    const panel = screen.getByRole("region", { name: "Grid dimensions" });
    const revBefore = draft.revision.get().id;

    await user.click(within(panel).getByRole("button", { name: "7×7" }));
    expect(within(panel).getByRole("alert")).toHaveTextContent(/payout limit/i);
    expect(draft.revision.get().id).toBe(revBefore);
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 5,
      rows: 3,
    });
  });

  it("shows a game-wide read-only notice for Grid Dimensions in child modes", async () => {
    const initial = decodeLinesDraft(orchardFreeSpins);
    const { draft, user } = await renderWinRules(initial);

    act(() => {
      draft.setMode("free-spins");
    });
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    const panel = screen.getByRole("region", { name: "Grid dimensions" });
    expect(
      within(panel).getByText(
        /Grid dimensions and active layout are game-wide/i,
      ),
    ).toBeVisible();
    expect(within(panel).getByRole("button", { name: "6×4" })).toBeDisabled();
    expect(
      within(panel).getByRole("button", { name: "Increase reels" }),
    ).toBeDisabled();
  });

  it("updates the active-cell badge immediately when clearing custom layout in pending winRulesBuffer", async () => {
    const staggered = resizeDraftDimensions(
      decodeLinesDraft(orchardLines),
      { reels: 6, rows: 5 },
      { heights: [3, 4, 5, 5, 4, 3], inactive: [[2, 2]] },
    );
    const { user } = await renderWinRules(staggered);
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    const panel = screen.getByRole("region", { name: "Grid dimensions" });

    expect(
      within(panel).getByText("23 / 64 cells · custom layout"),
    ).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: "Use full 6×5 layout" }),
    );

    // Badge updates immediately before Apply win rules is clicked.
    expect(within(panel).getByText("30 / 64 cells")).toBeVisible();
    expect(within(panel).queryByText(/custom layout/i)).toBeNull();

    // Discarding pending edits restores committed badge.
    await user.click(
      screen.getByRole("button", { name: "Discard rule edits" }),
    );
    expect(
      within(panel).getByText("23 / 64 cells · custom layout"),
    ).toBeVisible();
  });

  it("allows clearing the Reels input with Backspace and typing 6 without clamping 56 to 8", async () => {
    const { user, draft } = await renderWinRules();
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    const panel = screen.getByRole("region", { name: "Grid dimensions" });
    const reelsInput = within(panel).getByLabelText("Reels");

    expect(reelsInput).toHaveValue(5);
    await user.click(reelsInput);
    await user.keyboard("{Backspace}");
    expect(reelsInput).toHaveValue(null);
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 5,
      rows: 3,
    });

    await user.keyboard("6");
    expect(reelsInput).toHaveValue(6);
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 6,
      rows: 3,
    });

    // Clearing and blurring restores current dimension value without mutating.
    await user.keyboard("{Backspace}");
    expect(reelsInput).toHaveValue(null);
    await user.tab();
    expect(reelsInput).toHaveValue(6);

    // Out-of-range input commits clamped to 8 on Enter.
    await user.click(reelsInput);
    await user.keyboard("{Backspace}99{Enter}");
    expect(reelsInput).toHaveValue(8);
    expect(draftDimensions(draft.revision.get().value)).toEqual({
      reels: 8,
      rows: 3,
    });
  });
});

describe("Win rules review regressions", () => {
  async function openRubyRule() {
    const fixture = await renderWinRules(decodeLinesDraft(prismClusters));
    await fixture.user.click(
      within(screen.getByRole("group", { name: "Win rules" })).getByRole(
        "button",
        { name: /Ruby Shard cluster/u },
      ),
    );
    return fixture;
  }

  it.each([false, true])(
    "commits a corrected award once and retains other changes only if present (%s)",
    async (hasOtherSettings) => {
      const { user, draft } = await openRubyRule();
      if (hasOtherSettings)
        await user.selectOptions(
          screen.getByLabelText("Award resolution"),
          "highest",
        );
      const changeAward = async (amount: string) => {
        const field = screen.getByLabelText(/^Award × \(4 hits\)/u);
        await user.clear(field);
        await user.type(field, amount);
        await user.tab();
      };
      await changeAward("0");
      expect(draft.revision.get().id).toBe(0);
      expect(draft.pending.get()).toBe(true);
      await changeAward("2");
      const ruby = draft.revision
        .get()
        .value.winRules?.rules.find(({ id }) => id === "cluster-ruby");
      expect(ruby?.awards.find(({ count }) => count === 4)?.amount).toBe(
        "2000000",
      );
      expect(draft.history.get().labels).toEqual([
        "Opened draft",
        "Update grid award",
      ]);
      expect(draft.pending.get()).toBe(hasOtherSettings);
      if (hasOtherSettings) {
        expect(screen.getByLabelText("Award resolution")).toHaveValue(
          "highest",
        );
        expect(draft.revision.get().value.winRules?.between).toBe("sum");
        await user.click(
          screen.getByRole("button", { name: "Discard rule edits" }),
        );
      }
      const undo = screen.getByRole("button", { name: "Undo" });
      expect(undo).toBeEnabled();
      await user.click(undo);
      expect(screen.getByLabelText(/^Award × \(4 hits\)/u)).toHaveValue("0.5");
    },
  );

  it("keeps an intermediate award count and focuses its field on Apply from another rule", async () => {
    const { user, draft } = await renderWinRules();
    await user.click(screen.getByRole("button", { name: "Add rule" }));
    const count = screen.getByRole("spinbutton", { name: /Award count/u });
    await user.clear(count);
    await user.type(count, "0");
    await user.tab();
    await user.click(
      within(screen.getByRole("group", { name: "Win rules" })).getByRole(
        "button",
        { name: /Line wins/u },
      ),
    );
    await user.click(screen.getByRole("button", { name: "Apply win rules" }));
    const invalid = await screen.findByRole("spinbutton", {
      name: /Award count/u,
    });
    await waitFor(() => expect(invalid).toHaveFocus());
    expect(invalid).toHaveAttribute("aria-invalid", "true");
    expect(draft.revision.get().id).toBe(0);
    await user.clear(invalid);
    await user.type(invalid, "10");
    expect(invalid).toHaveValue(10);
  });

  it("explains crossing the minimum and removing the final award", async () => {
    const { user, draft } = await openRubyRule();
    await user.selectOptions(screen.getByLabelText("Minimum matches"), "5");
    expect(screen.getByText(/Award counts must be at least 5/u)).toBeVisible();
    expect(draft.revision.get().id).toBe(0);
    await user.click(
      screen.getByRole("button", { name: "Discard rule edits" }),
    );
    await user.click(screen.getByRole("button", { name: "Add rule" }));
    await user.click(screen.getByRole("button", { name: /^Remove award$/u }));
    expect(screen.getByText("Add at least one grid award.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Apply win rules" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Add grid award" }),
      ).toHaveFocus(),
    );
    expect(draft.revision.get().id).toBe(0);
  });

  it("reports duplicate counts and retains invalid input on a committed rule", async () => {
    const { user, draft } = await openRubyRule();
    const count = screen.getAllByRole("spinbutton", {
      name: /Award count/u,
    })[0]!;
    await user.clear(count);
    expect(count).toHaveValue(null);
    await user.type(count, "10");
    await user.tab();
    expect(count).toHaveValue(10);
    expect(count).toHaveAttribute("aria-invalid", "true");
    expect(draft.revision.get().id).toBe(0);
    expect(
      screen.getAllByText("Use each award count once.").length,
    ).toBeGreaterThan(0);
  });

  it("reveals the offending multiplier and symbol from another pane", async () => {
    const { user, draft } = await renderWinRules();
    await user.click(screen.getByRole("button", { name: /Symbol behavior/u }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Symbol" }),
      "lemon",
    );
    await user.click(
      screen.getByRole("checkbox", { name: "Award multiplier" }),
    );
    const multiplier = screen.getByRole("spinbutton", { name: /Multiplier/u });
    await user.clear(multiplier);
    await user.type(multiplier, "19");
    await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
    await user.click(screen.getByRole("button", { name: "Apply win rules" }));
    const invalid = await screen.findByRole("spinbutton", {
      name: /Multiplier/u,
    });
    await waitFor(() => expect(invalid).toHaveFocus());
    expect(invalid).toHaveValue(19);
    expect(screen.getByRole("combobox", { name: "Symbol" })).toHaveValue(
      "lemon",
    );
    expect(draft.revision.get().id).toBe(0);
  });

  it.each(["targets", "game"] as const)(
    "guards grid and classic restoration during another %s edit",
    async (owner) => {
      const { user, draft } = await renderWinRules();
      await user.click(
        screen.getByRole("button", { name: /Grid and layout/u }),
      );
      await user.click(
        screen.getByRole("button", { name: "Enable custom layout" }),
      );
      await user.click(screen.getByRole("button", { name: "Apply win rules" }));
      const committed = draft.revision.get();
      act(() => draft.setPending(true, owner));
      expect(
        screen.getByRole("button", { name: "Restore classic line wins" }),
      ).toBeDisabled();
      expect(
        screen.getByRole("button", { name: "Enable custom layout" }),
      ).toBeDisabled();
      expect(
        screen.getByText("Finish the other pending edit before resizing."),
      ).toBeVisible();
      expect(
        screen.queryByRole("button", { name: "Apply win rules" }),
      ).not.toBeInTheDocument();
      expect(draft.revision.get()).toBe(committed);
    },
  );
});

it("keeps Advanced closed and marks settings that are not applied", async () => {
  const user = userEvent.setup();
  render(<StudioHost registry={studioRegistry} viewer="win-advanced" />);
  await user.click(screen.getByRole("button", { name: "Start 5×3 Lines" }));
  await user.click(screen.getByRole("button", { name: "Win rules" }));
  const summary = () => {
    const found = screen.getByText("Advanced").closest("summary");
    if (!found) throw new Error("no Advanced summary");
    return found;
  };
  expect(summary().closest("details")).not.toHaveAttribute("open");
  expect(summary()).not.toHaveTextContent("Not applied");
  await user.click(summary());
  await user.click(
    screen.getByRole("checkbox", { name: "Exclusive across rules" }),
  );
  expect(summary()).toHaveTextContent("Not applied");
});

it("authors Pay once per symbol on Ways with exact span awards and rejects invalidating reel resize", async () => {
  const initial = resizeDraftDimensions(decodeLinesDraft(orchardLines), {
    reels: 5,
    rows: 4,
  });
  const { user, draft } = await renderWinRules(initial);
  await user.click(
    within(screen.getByRole("group", { name: "Win rules" })).getByRole(
      "button",
      { name: /Line wins/u },
    ),
  );
  await user.click(screen.getByText("Advanced"));
  await user.selectOptions(screen.getByLabelText("Match type"), "ways");

  const payOnceToggle = screen.getByRole("checkbox", {
    name: "Pay once per symbol",
  });
  expect(payOnceToggle).not.toBeChecked();
  await user.click(payOnceToggle);
  expect(payOnceToggle).toBeChecked();
  // Paying once neither multiplies matches per reel nor substitutes wilds.
  expect(document.body).toHaveTextContent(
    "Sum adds one award for each qualifying symbol.",
  );
  expect(document.body).toHaveTextContent(
    /pays once for its longest run of consecutive reels/u,
  );
  expect(document.body).not.toHaveTextContent(/Multiply counts per reel/u);
  expect(document.body).not.toHaveTextContent(/wild substitutions/u);

  await user.click(screen.getByRole("button", { name: "Apply win rules" }));
  const rule = draft.revision.get().value.winRules?.rules[0];
  expect(rule?.kind).toBe("ways");
  expect(rule?.payOnce).toBe(true);
  expect(rule?.awards.map((a) => a.count)).toEqual([3, 4, 5]);

  // Resizing reels to 4x4 must fail inline because span 5 is in the payOnce award table.
  await user.click(screen.getByRole("button", { name: /Grid and layout/u }));
  const panel = screen.getByRole("region", { name: "Grid dimensions" });
  await user.click(
    within(panel).getByRole("button", { name: "Decrease reels" }),
  );
  expect(within(panel).getByRole("alert")).toHaveTextContent(/invalidates/i);
  expect(draftDimensions(draft.revision.get().value)).toEqual({
    reels: 5,
    rows: 4,
  });
});
