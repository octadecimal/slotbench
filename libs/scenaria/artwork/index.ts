import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { join, resolve } from 'node:path';
import timers from 'node:timers/promises';
import sharp from 'sharp';
import { z } from 'zod';
import { CONCEPT_MAX_FILE_BYTES, Dimensions, Id, VariantRef, Workflow } from '../contracts/index.ts';
import type { Migration, Snapshot, Transaction, openDatabase } from '../persistence/src/index.ts';

export const artworkMigrations: readonly Migration[] = [{
  id: 700,
  sql: `
    CREATE TABLE artwork_files (
      project TEXT NOT NULL, id TEXT NOT NULL,
      batch TEXT NOT NULL, slot INTEGER NOT NULL,
      format TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      PRIMARY KEY (project, id), UNIQUE (batch, slot)
    ) STRICT;
    CREATE TABLE artwork_variants (
      project TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL,
      PRIMARY KEY (project, id),
      FOREIGN KEY (project, id) REFERENCES artwork_files (project, id)
    ) STRICT;
  `,
}];

const StoredArtwork = z.strictObject({
  variant: VariantRef,
  prompt: z.string(),
  provider: Id,
  model: z.string().min(1),
  workflow: Workflow,
  settings: z.record(z.string(), z.json()),
  references: z.array(Id),
  derivatives: z.array(Id),
});
export type Artwork = z.infer<typeof StoredArtwork>;

function lineage({ variant, references, derivatives }: Artwork) {
  const { id, sourceId, maskId, effects } = variant;
  const inputs = [...references];
  if (sourceId !== id) inputs.push(sourceId);
  if (maskId) inputs.push(maskId);
  const outputs = effects ? [...derivatives, effects.shadow, effects.glow] : derivatives;
  return { inputs, outputs };
}

export const Artwork = StoredArtwork.refine(record => {
  const { id, sourceId, crop: { source, region, output } } = record.variant;
  const original = region.x === 0 && region.y === 0
    && region.width === source.width && region.height === source.height
    && output.width === source.width && output.height === source.height;
  const { inputs, outputs } = lineage(record);
  const inputIds = new Set(inputs);
  return (id !== sourceId || original) && !inputIds.has(id)
    && outputs.every(file => file !== id && !inputIds.has(file));
}, 'Contradictory artwork lineage');

export function findArtwork(tx: Snapshot, project: string, variantId: string): Artwork | undefined {
  const row = tx.get('SELECT record FROM artwork_variants WHERE project = ? AND id = ?',
    Id.parse(project), Id.parse(variantId));
  return row && StoredArtwork.parse(JSON.parse(String(row.record)));
}

export function getArtwork(tx: Snapshot, project: string, variantId: string): Artwork {
  const record = findArtwork(tx, project, variantId);
  if (!record) throw new Error('Unknown artwork variant');
  return record;
}

const FileInfo = Dimensions.extend({
  batch: z.uuidv4(), slot: z.int().nonnegative(),
  format: z.enum(['png', 'jpeg', 'webp']), sha256: z.hash('sha256'),
});
type FileInfo = z.infer<typeof FileInfo>;
type FileInput = { id: string; bytes: Uint8Array };
const maxBytes = 32 * 1024 * 1024;

function digest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function syncDirectory(path: string) {
  // Flush directory entries on the VPS. Windows doesn't support opening a directory this way.
  if (process.platform === 'win32') return;
  const directory = await fs.open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

// Sharp can expose just the default image of an animated PNG. Walk chunk
// boundaries so marker text in a comment or compressed pixels is harmless.
function rejectAnimation(bytes: Buffer) {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') {
      throw new Error('Animated PNG artwork is unsupported');
    }
    if (type === 'IEND') break;
    offset += bytes.readUInt32BE(offset) + 12;
  }
}

async function inspect(bytes: Buffer) {
  const image = sharp(bytes, { limitInputPixels: 16_777_216, failOn: 'warning' });
  const meta = await image.metadata();
  const format = FileInfo.shape.format.parse(meta.format);
  if (format === 'png') rejectAnimation(bytes);
  if ((meta.orientation ?? 1) !== 1) throw new Error('Artwork must have identity orientation');
  if (meta.width > 8192 || meta.height > 8192 || (meta.pages ?? 1) !== 1) {
    throw new Error('Unsupported artwork dimensions or page count');
  }
  // Header inspection alone can succeed on a truncated stream.
  const { info } = await image.raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, format };
}

function bindings({ variant, references, derivatives }: Artwork) {
  const { id, crop, sourceId, effects, maskId } = variant;
  const links: [string, Dimensions[]][] = [[id, [crop.output]], [sourceId, [crop.source]]];
  if (maskId) links.push([maskId, [crop.source, crop.output]]);
  if (effects) links.push([effects.shadow, [crop.output]], [effects.glow, [crop.output]]);
  for (const name of [...references, ...derivatives]) links.push([name, []]);
  return links;
}

async function stage(folder: string, files: Map<string, FileInfo>, pending: Map<string, Buffer>) {
  for (const [id, info] of files) {
    const path = join(folder, String(info.slot));
    await fs.writeFile(path, pending.get(id)!, { flag: 'wx', flush: true });
    if (digest(await fs.readFile(path)) !== info.sha256) throw new Error('Staged digest mismatch');
  }
  await syncDirectory(folder);
}

// Reusing an output is safe unless it already leads back to an input.
function checkLineage(tx: Transaction, project: string, record: Artwork, files: Map<string, FileInfo>) {
  const { inputs, outputs } = lineage(record);
  const reused = outputs.filter(id => !files.has(id));
  if (!reused.length || !inputs.length) return;
  const cycle = tx.get(`
    WITH RECURSIVE variants AS (
      SELECT id, record FROM artwork_variants WHERE project = ?
    ), edges(parent, child) AS (
      SELECT json_extract(record, '$.variant.sourceId'), id FROM variants
      UNION ALL
      SELECT json_extract(record, '$.variant.maskId'), id FROM variants
      UNION ALL
      SELECT value, variants.id FROM variants, json_each(record, '$.references')
      UNION ALL
      SELECT variants.id, value FROM variants, json_each(record, '$.derivatives')
      UNION ALL
      SELECT variants.id, value FROM variants, json_each(record, '$.variant.effects')
    ), descendants(id) AS (
      SELECT value FROM json_each(?)
      UNION
      SELECT child FROM edges JOIN descendants ON parent = descendants.id
    )
    SELECT 1 FROM descendants WHERE id IN (SELECT value FROM json_each(?)) LIMIT 1
  `, project, JSON.stringify(reused), JSON.stringify(inputs));
  if (cycle) throw new Error('Cyclic artwork lineage');
}

function save(tx: Transaction, project: string, record: Artwork, files: Map<string, FileInfo>) {
  checkLineage(tx, project, record, files);
  for (const [id, file] of files) {
    tx.run(`INSERT INTO artwork_files (project, id, batch, slot, format, width, height, sha256)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      project, id, file.batch, file.slot, file.format, file.width, file.height, file.sha256);
  }
  tx.run('INSERT INTO artwork_variants (project, id, record) VALUES (?, ?, ?)',
    project, record.variant.id, JSON.stringify(record));
}

export class UnknownFile extends Error {}
export class DamagedFile extends Error {}
export class MissingArtworkFile extends DamagedFile {}
export class ArtworkDigestMismatch extends DamagedFile {}

// A turn owns only the batches it stages. Never scan for orphans on a live
// store. A fresh read after settlement also covers a lost COMMIT response.
const staging = new AsyncLocalStorage<Set<() => Promise<void>>>();

export async function withStagedArtwork<T>(work: () => Promise<T>): Promise<T> {
  const batches = new Set<() => Promise<void>>();
  try {
    return await staging.run(batches, work);
  } finally {
    for (const finish of batches) {
      try {
        await finish();
      } catch (error) {
        // An unreadable database is not evidence of rollback. Keep the files.
        process.emitWarning(new Error('Artwork cleanup deferred to offline recovery', { cause: error }));
      }
    }
  }
}

export function hasFile(tx: Snapshot, project: string, id: string) {
  return !!tx.get('SELECT 1 FROM artwork_files WHERE project = ? AND id = ?', project, id);
}

export function artworkStore(db: ReturnType<typeof openDatabase>, directory: string) {
  const root = resolve(directory);

  async function quarantine(folder: string, name: string) {
    await fs.rename(folder, join(root, 'quarantine-' + name));
    await syncDirectory(root);
  }

  async function read(project: string, id: string, authorize?: (tx: Snapshot) => void) {
    const row = db.read(tx => {
      authorize?.(tx);
      return tx.get(`SELECT batch, slot, format, width, height, sha256
        FROM artwork_files WHERE project = ? AND id = ?`,
        Id.parse(project), Id.parse(id));
    });
    if (!row) throw new UnknownFile('Unknown artwork file');
    const parsed = FileInfo.safeParse(row);
    if (!parsed.success) throw new DamagedFile(parsed.error.message, { cause: parsed.error });
    const { batch, slot, ...info } = parsed.data;
    const folder = join(root, batch);
    const path = join(folder, String(slot));
    let bytes: Buffer;
    try {
      if (!(await fs.lstat(folder)).isDirectory()) throw new DamagedFile(`Unsafe artwork folder for ${id}`);
      const stat = await fs.lstat(path);
      if (!stat.isFile() || stat.size > maxBytes) throw new DamagedFile(`Unsafe artwork file for ${id}`);
      bytes = await fs.readFile(path);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new MissingArtworkFile(`Missing artwork file for ${id}`, { cause: error });
      }
      throw error;
    }
    if (digest(bytes) !== info.sha256) throw new ArtworkDigestMismatch(`Artwork digest mismatch for ${id}`);
    return { ...info, bytes };
  }

  async function prepare(project: string, record: Artwork, files: readonly FileInput[]) {
    const links = bindings(record);
    const ids = new Set(links.map(([id]) => id));
    const pending = new Map<string, Buffer>();
    const fileLimit = record.workflow.id === 'flux-concept' ? CONCEPT_MAX_FILE_BYTES : maxBytes;
    for (const { id, bytes } of files) {
      if (!ids.has(id) || pending.has(id)) throw new Error('Unexpected or duplicate artwork file');
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > fileLimit) {
        throw new Error(
          record.workflow.id === 'flux-concept'
            ? 'Concept image exceeds 8 MiB limit'
            : 'Invalid artwork bytes or size',
        );
      }
      pending.set(id, Buffer.from(bytes));
    }
    if (!pending.has(record.variant.id)) throw new Error('Expected new variant bytes');

    const batch = randomUUID();
    const metadata = new Map<string, FileInfo>();
    const sizes = new Map<string, Dimensions>();
    for (const id of ids) {
      const bytes = pending.get(id);
      if (bytes) {
        const image = await inspect(bytes);
        metadata.set(id, { ...image, batch, slot: metadata.size, sha256: digest(bytes) });
        sizes.set(id, image);
      } else {
        const { width, height } = await read(project, id);
        sizes.set(id, { width, height });
      }
    }
    for (const [id, expected] of links) {
      const size = sizes.get(id)!;
      if (expected.length && !expected.some(d => d.width === size.width && d.height === size.height)) {
        throw new Error(`Artwork dimensions do not match ${id}`);
      }
    }

    return { batch, pending, metadata };
  }

  async function stageBatch(project: string, input: Artwork, files: readonly FileInput[]) {
    Id.parse(project);
    const record = Artwork.parse(input);
    const { batch, metadata, pending } = await prepare(project, record, files);
    await fs.mkdir(root, { recursive: true });
    let folder = join(root, 'stage-' + batch);
    await fs.mkdir(folder);
    try {
      await stage(folder, metadata, pending);
      const published = join(root, batch);
      for (let attempt = 0; ; attempt++) {
        try {
          await fs.rename(folder, published);
          break;
        } catch (error) {
          // Windows can transiently refuse a staged directory rename.
          if (process.platform !== 'win32' || attempt === 5 || !(error instanceof Error)
            || !('code' in error) || (error.code !== 'EPERM' && error.code !== 'EBUSY')) throw error;
          await timers.setTimeout(20 * 2 ** attempt);
        }
      }
      folder = published;
      await syncDirectory(root);
      return { batch, folder, insert: (tx: Transaction) => save(tx, project, record, metadata) };
    } catch (error) {
      return abandon(folder, batch, error);
    }
  }

  async function abandon(folder: string, batch: string, error: unknown): Promise<never> {
    let cleanup: { failure: unknown } | undefined;
    try {
      await quarantine(folder, batch);
    } catch (secondary) {
      cleanup = { failure: secondary };
    }
    if (cleanup) {
      throw new AggregateError([error, cleanup.failure], 'Artwork publication and quarantine failed', { cause: error });
    }
    throw error;
  }

  // A worker may lose its claim before settlement. Only the supplied transaction
  // makes the batch visible. Retire the callback before testing for rollback.
  async function stagePublication(project: string, input: Artwork, files: readonly FileInput[]) {
    const { batch, folder, insert } = await stageBatch(project, input, files);
    let retired = false;
    staging.getStore()?.add(async () => {
      retired = true;
      const committed = db.read(tx => tx.get('SELECT 1 FROM artwork_files WHERE batch = ?', batch));
      if (!committed) await quarantine(folder, batch);
    });
    return (tx: Transaction) => {
      if (retired) throw new Error('Staged publication expired');
      insert(tx);
    };
  }

  function publish(project: string, input: Artwork, files: readonly FileInput[]): Promise<void>;
  function publish<T>(project: string, input: Artwork, files: readonly FileInput[], commit: (tx: Transaction) => T): Promise<T>;
  async function publish<T>(project: string, input: Artwork, files: readonly FileInput[],
    commit?: (tx: Transaction) => T): Promise<T | void> {
    const { batch, folder, insert } = await stageBatch(project, input, files);
    try {
      return db.write(tx => {
        insert(tx);
        return commit?.(tx);
      });
    } catch (error) {
      await abandon(folder, batch, error);
    }
  }

  // Offline only: a live publisher may be between rename and COMMIT.
  async function quarantineOrphans() {
    await fs.mkdir(root, { recursive: true });
    const committed = db.read(tx => new Set(tx.all('SELECT DISTINCT batch FROM artwork_files')
      .map(row => row.batch)));
    let count = 0;
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      const name = entry.name;
      if (!entry.isDirectory() || committed.has(name)
        || !FileInfo.shape.batch.safeParse(name.replace(/^stage-/, '')).success) continue;
      await quarantine(join(root, name), name);
      count++;
    }
    return count;
  }

  return { publish, stagePublication, read, quarantineOrphans };
}
