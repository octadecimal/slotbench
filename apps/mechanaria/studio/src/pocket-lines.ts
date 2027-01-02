import pocketTable from "mechanaria-pocket-lines/scene/scene.json" with { type: "json" };
import pocketMotion from "mechanaria-pocket-lines/scene/motion-88ac85d7.json" with { type: "json" };
import { mustPass } from "mechanaria-engine-core/contract";
import { checkRoundAnswer } from "mechanaria-engine-core/wire";
import manifest from "mechanaria-pocket-lines/assets/manifest.json" with { type: "json" };
import loss from "mechanaria-pocket-lines/math/rounds/loss.json" with { type: "json" };
import win from "mechanaria-pocket-lines/math/rounds/win.json" with { type: "json" };
import type { SampleRound } from "mechanaria-studio-editing/rounds";

/** What the game's library brings besides its document. Vite serves the manifest's files. */
export { manifest };
export const scenes = { "pocket-table": pocketTable };
export const motions = { "pocket-table": pocketMotion };

const bet = "100";
/** Made up, because no server is asked. The bet has left the balance of an answer. */
const session: SampleRound["session"] = {
  balance: "100000",
  currency: "USD",
  language: "en",
  rules: {
    betLevels: [bet, "200", "500", "1000"],
    minimumSpinMs: 0,
    autoplay: false,
    quickStop: false,
    turbo: false,
  },
};

/** The rounds that the math recorded for the game. */
export const rounds: readonly SampleRound[] = [
  sampleRound("win", "Two lines win", win, "100200"),
  sampleRound("loss", "Nothing wins", loss, "99900"),
];

function sampleRound(
  id: string,
  title: string,
  round: unknown,
  balance: string,
): SampleRound {
  const answer = mustPass(
    `The round "${id}"`,
    checkRoundAnswer({
      outcome: "settled",
      requestId: `sample-round-${id}`,
      bet,
      balance,
      round,
    }),
  );
  if (answer.outcome !== "settled") throw new Error("It has no round.");
  return { id, title, session, answer };
}
