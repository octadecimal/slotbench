import { check, type Checked, type Problem } from "../contract/index.ts";
import {
  gameFingerprintSchema,
  roundAnswerSchema,
  sessionSchema,
  sessionStartSchema,
  spinRequestSchema,
  wireErrorSchema,
  type RoundAnswer,
} from "./messages.ts";
import { eventsInMinorUnits } from "./money.ts";
import { roundProblems } from "./round-rules.ts";
import { recordedRoundSchema } from "./round.ts";

const under = (path: string, problems: readonly Problem[]) =>
  problems.map((problem) => ({ ...problem, at: `${path}/${problem.at}` }));

function answerProblems(answer: RoundAnswer): Problem[] {
  if (answer.outcome !== "settled") return [];
  const converted = eventsInMinorUnits(answer.round, answer.bet);
  return under("round", [
    ...roundProblems(answer.round),
    ...(converted.ok ? [] : converted.problems),
  ]);
}

export const checkSessionStart = (json: unknown) =>
  check(sessionStartSchema, json);

export const checkSpinRequest = (json: unknown) =>
  check(spinRequestSchema, json);

export const checkWireError = (json: unknown) => check(wireErrorSchema, json);

export const checkGameFingerprint = (json: unknown) =>
  check(gameFingerprintSchema, json);

export const checkRecordedRound = (json: unknown) =>
  check(recordedRoundSchema, json, roundProblems);

export const checkRoundAnswer = (json: unknown): Checked<RoundAnswer> =>
  check(roundAnswerSchema, json, answerProblems);

export const checkSession = (json: unknown) =>
  check(sessionSchema, json, ({ rules, lastRound }) => [
    ...rules.betLevels.flatMap((level, index): Problem[] =>
      index > 0 && BigInt(level) <= BigInt(rules.betLevels[index - 1] ?? 0)
        ? [
            {
              rule: 22,
              at: `rules/betLevels/${index}`,
              message: "The levels go from the lowest to the highest.",
            },
          ]
        : [],
    ),
    ...(lastRound ? under("lastRound", answerProblems(lastRound)) : []),
  ]);
