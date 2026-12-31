import { createClock } from "mechanaria-engine-backend/systems/clock";
import { createRandom } from "mechanaria-engine-backend/systems/random";
import {
  mustPass,
  type ModuleLibrary,
  type Registry,
  type RunningSystem,
} from "mechanaria-engine-core/contract";
import { checkGame, type Game } from "mechanaria-engine-core/document";
import { gameCheck } from "mechanaria-engine-core/game-check";
import { buildGraph, resolveGraph } from "mechanaria-engine-core/graph";
import {
  createHttpRequest,
  http,
} from "mechanaria-engine-core/systems/backend/http";
import {
  random,
  type Random,
} from "mechanaria-engine-core/systems/backend/random";
import {
  runStorage,
  storage,
} from "mechanaria-engine-core/systems/backend/storage";
import { clock, type Clock } from "mechanaria-engine-core/systems/clock";
import {
  buildCheckPlan,
  checkStandaloneData,
  sessionRulesSchema,
  type RecordedRound,
  type SessionRules,
  type StandaloneData,
} from "mechanaria-engine-core/wire";
import { playMoneyOperator } from "mechanaria-play-money-operator-backend";
import {
  createRoundPicker,
  mustPayWholeUnits,
  type MathPackage,
} from "mechanaria-round-picker-backend";
import { roundStore } from "mechanaria-round-store-backend";
import { session } from "mechanaria-session-backend";
import { wallet as playMoney } from "mechanaria-wallet-backend";
import type { readGameFolder } from "./index.ts";

export type OpenedGameFolder = Awaited<ReturnType<typeof readGameFolder>>;

const PLAY_MONEY_OPERATOR = "mechanaria-play-money-operator-backend";

/** Every backend module and group library shared by the server and standalone build checks. */
export function backendRegistryFor(
  math: Pick<MathPackage, "pick">,
  wallet: ModuleLibrary = playMoney,
): Registry {
  return [
    session,
    wallet,
    createRoundPicker(math),
    roundStore,
    playMoneyOperator,
  ];
}

export interface ValidatedBackendGame {
  readonly game: Game;
  readonly libraries: Registry;
  readonly rules: SessionRules;
  readonly currency: string;
  readonly language: string;
  readonly startBalance: string;
}

/**
 * Validates a game's backend document, operator settings, session rules, and whole-minor-unit
 * payouts using the exact module descriptors and runtime checks of the server.
 */
export function validateBackendGame(options: {
  readonly game: unknown;
  readonly math: MathPackage;
  readonly wallet?: ModuleLibrary | undefined;
  readonly clock?: RunningSystem<Clock> | undefined;
  readonly random?: RunningSystem<Random> | undefined;
  readonly log?: ((line: string) => void) | undefined;
}): ValidatedBackendGame {
  const { math, wallet, log = () => {} } = options;
  const game = mustPass("The game", checkGame(options.game));
  const libraries = backendRegistryFor(math, wallet);
  const world = {
    libraries,
    systems: [storage, clock, random, http].map(({ descriptor }) => descriptor),
    engineFields: {},
  };
  const { errors, warnings } = gameCheck({
    game,
    side: "backend",
    world,
    math: math.facts,
  });
  for (const { at, message } of warnings) log(`Warning, at ${at}: ${message}`);
  if (errors.length > 0) {
    const lines = errors.map(({ at, message }) => `- ${at}: ${message}`);
    throw new Error(["The game cannot run.", ...lines].join("\n"));
  }

  const time = options.clock ?? createClock();
  const rand = options.random ?? createRandom();
  const graph = mustPass(
    "The backend of the game",
    buildGraph({
      game,
      side: "backend",
      libraries,
      systems: [
        runStorage([], () => Promise.resolve()),
        time,
        rand,
        createHttpRequest({ for: "session", message: {} }, () => {}),
      ],
      engineFields: {},
      report(failure) {
        throw failure;
      },
    }),
  );
  let rules: SessionRules;
  try {
    const operatorTarget = graph.scope.targets["operator"];
    const sessionTarget = graph.scope.targets["operator.session"];
    if (!operatorTarget || !sessionTarget) {
      throw new Error(
        'The backend of the game has no operator with a session. Name its group "operator".',
      );
    }
    rules = sessionRulesSchema.parse(sessionTarget.running.read("rules"));
  } finally {
    graph.stop();
  }

  mustPayWholeUnits(math, rules.betLevels);

  const resolved = resolveGraph(game, "backend", world, {});
  const operatorGroup = resolved.top.children["operator"];
  const sessionModule =
    operatorGroup && "children" in operatorGroup
      ? operatorGroup.children["session"]
      : undefined;
  if (!sessionModule || !("settings" in sessionModule)) {
    throw new Error(
      'The backend of the game has no operator with a session. Name its group "operator".',
    );
  }
  return {
    game,
    libraries,
    rules,
    currency: String(sessionModule.settings["currency"]),
    language: String(sessionModule.settings["language"]),
    startBalance: String(sessionModule.settings["startBalance"]),
  };
}

/**
 * Validates a game folder for a standalone build using the exact same backend checks as
 * the server: play-money operator only, descriptor-checked session settings, valid bet
 * levels, whole minor units on every round for every offered bet, and verified math pool.
 */
export function prepareStandaloneData(
  opened: OpenedGameFolder,
): StandaloneData {
  const { page, math, rounds, fingerprint } = opened;
  const rawOperator = opened.game.backend.children["operator"];
  if (
    !rawOperator ||
    !("library" in rawOperator) ||
    rawOperator.library !== PLAY_MONEY_OPERATOR
  ) {
    throw new Error(
      `A standalone page only supports "${PLAY_MONEY_OPERATOR}" and never takes a real-money wallet.`,
    );
  }

  const validated = validateBackendGame({ game: opened.game, math });

  const checkPlan = rounds.size > 0 ? buildCheckPlan(rounds.keys()) : undefined;
  const namedRounds: Record<string, RecordedRound> = {};
  if (checkPlan) {
    for (const { round } of checkPlan.moments) {
      const found = rounds.get(round);
      if (!found) {
        throw new Error(`Check plan names unknown recorded round "${round}".`);
      }
      namedRounds[round] = found;
    }
  }
  for (const button of page?.recordedRounds ?? []) {
    const found = rounds.get(button.round);
    if (!found) {
      throw new Error(
        `page.json names unknown recorded round "${button.round}".`,
      );
    }
    namedRounds[button.round] = found;
  }

  return mustPass(
    "The standalone game data",
    checkStandaloneData(
      {
        schemaVersion: 1,
        fingerprint,
        mathIdentity: math.facts.identity,
        startBalance: validated.startBalance,
        currency: validated.currency,
        language: validated.language,
        rules: validated.rules,
        weights: math.weights.map((w) => w.toString()),
        rounds: [...math.rounds],
        ...(checkPlan && checkPlan.moments.length > 0 && { checkPlan }),
        ...(Object.keys(namedRounds).length > 0 && {
          recordedRounds: namedRounds,
        }),
      },
      math.facts.grid,
      math.facts.events,
    ),
  );
}
