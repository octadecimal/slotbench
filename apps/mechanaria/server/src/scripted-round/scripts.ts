import { createHash } from "node:crypto";
import type { Json } from "mechanaria-engine-core/contract";
import { openServerGame, recordedRound } from "../game-folder.ts";

/** One round whose every turn is known, so that each run records the same. */
export interface Script {
  /** What the session has before the round. */
  readonly start: string;
  /** What is picked. Without it, the pick fails. */
  readonly pick?: Json;
}

/** The four ways in which a round can go. The bet is 250. */
const { rounds } = await openServerGame();
const win = recordedRound(rounds, "win");
const loss = recordedRound(rounds, "loss");
export const scripts = {
  win: { start: "1000", pick: win },
  "win of zero": { start: "1000", pick: loss },
  refused: { start: "100", pick: win },
  voided: { start: "1000" },
} as const satisfies Record<string, Script>;
export type ScriptName = keyof typeof scripts;

export const bet = "250";
export const request = "scripted-round";

/** Records hold this in place of the session's id. */
export const session = `sha256:${createHash("sha256").update("a scripted session").digest("hex")}`;
