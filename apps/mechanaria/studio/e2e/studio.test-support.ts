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

/** A studio of this test's own. A mode other than `edit` opens a fresh copy. */
export async function studio(mode: "walk" | "edit", file: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await start(mode, file, await freePort());
    } catch (error) {
      // Another process may take a port between finding it free and listening.
      if (attempt === 5 || !portTaken(error)) throw error;
    }
  }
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
  const remove = async (withCopy: boolean) => {
    await server?.close();
    await rm(cacheDir, { recursive: true, force: true });
    if (withCopy) await rm(copy, { recursive: true, force: true });
  };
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
