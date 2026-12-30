import { readFileSync } from "node:fs";
import {
  checkRoundAnswer,
  checkSession,
  recordedRoundSchema,
  type StandaloneData,
} from "mechanaria-engine-core/wire";
import { describe, expect, it } from "vitest";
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
});
