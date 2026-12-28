import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { EventEnvelope, type ImageOperations, type OperationResult, type Workflow } from '../../../libs/scenaria/contracts/index.ts';
import { eventsAfter, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import {
  beginDispatch, claimNext, controlJob, enqueue, getJob, projectJobs, releaseReservation, reserveNext,
  InvalidTransition, retryMissingDependency, retryWarning, settle, type Control, type Outcome,
} from '../../../libs/scenaria/queue/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { approval } from '../../../libs/scenaria/testing/index.ts';
import { fakeOperations } from '../../../libs/scenaria/testing/operations.ts';
import { runTurn, runWorker, type Handler } from '../worker/runner.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';
import { ProviderError } from '../../../libs/scenaria/provider/index.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'scenaria-queue-'));
  const path = join(root, 'queue.sqlite');
  const db = openDatabase(path);
  db.migrate(appMigrations);
  db.write(tx => {
    tx.run('CREATE TABLE scene(revision INTEGER, locked INTEGER)');
    tx.run('INSERT INTO scene VALUES (1, 0)');
    tx.run('CREATE TABLE published(id TEXT)');
  });
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const submit = (requestId = 'build', projectId = 'p') =>
    db.write(tx => enqueue(tx, projectId, requestId, { revision: 1, prompt: 'garden' }));
  const read = (id: string, project = 'p') => db.read(tx => getJob(tx, project, id)!);
  const control = (id: string, command: Control) =>
    db.write(tx => controlJob(tx, 'p', id, command));
  const published = () => db.read(tx => tx.all('SELECT id FROM published').map(row => row.id));
  const events = () => db.read(tx => eventsAfter(tx, 'p', 0).map(({ sequence, payload }) => {
    const event: unknown = JSON.parse(payload);
    return EventEnvelope.parse({ sequence, projectId: 'p', event }).event;
  }));
  return { path, db, submit, read, control, published, events };
}

const handler: Handler = {
  input: () => ({
    workflow: { id: 'garden', version: 'v1' },
    operation: { kind: 'concept', dimensions: approval.source, references: [], prompt: 'garden' },
  }),
  prepare(job, result) {
    return promiseOf(() => {
      assert.equal(result.rgba.length, approval.source.width * approval.source.height * 4);
      return { kind: 'advance', progress: 1, checkpoint: { asset: job.requestId } };
    });
  },
  canPublish(tx) {
    return !!tx.get('SELECT 1 FROM scene WHERE revision = 1 AND locked = 0');
  },
  publish(tx, job) {
    tx.run('INSERT INTO published VALUES (?)', job.requestId);
  },
};

void test('deduplication is per project, compares JSON structurally and rolls back with the command', t => {
  const { db, submit, events } = fixture(t);
  const job = submit();
  assert.deepEqual(db.write(tx => enqueue(tx, 'p', 'build', { prompt: 'garden', revision: 1 })), job);
  assert.notEqual(submit('build', 'other').id, job.id);
  assert.deepEqual(db.read(tx => projectJobs(tx, 'p')), [job]);
  assert.equal(db.read(tx => getJob(tx, 'other', job.id)), undefined);
  assert.throws(() => db.write(tx => enqueue(tx, 'p', 'build', { revision: 2 })), /payload/);
  assert.throws(() => db.write(tx => {
    enqueue(tx, 'p', 'new', {});
    throw new Error('rollback');
  }), /rollback/);
  assert.deepEqual(events(), [{ type: 'job', jobId: job.id, state: 'queued', progress: 0 }]);
});

void test('an old claim cannot commit under a replacement attempt or the next turn', t => {
  const { db, submit, read, control, published } = fixture(t);
  const { id } = submit();
  const claim = () => db.write(tx => claimNext(tx, 0)!);
  const old = claim();
  db.write(tx => settle(tx, old, { kind: 'interrupted' }, handler, 0));
  control(id, { kind: 'retry', attempt: 1, acknowledged: true });
  const replacement = claim();
  const advance = (token: typeof old) => db.write(tx => settle(tx, token,
    { kind: 'advance', progress: 0.5, checkpoint: 'plate' }, handler, 0));
  assert.equal(advance(old), undefined);
  advance(replacement);
  const current = claim();
  assert.equal(advance(replacement), undefined);
  assert.equal(read(id).claim, current.claim);
  assert.deepEqual(published(), ['build']);
});

void test('two independent worker processes race for one eligible job', async t => {
  const { path, submit, events, published } = fixture(t);
  submit();
  const children = [1, 2].map(() =>
    fork(new URL('./queue-contender.ts', import.meta.url), [path], { execArgv: [] }));
  const exits = children.map(child => once(child, 'exit'));
  try {
    await Promise.all(children.map(child => once(child, 'message', { signal: AbortSignal.timeout(10000) })));
    for (const child of children) child.send('go');
    assert.deepEqual(await Promise.all(exits), [[0, null], [0, null]]);
    assert.deepEqual(published(), ['build']);
    assert.deepEqual(events().map(e => e.type === 'job' && e.state), ['queued', 'running', 'completed']);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    await Promise.all(exits);
  }
});

void test('a boundary pause yields to another project and resumes with the saved checkpoint', async t => {
  const { db, submit, read, control, published } = fixture(t);
  const { id } = submit();
  await runTurn(db, fakeOperations, {
    ...handler,
    prepare() {
      return promiseOf(() => {
        control(id, { kind: 'pause' });
        return { kind: 'advance', progress: 0.5, checkpoint: { asset: 'plate' } };
      });
    },
  });
  assert.equal(read(id).state, 'paused');
  assert.equal(read(id).progress, 0.5);
  submit('other', 'another-owner');
  await runTurn(db, fakeOperations, handler);
  assert.equal(await runTurn(db, fakeOperations, handler), false);
  control(id, { kind: 'resume' });
  await runTurn(db, fakeOperations, {
    ...handler,
    input(job) {
      assert.deepEqual(job.checkpoint, { asset: 'plate' });
      return handler.input(job);
    },
  });
  assert.deepEqual(published(), ['build', 'other', 'build']);
  assert.deepEqual(read(id).checkpoint, { asset: 'build' });
  assert.equal(read(id).state, 'completed');
  assert.throws(() => control(id, { kind: 'cancel' }));
});

for (const change of ['revision = 2', 'locked = 1']) {
  void test(`a refinement between turns prevents stale review publication after ${change}`, async t => {
    const { db, submit, read, published } = fixture(t);
    const { id } = submit();
    await runTurn(db, fakeOperations, {
      ...handler,
      prepare() {
        return promiseOf(() => {
          submit('refine');
          return { kind: 'advance', progress: 0.5, checkpoint: 'initial' };
        });
      },
    });
    await runTurn(db, fakeOperations, {
      ...handler,
      publish(tx, job, step) {
        handler.publish(tx, job, step);
        tx.run('UPDATE scene SET ' + change);
      },
    });
    await runTurn(db, fakeOperations, handler);
    assert.deepEqual(published(), ['build', 'refine']);
    assert.equal(read(id).state, 'blocked');
    assert.equal(read(id).checkpoint, 'initial');
  });
}

void test('offline probes back off durably and the worker alone resumes only uncancelled work', async t => {
  const { db, path, submit, read, control, published } = fixture(t);
  const { id } = submit();
  const second = submit('cancel-me');
  const offline = { ...fakeOperations, available() { return Promise.resolve(false); } };
  await runTurn(db, offline, handler, { now: () => 0 });
  await runTurn(db, offline, handler, { now: () => 0 });
  const first = read(id);
  assert.equal(first.state, 'waiting');
  assert.ok(first.readyAt > 0);
  control(second.id, { kind: 'cancel' });
  assert.equal(await runTurn(db, fakeOperations, handler, { now: () => 1 }), false);
  await runTurn(db, offline, handler, { now: () => first.readyAt });
  assert.ok(read(id).readyAt > 2 * first.readyAt);
  assert.equal(read(id).retries, 0);
  const worker = openDatabase(path);
  const stop = new AbortController();
  try {
    await runWorker(worker, fakeOperations, {
      ...handler,
      publish(tx, job, step) {
        handler.publish(tx, job, step);
        stop.abort();
      },
    }, AbortSignal.any([stop.signal, AbortSignal.timeout(3000)]), { now: () => 100000 });
  } finally {
    worker.close();
  }
  assert.equal(read(id).state, 'completed');
  assert.equal(read(second.id).state, 'cancelled');
  assert.deepEqual(published(), ['build']);
});

void test('cancellation while probing or preparing fences dispatch and final publication', async t => {
  const { db, submit, control, read, published } = fixture(t);
  const { id } = submit();
  let dispatched = false;
  await runTurn(db, {
    available() { return promiseOf(() => { control(id, { kind: 'cancel' }); return true; }); },
    async run(...args) { dispatched = true; return fakeOperations.run(...args); },
  }, handler);
  assert.equal(dispatched, false);
  const next = submit('later');
  await runTurn(db, fakeOperations, {
    ...handler,
    async prepare(...args) {
      control(next.id, { kind: 'cancel' });
      return handler.prepare(...args);
    },
  });
  assert.equal(read(next.id).state, 'cancelled');
  assert.deepEqual(published(), []);
});

void test('timeout interrupts without resubmission, explicit retry fences late work and preserves progress', async t => {
  const { db, submit, read, control, published } = fixture(t);
  const { id } = submit();
  await runTurn(db, fakeOperations, {
    ...handler, prepare() { return promiseOf(() => { return { kind: 'advance', progress: 0.5, checkpoint: 'first' }; }); },
  });
  const late = Promise.withResolvers<OperationResult>();
  let original!: OperationResult;
  await runTurn(db, {
    ...fakeOperations,
    async run(input, signal) {
      original = await fakeOperations.run(input, signal);
      return late.promise;
    },
  }, handler, { timeoutMs: 50 });
  assert.equal(read(id).state, 'interrupted');
  assert.equal(read(id).retries, 0);
  assert.equal(await runTurn(db, fakeOperations, handler), false);
  assert.match(retryWarning, /still.*run/i);
  assert.throws(() => control(id, { kind: 'retry', attempt: 1, acknowledged: false }));
  const retry = { kind: 'retry', attempt: 1, acknowledged: true } as const;
  control(id, retry);
  assert.throws(() => control(id, retry));
  assert.equal(read(id).attempt, 2);
  await runTurn(db, fakeOperations, {
    ...handler,
    async prepare(job, result) {
      assert.notEqual(result.requestId, original.requestId);
      assert.equal(job.checkpoint, 'first');
      late.resolve(original);
      return handler.prepare(job, result);
    },
  });
  assert.equal(read(id).state, 'completed');
  assert.deepEqual(published(), ['build', 'build']);
});

void test('lost replies and uncertain dispatches can be dismissed without losing a saved step', async t => {
  const { db, submit, read, control, published } = fixture(t);
  for (const error of [new Error('lost reply'), new ProviderError('interrupted', 'Uncertain dispatch')]) {
    const { id } = submit('review-' + published().length);
    await runTurn(db, fakeOperations, {
      ...handler, prepare() { return promiseOf(() => { return { kind: 'advance', progress: 0.5, checkpoint: 'first' }; }); },
    });
    await runTurn(db, { ...fakeOperations, run() { return promiseOf(() => { throw error; }); } }, handler);
    assert.equal(read(id).state, 'interrupted');
    control(id, { kind: 'dismiss' });
    assert.equal(read(id).state, 'cancelled');
    assert.equal(read(id).checkpoint, 'first');
  }
});

void test('confirmed no dispatch waits, confirmed failure and rejected results exhaust two retries', async t => {
  const { db, submit, read, published } = fixture(t);
  const { id } = submit();
  const failing = (kind: string): ImageOperations => ({
    ...fakeOperations, run() { return promiseOf(() => { throw Object.assign(new Error(), { kind }); }); },
  });
  await runTurn(db, failing('unavailable'), handler, { now: () => 0 });
  assert.equal(read(id).state, 'waiting');
  assert.equal(read(id).retries, 0);
  await runTurn(db, failing('failed'), handler);
  await runTurn(db, {
    ...fakeOperations,
    async run(...args) { return { ...await fakeOperations.run(...args), requestId: 'wrong' }; },
  }, handler);
  assert.equal(read(id).retries, 2);
  await runTurn(db, fakeOperations, { ...handler, prepare() { return promiseOf(() => { return { kind: 'reject' }; }); } });
  assert.equal(read(id).state, 'failed');
  assert.equal(await runTurn(db, fakeOperations, handler), false);
  assert.deepEqual(published(), []);
});

void test('the six-retry job budget survives successful step boundaries', async t => {
  const { db, submit, read } = fixture(t);
  const { id } = submit();
  const reject: Handler = { ...handler, prepare() { return promiseOf(() => { return { kind: 'reject' }; }); } };
  for (const progress of [0.2, 0.4, 0.6]) {
    await runTurn(db, fakeOperations, reject);
    await runTurn(db, fakeOperations, reject);
    await runTurn(db, fakeOperations, {
      ...handler, prepare() { return promiseOf(() => { return { kind: 'advance', progress, checkpoint: progress }; }); },
    });
  }
  await runTurn(db, fakeOperations, reject);
  assert.equal(read(id).retries, 6);
  assert.equal(read(id).state, 'failed');
  assert.equal(read(id).checkpoint, 0.6);
});

void test('a pause received during the availability probe stops before dispatch', async t => {
  const { db, submit, read, control } = fixture(t);
  const { id } = submit();
  let dispatched = false;
  await runTurn(db, {
    available() { return promiseOf(() => { control(id, { kind: 'pause' }); return true; }); },
    async run(...args) { dispatched = true; return fakeOperations.run(...args); },
  }, handler);
  assert.equal(dispatched, false);
  assert.equal(read(id).state, 'paused');
  assert.equal(read(id).retries, 0);
});

void test('another connection can cancel an unresponsive provider and release the worker', async t => {
  const { db, path, submit, read, published } = fixture(t);
  const { id } = submit();
  const api = openDatabase(path);
  let aborted = false;
  try {
    await runTurn(db, {
      ...fakeOperations,
      async run(_input, signal) {
        api.write(tx => controlJob(tx, 'p', id, { kind: 'cancel' }));
        signal.addEventListener('abort', () => { aborted = true; });
        return new Promise<never>(() => {});
      },
    }, handler, { timeoutMs: 3000 });
  } finally {
    api.close();
  }
  assert.equal(aborted, true);
  assert.equal(read(id).state, 'cancelled');
  assert.deepEqual(published(), []);
});

void test('a publication error rolls back the result and never retries blindly', async t => {
  const { db, read, submit, events, published } = fixture(t);
  const { id } = submit();
  await assert.rejects(runTurn(db, fakeOperations, {
    ...handler,
    publish(...args) {
      handler.publish(...args);
      throw new Error('commit failure');
    },
  }), /commit failure/);
  assert.deepEqual(published(), []);
  assert.equal(read(id).checkpoint, null);
  assert.deepEqual(events().map(e => e.type === 'job' && e.state), ['queued', 'running', 'interrupted']);
});

void test('request payloads cannot silently lose keys on persistence', t => {
  const { db } = fixture(t);
  assert.throws(() => db.write(tx => enqueue(tx, 'p', 'a', { ['__proto__']: 'discarded' })));
});

void test('offline probe claims are exclusive and invisible until dispatch succeeds', async t => {
  const { db, submit, events, read } = fixture(t);
  const { id } = submit();
  const states = () => events().map(e => e.type === 'job' && e.state);
  let online = false;
  const observed: string[] = [];
  const provider = {
    ...fakeOperations,
    async probe(workflow: Workflow, signal?: AbortSignal) {
      observed.push(read(id).state);
      assert.deepEqual(workflow, { id: 'garden', version: 'v1' });
      assert.ok(signal);
      assert.equal(await runTurn(db, fakeOperations, handler), false);
      return online ? 'ready' as const : 'offline' as const;
    },
    available() { return promiseOf(() => { throw new Error('legacy probe should not run'); }); },
    async run(...args: Parameters<ImageOperations['run']>) {
      assert.equal(read(id).state, 'running');
      return fakeOperations.run(...args);
    },
  };
  await runTurn(db, provider, handler);
  const second = read(id).readyAt;
  await runTurn(db, provider, handler, { now: () => second });
  assert.deepEqual(states(), ['queued', 'waiting']);
  online = true;
  const third = read(id).readyAt;
  await runTurn(db, provider, handler, { now: () => third });
  assert.deepEqual(observed, ['queued', 'waiting', 'waiting']);
  assert.deepEqual(states(), ['queued', 'waiting', 'running', 'completed']);
  assert.equal(read(id).retries, 0);
});

for (const reason of ['unknown_workflow', 'missing_dependency'] as const) {
  void test(`${reason} blocks the job without dispatch or retry`, async t => {
    const { db, submit, events, read } = fixture(t);
    const { id } = submit();
    const provider = { ...fakeOperations, probe() { return promiseOf(() => { return reason; }); } };
    await runTurn(db, provider, handler);
    assert.equal(read(id).state, 'blocked');
    assert.equal(read(id).retries, 0);
    assert.equal(await runTurn(db, provider, handler), false);
    assert.deepEqual(events().map(e => e.type === 'job' && e.state), ['queued', 'blocked']);
  });
}

void test('restoring a missing dependency requeues the same job and leaves other jobs alone', t => {
  const { db, read } = fixture(t);
  const payload = { seed: 42, version: 'v3' };
  const cases: (Outcome | 'queued' | 'running' | 'paused' | 'cancelled')[] = [
    { kind: 'blocked', reason: 'missing_dependency' }, { kind: 'blocked', reason: 'unknown_workflow' },
    { kind: 'blocked', reason: 'rejected_output' }, { kind: 'blocked', reason: 'detached_output' },
    { kind: 'blocked', reason: 'invalid_artwork' }, { kind: 'blocked' },
    { kind: 'offline' }, { kind: 'interrupted' }, { kind: 'advance', progress: 1, checkpoint: {} },
    { kind: 'reject' }, 'queued', 'running', 'paused', 'cancelled',
  ];
  for (const [i, outcome] of cases.entries()) {
    const project = 'test-' + i;
    const { id } = db.write(tx => {
      const job = enqueue(tx, project, 'trial', payload, { stage: 1 });
      if (outcome === 'paused' || outcome === 'cancelled') {
        controlJob(tx, project, job.id, { kind: outcome === 'paused' ? 'pause' : 'cancel' });
      } else if (outcome !== 'queued') {
        const claim = claimNext(tx, Date.now())!;
        assert.equal(claim.id, job.id);
        if (outcome !== 'running') settle(tx, claim, outcome, { ...handler, maxStepRetries: () => 0, publish() {} }, Date.now());
      }
      return job;
    });
    const before = read(id, project);
    const retry = () => db.write(tx => retryMissingDependency(tx, project, id));
    if (before.blockedReason === 'missing_dependency') {
      const { blockedReason, ...same } = before;
      assert.equal(blockedReason, 'missing_dependency');
      assert.deepEqual(retry(), { ...same, state: 'queued', readyAt: 0 });
    } else {
      assert.throws(retry, InvalidTransition);
      assert.deepEqual(read(id, project), before);
    }
    if (['queued', 'waiting', 'running', 'paused'].includes(read(id, project).state)) {
      db.write(tx => controlJob(tx, project, id, { kind: 'cancel' }));
    }
  }
});

for (const kind of ['pause', 'cancel'] as const) {
  void test(`${kind} immediately revokes the reservation and fences a late probe reply`, async t => {
    const { db, path, submit, events, read, published } = fixture(t);
    const { id } = submit();
    const api = openDatabase(path);
    const probing = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<boolean>();
    const turn = runTurn(db, {
      ...fakeOperations,
      async available() { probing.resolve(); return ready.promise; },
    }, handler);
    try {
      await probing.promise;
      const stopped = api.write(tx => controlJob(tx, 'p', id, { kind }));
      if (kind === 'pause') api.write(tx => controlJob(tx, 'p', id, { kind: 'resume' }));
      assert.equal(stopped.claim, null);
      assert.equal(stopped.state, kind === 'pause' ? 'paused' : 'cancelled');
    } finally {
      ready.resolve(true);
      await turn;
      api.close();
    }
    assert.equal(read(id).state, kind === 'pause' ? 'queued' : 'cancelled');
    assert.deepEqual(published(), []);
    assert.equal(events().some(e => e.type === 'job' && e.state === 'running'), false);
  });
}

void test('retry context survives waiting and budgeted retries separately from the last good checkpoint', async t => {
  const { db, submit, read, published } = fixture(t);
  const { id } = submit();
  const retryContext = { region: 'left', action: 'regenerate' };
  await runTurn(db, fakeOperations, {
    ...handler, prepare() { return promiseOf(() => { return { kind: 'advance', progress: 0.5, checkpoint: 'plate' }; }); },
  });
  await runTurn(db, fakeOperations, {
    ...handler, prepare() { return promiseOf(() => { return { kind: 'reject', retryContext }; }); },
  });
  await runTurn(db, { ...fakeOperations, available() { return Promise.resolve(false); } }, handler, { now: () => 0 });
  await runTurn(db, {
    ...fakeOperations, run() { return promiseOf(() => { throw Object.assign(new Error(), { kind: 'failed' }); }); },
  }, handler);
  assert.equal(read(id).checkpoint, 'plate');
  assert.equal(read(id).stepRetries, 2);
  assert.deepEqual(read(id).retryContext, retryContext);
  assert.deepEqual(published(), ['build']);
  await runTurn(db, fakeOperations, {
    ...handler,
    input(job) {
      assert.deepEqual(job.retryContext, retryContext);
      return handler.input(job);
    },
  });
  assert.equal(read(id).retryContext, undefined);
  assert.equal(read(id).stepRetries, 0);
  assert.equal(read(id).retries, 2);
});

void test('post-publication local turns share the commit guard without touching a provider', async t => {
  const { db, submit, read, published, control } = fixture(t);
  for (const action of ['complete', 'lock', 'cancel']) {
    const { id } = submit(action);
    await runTurn(db, fakeOperations, {
      ...handler, prepare() { return promiseOf(() => { return { kind: 'advance', progress: 0.5, checkpoint: 'scene' }; }); },
    });
    await runTurn(db, undefined, {
      ...handler,
      input(job) {
        assert.equal(job.checkpoint, 'scene');
        return {
          local() {
            return promiseOf(() => {
              assert.equal(read(id).state, 'running');
              if (action === 'lock') db.write(tx => tx.run('UPDATE scene SET locked = 1'));
              if (action === 'cancel') control(id, { kind: 'cancel' });
              return { kind: 'advance', checkpoint: 'review', progress: 1 };
            });
          },
        };
      },
    });
    assert.equal(read(id).state, action === 'complete' ? 'completed' : action === 'lock' ? 'blocked' : 'cancelled');
    assert.equal(read(id).checkpoint, action === 'complete' ? 'review' : 'scene');
    db.write(tx => tx.run('UPDATE scene SET locked = 0'));
  }
  assert.deepEqual(published(), ['complete', 'complete', 'lock', 'cancel']);
});

const busy = () => Object.assign(new Error('transient busy'), { errcode: 261 });

void test('persistent claim contention stops after three retries and leaves the job eligible', async t => {
  const { db, submit, read } = fixture(t);
  const { id } = submit();
  let attempts = 0;
  await assert.rejects(runTurn({
    ...db, write() { attempts++; throw busy(); },
  }, fakeOperations, handler), /transient busy/);
  assert.equal(attempts, 4);
  assert.equal(read(id).state, 'queued');
  assert.equal(read(id).claim, null);
});

void test('pre-callback contention on claims, dispatch and settlement never replays provider or publisher', async t => {
  const { db, submit, read, published } = fixture(t);
  const { id } = submit();
  let calls = 0;
  let writes = 0;
  const contended: typeof db = {
    ...db,
    write(work) {
      if (++writes % 2 === 1) throw busy();
      return db.write(work);
    },
  };
  await runTurn(contended, {
    ...fakeOperations, async run(...args) { calls++; return fakeOperations.run(...args); },
  }, handler);
  assert.equal(read(id).state, 'completed');
  assert.equal(calls, 1);
  assert.deepEqual(published(), ['build']);
});

void test('a transient busy cancellation poll does not interrupt in-flight work', async t => {
  const { db, submit, read } = fixture(t);
  const { id } = submit();
  const polled = Promise.withResolvers<void>();
  let started = false;
  let reads = 0;
  const contended: typeof db = {
    ...db,
    read(work) {
      if (started && ++reads === 1) throw busy();
      if (started) polled.resolve();
      return db.read(work);
    },
  };
  await runTurn(contended, {
    ...fakeOperations,
    async run(...args) {
      started = true;
      await polled.promise;
      return fakeOperations.run(...args);
    },
  }, handler, { timeoutMs: 3000 });
  assert.equal(read(id).state, 'completed');
});

void test('a busy error inside the publisher is never replayed', async t => {
  const { db, submit, read, published } = fixture(t);
  const { id } = submit();
  let calls = 0;
  await assert.rejects(runTurn(db, fakeOperations, {
    ...handler,
    publish(...args) {
      calls++;
      handler.publish(...args);
      throw busy();
    },
  }), /transient busy/);
  assert.equal(calls, 1);
  assert.deepEqual(published(), []);
  assert.equal(read(id).state, 'interrupted');
});

void test('a busy get inside cancellation snapshots retries only the read across poll intervals', async t => {
  const { db, submit, read, published } = fixture(t);
  const { id } = submit();
  const checked = Promise.withResolvers<void>();
  let calls = 0;
  let polls = 0;
  const contended: typeof db = {
    ...db,
    read(work) {
      return db.read(tx => work({
        ...tx,
        get(...args) {
          if (++polls <= 5) throw busy();
          checked.resolve();
          return tx.get(...args);
        },
      }));
    },
  };
  await runTurn(contended, {
    ...fakeOperations,
    async run(...args) {
      calls++;
      await checked.promise;
      return fakeOperations.run(...args);
    },
  }, handler, { timeoutMs: 3000 });
  assert.equal(read(id).state, 'completed');
  assert.equal(calls, 1);
  assert.deepEqual(published(), ['build']);
});

for (const failures of [4, 8]) {
  void test(`dispatch contention with ${failures} busy writes leaves undispatched work recoverable`, async t => {
    const { db, submit, read, events, published } = fixture(t);
    const { id } = submit();
    let posts = 0;
    let failuresLeft = 0;
    const contended: typeof db = {
      ...db,
      write(work) {
        if (failuresLeft > 0) {
          failuresLeft--;
          throw busy();
        }
        return db.write(work);
      },
    };
    const provider: ImageOperations = {
      available() { return promiseOf(() => { failuresLeft = failures; return true; }); },
      async run(...args) { posts++; return fakeOperations.run(...args); },
    };
    await runTurn(contended, provider, handler, { now: () => 1000 });
    assert.equal(posts, 0);
    assert.equal(failuresLeft, 0);
    const job = read(id);
    assert.equal(job.state, 'queued');
    assert.equal(job.retries, 0);
    assert.deepEqual(events().map(e => e.type === 'job' && e.state), ['queued']);
    if (failures === 4) assert.equal(job.claim, null);
    else assert.equal(db.write(tx => reserveNext(tx, 1001)), undefined);
    const now = failures === 4 ? 1001 : 61_000;
    await runTurn(db, { ...provider, available: fakeOperations.available }, handler, { now: () => now });
    assert.equal(posts, 1);
    assert.equal(read(id).state, 'completed');
    assert.deepEqual(published(), ['build']);
  });
}

void test('expired reservations cannot start or settle over a new claim and running jobs never expire', t => {
  const { db, submit, read, events } = fixture(t);
  const { id } = submit();
  const old = db.write(tx => reserveNext(tx, 0)!);
  assert.equal(db.write(tx => beginDispatch(tx, old, 60_000)), undefined);
  const next = db.write(tx => reserveNext(tx, 60_000)!);
  assert.notEqual(next.claim, old.claim);
  db.write(tx => {
    assert.equal(beginDispatch(tx, old, 60_001), undefined);
    assert.equal(settle(tx, old, { kind: 'offline' }, handler, 60_001), undefined);
    releaseReservation(tx, old);
    assert.equal(beginDispatch(tx, next, 60_001)?.state, 'running');
    releaseReservation(tx, next);
  });
  assert.equal(db.write(tx => reserveNext(tx, 86_400_000)), undefined);
  assert.equal(read(id).claim, next.claim);
  assert.deepEqual(events().map(e => e.type === 'job' && e.state), ['queued', 'running']);
});

void test('worker startup retries migration while another process holds a four-second write lock', async t => {
  const { db, path, submit, read, published } = fixture(t);
  const { id } = submit();
  const stop = new AbortController();
  const migrations = t.mock.method(db, 'migrate');
  const writer = fork(new URL('./queue-startup-writer.ts', import.meta.url), [path], { execArgv: [] });
  const exit = once(writer, 'exit');
  try {
    await once(writer, 'message', { signal: AbortSignal.timeout(10000) });
    await runWorker(db, fakeOperations, {
      ...handler,
      publish(...args) {
        handler.publish(...args);
        stop.abort();
      },
    }, AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]));
    assert.ok(migrations.mock.callCount() >= 2);
    assert.equal(read(id).state, 'completed');
    assert.deepEqual(published(), ['build']);
  } finally {
    assert.deepEqual(await exit, [0, null]);
  }
});

void test('worker startup stops during busy backoff without reserving work', async t => {
  const { db, submit, read } = fixture(t);
  const job = submit();
  const stop = new AbortController();
  const writes = t.mock.method(db, 'write');
  let attempts = 0;
  await runWorker({
    ...db,
    migrate() {
      if (++attempts === 6) queueMicrotask(() => stop.abort());
      throw busy();
    },
  }, fakeOperations, handler, AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]));
  assert.equal(attempts, 6);
  assert.equal(writes.mock.callCount(), 0);
  assert.deepEqual(read(job.id), job);
});

void test('worker startup skips migration after shutdown and propagates non-busy failures', async t => {
  const { db } = fixture(t);
  const failure = Object.assign(new Error('locked table'), { errcode: 6 });
  let attempts = 0;
  const broken = { ...db, migrate() { attempts++; throw failure; } };
  await runWorker(broken, fakeOperations, handler, AbortSignal.abort());
  assert.equal(attempts, 0);
  await assert.rejects(runWorker(broken, fakeOperations, handler, AbortSignal.timeout(1000)), failure);
  assert.equal(attempts, 1);
});

void test('worker polls past reserve contention and drains a pending result on shutdown', async t => {
  const { db, submit, read, published } = fixture(t);
  const first = submit();
  const second = submit('later');
  const stop = new AbortController();
  let failures = 4;
  await runWorker({
    ...db,
    write(work) {
      if (failures > 0) {
        failures--;
        throw busy();
      }
      return db.write(work);
    },
  }, fakeOperations, {
    ...handler,
    async prepare(...args) {
      failures = 4;
      stop.abort();
      return handler.prepare(...args);
    },
  }, AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]), { pollMs: 1 });
  assert.equal(read(first.id).state, 'completed');
  assert.equal(read(second.id).state, 'queued');
  assert.deepEqual(published(), ['build']);
});
