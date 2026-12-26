// Opt-in local verification only. No operator accounts, artwork, history or remote fallback.
import assert from 'node:assert/strict';
import { conceptFixture } from '../tests/concept-fixture.ts';
import { conceptHandler } from '../worker/concepts.ts';
import { runTurn } from '../worker/runner.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { ConceptState, JobSnapshot, StartedConcept } from '../../../libs/scenaria/contracts/index.ts';
import { createComfyProvider } from '../../../libs/scenaria/provider/index.ts';

const origin = process.env.SCENARIA_COMFY_ORIGIN;
if (process.env.CI || !origin || new URL(origin).hostname !== '127.0.0.1') {
  throw new Error('Set a trusted loopback ComfyUI origin outside CI');
}
const provider = createComfyProvider(origin);
const status = await fetch(new URL('/prompt', origin), { redirect: 'error', signal: AbortSignal.timeout(5000) });
assert.ok(status.ok);
assert.equal((await status.json()).exec_info.queue_remaining, 0, 'ComfyUI is busy');
const f = await conceptFixture(false);
try {
  const payload = { kind: 'concept', dimensions: { width: 768, height: 448 }, references: [],
    prompt: 'A floating tea garden above amber clouds. A cobalt teapot and a copper wind chime on an ivory terrace.' };
  const start = StartedConcept.parse((await f.request('/concepts', { requestId: 'tea', payload })).json());
  const { projectId } = start.project;
  const base = '/projects/' + projectId;
  let reconnect, original;
  try {
    await runTurn(f.worker, {
      ...provider,
      async run(input, signal) {
        reconnect = await f.disconnect();
        console.log('API disconnected during the running attempt');
        const result = await provider.run(input, signal);
        original = result.png;
        return result;
      },
    }, conceptHandler(f.worker, f.artworkRoot));
  } finally {
    if (reconnect) await reconnect();
  }
  assert.ok(original);
  const { jobs } = JobSnapshot.parse((await f.request(base + '/jobs')).json());
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, start.job.id);
  assert.equal(jobs[0].state, 'completed');
  const { directions } = ConceptState.parse((await f.request(base + '/concepts')).json());
  assert.equal(directions.length, 1);
  const { conceptId, source } = directions[0].plan;
  assert.deepEqual(jobs[0].result, { kind: 'concept', conceptId });
  assert.deepEqual(source, payload.dimensions);
  const saved = await artworkStore(f.worker, f.artworkRoot).read(projectId, conceptId);
  assert.ok(saved.bytes.equals(original));
  assert.equal((await f.request(base + '/files/' + conceptId)).statusCode, 200);
  console.log('Recovered one job, direction and byte-identical original after API restart');
} finally {
  await f.close();
}
