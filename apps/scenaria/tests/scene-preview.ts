import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { hash } from '@node-rs/argon2';
import { preview } from 'vite';
import { createApi } from '../api/http.ts';
import { lanternImages } from '../studio/scene/fixture.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { editScene, initialize, openScene } from '../../../libs/scenaria/revisions/index.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';
import { seedArtwork } from './revision-fixture.ts';

// A standalone, disposable preview only. No guest/session routes or private
// data are exposed by the bridge. All edits traverse the real Nest controller.
const dir = mkdtempSync(join(tmpdir(), 'scene-preview-'));
const db = openDatabase(join(dir, 'demo.sqlite'));
const origin = 'https://fixture.example';
const app = await createApi({ db, origin, key: randomBytes(32) });
const digest = await hash('test');
const ownerId = db.write(tx => insertAccount(tx, 'demo', digest));
const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
  requestId: 'demo', name: 'Lantern garden',
}).project);
const scope = { ownerId, projectId };
const { plan, command, alternate } = await seedArtwork(db, dir, projectId, sceneId, 'left-2', lanternImages());
const nested = scene(true);
plan.roots = nested.hierarchy.roots;
plan.elements.push({ id: 'pair', kind: 'group', name: 'Lantern pair', children: ['left', 'right'] });
command.document = { ...nested, projectId, sceneId, variants: [...nested.variants, alternate] };
db.write(tx => initialize(tx, scope, plan, command, 'Build'));
const guest = await app.inject('/session');
function credentials(response: typeof guest) {
  return { origin, cookie: String(response.headers['set-cookie']).split(';')[0]!,
    'x-csrf-token': String(response.json().csrfToken) };
}
const login = await app.inject({ method: 'POST', url: '/session', headers: credentials(guest),
  payload: { username: 'demo', password: 'test' } });
if (login.statusCode !== 200) throw new Error('Could not start demo session');
const headers = credentials(login);
const server = await preview({
  configFile: false, build: { outDir: resolve('dist/harness') },
  preview: { host: '127.0.0.1', port: Number(process.argv[2] ?? 0), strictPort: true, cors: false },
  plugins: [{ name: 'scene-fixture', configurePreviewServer(vite) {
    vite.middlewares.use('/fixture', async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      try {
        const path = req.url ?? '';
        const post = req.method === 'POST';
        if (req.headers['x-scene-demo'] !== '1' || (!post && req.method !== 'GET')
          || !/^\/(?:commands|restore|automatic|history(?:\/[\w-]+)?)?$/.test(path)) {
          res.writeHead(404).end();
          return;
        }
        if (post && path === '/automatic') {
          db.write(tx => {
            const { scene } = openScene(tx, scope);
            if (scene.state !== 'built') throw new Error();
            const opacity = scene.layouts.landscape.placements['right-glow']!.opacity === 0.35 ? 0.75 : 0.35;
            editScene(tx, scope, { commandId: randomUUID(), expectedRevision: scene.revisionId,
              target: 'right-glow', edit: { type: 'AdjustEffect', opacity } },
            { actor: 'director', promptId: 'Lighting' });
          });
          res.end('{}');
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          if ((size += chunk.length) > 1024 * 1024) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        const url = '/projects/' + projectId + '/scene' + (path === '/' ? '' : path);
        const response = post
          ? await app.inject({ url, headers, method: 'POST', payload: JSON.parse(Buffer.concat(chunks).toString()) })
          : await app.inject({ url, headers });
        res.writeHead(response.statusCode).end(response.body);
      } catch {
        res.writeHead(409).end('{}');
      }
    });
  } }],
});
const url = server.resolvedUrls!.local[0] + 'scene.html';
const stopFile = join(dir, 'stop');
console.log({ url, stopFile, pid: process.pid });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  await server.close();
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
const timer = setInterval(() => { if (existsSync(stopFile)) void close(); }, 500);
process.once('SIGINT', close);
process.once('SIGTERM', close);
if (process.send) {
  process.once('disconnect', close);
  process.send(url);
}
