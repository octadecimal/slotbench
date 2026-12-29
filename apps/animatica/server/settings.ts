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
