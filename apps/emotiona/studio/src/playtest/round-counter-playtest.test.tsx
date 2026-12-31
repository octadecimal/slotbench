import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as transport from "../auth/service-transport";
import { createStudioDraft } from "../model/draft";
import { decodeLinesDraft, type LinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import type { StudioSource } from "../model/registry";
import { enableRoundCounter } from "../editor/grid-effects-editor";
import { readPlayback } from "../round-player/source";
import { StudioSavedGameIdProvider } from "../stage-kit/saved-game-id";
import * as playtestClient from "./client";
import type {
  RoundCounterPlaytestState,
  RoundCounterSpinResult,
} from "./client";
import { PlaytestView } from "./playtest-view";

const mockSelection = {
  owner: "tester",
  storage: "memory" as const,
  current: null,
  report: null,
  saved: [],
  select: vi.fn(),
  remember: vi.fn(),
};

vi.mock("../runs/selection", () => ({
  useGenerationSelection: () => mockSelection,
}));

const MOCK_HASH = "e".repeat(64);

vi.mock("../round-contract/resolution", async () => {
  const actual = await vi.importActual<
    typeof import("../round-contract/resolution")
  >("../round-contract/resolution");
  return {
    ...actual,
    resolveLines: vi.fn(() =>
      Promise.resolve({
        mathHash: MOCK_HASH,
        winRules: undefined,
      }),
    ),
  };
});

function makeCounterDraft(): LinesDraft {
  const base = decodeLinesDraft(orchardLines);
  const compatible: LinesDraft = {
    ...base,
    strips: [
      ["cherry", "lemon", "bell", "star"],
      ["cherry", "lemon", "bell", "star"],
      ["cherry", "lemon", "bell"],
      ["lemon", "bell"],
      ["lemon", "bell"],
    ],
    awards: base.awards.filter((a) => a.symbolId !== "seven"),
  };
  return enableRoundCounter(compatible);
}

function makeFakeSpinResult(params: {
  roundId: string;
  revisionKey: string;
  stakeMicros: bigint;
  entry: number;
  visible: number;
  exit: number;
  converted: boolean;
  replayed: boolean;
  balanceMicros: bigint;
  debitedRounds: number;
  spinIndex: number;
  payoutMicros?: bigint;
}): RoundCounterSpinResult {
  const payout = params.payoutMicros ?? 0n;
  const seed = new Array<number>(32).fill(params.spinIndex + 1);
  const grid = [
    ["cherry", "lemon", "bell"],
    ["cherry", "lemon", "bell"],
    ["lemon", "bell", "star"],
    ["lemon", "bell", "star"],
    ["lemon", "bell", "star"],
  ];
  const roundWire = {
    version: 2,
    evaluatorVersion: 8,
    streamVersion: 1,
    snapshotId: MOCK_HASH,
    seed,
    wager: "1000000",
    total: payout.toString(),
    dimensions: { reels: 5, rows: 3 },
    rules: { stepLimit: 16384, cap: "100000000" },
    roundCounter: {
      entry: params.entry,
      visible: params.visible,
      converted: params.converted,
      exit: params.exit,
    },
    events: [
      {
        sequence: 0,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "round-started",
          dimensions: { reels: 5, rows: 3 },
          entryCounter: params.entry,
        },
      },
      {
        sequence: 1,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "variable-set",
          scope: "round",
          id: "round-counter",
          previous: null,
          value: { type: "counter", value: params.entry },
        },
      },
      {
        sequence: 2,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "spin-started" },
      },
      {
        sequence: 3,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "grid-revealed",
          stops: [0, 0, 0, 0, 0],
          columns: grid,
          heldCells: [],
          lockedValues: [],
        },
      },
      {
        sequence: 4,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "variable-set",
          scope: "round",
          id: "round-counter",
          previous: { type: "counter", value: params.entry },
          value: { type: "counter", value: params.exit },
        },
      },
      {
        sequence: 5,
        modePath: ["base"],
        delta: "0",
        runningTotal: payout.toString(),
        payload: { kind: "round-completed", reason: "finished" },
      },
    ],
  };
  const playback = readPlayback({
    kind: "natural",
    protocol: "seeded-v1",
    round: roundWire,
    expectedExecution: {
      stepLimit: 16384,
      cap: 100_000_000n,
      policy: undefined,
    },
  });
  return {
    roundId: params.roundId,
    revisionKey: params.revisionKey,
    stakeMicros: params.stakeMicros,
    replayed: params.replayed,
    entryCounter: params.entry,
    visibleMarkers: params.visible,
    exitCounter: params.exit,
    converted: params.converted,
    wagerMicros: params.stakeMicros,
    payoutMicros: payout,
    balanceMicros: params.balanceMicros,
    debitedRounds: params.debitedRounds,
    round: {
      index: params.spinIndex,
      seedTag: "deadbeef",
      payout,
      wagerMicros: params.stakeMicros,
      featureEntries: 0,
      snapshotId: MOCK_HASH,
      seed,
      playback,
      roundCounter: {
        entry: params.entry,
        visible: params.visible,
        exit: params.exit,
        converted: params.converted,
        replayed: params.replayed,
        stakeMicros: params.stakeMicros,
      },
    },
  };
}

class FakeStatefulServer {
  counters = new Map<string, number>();
  wallets = new Map<string, { balance: bigint; debitedRounds: number }>();
  settlements = new Map<string, RoundCounterSpinResult>();
  dropNextResponse = false;
  visiblePerSpin = 0;

  private key(revisionKey: string, stake: bigint): string {
    return `${revisionKey}\0${stake.toString()}`;
  }

  getState(
    revisionKey: string,
    stakeMicros: bigint,
    initialBalanceMicros: bigint,
  ): RoundCounterPlaytestState {
    const counter = this.counters.get(this.key(revisionKey, stakeMicros)) ?? 0;
    const wallet = this.wallets.get(revisionKey) ?? {
      balance: initialBalanceMicros,
      debitedRounds: 0,
    };
    return {
      revisionKey,
      stakeMicros,
      counter,
      threshold: 7,
      balanceMicros: wallet.balance,
      debitedRounds: wallet.debitedRounds,
    };
  }

  spin(params: Parameters<typeof playtestClient.fetchRoundCounterSpin>[0]) {
    const existing = this.settlements.get(params.roundId);
    if (existing) {
      return { ...existing, replayed: true };
    }
    const k = this.key(params.revisionKey, params.stakeMicros);
    const current = this.counters.get(k) ?? 0;
    if (current !== params.expectedEntryCounter) {
      throw new Error(
        `Stale counter state: expected ${params.expectedEntryCounter}, current persisted counter is ${current}.`,
      );
    }
    const wallet = this.wallets.get(params.revisionKey) ?? {
      balance: params.initialBalanceMicros ?? 100_000_000n,
      debitedRounds: 0,
    };
    const nextBalance = wallet.balance - params.stakeMicros;
    const nextDebited = wallet.debitedRounds + 1;
    const visible = this.visiblePerSpin;
    const converted = current + visible >= 7;
    const exit = converted ? 0 : current + visible;
    this.counters.set(k, exit);
    this.wallets.set(params.revisionKey, {
      balance: nextBalance,
      debitedRounds: nextDebited,
    });
    const settled = makeFakeSpinResult({
      roundId: params.roundId,
      revisionKey: params.revisionKey,
      stakeMicros: params.stakeMicros,
      entry: current,
      visible,
      exit,
      converted,
      replayed: false,
      balanceMicros: nextBalance,
      debitedRounds: nextDebited,
      spinIndex: params.spinIndex,
    });
    this.settlements.set(params.roundId, settled);
    if (this.dropNextResponse) {
      this.dropNextResponse = false;
      throw new Error("Network error: response lost after server commit");
    }
    return settled;
  }
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: () => ({
      matches: true, // prefers-reduced-motion: reduce for fast deterministic tests
      media: "",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => true,
    }),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const dummySource: StudioSource = {
  id: "rc-playtest-source",
  name: "Counter Game",
  label: "Counter Game",
  kind: "template",
  input: () => 1,
};

describe("PlaytestView round-counter resilience", () => {
  it("reuses the original roundId after a committed-but-lost zero-marker spin so retry does not double-debit", async () => {
    const server = new FakeStatefulServer();
    server.visiblePerSpin = 0;
    server.dropNextResponse = true;

    const spinSpy = vi
      .spyOn(playtestClient, "fetchRoundCounterSpin")
      .mockImplementation((params) => Promise.resolve(server.spin(params)));
    vi.spyOn(playtestClient, "fetchRoundCounterState").mockImplementation(
      (params) =>
        Promise.resolve(
          server.getState(
            params.revisionKey,
            params.stakeMicros,
            params.initialBalanceMicros ?? 100_000_000n,
          ),
        ),
    );

    const draft = createStudioDraft(
      makeCounterDraft(),
      decodeLinesDraft,
      "base",
    );
    render(
      <PlaytestView
        draft={draft}
        source={dummySource}
        returnStage={undefined}
        launchOptions={null}
        openStage={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Wait for initial hydration to complete (stake select becomes enabled).
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Paid-round counter stake" }),
      ).toBeEnabled(),
    );
    expect(
      screen.getByRole("status", { name: "Paid-round counter status" }),
    ).toHaveTextContent("Counter 0/7");

    // First spin commits on server (debitedRounds=1), then drops HTTP response.
    fireEvent.click(screen.getByRole("button", { name: /^Spin/i }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/response lost/i),
    );
    expect(server.wallets.values().next().value?.debitedRounds).toBe(1);

    // Retry spin: MUST reuse original roundId and NOT debit a second time!
    fireEvent.click(screen.getByRole("button", { name: /^Spin/i }));
    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "Paid-round counter status" }),
      ).toHaveTextContent("Entry 0 + 0 markers → Exit 0"),
    );

    expect(spinSpy).toHaveBeenCalledTimes(2);
    expect(spinSpy.mock.calls[1]![0].roundId).toBe(
      spinSpy.mock.calls[0]![0].roundId,
    );
    expect(server.wallets.values().next().value?.debitedRounds).toBe(1);
    expect(server.wallets.values().next().value?.balance).toBe(99_000_000n);
  });

  it("recovers a committed-but-lost changed-marker spin (0 -> 2) on direct retry and across reload without stale_counter_state", async () => {
    const server = new FakeStatefulServer();
    server.visiblePerSpin = 2;
    server.dropNextResponse = true;

    const spinSpy = vi
      .spyOn(playtestClient, "fetchRoundCounterSpin")
      .mockImplementation((params) => Promise.resolve(server.spin(params)));
    vi.spyOn(playtestClient, "fetchRoundCounterState").mockImplementation(
      (params) =>
        Promise.resolve(
          server.getState(
            params.revisionKey,
            params.stakeMicros,
            params.initialBalanceMicros ?? 100_000_000n,
          ),
        ),
    );

    const draft = createStudioDraft(
      makeCounterDraft(),
      decodeLinesDraft,
      "base",
    );
    const { unmount } = render(
      <StudioSavedGameIdProvider gameId="game-alpha">
        <PlaytestView
          draft={draft}
          source={dummySource}
          returnStage={undefined}
          launchOptions={null}
          openStage={vi.fn()}
          onClose={vi.fn()}
        />
      </StudioSavedGameIdProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Paid-round counter stake" }),
      ).toBeEnabled(),
    );

    fireEvent.click(screen.getByRole("button", { name: /^Spin/i }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/response lost/i),
    );
    const originalRoundId = spinSpy.mock.calls[0]![0].roundId;

    // Simulate page reload (unmount + fresh draft instance under same savedGameId):
    // persisted pending round survives reload and reconciles without stale_counter_state or double debit!
    unmount();
    const reloadedDraft = createStudioDraft(
      makeCounterDraft(),
      decodeLinesDraft,
      "base",
    );
    render(
      <StudioSavedGameIdProvider gameId="game-alpha">
        <PlaytestView
          draft={reloadedDraft}
          source={dummySource}
          returnStage={undefined}
          launchOptions={null}
          openStage={vi.fn()}
          onClose={vi.fn()}
        />
      </StudioSavedGameIdProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "Paid-round counter status" }),
      ).toHaveTextContent("Counter 2/7"),
    );
    expect(spinSpy).toHaveBeenCalledTimes(2);
    expect(spinSpy.mock.calls[1]![0].roundId).toBe(originalRoundId);
    expect(server.wallets.values().next().value?.debitedRounds).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("handles 1x -> 2x -> 1x stake switching, ignores late out-of-order state replies, and isolates saved games & unsaved copies", async () => {
    const server = new FakeStatefulServer();
    server.visiblePerSpin = 2;

    vi.spyOn(playtestClient, "fetchRoundCounterSpin").mockImplementation(
      (params) => Promise.resolve(server.spin(params)),
    );

    let resolveLateStake1: ((value: RoundCounterPlaytestState) => void) | null =
      null;
    let holdNextStake1 = false;

    const stateSpy = vi
      .spyOn(playtestClient, "fetchRoundCounterState")
      .mockImplementation(async (params) => {
        if (holdNextStake1 && params.stakeMicros === 1_000_000n) {
          holdNextStake1 = false;
          return new Promise<RoundCounterPlaytestState>((resolve) => {
            resolveLateStake1 = resolve;
          });
        }
        return server.getState(
          params.revisionKey,
          params.stakeMicros,
          params.initialBalanceMicros ?? 100_000_000n,
        );
      });

    const draftA = createStudioDraft(
      makeCounterDraft(),
      decodeLinesDraft,
      "base",
    );
    const { unmount } = render(
      <StudioSavedGameIdProvider gameId="saved-a">
        <PlaytestView
          draft={draftA}
          source={dummySource}
          returnStage={undefined}
          launchOptions={null}
          openStage={vi.fn()}
          onClose={vi.fn()}
        />
      </StudioSavedGameIdProvider>,
    );

    const stakeSelect = () =>
      screen.getByRole("combobox", { name: "Paid-round counter stake" });
    await waitFor(() => expect(stakeSelect()).toBeEnabled());

    // Spin at 1x -> advances 1x counter from 0 to 2.
    fireEvent.click(screen.getByRole("button", { name: /^Spin/i }));
    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "Paid-round counter status" }),
      ).toHaveTextContent("Counter 2/7"),
    );

    // Switch 1x -> 2x: isolated counter starts at 0/7.
    fireEvent.change(stakeSelect(), { target: { value: "2000000" } });
    await waitFor(() => expect(stakeSelect()).toBeEnabled());
    expect(
      screen.getByRole("status", { name: "Paid-round counter status" }),
    ).toHaveTextContent("Counter 0/7");

    // Switch 2x -> 1x (held!) then immediately to 5x -> late 1x reply MUST NOT clobber 5x counter (0/7)!
    holdNextStake1 = true;
    fireEvent.change(stakeSelect(), { target: { value: "1000000" } });
    await waitFor(() => expect(resolveLateStake1).not.toBeNull());
    // Manually switch to 5x before late 1x resolves (by updating via select when enabled or firing change):
    fireEvent.change(stakeSelect(), { target: { value: "5000000" } });
    await waitFor(() => expect(stakeSelect()).toBeEnabled());
    expect(
      screen.getByRole("status", { name: "Paid-round counter status" }),
    ).toHaveTextContent("Counter 0/7");

    // Now resolve the stale late 1x reply (counter=2) -> MUST be ignored!
    await act(() => {
      resolveLateStake1?.({
        revisionKey: `saved:saved-a:${MOCK_HASH}`,
        stakeMicros: 1_000_000n,
        counter: 2,
        threshold: 7,
        balanceMicros: 99_000_000n,
        debitedRounds: 1,
      });
      return Promise.resolve();
    });
    expect(
      screen.getByRole("status", { name: "Paid-round counter status" }),
    ).toHaveTextContent("Counter 0/7");

    // Switch back to 1x -> restores persisted Counter 2/7!
    fireEvent.change(stakeSelect(), { target: { value: "1000000" } });
    await waitFor(() => expect(stakeSelect()).toBeEnabled());
    expect(
      screen.getByRole("status", { name: "Paid-round counter status" }),
    ).toHaveTextContent("Counter 2/7");

    const savedARevisionKey = stateSpy.mock.calls[0]![0].revisionKey;
    expect(savedARevisionKey).toBe(`saved:saved-a:${MOCK_HASH}`);
    unmount();

    // Separate saved game B with identical mathHash MUST have isolated revisionKey and start at 0/7.
    const draftB = createStudioDraft(
      makeCounterDraft(),
      decodeLinesDraft,
      "base",
    );
    const { unmount: unmountB } = render(
      <StudioSavedGameIdProvider gameId="saved-b">
        <PlaytestView
          draft={draftB}
          source={dummySource}
          returnStage={undefined}
          launchOptions={null}
          openStage={vi.fn()}
          onClose={vi.fn()}
        />
      </StudioSavedGameIdProvider>,
    );
    await waitFor(() => expect(stakeSelect()).toBeEnabled());
    expect(
      screen.getByRole("status", { name: "Paid-round counter status" }),
    ).toHaveTextContent("Counter 0/7");
    const savedBRevisionKey =
      stateSpy.mock.calls[stateSpy.mock.calls.length - 1]![0].revisionKey;
    expect(savedBRevisionKey).toBe(`saved:saved-b:${MOCK_HASH}`);
    expect(savedBRevisionKey).not.toBe(savedARevisionKey);
    unmountB();

    // Two distinct unsaved copies MUST have distinct revisionKeys (neither collides with saved games or each other).
    const unsaved1 = createStudioDraft(
      makeCounterDraft(),
      decodeLinesDraft,
      "base",
    );
    const { unmount: u1 } = render(
      <PlaytestView
        draft={unsaved1}
        source={dummySource}
        returnStage={undefined}
        launchOptions={null}
        openStage={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await waitFor(() => expect(stakeSelect()).toBeEnabled());
    const unsavedKey1 =
      stateSpy.mock.calls[stateSpy.mock.calls.length - 1]![0].revisionKey;
    u1();

    const unsaved2 = createStudioDraft(
      makeCounterDraft(),
      decodeLinesDraft,
      "base",
    );
    render(
      <PlaytestView
        draft={unsaved2}
        source={dummySource}
        returnStage={undefined}
        launchOptions={null}
        openStage={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await waitFor(() => expect(stakeSelect()).toBeEnabled());
    const unsavedKey2 =
      stateSpy.mock.calls[stateSpy.mock.calls.length - 1]![0].revisionKey;
    expect(unsavedKey1).toMatch(new RegExp(`^unsaved:[^:]+:${MOCK_HASH}$`));
    expect(unsavedKey2).toMatch(new RegExp(`^unsaved:[^:]+:${MOCK_HASH}$`));
    expect(unsavedKey1).not.toBe(unsavedKey2);
  });

  it("fetchRoundCounterSpin passes explicit maximumReturnPolicy and rejects mismatched roundId, revision, stake, entry, or payout", async () => {
    const baseWire = (overrides: Record<string, unknown> = {}) => {
      const roundWire = {
        version: 2,
        evaluatorVersion: 8,
        streamVersion: 1,
        snapshotId: MOCK_HASH,
        seed: new Array<number>(32).fill(9),
        wager: "1000000",
        total: "2000000",
        dimensions: { reels: 5, rows: 3 },
        rules: {
          stepLimit: 4096,
          cap: "12000000",
        },
        maximumReturn: {
          policy: { version: 1, kind: "capped-continuation" },
          rawAward: "2000000",
          creditedAward: "2000000",
          poolEligible: true,
        },
        roundCounter: {
          entry: 5,
          visible: 2,
          converted: true,
          exit: 0,
        },
        events: [
          {
            sequence: 0,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "round-started",
              dimensions: { reels: 5, rows: 3 },
              entryCounter: 5,
            },
          },
          {
            sequence: 1,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "variable-set",
              scope: "round",
              id: "round-counter",
              previous: null,
              value: { type: "counter", value: 5 },
            },
          },
          {
            sequence: 2,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: { kind: "spin-started" },
          },
          {
            sequence: 3,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "grid-revealed",
              stops: [0, 0, 0, 0, 0],
              columns: [
                ["M", "M", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
              ],
              heldCells: [],
              lockedValues: [],
            },
          },
          {
            sequence: 4,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "grid-transformed",
              action: "round-counter-mystery",
              operation: "mystery",
              positions: [
                [0, 0],
                [0, 1],
              ],
              before: [
                ["M", "M", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
              ],
              after: [
                ["W", "W", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
                ["B", "B", "B"],
              ],
              held: [],
              drawSequences: [],
              collected: "0",
            },
          },
          {
            sequence: 5,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "variable-set",
              scope: "round",
              id: "round-counter",
              previous: { type: "counter", value: 5 },
              value: { type: "counter", value: 0 },
            },
          },
          {
            sequence: 6,
            modePath: ["base"],
            delta: "2000000",
            runningTotal: "2000000",
            payload: {
              kind: "award-applied",
              id: "crossing-prize",
              requested: "2000000",
            },
          },
          {
            sequence: 7,
            modePath: ["base"],
            delta: "0",
            runningTotal: "2000000",
            payload: { kind: "round-completed", reason: "finished" },
          },
        ],
      };
      return {
        version: 1,
        roundId: "req-1",
        revisionKey: `saved:g1:${MOCK_HASH}`,
        stakeMicros: "2000000",
        replayed: false,
        entryCounter: 5,
        visibleMarkers: 2,
        exitCounter: 0,
        converted: true,
        wagerMicros: "2000000",
        payoutMicros: "4000000",
        balanceMicros: "102000000",
        debitedRounds: 1,
        seedTag: "deadbeef",
        round: roundWire,
        ...overrides,
      };
    };

    const reqSpy = vi.spyOn(transport, "sendStudioRequest").mockResolvedValue(
      new Response(JSON.stringify(baseWire()), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const request = {
      roundId: "req-1",
      draft: { modes: [] },
      mathHash: MOCK_HASH,
      revisionKey: `saved:g1:${MOCK_HASH}`,
      stakeMicros: 2_000_000n,
      expectedEntryCounter: 5,
      sessionSeed: "a".repeat(64),
      spinIndex: 0,
      rules: { stepLimit: 4096, cap: 12_000_000n },
      policy: { version: 1 as const, kind: "capped-continuation" as const },
    };

    const ok = await playtestClient.fetchRoundCounterSpin(
      request,
      new AbortController().signal,
    );
    expect(ok.payoutMicros).toBe(4_000_000n);
    const sentBody = JSON.parse(String(reqSpy.mock.calls[0]![1])) as {
      policy?: { version: number; kind: string };
    };
    expect(sentBody.policy).toEqual({
      version: 1,
      kind: "capped-continuation",
    });

    // Tampered roundId, revisionKey, stakeMicros, entryCounter, and payoutMicros MUST be rejected!
    for (const bad of [
      { roundId: "wrong-id" },
      { revisionKey: `saved:other:${MOCK_HASH}` },
      { stakeMicros: "1000000", wagerMicros: "1000000" },
      { entryCounter: 4 },
      { payoutMicros: "2000000" }, // disagrees with 2x * 2x = 4x scaled total!
    ]) {
      reqSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(baseWire(bad)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await expect(
        playtestClient.fetchRoundCounterSpin(
          request,
          new AbortController().signal,
        ),
      ).rejects.toThrow(/disagrees/i);
    }
  });

  it("clears pending intent on invalid_round_rules (2x cap on 12x game) so raising cap to 12x does not poison retry or reload", async () => {
    const server = new FakeStatefulServer();
    server.visiblePerSpin = 2;

    const spinSpy = vi
      .spyOn(playtestClient, "fetchRoundCounterSpin")
      .mockImplementation((params) => {
        if (params.rules.cap !== null && params.rules.cap < 12_000_000n) {
          return Promise.reject(
            new playtestClient.PlaytestRequestError(
              422,
              "Set a cap in whole wager multiples covering the largest combined award.",
              "invalid_round_rules",
            ),
          );
        }
        return Promise.resolve(server.spin(params));
      });
    vi.spyOn(playtestClient, "fetchRoundCounterState").mockImplementation(
      (params) =>
        Promise.resolve(
          server.getState(
            params.revisionKey,
            params.stakeMicros,
            params.initialBalanceMicros ?? 100_000_000n,
          ),
        ),
    );

    const lowCapDraft = createStudioDraft(
      {
        ...makeCounterDraft(),
        targets: {
          ...makeCounterDraft().targets,
          cap: 2_000_000n,
        },
      },
      decodeLinesDraft,
      "base",
    );
    const { rerender } = render(
      <StudioSavedGameIdProvider gameId="game-cap-retry">
        <PlaytestView
          draft={lowCapDraft}
          source={dummySource}
          returnStage={undefined}
          launchOptions={null}
          openStage={vi.fn()}
          onClose={vi.fn()}
        />
      </StudioSavedGameIdProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Paid-round counter stake" }),
      ).toBeEnabled(),
    );

    // First spin at 2x cap fails with API error code "invalid_round_rules".
    fireEvent.click(screen.getByRole("button", { name: /^Spin/i }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/whole wager/i),
    );
    expect(spinSpy.mock.calls[0]![0].rules.cap).toBe(2_000_000n);

    // Raise Targets cap to 12x (same mathHash!) and retry -> MUST send 12x cap, NOT stale 2x!
    const raisedCapDraft = createStudioDraft(
      {
        ...makeCounterDraft(),
        targets: {
          ...makeCounterDraft().targets,
          cap: 12_000_000n,
        },
      },
      decodeLinesDraft,
      "base",
    );
    rerender(
      <StudioSavedGameIdProvider gameId="game-cap-retry">
        <PlaytestView
          draft={raisedCapDraft}
          source={dummySource}
          returnStage={undefined}
          launchOptions={null}
          openStage={vi.fn()}
          onClose={vi.fn()}
        />
      </StudioSavedGameIdProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Spin/i }));
    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "Paid-round counter status" }),
      ).toHaveTextContent("Counter 2/7"),
    );
    expect(spinSpy.mock.calls[1]![0].rules.cap).toBe(12_000_000n);
  });

  it("reconciles live shared wallet balance after hydration replays an older settlement from another stake", async () => {
    const server = new FakeStatefulServer();
    server.visiblePerSpin = 2;
    server.dropNextResponse = true;

    vi.spyOn(playtestClient, "fetchRoundCounterSpin").mockImplementation(
      (params) => Promise.resolve(server.spin(params)),
    );
    const stateSpy = vi
      .spyOn(playtestClient, "fetchRoundCounterState")
      .mockImplementation((params) =>
        Promise.resolve(
          server.getState(
            params.revisionKey,
            params.stakeMicros,
            params.initialBalanceMicros ?? 100_000_000n,
          ),
        ),
      );

    const draft = createStudioDraft(
      makeCounterDraft(),
      decodeLinesDraft,
      "base",
    );
    const { unmount } = render(
      <StudioSavedGameIdProvider gameId="game-shared-wallet">
        <PlaytestView
          draft={draft}
          source={dummySource}
          returnStage={undefined}
          launchOptions={null}
          openStage={vi.fn()}
          onClose={vi.fn()}
        />
      </StudioSavedGameIdProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Paid-round counter stake" }),
      ).toBeEnabled(),
    );

    // Spin at 1x commits (balance becomes 99x) and drops response.
    fireEvent.click(screen.getByRole("button", { name: /^Spin/i }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/response lost/i),
    );
    unmount();

    // Before reload, another spin at 2x stake moves the shared wallet from 99x -> 97x!
    const revKey = `saved:game-shared-wallet:${MOCK_HASH}`;
    server.wallets.set(revKey, { balance: 97_000_000n, debitedRounds: 2 });

    // Reload at 1x stake: hydration replays the old 1x settlement (historical balance 99x),
    // AND MUST reconcile live shared wallet (97x) via counter-state!
    const reloaded = createStudioDraft(
      makeCounterDraft(),
      decodeLinesDraft,
      "base",
    );
    const stateCallsBefore = stateSpy.mock.calls.length;
    render(
      <StudioSavedGameIdProvider gameId="game-shared-wallet">
        <PlaytestView
          draft={reloaded}
          source={dummySource}
          returnStage={undefined}
          launchOptions={null}
          openStage={vi.fn()}
          onClose={vi.fn()}
          renderRightRail={(snap) => (
            <output data-testid="live-wallet">
              {snap.balanceMicros.toString()}
            </output>
          )}
        />
      </StudioSavedGameIdProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "Paid-round counter status" }),
      ).toHaveTextContent("Counter 2/7"),
    );
    // Live state reconciliation MUST have run after replay, showing 97_000_000 (not stale 99_000_000)!
    await waitFor(() =>
      expect(stateSpy.mock.calls.length).toBeGreaterThan(stateCallsBefore),
    );
    await waitFor(() =>
      expect(screen.getByTestId("live-wallet")).toHaveTextContent("97000000"),
    );
  });
});
