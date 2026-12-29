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
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative } from "node:path";
import { z } from "zod";
import { TWELVE_CHARACTERS, type CharacterDef } from "./fixed-set.js";

export const DEFAULT_CARD_STOP_PATH =
  "C:\\code\\animatica-briefs\\card-stop.txt";
export const DEFAULT_EVIDENCE_ROOT = "C:\\code\\animatica-trial\\evidence";
export const DEFAULT_PIECE_MINUTES = 15;
export const DEFAULT_GPU_TURN_DIR = join(
  homedir(),
  "scenaria-evidence",
  "workspace-22",
  "gpu-turn",
);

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
  kind?: string | undefined;
  backend?: "comfy" | "llama" | undefined;
  status: "pending" | "completed" | "failed" | "not-possible" | "kept-aside";
  outputPath: string;
  outputFiles?: Record<string, string> | undefined;
  sha256?: string | undefined;
  nativeSize?: NativeSize | undefined;
  inputChecksums?: Record<string, string> | undefined;
  requestHash?: string | undefined;
  pendingPrefix?: string | undefined;
  promptId?: string | undefined;
  pendingRawPath?: string | undefined;
  pendingRawSha256?: string | undefined;
  archivedPath?: string | undefined;
  expectedBoneNames?: string[] | undefined;
  llamaModel?: string | undefined;
  seed: number;
  /** Elapsed request duration in seconds, or `null` when recovered without a known timing. */
  durationSeconds: number | null;
  reason?: string | undefined;
  retryReason?: string | undefined;
  startedAt?: string | undefined;
  completedAt: string;
};

export type RunnerManifest = {
  consecutiveFailures?: number | undefined;
  lastFailureResetAt?: string | undefined;
  superseded?: SupersededRecord[] | undefined;
  entries: Record<string, RunnerManifestEntry>;
};

export type ManifestDurationSummary = {
  knownDurationSeconds: number;
  knownCount: number;
  unknownDurationCount: number;
};

export const AcceptedEntrySchema = z
  .object({
    try: z.union([z.literal(1), z.literal(2)]),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export const AcceptedFileSchema = z.record(z.string(), AcceptedEntrySchema);

export type AcceptedEntry = z.infer<typeof AcceptedEntrySchema>;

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
 * into `outputDir/stage-a/<id>/finished.png`, verify each SHA-256 checksum,
 * and record their completed entries in `manifest.json`.
 */
export function copyFirstThreeFinishedPictures(
  outputDir: string,
  evidenceRoot = DEFAULT_EVIDENCE_ROOT,
): CopiedPictureRecord[] {
  const lock = acquireOutputLock(outputDir);
  if (!lock.acquired) {
    throw new Error(
      `Output directory ${outputDir} is locked by active process ${String(lock.pid)} (${lock.lockPath})`,
    );
  }
  try {
    const manifestPath = join(outputDir, "manifest.json");
    const manifest = loadManifest(manifestPath);
    const nowIso = new Date().toISOString();
    const records: CopiedPictureRecord[] = [];
    for (const ch of TWELVE_CHARACTERS) {
      if (!ch.existingFinished) continue;
      const sourcePath = join(
        evidenceRoot,
        ch.existingFinished.evidenceRelPath,
      );
      if (!existsSync(sourcePath)) {
        throw new Error(`Missing source picture: ${sourcePath}`);
      }
      const sourceHash = sha256File(sourcePath);
      if (sourceHash !== ch.existingFinished.sha256) {
        throw new Error(
          `Checksum mismatch for ${sourcePath}: got ${sourceHash}, expected ${ch.existingFinished.sha256}`,
        );
      }
      const relPath = `stage-a/${ch.id}/finished.png`;
      const destPath = join(outputDir, relPath);
      mkdirSync(dirname(destPath), { recursive: true });
      copyFileSync(sourcePath, destPath);
      const destHash = sha256File(destPath);
      if (destHash !== ch.existingFinished.sha256) {
        throw new Error(
          `Copied checksum mismatch for ${destPath}: got ${destHash}, expected ${ch.existingFinished.sha256}`,
        );
      }
      manifest.entries[`stage-a-${ch.id}`] = {
        jobId: `stage-a-${ch.id}`,
        backend: "comfy",
        status: "completed",
        outputPath: relPath,
        sha256: destHash,
        nativeSize: {
          width: ch.existingFinished.width,
          height: ch.existingFinished.height,
        },
        seed: 0,
        durationSeconds: 0,
        completedAt: nowIso,
      };
      records.push({
        characterId: ch.id,
        sourcePath,
        destPath,
        sha256: destHash,
      });
    }
    saveManifest(manifestPath, manifest);
    return records;
  } finally {
    releaseOutputLock(lock.lockPath, lock.ownerToken);
  }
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
      kind: z.string().optional(),
      backend: z.enum(["comfy", "llama"]).optional(),
      status: z
        .enum(["pending", "completed", "failed", "not-possible", "kept-aside"])
        .default("completed"),
      outputPath: z.string(),
      outputFiles: z.record(z.string(), z.string()).optional(),
      sha256: z.string().optional(),
      nativeSize: NativeSizeSchema.optional(),
      inputChecksums: z.record(z.string(), z.string()).optional(),
      requestHash: z.string().optional(),
      pendingPrefix: z.string().optional(),
      promptId: z.string().optional(),
      pendingRawPath: z.string().optional(),
      pendingRawSha256: z.string().optional(),
      archivedPath: z.string().optional(),
      expectedBoneNames: z.array(z.string()).optional(),
      llamaModel: z.string().optional(),
      seed: z.number(),
      durationSeconds: z.number().nullable().default(null),
      reason: z.string().optional(),
      retryReason: z.string().optional(),
      startedAt: z.string().optional(),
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

/**
 * Sum only known (`!== null`) request durations across completed manifest entries
 * and report the count of entries whose duration is unknown (`null`).
 */
export function summarizeManifestDurations(
  manifest: RunnerManifest,
): ManifestDurationSummary {
  let knownDurationSeconds = 0;
  let knownCount = 0;
  let unknownDurationCount = 0;
  for (const entry of Object.values(manifest.entries)) {
    if (entry.status !== "completed") continue;
    if (
      typeof entry.durationSeconds === "number" &&
      Number.isFinite(entry.durationSeconds)
    ) {
      knownDurationSeconds += entry.durationSeconds;
      knownCount++;
    } else {
      unknownDurationCount++;
    }
  }
  return {
    knownDurationSeconds: Number(knownDurationSeconds.toFixed(2)),
    knownCount,
    unknownDurationCount,
  };
}

/**
 * Derive the only authorized Stage A finished picture path and manifest job ID
 * for a character and accepted attempt number (`try: 1 | 2`).
 */
export function stageAAuthorizedTarget(
  ch: CharacterDef,
  attempt: 1 | 2,
): { relPath: string; jobId: string } {
  if (attempt === 1) {
    return {
      relPath: `stage-a/${ch.id}/finished.png`,
      jobId: `stage-a-${ch.id}`,
    };
  }
  if (ch.existingFinished) {
    throw new Error(
      `accepted.json for "${ch.id}" specifies try 2, but existing finished character only allows try 1`,
    );
  }
  return {
    relPath: `stage-a/${ch.id}/finished-retry-1.png`,
    jobId: `stage-a-${ch.id}-retry-1`,
  };
}

/**
 * Require and validate `accepted.json` (Point 3):
 * - Format: `{ "<characterId>": { "try": 1 | 2, "sha256": "<64-hex>" } }` (no path fields, no defaults).
 * - Path follows strictly from `(characterId, try)`.
 * - File on disk and `manifest.json` entry must both exist and match `sha256`.
 */
export function resolveAcceptedFinishedWithChecksums(
  outputDir: string,
  characterIds?: readonly string[],
): {
  paths: Record<string, string>;
  checksumsByPath: Record<string, string>;
} {
  const acceptedPath = join(outputDir, "accepted.json");
  if (!existsSync(acceptedPath)) {
    throw new Error(
      `Missing required accepted.json at ${acceptedPath}; refusing to pick a default finished picture`,
    );
  }
  const parsed = AcceptedFileSchema.parse(
    JSON.parse(readFileSync(acceptedPath, "utf8")),
  );

  const byId = new Map(TWELVE_CHARACTERS.map((c) => [c.id, c]));
  for (const key of Object.keys(parsed)) {
    if (!byId.has(key)) {
      throw new Error(`Unknown character "${key}" in accepted.json`);
    }
  }

  const manifestPath = join(outputDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `Missing required manifest.json at ${manifestPath}; cannot verify accepted.json checksums`,
    );
  }
  const manifest = loadManifest(manifestPath);

  const targets = characterIds
    ? characterIds.map((id) => {
        const ch = byId.get(id);
        if (!ch) throw new Error(`Unknown characterId "${id}"`);
        return ch;
      })
    : [...TWELVE_CHARACTERS];

  const paths: Record<string, string> = {};
  const checksumsByPath: Record<string, string> = {};
  for (const ch of targets) {
    const entry = parsed[ch.id];
    if (!entry) {
      throw new Error(`Missing required entry for "${ch.id}" in accepted.json`);
    }
    const { relPath, jobId } = stageAAuthorizedTarget(ch, entry.try);
    const absPath = join(outputDir, relPath);
    if (!existsSync(absPath)) {
      throw new Error(
        `Accepted finished picture for "${ch.id}" (try ${String(entry.try)}) does not exist at ${relPath}`,
      );
    }
    const diskHash = sha256File(absPath);
    if (diskHash !== entry.sha256) {
      throw new Error(
        `Accepted picture checksum mismatch on disk for "${ch.id}" (${relPath}): file=${diskHash}, accepted=${entry.sha256}`,
      );
    }
    const manifestEntry = manifest.entries[jobId];
    if (manifestEntry?.status !== "completed") {
      throw new Error(
        `Accepted picture for "${ch.id}" (${jobId}) is not recorded as completed in manifest.json`,
      );
    }
    if (manifestEntry.outputPath !== relPath) {
      throw new Error(
        `Manifest outputPath mismatch for "${jobId}": got "${manifestEntry.outputPath}", expected "${relPath}"`,
      );
    }
    if (manifestEntry.sha256 !== entry.sha256) {
      throw new Error(
        `Accepted picture checksum mismatch in manifest for "${ch.id}" (${jobId}): manifest=${manifestEntry.sha256 ?? "none"}, accepted=${entry.sha256}`,
      );
    }
    paths[ch.id] = relPath;
    checksumsByPath[relPath] = entry.sha256;
  }
  return { paths, checksumsByPath };
}

export function resolveAcceptedFinished(
  outputDir: string,
  characterIds?: readonly string[],
): Record<string, string> {
  return resolveAcceptedFinishedWithChecksums(outputDir, characterIds).paths;
}

const LockSchema = z.object({
  pid: z.number().int().positive(),
  token: z.string().min(1).optional(),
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
  | { acquired: true; lockPath: string; ownerToken: string }
  | { acquired: false; pid: number; lockPath: string } {
  mkdirSync(outputDir, { recursive: true });
  const lockPath = join(outputDir, "runner.lock");
  const ownerToken = randomUUID();
  const payload = JSON.stringify({
    pid: process.pid,
    token: ownerToken,
    startedAt: new Date().toISOString(),
  });
  try {
    writeFileSync(lockPath, payload, { flag: "wx" });
    return { acquired: true, lockPath, ownerToken };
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
  return { acquired: true, lockPath, ownerToken };
}

export function releaseOutputLock(lockPath: string, ownerToken?: string): void {
  if (!existsSync(lockPath)) return;
  try {
    const parsed = LockSchema.safeParse(
      JSON.parse(readFileSync(lockPath, "utf8")),
    );
    if (!parsed.success || parsed.data.pid !== process.pid) return;
    if (ownerToken && parsed.data.token !== ownerToken) return;
    unlinkSync(lockPath);
  } catch {
    // Ignore unreadable lock on cleanup
  }
}

export function isGpuTurnOwnedBy(
  gpuTurnDir: string,
  ownerToken: string,
): { owned: boolean; actualOwner: string } {
  const ownerFile = join(gpuTurnDir, "owner.txt");
  if (!existsSync(ownerFile)) {
    return { owned: false, actualOwner: "missing owner.txt" };
  }
  try {
    const content = readFileSync(ownerFile, "utf8").trim();
    const owned = content.includes(`token=${ownerToken}`);
    return { owned, actualOwner: content || "empty owner.txt" };
  } catch {
    return { owned: false, actualOwner: "unreadable owner.txt" };
  }
}

export function acquireGpuTurn(
  gpuTurnDir: string,
  maxMinutes: number,
  startedAtIso: string,
  writeOwnerFile: (path: string, content: string) => void = writeFileSync,
  onCreated?: (ownerToken: string) => void,
): { acquired: true; ownerToken: string } | { acquired: false; owner: string } {
  let createdDir = false;
  const ownerToken = randomUUID();
  try {
    mkdirSync(gpuTurnDir, { recursive: false });
    createdDir = true;
    onCreated?.(ownerToken);
    writeOwnerFile(
      join(gpuTurnDir, "owner.txt"),
      `animatica-foundation-11 pid=${String(process.pid)} token=${ownerToken} maxMinutes=${String(maxMinutes)} startedAt=${startedAtIso}\n`,
    );
    return { acquired: true, ownerToken };
  } catch (err) {
    if (createdDir) {
      const ownerFile = join(gpuTurnDir, "owner.txt");
      if (
        !existsSync(ownerFile) ||
        isGpuTurnOwnedBy(gpuTurnDir, ownerToken).owned
      ) {
        if (existsSync(ownerFile)) unlinkSync(ownerFile);
        if (existsSync(gpuTurnDir)) rmdirSync(gpuTurnDir);
      }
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

/**
 * Remove `gpuTurnDir` ONLY when `owner.txt` still carries our `ownerToken`.
 * If another process took over the lock, leaves `owner.txt` and `gpuTurnDir` untouched.
 */
export function releaseGpuTurn(
  gpuTurnDir: string,
  ownerToken: string,
): boolean {
  if (!existsSync(gpuTurnDir)) return false;
  if (!isGpuTurnOwnedBy(gpuTurnDir, ownerToken).owned) {
    return false;
  }
  const ownerFile = join(gpuTurnDir, "owner.txt");
  if (existsSync(ownerFile)) unlinkSync(ownerFile);
  if (existsSync(gpuTurnDir)) rmdirSync(gpuTurnDir);
  return true;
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

function nextPrevTag(dir: string, stem: string, ext: string): string {
  let idx = 1;
  while (
    existsSync(join(dir, `${stem}.prev-${String(idx)}${ext}`)) ||
    existsSync(join(dir, `${stem}.prev-${String(idx)}.reason.json`))
  ) {
    idx++;
  }
  return `prev-${String(idx)}`;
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
  const tag = nextPrevTag(dir, stem, ext);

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

/**
 * Save recovered bytes from a stale pending job aside (`<stem>.prev-N.<ext>` + `.reason.json`)
 * without touching `destPath` or counting the recovered work as completed/reconciled.
 */
export function saveRecoveredAside(params: {
  outputDir: string;
  destPath: string;
  previous: RunnerManifestEntry;
  reason: string;
  archivedAtIso: string;
  payloadBytes?: Uint8Array | string;
  extraFiles?: ReadonlyArray<{ suffix: string; bytes: Uint8Array }>;
}): SupersededRecord {
  const ext = extname(params.destPath);
  const dir = dirname(params.destPath);
  const stem = basename(params.destPath, ext);
  const tag = nextPrevTag(dir, stem, ext);
  mkdirSync(dir, { recursive: true });

  let archivedRelPath: string | undefined;
  let savedSha: string | undefined;
  if (params.payloadBytes !== undefined) {
    const archivedAbs = join(dir, `${stem}.${tag}${ext}`);
    writeBytesAtomic(archivedAbs, params.payloadBytes);
    archivedRelPath = toPosixRel(params.outputDir, archivedAbs);
    savedSha = sha256File(archivedAbs);
  }
  const savedExtraPaths: string[] = [];
  if (params.extraFiles) {
    for (const f of params.extraFiles) {
      const p = join(dir, `${stem}.${tag}.${f.suffix}`);
      writeBytesAtomic(p, f.bytes);
      savedExtraPaths.push(toPosixRel(params.outputDir, p));
    }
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
        ...(savedExtraPaths.length > 0 ? { extraPaths: savedExtraPaths } : {}),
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
    ...(archivedRelPath
      ? { archivedPath: archivedRelPath }
      : savedExtraPaths[0]
        ? { archivedPath: savedExtraPaths[0] }
        : {}),
    reasonFilePath: toPosixRel(params.outputDir, reasonAbs),
    ...(savedSha ? { previousSha256: savedSha } : {}),
  };
}
