// A studio of a test's own, with a game file that no other test uses.
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { createServer, type ViteDevServer } from "vite";

export const app = join(import.meta.dirname, "..");
export const repository = join(app, "../../..");
/** The game's own file. A test reads and copies it, and never writes it. */
export const gameFile = join(
  repository,
  "libs/mechanaria/games/pocket-lines/game.json",
);

export async function freePort(): Promise<number> {
  const server = createNetServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  await once(server, "close");
  if (!address || typeof address === "string") throw new Error("No port");
  return address.port;
}

/** Whether a server could not start because something else had taken its port. */
const portTaken = (error: unknown) =>
  error instanceof Error &&
  (("code" in error && error.code === "EADDRINUSE") ||
    error.message.includes("already in use"));

/** Starts something on a free port, and on another one if that was taken meanwhile. */
export async function onFreePort<Started>(
  start: (port: number) => Promise<Started>,
): Promise<Started> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await start(await freePort());
    } catch (error) {
      if (attempt === 5 || !portTaken(error)) throw error;
    }
  }
}

/** Runs every one, the last first, also after one fails. Then rejects with the first failure. */
export async function runAll(stops: readonly (() => Promise<unknown>)[]) {
  const failures: unknown[] = [];
  for (const stop of [...stops].reverse()) {
    try {
      await stop();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
}

/** A studio of this test's own. A mode other than `edit` opens a fresh copy. */
export async function studio(mode: "walk" | "edit", file: string) {
  return onFreePort((port) => start(mode, file, port));
}

async function start(mode: "walk" | "edit", file: string, port: number) {
  const settings = {
    MECHANARIA_STUDIO_PORT: undefined,
    MECHANARIA_STUDIO_EDIT_PORT: undefined,
    MECHANARIA_STUDIO_TRY_PORT: undefined,
    MECHANARIA_STUDIO_FILE: file,
    [mode === "edit"
      ? "MECHANARIA_STUDIO_EDIT_PORT"
      : "MECHANARIA_STUDIO_PORT"]: String(port),
  };
  const before = Object.keys(settings).map((key) => [key, process.env[key]]);
  const set = (entries: [string, string | undefined][]) => {
    for (const [key, value] of entries) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  // Where this server's copy of the game and its cache are.
  const copy = join(app, ".copy", String(port));
  const cacheDir = join(app, "node_modules/.vite", `walk-${mode}-${port}`);
  let server: ViteDevServer | undefined;
  const remove = (withCopy: boolean) =>
    runAll([
      async () => {
        if (withCopy) await rm(copy, { recursive: true, force: true });
      },
      () => rm(cacheDir, { recursive: true, force: true }),
      async () => server?.close(),
    ]);
  set(Object.entries(settings));
  try {
    server = await createServer({
      root: app,
      mode,
      cacheDir,
      logLevel: "warn",
    });
    await server.listen();
    return {
      url: `http://127.0.0.1:${port}/`,
      close: () => remove(mode !== "edit"),
    };
  } catch (error) {
    // A port that was taken before the copy was made has another server's copy.
    const others = !server && portTaken(error);
    await remove(mode !== "edit" && !others);
    throw error;
  } finally {
    set(
      before.map(([key, value]): [string, string | undefined] => [
        String(key),
        value,
      ]),
    );
  }
}
