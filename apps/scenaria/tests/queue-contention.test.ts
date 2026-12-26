import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runTurn, type Handler } from '../worker/runner.ts';
import type { ImageOperations } from '../../../libs/scenaria/contracts/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { controlJob, enqueue, getJob, queueMigrations } from '../../../libs/scenaria/queue/index.ts';
import { approval } from '../../../libs/scenaria/testing/index.ts';
import { fakeOperations } from '../../../libs/scenaria/testing/operations.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'scenaria-settle-'));
  const db = openDatabase(join(root, 'queue.sqlite'));
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  db.migrate(queueMigrations);
  const { id } = db.write(tx => enqueue(tx, 'project', 'concept', {}));
  const read = () => db.read(tx => getJob(tx, 'project', id)!);
  const calls = { run: 0, prepare: 0, publish: 0 };
  const handler: Handler = {
    input: () => ({
      workflow: { id: 'garden', version: 'v1' },
      operation: { kind: 'concept', dimensions: approval.source, references: [], prompt: 'garden' },
    }),
    async prepare(_job, result) {
      calls.prepare++;
      return { kind: 'advance', progress: 1, checkpoint: { image: result.requestId } };
    },
    canPublish: () => true,
    publish() { calls.publish++; },
  };
  return { db, id, read, calls, handler };
}

const busy = () => Object.assign(new Error('settlement busy'), { errcode: 261 });

for (const outcome of ['unavailable', 'advance']) {
  for (const failures of [4, 8]) {
    test(`settlement retains ${outcome} across ${failures} busy writes without replay`, async t => {
      const { db, calls, handler, read } = fixture(t);
      let remaining = 0;
      let dispatchId = '';
      const provider: ImageOperations = {
        ...fakeOperations,
        async run(input, signal) {
          calls.run++;
          dispatchId = input.requestId;
          remaining = failures;
          if (outcome === 'unavailable') throw Object.assign(new Error(), { kind: 'unavailable' });
          return fakeOperations.run(input, signal);
        },
      };
      const contended: typeof db = {
        ...db,
        write(work) {
          if (remaining > 0) {
            remaining--;
            throw busy();
          }
          return db.write(work);
        },
      };
      await runTurn(contended, provider, handler, { now: () => 100 });
      const job = read();
      assert.equal(remaining, 0);
      assert.equal(job.claim, null);
      assert.equal(job.retries, 0);
      assert.equal(job.attempt, 1);
      if (outcome === 'unavailable') {
        assert.equal(job.state, 'waiting');
        assert.equal(job.readyAt, 1100);
        assert.deepEqual(calls, { run: 1, prepare: 0, publish: 0 });
      } else {
        assert.equal(job.state, 'completed');
        assert.deepEqual(job.checkpoint, { image: dispatchId });
        assert.deepEqual(calls, { run: 1, prepare: 1, publish: 1 });
      }
    });
  }
}

test('cancellation fences a prepared result while settlement remains locked', async t => {
  const { db, id, calls, handler, read } = fixture(t);
  let attempts = 0;
  await runTurn({
    ...db,
    write(work) {
      if (!calls.prepare) return db.write(work);
      if (++attempts === 2) db.write(tx => controlJob(tx, 'project', id, { kind: 'cancel' }));
      if (attempts > 8) throw new Error('still retrying a lost claim');
      throw busy();
    },
  }, fakeOperations, handler);
  assert.equal(read().state, 'cancelled');
  assert.equal(calls.prepare, 1);
  assert.equal(calls.publish, 0);
});
