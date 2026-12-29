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
  if (options.check && options.check.rounds.size === 0) {
    throw new Error("Check rehearsal requires at least one recorded round.");
  }
  if (options.check) {
    for (const { round } of options.check.plan.moments) {
      if (!options.check.rounds.has(round)) {
        throw new Error(`Check rehearsal plan names unknown round "${round}".`);
      }
    }
  }

  const game = mustPass("The game", checkGame(options.game));
  const baseMath =
    options.math instanceof Uint8Array
      ? readMathPackage(options.math, game.math.identity)
      : options.math;
  const checkRounds = options.check?.rounds;
  const pickedRoundStorage = new AsyncLocalStorage<RecordedRound>();
  const checkMath: MathPackage | undefined = checkRounds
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
    : undefined;
  const libraries = registryFor(baseMath, options.wallet);
  const checkLibraries = checkMath
    ? registryFor(checkMath, options.wallet)
    : undefined;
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
    math: baseMath.facts,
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
  mustPayWholeUnits(baseMath, rules.betLevels);

  await mkdir(options.data, { recursive: true });
  const journal = await openJournal(join(options.data, "journal.ndjson"));
  let checkJournal: Awaited<ReturnType<typeof openJournal>> | undefined;
  if (options.check) {
    const checkFolder = join(options.data, "check");
    await mkdir(checkFolder, { recursive: true });
    checkJournal = await openJournal(join(checkFolder, "journal.ndjson"));
  }
  let operator: Operator | undefined;
  let checkOperator: Operator | undefined;
  let players: PlayerServer | undefined;
  try {
    const { cutShort } = journal;
    if (cutShort) {
      log(
        `The last stop cut record ${cutShort.line} short. Nobody was told of it, so it was dropped.`,
      );
    }
    await mustBeOfMath(journal.system, baseMath.facts.identity, false);
    if (checkJournal) {
      await mustBeOfMath(checkJournal.system, baseMath.facts.identity, true);
    }
    let broken = false;
    journal.running.listen((event, { reason }) => {
      if (event !== "failed") return;
      broken = true;
      log(
        `The journal could not be written: ${JSON.stringify(reason)}. No request is answered until the server is started again.`,
      );
    });
    let checkBroken = false;
    checkJournal?.running.listen((event, { reason }) => {
      if (event !== "failed") return;
      checkBroken = true;
      log(
        `The check journal could not be written: ${JSON.stringify(reason)}. No check request is answered until the server is started again.`,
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
    const runningCheck =
      checkJournal && checkLibraries
        ? createOperator({
            game,
            libraries: checkLibraries,
            systems: [checkJournal, ...shared],
            pickFailed,
          })
        : undefined;
    checkOperator = runningCheck;
    // Another wallet keeps its money elsewhere, and the journal has none of its moves.
    if (!options.wallet) {
      const { rounds, balances } = checkBooks(journal.system.records());
      log(
        `The money in the journal adds up. Sessions: ${balances.size}. Rounds: ${rounds}.`,
      );
    }

    const recovered = Promise.all([
      recover(running, log),
      ...(runningCheck ? [recover(runningCheck, log)] : []),
    ]).then(() => undefined);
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
    const checkPickedByRequest = new Map<string, RecordedRound>();
    const handleRequest = async (
      asked: Parameters<Operator["answer"]>[0],
      gone: AbortSignal,
      checkMeta?: CheckRequestMeta,
    ) => {
      const isCheckRequest = checkMeta !== undefined;
      if (stopping || (isCheckRequest ? checkBroken : broken)) {
        return unavailable;
      }
      // A spin goes on by itself, because its money may have moved.
      const limit =
        asked.for === "session" ? limitOf(time.system, gone) : undefined;
      let answer: Promise<Awaited<ReturnType<Operator["answer"]>>>;
      if (isCheckRequest && checkRounds && runningCheck) {
        if (asked.for === "spin") {
          const { sessionId, requestId } = asked.message;
          const reqKey = `${sessionId}:${requestId}`;
          let chosen = checkPickedByRequest.get(reqKey);
          if (!chosen) {
            const requestedRound = checkMeta.roundName;
            const byName =
              requestedRound !== undefined
                ? checkRounds.get(requestedRound)
                : undefined;
            if (!byName) {
              return {
                error: "bad-request" as const,
                message: `Unknown check round "${requestedRound ?? ""}".`,
              };
            }
            chosen = byName;
            checkPickedByRequest.set(reqKey, chosen);
          }
          answer = pickedRoundStorage.run(chosen, () =>
            runningCheck.answer(asked, limit?.end),
          );
        } else {
          answer = runningCheck.answer(asked, limit?.end);
        }
      } else {
        answer = running.answer(asked, limit?.end);
      }
      requests.add(answer);
      try {
        const body = await answer;
        // What it read may be older than what the journal holds.
        return (isCheckRequest ? checkBroken : broken) ? unavailable : body;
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
      runningCheck?.stop();
      await listening.cutOff();
      await closed;
      await journal.close();
      await checkJournal?.close();
      log("Stopped.");
    };
    return {
      url: listening.url,
      recovered,
      stop: () => (stopped ??= stop()),
    };
  } catch (error) {
    operator?.stop();
    checkOperator?.stop();
    const closed = players?.close();
    await players?.cutOff();
    await closed;
    await journal.close();
    await checkJournal?.close();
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
