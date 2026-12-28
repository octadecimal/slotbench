// The real server, with what a browser test decides in advance:
//
//   node played.test-support.ts --data <folder> --port <number> [--rounds loss,win]
//     [--seed <number>] [--balance <money>] [--pause-after <step>]
//
// Without `--rounds` it picks as the package says, from a source that the seed fixes.
// With it, a pick fails once they are played.
import { parseArgs } from "node:util";
import { createStandInRandom } from "mechanaria-engine-core/systems/backend/random/stand-in";
import { openServerGame, recordedRound } from "./game-folder.ts";
import { pausableSteps } from "./pause.ts";
import { startServer } from "./start.ts";

const { values } = parseArgs({
  options: {
    data: { type: "string", default: "" },
    game: { type: "string" },
    port: { type: "string", default: "" },
    rounds: { type: "string" },
    seed: { type: "string" },
    balance: { type: "string", default: "100000" },
    "pause-after": { type: "string" },
  },
});
const { game, math, rounds, fingerprint } = await openServerGame(values.game);
const operator = game.backend.children["operator"];
if (!operator || !("library" in operator))
  throw new Error("The game needs an operator.");
const picks = values.rounds
  ?.split(",")
  .map((name) => recordedRound(rounds, name));
const pauseAfter = pausableSteps.find((one) => one === values["pause-after"]);

await startServer({
  game: {
    ...game,
    backend: {
      ...game.backend,
      children: {
        ...game.backend.children,
        operator: {
          ...operator,
          settings: { ...operator.settings, startBalance: values.balance },
        },
      },
    },
  },
  fingerprint,
  math: picks
    ? {
        ...math,
        pick() {
          const round = picks.shift();
          if (!round)
            throw new Error("There are no more recorded rounds to play.");
          return round;
        },
      }
    : math,
  data: values.data,
  port: Number(values.port),
  ...(values.seed && { random: createStandInRandom(Number(values.seed)) }),
  ...(pauseAfter && { pauseAfter }),
  log: (line) => console.log(line),
});
