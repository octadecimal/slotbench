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
import { roundProblemsBase, type RoundValidator } from "./round-rules-base.ts";

const under = (path: string, problems: readonly Problem[]) =>
  problems.map((problem) => ({ ...problem, at: `${path}/${problem.at}` }));

function answerProblems(
  answer: RoundAnswer,
  validateRound: RoundValidator,
): Problem[] {
  if (answer.outcome !== "settled") return [];
  const converted = eventsInMinorUnits(answer.round, answer.bet);
  return under("round", [
    ...validateRound(answer.round),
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

export const checkRoundAnswerWith = (
  json: unknown,
  validateRound: RoundValidator = roundProblemsBase,
): Checked<RoundAnswer> =>
  check(roundAnswerSchema, json, (answer) =>
    answerProblems(answer, validateRound),
  );

export const checkSessionWith = (
  json: unknown,
  validateRound: RoundValidator = roundProblemsBase,
) =>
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
    ...(lastRound
      ? under("lastRound", answerProblems(lastRound, validateRound))
      : []),
  ]);
