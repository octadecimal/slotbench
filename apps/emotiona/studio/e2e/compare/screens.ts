import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import {
  closePhonePanelSheet,
  isPhoneViewport,
  openAccountMenu,
  openDraftMenu,
  openSavedHistory,
  openStage,
  openUtilityPanel,
  saveDraft,
  selectSweepSetting,
  utilityPanel,
} from "../studio-panels.ts";

export const widths = [1440, 390] as const;
export type Width = (typeof widths)[number];

export interface Screen {
  readonly name: string;
  /** Who is signed in. */
  readonly as: "member" | "root" | "nobody";
  readonly path: string;
  /** Both widths unless it says otherwise. */
  readonly widths?: readonly Width[];
  readonly prepare?: (page: Page) => Promise<void>;
  /** The steps from `path` to the screen. */
  readonly open?: (page: Page) => Promise<void>;
  /** What must be visible before the picture is taken. */
  readonly shows: (page: Page) => Locator;
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

const heading = (name: string) => (page: Page) =>
  page.getByRole("heading", { name, exact: true });

/** A text inside the phone's inspector sheet. */
const inSheet = (text: string) => (page: Page) =>
  page.getByRole("dialog").getByText(text).first();

/**
 * The line Home shows once it has counted the saved games. "Your games" is up
 * before that, over a taller loading list.
 */
const emptyHome = (page: Page) => page.getByText(/^No saved games yet/u);

async function newGame(page: Page) {
  await button(page, "Start Pocket Lines").click();
  await expect(heading("Game overview")(page)).toBeVisible();
}

const stage = (name: string) => async (page: Page) => {
  await newGame(page);
  if (name !== "Game") await openStage(page, name);
};

async function search(
  page: Page,
  repeat = false,
  ready = heading("Payout ranges"),
) {
  let start = button(page, "Start search");
  if (repeat) {
    const again = button(page, "Search again");
    if (await again.isVisible()) {
      start = again;
    } else {
      await page
        .getByRole("region", { name: "Live search" })
        .getByRole("button", { name: "Budget", exact: true })
        .click();
    }
  }
  const submitted = page.waitForResponse(
    (reply) =>
      new URL(reply.url()).pathname === "/api/generation/jobs" &&
      reply.request().method() === "POST",
  );
  await start.click();
  const reply = await submitted;
  expect(reply.ok()).toBe(true);
  await closePhonePanelSheet(page);
  await expect(page.getByText("Search complete").first()).toBeVisible({
    timeout: 120_000,
  });
  await button(page, "Analyze result").first().click();
  await expect(ready(page)).toBeVisible();
}

/** Searches for a result and selects it, which Analyze and Export need. */
const withResult = (name: "Analyze" | "Export") => async (page: Page) => {
  await stage("Generate")(page);
  await search(page);
  if (name !== "Analyze") await openStage(page, name);
};

async function openAnalysisView(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "Analysis views" })
    .getByRole("button", { name, exact: true })
    .click();
}

const section =
  (area: "Analysis" | "Export", name: string) => async (page: Page) => {
    await withResult(area === "Analysis" ? "Analyze" : "Export")(page);
    await page
      .getByRole("navigation", { name: `${area} views` })
      .getByRole("button", { name, exact: true })
      .click();
  };

const overviewInspector = (name: string) => async (page: Page) => {
  await withResult("Analyze")(page);
  await openUtilityPanel(page, "Inspector");
  await utilityPanel(page, "Range inspector")
    .getByRole("tab", { name })
    .click();
};

async function openSweepResult(page: Page) {
  await section("Analysis", "Parameter sweep")(page);
  const sweep = page.getByRole("region", { name: "Parameter Sweep" });
  await sweep
    .getByLabel("Parameter", { exact: true })
    .selectOption({ label: "Reel 1 · Cherry stops" });
  await selectSweepSetting(page, sweep, "Seeds per point", "64");
  await sweep
    .getByRole("group", { name: "Points" })
    .getByRole("button", { name: "3", exact: true })
    .click();
  await sweep.getByLabel(/Lower bound/u).fill("1");
  await sweep.getByLabel(/Upper bound/u).fill("3");
  await button(page, "Run sweep").click();
  await expect(sweep.getByText("Sweep finished.", { exact: true })).toBeVisible(
    {
      timeout: 30_000,
    },
  );
  await sweep.getByText("Sweep evidence", { exact: true }).click();
}

const accounts = (page: Page) => button(page, "Accounts").click();

const verifierSample = (page: Page) =>
  page.getByRole("button", { name: /Composed Features/u }).click();

async function openPlaytest(page: Page) {
  await newGame(page);
  await button(page, "Playtest").and(page.locator(":visible")).first().click();
}

async function openWagerSettings(page: Page) {
  await button(page, "Start 5×3 Lines").click();
  await page.locator('[data-tour="game-tab-features"]').click();
  await button(page, "Enable Free Spins").click();
  const inspector = await openUtilityPanel(page, "Inspector");
  await inspector
    .getByRole("radiogroup", { name: "Free spins awarded presets" })
    .getByRole("radio", { name: "10", exact: true })
    .click();
  await closePhonePanelSheet(page);
  await page
    .getByRole("region", { name: "Wager modes" })
    .getByRole("switch", { name: "Buy Free Spins", exact: true })
    .check();
  await page
    .getByRole("group", { name: "Active wager mode" })
    .getByRole("button", { name: /^Buy Free Spins ·/u })
    .click();
  await openStage(page, "Optimize");
  if (isPhoneViewport(page)) {
    await page.locator('[data-tour="optimize-priorities-trigger"]').click();
  }
  await button(page, "Price discovery only").click();
}

async function compareRuns(page: Page, tab: "Differences" | "Provenance") {
  await withResult("Analyze")(page);
  await openStage(page, "Generate");
  await search(page, true);
  await openAnalysisView(page, "Compare runs");
  const other = page.getByLabel("Other run", { exact: true });
  await expect(other).toBeEnabled();
  await other.selectOption({ index: 1 });
  await button(page, "Compare").click();
  await expect(heading("Where return changed")(page)).toBeVisible();
  await openUtilityPanel(page, "Inspector");
  await utilityPanel(page, "Compare Runs")
    .getByRole("tab", { name: tab, exact: true })
    .click();
}

async function sampleInspector(
  page: Page,
  view: "Sessions" | "Convergence",
  tab: string,
) {
  await section("Analysis", view)(page);
  const region = page.getByRole("region", { name: view, exact: true });
  await region.getByLabel("Sample seed").fill("1".repeat(64));
  if (view === "Sessions") {
    await region.getByLabel("Rounds per session").selectOption("10");
  } else {
    await region.getByLabel("Maximum sample size").selectOption("1000");
  }
  await button(page, "Run sample").click();
  await region
    .getByRole("button", {
      name: view === "Sessions" ? /^Lowest/u : /^100 rounds/u,
    })
    .click();
  await openUtilityPanel(page, "Inspector");
  await utilityPanel(
    page,
    view === "Sessions" ? "Session replay" : "Convergence",
  )
    .getByRole("tab", { name: tab, exact: true })
    .click();
}

/**
 * A stage as it opens, which on a wide screen includes its inspector, and the
 * inspector sheet that a phone opens over it.
 */
function stageScreens(
  name: string,
  open: (page: Page) => Promise<void>,
  shows: Screen["shows"],
  inspectorShows: string,
): Screen[] {
  const slug = name.toLowerCase();
  return [
    { name: slug, as: "member", path: "/", open, shows },
    {
      name: `${slug}-inspector`,
      as: "member",
      path: "/",
      widths: [390],
      open: async (page) => {
        await open(page);
        await openUtilityPanel(page, "Inspector");
      },
      shows: inSheet(inspectorShows),
    },
  ];
}

const gameView = (view: string) => async (page: Page) => {
  await button(page, "Start 5×3 Lines").click();
  await page
    .getByRole("group", { name: "Game views" })
    .getByRole("button", { name: view, exact: true })
    .click();
};

const reelStop = (page: Page) =>
  page.getByRole("button", { name: /^Reel 1, stop 2,/u });

const enableFeature = (name: string) => async (page: Page) => {
  await gameView("Features")(page);
  await button(page, `Enable ${name}`).click();
};

const editorScreens: readonly Screen[] = [
  ...stageScreens(
    "Paytable",
    gameView("Paytable"),
    (page) => page.getByRole("table", { name: "Paytable", exact: true }),
    "Paytable",
  ),
  {
    name: "symbols",
    as: "member",
    path: "/",
    open: gameView("Symbols"),
    shows: (page) => page.getByRole("group", { name: "Symbol library" }),
  },
  ...stageScreens("Reels", gameView("Reels"), reelStop, "Reel"),
  {
    name: "paylines",
    as: "member",
    path: "/",
    open: gameView("Paylines"),
    shows: (page) => page.getByRole("region", { name: "Payline editor" }),
  },
  {
    name: "editor-paylines-set",
    as: "member",
    path: "/",
    open: async (page) => {
      await gameView("Paylines")(page);
      if (isPhoneViewport(page)) await button(page, "Change set").click();
    },
    shows: (page) => page.getByRole("combobox", { name: "Load preset" }),
  },
  {
    name: "theme",
    as: "member",
    path: "/",
    open: gameView("Theme"),
    shows: (page) => page.getByRole("region", { name: "Presets" }),
  },
  {
    name: "editor-theme-presets",
    as: "member",
    path: "/",
    widths: [390],
    open: async (page) => {
      await gameView("Theme")(page);
      await page
        .getByRole("region", { name: "Presets" })
        .getByRole("button")
        .click();
    },
    shows: inSheet("Presets"),
  },
  ...[false, true].map((confirm): Screen => ({
    name: confirm ? "editor-delete-artwork" : "editor-asset-upload",
    as: "member",
    path: "/",
    open: async (page) => {
      await gameView("Theme")(page);
      if (confirm) await saveDraft(page);
      const logo = page.getByRole("region", { name: "Game logo" });
      await logo.getByRole("button").click();
      if (confirm) {
        await page.getByLabel("Upload logo file").setInputFiles({
          name: "logo.svg",
          mimeType: "image/svg+xml",
          buffer: Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>',
          ),
        });
        await button(page, "Remove logo").click();
        await page
          .getByRole("button", { name: /^Delete unused asset/u })
          .click();
      }
    },
    shows: confirm
      ? (page) =>
          page.getByRole("alertdialog", { name: "Delete unused artwork?" })
      : (page) => button(page, "Upload logo"),
  })),
  {
    name: "editor-symbol-details",
    as: "member",
    path: "/",
    open: async (page) => {
      await gameView("Symbols")(page);
      await page
        .getByRole("group", { name: "Symbol library" })
        .getByRole("button", { name: "Diamond", exact: true })
        .click();
    },
    shows: heading("Diamond"),
  },
  {
    name: "editor-paytable-award",
    as: "member",
    path: "/",
    open: async (page) => {
      await gameView("Paytable")(page);
      await page.getByRole("button", { name: /^Cherry, 3 matches/u }).click();
    },
    shows: (page) =>
      utilityPanel(page, "Inspector").getByRole("switch", { name: "Lock" }),
  },
  {
    name: "editor-reel-stop",
    as: "member",
    path: "/",
    open: async (page) => {
      await gameView("Reels")(page);
      await reelStop(page).click();
    },
    shows: heading("Reel 1 · stop 2"),
  },
  ...["Configure lengths", "Draw source", "Weights and arrangement"].map(
    (section): Screen => ({
      name: `editor-reel-${section.toLowerCase().replaceAll(" ", "-")}`,
      as: "member",
      path: "/",
      open: async (page) => {
        await gameView("Reels")(page);
        await reelStop(page).click();
        await utilityPanel(page, "Inspector")
          .getByText(section, { exact: true })
          .click();
      },
      shows: (page) =>
        utilityPanel(page, "Inspector")
          .locator("details[open] > summary")
          .filter({ hasText: section }),
    }),
  ),
  {
    name: "editor-reel-independent",
    as: "member",
    path: "/",
    open: async (page) => {
      await gameView("Reels")(page);
      const inspector = await openUtilityPanel(page, "Inspector");
      await inspector.getByText("Draw source", { exact: true }).click();
      await inspector.getByLabel("Draw source").selectOption("independent");
      await closePhonePanelSheet(page);
    },
    shows: (page) =>
      page.getByRole("group", { name: "Independent weights", exact: true }),
  },
  {
    name: "editor-win-rules",
    as: "member",
    path: "/",
    open: gameView("Win rules"),
    shows: (page) => button(page, "Add rule"),
  },
  ...[false, true].map((invalid): Screen => ({
    name: invalid ? "editor-invalid-rule" : "editor-pending-rule",
    as: "member",
    path: "/",
    open: async (page) => {
      await gameView("Win rules")(page);
      await button(page, "Add rule").click();
      if (invalid) {
        const inspector = await openUtilityPanel(page, "Inspector");
        const count = inspector.getByRole("spinbutton", {
          name: "Award count",
        });
        await count.fill("0");
        await count.press("Tab");
      }
    },
    shows: invalid
      ? (page) =>
          utilityPanel(page, "Inspector")
            .getByRole("spinbutton", { name: "Award count" })
            .and(page.locator('[aria-invalid="true"]'))
      : (page) =>
          button(page, "Apply win rules").and(page.locator(":visible")).first(),
  })),
  {
    name: "editor-features-empty",
    as: "member",
    path: "/",
    open: gameView("Features"),
    shows: (page) => button(page, "Enable Free Spins"),
  },
  ...["Free Spins", "Hold & Spin"].flatMap((feature): Screen[] => {
    const slug = feature === "Free Spins" ? "free-spins" : "hold-spin";
    return [
      {
        name: `editor-${slug}`,
        as: "member",
        path: "/",
        open: enableFeature(feature),
        shows: (page) => page.getByRole("group", { name: "Feature flow" }),
      },
      {
        name: `editor-${slug}-entry`,
        as: "member",
        path: "/",
        open: async (page) => {
          await enableFeature(feature)(page);
          await page
            .getByRole("group", { name: "Feature flow" })
            .getByRole("button", {
              name: feature === "Free Spins" ? /Entry trigger/u : /3\+ Bells/u,
            })
            .click();
          const inspector = await openUtilityPanel(page, "Inspector");
          await inspector.getByText("Custom values", { exact: true }).click();
        },
        shows: (page) =>
          utilityPanel(page, "Inspector").getByLabel("Entry threshold"),
      },
      {
        name: `editor-${slug}-rules`,
        as: "member",
        path: "/",
        open: async (page) => {
          await enableFeature(feature)(page);
          await page.getByRole("tab", { name: "Rules", exact: true }).click();
        },
        shows: (page) =>
          page.getByRole("list", {
            name:
              feature === "Free Spins"
                ? "Ordered feature rules"
                : "Ordered Hold & Spin rules",
          }),
      },
      {
        name: `editor-${slug}-test`,
        as: "member",
        path: "/",
        open: async (page) => {
          await enableFeature(feature)(page);
          await page.getByRole("tab", { name: "Test", exact: true }).click();
        },
        shows: (page) => button(page, "Run seeded round"),
      },
    ];
  }),
  {
    name: "editor-grid-effects",
    as: "member",
    path: "/",
    open: async (page) => {
      await enableFeature("Grid effects")(page);
      await button(page, "Rules").click();
      await button(page, "Add action").click();
    },
    shows: (page) =>
      page.getByRole("group", { name: "2. Mystery replacement" }),
  },
  {
    name: "editor-wager-modes",
    as: "member",
    path: "/",
    open: async (page) => {
      await enableFeature("Free Spins")(page);
      await openUtilityPanel(page, "Inspector");
      await page
        .getByRole("radiogroup", { name: "Free spins awarded presets" })
        .getByRole("radio", { name: "10", exact: true })
        .click();
      await closePhonePanelSheet(page);
      await page.getByRole("switch", { name: "Ante Bet", exact: true }).check();
      await page
        .getByRole("switch", { name: "Buy Free Spins", exact: true })
        .check();
    },
    shows: (page) => page.getByRole("button", { name: /^Buy Free Spins ·/u }),
  },
];

/**
 * Every screen that is compared, at each width. To add one, add an entry: a
 * name for its pictures, who sees it, the way there and what it must show.
 */
export const screens: readonly Screen[] = [
  { name: "home", as: "member", path: "/", shows: emptyHome },
  {
    name: "new-game",
    as: "member",
    path: "/",
    open: async (page) => {
      await expect(emptyHome(page)).toBeVisible({ timeout: 30_000 });
      await button(page, "New game").click();
    },
    shows: (page) => page.getByRole("dialog", { name: "New game" }),
  },
  ...stageScreens(
    "Game",
    stage("Game"),
    heading("Game overview"),
    "Game summary",
  ),
  ...editorScreens,
  ...stageScreens(
    "Targets",
    stage("Targets"),
    heading("Planned payout mix"),
    "Bucket 3 of 5",
  ),
  ...stageScreens(
    "Optimize",
    stage("Optimize"),
    heading("Before you run"),
    "Search strategy",
  ),
  ...stageScreens(
    "Generate",
    stage("Generate"),
    heading("Payout buckets"),
    "Search console",
  ),
  ...stageScreens(
    "Analyze",
    withResult("Analyze"),
    heading("Payout ranges"),
    "Range inspector",
  ),
  ...(
    [
      ["distribution", "Distribution", heading("Exact payouts")],
      ["sessions", "Sessions", heading("No sample yet")],
      [
        "symbols-lines",
        "Symbols & lines",
        (page: Page) => page.getByLabel("Breakdown payout"),
      ],
      [
        "features",
        "Features",
        (page: Page) =>
          page.getByRole("region", { name: "Features", exact: true }),
      ],
      ["pool-diversity", "Pool diversity", heading("Variety within payouts")],
      ["convergence", "Convergence", heading("No sample yet")],
      ["compare-runs", "Compare runs", heading("Nothing to compare yet")],
      [
        "parameter-sweep",
        "Parameter sweep",
        (page: Page) => page.getByRole("region", { name: "Parameter Sweep" }),
      ],
    ] as const
  ).map(([slug, label, shows]): Screen => ({
    name: `analyze-${slug}`,
    as: "member",
    path: "/",
    open: section("Analysis", label),
    shows,
  })),
  {
    name: "analyze-payout-inspector",
    as: "member",
    path: "/",
    open: async (page) => {
      await section("Analysis", "Distribution")(page);
      await page
        .getByRole("group", { name: "Exact payouts chart" })
        .getByRole("button")
        .first()
        .click();
      await openUtilityPanel(page, "Inspector");
    },
    shows: (page) =>
      page.getByRole("tabpanel", { name: "Payout", exact: true }),
  },
  {
    name: "analyze-sweep-result",
    as: "member",
    path: "/",
    open: openSweepResult,
    shows: (page) => button(page, "Inspecting"),
  },
  {
    name: "analyze-sweep-inspector",
    as: "member",
    path: "/",
    open: async (page) => {
      await section("Analysis", "Parameter sweep")(page);
      await openUtilityPanel(page, "Inspector");
    },
    shows: (page) => button(page, "Back to comparison"),
  },
  {
    name: "analyze-sweep-result-inspector",
    as: "member",
    path: "/",
    open: async (page) => {
      await openSweepResult(page);
      await openUtilityPanel(page, "Inspector");
      await utilityPanel(page, "Parameter Sweep")
        .getByRole("button", { name: "Sweep", exact: true })
        .click();
    },
    shows: (page) => page.getByRole("button", { name: /^Reproduce /u }),
  },
  {
    name: "analyze-sweep-configuration",
    as: "member",
    path: "/",
    open: async (page) => {
      await section("Analysis", "Parameter sweep")(page);
      await page
        .getByLabel("Parameter", { exact: true })
        .selectOption({ label: "Reel 1 · Cherry stops" });
      await openUtilityPanel(page, "Inspector");
      await utilityPanel(page, "Parameter Sweep")
        .getByRole("button", { name: "Sweep", exact: true })
        .click();
    },
    shows: (page) => button(page, "Back to comparison"),
  },
  ...(["Differences", "Provenance"] as const).map((tab): Screen => ({
    name: `analyze-compare-${tab.toLowerCase()}`,
    as: "member",
    path: "/",
    open: (page) => compareRuns(page, tab),
    shows: (page) => page.getByRole("tabpanel", { name: tab, exact: true }),
  })),
  ...(["Symbol", "Event", "Run details"] as const).map((tab): Screen => ({
    name: `analyze-breakdown-${tab.toLowerCase().replaceAll(" ", "-")}`,
    as: "member",
    path: "/",
    open: async (page) => {
      await section("Analysis", "Symbols & lines")(page);
      if (tab === "Event") {
        await page
          .locator(".breakdown-symbol-rows button.breakdown-row")
          .first()
          .click();
        await page
          .getByRole("button", { name: /Inspect award event/u })
          .first()
          .click();
      }
      await openUtilityPanel(page, "Inspector");
      await page
        .getByRole("tablist", { name: "Breakdown inspector views" })
        .getByRole("tab", { name: tab, exact: true })
        .click();
    },
    shows: (page) =>
      tab === "Event"
        ? page.locator(".analysis-event-inspector")
        : page.getByRole("tabpanel", { name: tab, exact: true }),
  })),
  {
    name: "analyze-recorded-event",
    as: "member",
    path: "/",
    open: async (page) => {
      await section("Analysis", "Distribution")(page);
      await page
        .getByRole("group", { name: "Exact payouts chart" })
        .getByRole("button", { name: /^[1-9].* payout/u })
        .first()
        .click();
      await openUtilityPanel(page, "Inspector");
      await page.getByRole("button", { name: /^Replay a .* round$/u }).click();
    },
    shows: heading("Recorded event"),
  },
  {
    name: "analyze-no-result",
    as: "member",
    path: "/",
    open: async (page) => {
      await stage("Analyze")(page);
      await openAnalysisView(page, "Compare runs");
    },
    shows: (page) => button(page, "Open Generate").first(),
  },
  {
    name: "analyze-evidence-unavailable",
    as: "member",
    path: "/",
    open: async (page) => {
      await stage("Generate")(page);
      await page.route("**/api/generation/jobs/*/analysis", (route) =>
        route.fulfill({ status: 503, json: { error: "Analysis unavailable" } }),
      );
      await search(page, false, (shot) => button(shot, "Retry analysis"));
    },
    shows: (page) => button(page, "Retry analysis"),
  },
  {
    name: "analyze-run-details",
    as: "member",
    path: "/",
    open: overviewInspector("Run details"),
    shows: (page) => page.getByRole("tabpanel", { name: "Run details" }),
  },
  ...(
    [
      ["session", "Sessions", "Session"],
      ["session-run", "Sessions", "Run details"],
      ["checkpoint", "Convergence", "Checkpoint"],
      ["checkpoint-run", "Convergence", "Run details"],
    ] as const
  ).map(([slug, view, tab]): Screen => ({
    name: `analyze-inspector-${slug}`,
    as: "member",
    path: "/",
    open: (page) => sampleInspector(page, view, tab),
    shows: (page) => page.getByRole("tabpanel", { name: tab, exact: true }),
  })),
  ...stageScreens(
    "Export",
    withResult("Export"),
    (page) => page.getByText("Mandatory checks passed"),
    "Export settings",
  ),
  {
    name: "export-draft",
    as: "member",
    path: "/",
    open: stage("Export"),
    shows: (page) => button(page, "Go to Generate"),
  },
  {
    name: "export-review-blocked",
    as: "member",
    path: "/",
    open: async (page) => {
      await page.route("**/api/generation/jobs/*/package-readiness", (route) =>
        route.fulfill({
          status: 503,
          json: { error: "Run evidence unavailable" },
        }),
      );
      await withResult("Export")(page);
    },
    shows: (page) => button(page, "Recheck run"),
  },
  ...(
    [
      ["package", "Package", heading("Package contents")],
      [
        "par-sheet",
        "PAR sheet",
        (page: Page) => page.getByRole("region", { name: "PAR sheet preview" }),
      ],
      ["round-replay", "Round replay", heading("Event stream")],
    ] as const
  ).map(([slug, label, shows]): Screen => ({
    name: `export-${slug}`,
    as: "member",
    path: "/",
    open: section("Export", label),
    shows,
  })),
  {
    name: "optimize-candidate",
    as: "member",
    path: "/",
    open: async (page) => {
      await stage("Optimize")(page);
      await page.locator('[data-tour="optimize-run"]').click();
      const candidate = page.locator(".studio-fit-row-trigger").first();
      await expect(candidate).toBeVisible({ timeout: 120_000 });
      await candidate.click();
    },
    shows: (page) =>
      page.locator('[data-tour="optimize-apply"]:visible').first(),
  },
  {
    name: "optimize-settings",
    as: "member",
    path: "/",
    open: openWagerSettings,
    shows: (page) => page.getByLabel("Wager cost min"),
  },
  {
    name: "playtest",
    as: "member",
    path: "/",
    open: openPlaytest,
    shows: (page) => page.getByRole("button", { name: /^Spin · 1×/u }),
  },
  {
    name: "playtest-session",
    as: "member",
    path: "/",
    open: async (page) => {
      await openPlaytest(page);
      await page.getByRole("button", { name: /^Spin · 1×/u }).click();
      await expect(page.getByText(/Spin #1 settled/u)).toBeVisible();
      if (isPhoneViewport(page)) await button(page, "Session").click();
    },
    shows: (page) =>
      page.getByRole("button", { name: /^Inspect spin #1,/u }).first(),
  },
  {
    name: "playtest-popover",
    as: "member",
    path: "/",
    widths: [390],
    open: async (page) => {
      await openPlaytest(page);
      await button(page, "Auto").click();
    },
    shows: (page) => button(page, "Auto 50"),
  },
  {
    name: "tour-step",
    as: "member",
    path: "/",
    open: async (page) => {
      await newGame(page);
      if ((page.viewportSize()?.width ?? 0) <= 640) {
        const menu = await openDraftMenu(page);
        await button(page, "Tour").and(menu.getByRole("button")).click();
      } else await button(page, "Tour").click();
      await button(page, "Start Overview tour").click();
    },
    shows: (page) =>
      page
        .locator('[data-tour-card="active"]')
        .filter({ hasText: "Meet the live 5×3 Game overview" }),
  },
  {
    name: "menu",
    as: "member",
    path: "/",
    open: async (page) => {
      await newGame(page);
      await openAccountMenu(page);
    },
    shows: (page) => button(page, "Sign out"),
  },
  {
    name: "saved-history",
    as: "member",
    path: "/",
    open: async (page) => {
      await newGame(page);
      await saveDraft(page);
      await openSavedHistory(page, "Draft steps");
    },
    shows: (page) =>
      page
        .getByRole("dialog", { name: "Saved history" })
        .getByRole("tabpanel", { name: "Draft steps" }),
  },
  {
    name: "accounts",
    as: "root",
    path: "/",
    open: (page) => button(page, "Accounts").click(),
    shows: (page) => button(page, "View studio-member"),
  },
  {
    name: "your-account",
    as: "member",
    path: "/",
    open: (page) => button(page, "Your account").click(),
    shows: (page) => page.getByLabel("Current password"),
  },
  {
    name: "account-add-member",
    as: "root",
    path: "/",
    open: async (page) => {
      await accounts(page);
      await button(page, "Add member").click();
    },
    shows: (page) => page.getByLabel("Initial password"),
  },
  {
    name: "account-detail",
    as: "root",
    path: "/",
    open: async (page) => {
      await accounts(page);
      await button(page, "View studio-member").click();
    },
    shows: (page) => button(page, "Disable studio-member"),
  },
  {
    name: "operations",
    as: "root",
    path: "/",
    open: async (page) => {
      await accounts(page);
      await page.getByRole("tab", { name: "Operations", exact: true }).click();
    },
    shows: heading("Workers & Queue"),
  },
  {
    name: "release-history",
    as: "member",
    path: "/",
    prepare: async (page) => {
      await page.route(
        (url) => url.pathname === "/",
        async (route) => {
          const response = await route.fetch();
          const summary = "Keep the Studio layout consistent";
          const release = JSON.stringify({
            runtimeDigest: "a".repeat(64),
            entries: [
              {
                sha: "1".repeat(40),
                version: "0.18.1",
                date: "2026-12-14",
                summary,
                subjects: [summary],
              },
            ],
          });
          const stamp = `<script id="emotiona-release-history" type="application/json" data-build-kind="preview">${release}</script>`;
          const body = (await response.text()).replace(
            "</head>",
            `${stamp}</head>`,
          );
          await route.fulfill({ response, body });
        },
      );
    },
    open: async (page) => {
      await expect(emptyHome(page)).toBeVisible();
      await page
        .getByRole("button", { name: /changelog/u })
        .first()
        .click();
    },
    shows: (page) =>
      page
        .getByRole("region", { name: "Release history" })
        .getByRole("heading")
        .first(),
  },
  {
    name: "run-keeping",
    as: "member",
    path: "/",
    open: async (page) => {
      await withResult("Analyze")(page);
      await saveDraft(page);
      await openSavedHistory(page, "Runs");
    },
    shows: (page) => page.getByRole("button", { name: /^Keep\b/u }).first(),
  },
  {
    name: "confirm-dialog",
    as: "root",
    path: "/",
    open: async (page) => {
      await button(page, "Accounts").click();
      await button(page, "View studio-member").click();
      await button(page, "Disable studio-member").click();
    },
    shows: (page) =>
      page.getByRole("alertdialog", { name: "Disable studio-member?" }),
  },
  {
    name: "sign-in",
    as: "nobody",
    path: "/sign-in",
    shows: (page) => button(page, "Sign in"),
  },
  {
    name: "sign-in-error",
    as: "nobody",
    path: "/sign-in",
    open: async (page) => {
      await page.getByLabel("Username").fill("studio-member");
      await page.getByLabel("Password").fill("incorrect");
      await button(page, "Sign in").click();
    },
    shows: (page) => page.getByText("The username or password is incorrect."),
  },
  {
    name: "sign-in-expired",
    as: "nobody",
    path: "/sign-in?expired=1",
    shows: (page) =>
      page.getByRole("status").filter({ hasText: "Your session ended." }),
  },
  {
    name: "verifier",
    as: "nobody",
    path: "/verify",
    shows: heading("Verify an Emotiona archive"),
  },
  {
    name: "verifier-result",
    as: "nobody",
    path: "/verify",
    open: verifierSample,
    shows: heading("Every offline check passed"),
  },
  ...(
    [
      ["Pool", heading("Payout bands")],
      [
        "Round replay",
        (page: Page) => page.getByLabel("Event timeline scrubber"),
      ],
      ["Playtest", (page: Page) => page.getByLabel("Playtest cabinet grid")],
      ["Files", (page: Page) => page.getByLabel("Verified archive files")],
    ] as const
  ).map(([tab, shows]): Screen => ({
    name: `verifier-${tab.toLowerCase().replaceAll(" ", "-")}`,
    as: "nobody",
    path: "/verify",
    open: async (page) => {
      await verifierSample(page);
      await page.getByRole("tab", { name: tab, exact: true }).click();
    },
    shows,
  })),
  {
    name: "openrouter-return",
    as: "nobody",
    path: "/connect/openrouter",
    shows: heading("Sign in to connect"),
  },
];

/** One picture for each screen at each of its widths. */
export const shotsOf = (list: readonly Screen[]) =>
  list.flatMap((entry) =>
    (entry.widths ?? widths).map((width) => ({
      screen: entry.name,
      width,
      entry,
    })),
  );
