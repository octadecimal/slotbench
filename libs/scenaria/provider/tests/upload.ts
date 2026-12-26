import assert from 'node:assert/strict';
import { prepareLayer } from '../layers.ts';

export async function prepareUploadedLayer(...args: Parameters<typeof prepareLayer>) {
  const job = await prepareLayer(...args);
  assert.ok(job.upload, 'Expected a reference upload');
  return { ...job, upload: job.upload };
}
