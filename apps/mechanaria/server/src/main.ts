// The local server, with play money. From the repository root:
//
//   node apps/mechanaria/server/src/main.ts --data .preview/mechanaria
//
// README.md in this app has every option.
import { parseArgs } from "node:util";
import { openServerGame } from "./game-folder.ts";
import { pausableSteps } from "./pause.ts";
import { startServer } from "./start.ts";

try {
  const { values } = parseArgs({
    options: {
      data: { type: "string" },
      game: { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      "pause-after": { type: "string" },
    },
  });
  const data = values.data ?? process.env["MECHANARIA_DATA"];
  if (!data) {
    throw new Error(
      "Name the folder for the journal: --data <folder>, or MECHANARIA_DATA.",
    );
  }
  const port = Number(
    values.port ?? process.env["MECHANARIA_SERVER_PORT"] ?? 8180,
  );
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("The port is a number from 0 to 65535.");
  }
  const asked = values["pause-after"];
  const pauseAfter = pausableSteps.find((step) => step === asked);
  if (asked !== undefined && !pauseAfter) {
    throw new Error(`--pause-after is one of ${pausableSteps.join(", ")}.`);
  }

  const { game, math, fingerprint } = await openServerGame(values.game);
  const server = await startServer({
    game,
    math,
    fingerprint,
    data,
    port,
    ...(values.host !== undefined && { host: values.host }),
    ...(pauseAfter && { pauseAfter }),
    log: (line) => console.log(line),
  });
  const stop = () => {
    server.stop().catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
