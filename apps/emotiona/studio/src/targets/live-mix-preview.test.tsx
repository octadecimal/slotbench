import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { flushSync } from "react-dom";
import { beforeAll, expect, it } from "vitest";
import { StudioHost } from "../studio/host";
import { studioRegistry } from "../studio/production";
import {
  decodeLinesDraft,
  defaultHoldSpinGridEffects,
  holdSpinModeId,
  linesAuthoringJson,
  type LinesDraft,
} from "../model/lines-draft";
import { orchardFreeSpins } from "../model/orchard-free-spins";
import { orchardLines } from "../model/lines-starter";
import { createStudioDraft } from "../model/draft";
import { fraction } from "../round-contract/allocation-fraction";
import { resolveLinesMath } from "../round-contract/resolution";
import { targetSelection, targetView } from "../model/live-mix-display";
import { defaultAnteBetMode, defaultBuyBonusMode } from "../model/wager-modes";
import type { TargetRequest } from "../model/round-target-intent";
import { LiveMix } from "./live-mix-view";
import { TargetInspector } from "./live-mix-inspector";
import { buildVolatilityMix } from "../model/volatility-profiles";
import { loadOnDemandCode } from "../tour/test-helpers";

beforeAll(loadOnDemandCode, 60_000);

it("opens discovery directly from the unchanged production Targets draft", async () => {
  const user = userEvent.setup();
  render(<StudioHost registry={studioRegistry} viewer="direct-search" />);
  await user.click(screen.getByRole("button", { name: "Quick start" }));
  await user.click(
    screen.getByRole("button", { name: "Continue to Generate" }),
  );
  expect(
    screen.getByRole("complementary", { name: "Search console" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Start search" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
});

it("requires fresh payout-only approval after a round target edit while preserving the search budget", async () => {
  const user = userEvent.setup();
  const initial = decodeLinesDraft(orchardLines);
  const registry = {
    ...studioRegistry,
    sources: studioRegistry.sources.map((source) => ({
      ...source,
      input: () => ({
        ...initial,
        targets: {
          ...initial.targets,
          roundTargets: [
            {
              label: "Entry chance",
              constraints: [
                { metric: "visits", relation: ">=", value: fraction(1n, 150n) },
              ],
            },
            {
              label: "Feature contribution",
              constraints: [
                { metric: "bonus", relation: "=", value: fraction(1n, 4n) },
              ],
            },
          ],
        },
      }),
    })),
  };
  render(<StudioHost registry={registry} viewer="payout-only-approval" />);
  await user.click(screen.getByRole("button", { name: "Quick start" }));
  await user.click(
    screen.getByRole("button", { name: "Continue to Generate" }),
  );
  await user.click(
    screen.getByRole("button", { name: "Preview", pressed: false }),
  );
  await user.click(screen.getByRole("button", { name: "Custom" }));
  const seedLimit = screen.getByRole("spinbutton", { name: "Seed limit" });
  await user.clear(seedLimit);
  await user.type(seedLimit, "600");
  await user.click(
    screen.getByRole("checkbox", { name: "Search payout targets only" }),
  );
  expect(
    screen.getByRole("button", { name: "Start payout-only search" }),
  ).toBeEnabled();

  await user.click(screen.getByRole("button", { name: /^Targets$/u }));
  await user.click(
    screen.getByRole("button", { name: /^Feature contributions$/u }),
  );
  await user.click(screen.getByRole("button", { name: /entry chance/u }));
  await user.click(screen.getByRole("button", { name: /^Remove target$/u }));
  await user.click(
    screen.getByRole("button", { name: "Continue to Generate" }),
  );
  expect(
    screen.getByRole("checkbox", { name: "Search payout targets only" }),
  ).not.toBeChecked();
  expect(
    screen.getByRole("button", { name: "Start payout-only search" }),
  ).toBeDisabled();
  expect(screen.getByRole("spinbutton", { name: "Seed limit" })).toHaveValue(
    600,
  );
});

it("offers feasibility on the production Targets draft without clearing invalid input", async () => {
  const user = userEvent.setup();
  render(
    <StudioHost registry={studioRegistry} viewer="targets-feasibility-test" />,
  );
  await user.click(screen.getByRole("button", { name: "Quick start" }));
  // One chip beside the actions and one under the title; CSS shows one.
  const chips = () =>
    screen.getAllByText("Feasibility not checked", { exact: true });
  expect(chips()).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "2× payout" }));
  const chance = screen.getByRole("textbox", {
    name: "Chance (% of paid rounds)",
  });
  await user.clear(chance);
  await user.paste("8x");
  const check = screen.getByRole("button", { name: "Check feasibility" });
  expect(check).toBeEnabled();
  // A pending edit swaps the actions for Discard, so only the title chip stays.
  expect(chips()).toHaveLength(1);
  await user.tab();
  expect(chance).toHaveValue("8x");
  expect(screen.getByRole("alert")).toHaveTextContent("last valid mix");
});

it("holds invalid Targets text and the last valid mix when Targets is withdrawn", async () => {
  const user = userEvent.setup();
  function host(targetsEnabled: boolean) {
    const registry = targetsEnabled
      ? studioRegistry
      : {
          ...studioRegistry,
          capabilities: new Set(
            [...studioRegistry.capabilities].filter(
              (capability) => capability !== "lines-targets",
            ),
          ),
        };
    return <StudioHost registry={registry} viewer="targets-rollback-test" />;
  }

  const { rerender } = render(host(true));
  await user.click(screen.getByRole("button", { name: "Quick start" }));
  // One chip beside the actions and one under the title; CSS shows one.
  const chips = () =>
    screen.getAllByText("Feasibility not checked", { exact: true });
  expect(chips()).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "2× payout" }));
  const chance = screen.getByRole("textbox", {
    name: "Chance (% of paid rounds)",
  });
  await user.clear(chance);
  await user.type(chance, "8");
  await user.keyboard("{Enter}");
  await user.clear(chance);
  await user.paste("8x");
  expect(screen.getByRole("alert")).toHaveTextContent("last valid mix");
  expect(screen.getByRole("button", { name: "2× payout" })).toHaveTextContent(
    "8%",
  );

  act(() => {
    flushSync(() => {
      rerender(host(false));
    });
  });
  expect(screen.getByRole("heading", { name: "Overview" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: /Targets\s*Unavailable/u }),
  ).toBeDisabled();
  expect(chance).not.toBeVisible();
  expect(chance).toHaveValue("8x");
  await user.click(screen.getByRole("button", { name: "Orchard Lines" }));
  await user.click(screen.getByRole("button", { name: "Studio home" }));
  expect(screen.getByRole("alertdialog")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Cancel" }));

  act(() => {
    flushSync(() => {
      rerender(host(true));
    });
  });
  expect(chance).toBeVisible();
  expect(chance).toHaveValue("8x");
  await user.click(
    screen.getByRole("button", { name: "Restore valid values" }),
  );
  expect(chance).toHaveValue("8");
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(chance).toHaveValue("7");
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
});

it("discards just the invalid Targets text while Targets is unavailable", async () => {
  const user = userEvent.setup();
  const host = (available: boolean) => (
    <StudioHost
      registry={{
        ...studioRegistry,
        capabilities: available
          ? studioRegistry.capabilities
          : new Set(["lines-symbols"]),
      }}
      viewer="targets-discard-test"
    />
  );
  const { rerender } = render(host(true));
  await user.click(screen.getByRole("button", { name: "Start 5×3 Lines" }));
  await user.click(screen.getByRole("button", { name: "Symbols" }));
  await user.click(screen.getByRole("button", { name: "Diamond" }));
  const name = screen.getByRole("textbox", { name: "Name" });
  await user.clear(name);
  await user.type(name, "Sapphire");
  await user.click(
    within(screen.getByRole("complementary", { name: "Inspector" })).getByRole(
      "button",
      { name: "Apply changes" },
    ),
  );
  await user.click(screen.getByRole("button", { name: "Targets" }));
  await user.click(screen.getByRole("button", { name: "2× payout" }));
  const chanceLabel = "Chance (% of paid rounds)";
  const chance = screen.getByRole("textbox", { name: chanceLabel });
  await user.clear(chance);
  // Withdraw the editor with a valid live change and invalid text in the same gesture.
  await user.type(chance, "8x");
  expect(chance).toHaveValue("8x");
  act(() => {
    flushSync(() => {
      rerender(host(false));
    });
  });
  await user.click(
    screen.getByRole("button", { name: "Discard unapplied Targets input" }),
  );
  expect(screen.getByRole("button", { name: "Sapphire" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();

  act(() => {
    flushSync(() => {
      rerender(host(true));
    });
  });
  await user.click(screen.getByRole("button", { name: "Targets" }));
  expect(screen.getByRole("textbox", { name: chanceLabel })).toHaveValue("8");
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByRole("textbox", { name: chanceLabel })).toHaveValue("7");
  await user.click(screen.getByRole("button", { name: "Game" }));
  expect(screen.getByRole("button", { name: "Sapphire" })).toBeVisible();
});

it("restores a zero-chance range using its known RTP points and highlights seed edits", async () => {
  const user = userEvent.setup();
  render(<StudioHost registry={studioRegistry} viewer="targets-zero-test" />);
  await user.click(screen.getByRole("button", { name: "Quick start" }));
  const range = screen.getByRole("button", { name: "1× to <5×" });
  await user.click(range);
  const chance = screen.getByRole("textbox", {
    name: "Chance (% of paid rounds)",
  });
  await user.clear(chance);
  await user.type(chance, "0");
  await user.keyboard("{Enter}");
  expect(range).toHaveAccessibleDescription(/0% chance/u);
  expect(range.querySelector(".studio-payout-average")).toHaveTextContent("—");
  await user.click(screen.getByRole("radio", { name: "RTP share" }));
  const points = screen.getByRole("textbox", { name: "RTP points" });
  await user.clear(points);
  await user.type(points, "34");
  await user.keyboard("{Enter}");
  expect(range).toHaveAccessibleDescription(/17% chance. 34 RTP points/u);
  expect(range.querySelector(".studio-payout-average")).toHaveTextContent("2×");

  const seeds = screen.getByRole("textbox", { name: "Minimum unique seeds" });
  await user.clear(seeds);
  await user.type(seeds, "100");
  await user.keyboard("{Enter}");
  expect(range).toHaveAccessibleDescription(
    /100 minimum seeds.*Changed in this edit/u,
  );
  expect(range.querySelector(".studio-mix-moved")).toHaveTextContent("100");
  expect(
    screen.getByText("1× to <5× minimum seeds").nextElementSibling,
  ).toHaveTextContent("72 → 100");
});

it("keeps locked inspector controls mounted, highlights chance edits, and offers one rebalance undo", async () => {
  const user = userEvent.setup();
  render(
    <StudioHost
      registry={studioRegistry}
      viewer="targets-locked-and-undo-test"
    />,
  );
  await user.click(screen.getByRole("button", { name: "Quick start" }));
  expect(screen.getByText("Whole round, features included")).toBeVisible();
  expect(screen.getByTitle("Balanced · 96% RTP and 35% hits")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo edit" })).toBeNull();

  const exact = screen.getByRole("button", { name: "2× payout" });
  await user.click(exact);
  const chanceToggle = screen.getByRole("radio", { name: "Chance" });
  const rtpToggle = screen.getByRole("radio", { name: "RTP share" });
  const chanceInput = screen.getByRole("textbox", {
    name: "Chance (% of paid rounds)",
  });
  await user.clear(chanceInput);
  await user.type(chanceInput, "8");
  await user.keyboard("{Enter}");

  const movedSpans = exact.querySelectorAll(".studio-mix-moved");
  expect(movedSpans).toHaveLength(1);
  expect(movedSpans[0]).toHaveTextContent("8%");
  expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Undo edit" })).toBeEnabled();

  const lock = screen.getByRole("switch", { name: "Lock chance" });
  await user.click(lock);
  expect(lock).toBeChecked();
  expect(chanceToggle).toBeVisible();
  expect(rtpToggle).toBeVisible();
  expect(chanceToggle).toBeDisabled();
  expect(rtpToggle).toBeDisabled();
  expect(chanceToggle).toBeChecked();
  expect(rtpToggle).not.toBeChecked();
  expect(chanceToggle).toHaveAttribute("tabindex", "-1");
  expect(rtpToggle).toHaveAttribute("tabindex", "-1");
  expect(chanceInput).toBeVisible();
  expect(chanceInput).toBeDisabled();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByRole("switch", { name: "Lock chance" })).not.toBeChecked();
  expect(chanceInput).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(chanceInput).toHaveValue("7");
  expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
});

it("switches to Feature contributions and applies a Free Spins target", async () => {
  const user = userEvent.setup();
  render(
    <StudioHost
      registry={{
        ...studioRegistry,
        sources: studioRegistry.sources.map((source) => ({
          ...source,
          input: () => ({ ...orchardFreeSpins, targets: orchardLines.targets }),
        })),
      }}
      viewer="targets-feature-tab-test"
    />,
  );
  await user.click(screen.getByRole("button", { name: "Quick start" }));
  await user.click(
    screen.getByRole("button", { name: "Feature contributions" }),
  );
  expect(
    screen.getByRole("heading", { name: "Feature contributions", level: 1 }),
  ).toBeVisible();
  const featurePanel = within(
    screen.getByRole("region", { name: "Feature contributions" }),
  );
  const feature = featurePanel.getByRole("button", { name: /^Free Spins/u });
  await user.click(feature);
  const cadence = screen.getByRole("spinbutton", {
    name: "One entry per N rounds",
  });
  const mean = screen.getByRole("spinbutton", {
    name: "Mean feature award ×",
  });
  await user.clear(cadence);
  await user.type(cadence, "100");
  await user.clear(mean);
  await user.type(mean, "20");
  expect(screen.getByText("20 pts")).toBeVisible();
  expect(screen.getByText("76 pts")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Apply feature target" }),
  );
  expect(feature).toHaveTextContent("1 in 100 rounds");
  const updatedMean = screen.getByRole("spinbutton", {
    name: "Mean feature award ×",
  });
  await user.clear(updatedMean);
  await user.type(updatedMean, "10");
  await user.click(
    screen.getByRole("button", { name: "Apply feature target" }),
  );
  const base = featurePanel.getByRole("button", { name: /^Base game/u });
  expect(within(base).getByText("86", { exact: true })).toHaveClass(
    "studio-mix-moved",
  );
  expect(screen.getByText("86%", { selector: "b" })).toHaveClass(
    "studio-mix-moved",
  );
  await user.click(
    screen.getByRole("button", { name: "Clear feature target" }),
  );
  await user.click(screen.getByRole("button", { name: "Payout mix" }));
  expect(
    screen.getByRole("heading", { name: "Planned payout mix" }),
  ).toBeVisible();
});

function showFeatureTargets(initial: LinesDraft) {
  const draft = createStudioDraft(initial, decodeLinesDraft, "base");
  targetView(draft).set("features");
  const props = {
    draft,
    stage: "targets",
    available: ["targets", "game", "generate"],
    inspect: draft.select,
    openStage: () => {},
    shellSections: true,
  } as const;
  render(
    <>
      <LiveMix {...props} />
      <TargetInspector {...props} />
    </>,
  );
  return draft;
}

function featureDraft(roundTargets: readonly TargetRequest[]) {
  return decodeLinesDraft({
    ...orchardFreeSpins,
    targets: { ...orchardLines.targets, roundTargets },
  });
}

it("shows a zero residual when the saved feature target exceeds the whole round", async () => {
  const user = userEvent.setup();
  showFeatureTargets(
    featureDraft([
      {
        label: "Feature target",
        constraints: [
          { metric: "bonus", relation: "=", value: fraction(98n, 100n) },
        ],
      },
    ]),
  );
  expect(
    screen.getByText(/^Free Spins takes 98 of 96 RTP points/u),
  ).toBeVisible();
  const totals = within(screen.getByLabelText("Feature contribution totals"));
  expect(totals.getByText("0.00%")).toBeVisible();
  const share = screen.getByRole("list", { name: "RTP contribution by mode" });
  expect(within(share).getAllByRole("listitem")).toHaveLength(1);
  const row = screen.getByRole("button", { name: /^Base game/u });
  expect(within(row).getByText("0", { exact: true })).toBeVisible();
  await user.click(row);
  expect(screen.getByText("0 pts")).toBeVisible();
});

it("recognizes an entry-only target and clears the contribution selection when inspecting a round target", async () => {
  const user = userEvent.setup();
  showFeatureTargets(
    featureDraft([
      {
        label: "Entry chance",
        constraints: [
          { metric: "visits", relation: "=", value: fraction(26n, 100n) },
        ],
      },
    ]),
  );
  expect(screen.getByText("1 in 3.85", { exact: true })).toBeVisible();
  expect(screen.queryByText("no target yet")).not.toBeInTheDocument();
  await user.click(
    within(
      screen.getByRole("list", { name: "Applied round targets" }),
    ).getByRole("button"),
  );
  expect(
    within(
      screen.getByRole("region", { name: "Feature contributions" }),
    ).queryByRole("button", { pressed: true }),
  ).not.toBeInTheDocument();
});

it("reads scoped round targets from the stored comparisons and scopes", async () => {
  const user = userEvent.setup();
  const pattern = "a".repeat(64);
  const scope = {
    lower: 10_000_000n,
    upper: 10_000_000n,
    composition: "base",
  } as const;
  const relations = [
    ["=", "exactly"],
    [">=", "at least"],
    ["<=", "at most"],
  ] as const;
  showFeatureTargets(
    featureDraft(
      [false, true].flatMap((scopedToPattern) =>
        relations.map(([relation]) => ({
          label: `10× payout · Base wins only · ${scopedToPattern ? "Pattern 1 (aaaaaaaa) · " : ""}Round chance (%) · ${relation} · 5`,
          constraints: [
            {
              metric: "chance",
              relation,
              scope: scopedToPattern ? { ...scope, pattern } : scope,
              value: fraction(1n, 20n),
            },
          ],
        })),
      ),
    ),
  );
  const rows = within(
    screen.getByRole("list", { name: "Applied round targets" }),
  ).getAllByRole("button");
  for (const [index, row] of rows.entries()) {
    const comparison = relations[index % relations.length]?.[1];
    expect(row).toHaveTextContent("10× payout · Base wins only");
    expect(row).toHaveTextContent(`${comparison} 5%`);
    if (index >= relations.length)
      expect(row).toHaveTextContent("Pattern aaaaaaaa");
    await user.click(row);
    expect(
      screen
        .getAllByText(`${comparison} 5%`, { exact: true })
        .some((element) => element.tagName === "DD"),
    ).toBe(true);
  }
});

it("guides users when a restored replay selection has no evidence", () => {
  const draft = showFeatureTargets(featureDraft([]));
  act(() => draft.select({ kind: "round-payout", id: "3000000" }));
  expect(screen.getByText("Replay seeds to inspect a payout.")).toBeVisible();
});

it.each(["buy-bonus", "ante-bet"] as const)(
  "uses the effective features of a %s wager",
  (kind) => {
    const ante = {
      ...defaultAnteBetMode(),
      triggerOverrides: { "free-spins": 2 },
    };
    const buy = defaultBuyBonusMode("free-spins");
    const selected = kind === "buy-bonus" ? buy : ante;
    const draft = decodeLinesDraft({
      ...orchardFreeSpins,
      holdSpin: {
        modeId: holdSpinModeId,
        priority: 50,
        symbolId: "bell",
        entryThreshold: 3,
        initialSpins: 3,
        carryTriggerHolds: true,
        initialMultiplier: 1,
        multiplierIncrement: 0,
      },
      modeOverrides: {
        ...orchardFreeSpins.modeOverrides,
        [holdSpinModeId]: { gridEffects: defaultHoldSpinGridEffects("bell") },
      },
      wagerModes: [ante, buy],
      activeWagerModeId: selected.id,
    });
    const features = resolveLinesMath(linesAuthoringJson(draft)).composed
      ?.features;
    expect(
      features?.find(({ modeId }) => modeId === "free-spins")?.trigger
        .entryThreshold,
    ).toBe(kind === "ante-bet" ? 2 : 3);
    showFeatureTargets(draft);
    const panel = within(
      screen.getByRole("region", { name: "Feature contributions" }),
    );
    if (kind === "buy-bonus") {
      expect(features?.map(({ modeId }) => modeId)).toEqual(["free-spins"]);
      expect(panel.getByRole("button", { name: /^Free Spins/u })).toBeVisible();
      expect(panel.queryByText("Hold & Spin")).not.toBeInTheDocument();
    } else {
      expect(
        panel.getByRole("button", { name: /^All features/u }),
      ).toBeVisible();
      expect(panel.getByText(/^Starts on 2\+/u)).toBeVisible();
    }
  },
);

it("falls back to defaultRange in TargetInspector when selection is stale and renders dynamic slider bounds and copy", async () => {
  const user = userEvent.setup();
  const initial = decodeLinesDraft(orchardLines);
  const draft = createStudioDraft(initial, decodeLinesDraft, "base");
  // Select an exact payout (0.2× in range 0) that does not exist in Low volatility (0.5×, 0.7×)
  draft.select(targetSelection({ range: 0, payout: 200_000n }));

  render(
    <TargetInspector
      draft={draft}
      stage="targets"
      available={["targets", "game", "optimize", "generate"]}
      inspect={(next) => draft.select(next)}
      openStage={() => {}}
    />,
  );
  expect(screen.getByRole("heading", { name: "0.2× payout" })).toBeVisible();
  expect(screen.getByRole("slider", { name: "Adjust chance" })).toHaveAttribute(
    "max",
    "35",
  );
  expect(
    screen.getByText(/Auto-balance keeps 96% RTP and 35% hits\./u),
  ).toBeVisible();

  // Switch draft to Low 92.25% RTP (44% hits) where 0.2× exact is absent
  act(() => {
    draft.edit("Apply Low 92.25%", (value) => ({
      ...value,
      targets: buildVolatilityMix("low", fraction(9225n, 10_000n), {
        cap: value.targets.cap,
      }),
    }));
  });
  // Stale selection falls back cleanly to defaultRange (range 1: "1× to <5×") instead of blanking
  expect(screen.getByRole("heading", { name: "1× to <5×" })).toBeVisible();
  expect(screen.getByRole("slider", { name: "Adjust chance" })).toHaveAttribute(
    "max",
    "44",
  );
  expect(
    screen.getByText(/Auto-balance keeps 92\.25% RTP and 44% hits\./u),
  ).toBeVisible();

  // RTP share slider max rounds fractional RTP up (92.25% -> 93)
  await user.click(screen.getByRole("radio", { name: "RTP share" }));
  expect(
    screen.getByRole("slider", { name: "Adjust RTP share" }),
  ).toHaveAttribute("max", "93");

  // Out-of-bounds range index also falls back cleanly
  act(() => {
    draft.select(targetSelection({ range: 99 }));
  });
  expect(screen.getByRole("heading", { name: "1× to <5×" })).toBeVisible();

  // No-win row reflects the active 44% hit target
  act(() => {
    draft.select(targetSelection({ range: -1 }));
  });
  expect(screen.getByText("Fixed by the 44% hit target.")).toBeVisible();
});

it("formats Targets KPI and payout labels with display preferences while editable inputs stay exact", async () => {
  const { resetPreferences, updatePreferences } =
    await import("../preferences/store");
  const user = userEvent.setup();
  window.localStorage.clear();
  resetPreferences();
  try {
    render(
      <StudioHost
        registry={studioRegistry}
        viewer="targets-display-preferences-test"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Quick start" }));
    expect(screen.getByTitle("Balanced · 96% RTP and 35% hits")).toBeVisible();

    act(() => {
      updatePreferences({
        display: { unitMode: "currency", currency: "EUR", precision: "high" },
      });
    });
    expect(
      screen.getByTitle("Balanced · 96.0000% RTP and 35.0000% hits"),
    ).toBeVisible();
    const exact = screen.getByRole("button", { name: "€2.0000 payout" });
    await user.click(exact);
    const chanceInput = screen.getByRole("textbox", {
      name: "Chance (% of paid rounds)",
    });
    expect((chanceInput as HTMLInputElement).value).not.toMatch(/€|0000$/u);

    act(() => {
      resetPreferences();
    });
    expect(screen.getByTitle("Balanced · 96% RTP and 35% hits")).toBeVisible();
    expect(screen.getByRole("button", { name: "2× payout" })).toBeVisible();
  } finally {
    window.localStorage.clear();
    resetPreferences();
  }
});

const shareTarget = (numerator: bigint, denominator = 100n): TargetRequest => ({
  label: "Share",
  constraints: [
    {
      metric: "bonus",
      relation: "=",
      value: fraction(numerator, denominator),
    },
  ],
});
const entryTarget: TargetRequest = {
  label: "Entry chance",
  constraints: [{ metric: "visits", relation: "=", value: fraction(1n, 150n) }],
};
const totals = () =>
  within(screen.getByLabelText("Feature contribution totals"));
const featureRow = () =>
  within(
    screen.getByRole("region", { name: "Feature contributions" }),
  ).getByRole("button", { name: /^(Free Spins|All features|Features)/u });

it("shows an unset feature share as a dash and a share set to zero as zero", async () => {
  const user = userEvent.setup();
  const draft = showFeatureTargets(featureDraft([]));
  expect(totals().getAllByText("no target yet")).toHaveLength(2);
  expect(
    within(featureRow()).getByText("—", { selector: "strong" }),
  ).toBeVisible();
  expect(
    screen.getByText(
      "No Free Spins share target yet, so all 96 points count as base game.",
    ),
  ).toBeVisible();
  // Untouched defaults are only a preview until applied.
  expect(screen.getByText("Preview")).toBeVisible();
  expect(screen.getByText("Not applied")).toBeVisible();
  expect(screen.getByText("25 pts")).toBeVisible();
  const mean = screen.getByRole("spinbutton", { name: "Mean feature award ×" });
  await user.clear(mean);
  await user.type(mean, "0");
  expect(
    within(featureRow()).getByText("—", { selector: "strong" }),
  ).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Apply feature target" }),
  );
  expect(
    within(featureRow()).getByText("0", { exact: false, selector: "strong" }),
  ).toBeVisible();
  expect(
    screen.getByText(
      "Free Spins is set to 0 points, so the base game takes all 96.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Applied target")).toBeVisible();
  expect(screen.queryByText("Not applied")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Apply feature target" }),
  ).toBeDisabled();
  // Unset and zero have the same points, so the summary still has to show.
  const changes = screen.getByText(
    "Rebalanced by your last edit",
  ).parentElement;
  expect(changes).toHaveTextContent("Free Spins— → 0%");
  act(() => draft.undo());
  expect(
    within(featureRow()).getByText("—", { selector: "strong" }),
  ).toBeVisible();
  expect(
    screen.getByRole("spinbutton", { name: "Mean feature award ×" }),
  ).toHaveValue(37.5);
});

it("applies 25 points as 71 base and 25 feature, undone in one step", async () => {
  const user = userEvent.setup();
  const draft = showFeatureTargets(featureDraft([]));
  await user.click(
    screen.getByRole("button", { name: "Apply feature target" }),
  );
  const base = screen.getByRole("button", { name: /^Base game/u });
  expect(
    within(base).getByText("71", { exact: false, selector: "strong" }),
  ).toBeVisible();
  expect(
    within(featureRow()).getByText("25", { exact: false, selector: "strong" }),
  ).toBeVisible();
  expect(
    screen.getByText("The base game takes what the feature target leaves."),
  ).toBeVisible();
  act(() => draft.undo());
  expect(
    within(featureRow()).getByText("—", { selector: "strong" }),
  ).toBeVisible();
  expect(draft.history.get().position).toBe(0);
});

it("keeps an entry-only share unset", () => {
  showFeatureTargets(featureDraft([entryTarget]));
  expect(totals().getByText("no share set")).toBeVisible();
  expect(
    within(featureRow()).getByText("—", { selector: "strong" }),
  ).toBeVisible();
  expect(screen.getByText(/^No Free Spins share target yet/u)).toBeVisible();
});

it.each([
  [undefined, /^No feature share target yet, so all 96 points count/u],
  [0n, /^All features are set to 0 points, so the base game takes all 96\.$/u],
  [25n, /^The base game takes what the feature target leaves\.$/u],
])("names all features together in the share line: %s", (points, line) => {
  showFeatureTargets(
    decodeLinesDraft({
      ...orchardFreeSpins,
      holdSpin: {
        modeId: holdSpinModeId,
        priority: 50,
        symbolId: "bell",
        entryThreshold: 3,
        initialSpins: 3,
        carryTriggerHolds: true,
        initialMultiplier: 1,
        multiplierIncrement: 0,
      },
      modeOverrides: {
        ...orchardFreeSpins.modeOverrides,
        [holdSpinModeId]: { gridEffects: defaultHoldSpinGridEffects("bell") },
      },
      targets: {
        ...orchardLines.targets,
        roundTargets: points === undefined ? [] : [shareTarget(points)],
      },
    }),
  );
  expect(screen.getByText(line)).toBeVisible();
});

it.each([
  ["over the limit", [shareTarget(98n)]],
  ["set", [shareTarget(1n, 4n)]],
])("shows the share line only within the limit: %s", (name, requests) => {
  showFeatureTargets(featureDraft(requests));
  expect(
    screen.queryAllByText(/the base game takes|The base game takes what/u),
  ).toHaveLength(name === "set" ? 1 : 0);
});

it.each([
  ["a share", shareTarget(1n, 4n)],
  ["only an entry", entryTarget],
])(
  "keeps the row and Clear for a feature target with %s and no feature",
  (_, request) => {
    showFeatureTargets(
      decodeLinesDraft({
        ...orchardLines,
        targets: { ...orchardLines.targets, roundTargets: [request] },
      }),
    );
    expect(featureRow()).toBeVisible();
    expect(
      screen.getByText(/^This game has no features\. Add a feature/u),
    ).toBeVisible();
    expect(screen.queryByText(/base game takes/u)).toBeNull();
    expect(
      screen.getAllByRole("button", { name: "Clear feature target" })[0],
    ).toBeVisible();
  },
);

it("says an entry target left without its feature only sets entry", () => {
  showFeatureTargets(
    decodeLinesDraft({
      ...orchardLines,
      targets: { ...orchardLines.targets, roundTargets: [entryTarget] },
    }),
  );
  const totals = screen.getByLabelText("Feature contribution totals");
  expect(within(totals).getByText("entry target only")).toBeVisible();
  expect(within(totals).queryByText("no features")).toBeNull();
});

function showMix(initial: LinesDraft) {
  const draft = createStudioDraft<LinesDraft>(
    initial,
    (input) => input as LinesDraft,
    "base",
  );
  const props = {
    draft,
    stage: "targets",
    available: ["targets", "game", "generate"],
    inspect: draft.select,
    openStage: () => {},
    shellSections: true,
  } as const;
  render(
    <>
      <LiveMix {...props} />
      <TargetInspector {...props} />
    </>,
  );
  return draft;
}

it("says hits on every preset and names the lock column", () => {
  showMix(decodeLinesDraft(orchardLines));
  expect(
    screen.getByRole("button", { name: /^Low.*44% hits$/u }),
  ).toBeVisible();
  expect(screen.getByText("hit rate")).toHaveAttribute("aria-hidden", "true");
  expect(screen.getByText("Lock", { exact: true })).toBeVisible();
  expect(screen.getByText("Whole round, features included")).toBeVisible();
  expect(
    screen.queryByText("Ranges at 0% are left out of the bars."),
  ).toBeNull();
});

it("locks a range and an exact payout with one switch that keeps focus", async () => {
  const user = userEvent.setup();
  const draft = showMix(decodeLinesDraft(orchardLines));
  const lock = () => screen.getByRole("switch", { name: "Lock chance" });
  expect(lock()).toHaveAttribute("aria-checked", "false");
  expect(lock()).not.toHaveAttribute("aria-describedby");
  lock().focus();
  await user.keyboard(" ");
  expect(lock()).toHaveAttribute("aria-checked", "true");
  expect(lock()).toHaveFocus();
  expect(lock()).toHaveAccessibleDescription(
    /^Stays at .+% when other ranges change\. Turn off to edit it\.$/u,
  );
  expect(screen.getByRole("slider", { name: "Adjust chance" })).toBeDisabled();
  expect(draft.revision.get().label).toMatch(/^Lock /u);
  await user.keyboard("{Enter}");
  expect(lock()).toHaveAttribute("aria-checked", "false");
  expect(draft.revision.get().label).toMatch(/^Unlock /u);

  await user.click(screen.getByRole("button", { name: "2× payout" }));
  await user.click(lock());
  expect(lock()).toHaveAccessibleDescription(
    "Keeps its share of the range. Turn off to edit it.",
  );
  expect(draft.revision.get().label).toBe("Lock 2× payout");

  await user.click(screen.getByRole("button", { name: "No win" }));
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.getByText(/^Fixed by the .+ hit target\.$/u)).toBeVisible();
});

it("disables the lock switch while the inspector holds an invalid value", async () => {
  const user = userEvent.setup();
  showMix(decodeLinesDraft(orchardLines));
  const chance = screen.getByRole("textbox", {
    name: "Chance (% of paid rounds)",
  });
  await user.clear(chance);
  await user.paste("8x");
  expect(screen.getByRole("switch", { name: "Lock chance" })).toBeDisabled();
});

it("mutes a range at 0% and says it is left out of the bars", async () => {
  const user = userEvent.setup();
  showMix(decodeLinesDraft(orchardLines));
  const chance = screen.getByRole("textbox", {
    name: "Chance (% of paid rounds)",
  });
  await user.clear(chance);
  await user.type(chance, "0{Enter}");
  expect(
    screen.getByText("Ranges at 0% are left out of the bars."),
  ).toBeVisible();
  expect(
    document.querySelectorAll(".studio-payout-row.studio-payout-zero"),
  ).toHaveLength(1);
});

it("leaves the RTP split empty until every range has a known return", () => {
  // Saving rejects such a mix, so it skips decoding to reach the empty state.
  showMix({
    ...decodeLinesDraft(orchardLines),
    targets: {
      cap: 10_000_000n,
      zero: { share: { kind: "locked", value: fraction(65n, 100n) } },
      ranges: [
        {
          lower: 1n,
          upper: 10_000_000n,
          share: { kind: "locked", value: fraction(35n, 100n) },
          exacts: [],
          remainder: { share: { kind: "flexible", value: fraction(1n) } },
        },
      ],
    },
  });
  expect(
    screen.getByText(
      "The RTP split shows once every range has a known return.",
    ),
  ).toBeVisible();
  expect(
    within(
      screen.getByRole("list", { name: "RTP contribution" }),
    ).queryAllByRole("listitem"),
  ).toHaveLength(0);
  expect(screen.getByText(/Mix needs balancing/u)).toBeVisible();
});

it("keeps Avg pay in 1x base multiples when a 100x Buy Bonus is active", () => {
  const base = decodeLinesDraft(orchardFreeSpins);
  const buy = {
    kind: "buy-bonus" as const,
    id: "buy-free-spins",
    label: "Buy Free Spins",
    cost: "100000000",
    enabled: true,
    featureModeId: "free-spins",
    triggerMode: "direct-entry" as const,
  };
  const buyDraft: LinesDraft = {
    ...base,
    wagerModes: [buy],
    activeWagerModeId: buy.id,
  };
  showMix(buyDraft);
  const avgPays = screen.getAllByLabelText(/^Average pay /u);
  expect(avgPays[1]).toHaveTextContent(/0\.[1-9]\d*×/u);
  expect(avgPays[1]).not.toHaveTextContent(/0\.00\d+×/u);
});
