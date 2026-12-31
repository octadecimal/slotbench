import { check, type Checked } from "../contract/index.ts";
import { checkRoundAnswerWith, checkSessionWith } from "./check-base.ts";
import type { RoundAnswer } from "./messages.ts";
import { roundProblems } from "./round-rules.ts";
import { recordedRoundSchema } from "./round.ts";

export const checkRecordedRound = (json: unknown) =>
  check(recordedRoundSchema, json, roundProblems);

export const checkRoundAnswer = (json: unknown): Checked<RoundAnswer> =>
  checkRoundAnswerWith(json, roundProblems);

export const checkSession = (json: unknown) =>
  checkSessionWith(json, roundProblems);
