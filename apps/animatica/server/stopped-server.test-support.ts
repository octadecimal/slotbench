import { createServer } from "node:http";
import process from "node:process";
import { endpoint } from "./endpoint.ts";
import { openSceneFolder, type SaveStep } from "./scene-folder.ts";

const [, , repository, gameFolder, pauseAfterStep] = process.argv;
if (!repository || !gameFolder) {
  throw new Error("Expected repository and gameFolder arguments.");
}

const store = await openSceneFolder(repository, gameFolder, {
  ...(pauseAfterStep
    ? {
        afterStep: async (step: SaveStep) => {
          if (step === pauseAfterStep) {
            process.send?.({ type: "paused", step });
            await new Promise<void>(() => undefined);
          }
        },
      }
    : {}),
});
const handle = endpoint(store, () => undefined);
const server = createServer((req, res) => {
  handle(req, res, () => {
    res.writeHead(404).end();
  });
});

server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Server did not bind.");
  }
  process.send?.({ type: "ready", port: addr.port });
});
