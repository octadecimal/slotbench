import { mustPass } from "mechanaria-engine-core/contract";
import {
  checkRoundAnswer,
  checkSessionStart,
  checkSpinRequest,
  checkStandaloneData,
  createWeightedSampler,
  moneySchema,
  toMinorUnits,
  type CheckPlan,
  type RandomBytesSource,
  type RecordedRound,
  type RoundAnswer,
  type Session,
  type StandaloneData,
} from "mechanaria-engine-core/wire";
import { z } from "zod";

export interface TabStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const tabStateSchema = z.strictObject({
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{22,128}$/),
  balance: moneySchema,
  lastRound: z.unknown().optional(),
});

interface SessionState {
  sessionId: string;
  balance: string;
  lastRound?: RoundAnswer;
  readonly answers: Map<string, RoundAnswer>;
}

function makeSessionId(): string {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Loads and validates `standalone.json` at the browser boundary. */
export async function loadStandaloneData(url: string): Promise<StandaloneData> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`standalone.json: The server says ${response.status}.`);
  }
  const raw: unknown = await response.json();
  return mustPass("The standalone game data", checkStandaloneData(raw));
}

export interface StandaloneResponderOptions {
  readonly data: StandaloneData;
  /** Tab storage (`sessionStorage` in browser). Checked strictly on every read. */
  readonly storage: () => TabStorage;
  readonly checkRoundName?: () => string | undefined;
  /** Consumes an optionally queued recorded round name (e.g. from a recorded-round button). */
  readonly takeChosenRound?: () => string | undefined;
  /** Optional custom random byte source for deterministic tests. */
  readonly randomBytes?: RandomBytesSource;
}

export interface StandaloneResponder {
  readonly get: (path: string, signal: AbortSignal) => Promise<Response>;
  readonly post: (
    path: string,
    message: object,
    signal: AbortSignal,
  ) => Promise<unknown>;
  readonly fetchCheckPlan: () => Promise<CheckPlan | undefined>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Answers `/api/game`, `/api/session`, `/api/spin`, and `/api/check/*` in-browser
 * using the server's exact wire messages, unbiased whole-number weighted draws, and
 * strictly validated tab-local play-money state.
 */
export function createStandaloneResponder({
  data,
  storage,
  checkRoundName,
  takeChosenRound,
  randomBytes,
}: StandaloneResponderOptions): StandaloneResponder {
  const sampler = createWeightedSampler(data.weights);
  const storageKey = `mechanaria:standalone:${data.mathIdentity}`;
  const allowedBets = new Set(data.rules.betLevels);

  const loadTabState = (): SessionState | undefined => {
    try {
      const raw = storage().getItem(storageKey);
      if (raw === null) return undefined;
      const parsed = tabStateSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return undefined;
      let validatedLast: RoundAnswer | undefined;
      if (parsed.data.lastRound !== undefined) {
        const checkedLast = checkRoundAnswer(parsed.data.lastRound);
        if (!checkedLast.ok) return undefined;
        validatedLast = checkedLast.value;
      }
      const answers = new Map<string, RoundAnswer>();
      if (validatedLast) answers.set(validatedLast.requestId, validatedLast);
      return {
        sessionId: parsed.data.sessionId,
        balance: parsed.data.balance,
        ...(validatedLast !== undefined && { lastRound: validatedLast }),
        answers,
      };
    } catch {
      // Outside input in tab storage was invalid or unreadable; start fresh.
      return undefined;
    }
  };

  const saveTabState = (state: SessionState) => {
    try {
      storage().setItem(
        storageKey,
        JSON.stringify({
          sessionId: state.sessionId,
          balance: state.balance,
          ...(state.lastRound !== undefined && { lastRound: state.lastRound }),
        }),
      );
    } catch {
      // Browser refused storage; keep playing in memory for this tab.
    }
  };

  let playerState: SessionState | undefined = loadTabState();
  let checkState: SessionState | undefined;

  const describe = (state: SessionState): Session => ({
    sessionId: state.sessionId,
    balance: state.balance,
    currency: data.currency,
    language: data.language,
    rules: data.rules,
    ...(state.lastRound !== undefined && { lastRound: state.lastRound }),
  });

  const handleSession = (message: object, isCheck: boolean): unknown => {
    const checked = checkSessionStart(message);
    if (!checked.ok) {
      return { error: "bad-request", message: "Invalid session start." };
    }
    const { sessionId } = checked.value;
    if (isCheck) {
      if (sessionId !== undefined) {
        if (checkState && checkState.sessionId === sessionId) {
          return describe(checkState);
        }
        return {
          error: "unknown-session",
          message: "There is no such session.",
        };
      }
      checkState = {
        sessionId: makeSessionId(),
        balance: data.startBalance,
        answers: new Map(),
      };
      return describe(checkState);
    }

    // Re-read tab storage in case it was cleared or corrupted outside memory.
    const stored = loadTabState();
    if (
      stored &&
      (!playerState || stored.sessionId === playerState.sessionId)
    ) {
      playerState = stored;
    }
    if (sessionId !== undefined) {
      if (playerState && playerState.sessionId === sessionId) {
        return describe(playerState);
      }
      return { error: "unknown-session", message: "There is no such session." };
    }
    playerState = {
      sessionId: makeSessionId(),
      balance: data.startBalance,
      answers: new Map(),
    };
    saveTabState(playerState);
    return describe(playerState);
  };

  const settleSpin = (
    state: SessionState,
    requestId: string,
    bet: string,
    pickRound: () => RecordedRound | undefined,
    persist: boolean,
  ): unknown => {
    const existing = state.answers.get(requestId);
    if (existing) {
      if (existing.bet !== bet) {
        return {
          error: "bad-request",
          message: "The request id was sent before, with another bet.",
        };
      }
      return existing;
    }
    const balanceBefore = BigInt(state.balance);
    const betAmount = BigInt(bet);
    if (balanceBefore < betAmount) {
      const refused: RoundAnswer = {
        outcome: "refused",
        requestId,
        bet,
        balance: state.balance,
      };
      state.lastRound = refused;
      state.answers.set(requestId, refused);
      if (persist) saveTabState(state);
      return refused;
    }
    const round = pickRound();
    if (!round) {
      const voided: RoundAnswer = {
        outcome: "voided",
        requestId,
        bet,
        balance: state.balance,
      };
      state.lastRound = voided;
      state.answers.set(requestId, voided);
      if (persist) saveTabState(state);
      return voided;
    }
    const winStr = toMinorUnits(round.total, bet, round.wager);
    if (winStr === undefined) {
      const voided: RoundAnswer = {
        outcome: "voided",
        requestId,
        bet,
        balance: state.balance,
      };
      state.lastRound = voided;
      state.answers.set(requestId, voided);
      if (persist) saveTabState(state);
      return voided;
    }
    const nextBalance = String(balanceBefore - betAmount + BigInt(winStr));
    const settled: RoundAnswer = {
      outcome: "settled",
      requestId,
      bet,
      balance: nextBalance,
      round,
    };
    state.balance = nextBalance;
    state.lastRound = settled;
    state.answers.set(requestId, settled);
    if (persist) saveTabState(state);
    return settled;
  };

  const handleSpin = (message: object, isCheck: boolean): unknown => {
    const checked = checkSpinRequest(message);
    if (!checked.ok) {
      return { error: "bad-request", message: "Invalid spin request." };
    }
    const { sessionId, requestId, bet } = checked.value;
    const state = isCheck ? checkState : playerState;
    if (!state || state.sessionId !== sessionId) {
      return { error: "unknown-session", message: "There is no such session." };
    }
    if (!allowedBets.has(bet)) {
      return {
        error: "bet-not-allowed",
        message: "The bet is not one of the levels.",
      };
    }
    if (isCheck) {
      const wanted = checkRoundName?.();
      const chosen =
        wanted !== undefined && data.recordedRounds
          ? data.recordedRounds[wanted]
          : undefined;
      if (!chosen) {
        return {
          error: "bad-request",
          message: `Unknown check round "${wanted ?? ""}".`,
        };
      }
      return settleSpin(state, requestId, bet, () => chosen, false);
    }

    const chosenName = takeChosenRound?.();
    const chosenRound =
      chosenName !== undefined && data.recordedRounds
        ? data.recordedRounds[chosenName]
        : undefined;
    return settleSpin(
      state,
      requestId,
      bet,
      () => chosenRound ?? data.rounds[sampler.pickIndex(randomBytes)],
      true,
    );
  };

  return {
    get(path, signal) {
      signal.throwIfAborted();
      if (path === "/api/game") {
        return Promise.resolve(jsonResponse({ fingerprint: data.fingerprint }));
      }
      if (path === "/api/check/plan") {
        if (!data.checkPlan) {
          return Promise.resolve(
            jsonResponse(
              { error: "bad-request", message: "No recorded check rounds." },
              404,
            ),
          );
        }
        return Promise.resolve(
          jsonResponse({
            fingerprint: data.fingerprint,
            check: data.checkPlan,
          }),
        );
      }
      return Promise.resolve(
        jsonResponse(
          { error: "bad-request", message: "Unknown endpoint." },
          404,
        ),
      );
    },
    post(path, message, signal) {
      signal.throwIfAborted();
      if (path === "/api/session") {
        return Promise.resolve(handleSession(message, false));
      }
      if (path === "/api/spin") {
        return Promise.resolve(handleSpin(message, false));
      }
      if (path === "/api/check/session") {
        return Promise.resolve(handleSession(message, true));
      }
      if (path === "/api/check/spin") {
        return Promise.resolve(handleSpin(message, true));
      }
      return Promise.resolve({
        error: "bad-request",
        message: "Unknown endpoint.",
      });
    },
    fetchCheckPlan() {
      return Promise.resolve(data.checkPlan);
    },
  };
}
