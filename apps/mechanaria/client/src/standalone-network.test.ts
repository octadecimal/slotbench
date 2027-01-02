import { readFileSync } from "node:fs";
import {
  checkRoundAnswer,
  checkSession,
  recordedRoundSchema,
  type StandaloneData,
} from "mechanaria-engine-core/wire";
import { describe, expect, it, vi } from "vitest";
import { createStandaloneResponder } from "./standalone-network.ts";

const lossRound = recordedRoundSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../libs/mechanaria/games/sample-six/math/rounds/loss.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const bigWinRound = recordedRoundSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../libs/mechanaria/games/sample-six/math/rounds/big-win.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);

function makeMemory(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    store,
    storage: () => ({
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    }),
  };
}

const baseData: StandaloneData = {
  schemaVersion: 1,
  fingerprint: "a".repeat(64),
  mathIdentity: lossRound.snapshotId,
  startBalance: "1000",
  currency: "EUR",
  language: "en",
  rules: {
    betLevels: ["100", "200", "500"],
    minimumSpinMs: 0,
    autoplay: false,
    quickStop: false,
    turbo: false,
  },
  weights: ["1", "1"],
  rounds: [lossRound, bigWinRound],
  checkPlan: {
    moments: [
      { name: "spin", round: "loss" },
      { name: "big-win", round: "big-win" },
    ],
    omitted: [],
  },
  recordedRounds: {
    loss: lossRound,
    "big-win": bigWinRound,
  },
};

describe("standalone responder", () => {
  it("starts over with the first balance and no round, in the same session", async () => {
    const mem = makeMemory();
    const signal = new AbortController().signal;
    const open = () =>
      createStandaloneResponder({
        data: baseData,
        storage: mem.storage,
        randomBytes: (len) => new Uint8Array(len),
      });
    const responder = open();
    const first = checkSession(
      await responder.post("/api/session", {}, signal),
    );
    if (!first.ok) throw new Error("There is no session.");
    const { sessionId } = first.value;
    const spin = { sessionId, requestId: "r".repeat(36), bet: "500" };
    await responder.post("/api/spin", spin, signal);

    const again = responder.startOver();
    expect(again).toEqual(first.value);
    // A tab that is opened again finds the same.
    expect(
      checkSession(await open().post("/api/session", { sessionId }, signal)),
    ).toEqual({ ok: true, value: first.value });
    // The round before is forgotten: its request id pays again.
    const repeated = checkRoundAnswer(
      await responder.post("/api/spin", spin, signal),
    );
    expect(repeated).toMatchObject({ ok: true, value: { balance: "500" } });
  });

  it("answers session, spin, idempotent repeats, refusals, and preserves balance and lastRound across reload", async () => {
    const mem = makeMemory();
    const signal = new AbortController().signal;
    // Always draw 0 -> index 0 (lossRound).
    const responder = createStandaloneResponder({
      data: baseData,
      storage: mem.storage,
      randomBytes: (len) => new Uint8Array(len),
    });

    const gameRes = await responder.get("/api/game", signal);
    expect(gameRes.status).toBe(200);
    expect(await gameRes.json()).toEqual({ fingerprint: baseData.fingerprint });

    const sessRaw = await responder.post("/api/session", {}, signal);
    const sess = checkSession(sessRaw);
    expect(sess.ok).toBe(true);
    if (!sess.ok) return;
    expect(sess.value.balance).toBe("1000");

    // Bet not allowed is refused with wire error.
    expect(
      await responder.post(
        "/api/spin",
        { sessionId: sess.value.sessionId, requestId: "req-00001", bet: "300" },
        signal,
      ),
    ).toMatchObject({ error: "bet-not-allowed" });

    // First spin (loss, bet 500) -> balance 500.
    const spin1Raw = await responder.post(
      "/api/spin",
      { sessionId: sess.value.sessionId, requestId: "req-00002", bet: "500" },
      signal,
    );
    const spin1 = checkRoundAnswer(spin1Raw);
    expect(spin1.ok).toBe(true);
    if (!spin1.ok || spin1.value.outcome !== "settled") return;
    expect(spin1.value.balance).toBe("500");

    // Repeat of same requestId returns exact same answer without debiting twice.
    expect(
      await responder.post(
        "/api/spin",
        { sessionId: sess.value.sessionId, requestId: "req-00002", bet: "500" },
        signal,
      ),
    ).toEqual(spin1.value);

    // Same requestId with different bet is refused.
    expect(
      await responder.post(
        "/api/spin",
        { sessionId: sess.value.sessionId, requestId: "req-00002", bet: "100" },
        signal,
      ),
    ).toMatchObject({ error: "bad-request" });

    // Reload: new responder instance over the same tab storage resumes balance and lastRound.
    const reloaded = createStandaloneResponder({
      data: baseData,
      storage: mem.storage,
      randomBytes: (len) => new Uint8Array(len),
    });
    const resumedRaw = await reloaded.post(
      "/api/session",
      { sessionId: sess.value.sessionId },
      signal,
    );
    const resumed = checkSession(resumedRaw);
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.value.balance).toBe("500");
    expect(resumed.value.lastRound).toEqual(spin1.value);

    // Spin 500 -> balance 0; next spin 100 -> outcome refused with balance 0.
    await reloaded.post(
      "/api/spin",
      { sessionId: sess.value.sessionId, requestId: "req-00003", bet: "500" },
      signal,
    );
    const refusedRaw = await reloaded.post(
      "/api/spin",
      { sessionId: sess.value.sessionId, requestId: "req-00004", bet: "100" },
      signal,
    );
    expect(refusedRaw).toEqual({
      outcome: "refused",
      requestId: "req-00004",
      bet: "100",
      balance: "0",
    });
  });

  it("validates outside tab storage strictly and begins fresh when corrupted", async () => {
    const key = `mechanaria:standalone:${baseData.mathIdentity}`;
    const signal = new AbortController().signal;
    for (const bad of [
      "{not-json",
      JSON.stringify({ sessionId: "a".repeat(32), balance: "12.34" }),
      JSON.stringify({ sessionId: "short", balance: "500" }),
      JSON.stringify({
        sessionId: "a".repeat(32),
        balance: "500",
        lastRound: { outcome: "settled", bet: "100" },
      }),
    ]) {
      const mem = makeMemory({ [key]: bad });
      const responder = createStandaloneResponder({
        data: baseData,
        storage: mem.storage,
      });
      const unknown = await responder.post(
        "/api/session",
        { sessionId: "a".repeat(32) },
        signal,
      );
      expect(unknown).toMatchObject({ error: "unknown-session" });
      const fresh = checkSession(
        await responder.post("/api/session", {}, signal),
      );
      expect(fresh.ok).toBe(true);
      if (fresh.ok) {
        expect(fresh.value.balance).toBe("1000");
        expect(fresh.value.lastRound).toBeUndefined();
      }
    }
  });

  it("answers ?check endpoints using isolated ephemeral state and recorded rounds by name", async () => {
    const mem = makeMemory();
    let wanted: string | undefined;
    const signal = new AbortController().signal;
    const responder = createStandaloneResponder({
      data: baseData,
      storage: mem.storage,
      checkRoundName: () => wanted,
    });

    expect(await responder.fetchCheckPlan()).toEqual(baseData.checkPlan);
    const checkSess = checkSession(
      await responder.post("/api/check/session", {}, signal),
    );
    expect(checkSess.ok).toBe(true);
    if (!checkSess.ok) return;

    wanted = "big-win";
    const ans = checkRoundAnswer(
      await responder.post(
        "/api/check/spin",
        {
          sessionId: checkSess.value.sessionId,
          requestId: "chk-00001",
          bet: "100",
        },
        signal,
      ),
    );
    expect(ans.ok).toBe(true);
    if (ans.ok && ans.value.outcome === "settled") {
      expect(ans.value.round).toEqual(bigWinRound);
    }
    wanted = "loss";
    const ans2 = checkRoundAnswer(
      await responder.post(
        "/api/check/spin",
        {
          sessionId: checkSess.value.sessionId,
          requestId: "chk-00002",
          bet: "100",
        },
        signal,
      ),
    );
    expect(ans2.ok).toBe(true);
    if (ans2.ok && ans2.value.outcome === "settled") {
      expect(ans2.value.round).toEqual(lossRound);
    }
    // Check mode never writes to player tab storage.
    expect(mem.store.size).toBe(0);
  });

  it("rejects stored rounds with disallowed bets, foreign/altered rounds, or pending outcome", async () => {
    const key = `mechanaria:standalone:${baseData.mathIdentity}`;
    const signal = new AbortController().signal;
    const sid = "b".repeat(32);

    const foreignRound = {
      ...lossRound,
      snapshotId: "0".repeat(64),
    };
    const alteredTotalRound = {
      ...lossRound,
      total: "999999999",
    };

    const invalidPayloads = [
      // Disallowed bet ("300" not in ["100", "200", "500"]).
      JSON.stringify({
        sessionId: sid,
        balance: "700",
        lastRound: {
          outcome: "settled",
          requestId: "req-foreign-bet",
          bet: "300",
          balance: "700",
          round: lossRound,
        },
      }),
      // Round from another game.
      JSON.stringify({
        sessionId: sid,
        balance: "900",
        lastRound: {
          outcome: "settled",
          requestId: "req-foreign-game",
          bet: "100",
          balance: "900",
          round: foreignRound,
        },
      }),
      // Round whose total was tampered with.
      JSON.stringify({
        sessionId: sid,
        balance: "900",
        lastRound: {
          outcome: "settled",
          requestId: "req-altered-total",
          bet: "100",
          balance: "900",
          round: alteredTotalRound,
        },
      }),
      // Pending answer is never stored by a standalone page.
      JSON.stringify({
        sessionId: sid,
        balance: "900",
        lastRound: {
          outcome: "pending",
          requestId: "req-pending",
          bet: "100",
        },
      }),
      // Outer balance tampered to "0" while lastRound.balance is "100700" (inconsistent store).
      JSON.stringify({
        sessionId: sid,
        balance: "0",
        lastRound: {
          outcome: "settled",
          requestId: "req-mismatched-balance",
          bet: "100",
          balance: "100700",
          round: bigWinRound,
        },
      }),
      // Outer balance inflated while lastRound.balance is "900".
      JSON.stringify({
        sessionId: sid,
        balance: "999999",
        lastRound: {
          outcome: "settled",
          requestId: "req-inflated-balance",
          bet: "100",
          balance: "900",
          round: lossRound,
        },
      }),
    ];

    for (const bad of invalidPayloads) {
      const mem = makeMemory({ [key]: bad });
      const responder = createStandaloneResponder({
        data: baseData,
        storage: mem.storage,
      });
      expect(
        await responder.post("/api/session", { sessionId: sid }, signal),
      ).toMatchObject({ error: "unknown-session" });
      const fresh = checkSession(
        await responder.post("/api/session", {}, signal),
      );
      expect(fresh.ok).toBe(true);
      if (fresh.ok) {
        expect(fresh.value.balance).toBe("1000");
        expect(fresh.value.lastRound).toBeUndefined();
      }
    }
  });

  it("keeps bounded recent request answers across reload so repeated requests never debit twice", async () => {
    const data100k: StandaloneData = { ...baseData, startBalance: "100000" };
    const mem = makeMemory();
    const signal = new AbortController().signal;
    const responder = createStandaloneResponder({
      data: data100k,
      storage: mem.storage,
      randomBytes: (len) => new Uint8Array(len),
    });

    const sess = checkSession(await responder.post("/api/session", {}, signal));
    expect(sess.ok).toBe(true);
    if (!sess.ok) return;

    // Two settled spins: 100000 -> 99900 -> 99800.
    const ans1 = await responder.post(
      "/api/spin",
      { sessionId: sess.value.sessionId, requestId: "req-first", bet: "100" },
      signal,
    );
    await responder.post(
      "/api/spin",
      { sessionId: sess.value.sessionId, requestId: "req-second", bet: "100" },
      signal,
    );

    // Reload and repeat the FIRST requestId (not just the last one): must NOT debit to 99700.
    const reloaded = createStandaloneResponder({
      data: data100k,
      storage: mem.storage,
      randomBytes: (len) => new Uint8Array(len),
    });
    const resumed = checkSession(
      await reloaded.post(
        "/api/session",
        { sessionId: sess.value.sessionId },
        signal,
      ),
    );
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.value.balance).toBe("99800");

    const repeated = await reloaded.post(
      "/api/spin",
      { sessionId: sess.value.sessionId, requestId: "req-first", bet: "100" },
      signal,
    );
    expect(repeated).toEqual(ans1);

    const afterRepeat = checkSession(
      await reloaded.post(
        "/api/session",
        { sessionId: sess.value.sessionId },
        signal,
      ),
    );
    expect(afterRepeat.ok).toBe(true);
    if (afterRepeat.ok) {
      expect(afterRepeat.value.balance).toBe("99800");
    }

    // Stored answer cache stays bounded (does not grow without limit over 45 spins).
    for (let i = 0; i < 45; i += 1) {
      await reloaded.post(
        "/api/spin",
        {
          sessionId: sess.value.sessionId,
          requestId: `req-cap-${i}`,
          bet: "100",
        },
        signal,
      );
    }
    const storedRaw = mem.store.get(
      `mechanaria:standalone:${data100k.mathIdentity}`,
    );
    expect(storedRaw).toBeDefined();
    const stored = JSON.parse(storedRaw!) as { answers?: unknown[] };
    expect(Array.isArray(stored.answers)).toBe(true);
    expect(stored.answers!.length).toBeLessThanOrEqual(32);
  });

  it("warns once in the console when storage refuses writes and keeps playing in memory", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const signal = new AbortController().signal;
      const responder = createStandaloneResponder({
        data: baseData,
        storage: () => ({
          getItem: () => null,
          setItem: () => {
            throw new Error("QuotaExceededError");
          },
        }),
        randomBytes: (len) => new Uint8Array(len),
      });
      const sess = checkSession(
        await responder.post("/api/session", {}, signal),
      );
      expect(sess.ok).toBe(true);
      if (!sess.ok) return;

      await responder.post(
        "/api/spin",
        {
          sessionId: sess.value.sessionId,
          requestId: "req-warn-01",
          bet: "100",
        },
        signal,
      );
      const spin2 = checkRoundAnswer(
        await responder.post(
          "/api/spin",
          {
            sessionId: sess.value.sessionId,
            requestId: "req-warn-02",
            bet: "100",
          },
          signal,
        ),
      );
      expect(spin2.ok).toBe(true);
      if (spin2.ok && spin2.value.outcome === "settled") {
        expect(spin2.value.balance).toBe("800");
      }
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses invalid package rounds and recorded rounds on open before answering any spin or saving balance", () => {
    const brokenPackageRound = structuredClone(bigWinRound);
    brokenPackageRound.total = "99999999"; // breaks rule 20
    const mem1 = makeMemory();
    expect(() =>
      createStandaloneResponder({
        data: { ...baseData, rounds: [brokenPackageRound] },
        storage: mem1.storage,
      }),
    ).toThrow(/rounds\/0\/total|events pay/i);
    expect(mem1.store.size).toBe(0);

    const brokenRecordedRound = structuredClone(bigWinRound);
    brokenRecordedRound.events = brokenRecordedRound.events.map((e) =>
      e.payload.kind === "award-applied"
        ? { ...e, delta: "0", runningTotal: "0" }
        : e,
    );
    const mem2 = makeMemory();
    expect(() =>
      createStandaloneResponder({
        data: {
          ...baseData,
          recordedRounds: { bad: brokenRecordedRound },
        },
        storage: mem2.storage,
      }),
    ).toThrow(/recordedRounds\/bad/i);
    expect(mem2.store.size).toBe(0);
  });

  it("refuses before the first spin a recorded candidate with base 500001 that leaves a fraction for an offered bet", () => {
    const fractionalBase = structuredClone(bigWinRound);
    const evalEvent = fractionalBase.events.find(
      (e) =>
        e.payload.kind === "win-rules-evaluated" &&
        e.payload.candidates.length > 0,
    );
    expect(evalEvent).toBeDefined();
    if (evalEvent && evalEvent.payload.kind === "win-rules-evaluated") {
      evalEvent.payload.candidates[0]!.base = "500001";
    }
    const mem = makeMemory();
    expect(() =>
      createStandaloneResponder({
        data: {
          ...baseData,
          recordedRounds: {
            ...baseData.recordedRounds,
            fractional: fractionalBase,
          },
        },
        storage: mem.storage,
      }),
    ).toThrow(/recordedRounds\/fractional.*base|fraction/i);
    expect(mem.store.size).toBe(0);
  });

  it("refuses before the first spin a recorded round with a fall when facts.events omits grid-transformed", () => {
    const fallingRound = recordedRoundSchema.parse(
      JSON.parse(
        readFileSync(
          new URL(
            "../../../../libs/mechanaria/games/falling-six/math/rounds/one-win.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    );
    const mem = makeMemory();
    expect(() =>
      createStandaloneResponder({
        data: {
          ...baseData,
          recordedRounds: {
            ...baseData.recordedRounds,
            fall: fallingRound,
          },
        },
        expectedEvents: [
          "round-started",
          "spin-started",
          "drawn",
          "grid-revealed",
          "win-rules-evaluated",
          "award-applied",
          "round-completed",
        ],
        storage: mem.storage,
      }),
    ).toThrow(/recordedRounds\/fall.*grid-transformed/i);
    expect(mem.store.size).toBe(0);
  });

  it("keeps the balance unchanged in memory and storage when a settled round fails answer validation", async () => {
    const mem = makeMemory();
    const signal = new AbortController().signal;
    const mutableData: StandaloneData = structuredClone(baseData);
    const responder = createStandaloneResponder({
      data: mutableData,
      storage: mem.storage,
      randomBytes: (len) => new Uint8Array(len),
    });
    const sess = checkSession(await responder.post("/api/session", {}, signal));
    expect(sess.ok).toBe(true);
    if (!sess.ok) return;

    // Mutate the candidate base after open to simulate a round that fails minor-unit scaling on spin.
    const winRound = structuredClone(bigWinRound);
    const evalEvent = winRound.events.find(
      (e) =>
        e.payload.kind === "win-rules-evaluated" &&
        e.payload.candidates.length > 0,
    );
    if (evalEvent && evalEvent.payload.kind === "win-rules-evaluated") {
      evalEvent.payload.candidates[0]!.base = "500001";
    }
    mutableData.rounds[0] = winRound;

    const beforeStorage = mem.store.get(
      `mechanaria:standalone:${mutableData.mathIdentity}`,
    );
    await responder.post(
      "/api/spin",
      {
        sessionId: sess.value.sessionId,
        requestId: "req-bad-round",
        bet: "100",
      },
      signal,
    );
    const afterStorage = mem.store.get(
      `mechanaria:standalone:${mutableData.mathIdentity}`,
    );
    expect(afterStorage).toBe(beforeStorage);
    const resumed = checkSession(
      await responder.post(
        "/api/session",
        { sessionId: sess.value.sessionId },
        signal,
      ),
    );
    expect(resumed.ok).toBe(true);
    if (resumed.ok) {
      expect(resumed.value.balance).toBe("1000");
      expect(resumed.value.lastRound).toBeUndefined();
    }
  });

  it("refuses unsupported operation (mystery) on open and keeps balance unchanged if mutated after open", async () => {
    const unknownRound = structuredClone(bigWinRound) as Record<
      string,
      unknown
    >;
    unknownRound["evaluatorVersion"] = 8;
    unknownRound["dimensions"] = { reels: 5, rows: 3 };
    const events = structuredClone(bigWinRound.events) as Record<
      string,
      unknown
    >[];
    events.splice(events.length - 1, 0, {
      sequence: events.length - 1,
      modePath: ["base"],
      delta: "0",
      runningTotal: bigWinRound.total,
      payload: {
        kind: "grid-transformed",
        action: "mystery",
        operation: "mystery",
        before: [
          ["a", "b", "c"],
          ["a", "b", "c"],
          ["a", "b", "c"],
          ["a", "b", "c"],
          ["a", "b", "c"],
        ],
        after: [
          ["a", "b", "c"],
          ["a", "b", "c"],
          ["a", "b", "c"],
          ["a", "b", "c"],
          ["a", "b", "c"],
        ],
        positions: [],
        held: [],
        drawSequences: [],
        collected: "0",
      },
    });
    events.forEach((e, i) => {
      e["sequence"] = i;
    });
    unknownRound["events"] = events;

    const memOpen = makeMemory();
    expect(() =>
      createStandaloneResponder({
        data: {
          ...baseData,
          recordedRounds: {
            ...baseData.recordedRounds,
            mystery: unknownRound as StandaloneData["rounds"][number],
          },
        },
        storage: memOpen.storage,
      }),
    ).toThrow(/mystery|operation|cascade/i);
    expect(memOpen.store.size).toBe(0);

    const memSpin = makeMemory();
    const signal = new AbortController().signal;
    const mutableData: StandaloneData = structuredClone(baseData);
    const responder = createStandaloneResponder({
      data: mutableData,
      storage: memSpin.storage,
      randomBytes: (len) => new Uint8Array(len),
    });
    const sess = checkSession(await responder.post("/api/session", {}, signal));
    expect(sess.ok).toBe(true);
    if (!sess.ok) return;

    mutableData.rounds[0] = unknownRound as StandaloneData["rounds"][number];
    const beforeStorage = memSpin.store.get(
      `mechanaria:standalone:${mutableData.mathIdentity}`,
    );
    await responder.post(
      "/api/spin",
      { sessionId: sess.value.sessionId, requestId: "req-mystery", bet: "100" },
      signal,
    );
    expect(
      memSpin.store.get(`mechanaria:standalone:${mutableData.mathIdentity}`),
    ).toBe(beforeStorage);
    const resumed = checkSession(
      await responder.post(
        "/api/session",
        { sessionId: sess.value.sessionId },
        signal,
      ),
    );
    expect(resumed.ok).toBe(true);
    if (resumed.ok) {
      expect(resumed.value.balance).toBe("1000");
      expect(resumed.value.lastRound).toBeUndefined();
    }
  });

  it.each([
    ["broken total (fractional)", { total: "500001" }],
    ["broken total (non-numeric)", { total: "not-a-number" }],
    ["broken wager (zero)", { wager: "0" }],
    ["broken wager (non-numeric)", { wager: "not-a-number" }],
  ] as const)(
    "refuses a round with %s without changing balance or storage",
    async (_label, patch) => {
      const mem = makeMemory();
      const signal = new AbortController().signal;
      const mutableData: StandaloneData = structuredClone(baseData);
      const responder = createStandaloneResponder({
        data: mutableData,
        storage: mem.storage,
        randomBytes: (len) => new Uint8Array(len),
      });
      const sess = checkSession(
        await responder.post("/api/session", {}, signal),
      );
      expect(sess.ok).toBe(true);
      if (!sess.ok) return;

      mutableData.rounds[0] = {
        ...structuredClone(bigWinRound),
        ...patch,
      };
      const storageKey = `mechanaria:standalone:${mutableData.mathIdentity}`;
      const beforeStorage = mem.store.get(storageKey);

      const spinRaw = await responder.post(
        "/api/spin",
        {
          sessionId: sess.value.sessionId,
          requestId: "req-broken-total-wager",
          bet: "100",
        },
        signal,
      );
      expect(checkRoundAnswer(spinRaw).ok).toBe(false);
      expect(mem.store.get(storageKey)).toBe(beforeStorage);

      const resumed = checkSession(
        await responder.post(
          "/api/session",
          { sessionId: sess.value.sessionId },
          signal,
        ),
      );
      expect(resumed.ok).toBe(true);
      if (resumed.ok) {
        expect(resumed.value.balance).toBe("1000");
        expect(resumed.value.lastRound).toBeUndefined();
      }
    },
  );
});
