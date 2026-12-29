import { createServer } from "node:http";
import process from "node:process";
import { endpoint } from "./endpoint.ts";
import { openSceneFolder } from "./scene-folder.ts";

const [, , repository, gameFolder] = process.argv;
if (!repository || !gameFolder) {
  throw new Error("Expected repository and gameFolder arguments.");
}

const store = await openSceneFolder(repository, gameFolder);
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
  process.send?.(addr.port);
});
