import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedGenerationRun } from "../runs/selection";
import { createStudioDraft } from "../model/draft";
import { decodeLinesDraft } from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import type { StudioRegistry, StudioSource } from "../model/registry";
import { StudioSavedGameIdProvider } from "../stage-kit/saved-game-id";
import { SymbolThemeScope } from "../stage-kit/symbol-glyph";
import { StudioShell } from "../studio/shell";
import { themePresets, withThemeKit } from "../model/theme-kit";
import {
  PAR_SHEET_ABSENT,
  ParSheetRequestError,
  type ParSheet,
} from "./par-sheet-client";
import { VisualKitPreview } from "./par-sheet-visual-preview";
import { ParSheetWorkspace, type ParSheetSource } from "./par-sheet-view";

const clientMocks = vi.hoisted(() => ({
  fetchParSheet: vi.fn(),
  serializeDraftError: null as string | null,
  downloadParSheetFile: vi.fn(),
  copyParSheetMarkdown: vi.fn(),
  printParSheetPdf: vi.fn(),
  realPrintParSheetPdf: null as
    typeof import("./par-sheet-client").printParSheetPdf | null,
}));

vi.mock("./par-sheet-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./par-sheet-client")>();
  clientMocks.realPrintParSheetPdf = actual.printParSheetPdf;
  return {
    ...actual,
    serializeDraftForParSheet: (
      ...args: Parameters<typeof actual.serializeDraftForParSheet>
    ) =>
      clientMocks.serializeDraftError
        ? { ok: false as const, message: clientMocks.serializeDraftError }
        : actual.serializeDraftForParSheet(...args),
    fetchParSheet: (...args: unknown[]) =>
      clientMocks.fetchParSheet(...args) as Promise<{
        sheet: ParSheet;
        etag: string;
      }>,
    downloadParSheetFile: (...args: unknown[]) =>
      clientMocks.downloadParSheetFile(...args) as Promise<{
        filename: string;
        etag: string;
      }>,
    copyParSheetMarkdown: (...args: unknown[]) =>
      clientMocks.copyParSheetMarkdown(...args) as Promise<{ etag: string }>,
    printParSheetPdf: (...args: unknown[]) =>
      clientMocks.printParSheetPdf(...args) as Promise<{ etag: string }>,
  };
});

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

const sampleRun: SavedGenerationRun = {
  id: "0123456789abcdef0123456789abcdef",
  inputDigest: "b".repeat(64),
  resultDigest: "c".repeat(64),
};

function makeMultiModeSheet(overrides: Partial<ParSheet> = {}): ParSheet {
  return {
    schemaVersion: 1,
    scope: "verified-run",
    options: {
      includeReelStrips: false,
      includePayoutLedger: false,
      includeVisualKit: false,
    },
    metadata: {
      title: "Orchard Composed",
      definitionId: "orchard-v8",
      baseModeId: "base",
      mathHash: "a".repeat(64),
      planHash: "b".repeat(64),
      runHash: "c".repeat(64),
      distributionHash: "d".repeat(64),
      evaluatorVersion: 8,
      streamVersion: 1,
      requiredEventCapabilities: [
        "feature-transitions",
        "scoped-variables",
        "grid-transformations",
        "locked-coins",
      ],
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
        symbols: ["cherry", "coin"],
        source: {
          kind: "cyclic",
          stripLengths: [4, 4, 4, 4, 4],
          totalCycle: "1024",
          symbolMatrix: [
            {
              symbolId: "cherry",
              counts: [3, 3, 3, 3, 3],
              probabilities: Array.from({ length: 5 }, () => ({
                numerator: "3",
                denominator: "4",
              })),
              totalStops: 15,
            },
          ],
        },
        paytable: [
          {
            symbolId: "cherry",
            roles: [],
            payouts: {
              "3": { amount: "1000000", multiple: "1×" },
              "5": { amount: "5000000", multiple: "5×" },
            },
          },
          {
            symbolId: "coin",
            roles: ["trigger"],
            payouts: {},
          },
        ],
        lines: [{ id: "middle", rows: [1, 1, 1, 1, 1] }],
        winRules: {
          between: "sum",
          stack: "highest",
          wilds: [],
          multipliers: [],
          rules: [
            {
              id: "paylines",
              kind: "line",
              direction: "left-to-right",
              minimum: 3,
              priority: 10,
              exclusive: false,
              overlap: true,
              within: "highest-per-path",
              symbols: ["cherry"],
              awards: [],
            },
          ],
        },
      },
      {
        modeId: "free-spins",
        isBase: false,
        inheritance: {
          symbols: "inherited",
          source: "overridden",
          lines: "inherited",
          awards: "overridden",
          winRules: "inherited",
        },
        symbols: ["cherry", "coin"],
        source: {
          kind: "cyclic",
          stripLengths: [2, 2, 2, 2, 2],
          totalCycle: "32",
          symbolMatrix: [],
        },
        paytable: [],
        lines: [],
      },
      {
        modeId: "hold-spin",
        isBase: false,
        inheritance: {
          symbols: "inherited",
          source: "overridden",
          lines: "inherited",
          awards: "inherited",
          winRules: "inherited",
          gridEffects: "overridden",
        },
        symbols: ["coin"],
        source: {
          kind: "independent",
          totalWeight: 10,
          weights: [
            {
              symbolId: "coin",
              weight: 10,
              probability: { numerator: "1", denominator: "1" },
              oneIn: { numerator: "1", denominator: "1" },
            },
          ],
        },
        paytable: [],
        lines: [],
        gridEffects: {
          repeat: "none",
          limit: 0,
          refillTotalWeight: 0,
          refill: [],
          actions: [
            {
              id: "lock-coins",
              kind: "lock",
              select: { kind: "symbol", id: "coin" },
              scope: "feature",
              coinValues: {
                totalWeight: 1,
                expectedValue: { numerator: "2", denominator: "1" },
                entries: [
                  {
                    amount: "2000000",
                    multiple: "2×",
                    weight: 1,
                    probability: { numerator: "1", denominator: "1" },
                  },
                ],
              },
            },
          ],
        },
      },
    ],
    features: [
      {
        modeId: "free-spins",
        priority: 10,
        trigger: {
          symbolId: "coin",
          from: ["base"],
          entryThreshold: 3,
          timing: "initial",
        },
        behavior: {
          kind: "additive",
          initialSpins: 5,
          retriggerThreshold: 3,
          retriggerSpins: 3,
          multiplier: {
            initial: 2,
            increment: 1,
            stepOn: "spin",
            resetPerSpin: false,
            multiplyCoins: false,
          },
        },
      },
    ],
    natural: { status: "multi-spin", evaluatorVersion: 8 },
    finalPool: {
      coverage: { numerator: "1", denominator: "1" },
      missing: { numerator: "0", denominator: "1" },
      rtp: { numerator: "96", denominator: "100" },
      hitRate: { numerator: "35", denominator: "100" },
      profitRate: { numerator: "15", denominator: "100" },
      breakEvenRate: { numerator: "5", denominator: "100" },
      partialReturnRate: { numerator: "15", denominator: "100" },
      zeroWinRate: { numerator: "65", denominator: "100" },
      // Deliberately omit volatilityIndex, standardDeviation, skewness, quantiles, capFrequency
      tailOdds: [
        {
          label: ">=1000×",
          threshold: "1000000000",
          inclusive: true,
          probability: { numerator: "0", denominator: "1" },
          // oneIn omitted
        },
      ],
      payoutBands: [
        {
          label: "0×",
          lower: "0",
          upperExclusive: "1",
          outcomeCount: 1,
          probability: { numerator: "65", denominator: "100" },
          rtp: { numerator: "0", denominator: "1" },
          // mean and varianceShare omitted
        },
      ],
    },
    breakdown: {
      coverage: { numerator: "1", denominator: "1" },
      missing: { numerator: "0", denominator: "1" },
      creditedRtp: { numerator: "96", denominator: "100" },
      seeds: 50,
      grids: 50,
      patterns: 40,
      experiences: 20,
      unexaminedBudget: {
        probability: { numerator: "0", denominator: "1" },
        rtp: { numerator: "0", denominator: "1" },
        isComplete: true,
      },
      modeRtp: [
        {
          modePath: ["base"],
          rtp: { numerator: "96", denominator: "100" },
          shareOfRtp: { numerator: "1", denominator: "1" },
        },
      ],
      featurePerformance: [
        {
          modePath: ["base", "free-spins"],
          entryProbability: { numerator: "0", denominator: "1" },
          // oneIn & avgWinPerEntry omitted
          visitsPerRound: { numerator: "0", denominator: "1" },
          retriggersPerRound: { numerator: "0", denominator: "1" },
          resetsPerRound: { numerator: "0", denominator: "1" },
          rtp: { numerator: "0", denominator: "1" },
        },
      ],
      symbolRtp: [],
      ruleRtp: [],
      awards: [],
      tags: [],
    },
    verification: {
      eligibility: "verified",
      searchedSeeds: 100,
      seedBudget: 100,
      retainedSeeds: 50,
      unclassifiedAttempts: 0,
      retentionPolicy: "per-bucket",
      saturated: true,
      missingProbability: { numerator: "0", denominator: "1" },
      coveredBuckets: 5,
      totalBuckets: 5,
      shortfalls: [],
      seedShortfalls: [],
      blockingReasons: [],
      hasPatternPins: false,
      hasDiversityFits: false,
      buckets: [],
    },
    ...overrides,
  };
}

function renderWithShell(
  source: ParSheetSource,
  onStage = vi.fn(),
  gameId?: string,
) {
  const initial = decodeLinesDraft(orchardLines);
  const draft = createStudioDraft(initial, decodeLinesDraft, "base");
  const studioSource: StudioSource = {
    id: "orchard-lines",
    name: "Orchard Lines",
    label: "Start 5×3 Lines",
    kind: "template",
    input: () => orchardLines,
  };
  const registry: StudioRegistry<LinesDraft> = {
    capabilities: new Set(["lines-export"]),
    decode: decodeLinesDraft,
    modes: () => [],
    sources: [studioSource],
    editors: {
      export: {
        requires: ["lines-export"],
        View: ({ openStage }) => (
          <ParSheetWorkspace source={source} openStage={openStage} />
        ),
      },
    },
    panels: {
      inspector: () => <p>Fallback</p>,
    },
  };
  return render(
    <StudioSavedGameIdProvider gameId={gameId}>
      <StudioShell
        available={["export"]}
        draft={draft}
        registry={registry}
        source={studioSource}
        modes={[]}
        stage="export"
        visible
        onStage={onStage}
        exitButton={null}
      />
    </StudioSavedGameIdProvider>,
  );
}

beforeEach(() => {
  clientMocks.fetchParSheet.mockResolvedValue({
    sheet: makeMultiModeSheet(),
    etag: "a".repeat(64),
  });
  clientMocks.downloadParSheetFile.mockResolvedValue({
    filename: "orchard-composed-par-sheet.md",
    etag: "b".repeat(64),
  });
  clientMocks.copyParSheetMarkdown.mockResolvedValue({ etag: "c".repeat(64) });
  clientMocks.printParSheetPdf.mockResolvedValue({ etag: "d".repeat(64) });
});

afterEach(() => {
  clientMocks.serializeDraftError = null;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ParSheetWorkspace sections, mode pills, absent Option rendering, and export inspector", () => {
  it.each([
    ["verified-run", "verified", "Verified Run", "ui-chip-good"],
    ["verified-run", "development", "Development Run", "ui-chip-attention"],
    ["development-run", "development", "Development Run", "ui-chip-attention"],
    [
      "verified-run",
      "blocked",
      "Run PAR sheet · unverified",
      "ui-chip-attention",
    ],
    [
      "development-run",
      "blocked",
      "Run PAR sheet · unverified",
      "ui-chip-attention",
    ],
    [
      "verified-run",
      undefined,
      "Run PAR sheet · unverified",
      "ui-chip-attention",
    ],
    ["draft-spec", "verified", "Draft Math Spec — unverified", "ui-chip"],
  ] as const)(
    "labels %s with %s eligibility",
    async (scope, eligibility, label, tone) => {
      const { verification, ...sheet } = makeMultiModeSheet();
      clientMocks.fetchParSheet.mockResolvedValueOnce({
        sheet: {
          ...sheet,
          scope,
          ...(eligibility &&
            verification && {
              verification: { ...verification, eligibility },
            }),
        },
        etag: "a".repeat(64),
      });
      renderWithShell({
        kind: "run",
        run: sampleRun,
        owner: "test",
        gameTitle: "Orchard Composed",
      });

      const chips = await screen.findAllByText(label, { exact: true });
      expect(chips).toHaveLength(2);
      for (const chip of chips) {
        expect(chip).toHaveClass(tone);
        expect(chip.classList.contains("ui-chip-good")).toBe(
          tone === "ui-chip-good",
        );
      }
    },
  );

  it("renders Summary & Math with em-dash for absent Option metrics, navigates sections and mode pills", async () => {
    const user = userEvent.setup();
    renderWithShell({
      kind: "run",
      run: sampleRun,
      owner: "test",
      gameTitle: "Orchard Composed",
    });

    expect(
      await screen.findByRole("heading", { name: "Orchard Composed" }),
    ).toBeVisible();
    // Volatility index KPI is absent -> renders em-dash rather than 0.
    const workspace = screen.getByTestId("par-sheet-workspace");
    expect(within(workspace).getByText("96.00%")).toBeVisible();
    expect(
      within(workspace).getAllByText(PAR_SHEET_ABSENT).length,
    ).toBeGreaterThan(3);

    // Modes & Reels mode pills: Base Game, Free Spins, Hold & Spin
    await user.click(screen.getByRole("button", { name: "Modes & Reels" }));
    const modeGroup = screen.getByRole("group", { name: "PAR sheet modes" });
    expect(
      within(modeGroup).getByRole("button", { name: "Base Game" }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(
      within(modeGroup).getByRole("button", { name: "Hold & Spin" }),
    );
    expect(screen.getByText(/Independent cell weights/u)).toBeVisible();
    expect(screen.getByText(/lock-coins/u)).toBeVisible();

    // Paytable & Rules
    await user.click(screen.getByRole("button", { name: "Paytable & Rules" }));
    await user.click(
      within(screen.getByRole("group", { name: "PAR sheet modes" })).getByRole(
        "button",
        { name: "Base Game" },
      ),
    );
    expect(screen.getByText("paylines")).toBeVisible();
    expect(screen.getByText(/5 spins/u)).toBeVisible();

    // Contributions & Tail: absent oneIn and avgWinPerEntry render em-dash
    await user.click(
      screen.getByRole("button", { name: "Contributions & Tail" }),
    );
    expect(screen.getByText(">=1000×")).toBeVisible();
    expect(screen.getByText("base → free-spins")).toBeVisible();
    expect(
      within(workspace).getAllByText(PAR_SHEET_ABSENT).length,
    ).toBeGreaterThanOrEqual(3);
  });

  it("defaults appendix toggles to false, re-fetches on toggle, and triggers print/download/copy actions in right rail", async () => {
    const user = userEvent.setup();
    renderWithShell({
      kind: "run",
      run: sampleRun,
      owner: "test",
      gameTitle: "Orchard Composed",
    });

    expect(
      await screen.findByRole("heading", { name: "Orchard Composed" }),
    ).toBeVisible();

    const inspector = screen.getByRole("complementary", {
      name: "PAR sheet export",
    });
    const stripsToggle = within(inspector).getByRole("checkbox", {
      name: "Full reel strips",
    });
    const ledgerToggle = within(inspector).getByRole("checkbox", {
      name: "Exact payout ledger",
    });
    expect(stripsToggle).not.toBeChecked();
    expect(ledgerToggle).not.toBeChecked();

    expect(clientMocks.fetchParSheet).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "run" }),
      {
        includeReelStrips: false,
        includePayoutLedger: false,
        includeVisualKit: false,
      },
      expect.any(AbortSignal),
    );

    await user.click(stripsToggle);
    expect(stripsToggle).toBeChecked();
    expect(clientMocks.fetchParSheet).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "run" }),
      {
        includeReelStrips: true,
        includePayoutLedger: false,
        includeVisualKit: false,
      },
      expect.any(AbortSignal),
    );

    await user.click(
      within(inspector).getByRole("button", { name: "Print / Save PDF" }),
    );
    expect(clientMocks.printParSheetPdf).toHaveBeenCalledTimes(1);

    await user.click(
      within(inspector).getByRole("button", {
        name: "Download Markdown (.md)",
      }),
    );
    expect(clientMocks.downloadParSheetFile).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "run" }),
      "markdown",
      {
        includeReelStrips: true,
        includePayoutLedger: false,
        includeVisualKit: false,
      },
      expect.any(AbortSignal),
    );

    await user.click(
      within(inspector).getByRole("button", { name: "Download CSV (.csv)" }),
    );
    expect(clientMocks.downloadParSheetFile).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "run" }),
      "csv",
      {
        includeReelStrips: true,
        includePayoutLedger: false,
        includeVisualKit: false,
      },
      expect.any(AbortSignal),
    );

    await user.click(
      within(inspector).getByRole("button", { name: "Download HTML (.html)" }),
    );
    expect(clientMocks.downloadParSheetFile).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "run" }),
      "html",
      {
        includeReelStrips: true,
        includePayoutLedger: false,
        includeVisualKit: false,
      },
      expect.any(AbortSignal),
    );

    await user.click(
      within(inspector).getByRole("button", { name: "Copy Markdown" }),
    );
    expect(clientMocks.copyParSheetMarkdown).toHaveBeenCalledTimes(1);
    expect(
      within(inspector).getByText("Markdown copied to clipboard."),
    ).toBeVisible();
  });

  it("requests visuals with the draft's theme and saved game, then previews logo, palette and artwork as images", async () => {
    const user = userEvent.setup();
    const logoId = "1".repeat(64);
    const artId = "2".repeat(64);
    clientMocks.fetchParSheet.mockImplementation(
      (_target: unknown, options: ParSheet["options"]) =>
        Promise.resolve({
          sheet: makeMultiModeSheet({
            scope: "draft-spec",
            options,
            ...(options.includeVisualKit
              ? {
                  visuals: {
                    themeKit: themePresets["emerald-velvet"],
                    logoAssetId: logoId,
                    symbols: [
                      { id: "cherry", name: "Cherry", assetId: artId },
                      { id: "coin", name: "Coin", icon: "$" },
                    ],
                    assets: {
                      [logoId]: {
                        mimeType: "image/svg+xml",
                        width: 96,
                        height: 32,
                        bytes: 3,
                        dataBase64: "QUJD",
                      },
                      [artId]: {
                        mimeType: "image/png",
                        width: 64,
                        height: 64,
                        bytes: 3,
                        dataBase64: "REVG",
                      },
                    },
                  },
                }
              : {}),
          }),
          etag: "e",
        }),
    );
    const draft = createStudioDraft(
      withThemeKit(
        decodeLinesDraft(orchardLines),
        themePresets["emerald-velvet"],
      ),
      decodeLinesDraft,
      "base",
    );
    const { container } = renderWithShell(
      { kind: "draft", draft },
      undefined,
      "game-1",
    );
    await screen.findByRole("heading", { name: "Orchard Composed" });
    expect(
      screen.queryByRole("heading", { name: "Visual theme & artwork" }),
    ).toBeNull();
    expect(container.querySelector("img[src^='data:']")).toBeNull();

    const toggle = screen.getByRole("checkbox", {
      name: "Include visual theme & artwork",
    });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);

    const visuals = await screen.findByRole("region", {
      name: "Visual theme & artwork",
    });
    expect(clientMocks.fetchParSheet).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "draft",
        gameId: "game-1",
        visualDraft: expect.objectContaining({
          themeKit: themePresets["emerald-velvet"],
        }) as unknown,
      }),
      expect.objectContaining({ includeVisualKit: true }),
      expect.any(AbortSignal),
    );
    expect(
      Array.from(visuals.querySelectorAll("img"), (image) => image.src),
    ).toEqual(["data:image/svg+xml;base64,QUJD", "data:image/png;base64,REVG"]);
    expect(within(visuals).getByText("Cherry")).toBeVisible();
    expect(within(visuals).getByText("$")).toBeVisible();
    expect(within(visuals).getByText("#3dd6a3")).toBeVisible();
    expect(visuals.querySelector("svg")).toBeNull();
  });

  it("says when a run has no visual kit to include", async () => {
    const user = userEvent.setup();
    renderWithShell({ kind: "run", run: sampleRun, owner: "test" });
    await screen.findByRole("heading", { name: "Orchard Composed" });
    await user.click(
      screen.getByRole("checkbox", { name: "Include visual theme & artwork" }),
    );
    expect(await screen.findByText(/no visual kit/iu)).toBeVisible();
  });

  it("surfaces actionable inline messaging on 422 par_sheet_too_large", async () => {
    clientMocks.fetchParSheet.mockRejectedValueOnce(
      new ParSheetRequestError(
        422,
        "Response too large",
        "par_sheet_too_large",
      ),
    );
    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");
    renderWithShell({
      kind: "draft",
      draft,
      gameTitle: "Orchard Lines",
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      /8 MiB.*Full reel strips.*Exact payout ledger/u,
    );
  });

  it("cleans up a live post-resolve print iframe and revokes its blob URL on unmount", async () => {
    const user = userEvent.setup();
    const html = "<!doctype html><html><body>PAR Print</body></html>";
    const digest = await sha256Hex(html);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          ETag: `"${digest}"`,
        },
      }),
    );
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:unmount-print");
    const revokeSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);

    const printSpy = vi.fn();
    const origAppend = document.body.appendChild.bind(document.body);
    let capturedIframe: HTMLIFrameElement | null = null;
    vi.spyOn(document.body, "appendChild").mockImplementation((node) => {
      const appended = origAppend(node);
      if (node instanceof HTMLIFrameElement) {
        capturedIframe = node;
        Object.defineProperty(node, "contentWindow", {
          configurable: true,
          value: {
            focus: vi.fn(),
            // Deliberately do NOT dispatch afterprint.
            print: printSpy,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          },
        });
      }
      return appended;
    });

    clientMocks.printParSheetPdf.mockImplementationOnce(
      (
        ...args: Parameters<
          NonNullable<typeof clientMocks.realPrintParSheetPdf>
        >
      ) => clientMocks.realPrintParSheetPdf!(...args),
    );

    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");
    const { unmount } = renderWithShell({
      kind: "draft",
      draft,
      gameTitle: "Orchard Lines",
    });

    expect(
      await screen.findByRole("heading", { name: "Orchard Composed" }),
    ).toBeVisible();

    const inspector = screen.getByRole("complementary", {
      name: "PAR sheet export",
    });
    await user.click(
      within(inspector).getByRole("button", { name: "Print / Save PDF" }),
    );

    await vi.waitFor(() => expect(capturedIframe).not.toBeNull());
    act(() => {
      capturedIframe!.onload?.(new Event("load"));
    });

    expect(
      await within(inspector).findByText("Print dialog opened."),
    ).toBeVisible();
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(capturedIframe!.isConnected).toBe(true);
    expect(revokeSpy).not.toHaveBeenCalled();

    // Unmounting must immediately abort the print frame's cleanup signal.
    unmount();
    expect(capturedIframe!.isConnected).toBe(false);
    expect(revokeSpy).toHaveBeenCalledWith("blob:unmount-print");
    vi.restoreAllMocks();
  });

  it("aborts in-flight export actions when the draft revision changes and does not stamp stale status", async () => {
    const user = userEvent.setup();
    let capturedSignal: AbortSignal | undefined;
    let resolveStaleDownload:
      ((value: { filename: string; etag: string }) => void) | undefined;
    clientMocks.downloadParSheetFile.mockImplementationOnce(
      (
        _target: unknown,
        _format: unknown,
        _opts: unknown,
        signal: AbortSignal,
      ) => {
        capturedSignal = signal;
        return new Promise<{ filename: string; etag: string }>((resolve) => {
          resolveStaleDownload = resolve;
        });
      },
    );

    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");
    renderWithShell({
      kind: "draft",
      draft,
      gameTitle: "Orchard Lines",
    });

    expect(
      await screen.findByRole("heading", { name: "Orchard Composed" }),
    ).toBeVisible();

    const inspector = screen.getByRole("complementary", {
      name: "PAR sheet export",
    });
    const mdButton = within(inspector).getByRole("button", {
      name: "Download Markdown (.md)",
    });
    await user.click(mdButton);
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);
    expect(
      within(inspector).getByRole("button", { name: "Downloading…" }),
    ).toBeDisabled();

    // Mutate the draft in-place so target and requestKey change without unmounting.
    act(() => {
      const edit = draft.beginEdit("Update award");
      edit.update((current) => ({
        ...current,
        awards: current.awards.map((award, index) =>
          index === 0 ? { ...award, multiplier: "0.2" } : award,
        ),
      }));
      edit.commit();
    });

    expect(capturedSignal?.aborted).toBe(true);

    // Resolving the stale download promise must not stamp status onto the new revision.
    await act(async () => {
      resolveStaleDownload?.({
        filename: "stale-par-sheet.md",
        etag: "e".repeat(64),
      });
      await Promise.resolve();
    });

    expect(
      await within(inspector).findByRole("button", {
        name: "Download Markdown (.md)",
      }),
    ).toBeEnabled();
    expect(within(inspector).queryByText(/stale-par-sheet\.md/u)).toBeNull();
  });

  it.each(["loading", "error", "serialization error"] as const)(
    "uses the neutral draft evidence chip during %s",
    async (state) => {
      if (state === "serialization error") {
        clientMocks.serializeDraftError = "Cannot serialize this draft";
      } else if (state === "error") {
        clientMocks.fetchParSheet.mockRejectedValueOnce(
          new ParSheetRequestError(503, "Service busy", "service_busy"),
        );
      } else {
        clientMocks.fetchParSheet.mockImplementationOnce(
          () => new Promise(() => undefined),
        );
      }

      renderWithShell({
        kind: "draft",
        draft: createStudioDraft(
          decodeLinesDraft(orchardLines),
          decodeLinesDraft,
          "base",
        ),
      });
      const workspace = screen.getByTestId("par-sheet-workspace");
      if (state === "loading") {
        expect(within(workspace).getByRole("status")).toHaveTextContent(
          "Generating deterministic PAR sheet",
        );
      } else {
        expect(await within(workspace).findByRole("alert")).toHaveTextContent(
          state === "error" ? "Service busy" : "Cannot serialize this draft",
        );
      }
      for (const region of [
        workspace,
        screen.getByRole("complementary", { name: "PAR sheet export" }),
      ]) {
        expect(
          within(region).getByText("Draft Math Spec — unverified"),
        ).toHaveClass("ui-chip", { exact: true });
      }
    },
  );

  it("does not show the draft-only disclaimer on a retained Run PAR sheet while loading or errored", async () => {
    // 1. Loading state (fetchParSheet never resolves)
    clientMocks.fetchParSheet.mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    const { unmount } = renderWithShell({
      kind: "run",
      run: sampleRun,
      owner: "test",
      gameTitle: "Orchard Composed",
    });

    const loadingInspector = screen.getByRole("complementary", {
      name: "PAR sheet export",
    });
    expect(within(loadingInspector).getByText("Run PAR sheet")).toBeVisible();
    expect(
      within(loadingInspector).queryByText(
        /Snapshot-only specification prior to pool verification/u,
      ),
    ).toBeNull();
    unmount();

    // 2. Error state (fetchParSheet rejects)
    clientMocks.fetchParSheet.mockRejectedValueOnce(
      new ParSheetRequestError(503, "Service busy", "service_busy"),
    );
    renderWithShell({
      kind: "run",
      run: sampleRun,
      owner: "test",
      gameTitle: "Orchard Composed",
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("Service busy");
    const errorInspector = screen.getByRole("complementary", {
      name: "PAR sheet export",
    });
    expect(within(errorInspector).getByText("Run PAR sheet")).toBeVisible();
    expect(
      within(errorInspector).queryByText(
        /Snapshot-only specification prior to pool verification/u,
      ),
    ).toBeNull();
  });
});

describe("PAR sheet visual kit symbol frame", () => {
  it("frames artwork from the sheet's theme kit, not the open draft's", () => {
    const artId = "2".repeat(64);
    const draft = createStudioDraft(
      withThemeKit(decodeLinesDraft(orchardLines), themePresets["neon-arcade"]),
      decodeLinesDraft,
      "base",
    );
    const { container } = render(
      <SymbolThemeScope draft={draft}>
        <VisualKitPreview
          visuals={{
            themeKit: themePresets["emerald-velvet"],
            symbols: [{ id: "cherry", name: "Cherry", assetId: artId }],
            assets: {
              [artId]: {
                mimeType: "image/png",
                width: 64,
                height: 64,
                bytes: 3,
                dataBase64: "REVG",
              },
            },
          }}
        />
      </SymbolThemeScope>,
    );
    expect(
      container.querySelector(".studio-symbol-glyph-custom"),
    ).toHaveAttribute("data-symbol-frame", "rounded");
  });
});

const ledgerEntry = {
  payout: "0",
  multiple: "0×",
  probability: { numerator: "65", denominator: "100" },
  oneIn: { numerator: "100", denominator: "65" },
  rtp: { numerator: "0", denominator: "1" },
  varianceShare: { numerator: "0", denominator: "1" },
};

function serveSheet(
  change: (sheet: ParSheet, options: ParSheet["options"]) => ParSheet = (
    sheet,
  ) => sheet,
) {
  clientMocks.fetchParSheet.mockImplementation(
    (_target: unknown, options: ParSheet["options"]) => {
      const base = makeMultiModeSheet({ options });
      const withAppendices: ParSheet = {
        ...base,
        finalPool: {
          ...base.finalPool!,
          ...(options.includePayoutLedger
            ? { payoutLedger: [ledgerEntry] }
            : {}),
        },
        modes: base.modes.map((mode) =>
          mode.source.kind === "cyclic" && options.includeReelStrips
            ? {
                ...mode,
                source: {
                  ...mode.source,
                  orderedStrips: [["cherry", "coin"]],
                },
              }
            : mode,
        ),
      };
      return Promise.resolve({
        sheet: change(withAppendices, options),
        etag: "a".repeat(64),
      });
    },
  );
}

/** A draft sheet lacking the parts only a run has. */
function draftSheet(
  sheet: ParSheet,
  ...omitted: readonly ("finalPool" | "verification")[]
): ParSheet {
  const rest: ParSheet = { ...sheet, scope: "draft-spec" };
  for (const key of omitted) Reflect.deleteProperty(rest, key);
  return rest;
}

const runSource = {
  kind: "run",
  run: sampleRun,
  owner: "test",
  gameTitle: "Orchard Composed",
} as const;

async function renderPanels(
  change?: (sheet: ParSheet, options: ParSheet["options"]) => ParSheet,
) {
  serveSheet(change);
  const user = userEvent.setup();
  const view = renderWithShell(runSource);
  await screen.findByRole("heading", { name: "Orchard Composed" });
  return { user, ...view };
}

const ledgerNote =
  "Exact payout ledger is off. Turn it on under Include appendices in the inspector.";
const stripsNote =
  "Ordered reel strips are off. Turn on Full reel strips under Include appendices in the inspector.";

describe("PAR sheet panels and grouped downloads", () => {
  it.each([
    ["verified", "Verified", "passed"],
    ["development", "Development", "attention"],
    ["blocked", "Blocked", "failed"],
  ] as const)(
    "puts the %s verdict in the Distribution metrics header",
    async (eligibility, word, status) => {
      await renderPanels((sheet) => ({
        ...sheet,
        verification: {
          ...sheet.verification!,
          eligibility,
          retainedSeeds: 2048,
          searchedSeeds: 6485,
          seedBudget: 10000,
        },
      }));
      const panel = screen.getByRole("region", {
        name: "Distribution metrics",
      });
      const header = panel.querySelector(".ui-panel-header")!;
      expect(header).toHaveTextContent(
        `Verification: ${word} · 2,048 retained · 6,485/10,000 searched · 5/5 buckets`,
      );
      expect(header.querySelector(".ui-status")).toHaveAttribute(
        "data-status",
        status,
      );
      expect(within(panel).getByRole("table")).toBeVisible();
    },
  );

  it("shows only the title for a sheet without verification", async () => {
    await renderPanels((sheet) => {
      return draftSheet(sheet, "verification");
    });
    const panel = screen.getByRole("region", { name: "Distribution metrics" });
    expect(panel.querySelector(".ui-panel-header")).toHaveTextContent(
      /^Distribution metrics$/u,
    );
    expect(panel.querySelector(".ui-status")).toBeNull();
  });

  it("keeps the natural method and the ledger note in the footer, and gives a ticked ledger its own panel", async () => {
    const { user } = await renderPanels();
    const panel = () =>
      screen.getByRole("region", { name: "Distribution metrics" });
    const footer = () => panel().querySelector(".ui-panel-footer")!;
    expect(footer()).toHaveTextContent(
      "Natural: Multi-spin evaluator (v8); single-spin natural enumeration does not apply.",
    );
    expect(footer()).toHaveTextContent(ledgerNote);
    expect(screen.queryByText(/Exact payout ledger \(/u)).toBeNull();

    await user.click(
      screen.getByRole("checkbox", { name: "Exact payout ledger" }),
    );
    expect(await screen.findByText("(1 entries)")).toBeVisible();
    expect(footer()).not.toHaveTextContent("ledger is off");
    expect(footer()).toHaveTextContent("Natural:");
  });

  it("drops the footer when natural odds are enumerated and the ledger is on", async () => {
    const { user } = await renderPanels((sheet) => ({
      ...sheet,
      natural: {
        status: "enumerated",
        combinations: "1024",
        clippedAtCap: false,
        summary: sheet.finalPool!,
      },
    }));
    const panel = () =>
      screen.getByRole("region", { name: "Distribution metrics" });
    expect(panel()).not.toHaveTextContent("Natural:");
    expect(panel()).toHaveTextContent(ledgerNote);
    await user.click(
      screen.getByRole("checkbox", { name: "Exact payout ledger" }),
    );
    await screen.findByRole("region", { name: "Distribution metrics" });
    await vi.waitFor(() =>
      expect(panel().querySelector(".ui-panel-footer")).toBeNull(),
    );
  });

  it.each([false, true])(
    "says why there is no distribution, and nothing about a ledger (ledger %s)",
    async (ticked) => {
      const { user } = await renderPanels((sheet) => {
        return draftSheet(sheet, "finalPool", "verification");
      });
      if (ticked) {
        await user.click(
          screen.getByRole("checkbox", { name: "Exact payout ledger" }),
        );
      }
      const panel = await screen.findByRole("region", {
        name: "Distribution metrics",
      });
      expect(panel).toHaveTextContent(
        "Multi-spin evaluator (v8); single-spin natural enumeration does not apply.",
      );
      expect(within(panel).queryByRole("table")).toBeNull();
      expect(panel).not.toHaveTextContent("ledger");
      expect(screen.queryByText(/Exact payout ledger \(/u)).toBeNull();
    },
  );

  it("heads the reel table with strip facts, and independent cells with their weights", async () => {
    const { user } = await renderPanels();
    await user.click(screen.getByRole("button", { name: "Modes & Reels" }));
    const reels = () => screen.getByRole("region", { name: "Symbols by reel" });
    expect(reels().querySelector(".ui-panel-header")).toHaveTextContent(
      "Strip lengths: 4 · 4 · 4 · 4 · 4Total cycle: 1024",
    );
    expect(reels().querySelector(".ui-panel-footer")).toHaveTextContent(
      stripsNote,
    );
    expect(screen.queryByText("Ordered reel strips")).toBeNull();

    await user.click(
      screen.getByRole("checkbox", { name: "Full reel strips" }),
    );
    expect(await screen.findByText("(1 reels)")).toBeVisible();
    expect(reels().querySelector(".ui-panel-footer")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Hold & Spin" }));
    for (let pass = 0; pass < 2; pass++) {
      const cells = await screen.findByRole("region", {
        name: "Symbols by weight",
      });
      expect(cells.querySelector(".ui-panel-header")).toHaveTextContent(
        "Source: Independent cell weightsTotal weight: 10",
      );
      expect(cells.querySelector(".ui-panel-footer")).toBeNull();
      await user.click(
        screen.getByRole("checkbox", { name: "Full reel strips" }),
      );
    }
  });

  it("points phones at Export & Print", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width") || query.includes("width <="),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const { user } = await renderPanels();
    expect(
      screen.getByRole("region", { name: "Distribution metrics" }),
    ).toHaveTextContent(
      "Turn it on under Include appendices in Export & Print.",
    );
    await user.click(screen.getByRole("button", { name: "Modes & Reels" }));
    expect(
      screen.getByRole("region", { name: "Symbols by reel" }),
    ).toHaveTextContent(
      "Turn on Full reel strips under Include appendices in Export & Print.",
    );
  });

  it("groups the three downloads, keeps Copy Markdown apart and names a running one by what it shows", async () => {
    const { user } = await renderPanels();
    const inspector = screen.getByRole("complementary", {
      name: "PAR sheet export",
    });
    const group = within(inspector).getByRole("group", { name: "Download" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((button) => [button.textContent, button.ariaLabel]),
    ).toEqual([
      ["Markdown", "Download Markdown (.md)"],
      ["CSV", "Download CSV (.csv)"],
      ["HTML", "Download HTML (.html)"],
    ]);
    const copy = within(inspector).getByRole("button", {
      name: "Copy Markdown",
    });
    expect(group).not.toContainElement(copy);
    expect(copy.querySelector("svg")).not.toBeNull();

    await user.click(
      within(group).getByRole("button", { name: "Download CSV (.csv)" }),
    );
    expect(
      await within(inspector).findByText(
        "Download started (orchard-composed-par-sheet.md).",
      ),
    ).toBeVisible();

    clientMocks.downloadParSheetFile.mockImplementationOnce(
      () => new Promise(() => undefined),
    );
    await user.click(
      within(group).getByRole("button", { name: "Download HTML (.html)" }),
    );
    const running = within(group).getByRole("button", {
      name: "Downloading…",
    });
    expect(running).not.toHaveAttribute("aria-label");
    for (const button of within(group).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
    expect(copy).toBeDisabled();
  });

  it("distinguishes Until no win safety bound and Pay once per symbol from ordinary cascades and ways", async () => {
    const baseSheet = makeMultiModeSheet();
    const baseMode = baseSheet.modes[0]!;
    const payOnceSheet: ParSheet = {
      ...baseSheet,
      modes: [
        {
          ...baseMode,
          gridEffects: {
            repeat: "cascade",
            limit: 32,
            untilNoWin: true,
            refillTotalWeight: 0,
            refill: [],
            actions: [],
          },
          winRules: {
            between: "sum",
            stack: "highest",
            wilds: [],
            multipliers: [],
            rules: [
              {
                id: "pay-a",
                kind: "ways",
                direction: "left-to-right",
                minimum: 3,
                priority: 10,
                exclusive: false,
                overlap: true,
                within: "sum",
                symbols: ["cherry"],
                awards: [],
                payOnce: true,
              },
              {
                id: "ordinary-ways",
                kind: "ways",
                direction: "left-to-right",
                minimum: 3,
                priority: 5,
                exclusive: false,
                overlap: true,
                within: "sum",
                symbols: ["coin"],
                awards: [],
              },
            ],
          },
        },
        ...baseSheet.modes.slice(1),
      ],
    };
    const { user } = await renderPanels(() => payOnceSheet);

    await user.click(screen.getByRole("button", { name: "Modes & Reels" }));
    expect(
      screen.getByRole("heading", {
        name: /Grid effects · cascade · Until no win \(safety bound 32 falls\)/i,
      }),
    ).toBeVisible();
    expect(
      screen.getByText(
        /Repeats until a losing grid; fails the round without crediting if a win remains after fall 32/i,
      ),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Paytable & Rules" }));
    expect(screen.getByText("ways · Pay once per symbol")).toBeVisible();
    expect(screen.getByText("ways")).toBeVisible();
  });

  it("lists the cascade multiplier steps of the base spin", async () => {
    const baseSheet = makeMultiModeSheet();
    const sheet: ParSheet = {
      ...baseSheet,
      modes: [
        {
          ...baseSheet.modes[0]!,
          gridEffects: {
            repeat: "cascade",
            limit: 4,
            cascadeMultipliers: [1, 2, 3, 5],
            refillTotalWeight: 0,
            refill: [],
            actions: [],
          },
        },
        ...baseSheet.modes.slice(1),
      ],
    };
    const { user } = await renderPanels(() => sheet);

    await user.click(screen.getByRole("button", { name: "Modes & Reels" }));
    expect(
      screen.getByText(
        /Cascade multipliers: ×1, ×2, ×3, ×5 for each winning grid in turn/,
      ),
    ).toBeVisible();
  });

  it("describes the eligible reels and scoring for a reel shift", async () => {
    const baseSheet = makeMultiModeSheet();
    const { user } = await renderPanels(() => ({
      ...baseSheet,
      modes: [
        {
          ...baseSheet.modes[0]!,
          gridEffects: {
            repeat: "none",
            limit: 0,
            refillTotalWeight: 0,
            refill: [],
            actions: [],
            reelShift: { marker: "cherry", reels: [0, 2, 4] },
          },
        },
        ...baseSheet.modes.slice(1),
      ],
    }));

    await user.click(screen.getByRole("button", { name: "Modes & Reels" }));
    expect(
      screen.getByRole("heading", { name: "Grid effects · Reel shift" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Marker cherry can shift reels 1, 3, 5 down when it is just above the grid. Score the initial grid and score again only if a reel moves.",
      ),
    ).toBeVisible();
  });

  it("describes the collector, values and removal for symbol drops", async () => {
    const baseSheet = makeMultiModeSheet();
    const { user } = await renderPanels(() => ({
      ...baseSheet,
      modes: [
        {
          ...baseSheet.modes[0]!,
          gridEffects: {
            repeat: "none",
            limit: 0,
            refillTotalWeight: 0,
            refill: [],
            actions: [],
            symbolDrops: {
              collector: "K",
              values: [
                ["P", "1000000"],
                ["Q", "2500000"],
              ],
              leave: "collected",
            },
          },
        },
        ...baseSheet.modes.slice(1),
      ],
    }));

    await user.click(screen.getByRole("button", { name: "Modes & Reels" }));
    expect(
      screen.getByRole("heading", { name: "Grid effects · Symbol drops" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Collector K. Values P 1×, Q 2.5×. Value symbols leave only when collected. A run with the same first three tiles pays only what it adds.",
      ),
    ).toBeVisible();
  });
});
