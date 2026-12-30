import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { analyzeActionState } from "../model/analyze-actions";
import { createStudioDraft } from "../model/draft";
import { decodeLinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import { useGenerationSelection } from "../runs/selection";
import {
  CompareRuns,
  CompareRunsInspector,
  type CompareRunsInspectorState,
} from "./compare-runs";
import type { Analysis } from "./evidence";
import { readAnalysisRun } from "./read-run";
import { summarize } from "./report";

vi.mock("../runs/selection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../runs/selection")>()),
  useGenerationSelection: vi.fn(),
}));
vi.mock("./read-run", () => ({ readAnalysisRun: vi.fn() }));
vi.mock("./comparison", () => ({
  comparisonIdentity: () => ({
    math: "math",
    plan: "plan",
    revision: null,
    execution: null,
    limitPolicy: null,
    budget: 5,
  }),
  compatibility: () => ({
    issues: [],
    sameMath: true,
    samePlan: true,
    sameSearch: true,
    exactNatural: true,
    completeFinal: true,
  }),
}));

afterEach(() => vi.clearAllMocks());

const one = { numerator: 1n, denominator: 1n };
const half = { numerator: 1n, denominator: 2n };
const baseline = {
  id: "a".repeat(32),
  inputDigest: "b".repeat(64),
  resultDigest: "c".repeat(64),
};
const other = { ...baseline, id: "d".repeat(32) };
const third = { ...baseline, id: "e".repeat(32) };

const enumerated = {
  method: "enumerated",
  combinations: 4n,
  summary: { rtp: half, hit: half },
} as unknown as Analysis["natural"];
const overLimit = {
  method: "unavailable",
  combinations: 248_832n,
  limit: 10_000,
} as const;
const unsupported = { method: "unsupported", evaluatorVersion: 5 } as const;
const limitReason =
  "248,832 possibilities exceed the enumeration limit of 10,000. Search observations do not estimate natural odds.";
const roundsReason =
  "Complete-round enumeration is unavailable for this game’s evaluator.";

function evidence(natural: Analysis["natural"]) {
  return {
    analysis: {
      natural,
      cap: 4_000_000n,
      searched: 5,
      retained: 1,
      planned: { rtp: one },
      final: { rtp: one, coverage: one, ranges: [] },
    } as unknown as Analysis,
    input: { data: {} },
  } as unknown as Awaited<ReturnType<typeof readAnalysisRun>>;
}

const review = { label: "Review for export", onClick: vi.fn() };
const openGenerate = vi.fn();

function setup(
  current: typeof baseline | null,
  saved: readonly (typeof baseline)[],
  onInspectorStateChange?: (state: CompareRunsInspectorState | null) => void,
) {
  vi.mocked(useGenerationSelection).mockReturnValue({
    owner: "owner",
    storage: "memory",
    current,
    report: null,
    saved,
    select: vi.fn(),
    remember: vi.fn(),
  } as never);
  const draft = createStudioDraft(
    decodeLinesDraft(orchardLines),
    decodeLinesDraft,
    "compare",
  );
  const view = render(
    <CompareRuns
      baseline={current}
      draft={draft}
      review={review}
      onOpenGenerate={openGenerate}
      {...(onInspectorStateChange ? { onInspectorStateChange } : {})}
    />,
  );
  const action = () => analyzeActionState(draft).get().views!["Compare Runs"]!;
  return { ...view, draft, action };
}

const select = () => screen.getByRole("combobox", { name: "Other run" });
const filled = () => document.querySelectorAll("button.button-primary");

/** A description may only point at something on screen. */
function described(action: { primary?: { describedBy?: string } | undefined }) {
  for (const id of [
    select().getAttribute("aria-describedby"),
    action.primary?.describedBy,
  ])
    if (id) expect(document.getElementById(id)).toBeVisible();
  return select().getAttribute("aria-describedby");
}

it.each([
  {
    state: "no saved result",
    current: null,
    saved: [],
    reason: "Needs two saved results",
    heading: "No saved results yet",
    text: "Run two searches in Generate, then come back to compare them.",
    open: true,
  },
  {
    state: "results with no baseline",
    current: null,
    saved: [baseline, other],
    reason: "Needs a baseline",
    heading: "Choose a baseline first",
    text: "Select a saved result in Generate. It becomes the baseline here.",
    open: true,
  },
  {
    state: "one saved result",
    current: baseline,
    saved: [baseline],
    reason: "Needs a second saved result",
    heading: "Nothing to compare yet",
    text: "Run another search in Generate, then come back to compare the two.",
    open: true,
  },
  {
    state: "two, none chosen",
    current: baseline,
    saved: [baseline, other],
    reason: "Choose a saved result first",
    heading: "Choose a result to compare",
    text: "Studio verifies both runs",
    open: false,
  },
])(
  "says what Compare waits for with $state",
  ({ current, saved, reason, heading, text, open }) => {
    const { action } = setup(current, saved);
    const line = screen.getByText(reason);
    expect(line).toBeVisible();
    expect(screen.queryByText(/other saved result/u)).toBeNull();
    expect(described(action())).toBe(line.id);
    expect(action().primary).toMatchObject({
      label: "Compare",
      disabled: true,
      describedBy: line.id,
    });
    expect(screen.getByRole("heading", { name: heading })).toBeVisible();
    expect(screen.getByText(text, { exact: false })).toBeVisible();
    const button = screen.queryByRole("button", { name: "Open Generate" });
    if (open) expect(button).toHaveClass("button-primary");
    else expect(button).toBeNull();
    expect(filled()).toHaveLength(open ? 1 : 0);
  },
);

it("returns the count once a result is chosen, through verifying, failure and Review for export", async () => {
  const user = userEvent.setup();
  let fail!: (error: Error) => void;
  vi.mocked(readAnalysisRun).mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  const { action } = setup(baseline, [baseline, other, third]);
  await user.selectOptions(select(), other.id);
  expect(screen.getByText("2 other saved results")).toBeVisible();
  expect(described(action())).toBeNull();
  expect(action().primary).toMatchObject({ label: "Compare", disabled: false });
  expect(action().primary?.describedBy).toBeUndefined();

  act(() => action().primary.onClick());
  expect(action().primary).toMatchObject({
    label: "Verifying runs…",
    disabled: true,
  });
  expect(action().running).toBe(true);
  expect(screen.getByText("2 other saved results")).toBeVisible();
  expect(described(action())).toBeNull();
  expect(filled()).toHaveLength(0);

  await act(() => {
    fail(new Error("Could not verify."));
    return Promise.resolve();
  });
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.getByText("2 other saved results")).toBeVisible();
  expect(described(action())).toBeNull();

  vi.mocked(readAnalysisRun).mockResolvedValue(evidence(enumerated));
  act(() => action().primary.onClick());
  await waitFor(() => expect(action().primary).toBe(review));
  expect(screen.getByRole("button", { name: "Compare again" })).toBeEnabled();
  expect(
    screen.getByRole("button", { name: "Compare again" }),
  ).not.toHaveAttribute("aria-describedby");
  expect(described(action())).toBeNull();
  expect(filled()).toHaveLength(0);
});

it.each([
  {
    name: "both runs enumerated",
    natural: [enumerated, enumerated],
    rows: 2,
    footer: [],
  },
  {
    name: "only the baseline enumerated",
    natural: [enumerated, overLimit],
    rows: 2,
    footer: [`Other run: natural odds are unknown. ${limitReason}`],
  },
  {
    name: "only the other run enumerated",
    natural: [unsupported, enumerated],
    rows: 2,
    footer: [`Baseline: natural odds are unknown. ${roundsReason}`],
  },
  {
    name: "neither enumerated",
    natural: [unsupported, unsupported],
    rows: 0,
    footer: [`Natural odds are unknown for both runs. ${roundsReason}`],
  },
  {
    name: "neither, for two reasons",
    natural: [overLimit, unsupported],
    rows: 0,
    footer: [
      "Natural odds are unknown for both runs.",
      `Baseline: ${limitReason}`,
      `Other run: ${roundsReason}`,
    ],
  },
] as const)("compares runs with $name", async ({ natural, rows, footer }) => {
  const user = userEvent.setup();
  vi.mocked(readAnalysisRun).mockImplementation((run) =>
    Promise.resolve(evidence(run.id === baseline.id ? natural[0] : natural[1])),
  );
  const { action } = setup(baseline, [baseline, other]);
  await user.selectOptions(select(), other.id);
  act(() => action().primary.onClick());
  const table = await screen.findByRole("table", {
    name: "Compared metrics",
  });
  const naturalRows = screen
    .queryAllByRole("row", { name: /^Natural/u })
    .filter((row) => table.contains(row));
  expect(naturalRows).toHaveLength(rows);
  for (const row of naturalRows) {
    const [left, right, change] = [...row.querySelectorAll("td")].map(
      (cell) => cell.firstChild?.textContent,
    );
    expect(left === "—").toBe(natural[0].method !== "enumerated");
    expect(right === "—").toBe(natural[1].method !== "enumerated");
    if (left === "—" || right === "—") expect(change).toBe("—");
  }
  expect(
    [...document.querySelectorAll(".ui-panel-footer p")].map(
      (line) => line.textContent,
    ),
  ).toEqual(footer);
});

it.each([
  { natural: unsupported, method: `Unknown. ${roundsReason}` },
  { natural: overLimit, method: `Unknown. ${limitReason}` },
])("gives an unknown natural method as $method", async (row) => {
  const user = userEvent.setup();
  vi.mocked(readAnalysisRun).mockResolvedValue(evidence(row.natural));
  let state: CompareRunsInspectorState | null = null;
  const { action } = setup(baseline, [baseline, other], (next) => {
    state = next;
  });
  await user.selectOptions(select(), other.id);
  act(() => action().primary.onClick());
  await screen.findByRole("table", { name: "Compared metrics" });
  render(<CompareRunsInspector state={state} onOpenSweep={vi.fn()} />);
  await user.click(screen.getByRole("tab", { name: "Provenance" }));
  expect(
    screen.getByText("Natural method").nextElementSibling?.textContent,
  ).toBe(row.method);
});

it("labels wager-scaled payout bars with cost multiples on Buy Bonus runs", async () => {
  const user = userEvent.setup();
  const base = evidence(enumerated);
  const final = summarize(
    [
      { payout: 0n, probability: half },
      { payout: 200_000_000n, probability: half },
    ],
    1_000_000_000n,
    undefined,
    100_000_000n,
  );
  vi.mocked(readAnalysisRun).mockResolvedValue({
    ...base,
    analysis: {
      ...base.analysis,
      cap: 1_000_000_000n,
      final: { ...base.analysis.final, ...final },
    },
  });
  const { action } = setup(baseline, [baseline, other]);
  await user.selectOptions(select(), other.id);
  act(() => action().primary.onClick());
  await screen.findByRole("table", { name: "Compared metrics" });
  expect(screen.getByText("1–5× cost")).toBeVisible();
  expect(screen.queryByText("1× to <5×")).toBeNull();
});
