import { createHash } from "node:crypto";
import console from "node:console";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { build } from "vite";
import { inventoryFile, inventorySchema } from "./game-files.mjs";
import { filesIn } from "./make-game/target.ts";
import {
  clientConfig,
  fromCaller,
  requireDefaultGame,
} from "./vite.config.mjs";

async function entry(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

async function destination(path) {
  if (await entry(path)) return realpath(path);
  return join(await destination(dirname(path)), basename(path));
}

async function mustBeOutsideGit(target) {
  for (let folder = target; ; folder = dirname(folder)) {
    if (
      (await entry(join(folder, ".git"))) ||
      ((await entry(join(folder, "HEAD")))?.isFile() &&
        (await entry(join(folder, "objects")))?.isDirectory() &&
        (await entry(join(folder, "config")))?.isFile())
    )
      throw new Error(
        "MECHANARIA_OUT must be outside Git repositories and worktrees.",
      );
    if (dirname(folder) === folder) return;
  }
}

async function digest(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

async function mustOwnTarget(target) {
  const info = await entry(target);
  if (!info) return false;
  if (!info.isDirectory())
    throw new Error("MECHANARIA_OUT must be a directory.");
  const files = await filesIn(target);
  if (files.length === 0) return true;
  if (!files.includes(inventoryFile))
    throw new Error(`MECHANARIA_OUT contains an unowned file: ${files[0]}.`);
  const previous = inventorySchema.parse(
    JSON.parse(await readFile(join(target, inventoryFile), "utf8")),
  );
  for (const name of files) {
    if (name === inventoryFile) continue;
    if (
      !Object.hasOwn(previous.files, name) ||
      previous.files[name] !== (await digest(join(target, name)))
    ) {
      throw new Error(
        `MECHANARIA_OUT contains an unowned or changed file: ${name}.`,
      );
    }
  }
  return true;
}

async function buildGame() {
  const {
    MECHANARIA_GAME: game,
    MECHANARIA_OUT: output,
    MECHANARIA_STANDALONE: standaloneEnv,
  } = process.env;
  const standalone =
    process.argv.includes("--standalone") ||
    standaloneEnv === "1" ||
    standaloneEnv === "true";
  if (!game || !output)
    throw new Error("Set MECHANARIA_GAME and MECHANARIA_OUT for build-game.");
  const target = await destination(fromCaller(output));
  await mustBeOutsideGit(target);
  await mustOwnTarget(target);
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const lock = join(parent, `.${basename(target)}.mechanaria-build-lock`);
  try {
    await mkdir(lock);
  } catch (error) {
    if (!(error instanceof Error && error.code === "EEXIST")) throw error;
    const leftovers = (await readdir(lock)).map((name) => join(lock, name));
    throw new Error(
      `Destination lock exists at ${lock}. Wait for the other build or confirm it stopped before inspecting or removing the lock. ${leftovers.length ? `Leftover folders: ${leftovers.join(", ")}. Check for a previous build there before removing them.` : ""}`,
      { cause: error },
    );
  }
  let scratch;
  let keepBackup = false;
  try {
    scratch = await mkdtemp(join(lock, "build-"));
    const next = join(scratch, "next");
    const backup = join(scratch, "previous");
    await build({
      ...(await clientConfig({
        folder: fromCaller(game),
        output: next,
        standalone,
      })),
      configFile: false,
      cacheDir: join(scratch, "vite"),
      logLevel: "warn",
    });
    const files = Object.fromEntries(
      await Promise.all(
        (await filesIn(next)).map(async (name) => [
          name,
          await digest(join(next, name)),
        ]),
      ),
    );
    await writeFile(join(next, inventoryFile), JSON.stringify({ files }));
    await mustBeOutsideGit(resolve(await realpath(parent), basename(target)));
    if (await mustOwnTarget(target)) {
      await rename(target, backup);
      keepBackup = true;
    }
    try {
      await rename(next, target);
    } catch (error) {
      if (keepBackup) {
        try {
          await rename(backup, target);
          keepBackup = false;
        } catch (restore) {
          throw new AggregateError(
            [error, restore],
            `Could not restore the previous build. It is in ${backup}.`,
            { cause: restore },
          );
        }
      }
      throw error;
    }
    keepBackup = false;
  } finally {
    if (!keepBackup) {
      if (scratch) await rm(scratch, { recursive: true });
      await rmdir(lock);
    }
  }
}

try {
  if (process.argv.includes("--check-default")) requireDefaultGame();
  else await buildGame();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
