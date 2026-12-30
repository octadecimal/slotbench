import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { createStudioDraft } from "../model/draft";
import { fitSession } from "../fit/fit-session";
import { decodeLinesDraft } from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import { orchardFreeSpins } from "../model/orchard-free-spins";
import type { PlaytestLaunchOptions, Stage } from "../model/registry";
import { fraction } from "../round-contract/allocation-fraction";
import { buildAllocationLedger } from "../model/lines-allocation";
import { mixHitRate } from "../model/live-mix";
import { share, wagerUnits } from "../model/live-mix-starter";
import { LiveMix } from "./live-mix-view";
import {
  buildVolatilityMix,
  detectVolatilityProfile,
} from "../model/volatility-profiles";

function renderLiveMix(
  initialDraft: LinesDraft = decodeLinesDraft(orchardLines),
  overrides?: {
    readonly available?: readonly Stage[];
    readonly openStage?: (stage: Stage) => void;
    readonly openPlaytest?: (options?: PlaytestLaunchOptions) => void;
    readonly shellSections?: boolean;
  },
) {
  const draft = createStudioDraft(initialDraft, decodeLinesDraft, "base");
  const openStage = overrides?.openStage ?? vi.fn<(stage: Stage) => void>();
  const openPlaytest =
    overrides?.openPlaytest ??
    vi.fn<(options?: PlaytestLaunchOptions) => void>();
  const available = overrides?.available ?? [
    "game",
    "targets",
    "optimize",
    "generate",
    "analyze",
    "export",
  ];
  const result = render(
    <div className="studio-preview">
      <LiveMix
        draft={draft}
        stage="targets"
        available={available}
        inspect={(selected) => draft.select(selected)}
        openStage={openStage}
        openPlaytest={openPlaytest}
        shellSections={overrides?.shellSections ?? false}
      />
    </div>,
  );
  return { draft, openStage, openPlaytest, ...result };
}

it("switches Volatility Profiles, preserves active Target RTP, and undoes/redoes in one gesture", async () => {
  const user = userEvent.setup();
  const { draft } = renderLiveMix();

  const profilesGroup = screen.getByRole("group", {
    name: "Volatility profiles",
  });
  const lowBtn = within(profilesGroup).getByRole("button", { name: /^Low/u });
  const mediumBtn = within(profilesGroup).getByRole("button", {
    name: /^Medium/u,
  });
  const highBtn = within(profilesGroup).getByRole("button", { name: /^High/u });
  const extremeBtn = within(profilesGroup).getByRole("button", {
    name: /^Extreme/u,
  });

  // Starter orchardLines matches canonical Medium at 96% RTP
  expect(mediumBtn).toHaveAttribute("aria-pressed", "true");
  expect(lowBtn).toHaveAttribute("aria-pressed", "false");
  expect(
    screen.getByRole("group", { name: "Target RTP presets" }),
  ).toBeVisible();
  expect(
    within(screen.getByRole("group", { name: "Target RTP presets" })).getByRole(
      "button",
      { name: "96%" },
    ),
  ).toHaveAttribute("aria-pressed", "true");

  // Switch Target RTP to 94% first, then switch profile to High -> preserves 94% RTP
  await user.click(
    within(screen.getByRole("group", { name: "Target RTP presets" })).getByRole(
      "button",
      { name: "94%" },
    ),
  );
  expect(draft.history.get().position).toBe(1);
  expect(detectVolatilityProfile(draft.revision.get().value.targets)).toBe(
    "medium",
  );

  await user.click(highBtn);
  expect(draft.history.get().position).toBe(2);
  expect(highBtn).toHaveAttribute("aria-pressed", "true");
  expect(mediumBtn).toHaveAttribute("aria-pressed", "false");
  const ledgerAfterHigh = buildAllocationLedger(
    draft.revision.get().value.targets,
  );
  expect(ledgerAfterHigh.contribution).toEqual(fraction(94n, 100n));
  expect(mixHitRate(ledgerAfterHigh)).toEqual(fraction(25n, 100n));

  // Switch to Extreme -> preserves 94% RTP
  await user.click(extremeBtn);
  expect(extremeBtn).toHaveAttribute("aria-pressed", "true");
  expect(draft.history.get().position).toBe(3);
  expect(
    mixHitRate(buildAllocationLedger(draft.revision.get().value.targets)),
  ).toEqual(fraction(16n, 100n));

  // Single-gesture Undo restores High, Redo restores Extreme
  act(() => {
    draft.undo();
  });
  expect(detectVolatilityProfile(draft.revision.get().value.targets)).toBe(
    "high",
  );
  act(() => {
    draft.redo();
  });
  expect(detectVolatilityProfile(draft.revision.get().value.targets)).toBe(
    "extreme",
  );
});

it("applies custom exact decimal RTP and rescales custom mixes while preserving locks", async () => {
  const user = userEvent.setup();
  const base = decodeLinesDraft(orchardLines);
  // Create a custom mix shape (slightly different 2× exact payout share) so detectVolatilityProfile returns null
  const customTargets = {
    ...base.targets,
    ranges: base.targets.ranges.map((range, index) =>
      index === 1
        ? {
            ...range,
            exacts: range.exacts.map((exact, eIndex) =>
              eIndex === 0
                ? { ...exact, share: share(fraction(6n, 17n)) }
                : eIndex === 1
                  ? { ...exact, share: share(fraction(6n, 17n)) }
                  : exact,
            ),
          }
        : range,
    ),
  };
  const { draft } = renderLiveMix({ ...base, targets: customTargets });
  expect(
    detectVolatilityProfile(draft.revision.get().value.targets),
  ).toBeNull();
  expect(screen.getByText("Custom payout shape")).toBeVisible();

  const customInput = screen.getByRole("textbox", { name: /Custom RTP/u });
  await user.clear(customInput);
  await user.type(customInput, "95.25");
  await user.click(screen.getByRole("button", { name: "Apply RTP" }));

  const ledger = buildAllocationLedger(draft.revision.get().value.targets);
  expect(ledger.contribution).toEqual(fraction(9525n, 10_000n));
  expect(mixHitRate(ledger)).toEqual(fraction(35n, 100n));
  expect(
    detectVolatilityProfile(draft.revision.get().value.targets),
  ).toBeNull();
  expect(draft.history.get().position).toBe(1);
});

it.each([false, true])("rejects Shape edits (%s)", async (shell) => {
  const user = userEvent.setup();
  const base = decodeLinesDraft(orchardLines);

  // 1. Low-cap draft (cap = 5×) makes Extreme (16% hits at 96% RTP -> requires 6×) infeasible
  const lowCapMix = buildVolatilityMix("low", fraction(96n, 100n), {
    cap: 5n * wagerUnits,
  });
  const lowCap = renderLiveMix(
    { ...base, targets: lowCapMix },
    { shellSections: shell },
  );
  const initialRevision = lowCap.draft.revision.get();
  const initialHistory = lowCap.draft.history.get();
  const custom = () => screen.getByRole("dialog", { name: "Custom RTP" });
  const openCustom = () =>
    user.click(screen.getByRole("button", { name: "Custom" }));

  // Out-of-range custom RTP
  if (shell) await openCustom();
  const rtpInput = screen.getByRole("textbox", { name: /Custom RTP/u });
  await user.clear(rtpInput);
  await user.type(rtpInput, "99.5");
  await user.keyboard("{Enter}");
  expect(screen.getByRole("alert")).toHaveTextContent(/92%.*98%/u);
  expect(lowCap.draft.revision.get()).toBe(initialRevision);
  expect(lowCap.draft.history.get()).toEqual(initialHistory);
  if (shell) {
    expect(within(custom()).getByRole("alert")).toBeVisible();
    await user.click(within(custom()).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("alert")).toBeNull();
  }

  // Low-cap infeasibility names minimum required cap (6×)
  await user.click(
    within(
      screen.getByRole("group", { name: "Volatility profiles" }),
    ).getByRole("button", { name: /^Extreme/u }),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(/at least 6×/u);
  expect(lowCap.draft.revision.get()).toBe(initialRevision);
  expect(lowCap.draft.history.get()).toEqual(initialHistory);
  if (shell) {
    await openCustom();
    expect(within(custom()).queryByRole("alert")).toBeNull();
    await user.click(within(custom()).getByRole("button", { name: "Done" }));
  }

  // Stale alert clears when a valid action succeeds
  await user.click(
    within(screen.getByRole("group", { name: "Target RTP presets" })).getByRole(
      "button",
      { name: "94%" },
    ),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(lowCap.draft.revision.get()).not.toBe(initialRevision);
  lowCap.unmount();

  // 2. roundTargets conflict (explicit "=" bonus 95% rejects 92% Target RTP)
  const withRoundTarget = renderLiveMix(
    {
      ...base,
      targets: {
        ...base.targets,
        roundTargets: [
          {
            label: "Bonus floor",
            constraints: [
              { metric: "bonus", relation: "=", value: fraction(95n, 100n) },
            ],
          },
        ],
      },
    },
    { shellSections: shell },
  );
  const rtRev = withRoundTarget.draft.revision.get();
  const rtHistory = withRoundTarget.draft.history.get();
  await user.click(
    within(screen.getByRole("group", { name: "Target RTP presets" })).getByRole(
      "button",
      { name: "92%" },
    ),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(/bonus target/u);
  expect(withRoundTarget.draft.revision.get()).toBe(rtRev);
  expect(withRoundTarget.draft.history.get()).toEqual(rtHistory);
  await user.click(
    within(screen.getByRole("group", { name: "Target RTP presets" })).getByRole(
      "button",
      { name: "98%" },
    ),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(withRoundTarget.draft.revision.get()).not.toBe(rtRev);
  withRoundTarget.unmount();

  // 3. All ranges locked on a custom mix prevents rescaleMixRtp
  const allLockedCustom: LinesDraft = {
    ...base,
    targets: {
      ...base.targets,
      ranges: base.targets.ranges.map((range, index) => ({
        ...range,
        share: share(range.share.value, "locked"),
        exacts:
          index === 1
            ? range.exacts.map((exact, eIndex) =>
                eIndex === 0
                  ? { ...exact, share: share(fraction(6n, 17n)) }
                  : eIndex === 1
                    ? { ...exact, share: share(fraction(6n, 17n)) }
                    : exact,
              )
            : range.exacts,
      })),
    },
  };
  const lockedRender = renderLiveMix(allLockedCustom, {
    shellSections: shell,
  });
  const lockedRev = lockedRender.draft.revision.get();
  const lockedHistory = lockedRender.draft.history.get();
  await user.click(
    within(screen.getByRole("group", { name: "Target RTP presets" })).getByRole(
      "button",
      { name: "94%" },
    ),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(/Locked ranges/u);
  expect(lockedRender.draft.revision.get()).toBe(lockedRev);
  expect(lockedRender.draft.history.get()).toEqual(lockedHistory);
});

it("displays em-dash for theoretical σ on remainder-bearing mixes in both Volatility bar and Synthesis preview", async () => {
  const user = userEvent.setup();
  const base = decodeLinesDraft(orchardLines);
  // Put positive remainder probability in range 1 so mixVolatilitySigma returns null
  const remainderTargets = {
    ...base.targets,
    ranges: base.targets.ranges.map((range, index) =>
      index === 1
        ? {
            ...range,
            exacts: range.exacts.map((exact) => ({
              ...exact,
              share: share(
                fraction(
                  exact.share.value.numerator,
                  exact.share.value.denominator * 2n,
                ),
              ),
            })),
            remainder: { share: share(fraction(1n, 2n)) },
          }
        : range,
    ),
  };
  renderLiveMix({ ...base, targets: remainderTargets });

  expect(screen.getByLabelText("Theoretical volatility sigma —")).toBeVisible();

  await user.click(
    screen.getByRole("button", { name: "Synthesize matching game" }),
  );
  const table = screen.getByRole("table", {
    name: "Synthesis metrics comparison",
  });
  const sigmaRow = within(table)
    .getByRole("rowheader", { name: "Volatility σ" })
    .closest("tr");
  expect(sigmaRow).not.toBeNull();
  const cells = within(sigmaRow!).getAllByRole("cell");
  // Third data cell (index 2) is the Target column
  expect(cells[2]).toHaveTextContent("—");
});

it("disables all volatility, synthesis, apply, and handoff controls with an inspector hint when draft.pending is true", async () => {
  const user = userEvent.setup();
  const { draft, openStage, openPlaytest } = renderLiveMix();

  // Open a synthesis preview first so we verify Apply synthesized game also disables while pending
  await user.click(
    screen.getByRole("button", { name: "Synthesize matching game" }),
  );
  expect(
    screen.getByRole("button", { name: "Apply synthesized game" }),
  ).toBeEnabled();

  act(() => {
    draft.setPending(true, "targets");
  });

  expect(
    within(
      screen.getByRole("group", { name: "Volatility profiles" }),
    ).getByRole("button", { name: /^Low/u }),
  ).toBeDisabled();
  expect(
    within(screen.getByRole("group", { name: "Target RTP presets" })).getByRole(
      "button",
      { name: "94%" },
    ),
  ).toBeDisabled();
  expect(screen.getByRole("textbox", { name: /Custom RTP/u })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Apply RTP" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Synthesize matching game" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Apply synthesized game" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Optimize to target" }),
  ).toBeDisabled();
  expect(screen.getByRole("button", { name: "Playtest game" })).toBeDisabled();
  expect(screen.getByText(/pending inspector edits/u)).toBeVisible();
  expect(openStage).not.toHaveBeenCalled();
  expect(openPlaytest).not.toHaveBeenCalled();
});

it("previews game synthesis without mutating the draft, auto-clears stale preview on revision change, and applies in one undoable step", async () => {
  const user = userEvent.setup();
  const { draft } = renderLiveMix();

  // Switch to High volatility first so synthesis produces clear changes
  await user.click(
    within(
      screen.getByRole("group", { name: "Volatility profiles" }),
    ).getByRole("button", { name: /^High/u }),
  );
  const beforeSynthRevision = draft.revision.get();
  const beforeSynthHistory = draft.history.get().position;

  await user.click(
    screen.getByRole("button", { name: "Synthesize matching game" }),
  );

  // Draft must NOT be mutated while previewing
  expect(draft.revision.get()).toBe(beforeSynthRevision);
  expect(draft.history.get().position).toBe(beforeSynthHistory);

  // Metrics comparison table and expandable parameter diff are visible
  const table = screen.getByRole("table", {
    name: "Synthesis metrics comparison",
  });
  expect(
    within(table).getByRole("rowheader", { name: "Natural RTP" }),
  ).toBeVisible();
  expect(
    within(table).getByRole("rowheader", { name: "Hit rate" }),
  ).toBeVisible();
  expect(
    within(table).getByRole("rowheader", { name: "Volatility σ" }),
  ).toBeVisible();

  const summary = screen.getByText(/Parameter changes/u);
  await user.click(summary);
  expect(screen.getAllByText(/→/u).length).toBeGreaterThan(0);

  // Dismiss preview clears preview without mutating draft
  await user.click(screen.getByRole("button", { name: "Dismiss preview" }));
  expect(
    screen.queryByRole("table", { name: "Synthesis metrics comparison" }),
  ).toBeNull();
  expect(draft.revision.get()).toBe(beforeSynthRevision);

  // Open again, then modifying draft revision auto-clears the stale preview
  await user.click(
    screen.getByRole("button", { name: "Synthesize matching game" }),
  );
  expect(
    screen.getByRole("table", { name: "Synthesis metrics comparison" }),
  ).toBeVisible();
  await user.click(
    within(screen.getByRole("group", { name: "Target RTP presets" })).getByRole(
      "button",
      { name: "94%" },
    ),
  );
  expect(
    screen.queryByRole("table", { name: "Synthesis metrics comparison" }),
  ).toBeNull();

  // Re-synthesize and explicitly Apply
  const revBeforeApply = draft.revision.get();
  const posBeforeApply = draft.history.get().position;
  await user.click(
    screen.getByRole("button", { name: "Synthesize matching game" }),
  );
  await user.click(
    screen.getByRole("button", { name: "Apply synthesized game" }),
  );

  expect(draft.revision.get()).not.toBe(revBeforeApply);
  expect(draft.history.get().position).toBe(posBeforeApply + 1);
  expect(
    screen.getByText(/Synthesized game applied in one undoable step\./u),
  ).toBeVisible();

  // Quick Undo button restores pre-synthesis draft in one step
  await user.click(
    screen.getByRole("button", { name: "Undo synthesized game" }),
  );
  expect(draft.revision.get().value).toEqual(revBeforeApply.value);
  expect(draft.history.get().position).toBe(posBeforeApply);
});

it("shows base-lines-estimate disclosure on feature-bearing drafts and disables Apply on degenerate drafts", async () => {
  const user = userEvent.setup();
  const fsRender = renderLiveMix(decodeLinesDraft(orchardFreeSpins));

  await user.click(
    screen.getByRole("button", { name: "Synthesize matching game" }),
  );
  expect(screen.getByText("Base-lines estimate")).toBeVisible();
  expect(
    screen.getByText(/single-spin base-line math does not model multi-spin/u),
  ).toBeVisible();
  fsRender.unmount();

  // Degenerate draft with zero active paylines disables Apply synthesized game and displays warning
  const base = decodeLinesDraft(orchardLines);
  const noLines: LinesDraft = {
    ...base,
    lines: base.lines.map((line) => ({ ...line, enabled: false })),
  };
  renderLiveMix(noLines);
  await user.click(
    screen.getByRole("button", { name: "Synthesize matching game" }),
  );
  expect(
    screen.getByRole("button", { name: "Apply synthesized game" }),
  ).toBeDisabled();
  expect(screen.getByText(/No active paylines are enabled/u)).toBeVisible();
});

it("shows Match game to targets payout evidence before committing a revision", async () => {
  const user = userEvent.setup();
  const { draft } = renderLiveMix(decodeLinesDraft(orchardFreeSpins));
  const original = draft.revision.get();
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({
      exactPayoutEvidence: [
        { payout: "500000", method: "sampled", hits: 0, trials: 512 },
      ],
    }),
  );
  try {
    await user.click(
      screen.getByRole("button", { name: "Synthesize matching game" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Apply synthesized game" }),
    );
    expect(
      await screen.findByText(/0\.5× was not observed in 512 sampled rounds/u),
    ).toBeVisible();
    expect(draft.revision.get()).toBe(original);
    await user.click(screen.getByRole("button", { name: "Apply anyway" }));
    expect(
      await screen.findByRole("button", { name: "Undo synthesized game" }),
    ).toBeVisible();
    expect(draft.revision.get().value.targets).toEqual(original.value.targets);
  } finally {
    fetch.mockRestore();
  }
});

it("wires Optimize to target to Genetic Until target with customTargetStop reset, and preserves active jobs when busy", async () => {
  const user = userEvent.setup();
  const openStage = vi.fn<(stage: Stage) => void>();
  const openPlaytest = vi.fn<(options?: PlaytestLaunchOptions) => void>();
  const { draft } = renderLiveMix(decodeLinesDraft(orchardLines), {
    openStage,
    openPlaytest,
  });

  const session = fitSession(draft);
  // Pre-seed session with lattice + customTargetStop = true to verify reset
  act(() => {
    session.setGeneticConfig(
      {
        preset: "custom",
        generations: 10,
        populationSize: 8,
        trainingRounds: 128,
        holdoutRounds: 512,
        holdoutTopK: 4,
        targetStop: {
          rtpTolerancePpm: 9_999,
          confirmRounds: 4_096,
        },
      },
      { customTargetStop: true },
    );
    session.setStrategy("lattice");
  });
  expect(session.strategy.get()).toBe("lattice");
  expect(session.geneticConfig.get().targetStop?.rtpTolerancePpm).toBe(9_999);

  // Idle click configures Genetic + until-target + customTargetStop: false
  await user.click(screen.getByRole("button", { name: "Optimize to target" }));
  expect(openStage).toHaveBeenCalledWith("optimize");
  expect(session.strategy.get()).toBe("genetic");
  expect(session.geneticConfig.get().preset).toBe("until-target");
  expect(session.geneticConfig.get().targetStop?.rtpTolerancePpm).toBe(2_000);

  // Simulate an already-running Optimize job with custom strategy/config -> must NOT overwrite settings
  act(() => {
    session.setStrategy("lattice");
    session.setGeneticConfig({
      preset: "quick",
      generations: 16,
      populationSize: 16,
      trainingRounds: 256,
      holdoutRounds: 8_192,
      holdoutTopK: 8,
    });
    session.state.set({ kind: "running", cursor: 3 });
  });

  expect(screen.getByText(/An Optimize job is already active/u)).toBeVisible();
  openStage.mockClear();
  await user.click(screen.getByRole("button", { name: "Optimize to target" }));
  expect(openStage).toHaveBeenCalledWith("optimize");
  expect(session.strategy.get()).toBe("lattice");
  expect(session.geneticConfig.get().preset).toBe("quick");

  // Playtest game handoff uses natural-draft from targets
  await user.click(screen.getByRole("button", { name: "Playtest game" }));
  expect(openPlaytest).toHaveBeenCalledWith({
    fromStage: "targets",
    source: "natural-draft",
  });
});

it("honors user range locks and custom seed minima when changing Target RTP on a profile mix", async () => {
  const user = userEvent.setup();
  const base = decodeLinesDraft(orchardLines);
  const allLocked: LinesDraft = {
    ...base,
    targets: {
      ...base.targets,
      ranges: base.targets.ranges.map((range) => ({
        ...range,
        share: { ...range.share, kind: "locked" as const },
      })),
    },
  };
  const { draft, unmount } = renderLiveMix(allLocked);

  const beforeTargets = draft.revision.get().value.targets;
  await user.click(screen.getByRole("button", { name: "94%" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/unlock|cannot|94%/iu);
  expect(draft.revision.get().value.targets).toBe(beforeTargets);
  unmount();

  // Locking one range and customizing seed minima preserves both via rescaleMixRtp
  const customized: LinesDraft = {
    ...base,
    targets: {
      ...base.targets,
      ranges: base.targets.ranges.map((range, index) =>
        index === 0
          ? {
              ...range,
              share: { ...range.share, kind: "locked" as const },
              minima: { ...range.minima, distinctSeeds: 123 },
            }
          : range,
      ),
    },
  };
  const { draft: customDraft } = renderLiveMix(customized);
  await user.click(screen.getByRole("button", { name: "94%" }));
  const updated = customDraft.revision.get().value.targets;
  const updatedLedger = buildAllocationLedger(updated);
  expect(updatedLedger.contribution).toEqual(fraction(94n, 100n));
  expect(updated.ranges[0]?.share.kind).toBe("locked");
  expect(updated.ranges[0]?.minima?.distinctSeeds).toBe(123);
  expect(updatedLedger.ranges[0]?.probability).toEqual(
    buildAllocationLedger(customized.targets).ranges[0]?.probability,
  );
});

it("does not resurrect cleared alerts, invalid custom RTP text, or invalidated synthesis previews after Undo", async () => {
  const user = userEvent.setup();
  const { draft } = renderLiveMix(decodeLinesDraft(orchardLines));

  // Trigger an invalid custom RTP error on R1
  const input = screen.getByRole("textbox", { name: "Custom RTP (%)" });
  await user.clear(input);
  await user.type(input, "99.5");
  await user.click(screen.getByRole("button", { name: "Apply RTP" }));
  expect(screen.getByRole("alert")).toBeVisible();

  // Open Synthesis preview on R1 as well
  await user.click(
    screen.getByRole("button", { name: "Synthesize matching game" }),
  );
  expect(
    screen.getByRole("button", { name: "Apply synthesized game" }),
  ).toBeVisible();

  // Advance to R2 (clears alert, resets custom RTP text, and invalidates preview)
  await user.click(screen.getByRole("button", { name: "94%" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(input).toHaveValue("94");
  expect(
    screen.queryByRole("button", { name: "Apply synthesized game" }),
  ).toBeNull();

  // Undo back to R1: cleared alert, invalid text, and invalidated preview must stay gone
  act(() => {
    draft.undo();
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(input).toHaveValue("96");
  expect(
    screen.queryByRole("button", { name: "Apply synthesized game" }),
  ).toBeNull();
});

it("discloses that synthesis calibrates the Base (1x) game when an alternate wager mode is active", () => {
  const base = decodeLinesDraft(orchardFreeSpins);
  const buyDraft: LinesDraft = {
    ...base,
    wagerModes: [
      {
        kind: "buy-bonus",
        id: "buy-fs",
        label: "Buy Free Spins",
        cost: "100000000",
        enabled: true,
        featureModeId: "free-spins",
      },
    ],
    activeWagerModeId: "buy-fs",
  };
  renderLiveMix(buyDraft);
  expect(screen.queryByText(/for this target mix before applying/u)).toBeNull();
  expect(screen.getByText(/Base \(1×\) game/iu)).toBeVisible();
});
