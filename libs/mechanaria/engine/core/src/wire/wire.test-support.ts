import type { z } from "zod";
import type { Checked, Problem } from "../contract/index.ts";
import { checkMathFacts, mathFactsSchema } from "../math/index.ts";
import {
  checkGameFingerprint,
  checkRecordedRound,
  checkRoundAnswer,
  checkSession,
  checkSessionStart,
  checkSpinRequest,
  checkWireError,
  gameFingerprintSchema,
  recordedRoundSchema,
  roundAnswerSchema,
  sessionSchema,
  sessionStartSchema,
  spinRequestSchema,
  wireErrorSchema,
} from "./index.ts";

interface Kind {
  readonly schema: z.ZodType;
  readonly problems: (json: unknown) => readonly Problem[];
}

const kind = (
  schema: z.ZodType,
  check: (json: unknown) => Checked<unknown>,
): Kind => ({
  schema,
  problems(json) {
    const checked = check(json);
    return checked.ok ? [] : checked.problems;
  },
});

/** Each document that crosses between the apps, by the name of its schema file. */
export const wire: Readonly<Record<string, Kind>> = {
  "game-fingerprint": kind(gameFingerprintSchema, checkGameFingerprint),
  "session-start": kind(sessionStartSchema, checkSessionStart),
  session: kind(sessionSchema, checkSession),
  "spin-request": kind(spinRequestSchema, checkSpinRequest),
  "round-answer": kind(roundAnswerSchema, checkRoundAnswer),
  "recorded-round": kind(recordedRoundSchema, checkRecordedRound),
  error: kind(wireErrorSchema, checkWireError),
  "math-facts": kind(mathFactsSchema, checkMathFacts),
};
