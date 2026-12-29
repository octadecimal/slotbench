/**
 * Local Scenaria launcher with a persistent SQLite database and artwork store.
 *
 * Build the editor once first:
 *   corepack pnpm --dir apps/scenaria build
 *
 * Provision an account on a new database:
 *   node dist/node/apps/scenaria/api/provision.js <dbPath> <username>
 *
 * Start from `apps/scenaria` (with `--import tsx` for NestJS decorators):
 *   node --import tsx tools/local.ts [--whole-game] [--guided-concepts]
 *
 * New concepts use the guide with reel strips. SCENARIA_GUIDED_CONCEPTS=0 turns it off.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';
import { openApiDatabase } from '../api/database.ts';
import { createApi } from '../api/http.ts';
import { ideaSettings, refuseRetiredSettings, wholeGameSetting } from '../api/settings.ts';
import { localConceptWorkflowDefault } from '../../../libs/scenaria/provider/workflows.ts';
import { openRouterPlanSource } from '../../../libs/scenaria/planning/openrouter.ts';
import { subscriptionPlanSource } from '../../../libs/scenaria/planning/subscription.ts';
import type { PlanSources } from '../../../libs/scenaria/planning/service.ts';
import { planningKeyPath } from './plan-key.ts';
import { freePort } from '../tests/scenaria-test-port.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runWorker } from '../worker/runner.ts';

export interface LocalScenariaOptions {
  dbPath?: string;
  artworkRoot?: string;
  harnessDir?: string;
  comfyOrigin?: string;
  port?: number;
  wholeGame?: boolean;
  planSources?: PlanSources;
  splitConcepts?: boolean;
  guidedConcepts?: boolean;
  sessionKey?: Buffer;
  onWorkerError?: (error: unknown) => void;
}

function loadSessionKey(dbPath: string, provided?: Buffer): Buffer {
  if (provided) return provided;
  const envKey = process.env.SCENARIA_SESSION_KEY;
  if (envKey !== undefined) {
    if (!/^[0-9a-f]{64}$/i.test(envKey)) {
      throw new Error('SCENARIA_SESSION_KEY must be 32 random bytes in hex');
    }
    return Buffer.from(envKey, 'hex');
  }
  const keyFile = join(dirname(dbPath), 'session.key');
  if (existsSync(keyFile)) {
    const hex = readFileSync(keyFile, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/i.test(hex)) {
      throw new Error(`Invalid session key in ${keyFile}; expected 64 hex characters`);
    }
    return Buffer.from(hex, 'hex');
  }
  const bytes = randomBytes(32);
  writeFileSync(keyFile, bytes.toString('hex') + '\n', { mode: 0o600 });
  return bytes;
}

export async function startLocalScenaria(options: LocalScenariaOptions = {}) {
  refuseRetiredSettings();
  const harnessDir = options.harnessDir ?? resolve(import.meta.dirname, '../dist/harness');
  if (!existsSync(join(harnessDir, 'index.html'))) {
    throw new Error('Missing built editor at dist/harness/index.html; run `corepack pnpm --dir apps/scenaria build` first');
  }
  const dbPath = options.dbPath ?? process.env.SCENARIA_DATABASE ?? join(homedir(), '.scenaria', 'local.sqlite');
  mkdirSync(dirname(dbPath), { recursive: true });
  const artworkRoot = options.artworkRoot ?? process.env.SCENARIA_ARTWORK_ROOT ?? dbPath + '.artwork';
  const comfyOrigin = options.comfyOrigin ?? process.env.SCENARIA_COMFY_ORIGIN ?? 'http://127.0.0.1:8188';
  const boundPort = options.port || Number(process.env.PORT || 0) || await freePort();
  const origin = `http://127.0.0.1:${boundPort}`;
  const wholeGame = options.wholeGame ?? (process.env.SCENARIA_WHOLE_GAME !== undefined
    ? wholeGameSetting()
    : true);
  const planning = wholeGame ? ideaSettings() : undefined;
  const subscription = planning && !options.planSources ? subscriptionPlanSource({
    ...planning, model: planning.subscriptionModel, journal: dbPath + '.plan-conversations',
  }) : undefined;
  const planSources = options.planSources ?? (planning && subscription && {
    subscription,
    openrouter: openRouterPlanSource(planningKeyPath(dbPath), planning.openRouterModel, planning.estimatedCostUsd),
  });
  const splitConcepts = options.splitConcepts ?? (process.env.SCENARIA_SPLIT_CONCEPTS !== undefined
    ? process.env.SCENARIA_SPLIT_CONCEPTS === '1'
    : true);
  const guidedConcepts = options.guidedConcepts ?? (process.env.SCENARIA_GUIDED_CONCEPTS !== '0');
  const key = loadSessionKey(dbPath, options.sessionKey);

  const db = await openApiDatabase(dbPath);
  const stop = new AbortController();
  let app: Awaited<ReturnType<typeof createApi>> | undefined;
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  let workerDone: Promise<void> | undefined;
  let closed = false;

  async function close() {
    if (closed) return;
    closed = true;
    stop.abort();
    try {
      await workerDone;
    } catch {
      // Worker errors are reported by the worker watcher before close().
    } finally {
      try {
        await server?.close();
        await app?.close();
      } finally {
        db.close();
      }
    }
  }

  try {
    await subscription?.recover().catch(() => {
      console.error('Idea planning could not clean a previous conversation. Subscription planning will retry cleanup before sending an idea.');
    });
    const worker = creativeWorker(db, artworkRoot, {
      localMaterialRouting: true,
      splitConcepts,
      localTighterEdge: true,
      wholeGame,
    });
    const provider = worker.provider(comfyOrigin);
    app = await createApi({
      db,
      origin,
      key,
      artworkRoot,
      buildEnabled: true,
      localMaterialRouting: true,
      checkModels: (workflow, signal) => provider.dependencies(workflow, signal),
      splitConcepts,
      wholeGame,
      ...(guidedConcepts && { localConceptDefault: localConceptWorkflowDefault }),
      ...(planSources && { planSources }),
      localStop: stop.signal,
    });
    await app.listen(0, '127.0.0.1');
    const apiUrl = await app.getUrl();

    server = await preview({
      configFile: false,
      build: { outDir: harnessDir },
      preview: {
        host: '127.0.0.1',
        port: boundPort,
        strictPort: true,
        cors: false,
        proxy: {
          '^/(projects|session|concepts|plan-idea)(/|$)': {
            target: apiUrl,
          },
        },
      },
    });
    const url = server.resolvedUrls!.local[0]!;

    workerDone = runWorker(db, provider, worker.handler, stop.signal);
    void workerDone.catch(async error => {
      if (stop.signal.aborted) return;
      await close().catch(() => undefined);
      if (options.onWorkerError) {
        options.onWorkerError(error);
      } else {
        console.error('Local worker failed:', error);
        process.exitCode = 1;
      }
    });

    return { url, apiUrl, dbPath, artworkRoot, wholeGame, splitConcepts, guidedConcepts, db, close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const wholeGameFlag = process.argv.includes('--whole-game');
  const guidedConceptsFlag = process.argv.includes('--guided-concepts');
  const instance = await startLocalScenaria({
    ...(wholeGameFlag && { wholeGame: true }),
    ...(guidedConceptsFlag && { guidedConcepts: true }),
  });
  console.log({
    url: instance.url,
    apiUrl: instance.apiUrl,
    dbPath: instance.dbPath,
    wholeGame: instance.wholeGame,
    guidedConcepts: instance.guidedConcepts,
    pid: process.pid,
  });
  const shutdown = () => { void instance.close().then(() => process.exit(0)); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
