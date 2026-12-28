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
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

async function entry(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

async function realDestination(path: string): Promise<string> {
  if (await entry(path)) return realpath(path);
  return join(await realDestination(dirname(path)), basename(path));
}

export async function filesIn(folder: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const item of await readdir(join(folder, prefix), {
    withFileTypes: true,
  })) {
    const path = prefix + item.name;
    if (item.isDirectory()) files.push(...(await filesIn(folder, path + "/")));
    else if (item.isFile()) files.push(path);
    else throw new Error(`Target entry is not a regular file: ${path}`);
  }
  return files.sort();
}

const inventory = z.strictObject({
  files: z.array(
    z
      .string()
      .regex(
        /^(?:game\.json|made\.json|(?:assets|scene|math)\/(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9._-]*)$/,
      ),
  ),
});

async function installFolder(staged: string, target: string) {
  for (const wait of [100, 250, 500, 1000]) {
    try {
      await rename(staged, target);
      return;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        ["EPERM", "EACCES", "EBUSY"].some((code) => code === error.code)
      ))
        throw error;
      await delay(wait);
    }
  }
  await rename(staged, target);
}

export async function replaceTarget(
  requested: string,
  sample: string,
  write: (folder: string, inSample: boolean) => Promise<void>,
) {
  const target = await realDestination(resolve(requested));
  const inSample = target === (await realpath(sample));
  const exists = await entry(target);
  if (exists && !exists.isDirectory())
    throw new Error(`Target is not a folder: ${target}`);
  if (!inSample) {
    for (let folder = target; ; folder = dirname(folder)) {
      if (await entry(join(folder, ".git"))) {
        throw new Error(`Target is inside a Git repository: ${folder}`);
      }
      if (dirname(folder) === folder) break;
    }
  }
  const roots = ["assets", "scene", "game.json", "made.json"];
  const before = async () => {
    const old = await entry(join(target, "made.json"));
    if (old && !old.isFile())
      throw new Error("Target entry is not a regular file: made.json");
    const files = old
      ? inventory.parse(
          JSON.parse(await readFile(join(target, "made.json"), "utf8")),
        ).files
      : [];
    const unwanted = inSample
      ? files.find((file) => !roots.includes(file.split("/")[0]!))
      : undefined;
    if (unwanted) {
      throw new Error(
        `Sample Six made.json names a file outside its generated output: ${unwanted}`,
      );
    }
    const actual = inSample
      ? (
          await Promise.all(
            roots.map(async (root) => {
              const info = await entry(join(target, root));
              if (!info) return [];
              if (info.isDirectory() && (root === "assets" || root === "scene"))
                return filesIn(target, root + "/");
              if (info.isFile()) return [root];
              throw new Error(`Target entry has the wrong kind: ${root}`);
            }),
          )
        ).flat()
      : (await entry(target))
        ? await filesIn(target)
        : [];
    for (const file of actual) {
      if (!files.includes(file))
        throw new Error(`Target contains an unowned file: ${file}`);
    }
  };
  await before();
  const scratch = await mkdtemp(join(dirname(target), ".make-game-"));
  const next = join(scratch, "next");
  const old = join(scratch, "old");
  const lock = join(dirname(target), `.${basename(target)}.make-game-lock`);
  let backup = false;
  let locked = false;
  try {
    await write(next, inSample);
    try {
      await mkdir(lock);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST")
        throw new Error(
          `Destination lock exists at ${lock}. Wait for the other maker, or remove the lock after confirming it stopped.`,
          { cause: error },
        );
      throw error;
    }
    locked = true;
    await before();
    if (inSample) {
      const staged = await readdir(next);
      for (const root of staged) {
        if (!roots.includes(root))
          throw new Error(`Sample Six output cannot replace ${root}.`);
      }
      const moved: string[] = [];
      const installed: string[] = [];
      try {
        for (const root of staged) {
          if (await entry(join(target, root))) {
            await rename(join(target, root), join(scratch, `old-${root}`));
            moved.push(root);
          }
          await rename(join(next, root), join(target, root));
          installed.push(root);
        }
      } catch (error) {
        backup = moved.length > 0;
        try {
          for (const root of installed.reverse())
            await rename(join(target, root), join(next, root));
          for (const root of moved.reverse())
            await rename(join(scratch, `old-${root}`), join(target, root));
        } catch (restoreError) {
          if (backup)
            throw new AggregateError(
              [error, restoreError],
              `Could not restore Sample Six. Its backup files are in ${scratch}.`,
              { cause: restoreError },
            );
          throw restoreError;
        }
        backup = false;
        throw error;
      }
    } else {
      if (await entry(target)) {
        await rename(target, old);
        backup = true;
      }
      try {
        await installFolder(next, target);
      } catch (error) {
        if (backup) {
          try {
            await rename(old, target);
          } catch (restoreError) {
            throw new AggregateError(
              [error, restoreError],
              `Could not restore the old game. It is in ${old}.`,
              { cause: restoreError },
            );
          }
        }
        backup = false;
        throw error;
      }
      backup = false;
    }
  } finally {
    if (locked) await rmdir(lock);
    if (!backup) await rm(scratch, { recursive: true, force: true });
  }
}
