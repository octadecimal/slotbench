import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveLines } from "../round-contract/resolution";
import type { GridEffectsConfigV8 } from "../round-contract/grid-effects";
import * as transport from "../auth/service-transport";
import {
  buildSampleFeatureFrames,
  FeatureSampleReplay,
  FeatureTest,
} from "./feature-test";
import {
  defaultFeatureGridEffects,
  enableGridEffects,
  GridEffectsConfigForm,
  GridEffectsEditor,
} from "./grid-effects-editor";
import { PerModeGridEffectsCard } from "./feature-editor/mode-grid-effects";
import {
  StageInspectorHostProvider,
  StageInspectorPortalHosts,
  StageInspectorScopeProvider,
  useStageInspectorHost,
} from "../stage-kit/inspector-slot";
import {
  decodeLinesDraft,
  linesAuthoringJson,
  resizeDraftDimensions,
} from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";

afterEach(() => {
  vi.restoreAllMocks();
});

const noop = () => undefined;

function GridEffectsHarness({
  initial,
  onEdit,
}: {
  initial: LinesDraft;
  onEdit: (next: LinesDraft) => void;
}) {
  const { store, setStageHost } = useStageInspectorHost(noop, noop);
  return (
    <StageInspectorHostProvider store={store}>
      <StageInspectorScopeProvider
        stageId="game"
        active
        openInspector={noop}
        closeInspector={noop}
      >
        <GridEffectsEditor
          value={initial}
          config={initial.gridEffects!}
          edit={(_label, change) => {
            onEdit(decodeLinesDraft(change(initial)));
          }}
          revisionId={1}
        />
      </StageInspectorScopeProvider>
      <aside aria-label="Inspector">
        <StageInspectorPortalHosts
          stages={["game"]}
          activeStage="game"
          available
          setStageHost={setStageHost}
        />
      </aside>
    </StageInspectorHostProvider>
  );
}

describe("grid-effects-editor and sample grid variable dimensions", () => {
  it("picks center active cell across 3×3, 7×7, and staggered layouts with inactive center fallback", () => {
    const base = decodeLinesDraft(orchardLines);

    const grid3x3 = enableGridEffects(
      resizeDraftDimensions(base, { reels: 3, rows: 3 }),
    );
    expect(grid3x3.gridEffects?.actions[0]?.select).toEqual({
      kind: "position",
      column: 1,
      row: 1,
    });

    const grid7x7 = enableGridEffects(
      resizeDraftDimensions(base, { reels: 7, rows: 7 }),
    );
    expect(grid7x7.gridEffects?.actions[0]?.select).toEqual({
      kind: "position",
      column: 3,
      row: 3,
    });

    const holeCenter = resizeDraftDimensions(
      base,
      { reels: 5, rows: 5 },
      { heights: [3, 4, 5, 4, 3], inactive: [[2, 2]] },
    );
    const enabled = enableGridEffects(holeCenter);
    expect(enabled.gridEffects?.actions[0]?.select).toEqual({
      kind: "position",
      column: 0,
      row: 0,
    });

    const featureGe = defaultFeatureGridEffects(holeCenter);
    expect(featureGe.actions[0]?.select).toEqual({
      kind: "position",
      column: 0,
      row: 0,
    });
  });

  it("allows editing position selector coordinates up to configured 7×7 bounds", async () => {
    const user = userEvent.setup();
    const base7x7 = enableGridEffects(
      resizeDraftDimensions(decodeLinesDraft(orchardLines), {
        reels: 7,
        rows: 7,
      }),
    );
    let committed: LinesDraft | undefined;

    render(
      <GridEffectsHarness
        initial={base7x7}
        onEdit={(next) => {
          committed = next;
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Rules" }));
    const columnInput = screen.getByLabelText("Column");
    const rowInput = screen.getByLabelText("Row");
    expect(columnInput).toHaveAttribute("max", "7");
    expect(rowInput).toHaveAttribute("max", "7");

    await user.clear(columnInput);
    await user.type(columnInput, "7");
    await user.clear(rowInput);
    await user.type(rowInput, "6");
    await user.click(screen.getByRole("button", { name: "Apply action" }));

    expect(committed?.gridEffects?.actions[0]?.select).toEqual({
      kind: "position",
      column: 6,
      row: 5,
    });
  });

  it("builds and renders variable-dimension and staggered sample grids without inactive symbols", () => {
    const staggered = resizeDraftDimensions(
      decodeLinesDraft(orchardLines),
      { reels: 5, rows: 5 },
      { heights: [3, 4, 5, 4, 3], inactive: [[2, 0]] },
    );
    const config = {
      modeId: "free-spins",
      symbolId: "star",
      entryThreshold: 3,
      retriggerThreshold: 3,
      initialSpins: 3,
      retriggerSpins: 2,
      initialMultiplier: 1,
      multiplierIncrement: 1,
    };
    const frames = buildSampleFeatureFrames(staggered, config, 3);
    expect(frames.length).toBeGreaterThan(1);
    expect(frames[0]?.grid).toHaveLength(25);
    // Inactive positions [0, 3], [0, 4], [2, 0] stay undefined
    expect(frames[0]?.grid[3 * 5 + 0]).toBeUndefined();
    expect(frames[0]?.grid[4 * 5 + 0]).toBeUndefined();
    expect(frames[0]?.grid[0 * 5 + 2]).toBeUndefined();

    const triggerSymbol = staggered.symbols.find(({ id }) => id === "star")!;
    render(
      <FeatureSampleReplay
        config={config}
        triggerSymbol={triggerSymbol}
        dimensions={{ reels: 5, rows: 5 }}
        {...(staggered.winRules?.layout !== undefined && {
          layout: staggered.winRules.layout,
        })}
        frames={frames}
        step={0}
        playing={false}
        onStep={() => undefined}
        onTogglePlay={() => undefined}
      />,
    );

    const grid = screen.getByRole("img", {
      name: "5 by 5 sample grid, 3 Stars",
    });
    expect(grid).toHaveAttribute("data-dense", "true");
    // 25 total cells - 18 active cells ([3,4,5,4,3] minus [2,0]) = 7 inactive tiles
    expect(grid.querySelectorAll('[data-inactive="true"]')).toHaveLength(7);
  });

  it("threads game-wide layout from FeatureTest into RoundPlayer playback", async () => {
    const user = userEvent.setup();
    const staggered = enableGridEffects(
      resizeDraftDimensions(
        decodeLinesDraft(orchardLines),
        { reels: 3, rows: 3 },
        { heights: [2, 3, 2], inactive: [] },
      ),
    );
    const { mathHash } = await resolveLines(linesAuthoringJson(staggered));
    const seed = Array.from({ length: 32 }, (_, idx) => (idx === 31 ? 3 : 0));
    const roundWire = {
      version: 1,
      streamVersion: 1,
      evaluatorVersion: 8,
      dimensions: { reels: 3, rows: 3 },
      snapshotId: mathHash,
      seed,
      wager: "1000000",
      rules: { stepLimit: 16_384, cap: staggered.targets.cap.toString() },
      total: "0",
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "round-started",
            dimensions: { reels: 3, rows: 3 },
          },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "spin-started" },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-revealed",
            stops: [0, 0, 0],
            columns: [
              ["cherry", null, null],
              ["lemon", "star", "bell"],
              ["diamond", "cherry", null],
            ],
          },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    };

    vi.spyOn(transport, "sendStudioRequest").mockResolvedValue(
      new Response(JSON.stringify(roundWire), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(<FeatureTest value={staggered} />);
    await user.click(screen.getByRole("button", { name: "Run seeded round" }));

    const slider = await screen.findByRole("slider", { name: "Round event" });
    // Seek to grid-revealed event (index 2)
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(slider).toHaveValue("2");

    const table = screen.getByRole("table", { name: "Visible grid" });
    // Two inactive slots ([0,2] and [2,2]) vs one active empty slot ([0,1])
    expect(
      within(table).getAllByRole("cell", { name: "Inactive cell" }),
    ).toHaveLength(2);
    const emptyCells = within(table).getAllByRole("cell", {
      name: "Empty cell",
    });
    expect(emptyCells).toHaveLength(1);
    expect(emptyCells[0]).toHaveTextContent("—");
  });

  it("authors Until no win cascades with locked 32-fall safety bound and editable refill weights", async () => {
    const user = userEvent.setup();
    const draft = enableGridEffects(decodeLinesDraft(orchardLines));
    const symbols = draft.symbols.filter(({ enabled }) => enabled);
    const onSave = vi.fn();

    render(
      <GridEffectsConfigForm
        config={{
          repeat: "cascade",
          limit: 4,
          refill: symbols.map((s) => [s.id, 1]),
          actions: [],
        }}
        symbols={symbols}
        allowFeatureScope={false}
        onSave={onSave}
      />,
    );

    const limitInput = screen.getByLabelText("Repeat limit");
    expect(limitInput).toHaveValue(4);
    expect(limitInput).toBeEnabled();

    const untilNoWinToggle = screen.getByRole("checkbox", {
      name: /Until no win/i,
    });
    await user.click(untilNoWinToggle);

    expect(limitInput).toHaveValue(32);
    expect(limitInput).toBeDisabled();
    expect(
      screen.getByText(/32-fall safety bound.*fails the round/i),
    ).toBeVisible();

    // Refill weights remain editable.
    const cherryWeight = screen.getByLabelText("Cherry weight");
    await user.clear(cherryWeight);
    await user.type(cherryWeight, "5");
    await user.click(
      screen.getByRole("button", { name: "Apply repeat and weights" }),
    );

    expect(onSave).toHaveBeenCalledTimes(1);
    const [, saved] = onSave.mock.calls[0] as [string, GridEffectsConfigV8];
    expect(saved.repeat).toBe("cascade");
    expect(saved.limit).toBe(32);
    expect(saved.untilNoWin).toBe(true);
    expect(saved.refill).toContainEqual(["cherry", 5]);
  });

  it("authors a rising cascade multiplier list by keyboard on the base spin", async () => {
    const user = userEvent.setup();
    const symbols = decodeLinesDraft(orchardLines).symbols;
    const onSave = vi.fn();
    const config: GridEffectsConfigV8 = {
      repeat: "cascade",
      limit: 4,
      refill: symbols.map((s) => [s.id, 1]),
      actions: [],
    };
    render(
      <GridEffectsConfigForm
        config={config}
        symbols={symbols}
        allowFeatureScope={false}
        allowCascadeMultipliers
        onSave={onSave}
      />,
    );

    screen
      .getByRole("checkbox", { name: /Pay more with each cascade/ })
      .focus();
    await user.keyboard(" ");
    expect(
      screen.getByText(/×5 holds for later winning grids.*starts again at ×1/),
    ).toBeVisible();
    const apply = screen.getByRole("button", {
      name: "Apply repeat and weights",
    });
    await user.click(apply);
    expect(onSave.mock.calls[0]?.[1]).toMatchObject({
      cascadeMultipliers: [1, 2, 3, 5],
    });

    await user.click(screen.getByRole("button", { name: "Add step" }));
    const fifth = screen.getByLabelText("Winning grid 5 multiplier");
    await user.clear(fifth);
    await user.type(fifth, "4");
    expect(screen.getByRole("alert")).toHaveTextContent(/never decrease/);
    expect(apply).toBeDisabled();
    await user.clear(fifth);
    await user.type(fifth, "5000000000");
    expect(apply).toBeDisabled();
    await user.clear(fifth);
    await user.type(fifth, "4294967295");
    expect(apply).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Remove last step" }));
    expect(apply).toBeEnabled();

    await user.selectOptions(
      screen.getByLabelText("Repeat behavior"),
      "respin",
    );
    await user.click(apply);
    expect(onSave.mock.calls[1]?.[1]).not.toHaveProperty("cascadeMultipliers");
  });

  it("offers no cascade multiplier list on a feature's settings", () => {
    const symbols = decodeLinesDraft(orchardLines).symbols;
    render(
      <GridEffectsConfigForm
        config={{
          repeat: "cascade",
          limit: 4,
          refill: symbols.map((s) => [s.id, 1]),
          actions: [],
        }}
        symbols={symbols}
        allowFeatureScope
        onSave={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole("checkbox", { name: /Pay more with each cascade/ }),
    ).toBeNull();
  });

  it("chooses a collect marker by keyboard on a single paid grid only", async () => {
    const user = userEvent.setup();
    const symbols = decodeLinesDraft(orchardLines).symbols;
    const onSave = vi.fn();
    const config: GridEffectsConfigV8 = {
      repeat: "none",
      limit: 0,
      actions: [
        {
          id: "coins",
          kind: "collect",
          select: { kind: "all" },
          values: [["2000000", 1]],
        },
      ],
    };
    const form = (next: GridEffectsConfigV8, allowCollectMarker: boolean) => (
      <GridEffectsConfigForm
        config={next}
        symbols={symbols}
        allowFeatureScope={false}
        allowCollectMarker={allowCollectMarker}
        onSave={onSave}
      />
    );
    const { rerender } = render(form(config, true));

    const marker = screen.getByRole("combobox", { name: /Collect marker/ });
    expect(marker).toHaveValue("");
    await user.selectOptions(marker, symbols[0]!.id);
    expect(screen.getByText(/multiplied by the number of/)).toBeVisible();
    screen.getByRole("button", { name: "Apply action" }).focus();
    await user.keyboard("{Enter}");
    expect(onSave.mock.calls[0]?.[1]).toMatchObject({
      actions: [{ marker: symbols[0]!.id }],
    });

    rerender(
      form(
        {
          ...config,
          repeat: "cascade",
          limit: 2,
          refill: symbols.map((s) => [s.id, 1]),
        },
        true,
      ),
    );
    expect(
      screen.getByRole("combobox", { name: /Collect marker/ }),
    ).toBeDisabled();
    expect(screen.getByText(/Set Repeat behavior to None/)).toBeVisible();

    rerender(form(config, false));
    expect(
      screen.queryByRole("combobox", { name: /Collect marker/ }),
    ).toBeNull();
  });

  it.each(["base editor", "per-mode card"])(
    "offers no new collect marker with an alternate wager in the %s",
    (path) => {
      const starter = decodeLinesDraft(orchardLines);
      const draft = (marker: string | undefined): LinesDraft => ({
        ...starter,
        wagerModes: [
          {
            kind: "ante-bet",
            id: "ante",
            label: "Ante",
            cost: "1250000",
            enabled: true,
          },
        ],
        gridEffects: {
          repeat: "none",
          limit: 0,
          actions: [
            {
              id: "coins",
              kind: "collect",
              select: { kind: "all" },
              values: [["2000000", 1]],
              ...(marker !== undefined && { marker }),
            },
          ],
        },
      });
      const view = (value: LinesDraft) =>
        path === "base editor" ? (
          <GridEffectsHarness initial={value} onEdit={noop} />
        ) : (
          <PerModeGridEffectsCard
            value={value}
            freeSpins={undefined}
            holdSpin={undefined}
            symbols={value.symbols}
            edit={noop}
          />
        );
      const openRules = () => {
        const rules = screen.queryByRole("button", { name: "Rules" });
        if (rules) fireEvent.click(rules);
      };

      const first = render(view(draft(undefined)));
      openRules();
      expect(
        screen.getByRole("button", { name: "Apply action" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("combobox", { name: /Collect marker/ }),
      ).toBeNull();
      first.unmount();

      render(view(draft("lemon")));
      openRules();
      expect(
        screen.getByRole("combobox", { name: /Collect marker/ }),
      ).toBeEnabled();
    },
  );
});
