import { join, resolve } from "node:path";
import process from "node:process";

const app = join(import.meta.dirname, "..");

export const repository = join(app, "../..");
/** Where fresh dev copies go. Git, Nx and Prettier ignore it. */
export const copies = join(app, ".copy");

/** The game folder that Animatica opens by default. */
export function configuredGameFolder(): string {
  return resolve(
    repository,
    process.env["ANIMATICA_GAME_FOLDER"] ||
      "libs/mechanaria/games/pocket-lines",
  );
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * The image host origin read from ANIMATICA_PICTURE_MAKER.
 * Must be a bare loopback http(s) origin with no credentials, path, query, or hash.
 * Returns undefined when unset; throws a plain sentence for any non-loopback or invalid value.
 */
export function configuredPictureMaker(
  raw: string | undefined = process.env["ANIMATICA_PICTURE_MAKER"],
): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `ANIMATICA_PICTURE_MAKER is "${trimmed}". Give a local loopback address such as http://127.0.0.1:8188.`,
    );
  }
  const barePath = parsed.pathname === "" || parsed.pathname === "/";
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    !barePath ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      `ANIMATICA_PICTURE_MAKER is "${trimmed}". Only a local loopback address (127.0.0.1, localhost, or [::1]) with no path is allowed.`,
    );
  }
  return parsed.origin;
}

/** The port of a command, and the setting that moves it. */
export interface CommandPort {
  readonly setting: string;
  readonly port: number;
}

/**
 * No two commands may share a port: a port that was once shared for `dev`
 * must never be reached by `edit`.
 */
export function ports() {
  const all = {
    dev: portOf("ANIMATICA_PORT", 5293),
    edit: portOf("ANIMATICA_EDIT_PORT", 5294),
  };
  if (all.dev.port === all.edit.port) {
    throw new Error(
      `dev and edit have the same port, ${all.dev.port.toString()}. Give each its own.`,
    );
  }
  return all;
}

function portOf(setting: string, standard: number): CommandPort {
  const text = process.env[setting];
  if (!text) return { setting, port: standard };
  const port = /^[0-9]{1,5}$/.test(text) ? Number(text) : 0;
  if (port < 1 || port > 65535) {
    throw new Error(`${setting} is "${text}". Give a port from 1 to 65535.`);
  }
  return { setting, port };
}

/**
 * Every folder Vite is allowed to serve to the page.
 * Neither `server/` nor `.copy/` nor the whole repository is listed.
 */
export const served = [
  ...["index.html", "src", "e2e", "node_modules"].map((path) =>
    join(app, path),
  ),
  join(repository, "node_modules"),
  join(repository, "libs/animatica/document"),
  join(repository, "libs/shared/motion"),
  join(repository, "libs/shared/scene"),
  join(repository, "libs/shared/ui/src"),
];
