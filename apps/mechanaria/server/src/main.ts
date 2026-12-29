// The local server, with play money. From the repository root:
//
//   node apps/mechanaria/server/src/main.ts --data .preview/mechanaria
//
// README.md in this app has every option.
import { parseArgs } from "node:util";
import { openServerGame, rehearse, rehearseCheck } from "./game-folder.ts";
import { pausableSteps } from "./pause.ts";
import { startServer } from "./start.ts";

try {
  const { values } = parseArgs({
    options: {
      data: { type: "string" },
      game: { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      rounds: { type: "string" },
      check: { type: "boolean" },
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
  if (
    (values.rounds !== undefined || values.check) &&
    (!["127.0.0.1", "::1", "localhost"].includes(values.host ?? "127.0.0.1") ||
      process.env["NODE_ENV"] === "production")
  )
    throw new Error(
      "Only a local server for trying things out can rehearse recorded rounds.",
    );

  const opened = await openServerGame(values.game);
  const { game, math, fingerprint } = opened;
  const checked = values.check ? rehearseCheck(opened) : undefined;
  const server = await startServer({
    game,
    math: checked
      ? checked.math
      : values.rounds === undefined
        ? math
        : rehearse(opened, values.rounds),
    ...(checked && {
      check: checked.plan,
      onNewSession: () => checked.reset(),
    }),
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
