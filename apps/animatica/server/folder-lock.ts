import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers/promises";
import { hasCode, sha256Buffer } from "./json-file.ts";

export const DEFAULT_LOCK_WAIT_MS = 3_000;
const LOCK_POLL_MS = 25;

export interface FolderLockHandle {
  readonly lockAddress: string;
  release(): Promise<void>;
}

export type FolderLockResult =
  | { readonly ok: true; readonly handle: FolderLockHandle }
  | { readonly ok: false; readonly message: string };

/**
 * OS-held lock endpoint keyed by SHA-256 of the folder's canonical real path:
 * - Windows: named pipe (`\\.\pipe\animatica-<sha256>`)
 * - Linux: abstract Unix domain socket (`\0animatica-<sha256>`)
 * Both live solely in the OS kernel (no lock file on disk) and vanish when the owning process ends.
 */
export function folderLockAddress(realFolderPath: string): string {
  const canonical =
    process.platform === "win32"
      ? realFolderPath.toLowerCase()
      : realFolderPath;
  const hash = sha256Buffer(Buffer.from(canonical, "utf8"));
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\animatica-${hash}`;
  }
  if (process.platform === "linux") {
    return `\0animatica-${hash}`;
  }
  return join(tmpdir(), `animatica-${hash.slice(0, 32)}.sock`);
}

function tryListenExclusive(
  lockAddress: string,
): Promise<FolderLockHandle | "busy"> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      socket.destroy();
    });
    let settled = false;
    const onError = (error: unknown) => {
      if (settled) return;
      settled = true;
      server.close();
      if (hasCode(error, "EADDRINUSE", "EACCES")) {
        resolve("busy");
      } else {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    server.once("error", onError);
    server.once("listening", () => {
      if (settled) return;
      settled = true;
      server.off("error", onError);
      server.unref();
      let released = false;
      resolve({
        lockAddress,
        release(): Promise<void> {
          if (released) return Promise.resolve();
          released = true;
          return new Promise((done) => {
            server.close(() => {
              done();
            });
          });
        },
      });
    });
    server.listen({ path: lockAddress, exclusive: true });
  });
}

/**
 * Acquires the OS-held cross-process lock for `realFolderPath`.
 * Refuses cleanly after `waitMs` if another process still holds it.
 */
export async function acquireFolderLock(
  realFolderPath: string,
  waitMs = DEFAULT_LOCK_WAIT_MS,
): Promise<FolderLockResult> {
  const lockAddress = folderLockAddress(realFolderPath);
  const deadline = Date.now() + Math.max(0, waitMs);

  for (;;) {
    const attempt = await tryListenExclusive(lockAddress);
    if (attempt !== "busy") {
      return { ok: true, handle: attempt };
    }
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
