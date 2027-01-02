import {
  createRunning,
  type Checked,
  type RunningSystem,
} from "mechanaria-engine-core/contract";
import type { Clock } from "mechanaria-engine-core/systems/clock";
import {
  network,
  type Network,
} from "mechanaria-engine-core/systems/frontend/network";
import type { Engine } from "mechanaria-engine-core/walk";
import {
  checkGameFingerprint,
  checkRoundAnswerWith,
  checkSessionWith,
  checkWireError,
  type RoundAnswer,
  type RoundValidator,
  type Session,
  type WireError,
} from "mechanaria-engine-core/wire";
import { createMemory, type Asked, type Memory } from "./memory.ts";

/** Sends a message, and gives the JSON that comes back. Rejects when none does. */
export type Post = (
  path: string,
  message: object,
  signal: AbortSignal,
) => Promise<unknown>;

export interface NetworkOptions {
  readonly clock: Clock;
  /** Where the session's id is kept. Called each time, as a browser may refuse it. */
  readonly storage: () => Memory;
  /** Hears of what should not happen. The game goes on. Never holds the session's id. */
  readonly report: (failure: unknown) => void;
  readonly game?: {
    readonly fingerprint: string;
    readonly mathIdentity: string;
    readonly base: string;
    readonly failed: (failure: Error) => void;
  };
  /**
   * When set, uses the check-only endpoints (`/api/check/session` and `/api/check/spin`)
   * so a check run can never place a bet on a server without `--check`.
   */
  readonly check?: {
    readonly roundName?: () => string | undefined;
    readonly unsupported?: (failure: Error) => void;
  };
  /** Loaded lazily for games whose facts declare `grid-transformed`. */
  readonly validateRound?: RoundValidator;
  /** For tests. */
  readonly post?: Post;
  readonly get?: (path: string, signal: AbortSignal) => Promise<Response>;
}

export interface PageNetwork extends RunningSystem<Network> {
  /** Starts or resumes the session. From then on the engine hears what the server says. */
  readonly start: (
    engine: Pick<Engine, "start" | "wait" | "rest" | "present" | "resumeAt">,
  ) => void;
  /** From then on it asks, writes and says nothing more, whatever was under way. */
  readonly stop: () => void;
}

/** How long to wait before asking again, each time. The last goes on for good. */
const pauses = [250, 500, 1000, 2000, 4000] as const;
/** After this the server is asked again. The same request is safe to repeat. */
const patience = 5_000;

const postJson = async (
  at: string,
  message: object,
  signal: AbortSignal,
  fingerprint?: string,
  extraHeaders?: Readonly<Record<string, string>>,
): Promise<{ readonly status: number; readonly json: unknown }> => {
  const response = await fetch(at, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(fingerprint && { "x-mechanaria-game": fingerprint }),
      ...extraHeaders,
    },
    body: JSON.stringify(message),
    signal,
  });
  return { status: response.status, json: await response.json() };
};

class GameConnectionError extends Error {}
class CheckUnsupportedError extends GameConnectionError {}
class PermanentInvalidAnswer {
  readonly error: Error;
  constructor(error: Error) {
    this.error = error;
  }
}

function matchesSpinRequest(
  json: unknown,
  message: object | undefined,
): boolean {
  if (
    !message ||
    !("requestId" in message) ||
    !("bet" in message) ||
    json === null ||
    typeof json !== "object"
  ) {
    return false;
  }
  const asked = message as {
    readonly requestId: unknown;
    readonly bet: unknown;
  };
  return (
    Reflect.get(json, "requestId") === asked.requestId &&
    Reflect.get(json, "bet") === asked.bet
  );
}

const differentGame = () =>
  new GameConnectionError(
    "The page and server have different games. Open the same game's folder on both.",
  );

/** Checks the answer to one spin. One for another spin is of no use. */
const checkAnswerTo =
  (asked: Asked, validateRound?: RoundValidator) =>
  (json: unknown): Checked<RoundAnswer> => {
    if (json !== null && typeof json === "object") {
      const mismatch = (["requestId", "bet"] as const)
        .filter((at) => {
          const got: unknown = Reflect.get(json, at);
          return typeof got === "string" && got !== asked[at];
        })
        .map((at) => ({
          rule: "schema" as const,
          at,
          message: "It is not what was asked.",
        }));
      if (mismatch.length > 0) return { ok: false, problems: mismatch };
    }
    return checkRoundAnswerWith(json, validateRound);
  };

const isPending = ({ lastRound }: Session) => lastRound?.outcome === "pending";

/** Talks to the server of the page, which decides every round and holds the balance. */
export function createNetwork({
  clock,
  storage,
  report,
  game,
  check,
  validateRound,
  post,
  get,
}: NetworkOptions): PageNetwork {
  const checkSession = (json: unknown) => checkSessionWith(json, validateRound);
  const sessionPath = check ? "/api/check/session" : "/api/session";
  const spinPath = check ? "/api/check/spin" : "/api/spin";
  const memory = createMemory(storage, report, game?.mathIdentity);
  const over = new AbortController();
  const address = (path: string) =>
    game ? new URL(`.${path}`, game.base).href : path;
  let engine: Parameters<PageNetwork["start"]>[0] | undefined;
  let announce: (
    event: string,
    data?: Readonly<Record<string, string>>,
  ) => void = () => {};

  let cancelLook: (() => void) | undefined;

  const pause = (tries: number, signal = over.signal) =>
    new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const end = () => {
        callOff();
        reject(new Error("The network was stopped."));
      };
      const callOff = clock.after(pauses[tries] ?? pauses[4], () => {
        signal.removeEventListener("abort", end);
        resolve();
      });
      signal.addEventListener("abort", end, { once: true });
    });

  /** Asks once. Without an answer that can be used, it is `lost` (or permanent invalid). */
  const askOnce = async <Answer>(
    path: string,
    message: object | undefined,
    checkAnswer: (json: unknown) => Checked<Answer>,
    baseSignal = over.signal,
  ): Promise<
    | Answer
    | WireError["error"]
    | PermanentInvalidAnswer
    | "lost"
    | "old-server"
    | "check-unsupported"
  > => {
    const late = new AbortController();
    const callOff = clock.after(patience, () => late.abort());
    let json: unknown;
    try {
      const signal = AbortSignal.any([baseSignal, late.signal]);
      if (message === undefined) {
        const response = await (get
          ? get(path, signal)
          : fetch(address(path), { signal }));
        if (response.status === 404) return "old-server";
        if (!response.ok) return "lost";
        json = await response.json();
      } else {
        if (post) {
          json = await post(path, message, signal);
        } else {
          const roundName =
            check && path === spinPath ? check.roundName?.() : undefined;
          const res = await postJson(
            address(path),
            message,
            signal,
            game?.fingerprint,
            roundName !== undefined
              ? { "x-mechanaria-check-round": roundName }
              : undefined,
          );
          if (check && res.status === 404) {
            // A restarted `--check` server with a fresh data folder returns 404
            // `unknown-session`; a normal server without `--check` returns 404 `bad-request`.
            const err = checkWireError(res.json);
            if (!err.ok || err.value.error !== "unknown-session") {
              return "check-unsupported";
            }
          }
          json = res.json;
        }
      }
    } catch {
      return "lost";
    } finally {
      callOff();
    }
    const refused = checkWireError(json);
    if (refused.ok) return refused.value.error;
    const checked = checkAnswer(json);
    if (checked.ok) return checked.value;
    if (baseSignal.aborted) return "lost";
    // Only the places, because what is there may be the session's id.
    const places = checked.problems.map(({ at }) => at || "the top").join(", ");
    const failure = new Error(
      `The answer from ${path} is not valid, at ${places}.`,
    );
    report(failure);
    const isSpin = message !== undefined && "requestId" in message;
    const permanent = isSpin
      ? matchesSpinRequest(json, message)
      : !checked.problems.some((problem) => problem.at === "sessionId") &&
        checked.problems.some(
          (problem) =>
            typeof problem.rule === "number" ||
            problem.at === "lastRound" ||
            problem.at.startsWith("lastRound/"),
        );
    if (permanent) {
      return new PermanentInvalidAnswer(failure);
    }
    return "lost";
  };

  /** What the player was told of, until there is an answer. */
  let trouble: "disconnected" | "delayed" | undefined;

  /**
   * Asks until the server says something that asking again cannot change. That may be
   * one of the errors.
   */
  const ask = async <Answer extends object>(
    path: string,
    message: object | undefined,
    checkAnswer: (json: unknown) => Checked<Answer>,
    again: (answer: Answer | WireError["error"]) => boolean,
    /** Hears when the player is told that the connection is lost. */
    away?: () => void,
  ): Promise<Answer | WireError["error"]> => {
    for (let tries = 0; ; tries += 1) {
      const answer = await askOnce(path, message, checkAnswer);
      over.signal.throwIfAborted();
      if (answer instanceof PermanentInvalidAnswer) {
        throw new GameConnectionError(answer.error.message);
      }
      if (answer === "check-unsupported") {
        throw new CheckUnsupportedError(
          "This server does not hand out recorded rounds (start with --check). No bets were placed.",
        );
      }
      if (answer === "old-server")
        throw new GameConnectionError("The server is too old for this page.");
      if (answer === "different-game") throw differentGame();
      const isAway = answer === "lost" || answer === "unavailable";
      if (!isAway && !again(answer)) {
        if (trouble) announce("reconnected");
        trouble = undefined;
        // What hears of it may have stopped the network.
        over.signal.throwIfAborted();
        return answer;
      }
      // One that goes well at the second try is not worth a word.
      const isOpen = typeof answer === "object" || answer === "round-open";
      const found = isOpen ? "delayed" : "disconnected";
      if (tries > 0 && trouble !== found) {
        trouble = found;
        announce(found);
        if (found === "disconnected") away?.();
      }
      await pause(tries);
    }
  };

  /**
   * Resumes the session that is kept, or starts one when the server knows none. Asks
   * again while the answer is not good enough.
   */
  const openSession = async (
    again: (session: Session) => boolean = () => false,
  ): Promise<Session> => {
    const path = sessionPath;
    const { sessionId } = memory.read();
    if (sessionId !== undefined) {
      const resumed = await ask(
        path,
        { sessionId },
        checkSession,
        (answer) => typeof answer === "object" && again(answer),
      );
      if (typeof resumed === "object") return resumed;
      memory.write({});
    }
    const isError = (answer: unknown) => typeof answer === "string";
    const made = await ask(path, {}, checkSession, isError);
    if (typeof made === "string") throw new Error("No session was started.");
    memory.write({ sessionId: made.sessionId });
    return made;
  };

  const tellEnd = ({ outcome }: RoundAnswer) => {
    if (outcome === "refused" || outcome === "voided") announce(outcome);
  };

  const showSession = (session: Session, tellAskedEnd: boolean) => {
    engine?.start(session);
    const { lastRound } = session;
    if (!lastRound) return;
    engine?.resumeAt(lastRound);
    announce("resumed", { bet: lastRound.bet });
    if (tellAskedEnd) tellEnd(lastRound);
  };

  const failConnection = (error: GameConnectionError) => {
    over.abort();
    if (error instanceof CheckUnsupportedError && check?.unsupported) {
      check.unsupported(error);
    } else {
      game?.failed(error);
    }
  };

  /**
   * Quietly looks for a kept spin that had not landed when the page opened. The player
   * can play meanwhile, so it touches nothing until the round is closed, and leaves the
   * chosen bet alone. A new spin ends it.
   */
  const lookForAsked = async (sessionId: string, asked: Asked) => {
    const look = new AbortController();
    cancelLook = () => look.abort();
    const signal = AbortSignal.any([over.signal, look.signal]);
    try {
      let isOpen = false;
      // A round that the server has opened will close, so that one is waited for.
      for (let tries = 1; isOpen || tries < pauses.length;) {
        await pause(tries, signal);
        signal.throwIfAborted();
        const answer = await askOnce(
          sessionPath,
          { sessionId },
          checkSession,
          signal,
        );
        signal.throwIfAborted();
        if (answer instanceof PermanentInvalidAnswer) {
          memory.write({ sessionId });
          failConnection(new GameConnectionError(answer.error.message));
          return;
        }
        // This page cannot use this server. Another one may still find the spin.
        if (
          answer === "check-unsupported" ||
          answer === "old-server" ||
          answer === "different-game"
        )
          return;
        if (answer === "unknown-session" || answer === "bad-request") break;
        if (typeof answer === "object" && answer.sessionId !== sessionId) break;
        if (
          typeof answer !== "object" ||
          answer.lastRound?.requestId !== asked.requestId
        ) {
          // A copy of this tab has played on.
          if (isOpen && typeof answer === "object") break;
          tries += 1;
          continue;
        }
        if (isPending(answer)) {
          isOpen = true;
          continue;
        }
        memory.write({ sessionId });
        engine?.start(answer);
        // What hears of it may have asked for the next round.
        signal.throwIfAborted();
        engine?.resumeAt(answer.lastRound);
        signal.throwIfAborted();
        tellEnd(answer.lastRound);
        return;
      }
      memory.write({ sessionId });
    } catch (failure) {
      if (!signal.aborted) report(failure);
    }
  };

  /** Gets a session and shows how its last round ended. Gives what is to be done then. */
  const begin = async (): Promise<() => void> => {
    if (game) {
      const serverGame = await ask(
        "/api/game",
        undefined,
        checkGameFingerprint,
        () => false,
      );
      if (
        typeof serverGame !== "object" ||
        serverGame.fingerprint !== game.fingerprint
      )
        throw differentGame();
    }
    const { sessionId, asked } = memory.read();
    let session = await openSession();
    const isAsked = () =>
      asked !== undefined && session.lastRound?.requestId === asked.requestId;
    if (asked && session.sessionId === sessionId && !isAsked()) {
      // The page may have been loaded again while its spin was still on the way.
      await pause(0);
      session = await openSession();
    }
    if (isPending(session)) {
      engine?.start(session);
      if (session.lastRound) engine?.resumeAt(session.lastRound);
      await pause(0);
      session = await openSession(isPending);
    }
    const stillLooking =
      asked !== undefined && session.sessionId === sessionId && !isAsked();
    // A spin that the session does not have may still be on its way.
    memory.write(
      stillLooking
        ? { sessionId: session.sessionId, asked }
        : { sessionId: session.sessionId },
    );
    return () => {
      if (stillLooking) void lookForAsked(session.sessionId, asked);
      showSession(session, isAsked());
    };
  };

  /**
   * Asks for a round until it is closed. The same id gives the same round, however often
   * it is asked for, so nothing is ever played twice. Gives what is to be done then.
   */
  const spin = async (sessionId: string, asked: Asked): Promise<() => void> => {
    memory.write({ sessionId, asked });
    let answer: RoundAnswer | WireError["error"];
    try {
      answer = await ask(
        spinPath,
        { sessionId, ...asked },
        checkAnswerTo(asked, validateRound),
        // Another round is open, such as one from a copy of this tab. It will close.
        (one) =>
          one === "round-open" ||
          (typeof one === "object" && one.outcome === "pending"),
        // The reels are not left rolling for as long as the server is away.
        () => engine?.rest(),
      );
    } catch (error) {
      if (error instanceof GameConnectionError) {
        memory.write({ sessionId });
        engine?.rest();
      }
      throw error;
    }
    memory.write({ sessionId });
    // If a `--check` server restarted with an empty journal, re-open a check session and
    // re-send the exact requested round name instead of dropping the spin.
    if (check && answer === "unknown-session") {
      memory.write({});
      const reopened = await openSession();
      return spin(reopened.sessionId, asked);
    }
    // It was never opened, because the session or its rules are not what they were.
    if (typeof answer === "string") return begin();
    return () => {
      engine?.present(answer);
      tellEnd(answer);
    };
  };

  let asking: Promise<void> | undefined;
  /** One thing at a time. The next may come as soon as the engine hears of this one. */
  const ifFree = (work: () => Promise<() => void>) =>
    (asking ??= (async () => {
      let finish: () => void;
      try {
        finish = await work();
      } catch (error) {
        if (!(error instanceof GameConnectionError)) throw error;
        failConnection(error);
        return;
      } finally {
        asking = undefined;
      }
      finish();
    })());

  const running = createRunning(network.descriptor, (tell) => {
    announce = (event, data) => {
      if (!over.signal.aborted) tell(event, data);
    };
    return {
      triggers: {
        requestRound: ({ bet }) =>
          ifFree(async () => {
            over.signal.throwIfAborted();
            cancelLook?.();
            const { sessionId } = memory.read();
            if (sessionId === undefined) {
              throw new Error("There is no session.");
            }
            const requestId = crypto.randomUUID();
            // At once, so that a second press finds the engine waiting.
            engine?.wait();
            return spin(sessionId, { requestId, bet: bet as string });
          }),
      },
    };
  });

  return {
    contract: network,
    system: {},
    running,
    start(given) {
      engine = given;
      ifFree(begin).catch((failure: unknown) => {
        if (!over.signal.aborted) report(failure);
      });
    },
    stop() {
      engine = undefined;
      over.abort();
      // A trigger that is under way then neither finishes nor fails.
      running.snap();
    },
  };
}
