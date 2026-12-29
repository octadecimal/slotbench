import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { hasCode, isInside, isSameOrInside } from "./json-file.ts";

/**
 * Copies a game folder into `copies/<name>`, emptying that copy folder first.
 * Refuses any symlink in `copies` or in the source game folder.
 */
export async function freshCopy(
  repository: string,
  sourceFolder: string,
  copies: string,
  name: string,
): Promise<string> {
  const root = await realpath(repository);
  const place = join(root, relative(repository, copies));
  if (!isInside(root, place)) {
    throw new Error(`${copies} is outside the repository.`);
  }
  if ((await realPlace(copies)) !== place) {
    throw new Error(`${copies} is reached through a link. Delete the link.`);
  }
  const sourceReal = await realpath(sourceFolder);
  if (!isInside(root, sourceReal)) {
    throw new Error(`${sourceFolder} is outside the repository.`);
  }
  if (isSameOrInside(place, sourceReal)) {
    throw new Error(
      `${sourceFolder} is Animatica's own copy. Open another folder.`,
    );
  }

  const GAME_FOLDER_ENTRIES = ["game.json", "scene", "assets", "math"] as const;

  const destination = join(place, name);
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  for (const entry of GAME_FOLDER_ENTRIES) {
    const src = join(sourceReal, entry);
    let info;
    try {
      info = await lstat(src);
    } catch (error) {
      if (hasCode(error, "ENOENT")) continue;
      throw error;
    }
    if (info.isSymbolicLink()) {
      throw new Error(
        `A game folder cannot contain a symbolic link (${entry}).`,
      );
    }
    const dst = join(destination, entry);
    if (info.isDirectory()) {
      await mkdir(dst, { recursive: true });
      await copyDirectoryNoLinks(sourceReal, src, dst);
    } else if (info.isFile()) {
      const bytes = await readFile(src);
      await writeFile(dst, bytes, { flag: "wx" });
    }
  }
  return destination;
}

async function copyDirectoryNoLinks(
  rootSource: string,
  fromDir: string,
  toDir: string,
): Promise<void> {
  const entries = await readdir(fromDir);
  for (const entry of entries) {
    const src = join(fromDir, entry);
    const dst = join(toDir, entry);
    const info = await lstat(src);
    if (info.isSymbolicLink()) {
      throw new Error(
        `A game folder cannot contain a symbolic link (${relative(rootSource, src)}).`,
      );
    }
    if (info.isDirectory()) {
      await mkdir(dst, { recursive: true });
      await copyDirectoryNoLinks(rootSource, src, dst);
    } else if (info.isFile()) {
      const bytes = await readFile(src);
      await writeFile(dst, bytes, { flag: "wx" });
    }
  }
}

async function realPlace(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    return join(await realPlace(dirname(path)), basename(path));
  }
}
