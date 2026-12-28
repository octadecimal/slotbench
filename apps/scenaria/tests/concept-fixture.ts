import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '@node-rs/argon2';
import { bodyOf, SessionToken } from './response.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import type { CheckModels } from '../../../libs/scenaria/splits/models.ts';
import 'tsx/esm';

const { createApi } = await import('../api/http.ts');

type ConceptOptions = Pick<Parameters<typeof createApi>[0], 'localConceptDefault' | 'localConceptWorkflow' | 'guidedConcepts'>;

/** With `checkModels`, the app offers the ways to split a concept, as the local one does. */
export async function conceptFixture(buildEnabled = true, checkModels?: CheckModels,
  options: ConceptOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-concepts-'));
  const path = join(dir, 'db.sqlite');
  const artworkRoot = join(dir, 'artwork');
  const worker = openDatabase(path);
  const origin = checkModels ? 'http://127.0.0.1:4000' : 'https://studio.example';
  const config = { key: randomBytes(32), origin, artworkRoot, buildEnabled, ...(checkModels && { checkModels }), ...options };
  let db = openDatabase(path);
  let api = await createApi({ db, ...config });
  const password = 'test';
  const passwordHash = await hash(password);
  function requester(reply: Awaited<ReturnType<typeof api.inject>>) {
    const headers = { origin, cookie: String(reply.headers['set-cookie']).split(';')[0]!,
      'x-csrf-token': bodyOf(reply, SessionToken).csrfToken };
    return (url: string, payload?: object) => api.inject({ url, headers,
      ...(payload ? { method: 'POST' as const, payload } : {}) });
  }
  /** Someone who opened the app and hasn't signed in. */
  const guest = async () => requester(await api.inject('/session'));
  async function signIn(username: string) {
    const owner = worker.write(tx => insertAccount(tx, username, passwordHash));
    const login = await (await guest())('/session', { username, password });
    assert.equal(login.statusCode, 200);
    return { request: requester(login), owner };
  }
  const disconnect = async () => {
    await api.close();
    db.close();
    return async (enabled = buildEnabled, splitConcepts?: boolean, changed: ConceptOptions = {}) => {
      db = openDatabase(path);
      api = await createApi({ db, ...config, ...changed, buildEnabled: enabled,
        ...(splitConcepts !== undefined && { splitConcepts }) });
    };
  };
  return { ...await signIn('artist'), signIn, guest, worker, artworkRoot, dir, disconnect,
    async close() {
      await disconnect();
      worker.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
