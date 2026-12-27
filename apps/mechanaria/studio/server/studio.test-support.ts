import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { request as send, type IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { createServer } from "vite";
import { onTestFinished, vi } from "vitest";
import { gameFile, type GameFileOptions } from "./index.ts";

// These tests start real servers and write real files, which takes a busy machine longer
// than the usual five seconds.
vi.setConfig({ testTimeout: 30_000 });

/** The engine's copy of Pocket Lines, which the game's test keeps equal to the game. */
export const sample = join(
  import.meta.dirname,
  "../../../../libs/mechanaria/engine/core/schemas/samples/valid/games/pocket-lines.json",
);

/** The sample's text with one kind of line ending, whatever Git checked out. */
export async function sampleText(ending: "\n" | "\r\n" = "\n") {
  const read = await readFile(sample, "utf8");
  return read.replaceAll("\r\n", "\n").replaceAll("\n", ending);
}

/** A folder of its own that is deleted after the test. */
export async function temporaryFolder() {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "studio-")));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** Whether this machine lets a program link to a file. Windows often does not. */
export const canLinkFiles = await (async () => {
  const folder = await mkdtemp(join(tmpdir(), "studio-link-"));
  try {
    await symlink(sample, join(folder, "link"), "file");
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EPERM") {
      return false;
    }
    throw error;
  } finally {
    await rm(folder, { recursive: true });
  }
})();

/** A small repository with one game, at `games/game.json`. */
export async function makeRepository(content?: string) {
  const repository = await temporaryFolder();
  const file = join(repository, "games", "game.json");
  await mkdir(join(repository, "games"));
  if (content === undefined) await copyFile(sample, file);
  else await writeFile(file, content);
  return { repository, file, copies: join(repository, "copies") };
}

/** Starts Vite with the endpoint and nothing else of the studio. */
export async function startServer(
  options: Omit<GameFileOptions, "listensOn">,
  host: string | boolean = "127.0.0.1",
  port = 0,
) {
  const server = await createServer({
    configFile: false,
    root: options.repository,
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true },
    plugins: [gameFile({ ...options, listensOn: { setting: "NONE", port } })],
    server: { host, port, strictPort: true, watch: null },
  });
  onTestFinished(() => server.close());
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") {
    throw new Error("The server has no port.");
  }
  return { server, address, port: address.port };
}

export interface Request {
  readonly method?: string;
  readonly path?: string;
  /** Replaces the headers that the studio's own page would send. */
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly body?: string;
}

/** Sends a request as the studio's page does, except for what the test changes. */
export async function ask(port: number, request: Request = {}) {
  const { method = "GET", path = "/game-file", body } = request;
  const own = {
    host: `127.0.0.1:${port}`,
    ...(["GET", "HEAD", "OPTIONS"].includes(method)
      ? {}
      : {
          origin: `http://127.0.0.1:${port}`,
          "content-type": "application/json",
        }),
    ...request.headers,
  };
  const headers = Object.entries(own).filter(
    (header): header is [string, string] => header[1] !== undefined,
  );
  return new Promise<{
    status: number | undefined;
    headers: IncomingHttpHeaders;
    body: string;
  }>((resolve, reject) => {
    const sent = send(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: Object.fromEntries(headers),
      },
      (response) => {
        text(response).then((body) => {
          const { statusCode: status, headers } = response;
          resolve({ status, headers, body });
        }, reject);
      },
    );
    sent.on("error", reject);
    sent.end(body);
  });
}

/**
 * Sends the parts as they are and keeps the connection open, for what Node's own client
 * does not send. Gives everything that the server answers until it closes.
 */
export async function askRaw(port: number, ...parts: readonly string[]) {
  const socket = connect(port, "127.0.0.1");
  for (const part of parts) socket.write(part);
  return text(socket);
}
