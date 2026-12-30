import { createHash, randomUUID } from "node:crypto";
import { link, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout } from "node:timers/promises";
import { format, resolveConfig } from "prettier";

export type UnavailableReason = "not-found";

/** Why a folder or file cannot be used, in safe words without any machine path. */
export class Unavailable extends Error {
  readonly reason?: UnavailableReason;

  constructor(message: string, reason?: UnavailableReason) {
    super(message);
    if (reason !== undefined) {
      this.reason = reason;
    }
  }
}

export function isInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return (
    way !== "" &&
    way !== ".." &&
    !way.startsWith(`..${sep}`) &&
    !isAbsolute(way)
  );
}

export function isSameOrInside(folder: string, path: string): boolean {
  const way = relative(folder, path);
  return (
    way === "" ||
    (way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way))
  );
}

export function hasCode(error: unknown, ...codes: readonly string[]): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    codes.some((code) => code === error.code)
  );
}

export function sha256Buffer(bytes: Buffer | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return error;
    throw error;
  }
}

/** Each string, number, word and sign of a JSON text, without whitespace between. */
const jsonParts = /"(?:[^"\\]+|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+/g;

/** Where a text first differs from how Prettier would write it, ignoring whitespace. */
export function firstChange(
  text: string,
  rewritten: string,
): string | undefined {
  const parts = rewritten.matchAll(jsonParts);
  for (const { 0: has, index } of text.matchAll(jsonParts)) {
    const next = parts.next();
    const writes = next.done ? "nothing" : next.value[0];
    if (has !== writes) {
      const line = text.slice(0, index).split("\n").length;
      return `Line ${line.toString()} has ${has}, and the studio would write ${writes}.`;
    }
  }
  return undefined;
}

/** Formats JSON with Prettier in the repository's style, preserving line endings. */
export async function inTheFormOf(
  path: string,
  before: string,
  document: unknown,
): Promise<string> {
  return format(JSON.stringify(document, null, 2), {
    ...(await resolveConfig(path)),
    parser: "json",
    endOfLine: /^[^\n]*\r\n/.test(before) ? "crlf" : "lf",
  });
}

/**
 * Decodes strict UTF-8 JSON and refuses any file whose tokens Prettier would rewrite,
 * so that a save never alters values nobody edited.
 */
export async function checkedJsonContent(
  path: string,
  bytes: Buffer,
  label: string,
): Promise<{ readonly text: string; readonly document: unknown }> {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new Unavailable(`${label} is not valid UTF-8.`);
  }
  const document = jsonOf(text);
  if (document instanceof SyntaxError) {
    throw new Unavailable(`${label} is broken. ${document.message}`);
  }
  const change = firstChange(text, await inTheFormOf(path, text, document));
  if (change) {
    throw new Unavailable(
      `${label} is written in a way that a save would change. ${change} Correct it by hand.`,
    );
  }
  return { text, document };
}

/** Verifies a path is resolved directly without symlinks pointing elsewhere. */
export async function expectInPlace(expectedPath: string): Promise<void> {
  if ((await realpath(expectedPath)) !== expectedPath) {
    throw new Unavailable("The game folder has moved. Start Animatica again.");
  }
}

/** Reads a file if it exists, checking that no parent or file became a symlink. */
export async function readIfThere(
  expectedPath: string,
): Promise<Buffer | undefined> {
  try {
    const bytes = await readFile(expectedPath);
    await expectInPlace(expectedPath);
    return bytes;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

/** Retry backoff for Windows file locks during atomic rename, in milliseconds. */
export const renameWaits = [10, 20, 40, 80, 160, 320, 640] as const;

export async function cleanUpTemp(temporary: string): Promise<void> {
  try {
    await rm(temporary, { force: true });
  } catch (error) {
    console.error(`Delete ${temporary} by hand.`, error);
  }
}

/**
 * Writes a file via a flushed temporary file in the same directory and atomic rename.
 * Optionally runs a pre-rename check before every rename attempt.
 */
export async function atomicReplaceFile(
  targetPath: string,
  content: Buffer,
  options?: {
    readonly beforeRename?: () => Promise<"proceed" | "abort">;
  },
): Promise<"written" | "aborted" | "in-use"> {
  const folder = dirname(targetPath);
  await expectInPlace(folder);
  const temporary = join(folder, `.${basename(targetPath)}.${randomUUID()}`);
  try {
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (const wait of [...renameWaits, undefined]) {
      try {
        await expectInPlace(folder);
        if (options?.beforeRename) {
          const decision = await options.beforeRename();
          if (decision === "abort") {
            await cleanUpTemp(temporary);
            return "aborted";
          }
        }
        await rename(temporary, targetPath);
        return "written";
      } catch (error) {
        if (!hasCode(error, "EPERM", "EBUSY", "EACCES")) throw error;
        if (wait !== undefined) await setTimeout(wait);
      }
    }
    await cleanUpTemp(temporary);
    return "in-use";
  } catch (error) {
    await cleanUpTemp(temporary);
    throw error;
  }
}

/**
 * Creates a brand-new file atomically without ever replacing an existing file at `targetPath`.
 * Writes and flushes a temporary file in the same directory, checks `beforeCommit`, then hard-links
 * it into place (failing with EEXIST on both Windows and Linux if the name is already taken).
 */
export async function atomicCreateFile(
  targetPath: string,
  content: Buffer,
  options?: {
    readonly beforeCommit?: () => Promise<"proceed" | "abort">;
  },
): Promise<"created" | "exists-same" | "exists-other" | "aborted" | "in-use"> {
  const folder = dirname(targetPath);
  await expectInPlace(folder);
  const temporary = join(folder, `.${basename(targetPath)}.${randomUUID()}`);
  try {
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (const wait of [...renameWaits, undefined]) {
      try {
        await expectInPlace(folder);
        if (options?.beforeCommit) {
          const decision = await options.beforeCommit();
          if (decision === "abort") {
            await cleanUpTemp(temporary);
            return "aborted";
          }
        }
        await link(temporary, targetPath);
        await cleanUpTemp(temporary);
        return "created";
      } catch (error) {
        if (hasCode(error, "EEXIST")) {
          await cleanUpTemp(temporary);
          const existing = await readIfThere(targetPath);
          return existing !== undefined && existing.equals(content)
            ? "exists-same"
            : "exists-other";
        }
        if (!hasCode(error, "EPERM", "EBUSY", "EACCES")) throw error;
        if (wait !== undefined) await setTimeout(wait);
      }
    }
    await cleanUpTemp(temporary);
    return "in-use";
  } catch (error) {
    await cleanUpTemp(temporary);
    throw error;
  }
}
