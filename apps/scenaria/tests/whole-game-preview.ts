// Isolated synthetic preview of the whole-game fixture in the real editor, with no image host.
// Run after `corepack pnpm exec nx run scenaria:build`:
//   node --import tsx tests/whole-game-preview.ts [port]
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { preview } from 'vite';
import { z } from 'zod';
import { createApi } from '../api/http.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';

const fixturePath = (name: string) => fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/' + name));
const [port = '0'] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), 'whole-game-preview-'));
const db = openDatabase(join(dir, 'demo.sqlite'));
db.migrate(projectMigrations);
const origin = 'http://127.0.0.1:4173';
const digest = await hash('test');
const ownerId = db.write(tx => insertAccount(tx, 'test', digest));
const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
  requestId: 'whole-game-demo', name: 'Whole Game',
}).project);
db.migrate(appMigrations);

const store = artworkStore(db, join(dir, 'art'));
const scene = BuiltScene.parse(JSON.parse(readFileSync(fixturePath('whole-game.json'), 'utf8')));
scene.projectId = projectId;
scene.sceneId = sceneId;

const files = z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(fixturePath('whole-game-images.json'), 'utf8')));
const rawPng = async (id: string, bw = false) => {
  const file = files[id];
  if (!file) throw new Error(`Missing fixture image for ${id}`);
  const img = sharp(fixturePath(file)).toColourspace('srgb').ensureAlpha();
  if (!bw) return img.png().toBuffer();
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const gray = new Uint8Array(info.width * info.height);
  for (let i = 0; i < gray.length; i++) gray[i] = data[i * 4]!;
  return sharp(gray, { raw: { width: info.width, height: info.height, channels: 1 } }).toColourspace('b-w').png().toBuffer();
};

const published = new Set<string>();
for (const variant of scene.variants) {
  const pack: { id: string; bytes: Buffer }[] = [];
  if (!published.has(variant.id)) {
    published.add(variant.id);
    pack.push({ id: variant.id, bytes: await rawPng(variant.id) });
  }
  if (variant.sourceId !== variant.id && !published.has(variant.sourceId)) {
    published.add(variant.sourceId);
    pack.push({ id: variant.sourceId, bytes: await rawPng(variant.sourceId) });
  }
  if (variant.maskId && !published.has(variant.maskId)) {
    published.add(variant.maskId);
    pack.push({ id: variant.maskId, bytes: await rawPng(variant.maskId, true) });
  }
  if (variant.effects) {
    for (const eid of [variant.effects.shadow, variant.effects.glow]) {
      if (!published.has(eid)) {
        published.add(eid);
        pack.push({ id: eid, bytes: await rawPng(eid) });
      }
    }
  }
  await store.publish(projectId, {
    variant,
    prompt: 'Whole game fixture',
    provider: 'fixture',
    model: 'test',
    workflow: { id: 'test', version: '1' },
    settings: {},
    references: [],
    derivatives: [],
  }, pack);
}

const extraIds = Object.keys(files).filter(id => !published.has(id));
if (extraIds.length) {
  const carrier = { ...scene.variants[0]!, id: 'wg-extra-carrier', assetId: 'wg-extra-carrier' };
  const pack: { id: string; bytes: Buffer }[] = [{ id: carrier.id, bytes: await rawPng(scene.variants[0]!.id) }];
  for (const id of extraIds) {
    published.add(id);
    pack.push({ id, bytes: await rawPng(id, id === scene.grid.maskId) });
  }
  await store.publish(projectId, {
    variant: carrier,
    prompt: 'Whole game extra pictures',
    provider: 'fixture',
    model: 'test',
    workflow: { id: 'test', version: '1' },
    settings: {},
    references: [],
    derivatives: extraIds,
  }, pack);
}

db.write(tx => {
  const approval = {
    projectId, sceneId, approvalId: 'app-1', planRevision: 1, conceptId: scene.variants[0]!.sourceId,
    source: scene.layouts.landscape.size,
    grid: {
      columns: scene.grid.columns, rows: scene.grid.rows, opening: scene.grid.opening,
      symbols: Array(scene.grid.columns * scene.grid.rows).fill('sun'),
    },
    roots: ['bg', 'reels'],
    elements: [
      { id: 'bg', name: 'Background', kind: 'background', region: { x: 0, y: 0, width: 10, height: 10 } },
      { id: 'reels', name: 'Reels', kind: 'reels' },
    ],
  };
  const initCmd = { type: 'InitializeScene', commandId: 'init-1', approvalId: 'app-1', planRevision: 1, document: scene };
  tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
    sceneId, scene.revisionId, JSON.stringify(scene));
  tx.run(`INSERT INTO scene_receipts(scene, command, revision, account, request, point, inverse)
    VALUES (?, ?, ?, ?, ?, ?, NULL)`,
  sceneId, 'init-1', scene.revisionId, ownerId,
  JSON.stringify({ approval, command: initCmd, promptId: 'prompt-1' }),
  JSON.stringify({ commandId: 'init-1', revisionId: scene.revisionId, at: 1, actor: 'director', changes: [], kind: 'prompt', promptId: 'prompt-1' }));
  appendEvent(tx, projectId, JSON.stringify({ type: 'revision', sceneId, revisionId: scene.revisionId }));
});

const app = await createApi({
  db, origin, key: randomBytes(32), artworkRoot: join(dir, 'art'),
  buildEnabled: true,
  localComparison: true,
  localMaterialRouting: true,
  splitConcepts: true,
  checkModels: () => Promise.resolve({ status: 'offline', missingFiles: [] }),
});
await app.listen(0, '127.0.0.1');

const prefix = 'wg' + randomBytes(6).toString('hex');
const server = await preview({
  configFile: false, build: { outDir: 'dist/harness' },
  preview: {
    host: '127.0.0.1', port: Number(port), strictPort: true, cors: false,
    proxy: {
      '^/(projects|session|concepts)(/|$)': {
        target: await app.getUrl(),
        configure(proxy) {
          proxy.on('proxyReq', (out, req) => {
            out.setHeader('origin', origin);
            const cookies = (req.headers.cookie ?? '').split('; ').filter(cookie => cookie.startsWith(prefix));
            out.setHeader('cookie', cookies.map(cookie => cookie.replace(prefix, '__Host-scenaria')).join('; '));
          });
          proxy.on('proxyRes', incoming => {
            const cookies = incoming.headers['set-cookie'];
            if (cookies) incoming.headers['set-cookie'] = cookies.map(cookie => cookie.replace('__Host-scenaria', prefix));
          });
        },
      },
    },
  },
});
const url = server.resolvedUrls!.local[0]!;
const stopFile = join(dir, 'stop');
console.log({ url, stopFile, pid: process.pid, account: 'test', password: 'test' });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  await app.close();
  await server.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
const timer = setInterval(() => { if (existsSync(stopFile)) void close(); }, 500);
process.once('SIGINT', () => { void close(); });
process.once('SIGTERM', () => { void close(); });
if (process.send) {
  process.once('disconnect', () => { void close(); });
  process.send(url);
}
