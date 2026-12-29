import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { hasCode, jsonOf, sha256Buffer } from "./json-file.ts";

const lockRecordSchema = z.strictObject({
  pid: z.number().int().positive(),
  token: z.string().min(1),
  createdAt: z.number().int().nonnegative(),
});

export const DEFAULT_LOCK_WAIT_MS = 3_000;
const LOCK_POLL_MS = 25;
const CORRUPT_LOCK_STALE_MS = 500;

export interface FolderLockHandle {
  readonly lockPath: string;
  release(): Promise<void>;
}

export type FolderLockResult =
  | { readonly ok: true; readonly handle: FolderLockHandle }
  | { readonly ok: false; readonly message: string };

/** Path of the cross-process lock file in the OS temporary directory, keyed by SHA-256 of the real folder path. */
export function folderLockPath(realFolderPath: string): string {
  const hash = sha256Buffer(Buffer.from(realFolderPath, "utf8"));
  return join(tmpdir(), "animatica-folder-locks", `${hash}.lock`);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (hasCode(error, "ESRCH")) return false;
    if (hasCode(error, "EPERM")) return true;
    return false;
  }
}

async function tryClearStaleLock(lockPath: string): Promise<boolean> {
  let raw: Buffer;
  try {
    raw = await readFile(lockPath);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return true;
    return false;
  }

  let shouldReclaim = false;
  const parsed = lockRecordSchema.safeParse(jsonOf(raw.toString("utf8")));
  if (parsed.success) {
    if (!isProcessAlive(parsed.data.pid)) {
      shouldReclaim = true;
    }
  } else {
    // Half-written or corrupt lock file: reclaim only if it is no longer brand new.
    try {
      const info = await stat(lockPath);
      if (Date.now() - info.mtimeMs >= CORRUPT_LOCK_STALE_MS) {
        shouldReclaim = true;
      }
    } catch (error) {
      if (hasCode(error, "ENOENT")) return true;
    }
  }

  if (!shouldReclaim) return false;

  const stalePath = `${lockPath}.stale.${randomUUID()}`;
  try {
    await rename(lockPath, stalePath);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return true;
    return false;
  }
  try {
    await rm(stalePath, { force: true });
  } catch (error) {
    if (!hasCode(error, "ENOENT")) {
      console.error("Failed to remove stale folder lock.", error);
    }
  }
  return true;
}

/**
 * Acquires a cross-process lock for `realFolderPath` outside the game folder.
 * Takes over locks held by dead processes, and refuses cleanly after `waitMs` if still busy.
 */
export async function acquireFolderLock(
  realFolderPath: string,
  waitMs = DEFAULT_LOCK_WAIT_MS,
): Promise<FolderLockResult> {
  const lockDir = join(tmpdir(), "animatica-folder-locks");
  await mkdir(lockDir, { recursive: true });
  const lockPath = folderLockPath(realFolderPath);
  const token = randomUUID();
  const payload = JSON.stringify({
    pid: process.pid,
    token,
    createdAt: Date.now(),
  });
  const deadline = Date.now() + Math.max(0, waitMs);

  for (;;) {
    try {
      await writeFile(lockPath, payload, { flag: "wx", encoding: "utf8" });
      let released = false;
      return {
        ok: true,
        handle: {
          lockPath,
          async release(): Promise<void> {
            if (released) return;
            released = true;
            try {
              const current = await readFile(lockPath, "utf8");
              const parsed = lockRecordSchema.safeParse(jsonOf(current));
              if (parsed.success && parsed.data.token === token) {
                await rm(lockPath, { force: true });
              }
            } catch (error) {
              if (!hasCode(error, "ENOENT")) {
                console.error("Failed to release folder lock.", error);
              }
            }
          },
        },
      };
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }

    const cleared = await tryClearStaleLock(lockPath);
    if (cleared) continue;

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return {
        ok: false,
        message:
          "Another Animatica server is currently saving this game folder. Save again in a moment.",
      };
    }
    await setTimeout(Math.min(LOCK_POLL_MS, remaining));
  }
}
