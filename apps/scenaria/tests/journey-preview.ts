import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hash } from '@node-rs/argon2';
import { preview } from 'vite';
import { openApiDatabase, migrateApiDatabase } from '../api/database.ts';
import type { createApi as CreateApi } from '../api/http.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runWorker } from '../worker/runner.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { journeyProvider } from './journey-provider.ts';

export async function freePort() {
  const socket = createServer();
  try {
    await new Promise<void>((done, fail) => {
      socket.once('error', fail).listen(0, '127.0.0.1', done);
    });
    const address = socket.address();
    if (!address || typeof address === 'string') throw new Error('Expected a local TCP address');
    return address.port;
  } finally {
    if (socket.listening) await new Promise<void>(done => { socket.close(() => done()); });
  }
}

export async function journeyPreview(port = 0, comfyOrigin?: string) {
  // Use the packaged Nest entry point so Playwright never transpiles decorators.
  const apiModule = new URL('../dist/node/apps/scenaria/api/http.js', import.meta.url);
  const { createApi } = await import(apiModule.href) as { createApi: typeof CreateApi };
  const origin = 'http://127.0.0.1:' + (port || await freePort());
  const path = await mkdtemp(join(tmpdir(), 'scenaria-journey-'));
  const database = join(path, 'scenaria.sqlite');
  const artworkRoot = join(path, 'art');
  const stop = new AbortController();
  const key = randomBytes(32);
  // Desktop is a loopback stack, so it uses the approved material default (D41).
  const localMaterialRouting = !!comfyOrigin;
  let apiPort = 0;
  let api: Awaited<ReturnType<typeof createApi>> | undefined;
  let apiDb: Awaited<ReturnType<typeof openApiDatabase>> | undefined;
  let db: Awaited<ReturnType<typeof openApiDatabase>> | undefined;
  let ui: Awaited<ReturnType<typeof preview>> | undefined;
  let loop: Promise<void> | undefined;
  const startApi = async () => {
    apiDb = await openApiDatabase(database);
    api = await createApi({ db: apiDb, origin, key, artworkRoot, buildEnabled: true, localMaterialRouting });
    await api.listen(apiPort, '127.0.0.1');
    apiPort = Number(new URL(await api.getUrl()).port);
  };
  const stopApi = async () => {
    if (api) {
      // The API's shutdown hook ends its own SSE streams. The worker stays open.
      await api.close();
      api = undefined;
    }
    apiDb?.close();
    apiDb = undefined;
  };
  const close = async () => {
    stop.abort();
    try {
      await loop;
    } finally {
      try {
        await stopApi();
        await ui?.close();
      } finally {
        db?.close();
        if (!comfyOrigin) await rm(path, { recursive: true, force: true });
      }
    }
  };
  try {
    await startApi();
    const workerDb = db = await openApiDatabase(database);
    await migrateApiDatabase(workerDb);
    const digest = await hash('test');
    const owner = workerDb.write(tx => insertAccount(tx, 'artist', digest));
    const worker = creativeWorker(workerDb, artworkRoot, { localMaterialRouting });
    const fixture = comfyOrigin ? undefined : journeyProvider(workerDb, worker.resolve);
    const provider = fixture?.provider ?? worker.provider(comfyOrigin!);
    ui = await preview({
      configFile: false, build: { outDir: 'dist/harness' },
      preview: { host: '127.0.0.1', port: Number(new URL(origin).port), strictPort: true, cors: false,
        proxy: { '^/(projects|session|concepts)(/|$)': { target: await api!.getUrl() } },
      },
    });
    loop = runWorker(workerDb, provider, worker.handler, stop.signal, { pollMs: 100 });
    return { origin, path, db: workerDb, owner, fixture, store: artworkStore(workerDb, artworkRoot),
      stopApi, startApi, close, loop };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (mode !== 'synthetic' && mode !== 'desktop') throw new Error('Choose synthetic or desktop');
  const comfy = mode === 'desktop' ? process.env.SCENARIA_COMFY_ORIGIN : undefined;
  if (mode === 'desktop' && (!comfy || new URL(comfy).hostname !== '127.0.0.1')) {
    throw new Error('Desktop acceptance requires the configured loopback ComfyUI origin');
  }
  const stack = await journeyPreview(Number(process.argv[3] ?? 0), comfy);
  console.log({ origin: stack.origin, pid: process.pid, mode, path: stack.path });
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(timer);
    await stack.close();
  }
  const { existsSync } = await import('node:fs');
  const timer = setInterval(() => {
    if (existsSync(join(stack.path, 'stop'))) void close();
  }, 250);
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  await stack.loop.catch(async error => { await close(); throw error; });
}
