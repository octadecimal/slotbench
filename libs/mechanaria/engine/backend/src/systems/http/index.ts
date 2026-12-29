import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import {
  mustPass,
  type Checked,
  type Json,
} from "mechanaria-engine-core/contract";
import type { PlayerRequest } from "mechanaria-engine-core/systems/backend/http";
import {
  checkGameFingerprint,
  checkRoundAnswer,
  checkSession,
  checkSessionStart,
  checkSpinRequest,
  checkWireError,
  type CheckPlan,
  type WireError,
} from "mechanaria-engine-core/wire";

/** A session start and a spin are a few hundred bytes. */
const bodyLimit = 4096;
/** How long an answer may take to leave, once every connection is to end. */
const sendWaitMs = 500;

export interface CheckRequestMeta {
  /** Requested recorded round name from `x-mechanaria-check-round` (required on `/api/check/spin`). */
  readonly roundName?: string;
}

export interface PlayerServerParts {
  readonly host: string;
  /** 0 takes any free one. */
  readonly port: number;
  readonly fingerprint?: string;
  readonly check?: CheckPlan;
  /**
   * Answers with a message of the wire contract. A rejection means `unavailable`. The
   * signal says that the client went away before it had the answer.
   */
  readonly answer: (asked: PlayerRequest, gone: AbortSignal) => Promise<Json>;
  /** Answers `/api/check/session` and `/api/check/spin` only when `check` is enabled. */
  readonly answerCheck?: (
    asked: PlayerRequest,
    gone: AbortSignal,
    meta: CheckRequestMeta,
  ) => Promise<Json>;
  /** Hears why a request was answered with `unavailable`. */
  readonly report: (failure: unknown) => void;
}

export interface PlayerServer {
  readonly url: string;
  /**
   * Takes no new connections, and lets go of those without a request. Resolves once the
   * others are done, which is up to their clients until `cutOff`.
   */
  close(): Promise<void>;
  /** Lets go of every connection. An answer that is there already is still sent. */
  cutOff(): Promise<void>;
}

/** Why a request has another answer than the one it asked for. */
class Refusal extends Error {
  readonly status: number;
  readonly code: WireError["error"];
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    status: number,
    code: WireError["error"],
    message: string,
    headers: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}
const badRequest = (status: number, message: string, headers = {}) =>
  new Refusal(status, "bad-request", message, headers);

const statusOf: Record<WireError["error"], number> = {
  "bad-request": 400,
  "unknown-session": 404,
  "round-open": 409,
  "different-game": 409,
  "bet-not-allowed": 422,
  unavailable: 503,
};

/** Each path, with how its request is read and its answer checked. */
const paths: Readonly<
  Record<
    string,
    {
      readonly read: (json: unknown) => PlayerRequest;
      readonly check: (json: unknown) => Checked<unknown>;
    }
  >
> = {
  "/api/session": {
    read: (json) => ({
      for: "session",
      message: mustFit(checkSessionStart(json)),
    }),
    check: checkSession,
  },
  "/api/spin": {
    read(json) {
      const message = mustFit(checkSpinRequest(json));
      // The request id is stored, and the session's id must never be.
      if (message.requestId.includes(message.sessionId)) {
        throw badRequest(400, "A request id cannot hold the session's id.");
      }
      return { for: "spin", message };
    },
    check: checkRoundAnswer,
  },
};

const checkPaths: Readonly<
  Record<
    string,
    {
      readonly read: (json: unknown) => PlayerRequest;
      readonly check: (json: unknown) => Checked<unknown>;
    }
  >
> = {
  "/api/check/session": paths["/api/session"]!,
  "/api/check/spin": paths["/api/spin"]!,
};

/** Says where a message is wrong, and never repeats what it holds. */
function mustFit<Value>(checked: Checked<Value>): Value {
  if (checked.ok) return checked.value;
  const places = checked.problems.map(({ at }) => at || "the message");
  throw badRequest(400, `This does not fit: ${places.join(", ")}.`);
}

/**
 * Serves the player's requests. Another site's page cannot use it: a browser asks first
 * whether it may send JSON across sites, and nothing here says yes.
 */
export async function servePlayers({
  host,
  port,
  fingerprint,
  check,
  answer,
  answerCheck,
  report,
}: PlayerServerParts): Promise<PlayerServer> {
  const game =
    fingerprint === undefined
      ? undefined
      : mustPass(
          "The game fingerprint",
          checkGameFingerprint({
            fingerprint,
            ...(check !== undefined && { check }),
          }),
        );
  const gameBody: Json | undefined =
    game === undefined
      ? undefined
      : game.check !== undefined
        ? { fingerprint: game.fingerprint, check: game.check }
        : { fingerprint: game.fingerprint };
  const checkPlanBody: Json | undefined =
    check === undefined
      ? undefined
      : fingerprint !== undefined
        ? { fingerprint, check }
        : { check };
  const handle = async (request: IncomingMessage, gone: AbortSignal) => {
    const address = (request.url ?? "").split("?", 1)[0] ?? "";
    if (address === "/api/game" && gameBody) {
      if (request.method !== "GET")
        throw badRequest(405, "Send this with GET.", { allow: "GET" });
      return { status: 200, body: gameBody };
    }
    if (address === "/api/check/plan" && checkPlanBody) {
      if (request.method !== "GET")
        throw badRequest(405, "Send this with GET.", { allow: "GET" });
      return { status: 200, body: checkPlanBody };
    }
    const isCheckPath =
      check !== undefined &&
      answerCheck !== undefined &&
      Object.hasOwn(checkPaths, address);
    const path = isCheckPath
      ? checkPaths[address]
      : check === undefined && Object.hasOwn(paths, address)
        ? paths[address]
        : undefined;
    if (!path) throw badRequest(404, "There is nothing at this path.");
    if (request.method !== "POST") {
      throw badRequest(405, "Send this with POST.", { allow: "POST" });
    }
    const pageGame = request.headers["x-mechanaria-game"];
    if (game && pageGame !== undefined && pageGame !== game.fingerprint) {
      throw new Refusal(
        409,
        "different-game",
        "The page and server have different games.",
      );
    }
    const [type] = (request.headers["content-type"] ?? "").split(";", 1);
    if (type?.trim().toLowerCase() !== "application/json") {
      throw badRequest(415, "Send this as application/json.");
    }
    const asked = path.read(await readJson(request));

    let body: Json;
    if (isCheckPath) {
      const rawRound = request.headers["x-mechanaria-check-round"];
      const roundName =
        typeof rawRound === "string" && rawRound.trim().length > 0
          ? rawRound.trim()
          : undefined;
      if (asked.for === "spin" && roundName === undefined) {
        throw badRequest(
          400,
          "Check spin requires an x-mechanaria-check-round header.",
        );
      }
      body = await answerCheck(asked, gone, {
        ...(roundName !== undefined && { roundName }),
      });
    } else {
      body = await answer(asked, gone);
    }
    const refused = checkWireError(body);
    if (refused.ok) return { status: statusOf[refused.value.error], body };
    const checked = path.check(body);
    if (checked.ok) return { status: 200, body };
    const [first] = checked.problems;
    throw new Error(
      `The answer does not fit its schema at ${first?.at}: ${first?.message}`,
    );
  };

  let closing = false;
  /** The connections that have asked for nothing yet. Node does not count them as idle. */
  const silent = new Set<Socket>();
  /** Requests whose message has arrived, until their answers are on their way. */
  const answering = new Set<Promise<unknown>>();
  const send = (
    response: ServerResponse,
    status: number,
    body: Json,
    headers: Readonly<Record<string, string>> = {},
  ) => {
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      // A connection that is kept for more would hold up the close.
      ...(closing && { connection: "close" }),
      ...headers,
    });
    response.end(JSON.stringify(body));
  };

  const server = createServer(
    { requestTimeout: 10_000, headersTimeout: 10_000 },
    (request, response) => {
      silent.delete(request.socket);
      const gone = new AbortController();
      const sent = new Promise<void>((resolve) => {
        response.once("finish", resolve);
        response.once("close", () => {
          if (!response.writableFinished) gone.abort();
          resolve();
        });
      });
      request.once("end", () => {
        answering.add(sent);
        void sent.then(() => answering.delete(sent));
      });
      handle(request, gone.signal).then(
        ({ status, body }) => send(response, status, body),
        (failure: unknown) => {
          if (!(failure instanceof Refusal)) report(failure);
          const { status, code, message, headers } =
            failure instanceof Refusal
              ? failure
              : new Refusal(503, "unavailable", "Try again later.");
          send(response, status, { error: code, message }, headers);
        },
      );
    },
  );
  server.on("connection", (socket) => {
    silent.add(socket);
    socket.once("close", () => silent.delete(socket));
  });
  server.listen(port, host);
  await once(server, "listening");
  const { address, family, port: taken } = server.address() as AddressInfo;
  return {
    url: `http://${family === "IPv6" ? `[${address}]` : address}:${taken}`,
    close: () =>
      new Promise((resolve, reject) => {
        closing = true;
        for (const socket of silent)
          if (socket.bytesRead === 0) socket.destroy();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
    async cutOff() {
      await Promise.race([Promise.all(answering), wait(sendWaitMs)]);
      server.closeAllConnections();
    },
  };
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    // Breaking off closes the connection, so the rest would never be read.
    for await (const part of request.iterator({ destroyOnReturn: false })) {
      const bytes = part as Uint8Array;
      size += bytes.length;
      if (size > bodyLimit) {
        throw badRequest(413, `A message has at most ${bodyLimit} bytes.`, {
          connection: "close",
        });
      }
      parts.push(bytes);
    }
  } catch (cause) {
    if (cause instanceof Refusal) throw cause;
    throw badRequest(400, "The message was cut off.");
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
  } catch {
    throw badRequest(400, "This is not JSON.");
  }
}
