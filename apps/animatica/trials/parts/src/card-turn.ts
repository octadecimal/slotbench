import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { z } from "zod";
import { TWELVE_CHARACTERS } from "./fixed-set.js";

export const DEFAULT_CARD_STOP_PATH =
  "C:\\code\\animatica-briefs\\card-stop.txt";
export const DEFAULT_EVIDENCE_ROOT = "C:\\code\\animatica-trial\\evidence";
export const DEFAULT_PIECE_MINUTES = 15;
export const DEFAULT_GPU_TURN_DIR =
  "C:\\Users\\dheye\\scenaria-evidence\\workspace-22\\gpu-turn";

export type CopiedPictureRecord = {
  characterId: string;
  sourcePath: string;
  destPath: string;
  sha256: string;
};

export type NativeSize = {
  width: number;
  height: number;
};

export type SupersededRecord = {
  jobId: string;
  archivedAt: string;
  reason: string;
  archivedPath?: string | undefined;
  reasonFilePath?: string | undefined;
  previousSha256?: string | undefined;
};

export type RunnerManifestEntry = {
  jobId: string;
  backend?: "comfy" | "llama" | undefined;
  status: "pending" | "completed" | "failed" | "not-possible";
  outputPath: string;
  outputFiles?: Record<string, string> | undefined;
  sha256?: string | undefined;
  nativeSize?: NativeSize | undefined;
  inputChecksums?: Record<string, string> | undefined;
  requestHash?: string | undefined;
  pendingPrefix?: string | undefined;
  seed: number;
  durationSeconds: number;
  reason?: string | undefined;
  retryReason?: string | undefined;
  completedAt: string;
};

export type RunnerManifest = {
  consecutiveFailures?: number | undefined;
  lastFailureResetAt?: string | undefined;
  superseded?: SupersededRecord[] | undefined;
  entries: Record<string, RunnerManifestEntry>;
};

export function sha256Buffer(buf: Uint8Array | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function sha256File(path: string): string {
  return sha256Buffer(readFileSync(path));
}

export function toPosixRel(baseDir: string, fullPath: string): string {
  return relative(baseDir, fullPath).replaceAll("\\", "/");
}

export function writeBytesAtomic(
  destPath: string,
  bytes: Uint8Array | string,
): void {
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, bytes);
  renameSync(tmpPath, destPath);
}

/**
 * Copy the first three finished pictures of the fixed set from `evidenceRoot`
 * into `outputDir/stage-a/<id>/finished.png` and verify each SHA-256 checksum.
 */
export function copyFirstThreeFinishedPictures(
  outputDir: string,
  evidenceRoot = DEFAULT_EVIDENCE_ROOT,
): CopiedPictureRecord[] {
  const records: CopiedPictureRecord[] = [];
  for (const ch of TWELVE_CHARACTERS) {
    if (!ch.existingFinished) continue;
    const sourcePath = join(evidenceRoot, ch.existingFinished.evidenceRelPath);
    if (!existsSync(sourcePath)) {
      throw new Error(`Missing source picture: ${sourcePath}`);
    }
    const sourceHash = sha256File(sourcePath);
    if (sourceHash !== ch.existingFinished.sha256) {
      throw new Error(
        `Checksum mismatch for ${sourcePath}: got ${sourceHash}, expected ${ch.existingFinished.sha256}`,
      );
    }
    const destPath = join(outputDir, "stage-a", ch.id, "finished.png");
    mkdirSync(dirname(destPath), { recursive: true });
    copyFileSync(sourcePath, destPath);
    const destHash = sha256File(destPath);
    if (destHash !== ch.existingFinished.sha256) {
      throw new Error(
        `Copied checksum mismatch for ${destPath}: got ${destHash}, expected ${ch.existingFinished.sha256}`,
      );
    }
    records.push({
      characterId: ch.id,
      sourcePath,
      destPath,
      sha256: destHash,
    });
  }
  return records;
}

export const NativeSizeSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

const ManifestSchema = z.object({
  consecutiveFailures: z.number().int().nonnegative().default(0),
  lastFailureResetAt: z.string().optional(),
  superseded: z
    .array(
      z.object({
        jobId: z.string(),
        archivedAt: z.string(),
        reason: z.string(),
        archivedPath: z.string().optional(),
        reasonFilePath: z.string().optional(),
        previousSha256: z.string().optional(),
      }),
    )
    .optional(),
  entries: z.record(
    z.string(),
    z.object({
      jobId: z.string(),
      backend: z.enum(["comfy", "llama"]).optional(),
      status: z
        .enum(["pending", "completed", "failed", "not-possible"])
        .default("completed"),
      outputPath: z.string(),
      outputFiles: z.record(z.string(), z.string()).optional(),
      sha256: z.string().optional(),
      nativeSize: NativeSizeSchema.optional(),
      inputChecksums: z.record(z.string(), z.string()).optional(),
      requestHash: z.string().optional(),
      pendingPrefix: z.string().optional(),
      seed: z.number(),
      durationSeconds: z.number().default(0),
      reason: z.string().optional(),
      retryReason: z.string().optional(),
      completedAt: z.string(),
    }),
  ),
});

export function loadManifest(manifestPath: string): RunnerManifest {
  if (!existsSync(manifestPath)) return { consecutiveFailures: 0, entries: {} };
  return ManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
}

export function saveManifest(
  manifestPath: string,
  manifest: RunnerManifest,
): void {
  writeBytesAtomic(manifestPath, JSON.stringify(manifest, null, 2));
}

export function loadAcceptedFinished(
  outputDir: string,
): Record<string, string> {
  const acceptedPath = join(outputDir, "accepted.json");
  if (!existsSync(acceptedPath)) return {};
  return z
    .record(z.string(), z.string())
    .parse(JSON.parse(readFileSync(acceptedPath, "utf8")));
}

const LockSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.string(),
});

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return !(
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      err.code === "ESRCH"
    );
  }
}

export function acquireOutputLock(
  outputDir: string,
):
  | { acquired: true; lockPath: string }
  | { acquired: false; pid: number; lockPath: string } {
  mkdirSync(outputDir, { recursive: true });
  const lockPath = join(outputDir, "runner.lock");
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });
  try {
    writeFileSync(lockPath, payload, { flag: "wx" });
    return { acquired: true, lockPath };
  } catch (err) {
    if (
      typeof err !== "object" ||
      err === null ||
      !("code" in err) ||
      err.code !== "EEXIST"
    ) {
      throw err;
    }
  }
  let existingPid: number | null = null;
  try {
    const parsed = LockSchema.safeParse(
      JSON.parse(readFileSync(lockPath, "utf8")),
    );
    if (parsed.success) existingPid = parsed.data.pid;
  } catch {
    existingPid = null;
  }
  if (
    existingPid !== null &&
    existingPid !== process.pid &&
    isProcessAlive(existingPid)
  ) {
    return { acquired: false, pid: existingPid, lockPath };
  }
  writeBytesAtomic(lockPath, payload);
  return { acquired: true, lockPath };
}

export function releaseOutputLock(lockPath: string): void {
  if (!existsSync(lockPath)) return;
  try {
    const parsed = LockSchema.safeParse(
      JSON.parse(readFileSync(lockPath, "utf8")),
    );
    if (parsed.success && parsed.data.pid === process.pid) unlinkSync(lockPath);
  } catch {
    // Ignore unreadable lock on cleanup
  }
}

export function acquireGpuTurn(
  gpuTurnDir: string,
  maxMinutes: number,
  startedAtIso: string,
  writeOwnerFile: (path: string, content: string) => void = writeFileSync,
  onCreated?: () => void,
): { acquired: true } | { acquired: false; owner: string } {
  let createdDir = false;
  try {
    mkdirSync(gpuTurnDir, { recursive: false });
    createdDir = true;
    onCreated?.();
    writeOwnerFile(
      join(gpuTurnDir, "owner.txt"),
      `animatica-foundation-11 pid=${String(process.pid)} maxMinutes=${String(maxMinutes)} startedAt=${startedAtIso}\n`,
    );
    return { acquired: true };
  } catch (err) {
    if (createdDir) {
      releaseGpuTurn(gpuTurnDir);
      throw err;
    }
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      err.code === "EEXIST"
    ) {
      const ownerFile = join(gpuTurnDir, "owner.txt");
      const owner = existsSync(ownerFile)
        ? readFileSync(ownerFile, "utf8").trim()
        : "unknown owner";
      return { acquired: false, owner };
    }
    throw err;
  }
}

export function releaseGpuTurn(gpuTurnDir: string): void {
  const ownerFile = join(gpuTurnDir, "owner.txt");
  if (existsSync(ownerFile)) unlinkSync(ownerFile);
  if (existsSync(gpuTurnDir)) rmdirSync(gpuTurnDir);
}

export function computeInputChecksums(
  outputDir: string,
  relPaths: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of [...new Set(relPaths)].sort()) {
    out[rel] = sha256File(join(outputDir, rel));
  }
  return out;
}

export function sameStringRecord(
  a: Record<string, string> | undefined,
  b: Record<string, string>,
): { equal: boolean; diffKey?: string } {
  if (!a) return { equal: true };
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) {
    const missing =
      keysB.find((k) => !Object.hasOwn(a, k)) ??
      keysA.find((k) => !Object.hasOwn(b, k));
    return { equal: false, ...(missing ? { diffKey: missing } : {}) };
  }
  for (const k of keysB) {
    if (a[k] !== b[k]) return { equal: false, diffKey: k };
  }
  return { equal: true };
}

export function archiveSupersededOutput(params: {
  outputDir: string;
  destPath: string;
  previous: RunnerManifestEntry;
  reason: string;
  archivedAtIso: string;
}): SupersededRecord {
  const ext = extname(params.destPath);
  const dir = dirname(params.destPath);
  const stem = basename(params.destPath, ext);
  let idx = 1;
  while (existsSync(join(dir, `${stem}.prev-${String(idx)}${ext}`))) idx++;
  const tag = `prev-${String(idx)}`;

  let archivedRelPath: string | undefined;
  if (existsSync(params.destPath)) {
    const archivedAbs = join(dir, `${stem}.${tag}${ext}`);
    renameSync(params.destPath, archivedAbs);
    archivedRelPath = toPosixRel(params.outputDir, archivedAbs);
  }
  const masksDir = join(dir, `${stem}-masks`);
  let archivedMasksDirRel: string | undefined;
  if (existsSync(masksDir)) {
    const archivedMasksAbs = join(dir, `${stem}.${tag}-masks`);
    renameSync(masksDir, archivedMasksAbs);
    archivedMasksDirRel = toPosixRel(params.outputDir, archivedMasksAbs);
  }

  const reasonAbs = join(dir, `${stem}.${tag}.reason.json`);
  writeBytesAtomic(
    reasonAbs,
    JSON.stringify(
      {
        jobId: params.previous.jobId,
        archivedAt: params.archivedAtIso,
        reason: params.reason,
        archivedPath: archivedRelPath,
        ...(archivedMasksDirRel
          ? { archivedMasksDir: archivedMasksDirRel }
          : {}),
        previousEntry: params.previous,
      },
      null,
      2,
    ),
  );
  return {
    jobId: params.previous.jobId,
    archivedAt: params.archivedAtIso,
    reason: params.reason,
    ...(archivedRelPath ? { archivedPath: archivedRelPath } : {}),
    reasonFilePath: toPosixRel(params.outputDir, reasonAbs),
    ...(params.previous.sha256
      ? { previousSha256: params.previous.sha256 }
      : {}),
  };
}
