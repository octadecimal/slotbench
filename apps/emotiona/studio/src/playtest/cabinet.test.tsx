import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Activity } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GenerationReport } from "../runs/report";
import { composedMathTag } from "../round-contract/composed";
import * as generationClient from "../runs/client";
import * as naturalEvidence from "../runs/natural-evidence";
import type { SavedGenerationRun } from "../runs/selection";
import {
  getPreferences,
  resetPreferences,
  updatePreferences,
} from "../preferences/store";
import * as soundEngine from "../preferences/sound-engine";
import { STUDIO_PREFERENCES_STORAGE_KEY } from "../preferences/types";
import { resolveLines } from "../round-contract/resolution";
import { readPlayback } from "../round-player/source";
import { createStudioDraft } from "../model/draft";
import {
  decodeLinesDraft,
  defaultHoldSpinGridEffects,
  holdSpinModeId,
  linesMode,
  resizeDraftDimensions,
  type LinesDraft,
} from "../model/lines-draft";
import { orchardFreeSpins } from "../model/orchard-free-spins";
import type { StudioSource } from "../model/registry";
import { defaultAnteBetMode, defaultBuyBonusMode } from "../model/wager-modes";
import { LiveMathCabinet, type CabinetFrameState } from "./cabinet";
import * as playtestClient from "./client";
import type { PlaytestRound } from "./client";
import { PlaytestView } from "./playtest-view";
import { resolvePlaytestSource } from "./source-model";

const mockSelection = {
  owner: "tester",
  storage: "memory" as const,
  current: null as SavedGenerationRun | null,
  report: null as GenerationReport | null,
  saved: [] as readonly SavedGenerationRun[],
  select: vi.fn(),
  remember: vi.fn(),
};

vi.mock("../runs/selection", () => ({
  useGenerationSelection: () => mockSelection,
}));

const MOCK_HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);
const INPUT_DIGEST = "c".repeat(64);
const RESULT_DIGEST = "d".repeat(64);
const RUN_ID = "8f2a9c10deadbeef0123456789abcdef";

vi.mock("../round-contract/resolution", async () => {
  const actual = await vi.importActual<
    typeof import("../round-contract/resolution")
  >("../round-contract/resolution");
  return {
    ...actual,
    resolveLines: vi.fn(() =>
      Promise.resolve({
        mathHash: currentResolvedHash,
        winRules: undefined,
      }),
    ),
  };
});

let currentResolvedHash = MOCK_HASH;

const originalMatchMedia = Object.getOwnPropertyDescriptor(
  window,
  "matchMedia",
);

function mockReducedMotion(reduced: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      matches: query.includes("prefers-reduced-motion") ? reduced : false,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => true,
    }),
  });
}

function makeDraft(): LinesDraft {
  return decodeLinesDraft(orchardFreeSpins);
}

const orchardSource: StudioSource = {
  id: "orchard-free-spins",
  name: "Orchard Free Spins",
  label: "Orchard Free Spins",
  kind: "template",
  input: () => orchardFreeSpins,
};

function makeRun(): SavedGenerationRun {
  return {
    id: RUN_ID,
    inputDigest: INPUT_DIGEST,
    resultDigest: RESULT_DIGEST,
  };
}

function makeReport(
  overrides: Partial<GenerationReport> = {},
): GenerationReport {
  return {
    snapshotHash: MOCK_HASH,
    runHash: "e".repeat(64),
    sourceJob: null,
    retentionPolicy: "per-bucket",
    saturated: false,
    searched: 1000,
    unclassifiedAttempts: 0,
    maximumReturn: undefined,
    seedBudget: 1000,
    maxRetained: 512,
    retained: 120,
    missingKeys: 0,
    missingProbability: 0,
    assignedRtp: 96,
    shortfalls: [],
    groups: [
      {
        id: "0",
        rangeSlot: 0,
        name: "No win",
        minimum: 1,
        retained: 60,
        covered: 1,
        chance: 65,
        retentionCap: 100,
        saturatedCount: 0,
        saturated: false,
        buckets: [
          {
            payout: 0n,
            probability: 65,
            diversity: {
              distinctSeeds: 60,
              grids: 60,
              patterns: 1,
              experiences: 1,
            },
            retentionCap: 100,
            saturated: false,
          },
        ],
      },
      {
        id: "10000000",
        rangeSlot: 1,
        name: "10×",
        minimum: 1,
        retained: 10,
        covered: 1,
        chance: 6.5,
        retentionCap: 100,
        saturatedCount: 0,
        saturated: false,
        buckets: [
          {
            payout: 10_000_000n,
            probability: 6.5,
            diversity: {
              distinctSeeds: 10,
              grids: 10,
              patterns: 4,
              experiences: 3,
            },
            retentionCap: 100,
            saturated: false,
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makeSeedBytes(byte: number): number[] {
  return Array.from({ length: 32 }, (_, offset) => (byte + offset) & 0xff);
}

function makeBaseRound(
  index: number,
  options: {
    payout?: bigint;
    nearMiss?: boolean;
    source?: "natural" | "weighted";
  } = {},
): PlaytestRound {
  const payout = options.payout ?? 0n;
  const seed = makeSeedBytes(0x10 + index);
  const seedTag = seed
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const columns = options.nearMiss
    ? [
        ["star", "lemon", "bell"],
        ["cherry", "bell", "star"],
        ["bell", "diamond", "cherry"],
        ["lemon", "cherry", "seven"],
        ["seven", "lemon", "bell"],
      ]
    : payout > 0n
      ? [
          ["cherry", "bell", "lemon"],
          ["lemon", "bell", "cherry"],
          ["cherry", "bell", "seven"],
          ["seven", "lemon", "cherry"],
          ["diamond", "cherry", "bell"],
        ]
      : [
          ["cherry", "lemon", "bell"],
          ["lemon", "bell", "cherry"],
          ["bell", "diamond", "seven"],
          ["cherry", "seven", "lemon"],
          ["seven", "cherry", "bell"],
        ];

  const events: Record<string, unknown>[] = [
    {
      sequence: 0,
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload: { kind: "round-started" },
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
      payload: { kind: "grid-revealed", stops: [0, 0, 0, 0, 0], columns },
    },
  ];

  if (payout > 0n) {
    events.push({
      sequence: events.length,
      modePath: ["base"],
      delta: payout.toString(),
      runningTotal: payout.toString(),
      payload: {
        kind: "award-applied",
        id: "middle",
        requested: payout.toString(),
      },
    });
  }
  events.push({
    sequence: events.length,
    modePath: ["base"],
    delta: "0",
    runningTotal: payout.toString(),
    payload: { kind: "round-completed", reason: "finished" },
  });

  const roundWire = {
    version: 1,
    streamVersion: 1,
    evaluatorVersion: 1,
    snapshotId: MOCK_HASH,
    seed,
    wager: "1000000",
    rules: { stepLimit: 4096, cap: "10000000" },
    total: payout.toString(),
    events,
  };
  const playback = readPlayback({
    kind: options.source ?? "natural",
    protocol: "seeded-v1",
    round: roundWire,
  });

  return {
    index,
    seedTag,
    payout,
    featureEntries: 0,
    snapshotId: MOCK_HASH,
    seed,
    playback,
  };
}

function makeFreeSpinsRound(index: number): PlaytestRound {
  const seed = makeSeedBytes(0x40 + index);
  const seedTag = seed
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const drawEvents = (startSeq: number, modePath: string[]) =>
    [0, 1, 2, 3, 4].map((reel) => ({
      sequence: startSeq + reel,
      modePath,
      delta: "0",
      runningTotal: "0",
      payload: {
        kind: "drawn",
        id: `reel-${reel}`,
        bound: 16,
        value: 0,
        rejected: 0,
      },
    }));

  const events: Record<string, unknown>[] = [];
  let running = 0n;
  const push = (
    modePath: string[],
    payload: Record<string, unknown>,
    delta = 0n,
  ) => {
    running += delta;
    events.push({
      sequence: events.length,
      modePath,
      delta: delta.toString(),
      runningTotal: running.toString(),
      payload,
    });
  };

  push(["base"], { kind: "round-started" });
  push(["base"], { kind: "spin-started" });
  for (const d of drawEvents(events.length, ["base"])) {
    push(["base"], d.payload);
  }
  const baseRevealSeq = events.length;
  push(["base"], {
    kind: "grid-revealed",
    stops: [0, 0, 0, 0, 0],
    columns: [
      ["star", "lemon", "cherry"],
      ["cherry", "bell", "lemon"],
      ["star", "diamond", "cherry"],
      ["bell", "cherry", "star"],
      ["lemon", "seven", "cherry"],
    ],
  });
  push(["base"], { kind: "win-rules-evaluated", candidates: [] });
  expect(baseRevealSeq).toBe(7);

  // Enter Free Spins
  push(["base", "free-spins"], { kind: "feature-entered" });
  push(["base", "free-spins"], {
    kind: "variable-set",
    scope: "feature",
    id: "spins-remaining",
    previous: null,
    value: { type: "counter", value: 2 },
  });
  push(["base", "free-spins"], {
    kind: "variable-set",
    scope: "feature",
    id: "next-multiplier",
    previous: null,
    value: { type: "counter", value: 1 },
  });

  // Free spin 1: win +2x and retrigger +1 spin
  push(["base", "free-spins"], {
    kind: "variable-set",
    scope: "feature",
    id: "spins-remaining",
    previous: { type: "counter", value: 2 },
    value: { type: "counter", value: 1 },
  });
  push(["base", "free-spins"], { kind: "spin-started" });
  for (const d of drawEvents(events.length, ["base", "free-spins"])) {
    push(["base", "free-spins"], d.payload);
  }
  const sub1Reveal = events.length;
  push(["base", "free-spins"], {
    kind: "grid-revealed",
    stops: [0, 0, 0, 0, 0],
    columns: [
      ["bell", "bell", "cherry"],
      ["lemon", "bell", "star"],
      ["cherry", "bell", "star"],
      ["star", "lemon", "cherry"],
      ["seven", "cherry", "lemon"],
    ],
  });
  push(["base", "free-spins"], {
    kind: "win-rules-evaluated",
    candidates: [
      {
        id: `spin-${sub1Reveal}.win-0`,
        ruleId: "lines",
        lineId: "middle",
        symbolId: "bell",
        positions: [
          [0, 1],
          [1, 1],
          [2, 1],
        ],
        base: "2000000",
        bonuses: [],
        multiplier: "1",
        amount: "2000000",
        disposition: "accepted",
      },
    ],
  });
  push(["base", "free-spins"], {
    kind: "variable-set",
    scope: "spin",
    id: "current-multiplier",
    previous: null,
    value: { type: "counter", value: 1 },
  });
  push(
    ["base", "free-spins"],
    {
      kind: "award-applied",
      id: `spin-${sub1Reveal}.win-0`,
      requested: "2000000",
    },
    2_000_000n,
  );
  push(["base", "free-spins"], {
    kind: "variable-set",
    scope: "feature",
    id: "next-multiplier",
    previous: { type: "counter", value: 1 },
    value: { type: "counter", value: 2 },
  });
  // Retrigger: 1 -> 2 spins remaining
  push(["base", "free-spins"], {
    kind: "variable-set",
    scope: "feature",
    id: "spins-remaining",
    previous: { type: "counter", value: 1 },
    value: { type: "counter", value: 2 },
  });

  // Free spin 2: hits hard cap at 10x
  push(["base", "free-spins"], {
    kind: "variable-set",
    scope: "feature",
    id: "spins-remaining",
    previous: { type: "counter", value: 2 },
    value: { type: "counter", value: 1 },
  });
  push(["base", "free-spins"], { kind: "spin-started" });
  for (const d of drawEvents(events.length, ["base", "free-spins"])) {
    push(["base", "free-spins"], d.payload);
  }
  const sub2Reveal = events.length;
  push(["base", "free-spins"], {
    kind: "grid-revealed",
    stops: [0, 0, 0, 0, 0],
    columns: [
      ["seven", "seven", "cherry"],
      ["seven", "seven", "lemon"],
      ["seven", "seven", "bell"],
      ["seven", "seven", "cherry"],
      ["seven", "seven", "lemon"],
    ],
  });
  push(["base", "free-spins"], {
    kind: "win-rules-evaluated",
    candidates: [
      {
        id: `spin-${sub2Reveal}.win-0`,
        ruleId: "lines",
        lineId: "middle",
        symbolId: "seven",
        positions: [
          [0, 1],
          [1, 1],
          [2, 1],
          [3, 1],
          [4, 1],
        ],
        base: "5000000",
        bonuses: [],
        multiplier: "1",
        amount: "5000000",
        disposition: "accepted",
      },
    ],
  });
  push(["base", "free-spins"], {
    kind: "variable-set",
    scope: "spin",
    id: "current-multiplier",
    previous: null,
    value: { type: "counter", value: 2 },
  });
  push(
    ["base", "free-spins"],
    {
      kind: "award-applied",
      id: `spin-${sub2Reveal}.win-0`,
      requested: "10000000",
    },
    8_000_000n,
  );
  push(["base", "free-spins"], { kind: "round-completed", reason: "hard-cap" });

  const roundWire = {
    version: 1,
    streamVersion: 1,
    evaluatorVersion: 5,
    snapshotId: MOCK_HASH,
    seed,
    wager: "1000000",
    rules: { stepLimit: 4096, cap: "10000000" },
    total: "10000000",
    events,
  };
  const playback = readPlayback({
    kind: "natural",
    protocol: "seeded-v1",
    round: roundWire,
  });

  return {
    index,
    seedTag,
    payout: 10_000_000n,
    featureEntries: 1,
    snapshotId: MOCK_HASH,
    seed,
    playback,
  };
}

function makeGridEffectsRound(index: number): PlaytestRound {
  const seed = makeSeedBytes(0x70 + index);
  const seedTag = seed
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const before = [
    ["cherry", "bell", "cherry"],
    ["lemon", "star", "lemon"],
    ["cherry", "bell", "lemon"],
    ["bell", "cherry", "seven"],
    ["seven", "bell", "cherry"],
  ];
  const after = [
    ["diamond", "bell", "cherry"],
    ["diamond", "star", "lemon"],
    ["diamond", "bell", "lemon"],
    ["bell", "cherry", "seven"],
    ["seven", "bell", "cherry"],
  ];

  const events: Record<string, unknown>[] = [];
  let running = 0n;
  const push = (payload: Record<string, unknown>, delta = 0n) => {
    running += delta;
    events.push({
      sequence: events.length,
      modePath: ["base"],
      delta: delta.toString(),
      runningTotal: running.toString(),
      payload,
    });
  };

  push({ kind: "round-started" });
  push({ kind: "spin-started" });
  for (let reel = 0; reel < 5; reel++) {
    push({
      kind: "drawn",
      id: `reel-${reel}`,
      bound: 16,
      value: 0,
      rejected: 0,
    });
  }
  push({ kind: "grid-revealed", stops: [0, 0, 0, 0, 0], columns: before });

  // Hold action
  push({
    kind: "grid-transformed",
    action: "lock-stars",
    operation: "hold",
    before,
    after: before,
    positions: [],
    held: [
      [1, 1],
      [3, 2],
    ],
    drawSequences: [],
    collected: "0",
  });
  const firstWinId = `grid-${events.length}.win-0`;
  push({
    kind: "win-rules-evaluated",
    candidates: [
      {
        id: firstWinId,
        ruleId: "lines",
        lineId: "top",
        symbolId: "cherry",
        positions: [
          [0, 0],
          [1, 0],
          [2, 0],
          [1, 1],
        ],
        base: "500000",
        bonuses: [],
        multiplier: "1",
        amount: "500000",
        disposition: "accepted",
      },
    ],
  });
  push(
    { kind: "award-applied", id: firstWinId, requested: "500000" },
    500_000n,
  );
  // Cascade repeat changing 3 top cells while keeping held cells
  const drawSeq = events.length;
  push({
    kind: "drawn",
    id: `grid-${drawSeq}-0`,
    bound: 6,
    value: 4,
    rejected: 0,
  });
  push({
    kind: "grid-transformed",
    action: "cascade",
    operation: "cascade",
    before,
    after,
    positions: [
      [0, 0],
      [1, 0],
      [2, 0],
    ],
    held: [
      [1, 1],
      [3, 2],
    ],
    drawSequences: [drawSeq],
    collected: "0",
  });
  const evalSeq = events.length;
  push({
    kind: "win-rules-evaluated",
    candidates: [
      {
        id: `grid-${evalSeq}.win-0`,
        ruleId: "lines",
        lineId: "top",
        symbolId: "diamond",
        positions: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
        base: "1500000",
        bonuses: [],
        multiplier: "1",
        amount: "1500000",
        disposition: "accepted",
      },
    ],
  });
  push(
    {
      kind: "award-applied",
      id: `grid-${evalSeq}.win-0`,
      requested: "1500000",
    },
    1_500_000n,
  );
  push({ kind: "round-completed", reason: "finished" });

  const roundWire = {
    version: 1,
    streamVersion: 1,
    evaluatorVersion: 7,
    snapshotId: MOCK_HASH,
    seed,
    wager: "1000000",
    rules: { stepLimit: 4096, cap: "10000000" },
    total: "2000000",
    events,
  };
  const playback = readPlayback({
    kind: "natural",
    protocol: "seeded-v1",
    round: roundWire,
  });

  return {
    index,
    seedTag,
    payout: 2_000_000n,
    featureEntries: 0,
    snapshotId: MOCK_HASH,
    seed,
    playback,
  };
}

// Free spin 1 ends on a `collect` that empties a cell and credits a line win on
// the grid it leaves behind. Free spin 2 wins nothing.
function makeCollectFreeSpinsRound(): PlaytestRound {
  const seed = makeSeedBytes(0x80);
  const events: Record<string, unknown>[] = [];
  let running = 0n;
  let modePath = ["base"];
  const push = (payload: Record<string, unknown>, delta = 0n) => {
    running += delta;
    events.push({
      sequence: events.length,
      modePath,
      delta: delta.toString(),
      runningTotal: running.toString(),
      payload,
    });
  };
  let spinsRemaining: { type: "counter"; value: number } | null = null;
  const setSpinsRemaining = (value: number) => {
    push({
      kind: "variable-set",
      scope: "feature",
      id: "spins-remaining",
      previous: spinsRemaining,
      value: { type: "counter", value },
    });
    spinsRemaining = { type: "counter", value };
  };
  const spin = (columns: string[][]) => {
    push({ kind: "spin-started" });
    for (let reel = 0; reel < 5; reel++) {
      push({
        kind: "drawn",
        id: `reel-${reel}`,
        bound: 16,
        value: 0,
        rejected: 0,
      });
    }
    push({ kind: "grid-revealed", stops: [0, 0, 0, 0, 0], columns });
    push({ kind: "win-rules-evaluated", candidates: [] });
  };
  const before = [
    ["bell", "cherry", "lemon"],
    ["lemon", "cherry", "star"],
    ["star", "cherry", "bell"],
    ["bell", "lemon", "seven"],
    ["seven", "bell", "cherry"],
  ];
  const after = before.map((column, reel) =>
    column.map((symbol, row) => (reel === 3 && row === 2 ? null : symbol)),
  );

  push({ kind: "round-started", dimensions: { reels: 5, rows: 3 } });
  spin([
    ["star", "lemon", "cherry"],
    ["cherry", "bell", "lemon"],
    ["star", "diamond", "cherry"],
    ["bell", "cherry", "star"],
    ["lemon", "seven", "cherry"],
  ]);

  modePath = ["base", "free-spins"];
  push({ kind: "feature-entered" });
  setSpinsRemaining(2);
  push({
    kind: "variable-set",
    scope: "feature",
    id: "counter-mode",
    previous: null,
    value: { type: "text", value: "additive" },
  });
  setSpinsRemaining(1);
  spin(before);
  const transform = events.length;
  push({
    kind: "grid-transformed",
    action: "collect-coins",
    operation: "collect",
    before,
    after,
    positions: [[3, 2]],
    held: [],
    drawSequences: [],
    collected: "500000",
  });
  push(
    {
      kind: "award-applied",
      id: `grid-${transform}.collection`,
      requested: "500000",
    },
    500_000n,
  );
  const winId = `grid-${events.length}.win-0`;
  push({
    kind: "win-rules-evaluated",
    candidates: [
      {
        id: winId,
        ruleId: "lines",
        lineId: "middle",
        symbolId: "cherry",
        positions: [
          [0, 1],
          [1, 1],
          [2, 1],
        ],
        base: "1000000",
        bonuses: [],
        multiplier: "1",
        amount: "1000000",
        disposition: "accepted",
      },
    ],
  });
  push({ kind: "award-applied", id: winId, requested: "1000000" }, 1_000_000n);
  setSpinsRemaining(0);
  spin([
    ["lemon", "star", "bell"],
    ["bell", "seven", "cherry"],
    ["cherry", "lemon", "star"],
    ["star", "bell", "lemon"],
    ["seven", "cherry", "bell"],
  ]);
  push({ kind: "feature-exited" });
  modePath = ["base"];
  push({ kind: "round-completed", reason: "finished" });

  const playback = readPlayback({
    kind: "natural",
    protocol: "seeded-v1",
    round: {
      version: 1,
      streamVersion: 1,
      evaluatorVersion: 8,
      dimensions: { reels: 5, rows: 3 },
      snapshotId: MOCK_HASH,
      seed,
      wager: "1000000",
      rules: { stepLimit: 4096, cap: "10000000" },
      total: "1500000",
      events,
    },
  });

  return {
    index: 0,
    seedTag: "80818283",
    payout: 1_500_000n,
    featureEntries: 1,
    snapshotId: MOCK_HASH,
    seed,
    playback,
  };
}

async function spinToCollectSettle() {
  mockReducedMotion(false);
  vi.useFakeTimers();
  vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
    version: 1,
    source: "natural-draft",
    snapshotId: MOCK_HASH,
    sessionSeed: "1".repeat(64),
    startIndex: 0,
    rounds: [makeCollectFreeSpinsRound()],
  });
  render(
    <PlaytestView
      draft={createStudioDraft(makeDraft(), decodeLinesDraft, linesMode.id)}
      source={orchardSource}
      returnStage="game"
      launchOptions={{ fromStage: "game" }}
      onClose={vi.fn()}
      openStage={vi.fn()}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Spin ·/u }));
    await Promise.resolve();
  });
  const grid = screen.getByRole("img", { name: "5 by 3 reel grid" });
  const beat = () => grid.getAttribute("data-motion-beat");
  const advanceUntil = async (done: () => boolean) => {
    for (let ms = 0; ms < 5_000 && !done(); ms += 10)
      await act(() => vi.advanceTimersByTimeAsync(10));
    expect(done()).toBe(true);
  };
  await advanceUntil(() => beat() === "effect");
  await advanceUntil(() => beat() !== "effect");
  const cell = (key: string) => grid.querySelector(`[data-cell="${key}"]`);
  return { grid, cell, beat, advanceUntil };
}

afterEach(() => {
  mockSelection.current = null;
  mockSelection.report = null;
  currentResolvedHash = MOCK_HASH;
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetPreferences();
  localStorage.clear();
  if (originalMatchMedia) {
    Object.defineProperty(window, "matchMedia", originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, "matchMedia");
  }
});

describe("Playtest source model (Decision 2)", () => {
  it("defaults to Natural from Game/Targets/Optimize and Final Pool from Generate/Analyze/Export when complete", () => {
    const run = makeRun();
    const completeReport = makeReport();

    for (const stage of ["game", "targets", "optimize"] as const) {
      const resolved = resolvePlaytestSource({
        fromStage: stage,
        draftMathHash: MOCK_HASH,
        selectedRun: run,
        runReport: completeReport,
      });
      expect(resolved.defaultSource).toBe("natural-draft");
      expect(resolved.finalAvailable).toBe(true);
      expect(resolved.showFrozenNatural).toBe(false);
    }

    for (const stage of ["generate", "analyze", "export"] as const) {
      const resolved = resolvePlaytestSource({
        fromStage: stage,
        draftMathHash: MOCK_HASH,
        selectedRun: run,
        runReport: completeReport,
      });
      expect(resolved.defaultSource).toBe("final");
      expect(resolved.notice).toBeNull();
    }

    // Fallback to Natural with notice when no run exists from Analyze
    const noRun = resolvePlaytestSource({
      fromStage: "analyze",
      draftMathHash: MOCK_HASH,
      selectedRun: null,
      runReport: null,
    });
    expect(noRun.defaultSource).toBe("natural-draft");
    expect(noRun.finalAvailable).toBe(false);
    expect(noRun.notice?.kind).toBe("no-run");
  });

  it("shows Frozen Run · Natural third pill only when draft mathHash diverges from the selected run", async () => {
    mockSelection.current = makeRun();
    mockSelection.report = makeReport({ snapshotHash: MOCK_HASH });
    currentResolvedHash = OTHER_HASH;

    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );
    const openStage = vi.fn();

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="analyze"
        launchOptions={{ fromStage: "analyze" }}
        onClose={vi.fn()}
        openStage={openStage}
      />,
    );

    const frozenBtn = await screen.findByRole("button", {
      name: "Frozen Run · Natural",
    });
    expect(frozenBtn).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      /Draft changed since Run 8f2a9c10/i,
    );

    fireEvent.click(screen.getByRole("button", { name: "Re-run Generate" }));
    expect(openStage).toHaveBeenCalledWith("generate");
  });

  it("disables Final Pool on incomplete coverage with exact missing percentage and Generate shortcut", () => {
    mockSelection.current = makeRun();
    const provisional = makeReport({
      missingKeys: 1,
      missingProbability: 6.5,
      groups: [
        {
          id: "10000000",
          rangeSlot: 1,
          name: "10×",
          minimum: 1,
          retained: 0,
          covered: 0,
          chance: 6.5,
          retentionCap: 100,
          saturatedCount: 0,
          saturated: false,
          buckets: [
            {
              payout: 10_000_000n,
              probability: 6.5,
              diversity: {
                distinctSeeds: 0,
                grids: 0,
                patterns: 0,
                experiences: 0,
              },
              retentionCap: 100,
              saturated: false,
            },
          ],
        },
      ],
    });
    mockSelection.report = provisional;

    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );
    const openStage = vi.fn();

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="generate"
        launchOptions={{ fromStage: "generate" }}
        onClose={vi.fn()}
        openStage={openStage}
      />,
    );

    const finalBtn = screen.getByRole("button", { name: "Final pool" });
    expect(finalBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.focus(finalBtn);
    expect(screen.getByRole("tooltip")).toHaveTextContent("6.5% missing");
    fireEvent.click(finalBtn);
    expect(
      screen.getByRole("button", { name: "Natural draft" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent(
      /6\.5% missing probability coverage/i,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      /10× bucket unfilled/i,
    );

    fireEvent.click(screen.getByRole("button", { name: "Extend Generate →" }));
    expect(openStage).toHaveBeenCalledWith("generate");
  });
});

describe("Live Math Cabinet playback, Auto-Spin, choreography, and reduced motion", () => {
  it("batches Auto-Spin up to 10 spins, stops on Feature entry by default, and aborts in-flight fetch on New seed", async () => {
    mockReducedMotion(true);
    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );

    const signals: AbortSignal[] = [];
    const fetchSpy = vi
      .spyOn(playtestClient, "fetchNaturalPlaytest")
      .mockImplementation(async (request, signal) => {
        signals.push(signal);
        if (request.startIndex === 0 && signals.length === 1) {
          // Spin 0: 0x loss, Spin 1: Free Spins entry (should pause Auto-Spin!)
          return {
            version: 1,
            source: "natural-draft",
            snapshotId: request.mathHash,
            sessionSeed: request.sessionSeed,
            startIndex: 0,
            rounds: [
              makeBaseRound(0, { payout: 0n }),
              makeFreeSpinsRound(1),
              makeBaseRound(2, { payout: 0n }),
            ],
          };
        }
        // Second call stays pending until aborted
        return await new Promise((_, reject) => {
          signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        });
      });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    // Stop on Feature is checked by default; audio is on by default and toggleable
    expect(screen.getByLabelText(/Stop on Feature/i)).toBeChecked();
    const audioBtn = screen.getByRole("button", { name: /Sound on/i });
    expect(audioBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(audioBtn);
    expect(screen.getByRole("button", { name: /Sound off/i })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: /Sound off/i }));
    expect(screen.getByRole("button", { name: /Sound on/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Inspect events button stays mounted (disabled until a spin settles) to prevent layout shift
    expect(
      screen.getByRole("button", { name: "Inspect events" }),
    ).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Auto 10" }));

    await waitFor(() => {
      expect(
        screen.getByText(/Auto-Spin paused on Feature entry/i),
      ).toBeInTheDocument();
    });

    // Verified lookahead batch requested count: 10 and committed exactly 2 spins (stopping on feature!)
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ count: 10, startIndex: 0 }),
      expect.any(AbortSignal),
    );
    expect(screen.getByText(/Spin #2 settled/i)).toBeInTheDocument();

    // Start another spin that hangs in-flight, then click New seed to verify AbortController cancellation
    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[1]?.aborted).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "New seed" }));
    expect(signals[1]?.aborted).toBe(true);
    expect(screen.getByText(/Fresh session/i)).toBeInTheDocument();
  });

  it.each(["summary", "alertdialog", "dialog", "menu"])(
    "leaves Space to the %s and ignores repeated presses",
    (role) => {
      const draft = createStudioDraft(
        makeDraft(),
        decodeLinesDraft,
        linesMode.id,
      );
      render(
        <PlaytestView
          draft={draft}
          source={orchardSource}
          returnStage="game"
          launchOptions={null}
          onClose={vi.fn()}
          openStage={vi.fn()}
        />,
      );
      const press = (repeat = false) =>
        fireEvent.keyDown(window, { code: "Space", repeat, cancelable: true });
      // A held key on the reels neither scrolls the page nor spins again.
      expect(press(true)).toBe(false);
      if (role === "summary") {
        screen.getByText("Session details").focus();
        expect(press()).toBe(true);
      } else {
        const overlay = render(
          <div role={role} tabIndex={-1}>
            Overlay
          </div>,
        );
        const panel = screen.getByText("Overlay");
        panel.focus();
        expect(press()).toBe(true);
        panel.blur();
        expect(document.activeElement).toBe(document.body);
        expect(press()).toBe(true);
        overlay.unmount();
      }
      expect(screen.queryByText(/Spinning #/u)).toBeNull();
    },
  );

  it("takes focus on entry, and Space spins or snaps once from the cabinet or Spin", async () => {
    mockReducedMotion(false);
    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );
    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={null}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );
    const cabinet = screen.getByRole("group", { name: "Playtest reels" });
    expect(document.activeElement).toBe(cabinet);
    const spin = screen.getByRole("button", { name: /^Spin ·/u });
    expect(spin).toHaveAttribute("aria-keyshortcuts", "Space");
    expect(spin.querySelector(".pt-kbd")).toHaveAttribute(
      "aria-hidden",
      "true",
    );

    for (const ignored of [{ shiftKey: true }, { isComposing: true }]) {
      expect(fireEvent.keyDown(cabinet, { code: "Space", ...ignored })).toBe(
        true,
      );
    }
    // Native activation owns Space on a focused button, so nothing doubles it.
    spin.focus();
    expect(fireEvent.keyDown(spin, { code: "Space" })).toBe(true);
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "#reels";
    link.focus();
    expect(fireEvent.keyDown(link, { code: "Space" })).toBe(true);
    link.remove();
    expect(screen.queryByText(/Spinning #/u)).toBeNull();

    cabinet.focus();
    expect(fireEvent.keyDown(cabinet, { code: "Space" })).toBe(false);
    expect(await screen.findByText("Spinning #1…")).toBeInTheDocument();
  });

  it.each(["dialog", "menu"])(
    "leaves focus in an open %s when Playtest appears",
    (role) => {
      render(
        <div role={role}>
          <button type="button">Inside</button>
        </div>,
      );
      screen.getByText("Inside").focus();
      const draft = createStudioDraft(
        makeDraft(),
        decodeLinesDraft,
        linesMode.id,
      );
      render(
        <PlaytestView
          draft={draft}
          source={orchardSource}
          returnStage="game"
          launchOptions={null}
          onClose={vi.fn()}
          openStage={vi.fn()}
        />,
      );
      expect(document.activeElement).toBe(screen.getByText("Inside"));
    },
  );

  it("stops while hidden and continues from the last settled spin", async () => {
    mockReducedMotion(false);
    vi.useFakeTimers();
    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );
    const fetchSpy = vi
      .spyOn(playtestClient, "fetchNaturalPlaytest")
      .mockImplementation((request) =>
        Promise.resolve({
          version: 1,
          source: "natural-draft",
          snapshotId: request.mathHash,
          sessionSeed: request.sessionSeed,
          startIndex: request.startIndex,
          rounds: Array.from({ length: request.count }, (_, offset) =>
            makeBaseRound(request.startIndex + offset, { payout: 0n }),
          ),
        }),
      );
    const playtest = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <PlaytestView
          draft={draft}
          source={orchardSource}
          returnStage="game"
          launchOptions={{ fromStage: "game" }}
          onClose={vi.fn()}
          openStage={vi.fn()}
        />
      </Activity>
    );
    const { rerender } = render(playtest("visible"));
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Auto 10" }));
    await advance(0);
    for (let wait = 0; !screen.queryByText(/Spin #1 settled/u); wait += 10) {
      expect(wait).toBeLessThan(5000);
      await advance(10);
    }
    // The second spin of the batch is on the reels.
    await advance(150);
    expect(screen.getByText("Spinning #2…")).toBeInTheDocument();

    rerender(playtest("hidden"));
    fireEvent.keyDown(window, { code: "Space" });
    await advance(5000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    rerender(playtest("visible"));
    await advance(0);
    expect(screen.queryByText("Spinning #2…")).toBeNull();
    expect(screen.getByText(/^Spin interrupted/u)).toBeVisible();

    fireEvent.keyDown(window, { code: "Space" });
    await advance(0);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ startIndex: 1, count: 1 }),
      expect.any(AbortSignal),
    );
  });

  it("plays Free Spins sub-spin choreography with multiplier, retrigger, hard-cap, and Skip feature", async () => {
    mockReducedMotion(false);
    vi.useFakeTimers();
    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );

    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "1".repeat(64),
      startIndex: 0,
      rounds: [makeFreeSpinsRound(0)],
    });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    await act(() => Promise.resolve());

    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
      return Promise.resolve().then(() => Promise.resolve());
    });

    // Advance past base reel drop (422ms) -> Free Spins entry banner
    await act(async () => {
      vi.advanceTimersByTime(422);
      await Promise.resolve();
    });
    expect(screen.getByText("FREE SPINS!")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Skip feature" }),
    ).toBeInTheDocument();

    // Advance past entry banner (520ms) -> Free Spin 1 with 1x mult & retrigger
    await act(async () => {
      vi.advanceTimersByTime(530);
      await Promise.resolve();
    });
    expect(screen.getByText(/Free Spin 1 of 3 · 1× mult/i)).toBeInTheDocument();
    expect(screen.getByText(/Retrigger · \+1 spin/i)).toBeInTheDocument();

    // Click Skip feature -> immediately settles to final hard-cap state
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Skip feature" }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    expect(screen.getByText(/hard stop at 10×/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Skip feature" }),
    ).not.toBeInTheDocument();
  });

  it("highlights and clears winners before dropping refills while held cells stay fixed", async () => {
    mockReducedMotion(false);
    vi.useFakeTimers();
    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );

    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "1".repeat(64),
      startIndex: 0,
      rounds: [makeGridEffectsRound(0)],
    });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const grid = screen.getByRole("img", { name: "5 by 3 reel grid" });
    const cell = (key: string) => grid.querySelector(`[data-cell="${key}"]`);
    expect(grid).toHaveAttribute("data-motion-beat", "initial");
    expect(cell("0,0")).toHaveClass("gm-anim-drop");

    // The fifth reel lands at 422ms, after which the hold effect begins.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(422);
    });
    expect(screen.getByText(/Grid Effects · Hold/i)).toBeInTheDocument();
    expect(within(grid).getAllByText("HELD")).toHaveLength(2);
    expect(cell("1,1")).toHaveClass("gm-anim-lock", "gm-layer-barrier");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(520);
    });
    expect(screen.getByText(/Grid Effects · Cascade 2/i)).toBeInTheDocument();
    expect(grid).toHaveAttribute("data-motion-beat", "highlight");
    expect(cell("0,0")).toHaveClass("is-win");
    expect(cell("0,0")).toHaveAttribute("data-symbol", "cherry");
    expect(screen.getByText("Cascade win +0.5×")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(320);
    });
    expect(grid).toHaveAttribute("data-motion-beat", "clear");
    expect(cell("0,0")).toHaveClass("gm-anim-clear");
    expect(cell("1,1")).toHaveClass("gm-layer-barrier");
    expect(cell("1,1")).not.toHaveClass("gm-anim-clear");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(185);
    });
    expect(grid).toHaveAttribute("data-motion-beat", "drop");
    expect(cell("0,0")).toHaveAttribute("data-symbol", "diamond");
    expect(cell("0,0")).toHaveAttribute("data-changed", "true");
    expect(cell("0,0")).toHaveClass("gm-anim-drop", "gm-anim-refill-glint");
    expect(within(grid).getAllByText("HELD")).toHaveLength(2);
    expect(within(grid).queryByText("DROP")).not.toBeInTheDocument();
    expect(screen.queryByText(/Diamond.*1\.5×/u)).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(420);
    });
    expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    expect(screen.getByText("+2×")).toBeInTheDocument();
  });

  it("keeps the initial win tone through reel shift highlight and drop", async () => {
    mockReducedMotion(false);
    vi.useFakeTimers();
    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );
    const seed = makeSeedBytes(0x70);
    const before = Array.from({ length: 5 }, () => ["cherry", "bell", "lemon"]);
    const after = before.map((column, reel) =>
      reel === 1 ? ["lemon", ...column.slice(0, -1)] : column,
    );
    const stops = [0, 1, 0, 0, 0];
    const dimensions = { reels: 5, rows: 3 };
    const events: Record<string, unknown>[] = [];
    let running = 0n;
    const push = (payload: Record<string, unknown>, delta = 0n) => {
      running += delta;
      events.push({
        sequence: events.length,
        modePath: ["base"],
        payload,
        delta: delta.toString(),
        runningTotal: running.toString(),
      });
    };
    const score = (positions: number[][]) => {
      const id = `grid-${events.length}.win-0`;
      push({
        kind: "win-rules-evaluated",
        candidates: [
          {
            id,
            ruleId: "lines",
            lineId: "top",
            symbolId: "cherry",
            positions,
            base: "1000000",
            bonuses: [],
            multiplier: "1",
            amount: "1000000",
            disposition: "accepted",
          },
        ],
      });
      push({ kind: "award-applied", id, requested: "1000000" }, 1_000_000n);
    };
    push({ kind: "round-started", dimensions });
    push({ kind: "spin-started" });
    stops.forEach((value, reel) =>
      push({ kind: "drawn", id: `reel-${reel}`, bound: 4, value, rejected: 0 }),
    );
    push({ kind: "grid-revealed", stops, columns: before });
    score([
      [0, 0],
      [1, 0],
      [2, 0],
    ]);
    push({
      kind: "grid-transformed",
      action: "reel-shift",
      operation: "reel-shift",
      before,
      after,
      positions: [
        [1, 0],
        [1, 1],
        [1, 2],
      ],
      held: [],
      drawSequences: [],
      collected: "0",
      reelMoves: [[1, 1, 0]],
    });
    score([
      [0, 0],
      [1, 1],
      [2, 0],
    ]);
    push({ kind: "round-completed", reason: "finished" });
    const playback = readPlayback({
      kind: "natural",
      protocol: "seeded-v1",
      round: {
        version: 1,
        streamVersion: 1,
        evaluatorVersion: 8,
        snapshotId: MOCK_HASH,
        dimensions,
        seed,
        wager: "1000000",
        rules: { stepLimit: 4096, cap: "10000000" },
        total: "2000000",
        events,
      },
    });
    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "1".repeat(64),
      startIndex: 0,
      rounds: [
        {
          index: 0,
          seedTag: "70707070",
          payout: 2_000_000n,
          featureEntries: 0,
          snapshotId: MOCK_HASH,
          seed,
          playback,
        },
      ],
    });
    const { container } = render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await advance(0);

    const grid = screen.getByRole("img", { name: "5 by 3 reel grid" });
    const outcome = container.querySelector(".pt-outcome-amount");
    const checkBeat = async (beat: string, amount: string, tone: string) => {
      for (
        let wait = 0;
        grid.getAttribute("data-motion-beat") !== beat;
        wait += 10
      ) {
        expect(wait).toBeLessThan(1000);
        await advance(10);
      }
      expect(outcome).toHaveTextContent(amount);
      expect(outcome).toHaveAttribute("data-tone", tone);
    };
    await checkBeat("highlight", "+1×", "hit");
    await checkBeat("drop", "+1×", "hit");
    await checkBeat("settle", "+2×", "big");
  });

  it.each(["Snap", "Space", "Turbo", "reduced motion"])(
    "settles once when %s interrupts the clear beat",
    async (action) => {
      mockReducedMotion(false);
      vi.useFakeTimers();
      const draft = createStudioDraft(
        makeDraft(),
        decodeLinesDraft,
        linesMode.id,
      );
      vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
        version: 1,
        source: "natural-draft",
        snapshotId: MOCK_HASH,
        sessionSeed: "1".repeat(64),
        startIndex: 0,
        rounds: [makeGridEffectsRound(0)],
      });
      render(
        <PlaytestView
          draft={draft}
          source={orchardSource}
          returnStage="game"
          launchOptions={{ fromStage: "game" }}
          onClose={vi.fn()}
          openStage={vi.fn()}
        />,
      );
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /^Spin ·/u }));
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(422 + 520 + 320);
      });
      const grid = screen.getByRole("img", { name: "5 by 3 reel grid" });
      expect(grid).toHaveAttribute("data-motion-beat", "clear");
      await act(async () => {
        if (action === "reduced motion")
          updatePreferences({ motion: "reduced" });
        else if (action === "Space")
          fireEvent.keyDown(window, { code: "Space" });
        else
          fireEvent.click(
            screen.getByRole("button", { name: new RegExp(`^${action}`, "u") }),
          );
        await Promise.resolve();
      });
      expect(grid).toHaveAttribute("data-motion-beat", "idle");
      expect(grid.querySelector('[data-pos="0,0"]')).toHaveAttribute(
        "data-symbol",
        "diamond",
      );
      expect(grid.querySelector('[class*="gm-anim-"]')).toBeNull();
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
      expect(
        within(screen.getByLabelText("Recent spins")).getAllByRole("button"),
      ).toHaveLength(1);
    },
  );

  it("shows the emptied cells and wins after a collect before the next free spin drops", async () => {
    const effectCue = vi.spyOn(soundEngine, "playPlaytestGridEffectCue");
    const stepCue = vi.spyOn(soundEngine, "playPlaytestFeatureStepCue");
    const { grid, cell, beat, advanceUntil } = await spinToCollectSettle();

    expect(cell("3,2")).toHaveAttribute("data-empty", "true");
    for (const key of ["0,1", "1,1", "2,1"])
      expect(cell(key)).toHaveClass("is-win");
    expect(grid.querySelector('[class*="gm-anim-"]')).toBeNull();
    expect(screen.getByText("Collect · +0.5×")).toBeInTheDocument();
    expect(screen.getByText(/middle · 3× Cherry · \+1×/u)).toBeInTheDocument();

    await advanceUntil(() => beat() === "initial");
    expect(cell("3,2")).toHaveAttribute("data-symbol", "lemon");
    expect(effectCue.mock.calls.map(([operation]) => operation)).toEqual([
      "collect",
    ]);
    expect(stepCue).not.toHaveBeenCalled();
  });

  it.each(["Snap", "Space", "Skip feature", "Turbo", "reduced motion"])(
    "settles once when %s interrupts the post-collect beat",
    async (action) => {
      const { grid, beat } = await spinToCollectSettle();
      expect(beat()).toBe("settle");
      await act(async () => {
        if (action === "reduced motion")
          updatePreferences({ motion: "reduced" });
        else if (action === "Space")
          fireEvent.keyDown(window, { code: "Space" });
        else
          fireEvent.click(
            screen.getByRole("button", { name: new RegExp(`^${action}`, "u") }),
          );
        await Promise.resolve();
      });
      await act(() => vi.runAllTimersAsync());
      expect(grid).toHaveAttribute("data-motion-beat", "idle");
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
      expect(
        within(screen.getByLabelText("Recent spins")).getAllByRole("button"),
      ).toHaveLength(1);
    },
  );

  it("settles immediately with zero animation delay under prefers-reduced-motion: reduce", async () => {
    mockReducedMotion(true);
    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );

    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "1".repeat(64),
      startIndex: 0,
      rounds: [makeFreeSpinsRound(0)],
    });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));

    // Immediately settles without waiting for animation timers
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });
    expect(screen.getByText("+10×")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "5 by 3 reel grid" }),
    ).toHaveAttribute("data-dropping", "false");
  });

  it("plays composed v8 Free Spins + Cascade multiplier + feature-scoped STICKY holds + collapsed Ways, clears sticky holds on feature-exited, and inspects composed events", async () => {
    mockReducedMotion(false);
    vi.useFakeTimers();

    const seed = makeSeedBytes(0x90);
    const seedTag = seed
      .slice(0, 4)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const events: Record<string, unknown>[] = [];
    let running = 0n;
    const push = (
      modePath: string[],
      payload: Record<string, unknown>,
      delta = 0n,
    ) => {
      running += delta;
      events.push({
        sequence: events.length,
        modePath,
        delta: delta.toString(),
        runningTotal: running.toString(),
        payload,
      });
    };

    const baseCols = [
      ["star", "lemon", "cherry"],
      ["cherry", "bell", "lemon"],
      ["star", "diamond", "cherry"],
      ["bell", "cherry", "star"],
      ["lemon", "seven", "cherry"],
    ];
    const fsSpin1Cols = [
      ["cherry", "diamond", "lemon"],
      ["cherry", "bell", "lemon"],
      ["cherry", "bell", "seven"],
      ["lemon", "cherry", "bell"],
      ["seven", "lemon", "cherry"],
    ];
    const fsSpin1CascadeCols = [
      ["seven", "diamond", "lemon"],
      ["seven", "bell", "lemon"],
      ["seven", "bell", "seven"],
      ["lemon", "cherry", "bell"],
      ["seven", "lemon", "cherry"],
    ];
    const fsSpin2Cols = [
      ["bell", "diamond", "cherry"],
      ["lemon", "seven", "cherry"],
      ["cherry", "lemon", "bell"],
      ["bell", "cherry", "lemon"],
      ["lemon", "bell", "seven"],
    ];

    // v8 self-contained round with dimensions
    push(["base"], {
      kind: "round-started",
      dimensions: { reels: 5, rows: 3 },
    });
    push(["base"], { kind: "spin-started" });
    for (let reel = 0; reel < 5; reel++) {
      push(["base"], {
        kind: "drawn",
        id: `reel-${reel}`,
        bound: 16,
        value: 0,
        rejected: 0,
      });
    }
    push(["base"], {
      kind: "grid-revealed",
      stops: [0, 0, 0, 0, 0],
      columns: baseCols,
    });
    push(["base"], { kind: "win-rules-evaluated", candidates: [] });

    // Enter Free Spins (2 spins, cascade multiplier starting at 1x, +1x per cascade)
    push(["base", "free-spins"], { kind: "feature-entered" });
    push(["base", "free-spins"], {
      kind: "variable-set",
      scope: "feature",
      id: "spins-remaining",
      previous: null,
      value: { type: "counter", value: 2 },
    });
    push(["base", "free-spins"], {
      kind: "variable-set",
      scope: "feature",
      id: "counter-mode",
      previous: null,
      value: { type: "text", value: "additive" },
    });
    push(["base", "free-spins"], {
      kind: "variable-set",
      scope: "feature",
      id: "next-multiplier",
      previous: null,
      value: { type: "counter", value: 1 },
    });

    // Free Spin 1: Sticky Wild hold (scope: "feature") + ways win + cascade escalating multiplier 1x -> 2x + collect
    push(["base", "free-spins"], {
      kind: "variable-set",
      scope: "feature",
      id: "spins-remaining",
      previous: { type: "counter", value: 2 },
      value: { type: "counter", value: 1 },
    });
    push(["base", "free-spins"], { kind: "spin-started" });
    push(["base", "free-spins"], {
      kind: "variable-set",
      scope: "feature",
      id: "current-multiplier",
      previous: null,
      value: { type: "counter", value: 1 },
    });
    for (let reel = 0; reel < 5; reel++) {
      push(["base", "free-spins"], {
        kind: "drawn",
        id: `reel-${reel}`,
        bound: 16,
        value: 0,
        rejected: 0,
      });
    }
    push(["base", "free-spins"], {
      kind: "grid-revealed",
      stops: [0, 0, 0, 0, 0],
      columns: fsSpin1Cols,
    });
    // Feature-scoped sticky hold on [0, 1] (Diamond) + spin-scoped hold on [1, 1]
    push(["base", "free-spins"], {
      kind: "grid-transformed",
      action: "sticky-wild",
      operation: "hold",
      before: fsSpin1Cols,
      after: fsSpin1Cols,
      positions: [],
      held: [
        [0, 1],
        [1, 1],
      ],
      heldCells: [
        { position: [0, 1], scope: "feature" },
        { position: [1, 1], scope: "spin" },
      ],
      drawSequences: [],
      collected: "0",
    });
    const eval1Seq = events.length;
    push(["base", "free-spins"], {
      kind: "win-rules-evaluated",
      candidates: [
        {
          id: `grid-${eval1Seq}.win-0`,
          ruleId: "ways-main",
          lineId: null,
          symbolId: "cherry",
          positions: [
            [0, 0],
            [1, 0],
            [2, 0],
          ],
          ways: 12,
          base: "1000000",
          bonuses: [],
          multiplier: "1",
          amount: "1000000",
          disposition: "accepted",
        },
      ],
    });
    push(
      ["base", "free-spins"],
      {
        kind: "award-applied",
        id: `grid-${eval1Seq}.win-0`,
        requested: "1000000",
      },
      1_000_000n,
    );
    // Cascade step inside Free Spin 1: escalates multiplier 1x -> 2x, preserves sticky hold
    const drawCascadeSeq = events.length;
    push(["base", "free-spins"], {
      kind: "drawn",
      id: `grid-${drawCascadeSeq}-0-0`,
      bound: 6,
      value: 5,
      rejected: 0,
    });
    push(["base", "free-spins"], {
      kind: "grid-transformed",
      action: "cascade",
      operation: "cascade",
      before: fsSpin1Cols,
      after: fsSpin1CascadeCols,
      positions: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
      held: [
        [0, 1],
        [1, 1],
      ],
      heldCells: [
        { position: [0, 1], scope: "feature" },
        { position: [1, 1], scope: "spin" },
      ],
      drawSequences: [drawCascadeSeq],
      collected: "0",
    });
    push(["base", "free-spins"], {
      kind: "variable-set",
      scope: "feature",
      id: "current-multiplier",
      previous: { type: "counter", value: 1 },
      value: { type: "counter", value: 2 },
    });
    push(["base", "free-spins"], {
      kind: "variable-set",
      scope: "feature",
      id: "next-multiplier",
      previous: { type: "counter", value: 1 },
      value: { type: "counter", value: 2 },
    });
    const eval2Seq = events.length;
    push(["base", "free-spins"], {
      kind: "win-rules-evaluated",
      candidates: [
        {
          id: `grid-${eval2Seq}.win-0`,
          ruleId: "ways-main",
          lineId: null,
          symbolId: "seven",
          positions: [
            [0, 0],
            [1, 0],
            [2, 0],
          ],
          ways: 1,
          base: "2000000",
          bonuses: [],
          multiplier: "1",
          amount: "2000000",
          disposition: "accepted",
        },
      ],
    });
    push(
      ["base", "free-spins"],
      {
        kind: "award-applied",
        id: `grid-${eval2Seq}.win-0`,
        requested: "4000000",
      },
      4_000_000n,
    );

    // Free Spin 2: carries ONLY the feature-scoped sticky hold [0, 1], spin-scoped hold cleared!
    push(["base", "free-spins"], {
      kind: "variable-set",
      scope: "feature",
      id: "spins-remaining",
      previous: { type: "counter", value: 1 },
      value: { type: "counter", value: 0 },
    });
    push(["base", "free-spins"], { kind: "spin-started" });
    for (let reel = 0; reel < 5; reel++) {
      push(["base", "free-spins"], {
        kind: "drawn",
        id: `reel-${reel}`,
        bound: 16,
        value: 0,
        rejected: 0,
      });
    }
    push(["base", "free-spins"], {
      kind: "grid-revealed",
      stops: [0, 0, 0, 0, 0],
      columns: fsSpin2Cols,
      heldCells: [{ position: [0, 1], scope: "feature" }],
    });
    push(["base", "free-spins"], {
      kind: "win-rules-evaluated",
      candidates: [],
    });
    push(["base", "free-spins"], { kind: "feature-exited" });
    push(["base"], { kind: "round-completed", reason: "finished" });

    const playback = readPlayback({
      kind: "natural",
      protocol: "seeded-v1",
      round: {
        version: 1,
        streamVersion: 1,
        evaluatorVersion: 8,
        snapshotId: MOCK_HASH,
        seed,
        wager: "1000000",
        dimensions: { reels: 5, rows: 3 },
        rules: { stepLimit: 16_384, cap: "10000000" },
        total: "5000000",
        events,
      },
    });
    const composedRound: PlaytestRound = {
      index: 0,
      seedTag,
      payout: 5_000_000n,
      featureEntries: 1,
      snapshotId: MOCK_HASH,
      seed,
      playback,
    };

    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );
    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "1".repeat(64),
      startIndex: 0,
      rounds: [composedRound],
    });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Base drop -> Free Spins entry banner
    await act(async () => {
      vi.advanceTimersByTime(422);
      await Promise.resolve();
    });
    expect(screen.getByText("FREE SPINS!")).toBeInTheDocument();

    // Free Spin 1 reveal
    await act(async () => {
      vi.advanceTimersByTime(530);
      await Promise.resolve();
    });
    expect(screen.getByText(/Free Spin 1 of 2 · 1× mult/i)).toBeInTheDocument();

    // Free Spin 1 Sticky Hold transform -> distinct STICKY (feature) and HELD (spin) + 12 ways chip!
    await act(async () => {
      vi.advanceTimersByTime(630);
      await Promise.resolve();
    });
    const grid = screen.getByRole("img", { name: "5 by 3 reel grid" });
    expect(screen.getByText(/★ Free Spins · Sticky Hold/i)).toBeInTheDocument();
    expect(within(grid).getAllByText("STICKY")).toHaveLength(1);
    expect(within(grid).getAllByText("HELD")).toHaveLength(1);
    expect(screen.getByText(/12 ways Cherry/i)).toBeInTheDocument();

    // Hold holds for 520ms; the cascade then highlights winners on that same grid.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(520);
    });
    expect(grid).toHaveAttribute("data-motion-beat", "highlight");
    expect(screen.getByText(/Free Spins.*Cascade 1/i)).toBeInTheDocument();
    expect(within(grid).getAllByText("STICKY")).toHaveLength(1);
    expect(grid.querySelector('[data-cell="1,1"]')).toHaveClass(
      "gm-layer-barrier",
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(505);
    });
    expect(grid).toHaveAttribute("data-motion-beat", "drop");
    expect(screen.getByText(/2× mult/i)).toBeInTheDocument();
    expect(screen.getByText(/Multiplier → 2×/i)).toBeInTheDocument();

    // Free Spin 2 carries only the feature-scoped sticky cell.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420);
    });
    expect(
      screen.getByText(/Free Spin 2 of 2 .* 2× mult/i),
    ).toBeInTheDocument();
    expect(grid).toHaveAttribute("data-motion-beat", "initial");
    expect(within(grid).getAllByText("STICKY")).toHaveLength(1);
    expect(within(grid).queryByText("HELD")).not.toBeInTheDocument();
    expect(grid.querySelector('[data-hold-scope="feature"]')).not.toHaveClass(
      "gm-anim-drop",
    );

    // Settle after feature-exited -> STICKY holds are cleared!
    await act(async () => {
      vi.advanceTimersByTime(630);
      await Promise.resolve();
    });
    expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    expect(screen.getByText("+5×")).toBeInTheDocument();
    expect(within(grid).queryByText("STICKY")).not.toBeInTheDocument();

    // Open Spin Inspector and verify composed v8 details (feature vs spin holds, collapsed 12 ways)
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Inspect events" }));
    const rail = screen.getByRole("complementary", {
      name: "Playtest session telemetry",
    });
    const eventList = within(rail).getByRole("list", {
      name: "Seeded round events",
    });
    expect(
      within(eventList).getAllByRole("button", {
        name: /1 sticky \(feature\) · 1 held \(spin\)/i,
      }),
    ).toHaveLength(2);
    fireEvent.click(
      within(eventList).getByRole("button", {
        name: /ways-main \(12 ways cherry\)/i,
      }),
    );
    const detail = within(rail).getByLabelText("Selected event state");
    expect(within(detail).getByText(/12 ways/i)).toBeInTheDocument();
    expect(
      within(detail).getByText(/Sticky \(feature\):/i),
    ).toBeInTheDocument();
    expect(within(detail).getByText(/Held \(spin\):/i)).toBeInTheDocument();
  });

  function makeHoldSpinDraft(): LinesDraft {
    const base = makeDraft();
    return decodeLinesDraft({
      ...base,
      holdSpin: {
        modeId: holdSpinModeId,
        priority: 50,
        symbolId: "bell",
        entryThreshold: 3,
        initialSpins: 3,
        carryTriggerHolds: true,
        fullGridBonus: "50000000",
        initialMultiplier: 1,
        multiplierIncrement: 0,
      },
      modeOverrides: {
        ...base.modeOverrides,
        [holdSpinModeId]: {
          gridEffects: defaultHoldSpinGridEffects("bell"),
        },
      },
    });
  }

  function makeHoldSpinRound(index: number): PlaytestRound {
    const seed = makeSeedBytes(0x9a + index);
    const seedTag = seed
      .slice(0, 4)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const events: Record<string, unknown>[] = [];
    let running = 0n;
    const push = (
      modePath: string[],
      payload: Record<string, unknown>,
      delta = 0n,
    ) => {
      running += delta;
      events.push({
        sequence: events.length,
        modePath,
        delta: delta.toString(),
        runningTotal: running.toString(),
        payload,
      });
    };

    const baseCols = [
      ["bell", "cherry", "lemon"],
      ["lemon", "bell", "cherry"],
      ["cherry", "lemon", "bell"],
      ["diamond", "cherry", "lemon"],
      ["seven", "lemon", "cherry"],
    ];
    push(["base"], {
      kind: "round-started",
      dimensions: { reels: 5, rows: 3 },
    });
    push(["base"], { kind: "spin-started" });
    push(["base"], {
      kind: "grid-revealed",
      stops: [0, 0, 0, 0, 0],
      columns: baseCols,
    });
    push(["base"], { kind: "win-rules-evaluated", candidates: [] });

    // Enter Hold & Spin (counter-mode: "reset")
    const entrySeq = events.length;
    push(["base", "hold-spin"], { kind: "feature-entered" });
    push(["base", "hold-spin"], {
      kind: "variable-set",
      scope: "feature",
      id: "spins-remaining",
      previous: null,
      value: { type: "counter", value: 3 },
    });
    push(["base", "hold-spin"], {
      kind: "variable-set",
      scope: "feature",
      id: "counter-mode",
      previous: null,
      value: { type: "text", value: "reset" },
    });
    push(["base", "hold-spin"], {
      kind: "variable-set",
      scope: "feature",
      id: "next-multiplier",
      previous: null,
      value: { type: "counter", value: 1 },
    });
    push(["base", "hold-spin"], {
      kind: "variable-set",
      scope: "feature",
      id: "current-multiplier",
      previous: null,
      value: { type: "counter", value: 1 },
    });

    // carry-lock carries 3 bells with coin values 2x, 1x, 5x
    const emptyCols = Array.from({ length: 5 }, () => [null, null, null]);
    const carryAfter = [
      ["bell", null, null],
      [null, "bell", null],
      [null, null, "bell"],
      [null, null, null],
      [null, null, null],
    ];
    const carryHeld = [
      [0, 0],
      [1, 1],
      [2, 2],
    ];
    const carryHeldCells = carryHeld.map((position) => ({
      position,
      scope: "feature",
    }));
    const carryLocked: [[number, number], string][] = [
      [[0, 0], "2000000"],
      [[1, 1], "1000000"],
      [[2, 2], "5000000"],
    ];
    push(["base", "hold-spin"], {
      kind: "grid-transformed",
      action: "carry-lock",
      operation: "carry-lock",
      before: emptyCols,
      after: carryAfter,
      positions: carryHeld,
      held: carryHeld,
      heldCells: carryHeldCells,
      lockedValues: carryLocked,
      drawSequences: [],
      collected: "0",
    });

    // Respin 1: consume 3 -> 2, new bell lands at (3,0) and locks 3x -> counter resets 2 -> 3!
    push(["base", "hold-spin"], {
      kind: "variable-set",
      scope: "feature",
      id: "spins-remaining",
      previous: { type: "counter", value: 3 },
      value: { type: "counter", value: 2 },
    });
    push(["base", "hold-spin"], { kind: "spin-started" });
    const respin1Cols = [
      ["bell", "cherry", "lemon"],
      ["lemon", "bell", "cherry"],
      ["cherry", "lemon", "bell"],
      ["bell", "cherry", "lemon"],
      ["seven", "lemon", "cherry"],
    ];
    push(["base", "hold-spin"], {
      kind: "grid-revealed",
      stops: [1, 1, 1, 1, 1],
      columns: respin1Cols,
      heldCells: carryHeldCells,
      lockedValues: carryLocked,
    });
    const afterLockHeld = [...carryHeld, [3, 0]];
    const afterLockHeldCells = afterLockHeld.map((position) => ({
      position,
      scope: "feature",
    }));
    const afterLockValues: [[number, number], string][] = [
      ...carryLocked,
      [[3, 0], "3000000"],
    ];
    push(["base", "hold-spin"], {
      kind: "grid-transformed",
      action: "lock-coins",
      operation: "lock",
      before: respin1Cols,
      after: respin1Cols,
      positions: [],
      held: afterLockHeld,
      heldCells: afterLockHeldCells,
      lockedValues: afterLockValues,
      drawSequences: [],
      collected: "0",
    });
    push(["base", "hold-spin"], {
      kind: "win-rules-evaluated",
      candidates: [],
    });
    push(["base", "hold-spin"], {
      kind: "variable-set",
      scope: "feature",
      id: "spins-remaining",
      previous: { type: "counter", value: 2 },
      value: { type: "counter", value: 3 },
    });

    // Settlement: fullGridBonus (+50x) + 4 deferred locked coins (+2x, +1x, +5x, +3x = +11x) -> total 61x
    push(
      ["base", "hold-spin"],
      {
        kind: "award-applied",
        id: `feat-${entrySeq}-full-grid`,
        requested: "50000000",
      },
      50_000_000n,
    );
    for (const [[col, row], amt] of afterLockValues) {
      push(
        ["base", "hold-spin"],
        {
          kind: "award-applied",
          id: `feat-${entrySeq}-lock-${col}-${row}`,
          requested: amt,
        },
        BigInt(amt),
      );
    }
    push(["base", "hold-spin"], { kind: "feature-exited" });
    push(["base"], { kind: "round-completed", reason: "finished" });

    const playback = readPlayback({
      kind: "natural",
      protocol: "seeded-v1",
      round: {
        version: 1,
        streamVersion: 1,
        evaluatorVersion: 8,
        snapshotId: MOCK_HASH,
        seed,
        wager: "1000000",
        dimensions: { reels: 5, rows: 3 },
        rules: { stepLimit: 16_384, cap: "100000000" },
        total: "61000000",
        events,
      },
    });
    return {
      index,
      seedTag,
      payout: 61_000_000n,
      featureEntries: 1,
      snapshotId: MOCK_HASH,
      seed,
      playback,
    };
  }

  it("renders Hold & Spin carry-lock coin badges, resetting respin counters, full-grid bonus callout, and deferred lock settlement strictly from v8 events", async () => {
    vi.useFakeTimers();
    mockReducedMotion(false);
    const hsRound = makeHoldSpinRound(0);
    const draft = createStudioDraft(
      makeHoldSpinDraft(),
      decodeLinesDraft,
      linesMode.id,
    );
    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "2".repeat(64),
      startIndex: 0,
      rounds: [hsRound],
    });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Base drop -> Hold & Spin entry banner
    await act(async () => {
      vi.advanceTimersByTime(422);
      await Promise.resolve();
    });
    expect(screen.getByText("HOLD & SPIN!")).toBeInTheDocument();

    // Carry-lock step -> 3 carried coin badges (2x, 1x, 5x)
    await act(async () => {
      vi.advanceTimersByTime(530);
      await Promise.resolve();
    });
    const grid = screen.getByRole("img", { name: "5 by 3 reel grid" });
    expect(screen.getByText(/🔒 Hold & Spin · Carry/i)).toBeInTheDocument();
    expect(grid.querySelector('[data-cell="0,0"]')).toHaveAttribute(
      "data-locked-value",
      "2×",
    );
    expect(grid.querySelector('[data-cell="1,1"]')).toHaveAttribute(
      "data-locked-value",
      "1×",
    );
    expect(grid.querySelector('[data-cell="2,2"]')).toHaveAttribute(
      "data-locked-value",
      "5×",
    );

    // Respin 1 reveal -> 2 respins left, carried coins persist
    await act(async () => {
      vi.advanceTimersByTime(520);
      await Promise.resolve();
    });
    expect(screen.getByText(/Respin #1 · 2 respins left/i)).toBeInTheDocument();
    expect(grid.querySelector('[data-cell="0,0"]')).toHaveAttribute(
      "data-locked-value",
      "2×",
    );

    // Respin 1 Lock Coins -> new 3x coin at (3,0), counter resets to 3!
    await act(async () => {
      vi.advanceTimersByTime(630);
      await Promise.resolve();
    });
    expect(
      screen.getByText(/🔒 Hold & Spin · Lock Coins/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Reset → 3 respins left/i)).toBeInTheDocument();
    expect(grid.querySelector('[data-cell="3,0"]')).toHaveAttribute(
      "data-locked-value",
      "3×",
    );

    // Settlement step -> Full-grid bonus callout (+50x) and 4 deferred coins (+11x)
    await act(async () => {
      vi.advanceTimersByTime(520);
      await Promise.resolve();
    });
    expect(
      screen.getByText(/🏆 Hold & Spin · Full Grid!/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Full-grid bonus · \+50×/i)).toBeInTheDocument();
    expect(screen.getByText(/4 locked coins · \+11×/i)).toBeInTheDocument();

    // Settled after feature-exited -> locked badges cleared, summary chips shown
    await act(async () => {
      vi.advanceTimersByTime(630);
      await Promise.resolve();
    });
    expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    expect(screen.getByText("+61×")).toBeInTheDocument();
    expect(grid.querySelector("[data-locked-value]")).toBeNull();

    // Inspect events -> verify carry-lock, lock, full-grid bonus, and deferred coin credits
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Inspect events" }));
    const rail = screen.getByRole("complementary", {
      name: "Playtest session telemetry",
    });
    const eventList = within(rail).getByRole("list", {
      name: "Seeded round events",
    });
    expect(
      within(eventList).getByRole("button", {
        name: /3 trigger coins carried \(8×\)/i,
      }),
    ).toBeInTheDocument();
    expect(
      within(eventList).getByRole("button", {
        name: /Full-grid bonus credited/i,
      }),
    ).toBeInTheDocument();
    expect(
      within(eventList).getByRole("button", {
        name: /Deferred locked coin \(4,1\) credited/i,
      }),
    ).toBeInTheDocument();
  });

  it("settles Hold & Spin rounds instantly under prefers-reduced-motion with summary chips", async () => {
    mockReducedMotion(true);
    const hsRound = makeHoldSpinRound(0);
    const draft = createStudioDraft(
      makeHoldSpinDraft(),
      decodeLinesDraft,
      linesMode.id,
    );
    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "3".repeat(64),
      startIndex: 0,
      rounds: [hsRound],
    });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));

    await waitFor(() => {
      expect(screen.getByText("+61×")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Hold & Spin \(1 respin · 1 reset\)/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Full-grid bonus · \+50×/i)).toBeInTheDocument();
    expect(screen.getByText(/4 locked coins · \+11×/i)).toBeInTheDocument();
  });
});

function makeVariableDimensionRound(options: {
  readonly reels: number;
  readonly rows: number;
  readonly columns: readonly (readonly (string | null)[])[];
  readonly payout?: bigint;
}): PlaytestRound {
  const { reels, rows, columns, payout = 0n } = options;
  const seed = makeSeedBytes(0x90);
  const seedTag = seed
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const events: Record<string, unknown>[] = [
    {
      sequence: 0,
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload: { kind: "round-started", dimensions: { reels, rows } },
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
        stops: Array.from({ length: reels }, () => 0),
        columns,
      },
    },
    {
      sequence: 3,
      modePath: ["base"],
      delta: "0",
      runningTotal: payout.toString(),
      payload: { kind: "round-completed", reason: "finished" },
    },
  ];
  const roundWire = {
    version: 1,
    streamVersion: 1,
    evaluatorVersion: 8,
    dimensions: { reels, rows },
    snapshotId: MOCK_HASH,
    seed,
    wager: "1000000",
    rules: { stepLimit: 16_384, cap: "10000000" },
    total: payout.toString(),
    events,
  };
  const playback = readPlayback({
    kind: "natural",
    protocol: "seeded-v1",
    round: roundWire,
  });
  return {
    index: 0,
    seedTag,
    payout,
    featureEntries: 0,
    snapshotId: MOCK_HASH,
    seed,
    playback,
  };
}

describe("LiveMathCabinet variable dimensions and staggered layouts", () => {
  it.each([
    [3, 3, false],
    [6, 4, true],
    [7, 7, true],
  ] as const)(
    "renders %dx%d cabinet grid with matching SVG viewBox and dense=%s",
    (reels, rows, expectedDense) => {
      const resized = resizeDraftDimensions(makeDraft(), { reels, rows });
      const draft = createStudioDraft(resized, decodeLinesDraft, linesMode.id);
      render(
        <PlaytestView
          draft={draft}
          source={orchardSource}
          returnStage="game"
          launchOptions={{ fromStage: "game" }}
          onClose={vi.fn()}
          openStage={vi.fn()}
        />,
      );

      const grid = screen.getByRole("img", {
        name: `${reels} by ${rows} reel grid`,
      });
      expect(grid.querySelectorAll(".pt-cell")).toHaveLength(reels * rows);
      const stage = grid.closest(".pt-reel-stage") as HTMLElement;
      expect(stage.style.getPropertyValue("--pt-reels")).toBe(String(reels));
      expect(stage.style.getPropertyValue("--pt-rows")).toBe(String(rows));
      if (expectedDense) {
        expect(stage).toHaveAttribute("data-dense", "true");
      } else {
        expect(stage).not.toHaveAttribute("data-dense");
      }
      const svg = stage.querySelector("svg.pt-payline-svg");
      expect(svg).toHaveAttribute(
        "viewBox",
        `0 0 ${reels * 100} ${rows * 100}`,
      );
    },
  );

  it("distinguishes inactive staggered layout cells from active empty cells", async () => {
    mockReducedMotion(true);
    const staggered = resizeDraftDimensions(
      makeDraft(),
      { reels: 5, rows: 5 },
      { heights: [3, 4, 5, 4, 3], inactive: [[2, 0]] },
    );
    const draft = createStudioDraft(staggered, decodeLinesDraft, linesMode.id);

    // Column 2 row 2 is active and null (e.g. removed cascade cell); [2,0] and overhang rows are inactive.
    const round = makeVariableDimensionRound({
      reels: 5,
      rows: 5,
      columns: [
        ["cherry", "lemon", "bell", null, null],
        ["lemon", "bell", "cherry", "diamond", null],
        [null, "bell", null, "cherry", "seven"],
        ["diamond", "cherry", "lemon", "bell", null],
        ["seven", "lemon", "cherry", null, null],
      ],
    });
    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "4".repeat(64),
      startIndex: 0,
      rounds: [round],
    });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });

    const grid = screen.getByRole("img", { name: "5 by 5 reel grid" });
    // 25 total - 18 active ([3,4,5,4,3] minus hole [2,0]) = 7 inactive masked slots
    const inactiveCells = grid.querySelectorAll('[data-inactive="true"]');
    expect(inactiveCells).toHaveLength(7);
    const hole = grid.querySelector('[data-cell="2,0"]');
    expect(hole).toHaveAttribute("data-inactive", "true");
    expect(hole).toHaveClass("is-inactive");
    expect(hole).not.toHaveTextContent("Empty");

    // Active empty cell [2, 2] is NOT inactive and renders the Empty indicator
    const activeEmpty = grid.querySelector('[data-cell="2,2"]');
    expect(activeEmpty).not.toHaveAttribute("data-inactive");
    expect(activeEmpty).toHaveAttribute("data-empty", "true");
    expect(activeEmpty).toHaveTextContent("Empty");
  });

  it("highlights near-miss columns beyond reel 5 on 6×4 grids", async () => {
    vi.useFakeTimers();
    mockReducedMotion(false);
    const grid6x4 = resizeDraftDimensions(makeDraft(), { reels: 6, rows: 4 });
    const draft = createStudioDraft(grid6x4, decodeLinesDraft, linesMode.id);
    // 2 stars (cols 0 and 1) on a 3-star trigger -> reels 2, 3, 4, 5 get near-miss halo
    const round = makeVariableDimensionRound({
      reels: 6,
      rows: 4,
      columns: [
        ["star", "cherry", "lemon", "bell"],
        ["lemon", "star", "cherry", "diamond"],
        ["cherry", "lemon", "bell", "diamond"],
        ["bell", "cherry", "lemon", "seven"],
        ["diamond", "bell", "cherry", "lemon"],
        ["seven", "diamond", "bell", "cherry"],
      ],
    });
    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "5".repeat(64),
      startIndex: 0,
      rounds: [round],
    });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const grid = screen.getByRole("img", { name: "6 by 4 reel grid" });
    const nearMissCols = grid.querySelectorAll('[data-near-miss="true"]');
    expect(nearMissCols).toHaveLength(4);
  });

  it("never masks populated cells, win highlights, locked coins, or mismatched reel counts as inactive", () => {
    const draft = makeDraft();
    const baseFrame: CabinetFrameState = {
      mode: "hold-spin",
      grid: [
        ["cherry", "lemon", "bell", null],
        ["lemon", "bell", null, "diamond"],
        [null, "bell", "cherry", "seven"],
        ["diamond", "cherry", "lemon", "bell"],
        ["seven", "lemon", "cherry", null],
      ],
      gridKey: 1,
      winCells: new Set(["2,0"]),
      winLines: [],
      heldCells: new Set(),
      featureHeldCells: new Set(["4,3"]),
      lockedValues: new Map([["4,3", 5_000_000n]]),
      changedCells: new Set(),
      nearMissCols: [],
      isTrigger: false,
      hudBadge: "Final Pool",
      hudBadgeTone: "mint",
      hudText: "Spin #1 settled",
      hudMetaLabel: "Seed",
      hudMetaValue: "abcd",
      showSkipFeature: false,
      amountText: "+5×",
      amountTone: "big",
      outcomeSub: "Settled",
      chips: [],
      canInspectLatest: true,
    };

    const stopRules = {
      stopOnFeature: true,
      stopOnBig: false,
      stopOnZero: false,
    };

    // Matching reel count (5), but [0,2] has a symbol, [2,0] is a win cell,
    // [4,3] has a locked coin; [0,3] is a genuine empty inactive cell and [1,2] is an active empty cell.
    const { rerender } = render(
      <LiveMathCabinet
        frame={baseFrame}
        symbols={draft.symbols}
        layout={{ heights: [2, 4, 4, 4, 2], inactive: [[2, 0]] }}
        spinDisabled={false}
        autoDisabled={false}
        spinning={false}
        autoRemaining={0}
        stopRules={stopRules}
        onSpin={vi.fn()}
        onSkipFeature={vi.fn()}
        onStartAuto={vi.fn()}
        onStopAuto={vi.fn()}
        onToggleStopRule={vi.fn()}
      />,
    );

    const grid = screen.getByRole("img", { name: "5 by 4 reel grid" });

    // Populated symbol at [0, 2] must not be masked even though layout height[0] === 2
    const populatedOverhang = grid.querySelector('[data-cell="0,2"]');
    expect(populatedOverhang).not.toHaveAttribute("data-inactive");
    expect(populatedOverhang).toHaveAttribute("data-symbol", "bell");

    // Win cell at [2, 0] must not be masked even though symbolId is null and [2, 0] is in layout.inactive
    const winHole = grid.querySelector('[data-cell="2,0"]');
    expect(winHole).not.toHaveAttribute("data-inactive");
    expect(winHole).toHaveClass("is-win");

    // Locked coin at [4, 3] must not be masked even though symbolId is null and layout height[4] === 2
    const lockedOverhang = grid.querySelector('[data-cell="4,3"]');
    expect(lockedOverhang).not.toHaveAttribute("data-inactive");
    expect(lockedOverhang).toHaveClass("is-locked-coin");
    expect(lockedOverhang).toHaveAttribute("data-locked-value", "5×");

    // Genuine empty inactive cell at [0, 3] stays inactive
    const emptyInactive = grid.querySelector('[data-cell="0,3"]');
    expect(emptyInactive).toHaveAttribute("data-inactive", "true");
    expect(emptyInactive).toHaveClass("is-inactive");

    // Active empty cell at [1, 2] stays distinct from inactive slots
    const activeEmpty = grid.querySelector('[data-cell="1,2"]');
    expect(activeEmpty).not.toHaveAttribute("data-inactive");
    expect(activeEmpty).toHaveAttribute("data-empty", "true");
    expect(activeEmpty).toHaveTextContent("Empty");

    // Mismatched reel count (3-reel layout on a 5-reel grid): never mask any cell, including empty cells
    rerender(
      <LiveMathCabinet
        frame={baseFrame}
        symbols={draft.symbols}
        layout={{ heights: [2, 3, 2], inactive: [[1, 2]] }}
        spinDisabled={false}
        autoDisabled={false}
        spinning={false}
        autoRemaining={0}
        stopRules={stopRules}
        onSpin={vi.fn()}
        onSkipFeature={vi.fn()}
        onStartAuto={vi.fn()}
        onStopAuto={vi.fn()}
        onToggleStopRule={vi.fn()}
      />,
    );

    expect(grid.querySelectorAll('[data-inactive="true"]')).toHaveLength(0);
    expect(grid.querySelector('[data-cell="0,3"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
    expect(grid.querySelector('[data-cell="1,2"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
  });

  it("ignores taller-row layouts (height > rows) so active empty cells are never masked as inactive", () => {
    const draft = makeDraft();
    const frame5x3: CabinetFrameState = {
      mode: "base",
      grid: [
        ["cherry", "lemon", null],
        ["lemon", "bell", "cherry"],
        [null, "bell", "seven"],
        ["diamond", "cherry", "lemon"],
        ["seven", "lemon", "cherry"],
      ],
      gridKey: 1,
      winCells: new Set(),
      winLines: [],
      heldCells: new Set(),
      featureHeldCells: new Set(),
      lockedValues: new Map(),
      changedCells: new Set(),
      nearMissCols: [],
      isTrigger: false,
      hudBadge: "Final Pool",
      hudBadgeTone: "mint",
      hudText: "Spin #1 settled",
      hudMetaLabel: "Seed",
      hudMetaValue: "abcd",
      showSkipFeature: false,
      amountText: "0×",
      amountTone: "none",
      outcomeSub: "Settled",
      chips: [],
      canInspectLatest: true,
    };

    render(
      <LiveMathCabinet
        frame={frame5x3}
        symbols={draft.symbols}
        layout={{ heights: [2, 4, 5, 4, 2], inactive: [[2, 0]] }}
        spinDisabled={false}
        autoDisabled={false}
        spinning={false}
        autoRemaining={0}
        stopRules={{
          stopOnFeature: true,
          stopOnBig: false,
          stopOnZero: false,
        }}
        onSpin={vi.fn()}
        onSkipFeature={vi.fn()}
        onStartAuto={vi.fn()}
        onStopAuto={vi.fn()}
        onToggleStopRule={vi.fn()}
      />,
    );

    const grid = screen.getByRole("img", { name: "5 by 3 reel grid" });
    expect(grid.querySelectorAll('[data-inactive="true"]')).toHaveLength(0);
    expect(grid.querySelector('[data-cell="0,2"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
    expect(grid.querySelector('[data-cell="2,0"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
  });

  it("omits live draft layout masking when spinning a diverged retained run, while preserving it on natural-draft and matching runs", async () => {
    mockReducedMotion(true);
    mockSelection.current = makeRun();
    mockSelection.report = makeReport({ snapshotHash: MOCK_HASH });
    currentResolvedHash = OTHER_HASH;

    const staggered = resizeDraftDimensions(
      makeDraft(),
      { reels: 5, rows: 5 },
      { heights: [3, 4, 5, 4, 3], inactive: [[2, 0]] },
    );
    const draft = createStudioDraft(staggered, decodeLinesDraft, linesMode.id);

    // Retained run predates the staggered layout: has symbols on overhang rows and a null cell at [0, 4]
    const retainedRound = makeVariableDimensionRound({
      reels: 5,
      rows: 5,
      columns: [
        ["cherry", "lemon", "bell", "diamond", null],
        ["lemon", "bell", "cherry", "diamond", "seven"],
        ["seven", "bell", "cherry", "diamond", "lemon"],
        ["diamond", "cherry", "lemon", "bell", "star"],
        ["seven", "lemon", "cherry", "bell", "diamond"],
      ],
    });
    const fetchJobSpy = vi
      .spyOn(playtestClient, "fetchJobPlaytest")
      .mockResolvedValue({
        version: 1,
        source: "final",
        inputDigest: INPUT_DIGEST,
        resultDigest: RESULT_DIGEST,
        sessionSeed: "6".repeat(64),
        startIndex: 0,
        rounds: [retainedRound],
      });

    const liveDraftRound = makeVariableDimensionRound({
      reels: 5,
      rows: 5,
      columns: [
        ["cherry", "lemon", "bell", null, null],
        ["lemon", "bell", "cherry", "diamond", null],
        [null, "bell", null, "cherry", "seven"],
        ["diamond", "cherry", "lemon", "bell", null],
        ["seven", "lemon", "cherry", null, null],
      ],
    });
    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: OTHER_HASH,
      sessionSeed: "7".repeat(64),
      startIndex: 0,
      rounds: [liveDraftRound],
    });

    const { unmount } = render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="analyze"
        launchOptions={{ fromStage: "analyze" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    // Wait for divergence detection (draftMathHash resolves to OTHER_HASH !== MOCK_HASH)
    const frozenBtn = await screen.findByRole("button", {
      name: "Frozen Run · Natural",
    });

    // 1. Spin diverged Final Pool: live draft staggered layout must NOT mask any cell (not even null [0, 4])
    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });
    expect(fetchJobSpy).toHaveBeenCalledWith(
      expect.objectContaining({ source: "final" }),
      expect.any(AbortSignal),
    );
    const grid = screen.getByRole("img", { name: "5 by 5 reel grid" });
    expect(grid.querySelectorAll('[data-inactive="true"]')).toHaveLength(0);
    expect(grid.querySelector('[data-cell="2,0"]')).toHaveAttribute(
      "data-symbol",
      "seven",
    );
    expect(grid.querySelector('[data-cell="0,3"]')).toHaveAttribute(
      "data-symbol",
      "diamond",
    );
    expect(grid.querySelector('[data-cell="0,4"]')).toHaveAttribute(
      "data-empty",
      "true",
    );

    // 2. Switch to Frozen Run · Natural on the diverged run: layout must still NOT mask any cell
    fireEvent.click(frozenBtn);
    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });
    expect(grid.querySelectorAll('[data-inactive="true"]')).toHaveLength(0);
    expect(grid.querySelector('[data-cell="0,4"]')).toHaveAttribute(
      "data-empty",
      "true",
    );

    // 3. Switch to Natural (live draft): live draft staggered layout IS applied
    fireEvent.click(screen.getByRole("button", { name: "Natural draft" }));
    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });
    expect(grid.querySelectorAll('[data-inactive="true"]')).toHaveLength(7);
    expect(grid.querySelector('[data-cell="2,0"]')).toHaveAttribute(
      "data-inactive",
      "true",
    );
    expect(grid.querySelector('[data-cell="2,2"]')).toHaveAttribute(
      "data-empty",
      "true",
    );

    unmount();

    // 4. Matching (non-diverged) Final Pool still applies the draft's staggered layout
    currentResolvedHash = MOCK_HASH;
    fetchJobSpy.mockResolvedValue({
      version: 1,
      source: "final",
      inputDigest: INPUT_DIGEST,
      resultDigest: RESULT_DIGEST,
      sessionSeed: "8".repeat(64),
      startIndex: 0,
      rounds: [liveDraftRound],
    });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="analyze"
        launchOptions={{ fromStage: "analyze" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });
    const matchingGrid = screen.getByRole("img", { name: "5 by 5 reel grid" });
    expect(
      matchingGrid.querySelectorAll('[data-inactive="true"]'),
    ).toHaveLength(7);
    expect(matchingGrid.querySelector('[data-cell="2,0"]')).toHaveAttribute(
      "data-inactive",
      "true",
    );
    expect(matchingGrid.querySelector('[data-cell="2,2"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
  });

  it("fails closed on Final Pool while resolveLines is pending, rejected, or stale after a draft edit, while Natural applies immediately", async () => {
    mockReducedMotion(true);
    mockSelection.current = makeRun();
    mockSelection.report = makeReport({ snapshotHash: MOCK_HASH });

    const staggered = resizeDraftDimensions(
      makeDraft(),
      { reels: 5, rows: 5 },
      { heights: [3, 4, 5, 4, 3], inactive: [[2, 0]] },
    );
    const retainedRound = makeVariableDimensionRound({
      reels: 5,
      rows: 5,
      columns: [
        ["cherry", "lemon", "bell", "diamond", null],
        ["lemon", "bell", "cherry", "diamond", "seven"],
        [null, "bell", "cherry", "diamond", "lemon"],
        ["diamond", "cherry", "lemon", "bell", "star"],
        ["seven", "lemon", "cherry", "bell", "diamond"],
      ],
    });
    vi.spyOn(playtestClient, "fetchJobPlaytest").mockResolvedValue({
      version: 1,
      source: "final",
      inputDigest: INPUT_DIGEST,
      resultDigest: RESULT_DIGEST,
      sessionSeed: "9".repeat(64),
      startIndex: 0,
      rounds: [retainedRound],
    });

    const resolveLinesMock = vi.mocked(resolveLines);

    // 1. Pending resolveLines on mount: spinning Final Pool immediately must NOT mask null cells
    resolveLinesMock.mockImplementationOnce(() => new Promise(() => undefined));
    const pendingDraft = createStudioDraft(
      staggered,
      decodeLinesDraft,
      linesMode.id,
    );
    const pendingView = render(
      <PlaytestView
        draft={pendingDraft}
        source={orchardSource}
        returnStage="analyze"
        launchOptions={{ fromStage: "analyze" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });
    const pendingGrid = screen.getByRole("img", { name: "5 by 5 reel grid" });
    expect(pendingGrid.querySelectorAll('[data-inactive="true"]')).toHaveLength(
      0,
    );
    expect(pendingGrid.querySelector('[data-cell="0,4"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
    expect(pendingGrid.querySelector('[data-cell="2,0"]')).toHaveAttribute(
      "data-empty",
      "true",
    );

    // Switching to Natural (live draft) applies the staggered layout immediately even while resolveLines is pending
    fireEvent.click(screen.getByRole("button", { name: "Natural draft" }));
    expect(pendingGrid.querySelectorAll('[data-inactive="true"]')).toHaveLength(
      7,
    );
    expect(pendingGrid.querySelector('[data-cell="2,0"]')).toHaveAttribute(
      "data-inactive",
      "true",
    );
    pendingView.unmount();

    // 2. Rejected resolveLines on mount: Final Pool remains fail-closed
    resolveLinesMock.mockRejectedValueOnce(new Error("worker unavailable"));
    const rejectedDraft = createStudioDraft(
      staggered,
      decodeLinesDraft,
      linesMode.id,
    );
    const rejectedView = render(
      <PlaytestView
        draft={rejectedDraft}
        source={orchardSource}
        returnStage="analyze"
        launchOptions={{ fromStage: "analyze" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });
    const rejectedGrid = screen.getByRole("img", { name: "5 by 5 reel grid" });
    expect(
      rejectedGrid.querySelectorAll('[data-inactive="true"]'),
    ).toHaveLength(0);
    expect(rejectedGrid.querySelector('[data-cell="0,4"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
    expect(rejectedGrid.querySelector('[data-cell="2,0"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
    rejectedView.unmount();

    // 3. Stale hash after draft mutation: starts matching MOCK_HASH, then edits to staggered while next resolveLines is pending
    currentResolvedHash = MOCK_HASH;
    const base5x5 = resizeDraftDimensions(makeDraft(), { reels: 5, rows: 5 });
    const mutatingDraft = createStudioDraft(
      base5x5,
      decodeLinesDraft,
      linesMode.id,
    );

    render(
      <PlaytestView
        draft={mutatingDraft}
        source={orchardSource}
        returnStage="analyze"
        launchOptions={{ fromStage: "analyze" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });

    // Mutate draft to staggered layout while the new resolveLines call stays pending
    resolveLinesMock.mockImplementationOnce(() => new Promise(() => undefined));
    act(() => {
      mutatingDraft.edit("Apply staggered layout", () => staggered);
    });

    const mutatedGrid = screen.getByRole("img", { name: "5 by 5 reel grid" });
    expect(mutatedGrid.querySelectorAll('[data-inactive="true"]')).toHaveLength(
      0,
    );
    expect(mutatedGrid.querySelector('[data-cell="0,4"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
    expect(mutatedGrid.querySelector('[data-cell="2,0"]')).toHaveAttribute(
      "data-empty",
      "true",
    );
  });

  it("toggles Ante Bet, fires Buy Bonus direct natural spins with exact bankroll deductions, and locks controls on Final Pool", async () => {
    const ante = defaultAnteBetMode();
    const buyFs = defaultBuyBonusMode("free-spins");
    const wagerDraft = decodeLinesDraft({
      ...orchardFreeSpins,
      wagerModes: [ante, buyFs],
    });
    const studioDraft = createStudioDraft(
      wagerDraft,
      decodeLinesDraft,
      linesMode.id,
    );

    const seenDraftWagers: unknown[] = [];
    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockImplementation(
      (req) => {
        const parsed =
          typeof req.draft === "string"
            ? (JSON.parse(req.draft) as Record<string, unknown>)
            : req.draft;
        const wm = parsed.wagerMode as
          | { kind: "ante-bet"; id: string; cost: string }
          | {
              kind: "buy-bonus";
              id: string;
              cost: string;
              featureModeId: string;
            }
          | undefined;
        seenDraftWagers.push(wm ?? "base");
        const isBuy = wm?.kind === "buy-bonus";
        const cost = wm ? BigInt(wm.cost) : 1_000_000n;
        const payout = isBuy ? 145_000_000n : 2_500_000n;
        const seed = makeSeedBytes(0x50 + req.startIndex);
        const seedTag = seed
          .slice(0, 4)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        const grid = [
          ["cherry", "lemon", "plum"],
          ["cherry", "bell", "plum"],
          ["cherry", "lemon", "star"],
          ["lemon", "plum", "bell"],
          ["bell", "cherry", "lemon"],
        ];
        const roundEvents = isBuy
          ? [
              {
                sequence: 0,
                modePath: ["base"],
                delta: "0",
                runningTotal: "0",
                payload: {
                  kind: "round-started",
                  dimensions: { reels: 5, rows: 3 },
                  wagerMode: wm,
                },
              },
              {
                sequence: 1,
                modePath: ["base", "free-spins"],
                delta: "0",
                runningTotal: "0",
                payload: { kind: "feature-entered" },
              },
              {
                sequence: 2,
                modePath: ["base", "free-spins"],
                delta: "0",
                runningTotal: "0",
                payload: { kind: "spin-started" },
              },
              {
                sequence: 3,
                modePath: ["base", "free-spins"],
                delta: "0",
                runningTotal: "0",
                payload: {
                  kind: "grid-revealed",
                  stops: [0, 0, 0, 0, 0],
                  columns: grid,
                },
              },
              {
                sequence: 4,
                modePath: ["base", "free-spins"],
                delta: payout.toString(),
                runningTotal: payout.toString(),
                payload: {
                  kind: "award-applied",
                  id: "middle",
                  requested: payout.toString(),
                },
              },
              {
                sequence: 5,
                modePath: ["base", "free-spins"],
                delta: "0",
                runningTotal: payout.toString(),
                payload: { kind: "feature-exited" },
              },
              {
                sequence: 6,
                modePath: ["base"],
                delta: "0",
                runningTotal: payout.toString(),
                payload: { kind: "round-completed", reason: "finished" },
              },
            ]
          : [
              {
                sequence: 0,
                modePath: [wm ? wm.id : "base"],
                delta: "0",
                runningTotal: "0",
                payload: {
                  kind: "round-started",
                  dimensions: { reels: 5, rows: 3 },
                  ...(wm ? { wagerMode: wm } : {}),
                },
              },
              {
                sequence: 1,
                modePath: [wm ? wm.id : "base"],
                delta: "0",
                runningTotal: "0",
                payload: { kind: "spin-started" },
              },
              {
                sequence: 2,
                modePath: [wm ? wm.id : "base"],
                delta: "0",
                runningTotal: "0",
                payload: {
                  kind: "grid-revealed",
                  stops: [0, 0, 0, 0, 0],
                  columns: grid,
                },
              },
              {
                sequence: 3,
                modePath: [wm ? wm.id : "base"],
                delta: payout.toString(),
                runningTotal: payout.toString(),
                payload: {
                  kind: "award-applied",
                  id: "middle",
                  requested: payout.toString(),
                },
              },
              {
                sequence: 4,
                modePath: [wm ? wm.id : "base"],
                delta: "0",
                runningTotal: payout.toString(),
                payload: { kind: "round-completed", reason: "finished" },
              },
            ];
        const playback = readPlayback({
          kind: "natural",
          protocol: "seeded-v1",
          round: {
            version: 1,
            streamVersion: 1,
            evaluatorVersion: 8,
            dimensions: { reels: 5, rows: 3 },
            snapshotId: MOCK_HASH,
            seed,
            wager: cost.toString(),
            rules: { cap: "5000000000", stepLimit: 16384 },
            total: payout.toString(),
            events: roundEvents,
          },
        });
        return Promise.resolve({
          version: 1,
          source: "natural-draft" as const,
          snapshotId: MOCK_HASH,
          sessionSeed: req.sessionSeed,
          startIndex: req.startIndex,
          rounds: [
            {
              index: req.startIndex,
              seedTag,
              payout,
              wagerMicros: playback.wager,
              ...(playback.wagerMode ? { wagerMode: playback.wagerMode } : {}),
              featureEntries: isBuy ? 1 : 0,
              snapshotId: MOCK_HASH,
              seed,
              playback,
            },
          ],
        });
      },
    );

    mockSelection.current = {
      id: "0123456789abcdef0123456789abcdef",
      inputDigest: "b".repeat(64),
      resultDigest: "c".repeat(64),
    };
    mockSelection.report = makeReport();

    render(
      <PlaytestView
        draft={studioDraft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    // Switch to Turbo for synchronous spin commit
    fireEvent.click(screen.getByRole("button", { name: "Turbo" }));

    const anteToggle = screen.getByTestId("playtest-ante-toggle");
    const buyBtn = screen.getByTestId(`playtest-buy-${buyFs.id}`);
    expect(anteToggle).toHaveTextContent("Ante · 1.25×");
    expect(anteToggle).toHaveAttribute("aria-pressed", "false");
    expect(buyBtn).toHaveTextContent("Buy Free Spins · 100×");

    // Toggle Ante Bet ON -> primary spin button updates to 1.25×
    fireEvent.click(anteToggle);
    expect(anteToggle).toHaveAttribute("aria-pressed", "true");
    const spinBtn = screen.getByRole("button", { name: /Spin · 1\.25×/i });
    fireEvent.click(spinBtn);
    await waitFor(() => {
      expect(
        screen.getByText(/Spin #1 settled · Cost 1\.25×/u),
      ).toBeInTheDocument();
    });
    // Start bankroll 100× - 1.25× + 2.5× = 101.25×
    expect(screen.getByText("101.25×")).toBeInTheDocument();

    // Click Buy Free Spins · 100× -> direct entry, deducts 100× + pays 145× => 146.25×
    fireEvent.click(buyBtn);
    await waitFor(() => {
      expect(
        screen.getByText(/Spin #2 settled · Cost 100×/u),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("146.25×")).toBeInTheDocument();
    expect(seenDraftWagers).toHaveLength(2);
    expect(seenDraftWagers[0]).toMatchObject({
      kind: "ante-bet",
      cost: "1250000",
    });
    expect(seenDraftWagers[1]).toMatchObject({
      kind: "buy-bonus",
      cost: "100000000",
      featureModeId: "free-spins",
    });

    // Open Spin Inspector for Spin #2 and verify net delta (+45×) and return on cost (1.45× cost)
    fireEvent.click(screen.getByRole("button", { name: /Inspect events/i }));
    expect(screen.getByText("+45×")).toBeInTheDocument();
    expect(screen.getByText("1.45× cost")).toBeInTheDocument();

    // Switch to Final Pool -> alternate wager controls disabled with locked tooltip
    fireEvent.click(screen.getByRole("button", { name: "Final pool" }));
    expect(screen.getByTestId("playtest-ante-toggle")).toBeDisabled();
    expect(screen.getByTestId(`playtest-buy-${buyFs.id}`)).toBeDisabled();
    expect(screen.getByText(/Run locked/u)).toBeInTheDocument();
  });

  it("persists Playtest audio toggle in unified preferences and unmutes master when toggled on while muted", () => {
    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    const audioBtn = screen.getByRole("button", { name: /Sound on/i });
    expect(audioBtn).toHaveAttribute("aria-pressed", "true");

    // Turning OFF disables playtest category only and persists under unified key.
    fireEvent.click(audioBtn);
    expect(screen.getByRole("button", { name: /Sound off/i })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(getPreferences().sound.enabled).toBe(true);
    expect(getPreferences().sound.categories.playtest).toBe(false);
    expect(
      JSON.parse(
        localStorage.getItem(STUDIO_PREFERENCES_STORAGE_KEY) ?? "{}",
      ) as {
        sound?: { enabled?: boolean; categories?: { playtest?: boolean } };
      },
    ).toMatchObject({
      sound: { enabled: true, categories: { playtest: false } },
    });

    // When master sound is muted (and volume 0), clicking inline Playtest bell ON unmutes master + enables playtest.
    act(() => {
      updatePreferences({ sound: { enabled: false, volume: 0 } });
    });
    fireEvent.click(screen.getByRole("button", { name: /Sound off/i }));
    expect(screen.getByRole("button", { name: /Sound on/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(getPreferences().sound.enabled).toBe(true);
    expect(getPreferences().sound.volume).toBeGreaterThan(0);
    expect(getPreferences().sound.categories.playtest).toBe(true);

    // When master is enabled with volume 0 and playtest true, bell renders off and one click restores default volume.
    act(() => {
      updatePreferences({
        sound: { enabled: true, volume: 0, categories: { playtest: true } },
      });
    });
    expect(screen.getByRole("button", { name: /Sound off/i })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    fireEvent.click(screen.getByRole("button", { name: /Sound off/i }));
    expect(screen.getByRole("button", { name: /Sound on/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(getPreferences().sound.enabled).toBe(true);
    expect(getPreferences().sound.volume).toBe(0.7);
    expect(getPreferences().sound.categories.playtest).toBe(true);
  });

  it("honors global motion: reduced and motion: full preference overrides regardless of OS matchMedia", async () => {
    // 1. OS is NOT reduced, but preference is "reduced" -> settles immediately without animation timers.
    mockReducedMotion(false);
    updatePreferences({ motion: "reduced" });
    const draft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );

    vi.spyOn(playtestClient, "fetchNaturalPlaytest").mockResolvedValue({
      version: 1,
      source: "natural-draft",
      snapshotId: MOCK_HASH,
      sessionSeed: "2".repeat(64),
      startIndex: 0,
      rounds: [makeFreeSpinsRound(0)],
    });

    const reducedView = render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument();
    });
    expect(
      screen.getByRole("img", { name: "5 by 3 reel grid" }),
    ).toHaveAttribute("data-dropping", "false");
    reducedView.unmount();

    // 2. OS IS reduced, but preference is "full" -> plays full reveal drop and feature step timers.
    vi.useFakeTimers();
    mockReducedMotion(true);
    updatePreferences({ motion: "full" });

    render(
      <PlaytestView
        draft={draft}
        source={orchardSource}
        returnStage="game"
        launchOptions={{ fromStage: "game" }}
        onClose={vi.fn()}
        openStage={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      screen.getByRole("img", { name: "5 by 3 reel grid" }),
    ).toHaveAttribute("data-dropping", "true");
    expect(screen.queryByText(/Spin #1 settled/i)).toBeNull();
  });

  it("does not play win or feature chimes when a round returns no more than its cost", async () => {
    const audio = await import("./audio");
    const winSpy = vi.spyOn(audio, "playWinChime").mockImplementation(() => {});
    const featureSpy = vi
      .spyOn(audio, "playFeatureEntryChime")
      .mockImplementation(() => {});
    const buyFs = defaultBuyBonusMode("free-spins");
    const wagerDraft = decodeLinesDraft({
      ...orchardFreeSpins,
      wagerModes: [buyFs],
    });
    const draftWithBuy = createStudioDraft(
      wagerDraft,
      decodeLinesDraft,
      linesMode.id,
    );
    updatePreferences({
      sound: { enabled: true, volume: 0.7, categories: { playtest: true } },
    });
    let spinIndex = 0;
    const fetchSpy = vi
      .spyOn(playtestClient, "fetchNaturalPlaytest")
      .mockImplementation((req) => {
        spinIndex += 1;
        const isBuy = spinIndex === 1;
        const payout = isBuy
          ? 50_000_000n
          : spinIndex === 2
            ? 500_000n
            : 2_000_000n;
        const cost = isBuy ? 100_000_000n : 1_000_000n;
        const wm = isBuy
          ? {
              kind: "buy-bonus" as const,
              id: buyFs.id,
              cost: "100000000",
              featureModeId: "free-spins",
            }
          : undefined;
        const seed = makeSeedBytes(0x60 + req.startIndex);
        const seedTag = seed
          .slice(0, 4)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        const grid = [
          ["cherry", "lemon", "plum"],
          ["cherry", "bell", "plum"],
          ["cherry", "lemon", "star"],
          ["lemon", "plum", "bell"],
          ["bell", "cherry", "lemon"],
        ];
        const roundEvents = isBuy
          ? [
              {
                sequence: 0,
                modePath: ["base"],
                delta: "0",
                runningTotal: "0",
                payload: {
                  kind: "round-started",
                  dimensions: { reels: 5, rows: 3 },
                  wagerMode: wm,
                },
              },
              {
                sequence: 1,
                modePath: ["base", "free-spins"],
                delta: "0",
                runningTotal: "0",
                payload: { kind: "feature-entered" },
              },
              {
                sequence: 2,
                modePath: ["base", "free-spins"],
                delta: "0",
                runningTotal: "0",
                payload: { kind: "spin-started" },
              },
              {
                sequence: 3,
                modePath: ["base", "free-spins"],
                delta: "0",
                runningTotal: "0",
                payload: {
                  kind: "grid-revealed",
                  stops: [0, 0, 0, 0, 0],
                  columns: grid,
                },
              },
              {
                sequence: 4,
                modePath: ["base", "free-spins"],
                delta: payout.toString(),
                runningTotal: payout.toString(),
                payload: {
                  kind: "award-applied",
                  id: "middle",
                  requested: payout.toString(),
                },
              },
              {
                sequence: 5,
                modePath: ["base", "free-spins"],
                delta: "0",
                runningTotal: payout.toString(),
                payload: { kind: "feature-exited" },
              },
              {
                sequence: 6,
                modePath: ["base"],
                delta: "0",
                runningTotal: payout.toString(),
                payload: { kind: "round-completed", reason: "finished" },
              },
            ]
          : [
              {
                sequence: 0,
                modePath: ["base"],
                delta: "0",
                runningTotal: "0",
                payload: {
                  kind: "round-started",
                  dimensions: { reels: 5, rows: 3 },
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
                  stops: [0, 0, 0, 0, 0],
                  columns: grid,
                },
              },
              {
                sequence: 3,
                modePath: ["base"],
                delta: payout.toString(),
                runningTotal: payout.toString(),
                payload: {
                  kind: "award-applied",
                  id: "middle",
                  requested: payout.toString(),
                },
              },
              {
                sequence: 4,
                modePath: ["base"],
                delta: "0",
                runningTotal: payout.toString(),
                payload: { kind: "round-completed", reason: "finished" },
              },
            ];
        const playback = readPlayback({
          kind: "natural",
          protocol: "seeded-v1",
          round: {
            version: 1,
            streamVersion: 1,
            evaluatorVersion: 8,
            dimensions: { reels: 5, rows: 3 },
            snapshotId: MOCK_HASH,
            seed,
            wager: cost.toString(),
            rules: { cap: "5000000000", stepLimit: 16384 },
            total: payout.toString(),
            events: roundEvents,
          },
        });
        return Promise.resolve({
          version: 1,
          source: "natural-draft" as const,
          snapshotId: MOCK_HASH,
          sessionSeed: req.sessionSeed,
          startIndex: req.startIndex,
          rounds: [
            {
              index: req.startIndex,
              seedTag,
              payout,
              wagerMicros: playback.wager,
              ...(playback.wagerMode ? { wagerMode: playback.wagerMode } : {}),
              featureEntries: isBuy ? 1 : 0,
              snapshotId: MOCK_HASH,
              seed,
              playback,
            },
          ],
        });
      });

    try {
      render(
        <PlaytestView
          draft={draftWithBuy}
          source={orchardSource}
          returnStage="game"
          launchOptions={{ fromStage: "game" }}
          onClose={vi.fn()}
          openStage={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Turbo" }));
      fireEvent.click(screen.getByTestId(`playtest-buy-${buyFs.id}`));
      await waitFor(() =>
        expect(screen.getByText(/Spin #1 settled/i)).toBeInTheDocument(),
      );
      fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
      await waitFor(() =>
        expect(screen.getByText(/Spin #2 settled/i)).toBeInTheDocument(),
      );
      expect(winSpy).not.toHaveBeenCalled();
      expect(featureSpy).not.toHaveBeenCalled();

      // Net-winning 2× on 1× bet does play the win chime
      fireEvent.click(screen.getByRole("button", { name: /Spin · 1×/i }));
      await waitFor(() =>
        expect(screen.getByText(/Spin #3 settled/i)).toBeInTheDocument(),
      );
      expect(winSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      winSpy.mockRestore();
      featureSpy.mockRestore();
    }
  });

  it("hides natural expected markers on Natural draft when active wager mode does not match the selected run or is unknown", async () => {
    const ante = defaultAnteBetMode();
    const draftVal = decodeLinesDraft({
      ...orchardFreeSpins,
      freeSpins: undefined,
      wagerModes: [ante],
    });
    const studioDraft = createStudioDraft(
      draftVal,
      decodeLinesDraft,
      linesMode.id,
    );
    const run = {
      id: "22222222-2222-4222-8222-222222222222",
      inputDigest: "c".repeat(64),
      resultDigest: "d".repeat(64),
    };
    mockSelection.current = run;
    mockSelection.report = makeReport();
    const inputSpy = vi
      .spyOn(generationClient, "readGenerationInput")
      .mockResolvedValue({
        digest: run.inputDigest,
        data: { snapshot: [composedMathTag, 1, 2, 3, 4, 5, 6, 7] },
      });
    const naturalSpy = vi
      .spyOn(naturalEvidence, "readNaturalEvidence")
      .mockResolvedValue({
        version: 1,
        inputDigest: run.inputDigest,
        resultDigest: run.resultDigest,
        snapshotHash: MOCK_HASH,
        distribution: {
          method: "enumerated",
          combinations: "2",
          counts: { "0": 1, "1750000": 1 },
        },
      });

    try {
      const { unmount } = render(
        <PlaytestView
          draft={studioDraft}
          source={orchardSource}
          returnStage="game"
          launchOptions={{ fromStage: "game", source: "natural-draft" }}
          onClose={vi.fn()}
          openStage={vi.fn()}
        />,
      );

      // Base 1x matches Base 1x run
      await waitFor(() => {
        expect(screen.getByText("Expected 87.5%")).toBeInTheDocument();
        expect(screen.getByText("Expected 50.0% hit")).toBeInTheDocument();
      });

      // Toggle Ante Bet ON -> Base run no longer matches Ante Bet, so expected hides
      fireEvent.click(screen.getByTestId("playtest-ante-toggle"));
      await waitFor(() => {
        expect(screen.queryByText(/^Expected /u)).toBeNull();
        expect(screen.getByText("Natural expected n/a")).toBeInTheDocument();
      });

      // Toggle Ante Bet OFF -> Base 1x matches again, expected returns
      fireEvent.click(screen.getByTestId("playtest-ante-toggle"));
      await waitFor(() => {
        expect(screen.getByText("Expected 87.5%")).toBeInTheDocument();
        expect(screen.getByText("Expected 50.0% hit")).toBeInTheDocument();
      });
      unmount();

      // Unknown run mode (malformed snapshot) counts as not matching
      const malformedPromise = Promise.resolve({
        digest: run.inputDigest,
        data: { snapshot: ["unrecognized-tag"] },
      });
      inputSpy.mockReturnValueOnce(malformedPromise);
      render(
        <PlaytestView
          draft={studioDraft}
          source={orchardSource}
          returnStage="game"
          launchOptions={{ fromStage: "game", source: "natural-draft" }}
          onClose={vi.fn()}
          openStage={vi.fn()}
        />,
      );
      await waitFor(() => expect(inputSpy).toHaveBeenCalledTimes(2));
      await act(async () => {
        await malformedPromise;
      });
      expect(screen.getByText("Natural expected n/a")).toBeInTheDocument();
      expect(screen.queryByText(/^Expected /u)).toBeNull();
    } finally {
      inputSpy.mockRestore();
      naturalSpy.mockRestore();
    }
  });

  it("leaves balance unchanged and shows decoded failure identity with no incomplete playback on round failure", async () => {
    mockReducedMotion(true);
    const studioDraft = createStudioDraft(
      makeDraft(),
      decodeLinesDraft,
      linesMode.id,
    );
    const mathHash = MOCK_HASH;
    const sessionRef = "e".repeat(64);
    const seedRef = "f".repeat(64);
    const spy = vi
      .spyOn(playtestClient, "fetchNaturalPlaytest")
      .mockRejectedValueOnce(
        new playtestClient.PlaytestRequestError(
          422,
          "The cascade still has winning cells at its repeat limit.",
          "grid_repeat_limit",
          "round",
          {
            reason: "grid_repeat_limit",
            mathHash,
            sessionRef,
            seedRef,
            spinIndex: 1,
          },
        ),
      );

    try {
      render(
        <PlaytestView
          draft={studioDraft}
          source={orchardSource}
          returnStage="game"
          launchOptions={{ fromStage: "game", source: "natural-draft" }}
          onClose={vi.fn()}
          openStage={vi.fn()}
        />,
      );

      // Spin fails -> balance stays at 100× and failure identity renders visibly with no incomplete playback.
      fireEvent.click(screen.getByRole("button", { name: /^Spin ·/u }));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(/grid_repeat_limit/u);
      expect(alert).toHaveTextContent(/spin #2/u);
      expect(alert).toHaveTextContent(mathHash.slice(0, 12));
      expect(alert).toHaveTextContent(seedRef.slice(0, 8));
      expect(
        screen
          .getAllByText(/100(?:\.00)?×/u)
          .some((el) => el.tagName === "STRONG"),
      ).toBe(true);
      expect(screen.queryByText("Spin #1")).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});
