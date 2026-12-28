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
        /^(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/,
      ),
  ),
});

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
  const before = async () => {
    const old = await entry(join(target, "made.json"));
    if (old && !old.isFile())
      throw new Error("Target entry is not a regular file: made.json");
    const files = old
      ? inventory.parse(
          JSON.parse(await readFile(join(target, "made.json"), "utf8")),
        ).files
      : [];
    const roots = ["assets", "scene", "game.json", "made.json"];
    if (
      inSample &&
      files.some((file) => !roots.includes(file.split("/")[0]!))
    ) {
      throw new Error(
        "Sample Six made.json names a file outside its generated output.",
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
    await mkdir(lock);
    locked = true;
    await before();
    if (inSample) {
      const moved: string[] = [];
      const installed: string[] = [];
      try {
        for (const root of await readdir(next)) {
          if (await entry(join(target, root))) {
            await rename(join(target, root), join(scratch, `old-${root}`));
            moved.push(root);
          }
          await rename(join(next, root), join(target, root));
          installed.push(root);
        }
      } catch (error) {
        backup = moved.length > 0;
        for (const root of installed.reverse())
          await rename(join(target, root), join(next, root));
        for (const root of moved.reverse())
          await rename(join(scratch, `old-${root}`), join(target, root));
        backup = false;
        throw error;
      }
    } else {
      if (await entry(target)) {
        await rename(target, old);
        backup = true;
      }
      try {
        await rename(next, target);
      } catch (error) {
        if (backup) await rename(old, target);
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
