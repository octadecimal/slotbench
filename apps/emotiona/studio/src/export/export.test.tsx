import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Fragment, useLayoutEffect } from "react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDraftRuns, DraftRunsProvider } from "../runs/draft-runs";
import type { SavedGenerationRun } from "../runs/selection";
import { sectionChangeIsAutomatic } from "../model/automatic-section";
import { createStudioDraft } from "../model/draft";
import { exportView } from "../model/export-view";
import { decodeLinesDraft } from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import type { Stage, StudioRegistry, StudioSource } from "../model/registry";
import { StudioShell, useDraftMenuLayout } from "../studio/shell";
import { useReportDraftConflict } from "../studio/shell/draft-menu";
import { currentRunDraft, readRunDraft } from "../runs/draft-identity";
import { phoneMediaQuery } from "../stage-kit/sticky-chrome";
import { themePresets, withThemeKit } from "../model/theme-kit";
import type { TourStepContext } from "../stage-kit/signals";
import { exportReplaySteps } from "../tour/export-tours";
import type { Readiness, Replay } from "./client";
import { Export } from "./export";
import { openingEventIndex } from "./round";
import type { ParSheet } from "./par-sheet-client";

const digest = "a".repeat(64);
const sampleRun: SavedGenerationRun = {
  id: "0123456789abcdef0123456789abcdef",
  inputDigest: "b".repeat(64),
  resultDigest: "c".repeat(64),
};

const mocks = vi.hoisted(() => ({
  selection: null as {
    owner: string;
    current: SavedGenerationRun | null;
    report: null;
    saved: readonly SavedGenerationRun[];
    select: ReturnType<typeof vi.fn>;
    remember: ReturnType<typeof vi.fn>;
  } | null,
  reviewRun: vi.fn(),
  readReplay: vi.fn(),
  downloadPackage: vi.fn(),
  readGenerationInput: vi.fn(),
  fetchParSheet: vi.fn(),
}));

vi.mock("../runs/selection", () => ({
  useGenerationSelection: () => mocks.selection,
}));

vi.mock("../runs/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../runs/client")>();
  return {
    ...actual,
    readGenerationInput: (...args: unknown[]) =>
      mocks.readGenerationInput(...args) as Promise<unknown>,
  };
});

vi.mock("./client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./client")>();
  return {
    ...actual,
    reviewRun: (...args: unknown[]) =>
      mocks.reviewRun(...args) as Promise<Readiness>,
    readReplay: (...args: unknown[]) =>
      mocks.readReplay(...args) as Promise<Replay>,
    downloadPackage: (...args: unknown[]) =>
      mocks.downloadPackage(...args) as Promise<void>,
  };
});

vi.mock("./par-sheet-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./par-sheet-client")>();
  return {
    ...actual,
    fetchParSheet: (...args: unknown[]) =>
      mocks.fetchParSheet(...args) as Promise<{
        sheet: ParSheet;
        etag: string;
      }>,
  };
});

const originalMatchMedia = Object.getOwnPropertyDescriptor(
  window,
  "matchMedia",
);

function setPhoneViewport(phone: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      matches: query === phoneMediaQuery ? phone : false,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => true,
    }),
  });
}

vi.mock("../runs/draft-identity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../runs/draft-identity")>();
  return {
    ...actual,
    currentRunDraft: vi.fn(actual.currentRunDraft),
    readRunDraft: vi.fn(actual.readRunDraft),
  };
});

/** A game menu that answers Save and download with `save`. */
function FakeSave({ save }: { save: () => Promise<"saved" | "failed"> }) {
  const { draftSaveRequest } = useDraftMenuLayout();
  useLayoutEffect(() => {
    if (draftSaveRequest) draftSaveRequest.current = save;
  });
  return null;
}

function FakeConflict() {
  useReportDraftConflict(true, "Saved elsewhere.");
  return null;
}

function makeReadiness(overrides: Partial<Readiness> = {}): Readiness {
  return {
    blocked: { verified: null, development: null },
    revision: "rev0123456789",
    mathHash: digest,
    runHash: digest,
    distributionHash: null,
    planHash: digest,
    evaluatorVersion: 1,
    wager: 1_000_000n,
    requiredEventCapabilities: [],
    streamVersion: 1,
    rounds: [
      { ordinal: 0, payout: "0" },
      { ordinal: 18492, payout: "5000000" },
    ],
    cap: "5000000000",
    maximum: "5000000",
    coverageComplete: true,
    missing: { numerator: "0", denominator: "1" },
    retainedMass: { numerator: "1", denominator: "1" },
    missingPayouts: [],
    assignedRtp: { numerator: "96", denominator: "100" },
    assignedHitRate: { numerator: "35", denominator: "100" },
    plannedRtp: { numerator: "96", denominator: "100" },
    plannedHitRate: { numerator: "35", denominator: "100" },
    shortfalls: [],
    definition: [],
    baseDefinition: [],
    maximumReturnPolicy: undefined,
    targets: { settings: { retentionPolicy: "per-bucket" } },
    retentionPolicy: "per-bucket",
    samplePool: [{ ordinal: 18492, payout: "5000000" }],
    payoutWeights: [],
    developmentGaps: [],
    checkpointSha256: digest,
    visualKitAvailable: false,
    visualKitAssetCount: 0,
    ...overrides,
  };
}

function makeReplay(): Replay {
  const columns = [
    ["cherry", "diamond", "lemon"],
    ["lemon", "diamond", "bell"],
    ["star", "diamond", "cherry"],
    ["cherry", "bell", "seven"],
    ["bell", "lemon", "diamond"],
  ];
  return {
    raw: {
      events: [
        { sequence: 0, payload: { kind: "round-started" }, runningTotal: "0" },
        {
          sequence: 1,
          payload: { kind: "grid-revealed", stops: [0, 0, 0, 0, 0], columns },
          runningTotal: "0",
        },
        {
          sequence: 2,
          payload: {
            kind: "win-rules-evaluated",
            candidates: [
              {
                id: "middle",
                disposition: "accepted",
                positions: [
                  [0, 1],
                  [1, 1],
                  [2, 1],
                ],
              },
            ],
          },
          runningTotal: "0",
        },
        {
          sequence: 3,
          payload: {
            kind: "award-applied",
            id: "middle",
            requested: "5000000",
          },
          delta: "5000000",
          runningTotal: "5000000",
        },
        {
          sequence: 4,
          payload: { kind: "round-completed", reason: "finished" },
          runningTotal: "5000000",
        },
      ],
    },
    events: [
      {
        sequence: 0,
        modePath: ["base"],
        delta: 0n,
        runningTotal: 0n,
        payload: { kind: "round-started" },
      },
      {
        sequence: 1,
        modePath: ["base"],
        delta: 0n,
        runningTotal: 0n,
        payload: { kind: "grid-revealed", stops: [0, 0, 0, 0, 0], columns },
      },
      {
        sequence: 2,
        modePath: ["base"],
        delta: 0n,
        runningTotal: 0n,
        payload: {
          kind: "win-rules-evaluated",
          candidates: [
            {
              id: "middle",
              ruleId: "lines",
              lineId: "middle",
              symbolId: "diamond",
              base: 5_000_000n,
              bonuses: [],
              multiplier: 1n,
              disposition: "accepted",
              amount: 5_000_000n,
              positions: [
                [0, 1],
                [1, 1],
                [2, 1],
              ],
            },
          ],
        },
      },
      {
        sequence: 3,
        modePath: ["base"],
        delta: 5_000_000n,
        runningTotal: 5_000_000n,
        payload: {
          kind: "award-applied",
          id: "middle",
          requested: 5_000_000n,
        },
      },
      {
        sequence: 4,
        modePath: ["base"],
        delta: 0n,
        runningTotal: 5_000_000n,
        payload: { kind: "round-completed", reason: "finished" },
      },
    ],
  };
}

function makeSampleSheet(scope: ParSheet["scope"]): ParSheet {
  return {
    schemaVersion: 1,
    scope,
    options: {
      includeReelStrips: false,
      includePayoutLedger: false,
      includeVisualKit: false,
    },
    metadata: {
      title: "Orchard Lines",
      definitionId: "orchard-lines",
      baseModeId: "base",
      mathHash: digest,
      ...(scope !== "draft-spec" ? { planHash: digest, runHash: digest } : {}),
      evaluatorVersion: 1,
      streamVersion: 1,
      requiredEventCapabilities: [],
      dimensions: { reels: 5, rows: 3 },
      cap: "5000000000",
      capMultiple: "5000×",
    },
    modes: [
      {
        modeId: "base",
        isBase: true,
        inheritance: {
          symbols: "base",
          source: "base",
          lines: "base",
          awards: "base",
          winRules: "base",
        },
        symbols: ["cherry"],
        source: {
          kind: "cyclic",
          stripLengths: [4, 4, 4, 4, 4],
          totalCycle: "1024",
          symbolMatrix: [],
        },
        paytable: [],
        lines: [],
      },
    ],
    features: [],
    natural: {
      status: "combination-limit-exceeded",
      combinations: "1024",
      limit: 100,
    },
  };
}

function renderExportShell(
  onStage = vi.fn(),
  existingDraft = createStudioDraft(
    decodeLinesDraft(orchardLines),
    decodeLinesDraft,
    "base",
  ),
  wrapper: ComponentType<{ children: ReactNode }> = Fragment,
  savedHistory?: ReactNode,
) {
  const draft = existingDraft;
  const source: StudioSource = {
    id: "orchard-lines",
    name: "Orchard Lines",
    label: "Start 5×3 Lines",
    kind: "template",
    input: () => orchardLines,
  };
  const registry: StudioRegistry<LinesDraft> = {
    capabilities: new Set(["lines-export", "lines-generation"]),
    decode: decodeLinesDraft,
    modes: () => [],
    sources: [source],
    editors: {
      export: { requires: ["lines-export"], View: Export },
      generate: { requires: ["lines-generation"], View: () => <p>Generate</p> },
    },
    panels: {
      inspector: () => <p>Fallback inspector</p>,
      preview: () => <p>Preview body</p>,
    },
    playtest: () => <p>Playtest workspace</p>,
  };
  const renderElement = (stage: Stage = "export", saved = false) => (
    <StudioShell
      available={["generate", "export"]}
      draft={draft}
      registry={registry}
      source={source}
      modes={[]}
      stage={stage}
      visible
      onStage={onStage}
      exitButton={null}
      saved={saved}
      {...(savedHistory ? { savedHistory } : {})}
    />
  );
  return { ...render(renderElement(), { wrapper }), draft, renderElement };
}

beforeEach(() => {
  setPhoneViewport(false);
  mocks.selection = {
    owner: "test",
    current: sampleRun,
    report: null,
    saved: [sampleRun],
    select: vi.fn(),
    remember: vi.fn(),
  };
  mocks.readGenerationInput.mockRejectedValue(new Error("unavailable"));
  mocks.reviewRun.mockResolvedValue(makeReadiness());
  mocks.readReplay.mockResolvedValue(makeReplay());
  mocks.downloadPackage.mockReset().mockResolvedValue(undefined);
  mocks.fetchParSheet.mockImplementation((target: { kind: string }) =>
    Promise.resolve({
      sheet: makeSampleSheet(
        target.kind === "draft" ? "draft-spec" : "verified-run",
      ),
      etag: digest,
    }),
  );
});

afterEach(() => {
  if (originalMatchMedia) {
    Object.defineProperty(window, "matchMedia", originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, "matchMedia");
  }
  vi.clearAllMocks();
});

describe("Export single right-rail, Readiness split, Package cards, and SVG Round Replay", () => {
  it("mounts a single right-rail prompt when no run is selected", () => {
    mocks.selection = {
      owner: "test",
      current: null,
      report: null,
      saved: [],
      select: vi.fn(),
      remember: vi.fn(),
    };
    renderExportShell();
    expect(screen.getAllByRole("complementary")).toHaveLength(1);
    const aside = screen.getByRole("complementary", {
      name: "Export settings",
    });
    expect(
      within(aside).getByText(/Select a retained Generation run/u),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Verify and download" }),
    ).toBeNull();
  });

  it("shows the verdict and checks, and preserves package options across rail close", async () => {
    const user = userEvent.setup();
    renderExportShell();

    expect(
      await screen.findByRole("heading", { name: "Verified" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "Checks" })).toBeVisible();
    expect(screen.getAllByRole("complementary")).toHaveLength(1);

    const aside = screen.getByRole("complementary", {
      name: "Export settings",
    });
    expect(
      within(aside).getByRole("radio", { name: "Verified" }),
    ).toBeChecked();

    await user.click(within(aside).getByRole("radio", { name: "Development" }));
    await user.click(
      within(aside).getByRole("checkbox", { name: "Math report" }),
    );
    expect(
      within(aside).getByRole("radio", { name: "Development" }),
    ).toBeChecked();
    expect(
      within(aside).getByRole("checkbox", { name: "Math report" }),
    ).not.toBeChecked();

    // Closing the right rail and reopening preserves kind and options.
    await user.click(
      within(aside).getByRole("button", { name: "Close Export settings" }),
    );
    expect(screen.queryByRole("complementary")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Inspector" }));
    const reopened = screen.getByRole("complementary", {
      name: "Export settings",
    });
    expect(
      within(reopened).getByRole("radio", { name: "Development" }),
    ).toBeChecked();
    expect(
      within(reopened).getByRole("checkbox", { name: "Math report" }),
    ).not.toBeChecked();

    // Clicking Inspect package -> opens Package contents with clickable { } file cards and preserves version 8.
    await user.click(
      screen.getByRole("button", { name: /^Inspect package$/u }),
    );
    expect(
      screen.getByRole("heading", { name: "Package contents" }),
    ).toBeVisible();
    expect(screen.getByText(/"version": 8/u)).toBeVisible();
    // Math report was unchecked so math-report.json is excluded.
    expect(
      screen.queryByRole("button", { name: /math-report\.json/u }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: /pool\.ndjson/u }));
    expect(
      within(
        screen.getByRole("complementary", { name: "Export settings" }),
      ).getByRole("heading", { name: "pool.ndjson" }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "pool.ndjson", level: 3 }),
    ).toBeVisible();
  });

  it("renders Incomplete and Invalid status headings and blocks invalid downloads", async () => {
    const onStage = vi.fn();
    mocks.reviewRun.mockResolvedValueOnce(
      makeReadiness({
        blocked: {
          verified: "Distinct seeds fall short.",
          development: null,
        },
      }),
    );
    const { unmount } = renderExportShell(onStage);
    expect(
      await screen.findByRole("heading", { name: "Incomplete" }),
    ).toBeVisible();
    const reviewMissing = screen.getByRole("button", {
      name: "Review missing seeds →",
    });
    expect(reviewMissing).toBeVisible();
    const user = userEvent.setup();
    await user.click(reviewMissing);
    expect(onStage).toHaveBeenCalledWith("generate");
    unmount();

    mocks.reviewRun.mockResolvedValueOnce(
      makeReadiness({
        blocked: {
          verified: "Uncovered payout.",
          development: "Uncovered payout.",
        },
        coverageComplete: false,
      }),
    );
    renderExportShell();
    expect(
      await screen.findByRole("heading", { name: "Invalid" }),
    ).toBeVisible();
    expect(screen.getByText("Both package types are blocked.")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Verify and download" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Go to Generate" }),
    ).toBeEnabled();
  });

  it.each([
    { outcome: "saved", label: "Verify and download", downloads: 1 },
    { outcome: "failed", label: "Save and download", downloads: 0 },
  ] as const)(
    "saves before downloading and stops when the save $outcome",
    async ({ outcome, downloads }) => {
      const save = vi.fn(() => Promise.resolve(outcome));
      function FakeHistory() {
        const { draftSaveRequest } = useDraftMenuLayout();
        useLayoutEffect(() => {
          if (draftSaveRequest) draftSaveRequest.current = save;
        });
        return null;
      }
      const user = userEvent.setup();
      renderExportShell(vi.fn(), undefined, Fragment, <FakeHistory />);
      await screen.findByText("Save to download");
      await user.click(
        screen.getByRole("button", { name: "Save and download" }),
      );
      expect(save).toHaveBeenCalledOnce();
      expect(mocks.downloadPackage).toHaveBeenCalledTimes(downloads);
      if (outcome === "failed") {
        expect(screen.getByText("The draft did not save")).toBeVisible();
      } else {
        expect(screen.getByText("Package download started")).toBeVisible();
      }
    },
  );

  it("keeps the save and offers a retry when the check fails", async () => {
    mocks.downloadPackage.mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    renderExportShell();
    await screen.findByRole("heading", { name: "Verified" });
    await user.click(
      screen.getByRole("button", { name: "Verify and download" }),
    );
    expect(screen.getByText("The package did not download")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry download" }));
    expect(screen.getByText("Package download started")).toBeVisible();
  });

  it("passes the natural-limit check when the retained maximum exceeds the threshold", async () => {
    mocks.reviewRun.mockResolvedValueOnce(
      makeReadiness({
        maximumReturnPolicy: { version: 1, kind: "natural-limit" },
        maximum: "5500000000",
      }),
    );
    const user = userEvent.setup();
    renderExportShell();

    const label = await screen.findByText("Maximum return");
    const row = label.closest("summary")!;
    expect(within(row).getByRole("img", { name: "Passed" })).toBeVisible();
    expect(row).toHaveTextContent(/threshold/u);
    await user.click(label);
    expect(screen.getByText(/awards .+ exceed .+ threshold/iu)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Verify and download" }),
    ).toBeEnabled();
  });

  it.each([
    { maximum: "5500000000", status: "Failed" },
    { maximum: null, status: "Not run" },
  ])(
    "reports $status for the hard-stop maximum $maximum",
    async ({ maximum, status }) => {
      mocks.reviewRun.mockResolvedValueOnce(
        makeReadiness({
          maximum,
          ...(maximum === null ? { rounds: [] } : {}),
          blocked: {
            verified: "Run did not pass validation.",
            development: "Run did not pass validation.",
          },
        }),
      );
      renderExportShell();

      const label = await screen.findByText("Maximum return");
      const row = label.closest("summary")!;
      expect(within(row).getByRole("img", { name: status })).toBeVisible();
      expect(row).toHaveTextContent(
        maximum === null ? "No retained rounds" : /cap/u,
      );
      expect(
        screen.getByRole("button", { name: "Go to Generate" }),
      ).toBeEnabled();
    },
  );

  it.each(["Playtest", "Generate"] as const)(
    "cancels verification on %s and isolates a late failure from the retry",
    async (destination) => {
      let rejectFirst!: (error: Error) => void;
      mocks.downloadPackage
        .mockReturnValueOnce(
          new Promise<void>((_, reject) => {
            rejectFirst = reject;
          }),
        )
        .mockReturnValueOnce(new Promise<void>(() => {}));
      const user = userEvent.setup();
      const { rerender, renderElement } = renderExportShell();
      const download = () =>
        screen.findByRole("button", { name: "Verify and download" });
      await user.click(await download());
      expect(
        screen.getByRole("button", { name: "Verifying package…" }),
      ).toBeDisabled();
      const firstSignal = mocks.downloadPackage.mock
        .calls[0]?.[4] as AbortSignal;
      expect(firstSignal.aborted).toBe(false);

      async function leaveAndReturn(signal: AbortSignal) {
        if (destination === "Playtest") {
          await user.click(
            screen.getByRole("button", { name: "Playtest run" }),
          );
          expect(screen.getByText("Playtest workspace")).toBeVisible();
          expect(signal.aborted).toBe(true);
          await user.click(screen.getByRole("button", { name: "Export" }));
        } else {
          rerender(renderElement("generate"));
          expect(signal.aborted).toBe(true);
          rerender(renderElement());
        }
      }

      await leaveAndReturn(firstSignal);
      expect(await download()).toBeEnabled();
      await user.click(await download());
      const retrySignal = mocks.downloadPackage.mock
        .calls[1]?.[4] as AbortSignal;
      expect(retrySignal.aborted).toBe(false);
      await act(async () => {
        rejectFirst(new Error("Late verification failure"));
        await Promise.resolve();
      });
      expect(
        screen.queryByText("Late verification failure"),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Verifying package…" }),
      ).toBeDisabled();
      await leaveAndReturn(retrySignal);
      await user.click(await download());
      expect(mocks.downloadPackage).toHaveBeenCalledTimes(3);
      expect(screen.getByText("Archive reopened")).toBeVisible();
      expect(await download()).toBeEnabled();
    },
  );

  it("rewinds a finished replay when the tour opens", async () => {
    const user = userEvent.setup();
    renderExportShell();
    await screen.findByRole("heading", { name: "Verified" });
    await user.click(screen.getByRole("button", { name: "Round replay" }));
    const slider = await screen.findByRole("slider", {
      name: "Event position",
    });
    const next = screen.getByRole("button", { name: "Next →" });
    for (let step = 2; step < makeReplay().events.length; step++)
      await user.click(next);
    const ctx = {
      resolveTarget: (selector: string) =>
        document.querySelector<HTMLElement>(selector),
    } as TourStepContext;
    await act(async () => {
      await exportReplaySteps[0]?.before?.(ctx, new AbortController().signal);
    });
    expect(slider).toHaveValue("0");
    expect(next).toBeEnabled();
  });

  it("looks up an exact seed and distinguishes it from a payout exclusion", async () => {
    const user = userEvent.setup();
    renderExportShell();
    await screen.findByRole("heading", { name: "Verified" });
    await user.click(screen.getByRole("button", { name: "Round replay" }));
    await user.click(
      await screen.findByRole("button", { name: /^Round #18492/u }),
    );
    const search = screen.getByRole("searchbox", { name: "Seed number" });
    await user.type(search, "8492");
    expect(screen.getByText("Seed 8492 is not in this run.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    await user.type(search, "#00018492");
    const matches = screen.getByRole("group", { name: "Matching rounds" });
    expect(within(matches).getAllByRole("button")).toHaveLength(1);
    await user.selectOptions(
      screen.getByLabelText("Payout", { exact: true }),
      "zero",
    );
    expect(
      screen.getByText("Seed 18492 is outside the selected payout filter."),
    ).toBeVisible();
  });

  it("renders SVG Round Replay grid, numbered events, and steps smoothly on phones without modal lockup", async () => {
    setPhoneViewport(true);
    const user = userEvent.setup();
    renderExportShell();

    expect(
      await screen.findByRole("heading", { name: "Verified" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Round replay" }));
    expect(
      await screen.findByRole("button", { name: /^Round #18492/u }),
    ).toBeVisible();

    // The round opens on its first grid. Stepping does not open the phone sheet.
    const nextButton = screen.getByRole("button", { name: "Next →" });
    expect(screen.queryByRole("dialog")).toBeNull();
    const grid = screen.getByRole("table", { name: "Revealed grid" });
    expect(grid.querySelectorAll("svg")).toHaveLength(15);

    // Step to award-applied (event index 3) and verify winning tiles are highlighted.
    await user.click(nextButton);
    await user.click(nextButton);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(grid.querySelectorAll('[data-win="true"]')).toHaveLength(3);
    expect(screen.getByText(/Running total 5×/u)).toBeVisible();

    // Tapping a numbered event button explicitly opens the phone modal Event inspector with JSON payload.
    const eventsGroup = screen.getByRole("group", { name: "Event stream" });
    await user.click(
      within(eventsGroup).getByRole("button", { name: /04.*Award applied/u }),
    );
    const dialog = screen.getByRole("dialog", { name: "Event inspector" });
    expect(dialog).toBeVisible();
    expect(within(dialog).getByText(/"award-applied"/u)).toBeVisible();
    expect(within(dialog).getByText("Middle", { exact: true })).toBeVisible();
    expect(
      within(dialog).getByText("Diamond · 3 matched cells · 5×"),
    ).toBeVisible();

    // View package button switches to Package (updating the sheet to Export settings);
    // closing the sheet reveals events.ndjson selected in Package contents.
    await user.click(
      within(dialog).getByRole("button", { name: "View package" }),
    );
    const settingsDialog = screen.getByRole("dialog", {
      name: "Export settings",
    });
    expect(settingsDialog).toBeVisible();
    expect(
      within(settingsDialog).getByRole("heading", { name: "events.ndjson" }),
    ).toBeVisible();
    await user.click(
      within(settingsDialog).getByRole("button", { name: "Done" }),
    );
  });

  it("offers the visual kit only when the run has one, and downloads and previews a v9 package", async () => {
    const user = userEvent.setup();
    mocks.selection = {
      owner: "test",
      current: sampleRun,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    mocks.downloadPackage.mockResolvedValue(undefined);
    mocks.reviewRun.mockResolvedValue(makeReadiness());
    const { unmount } = renderExportShell();

    const unavailable = await screen.findByRole("checkbox", {
      name: "Visual kit",
    });
    expect(unavailable).toBeDisabled();
    expect(unavailable).not.toBeChecked();
    expect(unavailable).toHaveAccessibleDescription(/saved game/iu);
    unmount();

    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ visualKitAvailable: true, visualKitAssetCount: 4 }),
    );
    renderExportShell();
    const toggle = await screen.findByRole("checkbox", { name: "Visual kit" });
    expect(toggle).toBeEnabled();
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/4 artwork files/u);

    await user.click(screen.getByRole("button", { name: "Package" }));
    const files = screen.getByRole("group", { name: "Package files" });
    expect(within(files).queryByText("visual-kit.json")).toBeNull();
    await user.click(
      within(
        screen.getByRole("tablist", { name: "Export inspector view" }),
      ).getByRole("tab", { name: "Package" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Visual kit" }));
    expect(within(files).getByText("visual-kit.json")).toBeVisible();
    expect(screen.getByText(/"version": 9/u)).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: "Verify and download" }),
    );
    expect(mocks.downloadPackage).toHaveBeenCalledWith(
      sampleRun,
      "test",
      "verified",
      { mathReport: true, replayEvidence: true, visualKit: true },
      expect.any(AbortSignal),
    );
  });

  it("offers the visual kit in place once the run has its game", async () => {
    const user = userEvent.setup();
    mocks.selection = {
      owner: "test",
      current: sampleRun,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    mocks.reviewRun.mockResolvedValue(makeReadiness());
    const runs = createDraftRuns();
    await runs.track(sampleRun.id, () => Promise.resolve());
    renderExportShell(undefined, undefined, ({ children }) => (
      <DraftRunsProvider value={runs}>{children}</DraftRunsProvider>
    ));
    const mathReport = await screen.findByRole("checkbox", {
      name: "Math report",
    });
    await user.click(mathReport);
    expect(mathReport).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Visual kit" })).toBeDisabled();

    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ visualKitAvailable: true, visualKitAssetCount: 4 }),
    );
    act(() => {
      runs.claim("test", "game", () =>
        Promise.resolve(new Map([[sampleRun.id, "linked" as const]])),
      );
    });
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Visual kit" }),
      ).toBeEnabled(),
    );
    expect(mathReport).toBeInTheDocument();
    expect(mathReport).not.toBeChecked();
    localStorage.clear();
  });

  it("drops a chosen visual kit when a recheck says it is no longer available", async () => {
    const user = userEvent.setup();
    mocks.selection = {
      owner: "test",
      current: sampleRun,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    mocks.downloadPackage.mockResolvedValue(undefined);
    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ visualKitAvailable: true, visualKitAssetCount: 4 }),
    );
    const runs = createDraftRuns();
    const otherRunA = "11111111111111111111111111111111";
    const otherRunB = "22222222222222222222222222222222";
    await runs.track(otherRunA, () => Promise.resolve());
    renderExportShell(undefined, undefined, ({ children }) => (
      <DraftRunsProvider value={runs}>{children}</DraftRunsProvider>
    ));

    // Switch to Package view and choose the visual kit while available.
    expect(
      await screen.findByRole("checkbox", { name: "Visual kit" }),
    ).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Package" }));
    const files = screen.getByRole("group", { name: "Package files" });
    await user.click(
      within(
        screen.getByRole("tablist", { name: "Export inspector view" }),
      ).getByRole("tab", { name: "Package" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Visual kit" }));
    expect(screen.getByRole("checkbox", { name: "Visual kit" })).toBeChecked();
    expect(within(files).getByText("visual-kit.json")).toBeVisible();
    expect(screen.getByText(/"version": 9/u)).toBeVisible();

    // Recheck returns without a visual kit: checkbox, file list, preview, and download must agree.
    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ visualKitAvailable: false, visualKitAssetCount: 0 }),
    );
    act(() => {
      runs.claim("test", "game", (_gameId, ids) =>
        Promise.resolve(new Map(ids.map((id) => [id, "linked" as const]))),
      );
    });
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Visual kit" }),
      ).not.toBeChecked(),
    );
    expect(screen.getByRole("checkbox", { name: "Visual kit" })).toBeDisabled();
    expect(
      screen.getByRole("checkbox", { name: "Visual kit" }),
    ).not.toBeChecked();
    expect(within(files).queryByText("visual-kit.json")).toBeNull();
    expect(screen.queryByText(/"version": 9/u)).toBeNull();
    expect(screen.getByText(/"version": 8/u)).toBeVisible();

    await user.click(
      screen.getByRole("button", { name: "Verify and download" }),
    );
    await waitFor(() =>
      expect(mocks.downloadPackage).toHaveBeenCalledWith(
        sampleRun,
        "test",
        "verified",
        { mathReport: true, replayEvidence: true, visualKit: false },
        expect.any(AbortSignal),
      ),
    );
    expect(await screen.findByText("Package download started")).toBeVisible();

    // A later recheck with a visual kit available again must not resurrect the cleared choice.
    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ visualKitAvailable: true, visualKitAssetCount: 4 }),
    );
    await act(async () => {
      await runs.track(otherRunB, () => Promise.resolve());
    });
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Visual kit" }),
      ).toBeEnabled(),
    );
    expect(
      screen.getByRole("checkbox", { name: "Visual kit" }),
    ).not.toBeChecked();
    expect(within(files).queryByText("visual-kit.json")).toBeNull();
    expect(screen.queryByText(/"version": 9/u)).toBeNull();
    expect(screen.getByText(/"version": 8/u)).toBeVisible();
    localStorage.clear();
  });

  it("cancels an in-flight visual kit save or download when a recheck drops availability", async () => {
    const user = userEvent.setup();
    mocks.selection = {
      owner: "test",
      current: sampleRun,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };

    // Case 1: availability disappears while a Save and download is waiting for save().
    let finishSave: ((outcome: "saved" | "failed") => void) | undefined;
    const save = vi.fn(
      () =>
        new Promise<"saved" | "failed">((resolve) => {
          finishSave = resolve;
        }),
    );
    mocks.downloadPackage.mockResolvedValue(undefined);
    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ visualKitAvailable: true, visualKitAssetCount: 4 }),
    );
    const saveRuns = createDraftRuns();
    await saveRuns.track("33333333333333333333333333333333", () =>
      Promise.resolve(),
    );
    const { unmount } = renderExportShell(
      vi.fn(),
      undefined,
      ({ children }) => (
        <DraftRunsProvider value={saveRuns}>{children}</DraftRunsProvider>
      ),
      <FakeSave save={save} />,
    );
    const saveKit = await screen.findByRole("checkbox", { name: "Visual kit" });
    await user.click(saveKit);
    expect(saveKit).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save and download" }));
    expect(save).toHaveBeenCalledOnce();

    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ visualKitAvailable: false, visualKitAssetCount: 0 }),
    );
    act(() => {
      saveRuns.claim("test", "game", (_gameId, ids) =>
        Promise.resolve(new Map(ids.map((id) => [id, "linked" as const]))),
      );
    });
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Visual kit" }),
      ).not.toBeChecked(),
    );
    expect(screen.getByRole("checkbox", { name: "Visual kit" })).toBeDisabled();
    await act(async () => {
      finishSave?.("saved");
      await Promise.resolve();
    });
    expect(mocks.downloadPackage).not.toHaveBeenCalled();
    expect(screen.queryByText("Package download started")).toBeNull();
    unmount();

    // Case 2: availability disappears while downloadPackage() is in flight.
    let capturedSignal: AbortSignal | undefined;
    let finishDownload: (() => void) | undefined;
    mocks.downloadPackage.mockImplementationOnce(
      (
        _run: unknown,
        _owner: unknown,
        _kind: unknown,
        _options: unknown,
        signal: AbortSignal,
      ) => {
        capturedSignal = signal;
        return new Promise<void>((resolve) => {
          finishDownload = resolve;
        });
      },
    );
    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ visualKitAvailable: true, visualKitAssetCount: 4 }),
    );
    const dlRuns = createDraftRuns();
    await dlRuns.track("44444444444444444444444444444444", () =>
      Promise.resolve(),
    );
    renderExportShell(undefined, undefined, ({ children }) => (
      <DraftRunsProvider value={dlRuns}>{children}</DraftRunsProvider>
    ));
    const dlKit = await screen.findByRole("checkbox", { name: "Visual kit" });
    await user.click(dlKit);
    await user.click(
      screen.getByRole("button", { name: "Verify and download" }),
    );
    await waitFor(() => expect(capturedSignal).toBeDefined());
    expect(capturedSignal?.aborted).toBe(false);

    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ visualKitAvailable: false, visualKitAssetCount: 0 }),
    );
    act(() => {
      dlRuns.claim("test", "game", (_gameId, ids) =>
        Promise.resolve(new Map(ids.map((id) => [id, "linked" as const]))),
      );
    });
    await waitFor(() => expect(capturedSignal?.aborted).toBe(true));

    // Late resolution of the cancelled request must not report the obsolete package as downloaded.
    await act(async () => {
      finishDownload?.();
      await Promise.resolve();
    });
    expect(screen.queryByText("Package download started")).toBeNull();
    const retry = screen.getByRole("button", { name: "Verify and download" });
    expect(retry).toBeEnabled();

    // Pressing download again sends visualKit: false and completes cleanly.
    mocks.downloadPackage.mockResolvedValueOnce(undefined);
    await user.click(retry);
    await waitFor(() =>
      expect(mocks.downloadPackage).toHaveBeenLastCalledWith(
        sampleRun,
        "test",
        "verified",
        { mathReport: true, replayEvidence: true, visualKit: false },
        expect.any(AbortSignal),
      ),
    );
    expect(await screen.findByText("Package download started")).toBeVisible();
    localStorage.clear();
  });

  it("themes the Round Replay grid from the draft's theme kit only when one is set", async () => {
    const user = userEvent.setup();
    mocks.selection = {
      owner: "test",
      current: sampleRun,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    mocks.reviewRun.mockResolvedValue(makeReadiness());
    mocks.readReplay.mockResolvedValue(makeReplay());

    const { unmount } = renderExportShell();
    await user.click(
      await screen.findByRole("button", { name: "Round replay" }),
    );
    const plain = await screen.findByRole("table", { name: "Revealed grid" });
    expect(plain).not.toHaveAttribute("data-symbol-frame");
    expect(plain).not.toHaveAttribute("data-badge-style");
    unmount();

    renderExportShell(
      vi.fn(),
      createStudioDraft(
        withThemeKit(
          decodeLinesDraft(orchardLines),
          themePresets["neon-arcade"],
        ),
        decodeLinesDraft,
        "base",
      ),
    );
    await user.click(
      await screen.findByRole("button", { name: "Round replay" }),
    );
    expect(
      await screen.findByRole("table", { name: "Revealed grid" }),
    ).toHaveAttribute("data-symbol-frame", "sharp");
    await user.click(screen.getByRole("button", { name: "Restart" }));
    expect(
      screen.getByText("No grid yet").closest(".studio-export-grid"),
    ).toHaveAttribute("data-symbol-frame", "sharp");
    await user.click(screen.getByRole("button", { name: "Next →" }));
    const themed = screen.getByRole("table", { name: "Revealed grid" });
    expect(themed).toHaveAttribute("data-symbol-frame", "sharp");
    expect(themed).toHaveAttribute("data-badge-style", "outline");
    expect(themed.style.getPropertyValue("--tk-reel-bg")).toBe("#090614");
    expect(themed.style.getPropertyValue("--export-grid-cols")).toBe("5");
  });

  it("keeps Readiness as default when run is null, supports Draft PAR sheet, clamps run-only tabs, and preserves PAR sheet across null <-> run", async () => {
    const user = userEvent.setup();
    mocks.selection = {
      owner: "test",
      current: null,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    const { rerender, renderElement } = renderExportShell();

    // Readiness is default even when run === null, keeping Export settings landmark intact.
    expect(
      screen.getByRole("complementary", { name: "Export settings" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Readiness" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Package" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Round replay" })).toBeDisabled();

    // Switching to PAR sheet loads Draft Math Spec — unverified with Go to Generate CTA.
    await user.click(screen.getByRole("button", { name: "PAR sheet" }));
    expect(
      await screen.findByRole("heading", { name: "Orchard Lines" }),
    ).toBeVisible();
    expect(
      screen.getAllByText("Draft Math Spec — unverified").length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByRole("button", { name: "Go to Generate" }),
    ).toBeVisible();
    expect(
      screen.getByRole("complementary", { name: "PAR sheet export" }),
    ).toBeVisible();
    expect(mocks.fetchParSheet).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "draft", title: "Orchard Lines" }),
      {
        includeReelStrips: false,
        includePayoutLedger: false,
        includeVisualKit: false,
      },
      expect.any(AbortSignal),
    );

    // Transitioning null -> run preserves PAR sheet tab, switches to Run PAR sheet.
    mocks.selection = {
      owner: "test",
      current: sampleRun,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    rerender(renderElement());
    await vi.waitFor(() => {
      expect(mocks.fetchParSheet).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "run",
          run: sampleRun,
          title: "Orchard Lines",
        }),
        {
          includeReelStrips: false,
          includePayoutLedger: false,
          includeVisualKit: false,
        },
        expect.any(AbortSignal),
      );
    });
    expect(screen.getByRole("button", { name: "PAR sheet" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("complementary", { name: "PAR sheet export" }),
    ).toBeVisible();

    // Transitioning run -> null while on PAR sheet preserves PAR sheet and returns to Draft spec.
    mocks.selection = {
      owner: "test",
      current: null,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    rerender(renderElement());
    await vi.waitFor(() => {
      expect(mocks.fetchParSheet).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: "draft", title: "Orchard Lines" }),
        {
          includeReelStrips: false,
          includePayoutLedger: false,
          includeVisualKit: false,
        },
        expect.any(AbortSignal),
      );
    });
    expect(screen.getByRole("button", { name: "PAR sheet" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Selecting run, switching to run-only Package tab, then clearing run clamps back to Readiness.
    mocks.selection = {
      owner: "test",
      current: sampleRun,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    rerender(renderElement());
    await user.click(await screen.findByRole("button", { name: "Package" }));
    expect(
      screen.getByRole("heading", { name: "Package contents" }),
    ).toBeVisible();

    mocks.selection = {
      owner: "test",
      current: null,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    rerender(renderElement());
    expect(screen.getByRole("button", { name: "Readiness" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("complementary", { name: "Export settings" }),
    ).toBeVisible();
  });

  it("keeps its section for another stage and marks a changed result’s as automatic", () => {
    const draft = createStudioDraft(
      decodeLinesDraft(orchardLines),
      decodeLinesDraft,
      "base",
    );
    const view = exportView(draft);
    const show = (stage: Stage, id: string) => {
      mocks.selection = {
        owner: "test",
        current: { ...sampleRun, id: id.repeat(32) },
        report: null,
        saved: [],
        select: vi.fn(),
        remember: vi.fn(),
      };
      return (
        <Export
          draft={draft}
          stage={stage}
          available={[]}
          inspect={vi.fn()}
          openStage={vi.fn()}
        />
      );
    };
    const { rerender } = render(show("export", "1"));
    act(() => view.set("Package"));
    rerender(show("game", "1"));
    rerender(show("export", "1"));
    expect(view.get()).toBe("Package");
    const automatic: boolean[] = [];
    view.subscribe(() => automatic.push(sectionChangeIsAutomatic()));
    rerender(show("export", "2"));
    expect(view.get()).toBe("Readiness");
    expect(automatic).toEqual([true]);
  });

  it("links to the offline verifier from draft and reviewed-run Export", async () => {
    mocks.selection = {
      owner: "test",
      current: null,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    const { rerender, renderElement } = renderExportShell();

    const draftLink = screen.getByRole("link", {
      name: "Open Offline Verifier",
    });
    expect(draftLink).toBeVisible();
    expect(draftLink).toHaveAttribute("href", "/verify");
    expect(draftLink).toHaveAttribute("target", "_blank");
    expect(draftLink).toHaveAttribute("rel", "noopener noreferrer");

    const draftTabs = within(
      screen.getByRole("navigation", { name: "Export views" }),
    )
      .getAllByRole("button")
      .map((btn) => btn.textContent);
    expect(draftTabs).toEqual([
      "Readiness",
      "Package",
      "PAR sheet",
      "Round replay",
    ]);

    mocks.selection = {
      owner: "test",
      current: sampleRun,
      report: null,
      saved: [sampleRun],
      select: vi.fn(),
      remember: vi.fn(),
    };
    rerender(renderElement());

    expect(
      await screen.findByRole("heading", { name: "Verified" }),
    ).toBeVisible();
    const runLink = screen.getByRole("link", {
      name: "Open Offline Verifier",
    });
    expect(runLink).toBeVisible();
    expect(runLink).toHaveAttribute("href", "/verify");
    expect(runLink).toHaveAttribute("target", "_blank");
    expect(runLink).toHaveAttribute("rel", "noopener noreferrer");
  });

  const press = (user: ReturnType<typeof userEvent.setup>, name: string) =>
    user.click(screen.getByRole("button", { name }));
  const edit = (draft: ReturnType<typeof renderExportShell>["draft"]) =>
    act(() => {
      draft.edit("Edit", (value) => ({ ...value }));
    });

  it("explains how to send the result and copies the verifier link and identities", async () => {
    const user = userEvent.setup();
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    mocks.reviewRun.mockResolvedValue(
      makeReadiness({
        mathHash: "1".repeat(64),
        planHash: "2".repeat(64),
        runHash: "3".repeat(64),
      }),
    );
    renderExportShell();

    const send = within(
      await screen.findByRole("region", { name: "Send this result" }),
    );
    expect(send.getAllByRole("listitem")).toHaveLength(4);
    expect(send.getAllByRole("term").map((name) => name.textContent)).toEqual([
      "Math",
      "Payout plan",
      "Run hash",
    ]);

    await user.click(send.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenLastCalledWith(
      `${window.location.origin}/verify`,
    );
    expect(send.getByRole("button", { name: "Copied" })).toBeVisible();
    await user.click(send.getByRole("button", { name: "Copy all" }));
    const identities = `Math: ${"1".repeat(64)}\nPayout plan: ${"2".repeat(64)}\nRun hash: ${"3".repeat(64)}`;
    expect(writeText).toHaveBeenLastCalledWith(identities);

    writeText.mockRejectedValue(new Error("blocked"));
    await user.click(
      within(send.getAllByRole("listitem")[3]!).getByRole("button"),
    );
    const field = await send.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Identities to copy",
    });
    expect(field).toHaveValue(identities);
    expect(field).toHaveAttribute("readonly");
    expect(field.selectionEnd - field.selectionStart).toBe(identities.length);
    field.setSelectionRange(0, 0);
    await user.click(
      within(send.getAllByRole("listitem")[3]!).getByRole("button"),
    );
    await waitFor(() => expect(field).toHaveFocus());
    expect(field.selectionEnd - field.selectionStart).toBe(identities.length);
  });

  it("leaves out sending when no package can be downloaded", async () => {
    mocks.reviewRun.mockResolvedValue(
      makeReadiness({
        blocked: { verified: "No rounds", development: "No rounds" },
      }),
    );
    renderExportShell();
    expect(
      await screen.findByRole("region", { name: "Readiness verdict" }),
    ).toBeVisible();
    expect(screen.queryByText("Send this result")).toBeNull();
  });

  it("does not download when the draft is edited during the save", async () => {
    let finish: (outcome: "saved") => void = () => {};
    const save = () =>
      new Promise<"saved">((resolve) => {
        finish = resolve;
      });
    const user = userEvent.setup();
    const { draft } = renderExportShell(
      vi.fn(),
      undefined,
      Fragment,
      <FakeSave save={save} />,
    );
    await screen.findByText("Save to download");
    await press(user, "Save and download");
    edit(draft);
    await act(async () => {
      finish("saved");
      await Promise.resolve();
    });
    expect(mocks.downloadPackage).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Save and download" }),
    ).toBeEnabled();
  });

  it("does not claim a save after an edit during a failed check", async () => {
    let fail: (error: Error) => void = () => {};
    mocks.downloadPackage.mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
    );
    const user = userEvent.setup();
    const { draft } = renderExportShell();
    await screen.findByRole("heading", { name: "Verified" });
    await press(user, "Verify and download");
    edit(draft);
    await act(async () => {
      fail(new Error("offline"));
      await Promise.resolve();
    });
    expect(screen.queryByText("The package did not download")).toBeNull();
  });

  it("forgets the reopened archive when the package changes", async () => {
    const user = userEvent.setup();
    renderExportShell();
    await screen.findByRole("heading", { name: "Verified" });
    await press(user, "Verify and download");
    expect(screen.getByText("Archive reopened")).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: "Math report" }));
    expect(screen.getByText("Checked on download")).toBeVisible();
    await press(user, "Verify and download");
    mocks.downloadPackage.mockRejectedValueOnce(new Error("offline"));
    await press(user, "Verify and download");
    expect(screen.getByText("Checked on download")).toBeVisible();
  });

  it("reviews a pending edit without saved history", async () => {
    const { draft } = renderExportShell();
    await screen.findByRole("heading", { name: "Verified" });
    act(() => {
      draft.setPendingEdit({
        stage: "generate",
        name: "setting",
        inInspector: false,
        discard: { label: "Discard", run: () => {} },
      });
    });
    expect(screen.getByRole("button", { name: "Review edit" })).toBeEnabled();
  });

  it("disables the phone run selector while checking", async () => {
    setPhoneViewport(true);
    mocks.downloadPackage.mockReturnValueOnce(new Promise<void>(() => {}));
    const user = userEvent.setup();
    renderExportShell();
    await screen.findByRole("heading", { name: "Verified" });
    await press(user, "Verify and download");
    for (const select of screen.getAllByRole("combobox", {
      name: "Generation run",
    }))
      expect(select).toBeDisabled();
  });

  it("offers the save conflict before anything else", async () => {
    renderExportShell(vi.fn(), undefined, Fragment, <FakeConflict />);
    expect(
      await screen.findByRole("button", { name: "Review save conflict" }),
    ).toBeEnabled();
  });

  it("sees an undo, autosave and redo made during the check", async () => {
    let fail: (error: Error) => void = () => {};
    mocks.downloadPackage.mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
    );
    const user = userEvent.setup();
    const { draft } = renderExportShell();
    edit(draft);
    act(() => {
      draft.markSaved(draft.revision.get().value);
    });
    await screen.findByRole("heading", { name: "Verified" });
    await press(user, "Verify and download");
    act(() => {
      draft.undo();
      draft.markSaved(draft.revision.get().value);
      draft.redo();
    });
    await act(async () => {
      fail(new Error("offline"));
      await Promise.resolve();
    });
    expect(screen.queryByText("The package did not download")).toBeNull();
  });

  it("does not bring back a failed save after a later one", async () => {
    const save = () => Promise.resolve("failed" as const);
    const user = userEvent.setup();
    const { rerender, renderElement } = renderExportShell(
      vi.fn(),
      undefined,
      Fragment,
      <FakeSave save={save} />,
    );
    await screen.findByText("Save to download");
    await press(user, "Save and download");
    expect(screen.getByText("The draft did not save")).toBeVisible();
    rerender(renderElement("export", true));
    rerender(renderElement("export", false));
    expect(screen.queryByText("The draft did not save")).toBeNull();
  });

  it("matches the run again when an edit is undone", async () => {
    const frozen = { mathHash: "a".repeat(64), payoutPlan: "plan" };
    const draft = createStudioDraft(
      decodeLinesDraft(orchardLines),
      decodeLinesDraft,
      "base",
    );
    const initial = draft.revision.get().value;
    const actual = vi.mocked(currentRunDraft).getMockImplementation()!;
    const read = vi.mocked(readRunDraft).getMockImplementation()!;
    vi.mocked(readRunDraft).mockReturnValue(frozen);
    vi.mocked(currentRunDraft).mockImplementation((value) =>
      Promise.resolve(
        value === initial ? frozen : { ...frozen, payoutPlan: "other" },
      ),
    );
    mocks.readGenerationInput.mockResolvedValue({
      digest: sampleRun.inputDigest,
      data: {},
    });
    mocks.reviewRun.mockResolvedValue(
      makeReadiness({ mathHash: frozen.mathHash }),
    );
    try {
      renderExportShell(vi.fn(), draft);
      await screen.findByRole("heading", { name: "Verified" });
      await screen.findByText(/Matches your draft/u);
      edit(draft);
      await screen.findByRole("heading", {
        name: "Verified for an earlier plan",
      });
      act(() => {
        draft.undo();
      });
      await screen.findByText(/Matches your draft/u);
    } finally {
      vi.mocked(currentRunDraft).mockImplementation(actual);
      vi.mocked(readRunDraft).mockImplementation(read);
    }
  });
});

type ReplayPayload = Replay["events"][number]["payload"];

function replayOf(...payloads: readonly ReplayPayload[]): Replay {
  return {
    raw: { events: [] },
    events: payloads.map((payload, sequence) => ({
      sequence,
      modePath: ["base"],
      delta: 0n,
      runningTotal: 0n,
      payload,
    })),
  };
}

const started: ReplayPayload = { kind: "round-started" };
const completed: ReplayPayload = {
  kind: "round-completed",
  reason: "finished",
};
const draw: ReplayPayload = { kind: "spin-started" };
const reveal = (reels = 5, rows = 3, symbol: string | null = "cherry") =>
  ({
    kind: "grid-revealed",
    stops: [],
    columns: Array.from({ length: reels }, () =>
      Array.from({ length: rows }, () => symbol),
    ),
  }) as ReplayPayload;
const cells = () => ({ ...reveal(), kind: "cells-revealed" }) as ReplayPayload;
const feature = { kind: "feature-entered" } as ReplayPayload;

/** Seven events, so the reveal is event 8. */
const lateReveal = () =>
  replayOf(
    started,
    draw,
    draw,
    draw,
    draw,
    draw,
    draw,
    reveal(),
    feature,
    completed,
  );

async function openReplay() {
  const user = userEvent.setup();
  renderExportShell();
  await screen.findByRole("heading", { name: "Verified" });
  await user.click(screen.getByRole("button", { name: "Round replay" }));
  await screen.findByRole("slider", { name: "Event position" });
  return user;
}

/** The counter, list, slider and inspector name one event. */
function expectEvent(number: number, total: number) {
  expect(screen.getByText(`Event ${number} / ${total}`)).toBeVisible();
  expect(screen.getByRole("slider", { name: "Event position" })).toHaveValue(
    String(number - 1),
  );
  const list = screen.getByRole("group", { name: "Event stream" });
  expect(within(list).getByRole("button", { pressed: true })).toHaveTextContent(
    String(number).padStart(2, "0"),
  );
  expect(
    screen.getByText(new RegExp(`Event ${number} of ${total}`, "u")),
  ).toBeVisible();
}

const revealedTiles = () =>
  screen.queryByRole("table", { name: "Revealed grid" });
const board = () => document.querySelector<HTMLElement>(".studio-export-grid")!;

describe("Round replay opens on the first recorded grid", () => {
  it.each([
    ["a late reveal", lateReveal().events, 7],
    ["cells only", replayOf(started, draw, cells(), completed).events, 2],
    ["no grid", replayOf(started, completed).events, 0],
    ["no events", [], 0],
  ] as const)("finds the opening event of %s", (_, events, index) => {
    expect(openingEventIndex(events)).toBe(index);
  });

  it("opens a new round there and keeps a chosen event while the round stays open", async () => {
    mocks.readReplay.mockResolvedValue(lateReveal());
    const user = await openReplay();
    expectEvent(8, 10);
    expect(revealedTiles()).toBeVisible();

    await user.click(screen.getByRole("button", { name: "← Back" }));
    expectEvent(7, 10);
    expect(revealedTiles()).toBeNull();
    expect(screen.getByText("No grid yet")).toBeVisible();
    expect(screen.getByText("Event 8 reveals the next one.")).toBeVisible();
    expect(board().querySelector(".studio-export-tile")).toBeNull();
    expect(board().style.getPropertyValue("--export-grid-cols")).toBe("5");
    expect(board().style.getPropertyValue("--export-grid-rows")).toBe("3");

    await user.click(screen.getByRole("button", { name: "Next →" }));
    await user.click(screen.getByRole("button", { name: "Next →" }));
    expectEvent(9, 10);
    expect(screen.getByText("No grid at this event")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Restart" }));
    expectEvent(1, 10);

    await user.click(screen.getByRole("button", { name: "PAR sheet" }));
    await user.click(screen.getByRole("button", { name: "Round replay" }));
    await screen.findByRole("slider", { name: "Event position" });
    expectEvent(1, 10);
  });

  it("starts over at the reveal after another round and after Step through", async () => {
    mocks.readReplay.mockResolvedValue(lateReveal());
    const user = await openReplay();
    await user.click(screen.getByRole("button", { name: "Restart" }));
    expectEvent(1, 10);

    await user.click(screen.getByRole("button", { name: /^Round #18492/u }));
    await user.click(screen.getByRole("button", { name: /^#00000/u }));
    await screen.findByRole("slider", { name: "Event position" });
    expectEvent(8, 10);

    await user.click(screen.getByRole("button", { name: "Restart" }));
    await user.click(screen.getByRole("button", { name: "Package" }));
    await user.click(
      within(screen.getByRole("group", { name: "Package files" })).getByRole(
        "button",
        { name: /events\.ndjson/u },
      ),
    );
    await user.click(screen.getByRole("button", { name: /Step through/u }));
    await screen.findByRole("slider", { name: "Event position" });
    expectEvent(8, 10);
  });

  it("opens at the reveal after a failed replay is retried", async () => {
    mocks.readReplay.mockRejectedValueOnce(new Error("lost"));
    mocks.readReplay.mockResolvedValue(lateReveal());
    const user = userEvent.setup();
    renderExportShell();
    await screen.findByRole("heading", { name: "Verified" });
    await user.click(screen.getByRole("button", { name: "Round replay" }));
    await user.click(
      await screen.findByRole("button", { name: "Retry round" }),
    );
    await screen.findByRole("slider", { name: "Event position" });
    expectEvent(8, 10);
  });

  it("keeps the board for a round that recorded no grid", async () => {
    mocks.readReplay.mockResolvedValue(replayOf(started, completed));
    await openReplay();
    expectEvent(1, 2);
    expect(screen.getByText("This round recorded no grid")).toBeVisible();
    expect(screen.getByText("Step through its events instead.")).toBeVisible();
    expect(revealedTiles()).toBeNull();
    expect(board().style.getPropertyValue("--export-grid-cols")).toBe("5");
  });

  it("keeps five columns when the recorded grid has none", async () => {
    mocks.readReplay.mockResolvedValue(replayOf(started, reveal(0), completed));
    const user = await openReplay();
    await user.click(screen.getByRole("button", { name: "← Back" }));
    expect(board().style.getPropertyValue("--export-grid-cols")).toBe("5");
  });

  it("sizes an empty board from the first recorded grid and keeps empty cells as tiles", async () => {
    mocks.readReplay.mockResolvedValue(
      replayOf(started, reveal(6, 4, null), completed),
    );
    const user = await openReplay();
    expect(
      revealedTiles()!.querySelectorAll(".studio-export-tile.empty"),
    ).toHaveLength(24);
    await user.click(screen.getByRole("button", { name: "← Back" }));
    expect(board().style.getPropertyValue("--export-grid-cols")).toBe("6");
    expect(board().style.getPropertyValue("--export-grid-rows")).toBe("4");
  });

  it("keeps cascade post-fall refilled cells unmarked without Win while listing pre-fall removed positions", async () => {
    const gridOf = (symbol: string) =>
      Array.from({ length: 5 }, () => [symbol, symbol, symbol]);
    const cascadeReplay = (refillSymbol: string) =>
      replayOf(
        started,
        {
          kind: "grid-revealed",
          stops: [0, 0, 0, 0, 0],
          columns: gridOf("cherry"),
        },
        {
          kind: "win-rules-evaluated",
          candidates: [
            {
              id: "pay-cherry",
              ruleId: "pay-cherry",
              lineId: null,
              symbolId: "cherry",
              positions: [
                [0, 0],
                [1, 0],
                [2, 0],
              ],
              base: 7_000_000n,
              bonuses: [],
              multiplier: 1n,
              amount: 7_000_000n,
              disposition: "accepted",
            },
          ],
        },
        {
          kind: "grid-transformed",
          action: "cascade",
          operation: "cascade",
          before: gridOf("cherry"),
          after: gridOf(refillSymbol),
          positions:
            refillSymbol === "cherry"
              ? []
              : [
                  [0, 0],
                  [1, 0],
                  [2, 0],
                ],
          held: [],
          collected: 0n,
          drawSequences: [],
        },
        completed,
      );

    for (const refillSymbol of ["lemon", "cherry"]) {
      mocks.readReplay.mockResolvedValueOnce(cascadeReplay(refillSymbol));
      const { unmount } = renderExportShell();
      const user = userEvent.setup();
      await screen.findByRole("heading", { name: "Verified" });
      await user.click(screen.getByRole("button", { name: "Round replay" }));
      await screen.findByRole("slider", { name: "Event position" });
      // Step from grid-revealed (2) -> win-rules-evaluated (3) -> grid-transformed (4)
      await user.click(screen.getByRole("button", { name: "Next →" }));
      await user.click(screen.getByRole("button", { name: "Next →" }));
      expectEvent(4, 5);
      // Pre-fall removed positions are shown separately (including for identical refills).
      expect(
        screen.getByText("Removed before refill: R1·1, R2·1, R3·1"),
      ).toBeVisible();
      // Post-fall refilled cells must NOT carry "Win" in their accessible names.
      const tiles = revealedTiles()!;
      expect(within(tiles).queryAllByText(/Win/i)).toHaveLength(0);
      expect(tiles.querySelectorAll(".studio-export-tile.win")).toHaveLength(0);
      unmount();
    }
  });

  it("preserves seed shortfall subtitle for shortfalls and shows distinct verified block reasons otherwise", async () => {
    mocks.reviewRun.mockResolvedValueOnce(
      makeReadiness({
        blocked: {
          verified: "Distinct seeds fall short of the payout minima.",
          development: null,
        },
        shortfalls: [
          {
            scope: "exact",
            lower: "5000000",
            upper: "5000000",
            required: {
              distinctSeeds: 4,
              grids: 0,
              patterns: 0,
              experiences: 0,
            },
            actual: {
              distinctSeeds: 1,
              grids: 0,
              patterns: 0,
              experiences: 0,
            },
          },
        ],
      }),
    );
    const first = renderExportShell();
    expect(
      await screen.findByText(/Development only\. Distinct seeds fall short\./),
    ).toBeVisible();
    first.unmount();

    mocks.reviewRun.mockResolvedValueOnce(
      makeReadiness({
        blocked: {
          verified:
            "Until-no-win runs require zero unclassified attempts for Verified export.",
          development: null,
        },
        shortfalls: [],
      }),
    );
    const second = renderExportShell();
    expect(
      await screen.findByText(
        /Development only\. Until-no-win runs require zero unclassified attempts for Verified export\./,
      ),
    ).toBeVisible();
    second.unmount();
  });
});
