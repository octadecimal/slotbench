import assert from 'node:assert/strict';
import fs, { mkdtemp, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import timers from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { artworkMigrations, artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { syntheticImages } from '../../../libs/scenaria/testing/images.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'scenaria-art-'));
  const root = join(dir, 'images');
  const path = join(dir, 'test.sqlite');
  let db = openDatabase(path);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  db.migrate(artworkMigrations);
  return {
    db, root, store: artworkStore(db, root),
    async relocate() {
      db.close();
      const moved = join(dir, 'moved');
      await rename(root, moved);
      db = openDatabase(path);
      db.migrate(artworkMigrations);
      return { db, store: artworkStore(db, moved) };
    },
  };
}

const variant = scene().variants[0]!;
const record = {
  variant,
  prompt: '  Light the lantern.\n  Keep the sky.  ',
  provider: 'fake', model: 'test model',
  workflow: { id: 'extract', version: 'v1' },
  settings: { seed: 0, sampler: { steps: 8 } },
  references: ['painting'], derivatives: ['thumbnail'],
};

async function png(width: number, height: number, color = 'red') {
  return sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
}

function original(id: string) {
  const source = { width: 4, height: 3 };
  return {
    ...record, references: [] as string[], derivatives: [] as string[],
    variant: {
      id, sourceId: id, assetId: 'original', pivot: { x: 2, y: 1 },
      crop: { source, region: { ...source, x: 0, y: 0 }, output: source },
    },
  };
}

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4, 'ascii');
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

void test('rejects rotated and mirrored originals, preserving identity-oriented bytes', async t => {
  const { store } = await fixture(t);
  for (const format of ['jpeg', 'webp', 'png'] as const) {
    for (const orientation of [1, 2, 6]) {
      const id = format + orientation;
      const bytes = await sharp(await png(4, 3)).withMetadata({ orientation }).toFormat(format).toBuffer();
      const publish = store.publish('demo', original(id), [{ id, bytes }]);
      if (orientation === 1) {
        await publish;
        assert.deepEqual((await store.read('demo', id)).bytes, bytes);
      } else {
        await assert.rejects(publish, /orientation/i);
      }
    }
  }
});

void test('rejects APNG chunks even when the decoder sees a single still image', async t => {
  const { store } = await fixture(t);
  const still = await png(4, 3);
  const offset = still.indexOf('IDAT');
  const data = still.subarray(offset + 4, offset + 4 + still.readUInt32BE(offset - 4));
  const frame = (sequence: number) => {
    const header = Buffer.alloc(26);
    header.writeUInt32BE(sequence);
    header.writeUInt32BE(4, 4);
    header.writeUInt32BE(3, 8);
    header.writeUInt16BE(1, 20);
    return chunk('fcTL', header);
  };
  const control = chunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]));
  const second = chunk('fdAT', Buffer.concat([Buffer.from([0, 0, 0, 2]), data]));
  const header = still.subarray(0, offset - 4);
  const end = still.subarray(-12);
  const first = still.subarray(offset - 4, -12);
  const animated = Buffer.concat([header, control, frame(0), first, frame(1), second, end]);
  assert.equal((await sharp(animated).metadata()).pages ?? 1, 1);
  for (const bytes of [animated, Buffer.concat([header, first, second, end])]) {
    await assert.rejects(store.publish('demo', original('a'), [{ id: 'a', bytes }]), /animated/i);
  }
  const comment = chunk('tEXt', Buffer.from('Note\0acTL fcTL fdAT'));
  const bytes = Buffer.concat([header, comment, first, end]);
  await store.publish('demo', original('a'), [{ id: 'a', bytes }]);
  assert.deepEqual((await store.read('demo', 'a')).bytes, bytes);
});

async function files() {
  const images = syntheticImages();
  const result = [];
  for (const id of ['painting', variant.id, variant.maskId!, variant.effects!.shadow, variant.effects!.glow]) {
    const size = id === 'painting' ? variant.crop.source : variant.crop.output;
    const bytes = await sharp(images.get(id), { raw: { ...size, channels: 4 } }).png().toBuffer();
    result.push({ id, bytes });
  }
  result.push({ id: 'thumbnail', bytes: await png(5, 10) });
  return result;
}

void test('only an uncropped original can name itself as source, never as input or auxiliary output', async t => {
  const { store, root } = await fixture(t);
  const a = original('a');
  const { crop } = a.variant;
  const files = [{ id: 'a', bytes: await png(4, 3) }];
  const cropped = { ...crop, region: { ...crop.region, width: 3, x: 1 } };
  for (const input of [
    { ...a, references: ['a'] },
    { ...a, derivatives: ['a'] },
    { ...a, variant: { ...a.variant, crop: cropped } },
    { ...a, variant: { ...a.variant, maskId: 'a' } },
    { ...a, variant: { ...a.variant, effects: { shadow: 'a', glow: 'a' } } },
  ]) {
    await assert.rejects(store.publish('demo', input, files), /lineage/i);
  }
  await assert.rejects(store.publish('demo', {
    ...a, references: ['preview'], derivatives: ['preview'],
  }, [...files, { id: 'preview', bytes: await png(1, 1) }]), /lineage/i);
  assert.equal(existsSync(root), false);
  await store.publish('demo', a, files);
});

void test('rejects cyclic derivatives across saved sources and references but allows shared files', async t => {
  const { store, db } = await fixture(t);
  const bytes = await png(4, 3);
  const file = (id: string) => ({ id, bytes });
  const a = { ...original('a'), derivatives: ['preview'] };
  await store.publish('demo', a, [file('a'), file('preview')]);
  const b = original('b');
  await store.publish('demo', {
    ...b, variant: { ...b.variant, sourceId: 'preview', effects: { shadow: 'dark', glow: 'light' } },
  }, [file('b'), file('dark'), file('light')]);
  // a -> preview -> b -> c -> a, or b -> c -> b.
  for (const derivative of ['a', 'b']) {
    const cyclic = { ...original('c'), references: ['b'], derivatives: [derivative] };
    await assert.rejects(store.publish('demo', cyclic, [file('c')]), /lineage/i);
    assert.throws(() => db.read(tx => getArtwork(tx, 'demo', 'c')), /Unknown artwork/);
  }
  const c = { ...original('c'), references: ['a'], derivatives: ['preview'] };
  await store.publish('demo', c, [file('c')]);
  assert.deepEqual(db.read(tx => getArtwork(tx, 'demo', 'c')), c);
  await store.publish('other', { ...original('c'), references: ['b'], derivatives: ['a'] },
    [file('a'), file('b'), file('c')]);
});

void test('an effect cannot also be the source, mask or generation reference of its own variant', async t => {
  const { store } = await fixture(t);
  const bytes = await png(4, 3);
  const a = original('a');
  const effects = { shadow: 'dark', glow: 'light' };
  const output = { ...a.variant, effects };
  const files = ['a', 'dark', 'light'].map(id => ({ id, bytes }));
  for (const input of [
    { ...a, variant: output, references: ['dark'] },
    { ...a, variant: { ...output, sourceId: 'light' } },
    { ...a, variant: { ...output, maskId: 'dark' } },
    { ...a, variant: { ...a.variant, maskId: 'dark' }, derivatives: ['dark', 'light'] },
  ]) {
    await assert.rejects(store.publish('demo', input, files), /lineage/i);
  }
});

void test('lineage follows stored and reused effects and masks without blocking legitimate sharing', async t => {
  const { store, db } = await fixture(t);
  const bytes = await png(4, 3);
  const file = (id: string) => ({ id, bytes });
  const effects = { shadow: 'dark', glow: 'light' };
  const a = original('a');
  await store.publish('demo', {
    ...a, variant: { ...a.variant, effects, maskId: 'mask' }, derivatives: ['preview'],
  }, ['a', 'dark', 'light', 'mask', 'preview'].map(file));

  const b = original('b');
  for (const input of [
    // a -> dark -> b -> a, and the same path through glow.
    { ...b, variant: { ...b.variant, sourceId: 'dark' }, derivatives: ['a'] },
    { ...b, references: ['light'], derivatives: ['a'] },
    // An earlier derivative used as a new mask closes the loop.
    { ...b, variant: { ...b.variant, maskId: 'preview' }, derivatives: ['a'] },
    // mask -> a -> b -> mask, with the reused mask now an effect.
    { ...b, references: ['a'], variant: { ...b.variant, effects: { ...effects, glow: 'mask' } } },
  ]) {
    await assert.rejects(store.publish('demo', input, [file('b')]), /lineage/i);
    assert.throws(() => db.read(tx => getArtwork(tx, 'demo', 'b')), /Unknown artwork/);
  }

  const shared = { ...b, references: ['a'], variant: { ...b.variant, effects, maskId: 'mask' } };
  await store.publish('demo', shared, [file('b')]);
  assert.deepEqual(db.read(tx => getArtwork(tx, 'demo', 'b')), shared);
});

void test('legacy lineage remains readable but cannot be published again', async t => {
  const { store, db } = await fixture(t);
  const a = original('a');
  const files = [{ id: 'a', bytes: await png(4, 3) }];
  await store.publish('demo', a, files);
  const legacy = { ...a, references: ['a'] };
  const replace = (value: unknown) => db.write(tx => tx.run(
    "UPDATE artwork_variants SET record = ? WHERE project = 'demo' AND id = 'a'", JSON.stringify(value)));
  replace(legacy);
  assert.deepEqual(db.read(tx => getArtwork(tx, 'demo', 'a')), legacy);
  await assert.rejects(store.publish('other', legacy, files), /lineage/i);
  replace({ ...legacy, references: [42] });
  assert.throws(() => db.read(tx => getArtwork(tx, 'demo', 'a')), /references/);
});

void test('moving the storage root preserves both variants, original bytes and generation records', async t => {
  const first = await fixture(t);
  const original = await files();
  await first.store.publish('demo', record, original);
  assert.deepEqual(first.db.read(tx => getArtwork(tx, 'demo', variant.id)), record);
  const revised = {
    ...record, variant: { ...variant, id: 'left-2' }, references: [variant.id],
    derivatives: [], workflow: { id: 'regenerate', version: 'v2' },
  };
  const replacement = await png(40, 80);
  await first.store.publish('demo', revised, [{ id: 'left-2', bytes: replacement }]);
  const { db, store } = await first.relocate();
  assert.deepEqual(db.read(tx => getArtwork(tx, 'demo', variant.id)), record);
  assert.deepEqual(db.read(tx => getArtwork(tx, 'demo', 'left-2')), revised);
  for (const { id, bytes } of original) {
    const saved = await store.read('demo', id);
    assert.equal(saved.format, 'png');
    assert.deepEqual(saved.bytes, bytes);
  }
  assert.deepEqual((await store.read('demo', 'left-2')).bytes, replacement);
});

void test('project scope applies to reads and every link, including generation references', async t => {
  const { store, db } = await fixture(t);
  const all = await files();
  await store.publish('demo', record, all);
  assert.throws(() => db.read(tx => getArtwork(tx, 'other', variant.id)), /Unknown artwork/);
  await assert.rejects(store.read('other', variant.id), /Unknown artwork/);
  for (const missing of all.filter(file => file.id !== variant.id)) {
    await assert.rejects(store.publish('other', record, all.filter(f => f !== missing)), /Unknown artwork/);
  }
  await store.publish('other', {
    ...record, variant: { ...variant, id: 'foreign' },
  }, all.map(file => file.id === variant.id ? { ...file, id: 'foreign' } : file));
  await assert.rejects(store.publish('demo', {
    ...record, variant: { ...variant, id: 'forged' }, references: ['foreign'],
  }, [{ id: 'forged', bytes: await png(40, 80) }]), /Unknown artwork/);
});

void test('only validated file keys reach the filesystem', async t => {
  const { store, db } = await fixture(t);
  const all = await files();
  for (const path of ['../outside', '..\\outside', '/root', 'C:\\test']) {
    await assert.rejects(store.publish(path, record, all));
    await assert.rejects(store.publish('demo', { ...record, variant: { ...variant, sourceId: path } }, all));
    await assert.rejects(store.read('demo', path));
  }
  await store.publish('demo', record, all);
  db.write(tx => tx.run("UPDATE artwork_files SET batch = '../outside' WHERE id = ?", variant.id));
  await assert.rejects(store.read('demo', variant.id), /UUID/i);
});

void test('rejects damaged streams, unsupported formats, excessive size and incorrect registration', async t => {
  const { store, db } = await fixture(t);
  const all = await files();
  const valid = all.find(file => file.id === variant.id)!.bytes;
  const broken = valid.subarray(0, Math.floor(valid.length * 0.75));
  assert.equal((await sharp(broken).metadata()).width, 40);
  for (const [id, bytes] of [
    [variant.id, broken],
    [variant.id, await sharp(valid).gif().toBuffer()],
    ['thumbnail', await png(8193, 1)],
    ['painting', await png(1, 1)],
    [variant.id, await png(80, 40)],
    [variant.maskId!, await png(2, 2)],
    [variant.effects!.shadow, await png(1, 1)],
  ] as const) {
    await assert.rejects(store.publish('demo', record, all.map(f => f.id === id ? { id, bytes } : f)));
    assert.throws(() => db.read(tx => getArtwork(tx, 'demo', variant.id)), /Unknown artwork/);
  }
});

void test('a partial staged write is quarantined and a retry can use the same IDs', async t => {
  const { store, root } = await fixture(t);
  const all = await files();
  const write = fs.writeFile;
  t.mock.method(fs, 'writeFile', (path: string, data: Buffer) => write(path, data.subarray(0, 8)), { times: 1 });
  await assert.rejects(store.publish('demo', record, all), /digest mismatch/i);
  await assert.rejects(store.read('demo', variant.id), /Unknown artwork/);
  const entries = await fs.readdir(root);
  assert.equal(entries.length, 1);
  assert.match(entries[0]!, /^quarantine-/);
  await store.publish('demo', record, all);
  assert.deepEqual((await store.read('demo', 'painting')).bytes, all[0]!.bytes);
});

for (const { platform, code, failures, waits } of [
  { platform: 'win32', code: 'EPERM', failures: 2, waits: [20, 40] },
  { platform: 'win32', code: 'EBUSY', failures: 6, waits: [20, 40, 80, 160, 320] },
  { platform: 'linux', code: 'EPERM', failures: 1, waits: [] },
  { platform: 'win32', code: 'EACCES', failures: 1, waits: [] },
]) {
  void test(`artwork publication on ${platform} after ${code} (${failures} failures)`, async t => {
    const { store, db, root } = await fixture(t);
    const bytes = await png(4, 3);
    const actualPlatform = process.platform;
    t.after(() => { Object.defineProperty(process, 'platform', { value: actualPlatform }); });
    const delay = t.mock.method(timers, 'setTimeout', (ms?: number) => Promise.resolve(ms));
    const denied = Object.assign(new Error('Artwork rename failed'), { code });
    const destinations: string[] = [];
    t.mock.method(fs, 'rename', async (from: string, to: string) => {
      if (!basename(to).startsWith('quarantine-')) {
        Object.defineProperty(process, 'platform', { value: platform });
        destinations.push(to);
        if (destinations.length <= failures) throw denied;
      } else {
        Object.defineProperty(process, 'platform', { value: actualPlatform });
      }
      await rename(from, to);
    });
    const commit = t.mock.fn();
    const publication = store.publish('demo', original('a'), [{ id: 'a', bytes }], commit);
    if (failures === 2) {
      await publication;
      assert.deepEqual(await fs.readdir(root), [basename(destinations[0]!)]);
      assert.deepEqual((await store.read('demo', 'a')).bytes, bytes);
      assert.equal(commit.mock.callCount(), 1);
    } else {
      await assert.rejects(publication, error => error === denied);
      assert.deepEqual(await fs.readdir(root), [`quarantine-${basename(destinations[0]!)}`]);
      await assert.rejects(store.read('demo', 'a'), /Unknown artwork/);
      assert.throws(() => db.read(tx => getArtwork(tx, 'demo', 'a')), /Unknown artwork/);
      assert.equal(commit.mock.callCount(), 0);
    }
    assert.equal(destinations.length, waits.length + 1);
    assert.deepEqual(delay.mock.calls.map(call => call.arguments[0]), waits);
  });
}

void test('publication precedes the shared commit and rollback quarantines the whole batch', async t => {
  const { store, db, root } = await fixture(t);
  await assert.rejects(store.publish('demo', record, await files(), tx => {
    assert.deepEqual(getArtwork(tx, 'demo', variant.id), record);
    const rows = tx.all('SELECT batch, slot FROM artwork_files');
    assert.equal(rows.length, 6);
    for (const row of rows) {
      assert.ok(existsSync(join(root, String(row.batch), String(row.slot))));
    }
    throw new Error('Stale command');
  }), /Stale command/);
  assert.throws(() => db.read(tx => getArtwork(tx, 'demo', variant.id)), /Unknown artwork/);
  await assert.rejects(store.read('demo', 'painting'), /Unknown artwork/);
  const entries = await fs.readdir(root);
  assert.equal(entries.length, 1);
  assert.match(entries[0]!, /^quarantine-/);
  assert.equal((await fs.readdir(join(root, entries[0]!))).length, 6);
});

void test('a failed quarantine preserves both errors and leaves the batch recoverable', async t => {
  const { store } = await fixture(t);
  const stale = new Error('Stale job');
  const denied = new Error('Quarantine unavailable');
  const move = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to.includes('quarantine-')) throw denied;
    await rename(from, to);
  });
  await assert.rejects(store.publish('demo', record, await files(), () => { throw stale; }), error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors[0], stale);
    assert.equal(error.errors[1], denied);
    return true;
  });
  move.mock.restore();
  await assert.rejects(store.read('demo', variant.id), /Unknown artwork/);
  assert.equal(await store.quarantineOrphans(), 1);
});

void test('concurrent publications cannot overwrite the winner or leave mixed files', async t => {
  const { store, db } = await fixture(t);
  const all = await files();
  const replacement = await png(40, 80);
  const versions = [all, all.map(f => f.id === variant.id ? { ...f, bytes: replacement } : f)];
  const attempts = await Promise.allSettled(versions.map((files, i) =>
    store.publish('demo', { ...record, prompt: String(i) }, files)));
  assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1);
  const winner = attempts.findIndex(a => a.status === 'fulfilled');
  assert.equal(db.read(tx => getArtwork(tx, 'demo', variant.id)).prompt, String(winner));
  assert.deepEqual((await store.read('demo', variant.id)).bytes, versions[winner]![1]!.bytes);
});

void test('missing or damaged bytes are reported against their stable ID, never silently replaced', async t => {
  const { store, db, root } = await fixture(t);
  await store.publish('demo', record, await files());
  const row = db.read(tx => tx.get('SELECT batch, slot FROM artwork_files WHERE id = ?', variant.id))!;
  const path = join(root, String(row.batch), String(row.slot));
  await fs.writeFile(path, await png(40, 80));
  await assert.rejects(store.read('demo', variant.id), /digest mismatch.*left-1/);
  await fs.unlink(path);
  await assert.rejects(store.read('demo', variant.id), /Missing artwork.*left-1/);
});

void test('offline recovery quarantines interrupted batches and preserves committed history', async t => {
  const { store, root } = await fixture(t);
  await store.publish('demo', record, await files());
  for (const name of ['stage-' + crypto.randomUUID(), crypto.randomUUID(), 'unrelated']) {
    await fs.mkdir(join(root, name));
  }
  assert.equal(await store.quarantineOrphans(), 2);
  assert.equal(await store.quarantineOrphans(), 0);
  assert.ok(existsSync(join(root, 'unrelated')));
  assert.equal((await store.read('demo', 'painting')).width, 320);
});

void test('a redirected batch cannot escape the storage root', async t => {
  const { store, db, root } = await fixture(t);
  await store.publish('demo', record, await files());
  const row = db.read(tx => tx.get('SELECT batch FROM artwork_files WHERE id = ?', variant.id))!;
  const folder = join(root, String(row.batch));
  const outside = join(root, '..', 'elsewhere');
  await rename(folder, outside);
  await fs.symlink(outside, folder, 'junction');
  await assert.rejects(store.read('demo', variant.id), /Unsafe artwork/);
});
