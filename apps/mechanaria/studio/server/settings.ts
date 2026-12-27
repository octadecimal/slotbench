import { join, resolve } from "node:path";
import process from "node:process";

const app = join(import.meta.dirname, "..");

export const repository = join(app, "../../..");
/** Where the copies go. Git, Nx and Prettier ignore it. */
export const copies = join(app, ".copy");

/** The game that the studio opens. */
export const file = resolve(
  repository,
  process.env["MECHANARIA_STUDIO_FILE"] ||
    "libs/mechanaria/games/pocket-lines/game.json",
);

/** The port of a command, and the setting that moves it. */
export interface CommandPort {
  readonly setting: string;
  readonly port: number;
}

/**
 * No two commands may have the same port: where a shared `dev` was, the address would
 * still be shared when `edit` starts there.
 */
export function ports() {
  const all = {
    dev: portOf("MECHANARIA_STUDIO_PORT", 5283),
    edit: portOf("MECHANARIA_STUDIO_EDIT_PORT", 5284),
    "try-save": portOf("MECHANARIA_STUDIO_TRY_PORT", 5285),
  };
  const entries = Object.entries(all);
  for (const [index, [name, { port }]] of entries.entries()) {
    const same = entries
      .slice(index + 1)
      .find(([, other]) => other.port === port);
    if (same) {
      throw new Error(
        `${name} and ${same[0]} have the same port, ${port}. Give each its own.`,
      );
    }
  }
  return all;
}

/** Without the setting, or with an empty one, the standard port. */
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
 * All that Vite gives out as files. The page imports from these, so another folder
 * joins the list when the page needs it. The server's own code and the copies do not.
 */
export const served = [
  ...["index.html", "src", "e2e", "node_modules"].map((path) =>
    join(app, path),
  ),
  join(repository, "node_modules"),
  join(repository, "libs/mechanaria"),
  join(repository, "libs/shared/scene"),
  join(repository, "libs/shared/ui/src"),
];
