import { request as sendRaw } from "node:http";
import { connect } from "node:net";
import type { Json } from "mechanaria-engine-core/contract";
import type { PlayerRequest } from "mechanaria-engine-core/systems/backend/http";

import { afterEach, describe, expect, it } from "vitest";
import { servePlayers, type PlayerServer } from "./index.ts";

const sessionId = "a".repeat(32);
const requestId = "request-1";
const refused = { outcome: "refused", requestId, bet: "100", balance: "50" };
const fingerprint = "a".repeat(64);

let server: PlayerServer | undefined;
let asked: PlayerRequest[] = [];
let failures: unknown[] = [];
afterEach(async () => {
  await server?.close();
  server = undefined;
  asked = [];
  failures = [];
});

let gone: AbortSignal | undefined;
async function start(
  answer: () => Json | Promise<Json> = () => refused,
  game?: string,
) {
  server = await servePlayers({
    host: "127.0.0.1",
    port: 0,
    ...(game && { fingerprint: game }),
    answer: async (request, signal) => {
      asked.push(request);
      gone = signal;
      return answer();
    },
    report: (failure) => failures.push(failure),
  });
  return server.url;
}

it("gives the fingerprint before any player request and rejects a stale page", async () => {
  const url = await start(() => refused, fingerprint);
  const game = await fetch(`${url}/api/game`);
  expect(game.status).toBe(200);
  expect(await game.json()).toEqual({ fingerprint });
  const session = await fetch(`${url}/api/session`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-mechanaria-game": "b".repeat(64),
    },
    body: "{}",
  });
  expect(session.status).toBe(409);
  expect(await session.json()).toMatchObject({ error: "different-game" });
  expect(asked).toEqual([]);
});
const post = (url: string, body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const spin = { sessionId, requestId, bet: "100" };

it("hands over a request that fits, and sends its answer", async () => {
  const url = await start();
  const response = await post(`${url}/api/spin`, spin);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(refused);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(asked).toEqual([{ for: "spin", message: spin }]);
});

describe("refuses, before anyone is asked,", () => {
  const cases: [string, number, string, RequestInit][] = [
    ["an unknown path", 404, "/api/other", { method: "POST" }],
    ["an unknown method", 405, "/api/spin", { method: "GET" }],
    [
      "a form, which another site's page could send",
      415,
      "/api/spin",
      { method: "POST", body: new URLSearchParams({ a: "b" }) },
    ],
    [
      "a question from another site",
      405,
      "/api/spin",
      { method: "OPTIONS", headers: { origin: "https://other.example" } },
    ],
  ];
  it.each(cases)("%s", async (_name, status, path, init) => {
    const response = await fetch(`${await start()}${path}`, init);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: "bad-request" });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(asked).toEqual([]);
  });

  it.each([
    ["what is not JSON", "{", 400],
    ["a message without its bet", { sessionId, requestId }, 400],
    ["a message with more in it", { ...spin, win: "1" }, 400],
    ["a bet that is a number", { ...spin, bet: 100 }, 400],
    [
      "a request id that is the session's",
      { ...spin, requestId: sessionId },
      400,
    ],
    ["one that holds it", { ...spin, requestId: `x-${sessionId}` }, 400],
    ["a message that is too long", { ...spin, bet: "1".repeat(5000) }, 413],
  ])("%s", async (_name, body, status) => {
    const response = await post(`${await start()}/api/spin`, body);
    expect(response.status).toBe(status);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ error: "bad-request" });
    // Not even to the one who sent it, because an error may end up in a log.
    expect(text).not.toContain(sessionId);
    expect([asked, failures]).toEqual([[], []]);
  });

  it("a long message whose length was not announced", async () => {
    const url = await start();
    const status = await new Promise((resolve, reject) => {
      const request = sendRaw(
        `${url}/api/spin`,
        { method: "POST", headers: { "content-type": "application/json" } },
        ({ statusCode }) => resolve(statusCode),
      );
      request.on("error", reject);
      for (let part = 0; part < 6; part += 1) request.write(" ".repeat(1000));
      request.end();
    });
    expect(status).toBe(413);
  });
});

it.each([
  ["bad-request", 400],
  ["unknown-session", 404],
  ["round-open", 409],
  ["bet-not-allowed", 422],
  ["unavailable", 503],
])("sends %s with the status %i", async (error, status) => {
  const url = await start(() => ({ error, message: "Why." }));
  expect((await post(`${url}/api/spin`, spin)).status).toBe(status);
});

it("does not send an answer that does not fit, or say what went wrong", async () => {
  // A round answer, where a session was asked for.
  const url = await start();
  const response = await post(`${url}/api/session`, {});
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    error: "unavailable",
    message: "Try again later.",
  });
  expect(String(failures[0])).toContain("does not fit its schema");
});

it("closes once the running requests have their answers", async () => {
  let finish = () => {};
  const url = await start(
    () => new Promise((resolve) => (finish = () => resolve(refused))),
  );
  const response = post(`${url}/api/spin`, spin);
  while (asked.length === 0) await new Promise((next) => setTimeout(next, 5));
  let closed = false;
  const closing = server?.close().then(() => (closed = true));
  server = undefined;
  await new Promise((next) => setTimeout(next, 30));
  expect(closed).toBe(false);
  const from = performance.now();
  finish();
  expect((await response).status).toBe(200);
  await closing;
  // It does not wait for the connection, which the client would keep.
  expect(performance.now() - from).toBeLessThan(2000);
  await expect(post(`${url}/api/spin`, spin)).rejects.toThrow();
});

it("says when a client goes away before its answer, and only then", async () => {
  const url = await start();
  await (await post(`${url}/api/spin`, spin)).json();
  await new Promise((next) => setTimeout(next, 30));
  expect(gone?.aborted).toBe(false);
  await server?.close();

  let finish = () => {};
  const next = await start(
    () => new Promise((resolve) => (finish = () => resolve(refused))),
  );
  const client = new AbortController();
  const answer = fetch(`${next}/api/spin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(spin),
    signal: client.signal,
  });
  while (asked.length < 2) await new Promise((next) => setTimeout(next, 5));
  client.abort();
  await expect(answer).rejects.toThrow("abort");
  while (!gone?.aborted) await new Promise((next) => setTimeout(next, 5));
  finish();
});

describe("a close", () => {
  const opened = async (url: string, sent: string) => {
    const socket = connect(Number(new URL(url).port), "127.0.0.1");
    const closed = new Promise((resolve) => socket.once("close", resolve));
    socket.on("error", () => {});
    await new Promise((resolve) => socket.once("connect", resolve));
    if (sent) await new Promise((resolve) => socket.write(sent, resolve));
    await new Promise((next) => setTimeout(next, 50));
    // In an object, because an async function would wait for the promise itself.
    return { closed };
  };

  it("lets go at once of a connection that has sent nothing", async () => {
    const { closed } = await opened(await start(), "");
    await server?.close();
    server = undefined;
    await closed;
  });

  it("cuts off a message that never ends, and still sends what is answered", async () => {
    let finish = () => {};
    const url = await start(
      () => new Promise((resolve) => (finish = () => resolve(refused))),
    );
    const { closed } = await opened(
      url,
      "POST /api/spin HTTP/1.1\r\nhost: x\r\n",
    );
    const response = post(`${url}/api/spin`, spin);
    while (asked.length === 0) await new Promise((next) => setTimeout(next, 5));
    const closing = server?.close();
    finish();
    await server?.cutOff();
    server = undefined;
    expect(await (await response).json()).toEqual(refused);
    await Promise.all([closed, closing]);
  });
});
