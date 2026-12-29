import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStandInRandom } from "mechanaria-engine-core/systems/backend/random/stand-in";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInWallet } from "mechanaria-wallet-backend/stand-in";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkBooks } from "./check-books.ts";
import {
  archive,
  game,
  newSession,
  picking,
  recordsIn,
  rounds,
  send,
} from "./server.test-support.ts";
import {
  startServer,
  type RunningServer,
  type ServerOptions,
} from "./start.ts";

let data = "";
let lines: string[] = [];
const running = new Set<RunningServer>();
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "mechanaria-server-"));
  lines = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...running].map((server) => server.stop()));
  running.clear();
  rmSync(data, { recursive: true });
});

async function start(options: Partial<ServerOptions> = {}) {
  const server = await startServer({
    game,
    math: archive,
    data,
    port: 0,
    log: (line) => lines.push(line),
    ...options,
  });
  running.add(server);
  return server;
}
const journal = () => join(data, "journal.ndjson");
const spin = (url: string, sessionId: string, requestId: string, bet = "200") =>
  send(url, "spin", { sessionId, requestId, bet });
const until = (holds: () => boolean) => vi.waitUntil(holds, { interval: 5 });
const steps = () =>
  recordsIn(journal())
    .filter(({ module }) => module === "round-store")
    .map(({ step }) => step);

// Every record is flushed to the disk, which takes its time on a busy machine.
const limit = { timeout: 30_000 };

it(
  "plays two sessions beside each other, and has the same after a restart",
  limit,
  async () => {
    const server = await start({ random: createStandInRandom(7) });
    const { url } = server;
    const ids = [await newSession(url), await newSession(url)];
    const play = async (id: string, bet: string) => {
      for (let round = 0; round < 8; round += 1) {
        const { status, body } = await spin(url, id, `request-${round}`, bet);
        expect([status, body["outcome"]]).toEqual([200, "settled"]);
      }
      return send(url, "session", { sessionId: id });
    };
    const [one, two] = await Promise.all([
      play(ids[0] ?? "", "100"),
      play(ids[1] ?? "", "500"),
    ]);
    await server.stop();

    const { rounds, balances } = checkBooks(recordsIn(journal()));
    expect(rounds).toBe(16);
    expect([...balances.values()]).toEqual([
      one.body["balance"],
      two.body["balance"],
    ]);
    const again = await start();
    expect(
      await send(again.url, "session", { sessionId: ids[0] ?? "" }),
    ).toEqual(one);
    expect(lines).toContain(
      "The money in the journal adds up. Sessions: 2. Rounds: 16.",
    );
    // The players alone know the ids of their sessions.
    const kept = readFileSync(journal(), "utf8") + lines.join("\n");
    for (const id of ids) expect(kept).not.toContain(id);
  },
);

it("answers with what the player can do about it", async () => {
  const { url } = await start({ math: picking("loss") });
  const id = await newSession(url);
  const answers = [
    await spin(url, "x".repeat(32), "request-1"),
    await spin(url, id, "request-1", "300"),
    await spin(url, id, "request-1"),
    await spin(url, id, "request-1", "100"),
    // Nothing is left to pick.
    await spin(url, id, "request-2"),
  ];
  expect(
    answers.map(({ status, body }) => [
      status,
      body["error"] ?? body["outcome"],
    ]),
  ).toEqual([
    [404, "unknown-session"],
    [422, "bet-not-allowed"],
    [200, "settled"],
    [400, "bad-request"],
    [200, "voided"],
  ]);
  expect(lines.at(-1)).toContain("There is nothing to pick.");
});

const math = picking();

describe("does not start", () => {
  const bad = new Uint8Array(archive);
  bad[20_000] = (bad[20_000] ?? 0) ^ 1;

  it.each<[string, Partial<ServerOptions>, string]>([
    ["with a damaged package", { math: bad }, "The math package is damaged"],
    [
      "with a package of other math",
      { game: { ...game, math: { identity: "0".repeat(64) } } },
      "The game is made for the math 000",
    ],
    [
      "with rounds of other math",
      { math: { ...math, facts: { ...math.facts, identity: "0".repeat(64) } } },
      "The game cannot run.\n- math/identity: The game is made for the math",
    ],
    [
      "with a group that nobody has",
      {
        game: {
          ...game,
          backend: {
            children: {
              operator: { library: "another-one", version: "1.0.0" },
            },
          },
        },
      },
      "The game cannot run.\n- backend/children/operator",
    ],
    [
      "with a bet that leaves a fraction",
      { math: { ...math, rounds: [{ ...rounds.win, wager: "7000000" }] } },
      "The bet level 100 cannot be offered. In round 0",
    ],
    [
      "without an operator",
      { game: { ...game, backend: {} } },
      'Name its group "operator".',
    ],
    [
      "with a setting that no session can have",
      {
        game: {
          ...game,
          backend: {
            children: {
              operator: {
                ...game.backend.children.operator,
                settings: { betLevels: "200 100" },
              },
            },
          },
        },
      },
      "The levels go from the lowest to the highest.",
    ],
    [
      "with a pause, when others can reach it",
      { pauseAfter: "opened", host: "0.0.0.0" },
      "Only a local server",
    ],
  ])("%s", async (_name, options, reason) => {
    const folder = join(data, "new");
    await expect(start({ data: folder, ...options })).rejects.toThrow(reason);
    // And leaves nothing behind.
    expect(existsSync(folder)).toBe(false);
  });

  it("with a pause, in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(start({ pauseAfter: "opened" })).rejects.toThrow(
        "Only a local",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("with a journal in which the money does not add up", async () => {
    const server = await start({ math: picking("win") });
    const { url } = server;
    await spin(url, await newSession(url), "request-1");
    await server.stop();
    const right = readFileSync(journal(), "utf8");
    const wrong = right.replace('"amount":"600"', '"amount":"900"');
    expect(wrong).not.toBe(right);
    writeFileSync(journal(), wrong);
    await expect(start()).rejects.toThrow("do not agree at record");
    // It repairs nothing by itself.
    expect(readFileSync(journal(), "utf8")).toBe(wrong);
  });

  it("with the journal of other math", async () => {
    await (await start()).stop();
    const [first] = recordsIn(journal());
    expect(first).toEqual({
      module: "server",
      version: 1,
      math: game.math.identity,
    });
    const identity = "0".repeat(64);
    const other = {
      game: { ...game, math: { identity } },
      math: { ...math, facts: { ...math.facts, identity } },
    };
    await expect(start(other)).rejects.toThrow("another --data folder");
    await (await start()).stop();
    expect(recordsIn(journal())).toEqual([first]);
  });

  it("with a journal that does not say its math", async () => {
    const { url, ...server } = await start();
    await newSession(url);
    await server.stop();
    const [, ...rest] = readFileSync(journal(), "utf8").split("\n");
    writeFileSync(journal(), rest.join("\n"));
    await expect(start()).rejects.toThrow("another --data folder");
    expect(readFileSync(journal(), "utf8")).toBe(rest.join("\n"));
  });

  it("with the journal of a server that runs", async () => {
    await start();
    await expect(start()).rejects.toThrow("Another process has");
  });

  it("on a port that is taken, and lets go of the journal", async () => {
    const server = await start();
    const { url } = server;
    const other = mkdtempSync(join(tmpdir(), "mechanaria-server-"));
    try {
      const port = Number(new URL(url).port);
      await expect(start({ data: other, port })).rejects.toThrow("EADDRINUSE");
      await server.stop();
      await (await start({ data: other })).stop();
    } finally {
      rmSync(other, { recursive: true });
    }
  });
});

it("answers nothing after the journal failed, until it is started again", async () => {
  const server = await start({ math: picking("win", "loss") });
  const { url } = server;
  const id = await newSession(url);
  await spin(url, id, "request-1");

  const file = await open(journal());
  const handle = Object.getPrototypeOf(file) as typeof file;
  await file.close();
  vi.spyOn(handle, "appendFile").mockRejectedValueOnce(new Error("disk full"));
  const refused = { status: 503, body: { error: "unavailable" } };
  expect(await spin(url, id, "request-2")).toMatchObject(refused);
  // The disk is well again, and what it missed is still unknown.
  expect(await spin(url, id, "request-3")).toMatchObject(refused);
  expect(await send(url, "session", { sessionId: id })).toMatchObject(refused);
  expect(await send(url, "session", {})).toMatchObject(refused);
  expect(lines.join("\n")).toContain("disk full");
  await server.stop();

  const again = await start({ math: picking("loss") });
  const { body } = await send(again.url, "session", { sessionId: id });
  expect(body["balance"]).toBe("100400");
  expect(await spin(again.url, id, "request-2")).toMatchObject({ status: 200 });
});

it("does not answer from memory when the journal fails meanwhile", async () => {
  const wallet = createStandInWallet();
  const clock = createStandInClock();
  const server = await start({ wallet: wallet.library, clock });
  const { url } = server;
  const id = await newSession(url);
  wallet.fail("answersLate");
  const resumed = send(url, "session", { sessionId: id });
  await until(() => clock.waiting() > 1);

  const file = await open(journal());
  const handle = Object.getPrototypeOf(file) as typeof file;
  await file.close();
  vi.spyOn(handle, "appendFile").mockRejectedValueOnce(new Error("disk full"));
  expect(await send(url, "session", {})).toMatchObject({ status: 503 });
  clock.advance(3000);
  expect(await resumed).toMatchObject({
    status: 503,
    body: { error: "unavailable" },
  });
});

describe("while the wallet does not answer", () => {
  const away = async (...picks: Parameters<typeof picking>) => {
    const wallet = createStandInWallet();
    const clock = createStandInClock();
    const { url } = await start({
      wallet: wallet.library,
      clock,
      math: picking(...picks),
    });
    const id = await newSession(url);
    expect(clock.waiting()).toBe(0);
    wallet.fail("lost", Infinity);
    return { wallet, clock, url, id };
  };
  /** Sends a message as a client that goes away before the answer. */
  const leave = (url: string, path: string, message: object) => {
    const gone = new AbortController();
    const answer = fetch(`${url}/api/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(message),
      signal: gone.signal,
    });
    return async () => {
      gone.abort();
      await expect(answer).rejects.toThrow("abort");
    };
  };

  it("a session start is given up after a while, and can be sent again", async () => {
    const { wallet, clock, url, id } = await away();
    for (const message of [{}, { sessionId: id }]) {
      const answer = send(url, "session", message);
      await until(() => clock.waiting() > 0);
      await new Promise((next) => setTimeout(next, 50));
      clock.advance(5000);
      expect(await answer).toMatchObject({
        status: 503,
        body: { error: "unavailable" },
      });
      // Nobody asks the wallet for it any more.
      expect(clock.waiting()).toBe(0);
    }
    wallet.recover();
    expect((await send(url, "session", { sessionId: id })).status).toBe(200);
    expect((await send(url, "session", {})).body["balance"]).toBe("100000");
  });

  it("a session start ends with the client that asked for it", async () => {
    const { clock, url, id } = await away();
    for (const message of [{}, { sessionId: id }]) {
      const go = leave(url, "session", message);
      await until(() => clock.waiting() > 1);
      await go();
      await until(() => clock.waiting() === 0);
    }
  });

  it("a spin goes on without its client", async () => {
    const { wallet, clock, url, id } = await away("win");
    const message = { sessionId: id, requestId: "request-1", bet: "200" };
    const go = leave(url, "spin", message);
    await until(() => clock.waiting() > 0);
    await go();
    await new Promise((next) => setTimeout(next, 50));
    clock.advance(6000);
    expect(clock.waiting()).toBe(1);
    wallet.recover();
    clock.advance(2000);
    await until(() => steps().at(-1) === "closed");
    expect(await spin(url, id, "request-1")).toMatchObject({
      body: { outcome: "settled", balance: "100400" },
    });
  });
});

describe("a stop", () => {
  it.each([
    ["nothing", ""],
    ["half of its headers", "POST /api/spin HTTP/1.1\r\nhost: x\r\n"],
    [
      "half of its message",
      "POST /api/spin HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: 100\r\n\r\n{",
    ],
  ])("does not wait for a client that sent %s", async (_name, sent) => {
    const server = await start();
    const socket = connect(Number(new URL(server.url).port), "127.0.0.1");
    try {
      socket.on("error", () => {});
      await new Promise((resolve) => socket.once("connect", resolve));
      if (sent) await new Promise((resolve) => socket.write(sent, resolve));
      await new Promise((next) => setTimeout(next, 50));
      const from = performance.now();
      await server.stop();
      expect(performance.now() - from).toBeLessThan(3000);
    } finally {
      socket.destroy();
    }
    await start();
  });

  it("lets a running round finish", async () => {
    const wallet = createStandInWallet();
    const clock = createStandInClock();
    const server = await start({
      math: picking("win"),
      wallet: wallet.library,
      clock,
    });
    const { url } = server;
    const id = await newSession(url);
    wallet.fail("answersLate");
    const answer = spin(url, id, "request-1");
    await until(() => wallet.arrived().length === 2);
    const stopped = server.stop();
    clock.advance(3000);
    expect(await answer).toMatchObject({
      status: 200,
      body: { outcome: "settled" },
    });
    await stopped;
    await expect(newSession(url)).rejects.toThrow();
  });

  it("leaves a round that is held for the next start", async () => {
    const server = await start({
      math: picking("win"),
      pauseAfter: "picked",
    });
    const { url } = server;
    const id = await newSession(url);
    const answer = spin(url, id, "request-1");
    await until(() => lines.some((line) => line.startsWith("Paused after")));
    await server.stop();
    expect((await answer).status).toBe(503);
    expect(steps()).toEqual(["opened", "debited", "picked"]);

    // It finishes the round with what was picked, and picks nothing.
    const again = await start({ math: picking() });
    expect(steps().slice(3)).toEqual(["credited", "closed"]);
    expect(await spin(again.url, id, "request-1")).toMatchObject({
      status: 200,
      body: { outcome: "settled", balance: "100400" },
    });
  });
});

it("starts while the wallet cannot be reached, and holds back that session", async () => {
  const wallet = createStandInWallet();
  const parts = { wallet: wallet.library };
  const first = await start({
    ...parts,
    math: picking("win"),
    pauseAfter: "debited",
  });
  const ann = await newSession(first.url);
  const bob = await newSession(first.url);
  void spin(first.url, ann, "request-1").catch(() => {});
  await until(() => lines.some((line) => line.startsWith("Paused after")));
  await first.stop();

  const clock = createStandInClock();
  wallet.fail("lost", Infinity);
  const second = await start({
    ...parts,
    clock,
    math: picking("win", "loss", "loss"),
  });
  expect(lines.join("\n")).toContain("An open round is not closed yet");
  expect(await spin(second.url, ann, "request-2")).toMatchObject({
    status: 409,
    body: { error: "round-open" },
  });
  expect(await spin(second.url, ann, "request-1")).toMatchObject({
    body: { outcome: "pending" },
  });

  wallet.recover();
  // Another session is not held back, even before that round is closed.
  expect(await spin(second.url, bob, "request-1")).toMatchObject({
    body: { outcome: "settled" },
  });
  expect(clock.waiting()).toBe(1);
  clock.advance(2000);
  await second.recovered;
  expect(await spin(second.url, ann, "request-1")).toMatchObject({
    body: { outcome: "settled", balance: "100400" },
  });
  expect(await spin(second.url, ann, "request-2")).toMatchObject({
    body: { outcome: "settled", balance: "100200" },
  });
});

describe("check mode (C1-C4 & Fault 4)", () => {
  const sampleCheck = {
    plan: {
      moments: [
        { name: "spin", round: "loss" },
        { name: "largest-win", round: "win" },
        { name: "next-spin", round: "loss" },
      ],
      omitted: [],
    },
    rounds: new Map([
      ["loss", rounds.loss],
      ["win", rounds.win],
    ]),
  };

  async function sendCheckSpin(
    url: string,
    body: Record<string, unknown>,
    roundName?: string,
  ) {
    const response = await fetch(`${url}/api/check/spin`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(roundName !== undefined && {
          "x-mechanaria-check-round": roundName,
        }),
      },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  }

  it("C1: normal server returns 404 on /api/check/* endpoints", async () => {
    const server = await start();
    const planRes = await fetch(`${server.url}/api/check/plan`);
    expect(planRes.status).toBe(404);
    expect(await send(server.url, "check/session", {})).toMatchObject({
      status: 404,
    });
    expect(
      await send(server.url, "check/spin", {
        sessionId: "any",
        requestId: "r1",
        bet: "200",
      }),
    ).toMatchObject({ status: 404 });
  });

  it("C2: startServer refuses check in production and on non-loopback host, and binds plan+picks together", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(start({ check: sampleCheck })).rejects.toThrow(
        "Only a local",
      );
    } finally {
      vi.unstubAllEnvs();
    }
    await expect(
      start({ host: "0.0.0.0", check: sampleCheck }),
    ).rejects.toThrow("Only a local");
  });

  it("C3: --check writes into its own subfolder journal and never touches normal play's journal", async () => {
    // Normal play first, writing into data/journal.ndjson
    const normal = await start({ math: picking("win") });
    const id = await newSession(normal.url);
    await spin(normal.url, id, "normal-1");
    await normal.stop();
    const beforeNormal = readFileSync(journal(), "utf8");

    // Start check server on the same --data folder
    const checkSrv = await start({ check: sampleCheck });
    const { body: sess } = await send(checkSrv.url, "check/session", {});
    const sid = sess["sessionId"] as string;
    expect(
      await sendCheckSpin(
        checkSrv.url,
        {
          sessionId: sid,
          requestId: "check-request-1",
          bet: "200",
        },
        "loss",
      ),
    ).toMatchObject({ status: 200, body: { outcome: "settled" } });
    await checkSrv.stop();

    // Normal journal is untouched byte for byte; check journal lives in data/check/journal.ndjson
    expect(readFileSync(journal(), "utf8")).toBe(beforeNormal);
    expect(existsSync(join(data, "check", "journal.ndjson"))).toBe(true);
    const [firstCheck] = recordsIn(join(data, "check", "journal.ndjson"));
    expect(firstCheck).toMatchObject({
      module: "server",
      version: 1,
      math: game.math.identity,
      check: true,
    });

    // If a non-check journal is placed inside data/check/journal.ndjson, check mode refuses it
    writeFileSync(join(data, "check", "journal.ndjson"), beforeNormal);
    await expect(start({ check: sampleCheck })).rejects.toThrow(/journal/i);
  });

  it("C4 + Fault 4: check spins request rounds by name (no server cursor, survives restart, rejects missing/unknown round)", async () => {
    const checkSrv = await start({
      fingerprint: "a".repeat(64),
      check: sampleCheck,
    });
    const planRes = await fetch(`${checkSrv.url}/api/check/plan`);
    expect(planRes.status).toBe(200);
    expect(await planRes.json()).toMatchObject({ check: sampleCheck.plan });

    const { body: sA } = await send(checkSrv.url, "check/session", {});
    const a = sA["sessionId"] as string;
    // Missing or unknown round header is refused (400), never silently falls back to round 0.
    expect(
      await sendCheckSpin(checkSrv.url, {
        sessionId: a,
        requestId: "missing-round",
        bet: "200",
      }),
    ).toMatchObject({ status: 400 });
    expect(
      await sendCheckSpin(
        checkSrv.url,
        {
          sessionId: a,
          requestId: "unknown-round",
          bet: "200",
        },
        "no-such-round",
      ),
    ).toMatchObject({ status: 400 });

    const a1 = await sendCheckSpin(
      checkSrv.url,
      { sessionId: a, requestId: "session-a-1", bet: "200" },
      "loss",
    );

    // Session B starts in the middle of Session A and requests its own rounds by name.
    const { body: sB } = await send(checkSrv.url, "check/session", {});
    const b = sB["sessionId"] as string;
    const b1 = await sendCheckSpin(
      checkSrv.url,
      { sessionId: b, requestId: "session-b-1", bet: "200" },
      "loss",
    );

    // Restart the check server mid-check: asking for "win" still returns `rounds.win` (not reset to loss!).
    await checkSrv.stop();
    const restarted = await start({
      fingerprint: "a".repeat(64),
      check: sampleCheck,
    });
    const a2 = await sendCheckSpin(
      restarted.url,
      { sessionId: a, requestId: "session-a-2", bet: "200" },
      "win",
    );
    const b2 = await sendCheckSpin(
      restarted.url,
      { sessionId: b, requestId: "session-b-2", bet: "200" },
      "win",
    );
    const a3 = await sendCheckSpin(
      restarted.url,
      { sessionId: a, requestId: "session-a-3", bet: "200" },
      "loss",
    );
    const b3 = await sendCheckSpin(
      restarted.url,
      { sessionId: b, requestId: "session-b-3", bet: "200" },
      "loss",
    );

    const totalOf = (r: { body: Record<string, unknown> }) =>
      (r.body["round"] as { total?: string } | undefined)?.total;
    const expected = [rounds.loss.total, rounds.win.total, rounds.loss.total];
    expect([totalOf(a1), totalOf(a2), totalOf(a3)]).toEqual(expected);
    expect([totalOf(b1), totalOf(b2), totalOf(b3)]).toEqual(expected);
  });
});
