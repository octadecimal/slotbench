import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';
import { openApiDatabase } from '../api/database.ts';
import { createApi } from '../api/http.ts';
import { refuseRetiredSettings, wholeGameSetting } from '../api/settings.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runWorker } from '../worker/runner.ts';

export interface LocalScenariaOptions {
  dbPath?: string;
  artworkRoot?: string;
  comfyOrigin?: string;
  port?: number;
  wholeGame?: boolean;
  splitConcepts?: boolean;
  origin?: string;
  sessionKey?: Buffer;
}

function loadSessionKey(dbPath: string, provided?: Buffer): Buffer {
  if (provided) return provided;
  const envKey = process.env.SCENARIA_SESSION_KEY;
  if (envKey) {
    if (!/^[0-9a-f]{64}$/i.test(envKey)) {
      throw new Error('SCENARIA_SESSION_KEY must be 32 random bytes in hex');
    }
    return Buffer.from(envKey, 'hex');
  }
  const keyFile = join(dirname(dbPath), 'session.key');
  if (existsSync(keyFile)) {
    const hex = readFileSync(keyFile, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
  }
  const bytes = randomBytes(32);
  writeFileSync(keyFile, bytes.toString('hex') + '\n', { mode: 0o600 });
  return bytes;
}

export async function startLocalScenaria(options: LocalScenariaOptions = {}) {
  refuseRetiredSettings();
  const dbPath = options.dbPath ?? process.env.SCENARIA_DATABASE ?? join(homedir(), '.scenaria', 'local.sqlite');
  mkdirSync(dirname(dbPath), { recursive: true });
  const artworkRoot = options.artworkRoot ?? process.env.SCENARIA_ARTWORK_ROOT ?? dbPath + '.artwork';
  const comfyOrigin = options.comfyOrigin ?? process.env.SCENARIA_COMFY_ORIGIN ?? 'http://127.0.0.1:8188';
  const port = options.port ?? Number(process.env.PORT ?? 0);
  const wholeGame = options.wholeGame ?? wholeGameSetting();
  const splitConcepts = options.splitConcepts ?? process.env.SCENARIA_SPLIT_CONCEPTS === '1';
  const origin = options.origin ?? 'https://scenaria.local';
  const key = loadSessionKey(dbPath, options.sessionKey);

  const db = await openApiDatabase(dbPath);
  const stop = new AbortController();
  let app: Awaited<ReturnType<typeof createApi>> | undefined;
  let server: Awaited<ReturnType<typeof preview>> | undefined;
  let workerDone: Promise<void> | undefined;

  try {
    app = await createApi({
      db,
      origin,
      key,
      artworkRoot,
      buildEnabled: true,
      splitConcepts,
      wholeGame,
    });
    await app.listen(0, '127.0.0.1');
    const apiUrl = await app.getUrl();

    const worker = creativeWorker(db, artworkRoot, { splitConcepts, wholeGame });
    workerDone = runWorker(db, worker.provider(comfyOrigin), worker.handler, stop.signal)
      .catch(error => {
        if (!stop.signal.aborted) throw error;
      });

    const prefix = 'local' + randomBytes(6).toString('hex');
    server = await preview({
      configFile: false,
      build: { outDir: 'dist/harness' },
      preview: {
        host: '127.0.0.1',
        port,
        strictPort: true,
        cors: false,
        proxy: {
          '^/(projects|session|concepts)(/|$)': {
            target: apiUrl,
            configure(proxy) {
              proxy.on('proxyReq', (out, req) => {
                out.setHeader('origin', origin);
                const cookies = (req.headers.cookie ?? '').split('; ').filter(c => c.startsWith(prefix));
                out.setHeader('cookie', cookies.map(c => c.replace(prefix, '__Host-scenaria')).join('; '));
              });
              proxy.on('proxyRes', incoming => {
                const cookies = incoming.headers['set-cookie'];
                if (cookies) incoming.headers['set-cookie'] = cookies.map(c => c.replace('__Host-scenaria', prefix));
              });
            },
          },
        },
      },
    });
    const url = server.resolvedUrls!.local[0]!;

    let closed = false;
    async function close() {
      if (closed) return;
      closed = true;
      stop.abort();
      await workerDone?.catch(() => undefined);
      await server?.close();
      await app?.close();
      db.close();
    }

    return { url, apiUrl, dbPath, artworkRoot, wholeGame, splitConcepts, db, close };
  } catch (error) {
    stop.abort();
    await workerDone?.catch(() => undefined);
    await server?.close().catch(() => undefined);
    await app?.close().catch(() => undefined);
    db.close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const wholeGameFlag = process.argv.includes('--whole-game');
  const instance = await startLocalScenaria({
    ...(wholeGameFlag && { wholeGame: true }),
  });
  console.log({
    url: instance.url,
    apiUrl: instance.apiUrl,
    dbPath: instance.dbPath,
    wholeGame: instance.wholeGame,
    pid: process.pid,
  });
  const shutdown = () => { void instance.close().then(() => process.exit(0)); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
