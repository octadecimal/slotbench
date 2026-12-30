import { mustPass } from "mechanaria-engine-core/contract";
import {
  buildCheckPlan,
  checkSession,
  checkStandaloneData,
  type RecordedRound,
  type StandaloneData,
} from "mechanaria-engine-core/wire";
import { mustPayWholeUnits } from "mechanaria-round-picker-backend";
import type { readGameFolder } from "./index.ts";

export type OpenedGameFolder = Awaited<ReturnType<typeof readGameFolder>>;

const PLAY_MONEY_OPERATOR = "mechanaria-play-money-operator-backend";
const DEFAULT_SETTINGS = {
  currency: "EUR",
  language: "en",
  startBalance: "100000",
  betLevels: "100 200 500 1000",
  minimumSpinMs: 0,
  autoplay: false,
  turbo: false,
} as const;

/**
 * Validates a game folder for a standalone build using the same rules as the server:
 * play-money operator only, valid session settings and bet levels, whole minor units on
 * every round for every offered bet, and verified math pool with exact integer weights.
 */
export function prepareStandaloneData(
  opened: OpenedGameFolder,
): StandaloneData {
  const { game, page, math, rounds, fingerprint } = opened;
  const operator = game.backend.children["operator"];
  if (
    !operator ||
    !("library" in operator) ||
    operator.library !== PLAY_MONEY_OPERATOR
  ) {
    throw new Error(
      `A standalone page only supports "${PLAY_MONEY_OPERATOR}" and never takes a real-money wallet.`,
    );
  }
  const raw = operator.settings;
  const currency =
    typeof raw["currency"] === "string"
      ? raw["currency"]
      : DEFAULT_SETTINGS.currency;
  const language =
    typeof raw["language"] === "string"
      ? raw["language"]
      : DEFAULT_SETTINGS.language;
  const startBalance =
    raw["startBalance"] !== undefined
      ? String(raw["startBalance"])
      : DEFAULT_SETTINGS.startBalance;
  const betLevelsRaw = String(
    raw["betLevels"] ?? DEFAULT_SETTINGS.betLevels,
  ).trim();
  const betLevels = betLevelsRaw === "" ? [] : betLevelsRaw.split(/\s+/);
  const minimumSpinMs =
    typeof raw["minimumSpinMs"] === "number"
      ? raw["minimumSpinMs"]
      : DEFAULT_SETTINGS.minimumSpinMs;
  const autoplay =
    typeof raw["autoplay"] === "boolean"
      ? raw["autoplay"]
      : DEFAULT_SETTINGS.autoplay;
  const turbo =
    typeof raw["turbo"] === "boolean" ? raw["turbo"] : DEFAULT_SETTINGS.turbo;

  // Validates currency, language, startBalance, strictly increasing betLevels, and rules
  // using the exact wire contract checked at server start.
  const checkedSession = mustPass(
    "The standalone session settings",
    checkSession({
      sessionId: "standalone-validation-000000",
      balance: startBalance,
      currency,
      language,
      rules: {
        betLevels,
        minimumSpinMs,
        autoplay,
        turbo,
      },
    }),
  );

  // Exact server check: refuse any bet level that leaves a fraction of a cent in any round.
  mustPayWholeUnits(math, checkedSession.rules.betLevels);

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
    checkStandaloneData({
      schemaVersion: 1,
      fingerprint,
      mathIdentity: math.facts.identity,
      startBalance,
      currency: checkedSession.currency,
      language: checkedSession.language,
      rules: checkedSession.rules,
      weights: math.weights.map((w) => w.toString()),
      rounds: [...math.rounds],
      ...(checkPlan && checkPlan.moments.length > 0 && { checkPlan }),
      ...(Object.keys(namedRounds).length > 0 && {
        recordedRounds: namedRounds,
      }),
    }),
  );
}
