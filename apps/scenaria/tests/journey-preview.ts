import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hash } from '@node-rs/argon2';
import { preview } from 'vite';
import { openApiDatabase, migrateApiDatabase } from '../api/database.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runWorker } from '../worker/runner.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { credentials, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { journeyProvider } from './journey-provider.ts';
import { splitModel, type SplitModelOptions } from './split-model.ts';
import { freePort } from './scenaria-test-port.ts';

type Options = {
  /** Play the local app, with models that split a concept without mistakes. */
  split?: SplitModelOptions;
  /** Keep the data here and reopen it next time. */
  folder?: string | undefined;
  /** Turn building off until `startApi` runs again. */
  building?: boolean;
  /** The version of the concept workflow that new concepts get, when not version 1. */
  conceptVersion?: string;
  /** Offer the ways to split without checking models, as the hosted app does. */
  unchecked?: boolean;
};

export async function journeyPreview(port = 0, comfyOrigin?: string, { split, folder, building = true, conceptVersion, unchecked = false }: Options = {}) {
  // Use the packaged Nest entry point so Playwright never transpiles decorators.
  const { createApi } = await import('../dist/node/apps/scenaria/api/http.js');
  const origin = 'http://127.0.0.1:' + (port || await freePort());
  if (folder) await mkdir(folder, { recursive: true });
  const path = folder ?? await mkdtemp(join(tmpdir(), 'scenaria-journey-'));
  const database = join(path, 'scenaria.sqlite');
  const artworkRoot = join(path, 'art');
  const stop = new AbortController();
  const key = randomBytes(32);
  // Desktop is a loopback stack, so it uses the approved material default (D41).
  const localMaterialRouting = !!comfyOrigin || !!split;
  let apiPort = 0;
  let api: Awaited<ReturnType<typeof createApi>> | undefined;
  let apiDb: Awaited<ReturnType<typeof openApiDatabase>> | undefined;
  let db: Awaited<ReturnType<typeof openApiDatabase>> | undefined;
  let ui: Awaited<ReturnType<typeof preview>> | undefined;
  let loop: Promise<void> | undefined;
  let checkModels: Parameters<typeof createApi>[0]['checkModels'];
  const startApi = async (buildEnabled = true, version = conceptVersion) => {
    apiDb = await openApiDatabase(database);
    api = await createApi({ db: apiDb, origin, key, artworkRoot, buildEnabled,
      localMaterialRouting: localMaterialRouting && !unchecked,
      ...(localMaterialRouting && !unchecked && { checkModels: (workflow, signal) => checkModels!(workflow, signal) }),
      ...(unchecked && { splitConcepts: true }),
      ...(version && { localConceptDefault: { id: 'flux-concept', version } }) });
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
        if (!comfyOrigin && !folder) await rm(path, { recursive: true, force: true });
      }
    }
  };
  try {
    await startApi(building);
    const workerDb = db = await openApiDatabase(database);
    await migrateApiDatabase(workerDb);
    const digest = await hash('test');
    const owner = workerDb.write(tx => credentials(tx, 'artist')?.id ?? insertAccount(tx, 'artist', digest));
    const worker = creativeWorker(workerDb, artworkRoot, { localMaterialRouting, splitConcepts: localMaterialRouting, localTighterEdge: localMaterialRouting });
    const models = split && splitModel(workerDb, worker.resolve, split);
    const fixture = comfyOrigin || split ? undefined : journeyProvider(workerDb, worker.resolve);
    const provider = (models ?? fixture)?.provider ?? worker.provider(comfyOrigin!);
    checkModels = (workflow, signal) => provider.dependencies!(workflow, signal);
    ui = await preview({
      configFile: false, build: { outDir: 'dist/harness' },
      preview: { host: '127.0.0.1', port: Number(new URL(origin).port), strictPort: true, cors: false,
        proxy: { '^/(projects|session|concepts)(/|$)': { target: await api!.getUrl() } },
      },
    });
    loop = runWorker(workerDb, provider, worker.handler, stop.signal, { pollMs: 100 });
    return { origin, path, db: workerDb, owner, fixture, models, store: artworkStore(workerDb, artworkRoot),
      stopApi, startApi, close, loop };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (mode !== 'synthetic' && mode !== 'split' && mode !== 'desktop') throw new Error('Choose synthetic, split or desktop');
  const comfy = mode === 'desktop' ? process.env.SCENARIA_COMFY_ORIGIN : undefined;
  if (mode === 'desktop' && (!comfy || new URL(comfy).hostname !== '127.0.0.1')) {
    throw new Error('Desktop acceptance requires the configured loopback ComfyUI origin');
  }
  const stack = await journeyPreview(Number(process.argv[3] ?? 0), comfy, { ...(mode === 'split' && { split: {} }), folder: process.argv[4] });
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
  process.once('SIGINT', () => { void close(); });
  process.once('SIGTERM', () => { void close(); });
  await stack.loop.catch(async error => { await close(); throw error; });
}
