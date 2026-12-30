import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { composedMathTag } from "../round-contract/composed";
import { rangeColor } from "../model/live-mix-display";
import { Discovery } from "./discovery";
import { decodeGenerationReport } from "../runs/report";
import { verifyGenerationArtifacts } from "../runs/selection";
import { WeightInspector } from "./weight-inspector";
import type { WeightInspectorSnapshot } from "./weight-inspector";

vi.mock("../runs/selection", () => ({ verifyGenerationArtifacts: vi.fn() }));

function expectRangeColor(
  result: unknown,
  payoutButton: HTMLElement,
  range: number,
) {
  const report = decodeGenerationReport(result);
  const { container, unmount } = render(
    <Discovery
      frames={[{ time: 0, segment: 0, report }]}
      renderInspector={() => null}
    />,
  );
  const vessel = container.querySelector<HTMLElement>(
    ".generation-buckets button:last-child",
  );
  const bar = payoutButton.querySelector<HTMLElement>(
    ".generation-wpayout-bar i",
  );
  expect(vessel?.style.getPropertyValue("--vessel-color")).toBe(
    rangeColor(range),
  );
  expect(bar?.style.background).toBe(rangeColor(range));
  unmount();
}

it("returns to the selected payout on page two of the chosen range and supports inline payout select", async () => {
  const snapshotHash = "a".repeat(64);
  const runHash = "b".repeat(64);
  const run = {
    id: "1".repeat(32),
    inputDigest: "c".repeat(64),
    resultDigest: "d".repeat(64),
  };
  const zero = { numerator: "0", denominator: "1" };
  const diversity = { distinctSeeds: 1, grids: 1, patterns: 1, experiences: 1 };
  const buckets = Array.from({ length: 15 }, (_, ordinal) => ({
    payout: String(ordinal * 1_000_000),
    probability: { numerator: "1", denominator: "15" },
    diversity,
    outcomes: [
      {
        ordinal,
        patternHash: snapshotHash,
        gridHash: snapshotHash,
        experienceHash: snapshotHash,
      },
    ],
  }));
  const result = {
    version: 1,
    driver: "lines-generation-v1",
    sourceJob: null,
    snapshotHash,
    settings: { seedBudget: 15, maxRetained: 15 },
    pool: {
      buckets,
      runHash,
      searched: 15,
      seedBudget: 15,
      missingProbability: zero,
      assignedRtp: { numerator: "7", denominator: "1" },
      shortfalls: [],
    },
    allocation: {
      exacts: [],
      ranges: [
        // Below 1× has zero probability and no vessel, but keeps its ledger slot.
        {
          target: {
            lower: "1",
            upper: "999999",
            rangeMinima: {
              distinctSeeds: 0,
              grids: 0,
              patterns: 0,
              experiences: 0,
            },
          },
        },
        {
          target: {
            lower: "1000000",
            upper: "14999999",
            rangeMinima: diversity,
          },
        },
      ],
    },
  };
  vi.mocked(verifyGenerationArtifacts).mockResolvedValue({
    job: {
      id: run.id,
      state: "succeeded",
      cursor: 15,
      seedCount: 15,
      inputDigest: run.inputDigest,
      snapshotHash,
      expiresAt: 1,
      failure: null,
    },
    input: {
      data: { snapshot: [composedMathTag, 1, 2, 3, 4, 5, 6, 7] },
      digest: run.inputDigest,
    },
    result: { data: result, digest: run.resultDigest },
    report: decodeGenerationReport(result),
  });
  render(<WeightInspector run={run} owner="test" onSaved={vi.fn()} />);
  const user = userEvent.setup();
  const range = await screen.findByLabelText("Payout range");
  await user.selectOptions(range, "1000000");
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(screen.getByRole("button", { name: "14× payout" }));

  const payoutSelect = screen.getByLabelText("Choose exact payout");
  expect(payoutSelect).toHaveValue("14000000");

  await user.click(screen.getByRole("button", { name: "‹ All payouts" }));
  expect(screen.getByLabelText("Payout range")).toHaveValue("1000000");
  expect(screen.getByText("2 / 2")).toBeVisible();
  const selected = screen.getByRole("button", { name: "14× payout" });
  expect(selected).toHaveFocus();
  expectRangeColor(result, selected, 1);
  expect(selected).toHaveAttribute("aria-current", "true");
  expect(
    screen.queryByRole("button", { name: /^1× payout$/u }),
  ).not.toBeInTheDocument();
});

it("renders stacked color bar, colored-dot sliders, Balance/Reset, primary Save CTA, and Pool impact snapshots", async () => {
  const snapshotHash = "a".repeat(64);
  const runHash = "b".repeat(64);
  const p1 = "1".repeat(64);
  const p2 = "2".repeat(64);
  const p3 = "3".repeat(64);
  const run = {
    id: "2".repeat(32),
    inputDigest: "c".repeat(64),
    resultDigest: "d".repeat(64),
  };
  const zero = { numerator: "0", denominator: "1" };
  const result = {
    version: 1,
    driver: "lines-generation-v1",
    sourceJob: null,
    snapshotHash,
    settings: { seedBudget: 10, maxRetained: 10 },
    weightPins: { "5000000": { [p1]: 6000 } },
    pool: {
      buckets: [
        {
          payout: "5000000",
          probability: { numerator: "1", denominator: "1" },
          conditionalShare: null,
          patternSharePerSeed: {
            [p1]: { numerator: "3", denominator: "5" },
            [p2]: { numerator: "1", denominator: "5" },
            [p3]: { numerator: "1", denominator: "5" },
          },
          diversity: {
            distinctSeeds: 3,
            grids: 3,
            patterns: 3,
            experiences: 3,
          },
          outcomes: [
            {
              ordinal: 0,
              patternHash: p1,
              gridHash: p1,
              experienceHash: p1,
            },
            {
              ordinal: 1,
              patternHash: p2,
              gridHash: p2,
              experienceHash: p2,
            },
            {
              ordinal: 2,
              patternHash: p3,
              gridHash: p3,
              experienceHash: p3,
            },
          ],
        },
      ],
      runHash,
      searched: 10,
      seedBudget: 10,
      missingProbability: zero,
      assignedRtp: { numerator: "5", denominator: "1" },
      shortfalls: [],
    },
    allocation: {
      exacts: [
        {
          payout: "5000000",
          minima: {
            distinctSeeds: 3,
            grids: 1,
            patterns: 1,
            experiences: 1,
          },
        },
      ],
      ranges: [
        {
          target: {
            lower: "1",
            upper: "5000000",
            rangeMinima: {
              distinctSeeds: 0,
              grids: 0,
              patterns: 0,
              experiences: 0,
            },
          },
        },
      ],
    },
  };
  vi.mocked(verifyGenerationArtifacts).mockResolvedValue({
    job: {
      id: run.id,
      state: "succeeded",
      cursor: 10,
      seedCount: 10,
      inputDigest: run.inputDigest,
      snapshotHash,
      expiresAt: 1,
      failure: null,
    },
    input: {
      data: {
        snapshot: [composedMathTag, 1, 2, 3, 4, 5, 6, 7],
        weightPins: { "5000000": { [p1]: 6000 } },
      },
      digest: run.inputDigest,
    },
    result: { data: result, digest: run.resultDigest },
    report: decodeGenerationReport(result),
  });

  const snapshotRef: { current: WeightInspectorSnapshot | null } = {
    current: null,
  };
  const { container } = render(
    <WeightInspector
      run={run}
      owner="test"
      onSaved={vi.fn()}
      onInspectChange={(snapshot) => {
        snapshotRef.current = snapshot;
      }}
    />,
  );
  const user = userEvent.setup();
  const payoutBtn = await screen.findByRole("button", { name: "5× payout" });
  expect(payoutBtn).toHaveTextContent("Weighted");
  // No "No win" bucket. The first paying range still starts at blue.
  expectRangeColor(result, payoutBtn, 0);

  await user.click(payoutBtn);

  // Stacked color band reflects 60% / 20% / 20%
  const bandSegments = container.querySelectorAll<HTMLElement>(
    ".generation-wband i",
  );
  expect(bandSegments).toHaveLength(3);
  expect(bandSegments[0]?.style.background).toBe(rangeColor(0));
  expect(bandSegments[0]?.style.width).toBe("60%");
  expect(bandSegments[1]?.style.width).toBe("20%");
  expect(bandSegments[2]?.style.width).toBe("20%");

  // Save as new result has primary styling and starts disabled when clean
  const saveButton = screen.getByRole("button", { name: "Save as new result" });
  expect(saveButton.classList.contains("button-secondary")).toBe(true);
  expect(saveButton).toBeDisabled();

  // Dragging slider pins and updates stacked band + Pool impact snapshot
  const slider1 = screen.getByRole("slider", {
    name: "Pattern 1 share slider",
  });
  fireEvent.change(slider1, { target: { value: "5000" } });
  expect(bandSegments[0]?.style.width).toBe("50%");
  expect(bandSegments[1]?.style.width).toBe("25%");
  expect(bandSegments[2]?.style.width).toBe("25%");
  expect(saveButton).toBeEnabled();
  expect(screen.getByText(/Unsaved mix · 100% allocated/u)).toBeVisible();
  expect(snapshotRef.current?.activePayout?.dirty).toBe(true);

  // Balance sets equal shares summing to 100%
  await user.click(screen.getByRole("button", { name: "Balance" }));
  expect(bandSegments[0]?.style.width).toBe("33.34%");
  expect(bandSegments[1]?.style.width).toBe("33.33%");
  expect(bandSegments[2]?.style.width).toBe("33.33%");

  // Reset to automatic clears pins
  await user.click(screen.getByRole("button", { name: "Reset to automatic" }));
  expect(saveButton).toBeEnabled();
  expect(snapshotRef.current?.activePayout?.pinnedCount).toBe(0);
});

it("normalizes RTP contribution by the run wager cost for Buy Bonus runs", async () => {
  const snapshotHash = "a".repeat(64);
  const runHash = "b".repeat(64);
  const run = {
    id: "2".repeat(32),
    inputDigest: "c".repeat(64),
    resultDigest: "d".repeat(64),
  };
  const zero = { numerator: "0", denominator: "1" };
  const diversity = { distinctSeeds: 1, grids: 1, patterns: 1, experiences: 1 };
  const result = {
    version: 1,
    driver: "lines-generation-v1",
    sourceJob: null,
    snapshotHash,
    settings: { seedBudget: 5, maxRetained: 5 },
    pool: {
      buckets: [
        {
          payout: "100000000",
          probability: { numerator: "1", denominator: "5" },
          conditionalShare: null,
          patternSharePerSeed: {
            [snapshotHash]: { numerator: "1", denominator: "1" },
          },
          diversity,
          outcomes: [
            {
              ordinal: 0,
              patternHash: snapshotHash,
              gridHash: snapshotHash,
              experienceHash: snapshotHash,
            },
          ],
        },
      ],
      runHash,
      searched: 5,
      seedBudget: 5,
      missingProbability: zero,
      assignedRtp: { numerator: "20", denominator: "100" },
      shortfalls: [],
    },
    allocation: {
      exacts: [
        {
          payout: "100000000",
          minima: {
            distinctSeeds: 1,
            grids: 1,
            patterns: 1,
            experiences: 1,
          },
        },
      ],
      ranges: [
        {
          target: {
            lower: "1",
            upper: "1000000000",
            rangeMinima: {
              distinctSeeds: 0,
              grids: 0,
              patterns: 0,
              experiences: 0,
            },
          },
        },
      ],
    },
  };
  const report = decodeGenerationReport(result);
  vi.mocked(verifyGenerationArtifacts).mockResolvedValue({
    job: {
      id: run.id,
      state: "succeeded",
      cursor: 5,
      seedCount: 5,
      inputDigest: run.inputDigest,
      snapshotHash,
      expiresAt: 1,
      failure: null,
    },
    input: {
      data: {
        snapshot: [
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
        ],
      },
      digest: run.inputDigest,
    },
    result: { data: result, digest: run.resultDigest },
    report,
  });

  const user = userEvent.setup();
  render(<WeightInspector run={run} owner="test" onSaved={vi.fn()} />);
  const payoutBtn = await screen.findByRole("button", { name: "100× payout" });
  await user.click(payoutBtn);
  const rtpLabel = screen.getByText("RTP contribution");
  expect(rtpLabel.parentElement).toHaveTextContent("20%");
  expect(rtpLabel.parentElement).not.toHaveTextContent("2000%");
});
