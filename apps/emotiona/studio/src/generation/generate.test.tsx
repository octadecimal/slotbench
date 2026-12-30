import { generateActionState } from "./actions";
import { composedMathTag } from "../round-contract/composed";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  StageInspectorHostProvider,
  StageInspectorPortalHosts,
  StageInspectorScopeProvider,
  useStageInspectorHost,
} from "../stage-kit/inspector-slot";
import type { EditorProps } from "../model/registry";
import type { LinesDraft } from "../model/lines-draft";
import { orchardFreeSpins } from "../model/orchard-free-spins";
import * as resolution from "../round-contract/resolution";
import * as draftIdentity from "../runs/draft-identity";
import { quickTourEntries } from "../tour/quick-tour";
import { subscribeTourEvent, TourHostContext } from "../stage-kit/signals";
import type { TourEvent, TourStepContext } from "../stage-kit/signals";
import { starterMix, wagerUnits } from "../model/live-mix-starter";
import * as generationClient from "../runs/client";
import type { GenerationJob, RetentionPolicy } from "../runs/client";
import { Generate } from "./generate";
import { withRounds } from "./generate/presets";
import { requestedBudget, withinLimit } from "./requested-budget";
import { DraftRunsProvider } from "../runs/draft-runs";
import type { DraftRuns, TrackRun } from "../runs/draft-runs";
import { readLiveGeneration } from "../runs/live-state";
import { useLiveGeneration } from "./live-run";
import type { GenerationReport } from "../runs/report";

const mockState = vi.hoisted(() => ({
  targets: undefined as LinesDraft["targets"] | undefined,
  roundTargetsRevision: undefined as number | undefined,
  selection: {
    owner: "test-owner",
    current: null as {
      id: string;
      inputDigest: string;
      resultDigest: string;
    } | null,
    report: null as GenerationReport | null,
    saved: [] as Array<{
      id: string;
      inputDigest: string;
      resultDigest: string;
    }>,
    select: vi.fn(),
    remember: vi.fn(),
  },
}));

vi.mock("../model/draft", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../model/draft")>()),
  useStudioSelector: (
    _revision: unknown,
    select: (state: {
      id: number;
      value: { targets: LinesDraft["targets"] };
    }) => unknown,
  ) =>
    mockState.targets
      ? select({ id: 1, value: { targets: mockState.targets } })
      : mockState.roundTargetsRevision,
}));

vi.mock("../runs/selection", () => ({
  useGenerationSelection: () => mockState.selection,
  verifyGenerationSelection: vi.fn(),
  verifyGenerationArtifacts: vi.fn().mockRejectedValue(new Error("unloaded")),
}));

vi.mock("../runs/live-state", () => ({
  readLiveGeneration: vi.fn(),
  renewGenerationDeadline: vi.fn(),
  writeLiveGeneration: vi.fn(),
}));

vi.mock("./live-run", () => ({
  isWorking: (job: GenerationJob | null) =>
    job?.state === "queued" || job?.state === "running",
  useLiveGeneration: vi.fn(),
}));

const hash = "a".repeat(64);
const draftProp = {
  revision: { get: () => ({ id: 1, value: {} }) },
} as unknown as EditorProps<LinesDraft>["draft"];

function mockTerminalJob({
  seedCount,
  maxRetained,
  retentionPolicy,
  state = "failed",
  failure = "seed_budget",
  reportOverride,
  connection = "connected",
}: {
  seedCount: number;
  maxRetained: number;
  retentionPolicy: RetentionPolicy;
  state?: GenerationJob["state"];
  failure?: string | null;
  reportOverride?: GenerationReport;
  connection?: ReturnType<typeof useLiveGeneration>["connection"];
}) {
  const report: GenerationReport = {
    snapshotHash: hash,
    runHash: hash,
    sourceJob: null,
    retentionPolicy,
    saturated: failure === "retained_outcomes",
    searched: seedCount,
    unclassifiedAttempts: 0,
    maximumReturn: undefined,
    seedBudget: seedCount,
    maxRetained,
    retained: Math.min(seedCount, maxRetained),
    missingKeys: 0,
    missingProbability: 0,
    assignedRtp: 96,
    shortfalls: [],
    groups: [],
  };
  const job: GenerationJob = {
    id: "1".repeat(32),
    state,
    cursor: seedCount,
    seedCount,
    inputDigest: hash,
    snapshotHash: hash,
    expiresAt: 1_000_000,
    failure,
  };
  vi.mocked(useLiveGeneration).mockReturnValue({
    job,
    frames: [{ time: 0, segment: 0, report: reportOverride ?? report }],
    saved: null,
    frozen: null,
    connection,
    ownerVerified: true,
    segment: 0,
    pressure: false,
    settled: true,
    issue: "",
    busy: false,
    control: vi.fn(),
    reconnect: vi.fn(),
  });
}

const noopOpen = () => undefined;

/** Records which runs a component lists for its draft. */
function trackedRuns() {
  const listed: { id: string; source: string | undefined }[] = [];
  const track: TrackRun = (id, work, source) => {
    listed.push({ id, source });
    return work();
  };
  return { listed, runs: { track } as DraftRuns };
}

function InspectorShell({
  openInspector = noopOpen,
  closeInspector = noopOpen,
  available = true,
  children,
}: {
  openInspector?: () => void;
  closeInspector?: () => void;
  available?: boolean;
  children: ReactNode;
}) {
  const { store, metadataByStage, setStageHost } = useStageInspectorHost(
    openInspector,
    closeInspector,
  );
  const title = metadataByStage.generate?.title ?? "Inspector";
  return (
    <StageInspectorHostProvider store={store}>
      <StageInspectorScopeProvider
        stageId="generate"
        active={true}
        openInspector={openInspector}
        closeInspector={closeInspector}
      >
        <main>{children}</main>
        <aside aria-label={title}>
          <h2>{title}</h2>
          <StageInspectorPortalHosts
            stages={["generate"]}
            activeStage="generate"
            available={available}
            setStageHost={setStageHost}
          />
        </aside>
      </StageInspectorScopeProvider>
    </StageInspectorHostProvider>
  );
}

describe("Generate extension bounds and defaults", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.targets = undefined;
    mockState.roundTargetsRevision = undefined;
    mockState.selection = {
      owner: "test-owner",
      current: null,
      report: null,
      saved: [],
      select: vi.fn(),
      remember: vi.fn(),
    };
    vi.mocked(readLiveGeneration).mockReturnValue({
      id: "1".repeat(32),
      seconds: 60,
      inputDigest: "a".repeat(64),
    });
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
  });

  it("gives the desktop tour one Start search target in the header", () => {
    vi.mocked(readLiveGeneration).mockReturnValue(null);
    render(
      <TourHostContext.Provider
        value={{
          active: true,
          loading: false,
          launchId: "generate",
          startTour: vi.fn(),
          endTour: vi.fn(),
          setSheetDock: vi.fn(),
          stickyHeight: 0,
          setStickyHeight: vi.fn(),
          pinToolbar: false,
          setPinToolbar: vi.fn(),
        }}
      >
        <InspectorShell>
          <Generate
            draft={draftProp}
            stage="generate"
            available={["generate"]}
            openStage={vi.fn()}
            inspect={vi.fn()}
          />
        </InspectorShell>
      </TourHostContext.Provider>,
    );
    expect(screen.queryByRole("button", { name: "Start search" })).toBeNull();
    const actions = generateActionState(draftProp).get()?.actions;
    expect(actions?.primary).toMatchObject({
      label: "Start search",
      tourId: "generate-start",
    });
    expect(actions?.secondary?.[0].tourId).toBe("generate-open-budget");
  });

  it("hides Extend budget for legacy global-limit runs at 4,096 / 2,048", () => {
    mockTerminalJob({
      seedCount: 4096,
      maxRetained: 2048,
      retentionPolicy: "global-limit",
    });
    render(
      <InspectorShell>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    expect(screen.queryByRole("button", { name: "Extend budget" })).toBeNull();
  });

  it("defaults global-limit 1,024 / 512 extension to 2,048 / 1,024 and caps at 4,096 / 2,048", () => {
    mockTerminalJob({
      seedCount: 1024,
      maxRetained: 512,
      retentionPolicy: "global-limit",
    });
    render(
      <InspectorShell>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Extend budget" }));
    const seedInput = screen.getByLabelText("Seed limit");
    const retainedInput = screen.getByLabelText("Retained seed limit");
    const extendButton = screen.getByRole("button", { name: "Extend search" });

    expect(seedInput).toHaveValue(2048);
    expect(retainedInput).toHaveValue(1024);
    expect(seedInput).toHaveAttribute("max", "4096");
    expect(extendButton).toBeEnabled();

    fireEvent.change(seedInput, { target: { value: "4097" } });
    expect(extendButton).toBeDisabled();

    fireEvent.change(seedInput, { target: { value: "4096" } });
    expect(retainedInput).toHaveAttribute("max", "2048");
    fireEvent.change(retainedInput, { target: { value: "2049" } });
    expect(extendButton).toBeDisabled();
  });

  it("keeps retained unchanged when extending a per-bucket seed_budget failure", () => {
    mockTerminalJob({
      seedCount: 10_000,
      maxRetained: 2048,
      retentionPolicy: "per-bucket",
      failure: "seed_budget",
    });
    render(
      <InspectorShell>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Extend budget" }));
    expect(screen.getByLabelText("Seed limit")).toHaveValue(20_000);
    expect(screen.getByLabelText("Retained seed limit")).toHaveValue(2048);
    expect(screen.getByRole("button", { name: "Extend search" })).toBeEnabled();
  });

  it("omits extend wording and Extend button on retained_outcomes failure at maxRetained 10,000", () => {
    mockTerminalJob({
      seedCount: 100_000,
      maxRetained: 10_000,
      retentionPolicy: "per-bucket",
      failure: "retained_outcomes",
    });
    render(
      <InspectorShell>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    expect(
      within(screen.getByRole("region", { name: "Live search" })).getByText(
        "All positive payout buckets reached their retention caps at the maximum retained seed limit before diversity minima were met.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/Extend the budget/iu)).toBeNull();
    expect(screen.queryByRole("button", { name: "Extend budget" })).toBeNull();
  });

  it("allows N = maxRetained and blocks N = maxRetained + 1 for per-bucket minima", () => {
    vi.mocked(readLiveGeneration).mockReturnValue(null);
    const makeTargets = (zeroSeeds: number): LinesDraft["targets"] => ({
      cap: 4_000_000n,
      zero: {
        share: { kind: "locked", value: { numerator: 1n, denominator: 2n } },
        minima: { distinctSeeds: zeroSeeds },
      },
      ranges: [
        {
          lower: 1n,
          upper: 4_000_000n,
          share: {
            kind: "flexible",
            value: { numerator: 1n, denominator: 2n },
          },
          minima: { distinctSeeds: 1 },
          exacts: [
            {
              payout: 2_000_000n,
              share: {
                kind: "flexible",
                value: { numerator: 1n, denominator: 2n },
              },
            },
            {
              payout: 4_000_000n,
              share: {
                kind: "flexible",
                value: { numerator: 1n, denominator: 2n },
              },
            },
          ],
          remainder: {
            share: {
              kind: "flexible",
              value: { numerator: 0n, denominator: 1n },
            },
          },
        },
      ],
    });
    // Default preset is Standard (10,000 seeds / 2,048 retained); verify Exhaustive and Preview explicitly.
    mockState.targets = makeTargets(510);
    const { rerender } = render(
      <InspectorShell>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    expect(screen.getByLabelText("Seed limit")).toHaveValue(10_000);
    expect(screen.getByLabelText("Retained seed limit")).toHaveValue(2048);
    expect(screen.getByLabelText("Pause after (seconds)")).toHaveValue(60);
    fireEvent.click(screen.getByRole("button", { name: "Exhaustive" }));
    expect(screen.getByLabelText("Seed limit")).toHaveValue(500_000);
    expect(screen.getByLabelText("Retained seed limit")).toHaveValue(10_000);
    expect(screen.getByLabelText("Pause after (seconds)")).toHaveValue(600);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(generateActionState(draftProp).get()?.actions.primary).toMatchObject(
      { label: "Start search", disabled: false },
    );
    expect(
      screen.queryByText(/These diversity minima need at least/u),
    ).toBeNull();

    // Floor N = 511 + 2 = 513 > Preview maxRetained (512)
    mockState.targets = makeTargets(511);
    rerender(
      <InspectorShell>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    expect(generateActionState(draftProp).get()?.actions.primary).toMatchObject(
      { label: "Start search", disabled: true },
    );
    expect(
      screen.getByText(
        "These diversity minima need at least 513 retained outcomes. Raise retained outcomes or lower the minima.",
      ),
    ).toBeVisible();
  });

  it("blocks Extend search when diversity floor exceeds extended retained outcomes", () => {
    mockTerminalJob({
      seedCount: 512,
      maxRetained: 511,
      retentionPolicy: "per-bucket",
      failure: "retained_outcomes",
    });
    mockState.targets = {
      cap: 4_000_000n,
      zero: {
        share: { kind: "locked", value: { numerator: 1n, denominator: 2n } },
        minima: { distinctSeeds: 509 },
      },
      ranges: [
        {
          lower: 1n,
          upper: 4_000_000n,
          share: {
            kind: "flexible",
            value: { numerator: 1n, denominator: 2n },
          },
          exacts: [
            {
              payout: 2_000_000n,
              share: {
                kind: "flexible",
                value: { numerator: 1n, denominator: 2n },
              },
              minima: { distinctSeeds: 2 },
            },
            {
              payout: 4_000_000n,
              share: {
                kind: "flexible",
                value: { numerator: 1n, denominator: 2n },
              },
              minima: { distinctSeeds: 2 },
            },
          ],
          remainder: {
            share: {
              kind: "flexible",
              value: { numerator: 0n, denominator: 1n },
            },
          },
        },
      ],
    };
    render(
      <InspectorShell>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Extend budget" }));
    fireEvent.change(screen.getByLabelText("Retained seed limit"), {
      target: { value: "512" },
    });
    expect(
      screen.getByRole("button", { name: "Extend search" }),
    ).toBeDisabled();
    expect(
      screen.getByText(
        "These diversity minima need at least 513 retained outcomes. Raise retained outcomes or lower the minima.",
      ),
    ).toBeVisible();

    fireEvent.change(screen.getByLabelText("Retained seed limit"), {
      target: { value: "513" },
    });
    expect(screen.getByRole("button", { name: "Extend search" })).toBeEnabled();
  });

  it("opens Search console automatically on idle desktop mount and mounts a single StageInspector across Bucket, Run, and Weights", () => {
    const openInspector = vi.fn();
    vi.mocked(readLiveGeneration).mockReturnValue(null);
    const idleRender = render(
      <InspectorShell openInspector={openInspector}>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate", "targets"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    expect(openInspector).toHaveBeenCalledTimes(1);
    const consoleRail = screen.getByRole("complementary", {
      name: "Search console",
    });
    expect(consoleRail).toBeVisible();
    const switcher = within(consoleRail).getByRole("tablist", {
      name: "Inspector views",
    });
    expect(within(switcher).getByRole("tab", { name: "Run" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(within(switcher).getByRole("tab", { name: "Bucket" }));
    expect(
      screen.getByRole("complementary", { name: "Bucket inspector" }),
    ).toBeVisible();
    idleRender.unmount();

    vi.mocked(readLiveGeneration).mockReturnValue({
      id: "1".repeat(32),
      seconds: 60,
      inputDigest: hash,
    });
    mockTerminalJob({
      seedCount: 512,
      maxRetained: 512,
      retentionPolicy: "per-bucket",
      state: "succeeded",
      failure: null,
    });
    render(
      <InspectorShell openInspector={openInspector}>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate", "targets"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    expect(
      screen.getByRole("complementary", { name: "Bucket inspector" }),
    ).toBeVisible();
  });

  it("switches single StageInspector between Bucket, Run shortfall, and Weights, supports payoutOnly approval, and expands Weights inline on tablets", () => {
    const openInspector = vi.fn();
    const reportWithShortfall: GenerationReport = {
      snapshotHash: hash,
      runHash: hash,
      sourceJob: null,
      retentionPolicy: "per-bucket",
      saturated: false,
      searched: 300,
      unclassifiedAttempts: 0,
      maximumReturn: undefined,
      seedBudget: 300,
      maxRetained: 300,
      retained: 297,
      missingKeys: 0,
      missingProbability: 0,
      assignedRtp: 96,
      shortfalls: [
        {
          scope: "exact",
          lower: 900_000_000n,
          upper: 900_000_000n,
          required: {
            distinctSeeds: 200,
            grids: 1,
            patterns: 1,
            experiences: 1,
          },
          actual: {
            distinctSeeds: 197,
            grids: 1,
            patterns: 1,
            experiences: 1,
          },
        },
      ],
      groups: [
        {
          id: "900000000",
          rangeSlot: 5,
          name: "900×",
          retained: 197,
          minimum: 200,
          covered: 1,
          chance: 0.01,
          retentionCap: 300,
          saturatedCount: 0,
          saturated: false,
          buckets: [
            {
              payout: 900_000_000n,
              probability: 0.01,
              retentionCap: 300,
              saturated: false,
              diversity: {
                distinctSeeds: 197,
                grids: 1,
                patterns: 2,
                experiences: 2,
              },
            },
          ],
        },
      ],
    };

    const runRef = {
      id: "1".repeat(32),
      inputDigest: hash,
      resultDigest: hash,
    };
    mockState.selection = {
      owner: "test-owner",
      current: runRef,
      report: reportWithShortfall,
      saved: [runRef],
      select: vi.fn(),
      remember: vi.fn(),
    };
    vi.mocked(readLiveGeneration).mockReturnValue({
      id: runRef.id,
      seconds: 60,
      inputDigest: hash,
    });
    vi.mocked(useLiveGeneration).mockReturnValue({
      job: {
        id: runRef.id,
        state: "failed",
        cursor: 300,
        seedCount: 300,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: 1_000_000,
        failure: "seed_budget",
      },
      frames: [{ time: 0, segment: 0, report: reportWithShortfall }],
      saved: runRef,
      frozen: null,
      connection: "connected",
      ownerVerified: true,
      segment: 0,
      pressure: false,
      settled: true,
      issue: "",
      busy: false,
      control: vi.fn(),
      reconnect: vi.fn(),
    });

    // Desktop view: shortfall badge opens Run & budget rail with inline shortfall breakdown; Weights embeds inside rail.
    const desktopView = render(
      <InspectorShell openInspector={openInspector}>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate", "targets"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );

    expect(screen.getByText("Budget reached")).toBeVisible();
    expect(
      screen.getByRole("complementary", { name: "Bucket inspector" }),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /shortfall/u }));
    expect(openInspector).toHaveBeenCalled();
    const runRail = screen.getByRole("complementary", { name: "Run & budget" });
    const shortfall = within(runRail).getByRole("region", {
      name: "Search shortfall",
    });
    expect(within(shortfall).getByText("900× shortfall")).toBeVisible();
    expect(within(shortfall).getByText("197 / 200 seeds")).toBeVisible();

    fireEvent.click(within(runRail).getByRole("tab", { name: "Weights" }));
    const weightsRail = screen.getByRole("complementary", {
      name: "Pattern weights",
    });
    expect(within(weightsRail).getByText("Pool impact")).toBeVisible();

    fireEvent.click(within(weightsRail).getByRole("tab", { name: "Bucket" }));
    expect(
      screen.getByRole("complementary", { name: "Bucket inspector" }),
    ).toBeVisible();
    desktopView.unmount();

    // Tablet viewport (641px–1099px): Weights expands inline in main column while rail keeps Pool impact.
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: media === "(min-width: 641px) and (max-width: 1099px)",
      addEventListener() {},
      removeEventListener() {},
    }));
    const tabletView = render(
      <InspectorShell openInspector={openInspector}>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate", "targets"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Weights" }));
    expect(
      screen.getByRole("region", { name: "Pattern weights" }),
    ).toBeVisible();
    tabletView.unmount();

    // Idle with roundTargetsRevision requires payout-only approval checkbox inside Search console.
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.mocked(readLiveGeneration).mockReturnValue(null);
    mockState.roundTargetsRevision = 7;
    mockState.selection = {
      owner: "test-owner",
      current: null,
      report: null,
      saved: [],
      select: vi.fn(),
      remember: vi.fn(),
    };
    render(
      <InspectorShell openInspector={openInspector}>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate", "targets"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );
    const submitBtn = screen.getByRole("button", {
      name: "Start payout-only search",
    });
    expect(submitBtn).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Search payout targets only"));
    expect(submitBtn).toBeEnabled();
  });

  it.each([
    [10_000, 10_000, 2048, "Standard"],
    [25_000, 25_000, 2048, null],
    [300, 300, 300, null],
  ] as const)(
    "fills in a budget of %d rounds from elsewhere and starts nothing",
    (rounds, seeds, retained, preset) => {
      vi.mocked(readLiveGeneration).mockReturnValue(null);
      const submit = vi.spyOn(generationClient, "submitGeneration");
      requestedBudget(draftProp).set(rounds);
      render(
        <InspectorShell>
          <Generate
            draft={draftProp}
            stage="generate"
            available={["generate"]}
            openStage={vi.fn()}
            inspect={vi.fn()}
          />
        </InspectorShell>,
      );

      expect(screen.getByLabelText("Seed limit")).toHaveValue(seeds);
      expect(screen.getByLabelText("Retained seed limit")).toHaveValue(
        retained,
      );
      expect(
        screen.queryByRole("button", { name: "Standard", pressed: true }) !==
          null,
      ).toBe(preset === "Standard");
      // Taken, so coming back to Generate leaves the form alone.
      expect(requestedBudget(draftProp).get()).toBeNull();
      expect(submit).not.toHaveBeenCalled();
    },
  );

  it("keeps what the form already holds beside the rounds", () => {
    expect(
      withRounds({ seedBudget: 512, maxRetained: 512, seconds: 15 }, 10_000),
    ).toEqual({
      preset: null,
      budget: { seedBudget: 10_000, maxRetained: 512, seconds: 15 },
    });
    expect(withinLimit(500_000)).toEqual({ budget: 500_000, cut: false });
    expect(withinLimit(500_001)).toEqual({ budget: 500_000, cut: true });
  });

  it("closes the inspector on mobile when starting a search", async () => {
    const openInspector = vi.fn();
    const closeInspector = vi.fn();
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: media === "(max-width: 640px)",
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.mocked(readLiveGeneration).mockReturnValue(null);
    mockState.roundTargetsRevision = undefined;
    mockState.selection = {
      owner: "test-owner",
      current: null,
      report: null,
      saved: [],
      select: vi.fn(),
      remember: vi.fn(),
    };
    const submitSpy = vi
      .spyOn(generationClient, "submitGeneration")
      .mockResolvedValue({
        id: "job-mobile-1",
        state: "queued",
        cursor: 0,
        seedCount: 10_000,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: null,
        failure: null,
      });

    try {
      const mobileDraft = {
        revision: { get: () => ({ id: 1, value: orchardFreeSpins }) },
      } as unknown as EditorProps<LinesDraft>["draft"];
      render(
        <InspectorShell
          openInspector={openInspector}
          closeInspector={closeInspector}
        >
          <Generate
            draft={mobileDraft}
            stage="generate"
            available={["generate", "targets"]}
            openStage={vi.fn()}
            inspect={vi.fn()}
          />
        </InspectorShell>,
      );

      const consoleRail = screen.getByRole("complementary", {
        name: "Search console",
      });
      fireEvent.click(
        within(consoleRail).getByRole("button", { name: /Start search/u }),
      );

      await waitFor(() => {
        expect(submitSpy).toHaveBeenCalledTimes(1);
        expect(closeInspector).toHaveBeenCalledTimes(1);
      });
    } finally {
      submitSpy.mockRestore();
    }
  });

  it("reports a rejected submission to the tour as a failed search", async () => {
    vi.mocked(readLiveGeneration).mockReturnValue(null);
    const submitSpy = vi
      .spyOn(generationClient, "submitGeneration")
      .mockRejectedValue(
        new generationClient.GenerationRequestError(429, "Too many searches."),
      );
    const events: TourEvent[] = [];
    const unsubscribe = subscribeTourEvent((event) => events.push(event));

    const activeDraft = {
      revision: { get: () => ({ id: 1, value: orchardFreeSpins }) },
    } as unknown as EditorProps<LinesDraft>["draft"];
    try {
      render(
        <InspectorShell>
          <Generate
            draft={activeDraft}
            stage="generate"
            available={["generate", "targets"]}
            openStage={vi.fn()}
            inspect={vi.fn()}
          />
        </InspectorShell>,
      );
      act(() =>
        generateActionState(activeDraft).get()?.actions.primary.onClick(),
      );

      expect(await screen.findByRole("alert")).toBeVisible();
      expect(events).toEqual([
        {
          type: "generate:failed",
          jobId: submitSpy.mock.calls[0]?.[0].id,
        },
      ]);
    } finally {
      unsubscribe();
      submitSpy.mockRestore();
    }
  });

  it("reports a live search that ends without a saved result once, and never one that saved", () => {
    const events: TourEvent[] = [];
    const unsubscribe = subscribeTourEvent((event) => events.push(event));
    const view = () => (
      <InspectorShell>
        <Generate
          draft={draftProp}
          stage="generate"
          available={["generate", "targets"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>
    );

    try {
      mockTerminalJob({
        seedCount: 10_000,
        maxRetained: 10_000,
        retentionPolicy: "per-bucket",
        state: "cancelled",
        failure: null,
      });
      const cancelled = vi.mocked(useLiveGeneration)(
        { id: "", seconds: 0, inputDigest: hash },
        "",
        vi.fn(),
      );
      const { rerender, unmount } = render(view());
      rerender(view());
      expect(events).toEqual([
        { type: "generate:failed", jobId: "1".repeat(32) },
      ]);
      unmount();

      events.length = 0;
      vi.mocked(useLiveGeneration).mockReturnValue({
        ...cancelled,
        job: null,
        settled: false,
        connection: "unavailable",
      });
      render(view()).unmount();
      expect(events).toEqual([
        { type: "generate:failed", jobId: "1".repeat(32) },
      ]);

      events.length = 0;
      vi.mocked(useLiveGeneration).mockReturnValue({
        ...cancelled,
        saved: { id: "1".repeat(32), inputDigest: hash, resultDigest: hash },
      });
      render(view()).unmount();
      expect(events).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it.each(["stopped", "unavailable"] as const)(
    "lets the Live Tour search again on a phone after updates become %s",
    async (connection) => {
      vi.stubGlobal("matchMedia", (media: string) => ({
        media,
        matches: media === "(max-width: 640px)",
        addEventListener() {},
        removeEventListener() {},
      }));
      mockTerminalJob({
        seedCount: 10_000,
        maxRetained: 2_048,
        retentionPolicy: "per-bucket",
      });
      const ended = vi.mocked(useLiveGeneration)(
        { id: "", seconds: 0, inputDigest: hash },
        "",
        vi.fn(),
      );
      const lostId = "1".repeat(32);
      vi.mocked(useLiveGeneration).mockImplementation((live) => ({
        ...ended,
        job: null,
        frames: [],
        ownerVerified: false,
        settled: false,
        connection: live.id === lostId ? connection : "connected",
      }));
      const submitSpy = vi
        .spyOn(generationClient, "submitGeneration")
        .mockImplementation(({ id }) =>
          Promise.resolve({
            id,
            state: "queued",
            cursor: 0,
            seedCount: 10_000,
            inputDigest: hash,
            snapshotHash: hash,
            expiresAt: null,
            failure: null,
          }),
        );
      const draft = {
        revision: { get: () => ({ id: 1, value: orchardFreeSpins }) },
      } as unknown as EditorProps<LinesDraft>["draft"];
      // The Inspector is a closed sheet, as it is once a phone starts a search.
      function Phone() {
        const [open, setOpen] = useState(false);
        return (
          <InspectorShell
            available={open}
            openInspector={() => setOpen(true)}
            closeInspector={() => setOpen(false)}
          >
            <Generate
              draft={draft}
              stage="generate"
              available={["generate", "targets"]}
              openStage={vi.fn()}
              inspect={vi.fn()}
            />
          </InspectorShell>
        );
      }
      const retry = new AbortController();
      const ctx = {
        draft,
        closeSheet: () => Promise.resolve(),
        resolveTarget: (selector: string) =>
          [...document.querySelectorAll<HTMLElement>(selector)].find(
            (element) => element.closest("[hidden]") === null,
          ) ?? null,
      } as unknown as TourStepContext;
      const discovery = quickTourEntries.find(
        ({ step }) => step.id === "quick-generate-discovery",
      )?.step;

      try {
        render(<Phone />);
        expect(ctx.resolveTarget('[data-tour="generate-start"]')).toBeNull();

        const entering = Promise.resolve(
          discovery?.before?.(ctx, retry.signal),
        );
        await waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
        expect(submitSpy.mock.calls[0]?.[0].settings.seedBudget).toBe(10_000);
        // The new search replaces the lost one and closes the sheet again.
        await waitFor(() =>
          expect(ctx.resolveTarget('[data-tour="generate-start"]')).toBeNull(),
        );
        retry.abort();
        await entering;
      } finally {
        retry.abort();
        submitSpy.mockRestore();
        vi.mocked(useLiveGeneration).mockReset();
      }
    },
  );

  it("supports one-click extend on live and saved seed_budget runs", async () => {
    mockTerminalJob({
      seedCount: 10_000,
      maxRetained: 2048,
      retentionPolicy: "per-bucket",
      failure: "seed_budget",
    });
    const extendSpy = vi
      .spyOn(generationClient, "extendGenerationJob")
      .mockResolvedValue({
        id: "2".repeat(32),
        state: "queued",
        cursor: 10_000,
        seedCount: 20_000,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: null,
        failure: null,
      });

    const realDraft = {
      revision: { get: () => ({ id: 1, value: orchardFreeSpins }) },
    } as unknown as EditorProps<LinesDraft>["draft"];

    try {
      const { listed, runs } = trackedRuns();
      const liveView = render(
        <DraftRunsProvider value={runs}>
          <InspectorShell>
            <Generate
              draft={realDraft}
              stage="generate"
              available={["generate"]}
              openStage={vi.fn()}
              inspect={vi.fn()}
            />
          </InspectorShell>
        </DraftRunsProvider>,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Extend to 20,000 seeds" }),
      );
      await waitFor(() => {
        expect(extendSpy).toHaveBeenCalledTimes(1);
      });
      expect(extendSpy).toHaveBeenCalledWith(
        "1".repeat(32),
        expect.objectContaining({
          owner: "test-owner",
          seedBudget: 20_000,
          maxRetained: 2048,
        }),
        expect.any(AbortSignal),
      );
      expect(listed).toEqual([
        { id: extendSpy.mock.calls[0]?.[1].id, source: "1".repeat(32) },
      ]);
      liveView.unmount();

      // Saved incomplete run (no active live job) also exposes quick extend and Extend budget.
      extendSpy.mockClear();
      vi.mocked(readLiveGeneration).mockReturnValue(null);
      const savedRunRef = {
        id: "3".repeat(32),
        inputDigest: hash,
        resultDigest: hash,
      };
      mockState.selection = {
        owner: "test-owner",
        current: savedRunRef,
        report: {
          snapshotHash: hash,
          runHash: hash,
          sourceJob: null,
          retentionPolicy: "per-bucket",
          saturated: false,
          searched: 10_000,
          unclassifiedAttempts: 0,
          maximumReturn: undefined,
          seedBudget: 10_000,
          maxRetained: 2048,
          retained: 900,
          missingKeys: 1,
          missingProbability: 0.05,
          assignedRtp: 91,
          shortfalls: [],
          groups: [],
        },
        saved: [savedRunRef],
        select: vi.fn(),
        remember: vi.fn(),
      };

      render(
        <InspectorShell>
          <Generate
            draft={realDraft}
            stage="generate"
            available={["generate"]}
            openStage={vi.fn()}
            inspect={vi.fn()}
          />
        </InspectorShell>,
      );

      expect(
        screen.getAllByText(
          "Seed limit reached: 1 target payout has no seeds yet.",
        ).length,
      ).toBeGreaterThan(0);
      expect(
        screen.getByRole("button", { name: "Extend budget" }),
      ).toBeVisible();
      fireEvent.click(
        screen.getAllByRole("button", { name: "Extend to 20,000 seeds" })[0]!,
      );
      await waitFor(() => {
        expect(extendSpy).toHaveBeenCalledTimes(1);
      });
      expect(extendSpy).toHaveBeenCalledWith(
        savedRunRef.id,
        expect.objectContaining({
          seedBudget: 20_000,
          maxRetained: 2048,
        }),
        expect.any(AbortSignal),
      );
    } finally {
      extendSpy.mockRestore();
    }
  });

  it("matches unmet diversity minima to found counts via reclassify and commits an undoable draft edit", async () => {
    const draftValue = { ...orchardFreeSpins, targets: starterMix };
    mockState.targets = starterMix;
    const editSpy = vi.fn();
    const { listed, runs } = trackedRuns();
    const editableDraft = {
      revision: { get: () => ({ id: 1, value: draftValue }) },
      edit: editSpy,
      select: vi.fn(),
    } as unknown as EditorProps<LinesDraft>["draft"];

    const reportWithDiversityShortfall: GenerationReport = {
      snapshotHash: hash,
      runHash: hash,
      sourceJob: null,
      retentionPolicy: "per-bucket",
      saturated: false,
      searched: 500_000,
      unclassifiedAttempts: 0,
      maximumReturn: undefined,
      seedBudget: 500_000,
      maxRetained: 10_000,
      retained: 3000,
      missingKeys: 0,
      missingProbability: 0,
      assignedRtp: 96,
      shortfalls: [
        {
          scope: "whole-range",
          lower: 100n * wagerUnits,
          upper: 5000n * wagerUnits,
          required: { distinctSeeds: 2, grids: 0, patterns: 0, experiences: 0 },
          actual: { distinctSeeds: 1, grids: 1, patterns: 1, experiences: 1 },
        },
      ],
      groups: [],
    };

    vi.mocked(useLiveGeneration).mockReturnValue({
      job: {
        id: "1".repeat(32),
        state: "failed",
        cursor: 500_000,
        seedCount: 500_000,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: 1_000_000,
        failure: "seed_budget",
      },
      frames: [{ time: 0, segment: 0, report: reportWithDiversityShortfall }],
      saved: null,
      frozen: null,
      connection: "connected",
      ownerVerified: true,
      segment: 0,
      pressure: false,
      settled: true,
      issue: "",
      busy: false,
      control: vi.fn(),
      reconnect: vi.fn(),
    });

    const resolveSpy = vi
      .spyOn(resolution, "resolveLines")
      .mockResolvedValue({ mathHash: hash } as Awaited<
        ReturnType<typeof resolution.resolveLines>
      >);
    const reclassifySpy = vi
      .spyOn(generationClient, "reclassifyGenerationJob")
      .mockResolvedValue({
        id: "4".repeat(32),
        state: "queued",
        cursor: 0,
        seedCount: 500_000,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: null,
        failure: null,
      });

    try {
      render(
        <DraftRunsProvider value={runs}>
          <InspectorShell>
            <Generate
              draft={editableDraft}
              stage="generate"
              available={["generate", "targets"]}
              openStage={vi.fn()}
              inspect={vi.fn()}
            />
          </InspectorShell>
        </DraftRunsProvider>,
      );

      expect(
        within(screen.getByRole("region", { name: "Live search" })).getByText(
          "Seed limit reached: all payouts found, 1 diversity quota unmet.",
        ),
      ).toBeVisible();
      expect(screen.queryByRole("button", { name: /Extend/u })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Match minima" }));

      await waitFor(() => {
        expect(reclassifySpy).toHaveBeenCalledTimes(1);
        expect(editSpy).toHaveBeenCalledTimes(1);
      });
      const [source, request] = reclassifySpy.mock.calls[0]!;
      expect(listed).toEqual([{ id: request.id, source }]);
      expect(editSpy).toHaveBeenCalledWith(
        "Match diversity minima to found pool",
        expect.any(Function),
      );
      const updater = editSpy.mock.calls[0]?.[1] as (
        value: LinesDraft,
      ) => LinesDraft;
      const updated = updater(draftValue);
      expect(updated.targets.ranges[4]?.minima?.distinctSeeds).toBe(1);
    } finally {
      resolveSpy.mockRestore();
      reclassifySpy.mockRestore();
    }
  });

  it("confirms dropping unfound payouts before reclassifying and refuses when game rules changed", async () => {
    const draftValue = { ...orchardFreeSpins, targets: starterMix };
    mockState.targets = starterMix;
    const editSpy = vi.fn();
    const selectSpy = vi.fn();
    const openStage = vi.fn();
    const openInspector = vi.fn();
    const editableDraft = {
      revision: { get: () => ({ id: 1, value: draftValue }) },
      edit: editSpy,
      select: selectSpy,
    } as unknown as EditorProps<LinesDraft>["draft"];

    const reportWithMissing: GenerationReport = {
      snapshotHash: hash,
      runHash: hash,
      sourceJob: null,
      retentionPolicy: "per-bucket",
      saturated: false,
      searched: 500_000,
      unclassifiedAttempts: 0,
      maximumReturn: undefined,
      seedBudget: 500_000,
      maxRetained: 10_000,
      retained: 3000,
      missingKeys: 1,
      missingProbability: 0.05,
      assignedRtp: 91,
      shortfalls: [
        {
          scope: "whole-range",
          lower: 100n * wagerUnits,
          upper: 5000n * wagerUnits,
          required: { distinctSeeds: 2, grids: 0, patterns: 0, experiences: 0 },
          actual: { distinctSeeds: 0, grids: 0, patterns: 0, experiences: 0 },
        },
      ],
      groups: [
        {
          id: "100000000-5000000000",
          rangeSlot: 5,
          name: "100× to 5,000×",
          retained: 0,
          minimum: 2,
          covered: 0,
          chance: 0.05,
          retentionCap: 2,
          saturatedCount: 0,
          saturated: false,
          buckets: [
            {
              payout: 100n * wagerUnits,
              probability: 0.05,
              retentionCap: 2,
              saturated: false,
              diversity: {
                distinctSeeds: 0,
                grids: 0,
                patterns: 0,
                experiences: 0,
              },
            },
          ],
        },
      ],
    };

    vi.mocked(useLiveGeneration).mockReturnValue({
      job: {
        id: "1".repeat(32),
        state: "failed",
        cursor: 500_000,
        seedCount: 500_000,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: 1_000_000,
        failure: "seed_budget",
      },
      frames: [{ time: 0, segment: 0, report: reportWithMissing }],
      saved: null,
      frozen: null,
      connection: "connected",
      ownerVerified: true,
      segment: 0,
      pressure: false,
      settled: true,
      issue: "",
      busy: false,
      control: vi.fn(),
      reconnect: vi.fn(),
    });

    const resolveSpy = vi
      .spyOn(resolution, "resolveLines")
      .mockResolvedValueOnce({ mathHash: "b".repeat(64) } as Awaited<
        ReturnType<typeof resolution.resolveLines>
      >)
      .mockResolvedValueOnce({ mathHash: hash } as Awaited<
        ReturnType<typeof resolution.resolveLines>
      >);
    const reclassifySpy = vi
      .spyOn(generationClient, "reclassifyGenerationJob")
      .mockResolvedValue({
        id: "5".repeat(32),
        state: "queued",
        cursor: 0,
        seedCount: 500_000,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: null,
        failure: null,
      });

    try {
      render(
        <InspectorShell openInspector={openInspector}>
          <Generate
            draft={editableDraft}
            stage="generate"
            available={["generate", "targets"]}
            openStage={openStage}
            inspect={vi.fn()}
          />
        </InspectorShell>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Drop 100×…" }));
      expect(openInspector).toHaveBeenCalled();
      const confirm = screen.getByRole("region", {
        name: "Confirm target update",
      });
      expect(
        within(confirm).getByText("Zero out 100× and reclassify?"),
      ).toBeVisible();

      // First attempt: mismatched mathHash refuses without editing draft or calling reclassify.
      fireEvent.click(
        within(confirm).getByRole("button", { name: "Apply & reclassify" }),
      );
      await waitFor(() => {
        expect(
          screen.getByText(
            "Game rules changed since this search. Start a new search to apply updated targets.",
          ),
        ).toBeVisible();
      });
      expect(reclassifySpy).not.toHaveBeenCalled();
      expect(editSpy).not.toHaveBeenCalled();

      // Edit in Targets shortcut jumps to the missing payout's band.
      fireEvent.click(
        within(screen.getByRole("complementary")).getByRole("button", {
          name: "Edit in Targets",
        }),
      );
      expect(selectSpy).toHaveBeenCalled();
      expect(openStage).toHaveBeenCalledWith("targets");

      // Second attempt: matching mathHash submits reclassify and edits draft.
      fireEvent.click(
        screen.getByRole("button", { name: "Drop unfound payouts" }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Apply & reclassify" }),
      );
      await waitFor(() => {
        expect(reclassifySpy).toHaveBeenCalledTimes(1);
        expect(editSpy).toHaveBeenCalledTimes(1);
      });
      expect(editSpy).toHaveBeenCalledWith(
        "Drop unfound payouts to match pool",
        expect.any(Function),
      );
    } finally {
      resolveSpy.mockRestore();
      reclassifySpy.mockRestore();
    }
  });

  it.each([
    ["live", 100_000, false, 12, 0, true],
    ["saved", 100_000, false, 12, 0, true],
    ["stopped", 100_000, false, 12, 0, false],
    ["live", 512, false, 12, 0, false],
    ["live", 100_000, true, 12, 0, false],
    ["live", 100_000, false, 0.002, 0, false],
    ["live", 100_000, false, 12, 99_600, false],
  ] as const)(
    "orders %s recovery after %i Orchard seeds (hit: %s, target chance in percent: %s, unclassified: %i)",
    (mode, searched, hasHit, targetChance, unclassifiedAttempts, editFirst) => {
      const targets = orchardFreeSpins.targets;
      mockState.targets = targets;
      const [firstRange, ...otherRanges] = targets.ranges;
      const boundary = 500_000n;
      const anteTargets = {
        ...targets,
        ranges: [
          {
            ...firstRange!,
            upper: boundary,
            share: firstRange!.remainder.share,
            minima: {},
            exacts: [],
          },
          { ...firstRange!, lower: boundary },
          ...otherRanges,
        ],
      };
      const draftValue: LinesDraft = {
        ...orchardFreeSpins,
        awards: orchardFreeSpins.awards.map((award) =>
          award.symbolId === "cherry" && award.count === 3
            ? { ...award, multiplier: "0.2" }
            : award,
        ),
        ...(mode === "saved"
          ? {
              wagerModes: [
                {
                  id: "ante",
                  kind: "ante-bet",
                  label: "Ante",
                  enabled: true,
                  cost: "1500000",
                },
              ],
              activeWagerModeId: "ante",
              wagerTargets: { ante: anteTargets },
            }
          : {}),
      };
      const draft = {
        revision: { get: () => ({ id: 1, value: draftValue }) },
        edit: vi.fn(),
        select: vi.fn(),
      } as unknown as EditorProps<LinesDraft>["draft"];
      const found = hasHit ? 1 : 0;
      const actual = {
        distinctSeeds: found,
        grids: found,
        patterns: found,
        experiences: found,
      };
      const report: GenerationReport = {
        snapshotHash: hash,
        runHash: hash,
        sourceJob: null,
        retentionPolicy: "per-bucket",
        saturated: false,
        searched,
        unclassifiedAttempts,
        maximumReturn: undefined,
        seedBudget: searched,
        maxRetained: 512,
        retained: 200,
        missingKeys: hasHit ? 0 : 1,
        missingProbability: hasHit ? 0 : targetChance,
        assignedRtp: hasHit ? 96 : 96 - targetChance / 2,
        shortfalls: [
          {
            scope: "whole-range",
            lower: 1n,
            upper: 999_999n,
            required: {
              distinctSeeds: 8,
              grids: 0,
              patterns: 0,
              experiences: 0,
            },
            actual,
          },
        ],
        groups: [
          {
            id: "1",
            rangeSlot: 1,
            name: "Below 1×",
            retained: found,
            minimum: 8,
            covered: found,
            chance: targetChance,
            retentionCap: 8,
            saturatedCount: 0,
            saturated: false,
            buckets: [
              {
                payout: 500_000n,
                probability: targetChance,
                retentionCap: 8,
                saturated: false,
                diversity: actual,
              },
            ],
          },
        ],
      };
      const runRef = {
        id: "1".repeat(32),
        inputDigest: hash,
        resultDigest: hash,
      };
      if (mode === "saved") {
        vi.mocked(readLiveGeneration).mockReturnValue(null);
        mockState.selection = {
          ...mockState.selection,
          current: runRef,
          report,
          saved: [runRef],
        };
      } else {
        mockTerminalJob({
          seedCount: searched,
          maxRetained: 512,
          retentionPolicy: "per-bucket",
          reportOverride: report,
          connection: mode === "stopped" ? "stopped" : "connected",
        });
      }
      render(
        <InspectorShell>
          <Generate
            draft={draft}
            stage="generate"
            available={["generate", "targets"]}
            openStage={vi.fn()}
            inspect={vi.fn()}
          />
        </InspectorShell>,
      );

      const command = within(screen.getByRole("main"));
      if (mode === "stopped") {
        expect(
          command.getByText(
            "Seed limit reached: 1 target payout has no seeds yet.",
          ),
        ).toBeVisible();
        expect(
          command.getByRole("button", { name: "Reconnect" }),
        ).toBeVisible();
        expect(command.queryByText(/may be unable/u)).toBeNull();
        return;
      }
      const badge = command.getByRole("button", { name: /shortfall/u });
      expect.soft(badge).toHaveTextContent("1 shortfall");
      fireEvent.click(badge);
      const rail = within(
        screen.getByRole("region", { name: "Search shortfall" }),
      );
      for (const surface of [command, rail]) {
        const actions = surface.getAllByRole("button", {
          name: editFirst
            ? /Edit in Targets|Drop |Extend |Match minima/u
            : /Edit in Targets|Drop |Extend to |Match minima/u,
        });
        if (editFirst) {
          expect(actions.map((button) => button.textContent)).toEqual([
            "Edit in Targets",
            expect.stringMatching(/^Drop /u),
            expect.stringMatching(/^Extend to /u),
            ...(surface === command ? ["Extend budget"] : []),
          ]);
          expect(
            surface.getByText(/may be unable to pay 0\.5×/u),
          ).toBeVisible();
        } else {
          expect(actions[0]).toHaveTextContent(/^Extend to /u);
          expect(surface.queryByText(/may be unable/u)).toBeNull();
        }
      }
      if (editFirst) {
        fireEvent.click(
          command.getByRole("button", { name: "Edit in Targets" }),
        );
        expect(draft.select).toHaveBeenCalledWith({
          kind: "target",
          id: `${mode === "saved" ? 1 : 0}:500000`,
        });
      }
    },
  );

  it("mounts placeholder discovery vessels immediately while a verified live search is running before the first frame arrives", () => {
    const draftValue = { ...orchardFreeSpins, targets: starterMix };
    mockState.targets = starterMix;
    vi.mocked(readLiveGeneration).mockReturnValue({
      id: "6".repeat(32),
      seconds: 60,
      inputDigest: hash,
    });
    vi.mocked(useLiveGeneration).mockReturnValue({
      job: {
        id: "6".repeat(32),
        state: "running",
        cursor: 4096,
        seedCount: 200_000,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: null,
        failure: null,
        roundsPerSecond: 5500,
      },
      frames: [],
      saved: null,
      frozen: null,
      connection: "connected",
      ownerVerified: true,
      segment: 0,
      pressure: false,
      settled: false,
      issue: "",
      busy: false,
      control: vi.fn(),
      reconnect: vi.fn(),
    });

    const draft = {
      revision: { get: () => ({ id: 1, value: draftValue }) },
      edit: vi.fn(),
      select: vi.fn(),
    } as unknown as EditorProps<LinesDraft>["draft"];

    render(
      <InspectorShell openInspector={vi.fn()}>
        <Generate
          draft={draft}
          stage="generate"
          available={["generate", "targets"]}
          openStage={vi.fn()}
          inspect={vi.fn()}
        />
      </InspectorShell>,
    );

    expect(
      screen.getByRole("region", { name: "Recorded discovery" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Payout buckets")).toBeInTheDocument();
    expect(screen.getByTestId("live-cursor")).toHaveTextContent(
      "4,096 / 200,000",
    );
  });
});

describe("Generate result status around a live search", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.targets = starterMix;
    vi.mocked(readLiveGeneration).mockReturnValue({
      id: "1".repeat(32),
      seconds: 60,
      inputDigest: hash,
    });
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
  });

  const value = { ...orchardFreeSpins, targets: starterMix };
  const draft = {
    revision: { get: () => ({ id: 1, value }) },
    edit: vi.fn(),
    select: vi.fn(),
  } as unknown as EditorProps<LinesDraft>["draft"];
  const workspace = () => (
    <InspectorShell>
      <Generate
        draft={draft}
        stage="generate"
        available={["generate"]}
        openStage={vi.fn()}
        inspect={vi.fn()}
      />
    </InspectorShell>
  );

  it("refreshes history when a paused search resumes", () => {
    const refreshHistory = vi.fn();
    Object.assign(mockState.selection, { refreshHistory });
    const job = { seedCount: 1024, maxRetained: 512 };
    mockTerminalJob({
      ...job,
      retentionPolicy: "per-bucket",
      state: "paused",
      failure: null,
    });
    const { rerender } = render(workspace());
    const paused = refreshHistory.mock.calls.length;
    mockTerminalJob({
      ...job,
      retentionPolicy: "per-bucket",
      state: "running",
      failure: null,
    });
    rerender(workspace());
    expect(refreshHistory.mock.calls.length).toBe(paused + 1);
  });

  it("compares only the run it shows", () => {
    const current = vi
      .spyOn(draftIdentity, "currentRunDraft")
      .mockReturnValue(new Promise(() => {}));
    const frozen = { mathHash: hash, payoutPlan: "plan" };
    mockTerminalJob({
      seedCount: 1024,
      maxRetained: 512,
      retentionPolicy: "per-bucket",
    });
    const shown = vi.mocked(useLiveGeneration)(
      { id: "1".repeat(32), seconds: 60, inputDigest: hash },
      "test-owner",
      noopOpen,
    );
    vi.mocked(useLiveGeneration).mockReturnValue({ ...shown, frozen });
    // An earlier result is still selected behind the live search.
    mockState.selection.current = {
      id: "2".repeat(32),
      inputDigest: hash,
      resultDigest: hash,
    };
    mockState.selection.report = shown.frames[0]?.report ?? null;
    Object.assign(mockState.selection, { frozen });
    render(workspace());
    expect(current).toHaveBeenCalledTimes(1);
    current.mockRestore();
  });

  it("uses the run's own wager for saved and live RTP contribution, and shows no percentage while unknown", async () => {
    const buySnapshot = [
      composedMathTag,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      {
        kind: "buy-bonus",
        id: "buy-fs",
        cost: "100000000",
        featureModeId: "free-spins",
      },
    ];
    const buyReport = {
      snapshotHash: hash,
      planHash: hash,
      runHash: hash,
      seedBudget: 100,
      maxRetained: 100,
      searched: 100,
      retained: 10,
      assignedRtp: 96,
      missingKeys: 0,
      missingProbability: 0,
      saturated: false,
      shortfalls: [],
      retentionPolicy: "global-limit",
      groups: [
        {
          id: "96000000",
          rangeSlot: 1,
          name: "96×",
          minimum: 1,
          retained: 10,
          covered: 1,
          chance: 100,
          saturatedCount: 0,
          saturated: false,
          buckets: [
            {
              payout: 96_000_000n,
              probability: 100,
              saturated: false,
              diversity: {
                distinctSeeds: 10,
                grids: 10,
                patterns: 1,
                experiences: 1,
              },
            },
          ],
        },
      ],
    };
    const run = {
      id: "44444444-4444-4444-8444-444444444444",
      inputDigest: hash,
      resultDigest: hash,
    };
    vi.mocked(readLiveGeneration).mockReturnValue(null);
    mockState.selection.current = run;
    mockState.selection.report = buyReport as never;

    let resolvePending: ((value: never) => void) | undefined;
    const pendingInput = new Promise<never>((resolve) => {
      resolvePending = resolve;
    });
    let rejectError!: (reason?: unknown) => void;
    const rejectedInput = new Promise<never>((_, reject) => {
      rejectError = reject;
    });
    const inputSpy = vi
      .spyOn(generationClient, "readGenerationInput")
      .mockReturnValueOnce(pendingInput)
      .mockReturnValueOnce(rejectedInput)
      .mockResolvedValue({
        digest: run.inputDigest,
        data: { snapshot: buySnapshot },
      });

    const rtpRow = () =>
      screen.getAllByText("RTP contribution")[0]!.parentElement!;

    try {
      // Loading wager -> shows "—" (no percentage)
      const loadingView = render(workspace());
      expect(rtpRow()).toHaveTextContent("—");
      expect(rtpRow()).not.toHaveTextContent("%");
      await act(async () => {
        resolvePending!({
          digest: run.inputDigest,
          data: { snapshot: buySnapshot },
        } as never);
        await pendingInput;
      });
      loadingView.unmount();

      // Error / unknown wager -> settle rejection explicitly before asserting "—"
      const unknownView = render(workspace());
      await waitFor(() => expect(inputSpy).toHaveBeenCalledTimes(2));
      await act(async () => {
        rejectError(new Error("unavailable"));
        await rejectedInput.catch(() => undefined);
      });
      expect(rtpRow()).toHaveTextContent("—");
      expect(rtpRow()).not.toHaveTextContent("%");
      unknownView.unmount();

      // Resolved 100x Buy Bonus saved run viewed from 1x Base draft -> 96%, never 9,600%
      const savedView = render(workspace());
      await waitFor(() => {
        expect(rtpRow()).toHaveTextContent("96%");
        expect(rtpRow()).not.toHaveTextContent("9,600%");
      });
      savedView.unmount();

      // Live running 100x Buy Bonus job viewed from 1x Base draft -> 96%, never 9,600%
      mockState.selection.current = null;
      mockState.selection.report = null;
      vi.mocked(readLiveGeneration).mockReturnValue({
        id: "55555555-5555-4555-8555-555555555555",
        seconds: 60,
        inputDigest: hash,
      });
      mockTerminalJob({
        seedCount: 100,
        maxRetained: 100,
        retentionPolicy: "global-limit",
        state: "running",
        failure: null,
        reportOverride: buyReport as never,
      });
      render(workspace());
      await waitFor(() => {
        expect(rtpRow()).toHaveTextContent("96%");
        expect(rtpRow()).not.toHaveTextContent("9,600%");
      });
    } finally {
      inputSpy.mockRestore();
    }
  });
});
