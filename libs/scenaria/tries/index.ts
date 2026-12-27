import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  type Dimensions, type Region, type StepArea, type StepJob, TryEntry, type TryMeasures,
} from '../contracts/index.ts';
import type { Job } from '../queue/index.ts';

export const TriesCheckpoint = z.strictObject({
  tries: z.array(TryEntry),
});
export type TriesCheckpoint = z.infer<typeof TriesCheckpoint>;

export function parseTriesCheckpoint(checkpoint: Job['checkpoint']): TriesCheckpoint {
  if (checkpoint === null) return { tries: [] };
  return TriesCheckpoint.parse(checkpoint);
}

export function trySeed(jobId: string, tryIndex: number): number {
  return createHash('sha256')
    .update(JSON.stringify(['tries', jobId, tryIndex]))
    .digest()
    .readUInt32BE();
}

export function firstStepJobId(job: Pick<Job, 'id'>, payload: Pick<StepJob, 'firstJobId'>): string {
  return payload.firstJobId ?? job.id;
}

function insideAny(x: number, y: number, regions: readonly Region[]): boolean {
  for (const r of regions) {
    if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) return true;
  }
  return false;
}

export function measureTry(input: {
  dimensions: Dimensions;
  rgba: Uint8Array;
  sourceRgba?: Uint8Array;
  regions?: readonly Region[];
  areas?: readonly StepArea[];
}): TryMeasures {
  const { dimensions, rgba, sourceRgba, regions, areas } = input;
  if (!sourceRgba || sourceRgba.length !== rgba.length) {
    return {};
  }
  const totalPixels = dimensions.width * dimensions.height;
  if (totalPixels === 0) return {};

  let totalDiff = 0;
  let outsideDiff = 0;
  let outsidePixels = 0;
  const activeRegions = regions ?? areas?.map(a => a.region);

  for (let y = 0; y < dimensions.height; y++) {
    for (let x = 0; x < dimensions.width; x++) {
      const i = (y * dimensions.width + x) * 4;
      const diff = (
        Math.abs(rgba[i]! - sourceRgba[i]!)
        + Math.abs(rgba[i + 1]! - sourceRgba[i + 1]!)
        + Math.abs(rgba[i + 2]! - sourceRgba[i + 2]!)
        + Math.abs(rgba[i + 3]! - sourceRgba[i + 3]!)
      ) / 4;
      totalDiff += diff;
      if (activeRegions && activeRegions.length > 0 && !insideAny(x, y, activeRegions)) {
        outsideDiff += diff;
        outsidePixels++;
      }
    }
  }

  const meanDiff = totalDiff / totalPixels;
  return {
    hardlyChanged: meanDiff < 1,
    ...(outsidePixels > 0 && { outsideChange: Number((outsideDiff / outsidePixels).toFixed(3)) }),
  };
}
