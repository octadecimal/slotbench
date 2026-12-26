import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import {
  chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, writeFile,
} from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import { ArtworkDigestMismatch, artworkStore, MissingArtworkFile } from '../../../libs/scenaria/artwork/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { MigrationHistoryMismatch, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { recoveryFailure } from './r2.ts';
import { disableJobs, RecoveryError, validateInventory, type DisabledJob } from './recovery.ts';

export type { DisabledJob } from './recovery.ts';

const SOURCE_DB = 'scenerra.sqlite';
const TARGET_DB = 'scenaria.sqlite';
const SIDECARS = ['-wal', '-shm', '-journal'] as const;
const SOURCE_DB_FILES = new Set<string>([SOURCE_DB, ...SIDECARS.map(suffix => SOURCE_DB + suffix)]);
const TARGET_DB_FILES = new Set<string>([TARGET_DB, ...SIDECARS.map(suffix => TARGET_DB + suffix)]);
const ALLOWED_SOURCE_ENTRIES = new Set<string>([...SOURCE_DB_FILES, 'art', 'jobs.disabled']);

export interface TableCount {
  readonly table: string;
  readonly rows: number;
}

export interface CarryOptions {
  readonly afterStageFile?: (name: string) => Promise<void> | void;
  readonly beforePublish?: () => Promise<void> | void;
}

export interface CarryReport {
  readonly database: 'scenaria.sqlite';
  readonly migrations: readonly number[];
  readonly tables: readonly TableCount[];
  readonly artworkFiles: number;
  readonly artworkFilesCopied: number;
  readonly artworkDigests: Readonly<Record<string, string>>;
  readonly jobsChanged: readonly DisabledJob[];
}

interface SourceEntryFingerprint {
  readonly path: string;
  readonly kind: 'dir' | 'file';
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

interface SourceSnapshot {
  readonly rootIno: bigint;
  readonly entries: readonly SourceEntryFingerprint[];
}

interface DatabaseSnapshot {
  readonly migrations: readonly { id: number; sql: string }[];
  readonly schema: readonly { type: string; name: string; tbl_name: string; sql: string | null }[];
  readonly tables: readonly TableCount[];
  readonly artworkFiles: readonly {
    project: string;
    id: string;
    batch: string;
    slot: number;
    format: string;
    width: number;
    height: number;
    sha256: string;
  }[];
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isSameOrNested(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function syncDirectory(path: string) {
  if (process.platform === 'win32') return;
  const dir = await open(path, 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

async function sha256File(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function copyRegularFile(src: string, dst: string): Promise<string> {
  const noFollow = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;
  const handle = await open(src, fsConstants.O_RDONLY | noFollow);
  let bytes: Buffer;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink > 1) {
      throw new RecoveryError('Source contains a link or special file');
    }
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  const sourceHash = createHash('sha256').update(bytes).digest('hex');
  await writeFile(dst, bytes, { flag: 'wx', mode: 0o600, flush: true });
  const targetHash = await sha256File(dst);
  if (targetHash !== sourceHash) {
    throw new RecoveryError('Staged file digest mismatch');
  }
  return targetHash;
}

async function snapshotSourceEntries(dir: string, base = dir): Promise<SourceEntryFingerprint[]> {
  const out: SourceEntryFingerprint[] = [];
  const entries = (await readdir(dir)).toSorted();
  for (const name of entries) {
    const full = join(dir, name);
    const stat = await lstat(full, { bigint: true });
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1n) || (!stat.isFile() && !stat.isDirectory())) {
      throw new RecoveryError('Source contains a link or special file');
    }
    const kind = stat.isDirectory() ? 'dir' : 'file';
    out.push({
      path: relative(base, full).replaceAll('\\', '/'),
      kind,
      ino: stat.ino,
      size: stat.size,
      mtimeNs: stat.mtimeNs,
      ctimeNs: stat.ctimeNs,
    });
    if (kind === 'dir') {
      out.push(...await snapshotSourceEntries(full, base));
    }
  }
  return out;
}

async function snapshotSource(source: string): Promise<SourceSnapshot> {
  const rootStat = await lstat(source, { bigint: true });
  if (rootStat.isSymbolicLink()) throw new RecoveryError('Source must not be a link or special file');
  if (!rootStat.isDirectory()) throw new RecoveryError('Source must be a directory');
  return {
    rootIno: rootStat.ino,
    entries: await snapshotSourceEntries(source),
  };
}

async function validateSourceAndTarget(source: string, target: string) {
  if (!source || !target) {
    throw new RecoveryError('Expected SOURCE_DIR and TARGET_DIR');
  }

  let sourceStat;
  try {
    sourceStat = await lstat(source, { bigint: true });
  } catch (error) {
    if (isEnoent(error)) throw new RecoveryError('Source directory does not exist');
    throw error;
  }
  if (sourceStat.isSymbolicLink()) throw new RecoveryError('Source must not be a link or special file');
  if (!sourceStat.isDirectory()) throw new RecoveryError('Source must be a directory');

  let targetStat;
  try {
    targetStat = await lstat(target);
  } catch (error) {
    if (isEnoent(error)) throw new RecoveryError('Target directory does not exist');
    throw error;
  }
  if (targetStat.isSymbolicLink()) throw new RecoveryError('Target must not be a link or special file');
  if (!targetStat.isDirectory()) throw new RecoveryError('Target must be an empty private directory');

  const [sourceReal, targetReal] = await Promise.all([realpath(source), realpath(target)]);
  if (isSameOrNested(sourceReal, targetReal) || isSameOrNested(targetReal, sourceReal)) {
    throw new RecoveryError('Source and target directories must not overlap');
  }

  if ((await readdir(target)).length > 0) {
    throw new RecoveryError('Target directory must be empty');
  }

  const sourceSnapshot: SourceSnapshot = {
    rootIno: sourceStat.ino,
    entries: await snapshotSourceEntries(source),
  };

  const entries = (await readdir(source)).toSorted();
  const entrySet = new Set(entries);
  if (!entrySet.has(SOURCE_DB)) {
    throw new RecoveryError('Source is missing scenerra.sqlite');
  }
  for (const forbidden of TARGET_DB_FILES) {
    if (entrySet.has(forbidden)) {
      throw new RecoveryError('Source contains both old and new database names');
    }
  }
  for (const name of entries) {
    if (!ALLOWED_SOURCE_ENTRIES.has(name)) {
      throw new RecoveryError(`Unexpected entry in source directory: ${name}`);
    }
  }
  for (const dbFile of SOURCE_DB_FILES) {
    if (entrySet.has(dbFile) && !(await lstat(join(source, dbFile))).isFile()) {
      throw new RecoveryError('Source database entry must be a regular file');
    }
  }
  if (entrySet.has('jobs.disabled') && !(await lstat(join(source, 'jobs.disabled'))).isFile()) {
    throw new RecoveryError('Source jobs.disabled must be a regular file');
  }
  if (entrySet.has('art') && !(await lstat(join(source, 'art'))).isDirectory()) {
    throw new RecoveryError('Source art entry must be a directory');
  }

  return {
    dbFiles: entries.filter(name => SOURCE_DB_FILES.has(name)),
    hasArt: entrySet.has('art'),
    sourceSnapshot,
  };
}

async function copyArtTree(
  sourceArt: string,
  targetArt: string,
  digests: Map<string, string>,
  base = sourceArt,
) {
  const entries = (await readdir(sourceArt)).toSorted();
  for (const name of entries) {
    const src = join(sourceArt, name);
    const dst = join(targetArt, name);
    const stat = await lstat(src);
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1) || (!stat.isFile() && !stat.isDirectory())) {
      throw new RecoveryError('Source contains a link or special file');
    }
    if (stat.isDirectory()) {
      await mkdir(dst, { mode: 0o700 });
      await copyArtTree(src, dst, digests, base);
      await syncDirectory(dst);
    } else {
      const hash = await copyRegularFile(src, dst);
      digests.set(relative(base, src).replaceAll('\\', '/'), hash);
    }
  }
}

function checkSqliteIntegrity(db: DatabaseSync) {
  const integrity = db.prepare('PRAGMA integrity_check').all();
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
    throw new RecoveryError('SQLite integrity check failed');
  }
  const fk = db.prepare('PRAGMA foreign_key_check').all();
  if (fk.length > 0) {
    throw new RecoveryError('SQLite foreign key check failed');
  }
}

function inspectDatabase(db: DatabaseSync): DatabaseSnapshot {
  const hasMigrations = db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations'",
  ).get();
  if (!hasMigrations) throw new RecoveryError('Uninitialized database');

  const migrations = db.prepare('SELECT id, sql FROM schema_migrations ORDER BY id').all().map(row => ({
    id: Number(row.id),
    sql: String(row.sql),
  }));
  if (migrations.length === 0) throw new RecoveryError('Uninitialized database');

  const orderedExpected = appMigrations.toSorted((a, b) => a.id - b.id);
  for (const [index, applied] of migrations.entries()) {
    const expected = orderedExpected[index];
    if (!expected || expected.id !== applied.id || expected.sql !== applied.sql) {
      throw new MigrationHistoryMismatch(`Migration history differs at ID ${applied.id}`);
    }
  }

  const schema = db.prepare(
    'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name',
  ).all().map(row => ({
    type: String(row.type),
    name: String(row.name),
    tbl_name: String(row.tbl_name),
    sql: row.sql === null ? null : String(row.sql),
  }));

  const tableNames = db.prepare(
    "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map(row => String(row.name));
  if (!tableNames.includes('worker_jobs') || !tableNames.includes('event_journal')) {
    throw new RecoveryError('Database is missing required queue tables');
  }

  const tables: TableCount[] = tableNames.map(table => {
    const escaped = table.replaceAll('"', '""');
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${escaped}"`).get();
    return { table, rows: Number(row?.count ?? 0) };
  });

  const artworkFiles = tableNames.includes('artwork_files')
    ? db.prepare(
      'SELECT project, id, batch, slot, format, width, height, sha256 FROM artwork_files ORDER BY project, id',
    ).all().map(row => ({
      project: String(row.project),
      id: String(row.id),
      batch: String(row.batch),
      slot: Number(row.slot),
      format: String(row.format),
      width: Number(row.width),
      height: Number(row.height),
      sha256: String(row.sha256),
    }))
    : [];

  return { migrations, schema, tables, artworkFiles };
}

export async function carryState(
  source: string,
  target: string,
  options?: CarryOptions,
): Promise<CarryReport> {
  const { dbFiles, hasArt, sourceSnapshot: initialSourceSnapshot } = await validateSourceAndTarget(source, target);

  const stage = await mkdtemp(join(target, '.carry-'));
  try {
    if (process.platform !== 'win32') await chmod(stage, 0o700);
    const stageSource = join(stage, 'source');
    const stageOut = join(stage, 'out');
    const stageArt = join(stageOut, 'art');
    await mkdir(stageSource, { mode: 0o700 });
    await mkdir(stageOut, { mode: 0o700 });
    await mkdir(stageArt, { mode: 0o700 });

    // Stage a private copy of the old database with any WAL, SHM, or journal sidecars.
    for (const file of dbFiles) {
      await copyRegularFile(join(source, file), join(stageSource, file));
      await options?.afterStageFile?.(file);
    }
    await syncDirectory(stageSource);

    // Copy art/ while verifying every copied file's SHA-256 digest against the source.
    const copiedArtDigests = new Map<string, string>();
    if (hasArt) {
      await copyArtTree(join(source, 'art'), stageArt, copiedArtDigests);
    }
    await syncDirectory(stageArt);

    // Open ONLY the private staged copy and use SQLite's backup API to write scenaria.sqlite.
    const stagedSourcePath = join(stageSource, SOURCE_DB);
    const stagedTargetPath = join(stageOut, TARGET_DB);
    let sourceSnapshot: DatabaseSnapshot;
    const stagedSourceDb = new DatabaseSync(stagedSourcePath, { enableForeignKeyConstraints: true });
    try {
      checkSqliteIntegrity(stagedSourceDb);
      sourceSnapshot = inspectDatabase(stagedSourceDb);
      await backup(stagedSourceDb, stagedTargetPath);
    } finally {
      stagedSourceDb.close();
    }

    // Compare migrations, schema, per-table row counts, and artwork records before job handling.
    let targetSnapshot: DatabaseSnapshot;
    const targetCheckDb = new DatabaseSync(stagedTargetPath, { enableForeignKeyConstraints: true });
    try {
      checkSqliteIntegrity(targetCheckDb);
      targetSnapshot = inspectDatabase(targetCheckDb);
    } finally {
      targetCheckDb.close();
    }
    if (!isDeepStrictEqual(targetSnapshot.migrations, sourceSnapshot.migrations)) {
      throw new RecoveryError('Schema migrations mismatch after backup');
    }
    if (!isDeepStrictEqual(targetSnapshot.schema, sourceSnapshot.schema)) {
      throw new RecoveryError('Database schema mismatch after backup');
    }
    if (!isDeepStrictEqual(targetSnapshot.tables, sourceSnapshot.tables)) {
      throw new RecoveryError('Table row counts mismatch after backup');
    }
    if (!isDeepStrictEqual(targetSnapshot.artworkFiles, sourceSnapshot.artworkFiles)) {
      throw new RecoveryError('Artwork inventory mismatch after backup');
    }

    // Verify every artwork file's digest and image dimensions, then apply recovery's job handling.
    const atCurrentSchema = targetSnapshot.migrations.length === appMigrations.length;
    let jobsChanged: DisabledJob[];
    const targetDb = openDatabase(stagedTargetPath);
    try {
      const art = artworkStore(targetDb, stageArt);
      for (const item of targetSnapshot.artworkFiles) {
        const key = `${item.batch}/${item.slot}`;
        const copiedHash = copiedArtDigests.get(key);
        if (copiedHash === undefined) {
          throw new MissingArtworkFile(`Missing artwork file for ${item.id}`);
        }
        if (copiedHash !== item.sha256) {
          throw new ArtworkDigestMismatch(`Artwork digest mismatch for ${item.id}`);
        }
        const file = await art.read(item.project, item.id);
        const { info } = await sharp(file.bytes, { limitInputPixels: 16_777_216, failOn: 'warning' })
          .raw().toBuffer({ resolveWithObject: true });
        if (info.width !== file.width || info.height !== file.height) {
          throw new RecoveryError('Invalid artwork size');
        }
      }
      if (atCurrentSchema) {
        validateInventory(targetDb);
      }

      jobsChanged = disableJobs(targetDb);

      const remainingActive = targetDb.read(tx =>
        tx.all("SELECT id FROM worker_jobs WHERE state IN ('queued','waiting','running')"));
      if (remainingActive.length > 0) {
        throw new RecoveryError('Active jobs remain after disabling');
      }
      const integrityAfter = targetDb.read(tx => tx.all('PRAGMA integrity_check'));
      if (integrityAfter.length !== 1 || integrityAfter[0]?.integrity_check !== 'ok') {
        throw new RecoveryError('SQLite integrity check failed');
      }
      if (targetDb.read(tx => tx.all('PRAGMA foreign_key_check')).length > 0) {
        throw new RecoveryError('SQLite foreign key check failed');
      }
      if (atCurrentSchema) {
        validateInventory(targetDb);
      }
    } finally {
      targetDb.close();
    }

    // Ensure the published database is completely checkpointed with no leftover sidecars.
    const finalizeDb = new DatabaseSync(stagedTargetPath, { enableForeignKeyConstraints: true });
    try {
      const ckpt = finalizeDb.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      if (!ckpt || Number(ckpt.busy) !== 0 || Number(ckpt.log) !== Number(ckpt.checkpointed)) {
        throw new RecoveryError('Failed to checkpoint staged database');
      }
      checkSqliteIntegrity(finalizeDb);
    } finally {
      finalizeDb.close();
    }
    for (const suffix of SIDECARS) {
      const sidecar = join(stageOut, TARGET_DB + suffix);
      let exists = true;
      try {
        await lstat(sidecar);
      } catch (error) {
        if (isEnoent(error)) exists = false;
        else throw error;
      }
      if (exists) {
        throw new RecoveryError('Unexpected sidecar remaining after checkpoint');
      }
    }
    if (process.platform !== 'win32') await chmod(stagedTargetPath, 0o600);
    await syncDirectory(stageOut);

    await options?.beforePublish?.();

    // Recheck the entire source tree immediately before publishing to catch torn copies or late writes.
    const currentSourceSnapshot = await snapshotSource(source);
    if (!isDeepStrictEqual(currentSourceSnapshot, initialSourceSnapshot)) {
      throw new RecoveryError('Source directory changed during copy');
    }

    // Publish only after every check passes. Write jobs.disabled and art/ before scenaria.sqlite.
    await writeFile(join(target, 'jobs.disabled'), 'disabled by carry-state\n', {
      flag: 'wx', mode: 0o600, flush: true,
    });
    await rename(stageArt, join(target, 'art'));
    await syncDirectory(target);
    await rename(stagedTargetPath, join(target, TARGET_DB));
    await syncDirectory(target);

    const artworkDigests: Record<string, string> = {};
    for (const [key, value] of [...copiedArtDigests.entries()].toSorted(([a], [b]) => a.localeCompare(b))) {
      artworkDigests[key] = value;
    }
    return {
      database: TARGET_DB,
      migrations: targetSnapshot.migrations.map(m => m.id),
      tables: targetSnapshot.tables,
      artworkFiles: targetSnapshot.artworkFiles.length,
      artworkFilesCopied: copiedArtDigests.size,
      artworkDigests,
      jobsChanged,
    };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  process.umask(0o077);
  const [, , source, target, extra] = process.argv;
  try {
    if (!source || !target || extra !== undefined) {
      throw new RecoveryError('Expected SOURCE_DIR TARGET_DIR');
    }
    const report = await carryState(source, target);
    const latestMigration = report.migrations.at(-1) ?? 0;
    console.log(`Carried state to ${report.database} with jobs disabled.`);
    console.log(`Migrations: ${report.migrations.length} (latest ${latestMigration})`);
    console.log(`Tables verified: ${report.tables.length}`);
    console.log(`Artwork files referenced: ${report.artworkFiles}`);
    console.log(`Artwork files copied: ${report.artworkFilesCopied}`);
    console.log(`Jobs changed: ${report.jobsChanged.length}`);
    for (const job of report.jobsChanged) {
      console.log(`  ${job.jobId} (${job.projectId}, ${job.requestId}): ${job.from} -> ${job.to}`);
    }
  } catch (error) {
    console.error(recoveryFailure(error) + '. Source unchanged; do not use partial output.');
    process.exitCode = 1;
  }
}
