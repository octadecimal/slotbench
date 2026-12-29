import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { RecordedRound } from "mechanaria-engine-core/wire";
import { createClock } from "mechanaria-engine-backend/systems/clock";
import {
  servePlayers,
  type CheckRequestMeta,
  type PlayerServer,
} from "mechanaria-engine-backend/systems/http";
import { createRandom } from "mechanaria-engine-backend/systems/random";
import { openJournal } from "mechanaria-engine-backend/systems/storage";
import {
  mustPass,
  type ModuleLibrary,
  type RunningSystem,
} from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { gameCheck } from "mechanaria-engine-core/game-check";
import { http } from "mechanaria-engine-core/systems/backend/http";
import {
  random,
  type Random,
} from "mechanaria-engine-core/systems/backend/random";
import {
  runStorage,
  storage,
  type Storage,
} from "mechanaria-engine-core/systems/backend/storage";
import { clock, type Clock } from "mechanaria-engine-core/systems/clock";
import {
  mustPayWholeUnits,
  readMathPackage,
  type MathPackage,
} from "mechanaria-round-picker-backend";
import { checkBooks } from "./check-books.ts";
import type { CheckRehearsal } from "./game-folder.ts";
import { later } from "./later.ts";
import { createOperator, type Operator } from "./operator.ts";
import { pauseAfter, type PausableStep } from "./pause.ts";
import { registryFor } from "./registry.ts";

export interface ServerOptions {
  /** A game document. */
  readonly game: unknown;
  /** The math package's archive. A test can give rounds of its own instead. */
  readonly math: Uint8Array | MathPackage;
  readonly fingerprint?: string;
  /** The folder of the journal. It belongs to one server, which makes it if need be. */
  readonly data: string;
  /** This machine alone, unless another is named. */
  readonly host?: string;
  /** 0 takes any free one. */
  readonly port?: number;
  /** Takes one line for each thing worth knowing. None holds a session's id. */
  readonly log?: (line: string) => void;
  /** Holds a round after a step, so that a person can stop the server there. */
  readonly pauseAfter?: PausableStep;
  /**
   * Local `--check` rehearsal: bundles plan and recorded rounds together so a server
   * can never advertise check mode while running ordinary math.
   */
  readonly check?: CheckRehearsal;
  /** For tests: a wallet that fails, and systems that a test controls. */
  readonly wallet?: ModuleLibrary;
  readonly clock?: RunningSystem<Clock>;
  readonly random?: RunningSystem<Random>;
}

export interface RunningServer {
  readonly url: string;
  /** Resolves once every round that the last stop left open is closed. */
  readonly recovered: Promise<void>;
  /**
   * Gives running requests a few seconds. What is not done by then is left for the next
   * start. The journal is free afterwards.
   */
  stop(): Promise<void>;
}

/** How long a start waits for open rounds before it takes requests. */
const recoveryWaitMs = 1000;
/** How long a stop waits for running requests. */
const stopWaitMs = 5000;

/** How long a session start may take. It waits for the wallet. */
const sessionLimitMs = 5000;

const unavailable = { error: "unavailable", message: "Try again later." };
const loopback = ["127.0.0.1", "::1", "localhost"];

/** Starts a server, or rejects with the reason and leaves nothing running. */
export async function startServer(
  options: ServerOptions,
): Promise<RunningServer> {
  const { host = "127.0.0.1", port = 8180, log = () => {} } = options;
  if (
    options.pauseAfter &&
    (!loopback.includes(host) || process.env["NODE_ENV"] === "production")
  ) {
    throw new Error("Only a local server for trying things out can pause.");
  }
  if (
    options.check &&
    (!loopback.includes(host) || process.env["NODE_ENV"] === "production")
  ) {
    throw new Error(
      "Only a local server for trying things out can rehearse recorded rounds.",
    );
  }
  if (options.check && options.check.picks.length === 0) {
    throw new Error("Check rehearsal requires at least one recorded round.");
  }

  const game = mustPass("The game", checkGame(options.game));
  const baseMath =
    options.math instanceof Uint8Array
      ? readMathPackage(options.math, game.math.identity)
      : options.math;
  const checkPicks = options.check?.picks;
  const pickedRoundStorage = new AsyncLocalStorage<RecordedRound>();
  const math: MathPackage = checkPicks
    ? {
        ...baseMath,
        pick() {
          const chosen = pickedRoundStorage.getStore();
          if (!chosen) {
            throw new Error(
              "Check math can only pick inside a /api/check/spin request.",
            );
          }
          return chosen;
        },
      }
    : baseMath;
  const libraries = registryFor(math, options.wallet);
  const { errors, warnings } = gameCheck({
    game,
    side: "backend",
    world: {
      libraries,
      systems: [storage, clock, random, http].map(
        ({ descriptor }) => descriptor,
      ),
      engineFields: {},
    },
    math: math.facts,
  });
  for (const { at, message } of warnings) log(`Warning, at ${at}: ${message}`);
  if (errors.length > 0) {
    const lines = errors.map(({ at, message }) => `- ${at}: ${message}`);
    throw new Error(["The game cannot run.", ...lines].join("\n"));
  }

  const time = options.clock ?? createClock();
  const shared = [time, options.random ?? createRandom()];
  const pickFailed = (reason: string) =>
    log(`A pick failed, and its bet is given back: ${reason}`);
  // On no records at all, so that a wrong setting is found before anything is made.
  const { rules } = createOperator({
    game,
    libraries,
    systems: [runStorage([], () => Promise.resolve()), ...shared],
    pickFailed,
  });
  mustPayWholeUnits(math, rules.betLevels);

  const journalFolder = options.check
    ? join(options.data, "check")
    : options.data;
  await mkdir(journalFolder, { recursive: true });
  const journal = await openJournal(join(journalFolder, "journal.ndjson"));
  let operator: Operator | undefined;
  let players: PlayerServer | undefined;
  try {
    const { cutShort } = journal;
    if (cutShort) {
      log(
        `The last stop cut record ${cutShort.line} short. Nobody was told of it, so it was dropped.`,
      );
    }
    await mustBeOfMath(
      journal.system,
      math.facts.identity,
      options.check !== undefined,
    );
    let broken = false;
    journal.running.listen((event, { reason }) => {
      if (event !== "failed") return;
      broken = true;
      log(
        `The journal could not be written: ${JSON.stringify(reason)}. No request is answered until the server is started again.`,
      );
    });
    const paused = later<undefined>();
    const held = options.pauseAfter
      ? pauseAfter(options.pauseAfter, journal, () => {
          log(
            `Paused after "${options.pauseAfter}". Stop the server now, with Ctrl+C.`,
          );
          paused.resolve(undefined);
        })
      : journal;

    const running = createOperator({
      game,
      libraries,
      systems: [held, ...shared],
      pickFailed,
    });
    operator = running;
    // Another wallet keeps its money elsewhere, and the journal has none of its moves.
    if (!options.wallet) {
      const { rounds, balances } = checkBooks(journal.system.records());
      log(
        `The money in the journal adds up. Sessions: ${balances.size}. Rounds: ${rounds}.`,
      );
    }

    const recovered = recover(running, log);
    // A failure before the first request stops the start. A later one is only told.
    const isDone = await Promise.race([
      recovered.then(() => true),
      wait(recoveryWaitMs).then(() => false),
    ]);
    let stopping = false;
    if (!isDone) {
      log(
        "An open round is not closed yet, so its session cannot spin. If the wallet does not answer, it is asked again until it does.",
      );
      recovered.catch((failure: unknown) => {
        if (stopping) return;
        log(`An open round could not be closed. ${reasonOf(failure)}`);
      });
    }

    const requests = new Set<Promise<unknown>>();
    const checkSessionCursors = new Map<string, number>();
    const checkPickedByRequest = new Map<string, RecordedRound>();
    const handleRequest = async (
      asked: Parameters<Operator["answer"]>[0],
      gone: AbortSignal,
      checkMeta?: CheckRequestMeta,
    ) => {
      if (broken || stopping) return unavailable;
      // A spin goes on by itself, because its money may have moved.
      const limit =
        asked.for === "session" ? limitOf(time.system, gone) : undefined;
      let answer: Promise<Awaited<ReturnType<Operator["answer"]>>>;
      if (checkPicks && asked.for === "spin") {
        const { sessionId, requestId } = asked.message;
        const reqKey = `${sessionId}:${requestId}`;
        let chosen = checkPickedByRequest.get(reqKey);
        if (!chosen) {
          const explicit = checkMeta?.momentIndex;
          if (
            explicit !== undefined &&
            explicit >= 0 &&
            explicit < checkPicks.length
          ) {
            chosen = checkPicks[explicit]!;
            checkSessionCursors.set(sessionId, explicit + 1);
          } else {
            const cursor = checkSessionCursors.get(sessionId) ?? 0;
            chosen = checkPicks[cursor % checkPicks.length]!;
            checkSessionCursors.set(sessionId, cursor + 1);
          }
          checkPickedByRequest.set(reqKey, chosen);
        }
        answer = pickedRoundStorage.run(chosen, () =>
          running.answer(asked, limit?.end),
        );
      } else {
        answer = running.answer(asked, limit?.end);
      }
      requests.add(answer);
      try {
        const body = await answer;
        if (
          checkPicks &&
          asked.for === "session" &&
          asked.message.sessionId === undefined &&
          body !== null &&
          typeof body === "object" &&
          !Array.isArray(body) &&
          "sessionId" in body &&
          typeof body.sessionId === "string"
        ) {
          checkSessionCursors.set(body.sessionId, 0);
        }
        // What it read may be older than what the journal holds.
        return broken ? unavailable : body;
      } catch (failure) {
        if (gone.aborted && limit) return unavailable;
        throw failure;
      } finally {
        limit?.callOff();
        requests.delete(answer);
      }
    };
    const listening = await servePlayers({
      host,
      port,
      ...(options.fingerprint !== undefined && {
        fingerprint: options.fingerprint,
      }),
      ...(options.check !== undefined && {
        check: options.check.plan,
        answerCheck: (asked, gone, meta) => handleRequest(asked, gone, meta),
      }),
      answer: (asked, gone) => handleRequest(asked, gone),
      report: (failure) =>
        log(
          `A request was not answered. ${reasonOf(failure)} If it had a round, the next start finishes it.`,
        ),
    });
    players = listening;
    log(`Listening on ${listening.url}`);

    let stopped: Promise<void> | undefined;
    const stop = async () => {
      stopping = true;
      const closed = listening.close();
      const finished = Promise.allSettled([...requests]);
      await Promise.race([finished, paused.promise, wait(stopWaitMs)]);
      running.stop();
      await listening.cutOff();
      await closed;
      await journal.close();
      log("Stopped.");
    };
    return {
      url: listening.url,
      recovered,
      stop: () => (stopped ??= stop()),
    };
  } catch (error) {
    operator?.stop();
    const closed = players?.close();
    await players?.cutOff();
    await closed;
    await journal.close();
    throw error;
  }
}

/**
 * Writes into a new journal which math its rounds are of, before anything else. An open
 * round must never be finished with the rounds of other math.
 */
async function mustBeOfMath(
  journal: Storage,
  identity: string,
  isCheck = false,
) {
  const [first] = journal.records();
  if (!first) {
    await journal.append({
      module: "server",
      version: 1,
      math: identity,
      ...(isCheck && { check: true }),
    });
    return;
  }
  if (
    first.module === "server" &&
    first["math"] === identity &&
    Boolean(first["check"]) === isCheck
  ) {
    return;
  }
  throw new Error(
    isCheck
      ? "This journal does not belong to check mode for this math. Name another --data folder."
      : "This journal belongs to other math, or does not say to which. Name another --data folder for this game.",
  );
}

/**
 * Ends a session start that takes too long or whose client went away. It only reads, or
 * makes a session that nobody has heard of, so it can always be sent again.
 */
function limitOf(time: Clock, gone: AbortSignal) {
  const end = new AbortController();
  const leave = () => end.abort(new Error("The client went away."));
  gone.addEventListener("abort", leave, { once: true });
  if (gone.aborted) leave();
  const callOff = time.after(sessionLimitMs, () =>
    end.abort(new Error("The wallet took too long to answer a session start.")),
  );
  return { end: end.signal, callOff };
}

/** Finishes every open round from its last step, side by side. */
async function recover(operator: Operator, log: (line: string) => void) {
  const found = await operator.unfinished();
  if (found.length === 0) return;
  log(`Rounds that the last stop left open: ${found.length}.`);
  await Promise.all(
    found.map(async (round) => {
      await operator.finish(round);
      log(
        `Round ${round.round} is closed. It had stopped after "${round.step}".`,
      );
    }),
  );
}

/** A wait that keeps no process alive. */
const wait = (ms: number) =>
  new Promise<void>((resolve) => void setTimeout(resolve, ms).unref());

const reasonOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);
