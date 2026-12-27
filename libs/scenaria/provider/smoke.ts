// Explicit opt-in, outside test discovery. Never load an operator project or graph.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { createComfyProvider, selectConceptWorkflow } from './index.ts';

const origin = process.env.SCENARIA_COMFY_ORIGIN;
if (process.env.CI || !origin) throw new Error('Set a trusted local ComfyUI origin outside CI');
const provider = createComfyProvider(origin);
const workflow = selectConceptWorkflow({ id: 'flux-concept', version: 'v1' });
assert.ok(await provider.available(workflow), 'Required nodes or model unavailable');
const response = await fetch(new URL('/prompt', origin), { redirect: 'error', signal: AbortSignal.timeout(5000) });
assert.ok(response.ok);
const queueStatus = z.object({ exec_info: z.object({ queue_remaining: z.number() }) });
assert.equal(queueStatus.parse(await response.json()).exec_info.queue_remaining, 0, 'ComfyUI is busy');
const prompt = 'A floating tea garden above amber clouds, cobalt ceramic teapot on the left, ' +
  'a copper wind chime on the right, ivory tiled terrace, bright painterly game concept art.';
const instructions = 'Wide front view, open center with one ornate rectangular brass frame, no text.';
const dimensions = { width: 960, height: 544 };
const seed = 42120317;
const { result, provenance, png } = await provider.runWithProvenance({
  requestId: 'tea-garden', workflow, seed,
  operation: { kind: 'concept', prompt, instructions, dimensions, references: [] },
}, new AbortController().signal);
assert.deepEqual(provenance, {
  prompt, instructions, references: [], dimensions, seed, workflow, requestId: 'tea-garden',
  provider: 'comfyui', model: 'flux1-dev-fp8.safetensors',
  settings: { steps: 20, guidance: 3.5, cfg: 1, sampler: 'euler', scheduler: 'simple', denoise: 1 },
});
assert.deepEqual(result.dimensions, dimensions);
assert.ok(result.rgba.some((value, i) => i % 4 === 0 && value !== result.rgba[0]));
const path = join(await mkdtemp(join(tmpdir(), 'scenaria-concept-')), 'concept.png');
await writeFile(path, png, { flag: 'wx' });
console.log('Verified', workflow, dimensions, 'seed', seed, 'Inspect', path);
