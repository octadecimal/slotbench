import { readFileSync } from "node:fs";
import type { Json } from "mechanaria-engine-core/contract";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import type { RoundAnswer, Session } from "mechanaria-engine-core/wire";
import { beforeEach, describe, expect, it } from "vitest";
import { createNetwork, type Post } from "./index.ts";

const sample = (path: string) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../core/schemas/samples/valid/wire/${path}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  ) as unknown;
const { lastRound: sampleRound, ...sampleSession } = sample(
  "session/last-round-settled",
) as Session;
if (sampleRound?.outcome !== "settled") throw new Error("It is not settled.");
const round = sampleRound.round;

const id = "a".repeat(32);
const otherId = "b".repeat(32);
/** An answer for a request, which has its id and its bet. */
const settled = { outcome: "settled", balance: "900", round } as const;
const refused = { outcome: "refused", balance: "50" } as const;
const voided = { outcome: "voided", balance: "1000" } as const;
const pending = { outcome: "pending" } as const;
const error = (error: string) => ({ error, message: "For a log." });
const session = (more: object = {}) => ({
  ...sampleSession,
  sessionId: id,
  balance: "1000",
  ...more,
});
const lastRound = (outcome: object, requestId = "request-0", bet = "200") => ({
  lastRound: { ...outcome, requestId, bet },
});

let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
});
const keep = (asked?: { requestId: string; bet: string }, sessionId = id) =>
  kept.set("mechanaria", JSON.stringify({ sessionId, asked }));
const inMemory = () =>
  JSON.parse(kept.get("mechanaria") ?? "{}") as Record<string, Json>;

/** Lets everything that waits for no clock happen. */
const settle = async () => {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
};

/**
 * The network with a server that gives these answers, one for each message. A function
 * makes one from the message, `lost` is no answer, and after the last comes none at all.
 */
function open(
  ...answers: (Readonly<Record<string, unknown>> | "lost" | Post)[]
) {
  const clock = createStandInClock();
  const sent: { path: string; message: Record<string, string> }[] = [];
  const log: string[] = [];
  const failures: unknown[] = [];
  const given: RoundAnswer[] = [];
  const post: Post = async (path, message, signal) => {
    const asked = message as Record<string, string>;
    sent.push({ path, message: asked });
    const next = answers.shift();
    if (next === undefined) {
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => {
          reject(new Error("Aborted."));
        });
      });
    }
    if (next === "lost") throw new Error("There is no connection.");
    if (typeof next === "function") return next(path, message, signal);
    if (!("outcome" in next)) return next;
    return { requestId: asked["requestId"], bet: asked["bet"], ...next };
  };
  const network = createNetwork({
    clock: clock.system,
    storage: () => ({
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
    }),
    report: (failure) => failures.push(failure),
    post,
  });
  network.running.listen((event, data) =>
    log.push([event, ...Object.values(data).map(String)].join(" ")),
  );
  const engine = {
    start: ({ balance }: Pick<Session, "balance">) =>
      log.push(`start ${balance}`),
    wait: () => log.push("wait"),
    rest: () => log.push("rest"),
    present: (answer: RoundAnswer) => {
      given.push(answer);
      log.push(`present ${answer.outcome}`);
    },
    resumeAt: (answer: RoundAnswer) => {
      given.push(answer);
      log.push(`resumeAt ${answer.outcome}`);
    },
  };
  return {
    ...network,
    clock,
    engine,
    sent,
    log,
    failures,
    given,
    add: (...more: typeof answers) => answers.push(...more),
    begin: async () => {
      network.start(engine);
      await settle();
    },
    spin: async (bet = "200") => {
      void network.running.call("requestRound", { bet });
      await settle();
    },
    advance: async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 50) {
        clock.advance(50);
        await settle();
      }
    },
  };
}

/** One that has started its session. */
async function started(...answers: Parameters<typeof open>) {
  const network = open(session(), ...answers);
  await network.begin();
  network.log.length = 0;
  network.sent.length = 0;
  return network;
}

describe("the session", () => {
  it("starts when the tab has none, and is kept", async () => {
    const { begin, sent, log, failures } = open(session());
    await begin();
    expect(sent).toEqual([{ path: "/api/session", message: {} }]);
    expect(log).toEqual(["start 1000"]);
    expect(inMemory()).toEqual({ sessionId: id });
    expect(failures).toEqual([]);
  });

  it("goes on with the one that is kept, at the end of its last round", async () => {
    keep();
    const { begin, sent, log } = open(session(lastRound(settled)));
    await begin();
    expect(sent).toEqual([
      { path: "/api/session", message: { sessionId: id } },
    ]);
    expect(log).toEqual(["start 1000", "resumeAt settled", "resumed 200"]);
  });

  it.each(["unknown-session", "bad-request"])(
    "is a new one when the server says %s, without a word to the player",
    async (code) => {
      keep({ requestId: "request-1", bet: "200" });
      const { begin, sent, log, failures } = open(
        error(code),
        session({ sessionId: otherId }),
      );
      await begin();
      expect(sent.map(({ message }) => message)).toEqual([
        { sessionId: id },
        {},
      ]);
      expect(log).toEqual(["start 1000"]);
      expect(inMemory()).toEqual({ sessionId: otherId });
      expect(failures).toEqual([]);
    },
  );

  it("is asked for until the server answers, less and less often", async () => {
    const lost = Array.from({ length: 7 }, () => "lost" as const);
    const { begin, advance, sent, log, clock } = open(...lost, session());
    await begin();
    const times = [0];
    while (sent.length < 8) {
      const before = sent.length;
      await advance(50);
      if (sent.length > before) times.push(clock.system.now());
    }
    expect(times.map((time, index) => time - (times[index - 1] ?? 0))).toEqual([
      0, 250, 500, 1000, 2000, 4000, 4000, 4000,
    ]);
    // One that goes well at the second try would not have been worth a word.
    expect(log).toEqual(["disconnected", "reconnected", "start 1000"]);
  });

  it.each([
    ["a kept session", id, { sessionId: id }],
    ["a new one", undefined, {}],
  ])(
    "asks again for %s that is unavailable, and forgets nothing",
    async (_, sessionId, message) => {
      if (sessionId) keep({ requestId: "request-1", bet: "200" });
      const away = error("unavailable");
      const { begin, advance, sent, log, failures } = open(
        away,
        away,
        away,
        session(lastRound(settled, "request-1")),
      );
      await begin();
      await advance(1750);
      expect(sent.map((one) => one.message)).toEqual(Array(4).fill(message));
      expect(log).toEqual([
        "disconnected",
        "reconnected",
        "start 1000",
        "resumeAt settled",
        "resumed 200",
      ]);
      expect(failures).toEqual([]);
    },
  );

  it("asks again when the server takes too long", async () => {
    const { begin, add, advance, sent, log } = open();
    await begin();
    add(session());
    await advance(4_950);
    expect(sent).toHaveLength(1);
    await advance(300);
    expect(sent).toHaveLength(2);
    expect(log).toEqual(["start 1000"]);
  });

  it("asks again after an answer that is no session, and does not repeat it", async () => {
    const { begin, advance, log, failures } = open(
      { ...session(), sessionId: `${id}!` },
      error("bad-request"),
      session(),
    );
    await begin();
    await advance(1000);
    expect(log).toEqual(["disconnected", "reconnected", "start 1000"]);
    expect(failures.map(String)).toEqual([
      "Error: The answer from /api/session is not valid, at sessionId.",
    ]);
  });

  it("reads what the tab kept for the game's math", async () => {
    const read: string[] = [];
    const network = createNetwork({
      clock: createStandInClock().system,
      storage: () => ({
        getItem: (key) => {
          read.push(key);
          return null;
        },
        setItem: () => {},
      }),
      report: () => {},
      game: {
        base: "http://localhost/",
        fingerprint: "a".repeat(64),
        mathIdentity: "some-math",
        failed: () => {},
      },
      get: () =>
        Promise.resolve(Response.json({ fingerprint: "a".repeat(64) })),
      post: () => new Promise(() => {}),
    });
    network.start({
      start: () => {},
      wait: () => {},
      rest: () => {},
      present: () => {},
      resumeAt: () => {},
    });
    await settle();
    expect(read).toEqual(["mechanaria:some-math"]);
    network.stop();
  });

  it("goes on when the browser keeps nothing", async () => {
    const failures: unknown[] = [];
    const network = createNetwork({
      clock: createStandInClock().system,
      storage: () => {
        throw new Error("Refused.");
      },
      report: (failure) => failures.push(String(failure)),
      post: (path, { requestId }: { requestId?: string }) =>
        Promise.resolve(
          path === "/api/session"
            ? session()
            : { ...settled, requestId, bet: "200" },
        ),
    });
    const outcomes: string[] = [];
    network.start({
      start: () => {},
      wait: () => {},
      rest: () => {},
      present: ({ outcome }) => outcomes.push(outcome),
      resumeAt: () => {},
    });
    await settle();
    await network.running.call("requestRound", { bet: "200" });
    expect(outcomes).toEqual(["settled"]);
    expect(new Set(failures)).toEqual(
      new Set(["Error: The browser does not keep the session."]),
    );
  });
});

describe("a spin", () => {
  it("waits at once, sends the bet, and hands on the answer", async () => {
    const network = await started(settled);
    const asked = network.running.call("requestRound", { bet: "200" });
    expect(network.log).toEqual(["wait"]);
    const message = network.sent[0]?.message ?? {};
    expect(network.sent).toEqual([
      {
        path: "/api/spin",
        message: {
          sessionId: id,
          requestId: expect.stringMatching(/^[\w-]{8,64}$/) as string,
          bet: "200",
        },
      },
    ]);
    expect(message["requestId"]).not.toContain(id);
    // Kept while it has no answer, and no longer.
    expect(inMemory()).toEqual({
      sessionId: id,
      asked: { requestId: message["requestId"], bet: "200" },
    });
    await asked;
    expect(network.log).toEqual(["wait", "present settled", "roundReceived"]);
    expect(network.given).toEqual([
      { ...settled, requestId: message["requestId"], bet: "200" },
    ]);
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it("has a new id each time", async () => {
    const { spin, sent } = await started(settled, settled);
    await spin();
    await spin();
    expect(new Set(sent.map(({ message }) => message["requestId"])).size).toBe(
      2,
    );
  });

  it("is asked for once, however often it is pressed", async () => {
    const { spin, add, sent, log, advance } = await started("lost");
    await spin();
    await spin();
    add(settled);
    await advance(250);
    expect(sent).toHaveLength(2);
    expect(log).toEqual([
      "wait",
      "present settled",
      "roundReceived",
      "roundReceived",
    ]);
  });

  it("asks for nothing while the session starts", async () => {
    const { begin, spin, sent, log } = open();
    await begin();
    await spin();
    expect(sent).toHaveLength(1);
    expect(log).toEqual([]);
  });

  it("says so when there is no session", async () => {
    const { running, log } = open();
    await expect(running.call("requestRound", { bet: "200" })).rejects.toThrow(
      "There is no session.",
    );
    expect(log).toEqual([]);
  });

  it.each([
    ["the connection is lost", "lost", "disconnected"],
    ["the server is away", error("unavailable"), "disconnected"],
    ["it is not closed yet", pending, "delayed"],
    ["another round is open", error("round-open"), "delayed"],
  ] as const)(
    "is sent again with the same id when %s",
    async (_, answer, event) => {
      const network = await started(answer, answer, settled);
      await network.spin();
      expect(network.log).toEqual(["wait"]);
      await network.advance(250);
      // The reels are told to come to rest only when the server is not there.
      const told = event === "disconnected" ? [event, "rest"] : [event];
      expect(network.log).toEqual(["wait", ...told]);
      await network.advance(500);
      expect(network.log).toEqual([
        "wait",
        ...told,
        "reconnected",
        "present settled",
        "roundReceived",
      ]);
      const [first, ...others] = network.sent;
      expect(others).toEqual([first, first]);
    },
  );

  it.each([
    ["requestId", { requestId: "request-of-another" }],
    ["bet", { bet: "500" }],
  ])(
    "is asked for again when the answer has another %s, which is never shown",
    async (place, other) => {
      const network = await started(
        { ...settled, ...other },
        { ...refused, ...other },
        settled,
      );
      await network.spin();
      await network.advance(750);
      const [first, ...others] = network.sent;
      expect(others).toEqual([first, first]);
      expect(network.log).toEqual([
        "wait",
        "disconnected",
        "rest",
        "reconnected",
        "present settled",
        "roundReceived",
      ]);
      const report = `Error: The answer from /api/spin is not valid, at ${place}.`;
      expect(network.failures.map(String)).toEqual([report, report]);
    },
  );

  it("says what changes while it waits, once each", async () => {
    const { spin, advance, log } = await started(
      "lost",
      "lost",
      "lost",
      pending,
      pending,
      settled,
    );
    await spin();
    await advance(8000);
    expect(log.slice(0, 6)).toEqual([
      "wait",
      "disconnected",
      "rest",
      "delayed",
      "reconnected",
      "present settled",
    ]);
  });

  it.each([
    [refused, "refused"],
    [voided, "voided"],
  ] as const)("says how one without a round ended: %j", async (answer, end) => {
    const { spin, log } = await started(answer);
    await spin();
    expect(log).toEqual(["wait", `present ${end}`, end, "roundReceived"]);
  });

  it.each(["unknown-session", "bet-not-allowed", "bad-request"])(
    "starts the session again when the server says %s",
    async (code) => {
      const { spin, sent, log } = await started(
        error(code),
        session({ balance: "700" }),
      );
      await spin();
      expect(sent.map(({ path }) => path)).toEqual([
        "/api/spin",
        "/api/session",
      ]);
      expect(log).toEqual(["wait", "start 700", "roundReceived"]);
      expect(inMemory()).toEqual({ sessionId: id });
    },
  );

  it("can be asked for by what hears of the end of the last one", async () => {
    const network = await started(refused, settled);
    let again = true;
    network.running.listen((event) => {
      if (event !== "refused" || !again) return;
      again = false;
      void network.running.call("requestRound", { bet: "100" });
    });
    await network.spin();
    expect(network.sent.map(({ message }) => message["bet"])).toEqual([
      "200",
      "100",
    ]);
    expect(network.log).toContain("present settled");
  });
});

describe("a page that is loaded again", () => {
  const asked = { requestId: "request-1", bet: "500" };

  it("shows the end of the spin that had no answer", async () => {
    keep(asked);
    const { begin, log, sent } = open(
      session(lastRound(settled, "request-1", "500")),
    );
    await begin();
    expect(log).toEqual(["start 1000", "resumeAt settled", "resumed 500"]);
    expect(sent).toHaveLength(1);
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it.each([
    [refused, "refused"],
    [voided, "voided"],
  ] as const)("says how it ended without a round: %j", async (answer, end) => {
    keep(asked);
    const { begin, log } = open(session(lastRound(answer, "request-1", "500")));
    await begin();
    expect(log).toEqual(["start 1000", `resumeAt ${end}`, "resumed 500", end]);
  });

  it("does not repeat what the player was told already", async () => {
    keep();
    const { begin, log } = open(session(lastRound(refused)));
    await begin();
    expect(log).toEqual(["start 1000", "resumeAt refused", "resumed 200"]);
  });

  it("looks for a spin that the server does not have, then drops it", async () => {
    keep(asked);
    const { begin, advance, sent, log } = open(
      session(),
      session(),
      session(),
      session(),
      session(),
      session(),
    );
    await begin();
    expect(log).toEqual([]);
    await advance(250);
    expect(sent.map(({ path }) => path)).toEqual([
      "/api/session",
      "/api/session",
    ]);
    expect(log).toEqual(["start 1000"]);
    expect(inMemory()).toEqual({ sessionId: id, asked });

    for (const wait of [500, 1000, 2000, 4000]) {
      await advance(wait);
    }
    expect(sent.map(({ path }) => path)).toEqual(
      Array.from({ length: 6 }, () => "/api/session"),
    );
    expect(log).toEqual(["start 1000"]);
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it("finds a delayed spin that lands after the page opened, without announcing trouble", async () => {
    keep(asked);
    const { begin, advance, sent, log, given } = open(
      session(),
      session(),
      "lost",
      session({
        balance: "900",
        ...lastRound(settled, "request-1", "500"),
      }),
    );
    await begin();
    await advance(250);
    expect(log).toEqual(["start 1000"]);
    expect(inMemory()).toEqual({ sessionId: id, asked });

    await advance(500);
    expect(sent).toHaveLength(3);
    expect(log).toEqual(["start 1000"]);

    await advance(1000);
    expect(sent).toHaveLength(4);
    expect(log).toEqual(["start 1000", "start 900", "resumeAt settled"]);
    expect(given).toHaveLength(1);
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it("keeps a newly chosen bet when a delayed spin turns up, and sends the new bet", async () => {
    keep(asked);
    let chosenBet = "200";
    const { begin, advance, running, spin, add, sent } = open(
      session(),
      session(),
      session({
        balance: "900",
        ...lastRound(settled, "request-1", "500"),
      }),
    );
    running.listen((event, data) => {
      if (event === "resumed" && typeof data["bet"] === "string") {
        chosenBet = data["bet"];
      }
    });
    await begin();
    await advance(250);
    await advance(500);

    add({ outcome: "settled", balance: "700", round });
    await spin(chosenBet);
    expect(chosenBet).toBe("200");
    expect(sent.at(-1)?.message["bet"]).toBe("200");
  });

  it("does not block Spin or touch the engine while the quiet look sees a pending round", async () => {
    keep(asked);
    const pendingSession = session(lastRound(pending, "request-1", "500"));
    const { begin, advance, spin, add, sent, log } = open(
      session(),
      session(),
      pendingSession,
    );
    await begin();
    await advance(250);
    await advance(500);
    expect(log).toEqual(["start 1000"]);
    expect(inMemory()).toEqual({ sessionId: id, asked });

    add({ outcome: "settled", balance: "800", round });
    await spin("200");
    expect(sent.at(-1)?.path).toBe("/api/spin");
    expect(log).toContain("present settled");
  });

  it("ends the look without using a try when pending is followed by unknown-session", async () => {
    keep(asked);
    const pendingSession = session(lastRound(pending, "request-1", "500"));
    const { begin, advance, sent, log } = open(
      session(),
      session(),
      pendingSession,
      pendingSession,
      pendingSession,
      pendingSession,
      pendingSession,
      error("unknown-session"),
    );
    await begin();
    await advance(250);
    for (let i = 0; i < 6; i += 1) await advance(500);
    expect(sent).toHaveLength(8);
    expect(inMemory()).toEqual({ sessionId: id });
    await advance(10_000);
    expect(sent).toHaveLength(8);
    expect(log).toEqual(["start 1000"]);
  });

  it("waits for a round that it has seen open, however long the server is away", async () => {
    keep(asked);
    const { begin, advance, sent, log } = open(
      session(),
      session(),
      "lost",
      "lost",
      "lost",
      session(lastRound(pending, "request-1", "500")),
      "lost",
      "lost",
      error("unavailable"),
      session({ balance: "500", ...lastRound(settled, "request-1", "500") }),
    );
    await begin();
    await advance(250);
    await advance(30_000);
    expect(sent).toHaveLength(10);
    expect(log).toEqual(["start 1000", "start 500", "resumeAt settled"]);
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it("asks for an open round twice a second, and less often while the server is away", async () => {
    keep(asked);
    const open1 = session(lastRound(pending, "request-1", "500"));
    const away = "lost" as const;
    const { begin, advance, clock, sent } = open(
      session(),
      session(),
      ...[open1, open1, away, away, away, away],
    );
    await begin();
    await advance(250);
    const opened = clock.system.now();
    const askedAt: number[] = [];
    for (let passed = 0; passed < 15_000; passed += 50) {
      const before = sent.length;
      await advance(50);
      if (sent.length > before) askedAt.push(clock.system.now() - opened);
    }
    expect(askedAt).toEqual([500, 1000, 1500, 2500, 4500, 8500, 12_500]);
  });

  it("says nothing of the late round once its end made the game spin again", async () => {
    keep(asked);
    const { begin, advance, engine, running, sent, log } = open(
      session(),
      session(),
      session(lastRound(refused, "request-1", "500")),
    );
    await begin();
    await advance(250);
    engine.resumeAt = ({ outcome }) => {
      void running.call("requestRound", { bet: "200" });
      return log.push(`resumeAt ${outcome}`);
    };
    await advance(500);
    expect(sent.at(-1)?.path).toBe("/api/spin");
    expect(log).not.toContain("refused");
  });

  it("ends the look when a later round followed the open one", async () => {
    keep(asked);
    const { begin, advance, sent, log } = open(
      session(),
      session(),
      session(lastRound(pending, "request-1", "500")),
      session(lastRound(settled, "request-2", "200")),
    );
    await begin();
    await advance(250);
    await advance(20_000);
    expect(sent).toHaveLength(4);
    expect(log).toEqual(["start 1000"]);
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it("ends the look when the server gives another session", async () => {
    keep(asked);
    const { begin, advance, sent, log } = open(
      session(),
      session(),
      session({
        sessionId: otherId,
        balance: "500",
        ...lastRound(settled, "request-1", "500"),
      }),
    );
    await begin();
    await advance(250);
    await advance(10_000);
    expect(sent).toHaveLength(3);
    expect(log).toEqual(["start 1000"]);
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it("ends the look when pending is followed by different-game", async () => {
    keep(asked);
    const pendingSession = session(lastRound(pending, "request-1", "500"));
    const { begin, advance, sent, log } = open(
      session(),
      session(),
      pendingSession,
      error("different-game"),
    );
    await begin();
    await advance(250);
    await advance(500);
    await advance(500);
    expect(sent).toHaveLength(4);
    await advance(10_000);
    expect(sent).toHaveLength(4);
    expect(log).toEqual(["start 1000"]);
  });

  it.each(["settled", "unanswered"] as const)(
    "cancels quiet looking when the first resumed listener spins (%s)",
    async (mode) => {
      keep(asked);
      const { begin, advance, running, add, sent, log } = open(
        session(lastRound(settled, "other-request", "200")),
        session(lastRound(settled, "other-request", "200")),
      );
      let spun = false;
      running.listen((event) => {
        if (event === "resumed" && !spun) {
          spun = true;
          if (mode === "settled") {
            add({ outcome: "settled", balance: "800", round });
          }
          void running.call("requestRound", { bet: "200" });
        }
      });
      await begin();
      await advance(250);
      expect(sent.map(({ path }) => path)).toEqual([
        "/api/session",
        "/api/session",
        "/api/spin",
      ]);
      if (mode === "unanswered") {
        const currentAsked = inMemory()["asked"];
        expect(currentAsked).toBeDefined();
        await advance(10_000);
        expect(sent.filter(({ path }) => path === "/api/session")).toHaveLength(
          2,
        );
        expect(inMemory()["asked"]).toEqual(currentAsked);
      } else {
        expect(log).toContain("present settled");
        await advance(10_000);
        expect(sent.filter(({ path }) => path === "/api/session")).toHaveLength(
          2,
        );
      }
    },
  );

  it("leaves the late round alone when its balance makes the game spin again", async () => {
    keep(asked);
    const { begin, advance, engine, running, sent, log, failures } = open(
      session(),
      session(),
      session({ balance: "900", ...lastRound(settled, "request-1", "500") }),
      { outcome: "settled", balance: "700", round },
    );
    await begin();
    await advance(250);
    engine.start = ({ balance }) => {
      void running.call("requestRound", { bet: "200" });
      return log.push(`start ${balance}`);
    };
    await advance(500);
    expect(sent.at(-1)?.path).toBe("/api/spin");
    expect(log).toEqual([
      "start 1000",
      "wait",
      "start 900",
      "present settled",
      "roundReceived",
    ]);
    expect(inMemory()).toEqual({ sessionId: id });
    expect(failures).toEqual([]);
  });

  it("asks nothing if stop() is called between the clock answer and the next step", async () => {
    keep(asked);
    const { begin, advance, clock, stop, sent } = open(session(), session());
    await begin();
    await advance(250);
    expect(sent).toHaveLength(2);
    clock.advance(500);
    stop();
    await settle();
    expect(sent).toHaveLength(2);
  });

  it("does not report a malformed answer that arrives after stop()", async () => {
    keep(asked);
    let resolveLook: ((value: unknown) => void) | undefined;
    const { begin, advance, stop, failures } = open(
      session(),
      session(),
      () =>
        new Promise((resolve) => {
          resolveLook = resolve;
        }),
    );
    await begin();
    await advance(250);
    await advance(500);
    stop();
    resolveLook?.({ not: "valid" });
    await settle();
    expect(failures).toEqual([]);
  });

  it("lets a new spin win over quiet looking, even with a late look answer", async () => {
    keep(asked);
    let resolveLook: ((value: unknown) => void) | undefined;
    const lookAnswer = {
      ...session({
        balance: "500",
        ...lastRound(settled, "request-1", "500"),
      }),
    };
    const { begin, advance, spin, add, sent, log } = open(
      session(),
      session(),
      () =>
        new Promise((resolve) => {
          resolveLook = resolve;
        }),
    );
    await begin();
    await advance(250);
    await advance(500);
    expect(sent).toHaveLength(3);

    // Player presses Spin while the 3rd look is in flight; new spin settles at 800.
    add({ outcome: "settled", balance: "800", round });
    await spin("200");
    expect(inMemory()).toEqual({ sessionId: id });
    expect(log).toContain("present settled");

    // Late answer from the old look arrives after the new spin settled: ignored.
    resolveLook?.(lookAnswer);
    await settle();
    await advance(10_000);
    expect(sent.map(({ path }) => path)).toEqual([
      "/api/session",
      "/api/session",
      "/api/session",
      "/api/spin",
    ]);
    expect(log).not.toContain("start 500");
    expect(log).not.toContain("resumeAt settled");
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it("lets a new spin win when a late look answer arrives before the new spin settles", async () => {
    keep(asked);
    let resolveLook: ((value: unknown) => void) | undefined;
    let resolveSpin: ((value: unknown) => void) | undefined;
    const { begin, advance, running, sent, log } = open(
      session(),
      session(),
      () =>
        new Promise((resolve) => {
          resolveLook = resolve;
        }),
      (_path, message) =>
        new Promise((resolve) => {
          const req = message as { requestId: string; bet: string };
          resolveSpin = (ans) =>
            resolve({
              requestId: req.requestId,
              bet: req.bet,
              ...(ans as object),
            });
        }),
    );
    await begin();
    await advance(250);
    await advance(500);

    const spinDone = running.call("requestRound", { bet: "200" });
    await settle();
    const newAsked = inMemory()["asked"];
    expect(newAsked).toBeDefined();

    // Late look answer arrives while new spin is still pending: must not erase new asked or overwrite.
    resolveLook?.(
      session({
        balance: "500",
        ...lastRound(settled, "request-1", "500"),
      }),
    );
    await settle();
    expect(inMemory()["asked"]).toEqual(newAsked);
    expect(log).not.toContain("start 500");

    resolveSpin?.({ outcome: "settled", balance: "800", round });
    await spinDone;
    expect(sent.map(({ path }) => path)).toEqual([
      "/api/session",
      "/api/session",
      "/api/session",
      "/api/spin",
    ]);
    expect(log).toContain("present settled");
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it("stops quiet looking on stop()", async () => {
    keep(asked);
    const { begin, advance, stop, sent, log } = open(session(), session());
    await begin();
    await advance(250);
    expect(log).toEqual(["start 1000"]);
    stop();
    await advance(20_000);
    expect(sent).toHaveLength(2);
    expect(log).toEqual(["start 1000"]);
    expect(inMemory()).toEqual({ sessionId: id, asked });
  });

  it("finds a spin that reached the server just after the page did", async () => {
    keep(asked);
    const { begin, advance, log } = open(
      session(lastRound(settled)),
      session({
        balance: "900",
        ...lastRound(settled, "request-1", "500"),
      }),
    );
    await begin();
    await advance(250);
    expect(log).toEqual(["start 900", "resumeAt settled", "resumed 500"]);
  });

  it("waits for a round that is not closed, and shows its end", async () => {
    keep(asked);
    const notClosed = session(lastRound(pending, "request-1", "500"));
    const { begin, advance, sent, log, spin } = open(
      notClosed,
      notClosed,
      notClosed,
      session({ balance: "900", ...lastRound(settled, "request-1", "500") }),
    );
    await begin();
    expect(log).toEqual(["start 1000", "resumeAt pending"]);
    // Still kept, in case the page is loaded once more.
    expect(inMemory()).toMatchObject({ asked });
    await spin();
    await advance(2000);
    expect(sent.map(({ path }) => path)).toEqual(
      Array.from({ length: 4 }, () => "/api/session"),
    );
    expect(log.slice(2)).toEqual([
      "delayed",
      "reconnected",
      "start 900",
      "resumeAt settled",
      "resumed 500",
      "roundReceived",
    ]);
    expect(inMemory()).toEqual({ sessionId: id });
  });

  it("starts from nothing when what is kept is not its own", async () => {
    for (const text of ["{", "[]", '{"sessionId":"short"}', "null"]) {
      kept.set("mechanaria", text);
      const { begin, sent } = open(session());
      await begin();
      expect([text, sent[0]?.message]).toEqual([text, {}]);
    }
  });
});

it("asks for nothing more after a stop", async () => {
  const waiting = await started("lost");
  await waiting.spin();
  waiting.stop();
  await waiting.advance(20_000);
  expect(waiting.sent).toHaveLength(1);
  expect([...waiting.log, ...waiting.failures]).toEqual(["wait"]);

  const asked = open();
  await asked.begin();
  asked.stop();
  await settle();
  await asked.advance(20_000);
  expect(asked.sent).toHaveLength(1);
  expect([...asked.log, ...asked.failures]).toEqual([]);
});

it("does nothing more when what hears of the server stops it", async () => {
  const stopAt = (network: ReturnType<typeof open>, event: string) =>
    network.running.listen((heard) => {
      if (heard === event) network.stop();
    });

  const spinning = await started("lost", "lost", settled);
  stopAt(spinning, "reconnected");
  await spinning.spin();
  await spinning.advance(20_000);
  expect(spinning.log).toEqual(["wait", "disconnected", "rest", "reconnected"]);
  // The next page finds the spin there, and shows its end.
  expect(inMemory()).toHaveProperty("asked");

  kept.clear();
  const starting = open("lost", "lost", session());
  stopAt(starting, "reconnected");
  await starting.begin();
  await starting.advance(20_000);
  expect(starting.log).toEqual(["disconnected", "reconnected"]);
  expect(inMemory()).toEqual({});

  keep({ requestId: "request-1", bet: "200" });
  const resuming = open(session(lastRound(refused, "request-1")));
  stopAt(resuming, "resumed");
  await resuming.begin();
  expect(resuming.log).toEqual([
    "start 1000",
    "resumeAt refused",
    "resumed 200",
  ]);

  const refusing = await started(refused);
  stopAt(refusing, "refused");
  await refusing.spin();
  expect(refusing.log).toEqual(["wait", "present refused", "refused"]);
  for (const { failures } of [spinning, starting, resuming, refusing]) {
    expect(failures).toEqual([]);
  }
});

it("never says the session's id in a report", async () => {
  const { begin, failures } = open({ ...session(), balance: id });
  await begin();
  expect(failures.map(String).join()).toContain("at balance");
  expect(failures.map(String).join()).not.toContain(id);
});

it("stops and reports a permanent round refusal instead of retrying it without end", async () => {
  const badRound = structuredClone(round);
  const evalEvent = badRound.events.find(
    (e) =>
      e.payload.kind === "win-rules-evaluated" &&
      e.payload.candidates.length > 0,
  );
  expect(evalEvent).toBeDefined();
  if (evalEvent && evalEvent.payload.kind === "win-rules-evaluated") {
    evalEvent.payload.candidates[0]!.base = "500001";
  }

  const clock = createStandInClock();
  const sent: { path: string; message: Record<string, string> }[] = [];
  const failures: unknown[] = [];
  const gameErrors: Error[] = [];
  const network = createNetwork({
    clock: clock.system,
    storage: () => ({
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
    }),
    report: (failure) => failures.push(failure),
    game: {
      base: "http://localhost/",
      fingerprint: "a".repeat(64),
      mathIdentity: "math-bad-round",
      failed: (err) => gameErrors.push(err),
    },
    get: () => Promise.resolve(Response.json({ fingerprint: "a".repeat(64) })),
    post: (path, message) => {
      const asked = message as Record<string, string>;
      sent.push({ path, message: asked });
      if (path === "/api/session") return Promise.resolve(session());
      return Promise.resolve({
        outcome: "settled",
        requestId: asked["requestId"],
        bet: asked["bet"],
        balance: "900",
        round: badRound,
      });
    },
  });
  const log: string[] = [];
  network.running.listen((event) => log.push(event));
  network.start({
    start: () => {},
    wait: () => {},
    rest: () => {},
    present: ({ outcome }) => log.push(`present ${outcome}`),
    resumeAt: () => {},
  });
  await settle();

  void network.running.call("requestRound", { bet: "100" });
  await settle();
  for (let passed = 0; passed < 20_000; passed += 50) {
    clock.advance(50);
    await settle();
  }

  // Must have tried /api/spin ONCE, not retried forever as "lost".
  expect(sent.filter(({ path }) => path === "/api/spin")).toHaveLength(1);
  expect(gameErrors).toHaveLength(1);
  expect(gameErrors[0]?.message).toMatch(/not valid.*round\/events/i);
  expect(log).not.toContain("disconnected");
  expect(log).not.toContain("present settled");
});

it("refuses once and shows the error when a matching spin answer has an unsupported operation (mystery)", async () => {
  const unknownRound = structuredClone(round) as Record<string, unknown>;
  unknownRound["evaluatorVersion"] = 8;
  unknownRound["dimensions"] = { reels: 5, rows: 3 };
  const events = structuredClone(round.events) as Record<string, unknown>[];
  events.splice(events.length - 1, 0, {
    sequence: events.length - 1,
    modePath: ["base"],
    delta: "0",
    runningTotal: round.total,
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

  const clock = createStandInClock();
  const sent: { path: string; message: Record<string, string> }[] = [];
  const failures: unknown[] = [];
  const gameErrors: Error[] = [];
  const network = createNetwork({
    clock: clock.system,
    storage: () => ({
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
    }),
    report: (failure) => failures.push(failure),
    game: {
      base: "http://localhost/",
      fingerprint: "a".repeat(64),
      mathIdentity: "math-mystery-round",
      failed: (err) => gameErrors.push(err),
    },
    get: () => Promise.resolve(Response.json({ fingerprint: "a".repeat(64) })),
    post: (path, message) => {
      const asked = message as Record<string, string>;
      sent.push({ path, message: asked });
      if (path === "/api/session") return Promise.resolve(session());
      return Promise.resolve({
        outcome: "settled",
        requestId: asked["requestId"],
        bet: asked["bet"],
        balance: "900",
        round: unknownRound,
      });
    },
  });
  const log: string[] = [];
  network.running.listen((event) => log.push(event));
  network.start({
    start: () => {},
    wait: () => {},
    rest: () => {},
    present: ({ outcome }) => log.push(`present ${outcome}`),
    resumeAt: () => {},
  });
  await settle();

  void network.running.call("requestRound", { bet: "100" });
  await settle();
  for (let passed = 0; passed < 20_000; passed += 50) {
    clock.advance(50);
    await settle();
  }

  expect(sent.filter(({ path }) => path === "/api/spin")).toHaveLength(1);
  expect(gameErrors).toHaveLength(1);
  expect(gameErrors[0]?.message).toMatch(/not valid/i);
  expect(log).not.toContain("disconnected");
  expect(log).not.toContain("present settled");
});

it("still retries with the same requestId when an answer cannot be read as a reply to this request (proxy error page)", async () => {
  const network = await started(
    { html: "<html>502 Bad Gateway</html>" },
    "lost",
    settled,
  );
  await network.spin("200");
  await network.advance(750);
  const [first, ...others] = network.sent;
  expect(others).toEqual([first, first]);
  expect(network.log).toEqual([
    "wait",
    "disconnected",
    "rest",
    "reconnected",
    "present settled",
    "roundReceived",
  ]);
});

it("compares requestId and bet before checking round rules so a reply for bet 101 when 100 was asked is ignored and retried", async () => {
  const network = await started({ ...settled, bet: "101" }, settled);
  await network.spin("100");
  await network.advance(250);
  expect(network.sent).toHaveLength(2);
  expect(network.sent[1]).toEqual(network.sent[0]);
  expect(network.log).toEqual(["wait", "present settled", "roundReceived"]);
  expect(network.failures.map(String)).toEqual([
    "Error: The answer from /api/spin is not valid, at bet.",
  ]);
});

it("refuses once when a restored session has a problem at lastRound itself (extra property)", async () => {
  keep();
  const clock = createStandInClock();
  const sent: { path: string; message: Record<string, string> }[] = [];
  const failures: unknown[] = [];
  const gameErrors: Error[] = [];
  const log: string[] = [];
  const network = createNetwork({
    clock: clock.system,
    storage: () => ({
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
    }),
    report: (failure) => failures.push(failure),
    game: {
      base: "http://localhost/",
      fingerprint: "a".repeat(64),
      mathIdentity: "math-bad-last-round",
      failed: (err) => gameErrors.push(err),
    },
    get: () => Promise.resolve(Response.json({ fingerprint: "a".repeat(64) })),
    post: (path, message) => {
      sent.push({ path, message: message as Record<string, string> });
      return Promise.resolve(
        session({
          lastRound: { ...lastRound(settled).lastRound, extra: true },
        }),
      );
    },
  });
  kept.set("mechanaria:math-bad-last-round", JSON.stringify({ sessionId: id }));
  network.running.listen((event) => log.push(event));
  network.start({
    start: () => log.push("start"),
    wait: () => {},
    rest: () => {},
    present: () => {},
    resumeAt: () => {},
  });
  await settle();
  for (let passed = 0; passed < 20_000; passed += 50) {
    clock.advance(50);
    await settle();
  }

  expect(sent.filter(({ path }) => path === "/api/session")).toHaveLength(1);
  expect(gameErrors).toHaveLength(1);
  expect(gameErrors[0]?.message).toMatch(/not valid.*lastRound/i);
  expect(log).not.toContain("disconnected");
  expect(log).not.toContain("start");
});

it("surfaces the error and stops further spins when lookForAsked finds an unplayable settled round", async () => {
  const asked = { requestId: "request-1", bet: "100" };
  const unknownRound = structuredClone(round) as Record<string, unknown>;
  unknownRound["evaluatorVersion"] = 8;
  unknownRound["dimensions"] = { reels: 5, rows: 3 };
  const events = structuredClone(round.events) as Record<string, unknown>[];
  events.splice(events.length - 1, 0, {
    sequence: events.length - 1,
    modePath: ["base"],
    delta: "0",
    runningTotal: round.total,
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

  const answers: unknown[] = [
    session(),
    session(),
    session({
      balance: "900",
      ...lastRound(
        { outcome: "settled", balance: "900", round: unknownRound },
        "request-1",
        "100",
      ),
    }),
  ];
  const clock = createStandInClock();
  const sent: { path: string; message: Record<string, string> }[] = [];
  const failures: unknown[] = [];
  const gameErrors: Error[] = [];
  const network = createNetwork({
    clock: clock.system,
    storage: () => ({
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
    }),
    report: (failure) => failures.push(failure),
    game: {
      base: "http://localhost/",
      fingerprint: "a".repeat(64),
      mathIdentity: "math-look-unplayable",
      failed: (err) => gameErrors.push(err),
    },
    get: () => Promise.resolve(Response.json({ fingerprint: "a".repeat(64) })),
    post: (path, message) => {
      sent.push({ path, message: message as Record<string, string> });
      return Promise.resolve(answers.shift() ?? session());
    },
  });
  kept.set(
    "mechanaria:math-look-unplayable",
    JSON.stringify({ sessionId: id, asked }),
  );
  const log: string[] = [];
  network.start({
    start: ({ balance }) => log.push(`start ${balance}`),
    wait: () => log.push("wait"),
    rest: () => log.push("rest"),
    present: ({ outcome }) => log.push(`present ${outcome}`),
    resumeAt: ({ outcome }) => log.push(`resumeAt ${outcome}`),
  });
  await settle();
  // First 250 ms retry in begin(), then 500 ms first poll in lookForAsked().
  for (let passed = 0; passed < 800; passed += 50) {
    clock.advance(50);
    await settle();
  }

  expect(gameErrors).toHaveLength(1);
  expect(gameErrors[0]?.message).toMatch(/not valid.*lastRound/i);
  expect(
    JSON.parse(kept.get("mechanaria:math-look-unplayable") ?? "{}"),
  ).toEqual({ sessionId: id });
  await expect(
    network.running.call("requestRound", { bet: "100" }),
  ).rejects.toThrow();
  expect(sent.filter(({ path }) => path === "/api/spin")).toHaveLength(0);
  expect(log).toEqual(["start 1000"]);
});

it("does not disturb a new spin when a cancelled lookForAsked receives a late unplayable round", async () => {
  const asked = { requestId: "request-1", bet: "100" };
  let resolveLook: ((value: unknown) => void) | undefined;
  let sessionCalls = 0;
  const clock = createStandInClock();
  const gameErrors: Error[] = [];
  const log: string[] = [];
  const network = createNetwork({
    clock: clock.system,
    storage: () => ({
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
    }),
    report: () => {},
    game: {
      base: "http://localhost/",
      fingerprint: "a".repeat(64),
      mathIdentity: "math-look-late-unplayable",
      failed: (err) => gameErrors.push(err),
    },
    get: () => Promise.resolve(Response.json({ fingerprint: "a".repeat(64) })),
    post: (path, message) => {
      if (path === "/api/session") {
        sessionCalls += 1;
        if (sessionCalls <= 2) return Promise.resolve(session());
        return new Promise((resolve) => {
          resolveLook = resolve;
        });
      }
      const req = message as Record<string, string>;
      return Promise.resolve({
        ...settled,
        requestId: req["requestId"],
        bet: req["bet"],
      });
    },
  });
  kept.set(
    "mechanaria:math-look-late-unplayable",
    JSON.stringify({ sessionId: id, asked }),
  );
  network.start({
    start: ({ balance }) => log.push(`start ${balance}`),
    wait: () => log.push("wait"),
    rest: () => log.push("rest"),
    present: ({ outcome }) => log.push(`present ${outcome}`),
    resumeAt: ({ outcome }) => log.push(`resumeAt ${outcome}`),
  });
  await settle();
  for (let passed = 0; passed < 800; passed += 50) {
    clock.advance(50);
    await settle();
  }
  expect(resolveLook).toBeDefined();

  // Player starts a new spin, cancelling lookForAsked; spin settles cleanly.
  await network.running.call("requestRound", { bet: "200" });
  await settle();

  // Late unplayable session arrives for the cancelled lookForAsked: must be ignored.
  resolveLook?.(
    session({
      balance: "900",
      lastRound: {
        ...lastRound(settled, "request-1", "100").lastRound,
        extra: true,
      },
    }),
  );
  await settle();

  expect(gameErrors).toEqual([]);
  expect(log).toEqual(["start 1000", "wait", "present settled"]);
});
