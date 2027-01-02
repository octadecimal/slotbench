import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserShards } from './check.mjs';
// Per-file means from Studio CI runs 53121483707, 53123201307 and 53205891569, combined by median.
import timings from './studio-browser-times.json' with { type: 'json' };

const FALLBACK_SECONDS_PER_TEST = 6;

export function studioBrowserParts(inventory, count = browserShards, fileTimings = timings.files) {
  if (!Array.isArray(inventory) || inventory.length < count) {
    throw new Error('Studio browser inventory cannot fill the shards');
  }
  const ids = new Set();
  const setupFiles = new Set();
  const fileCounts = new Map();

  for (const test of inventory) {
    if (
      !test?.id ||
      typeof test.id !== 'string' ||
      ids.has(test.id) ||
      !test.project ||
      typeof test.project !== 'string' ||
      !test.file ||
      typeof test.file !== 'string' ||
      /[\r\n]/u.test(test.file)
    ) {
      throw new Error('Invalid or duplicate Studio browser inventory entry');
    }
    ids.add(test.id);
    if (test.project === 'setup') {
      setupFiles.add(test.file);
    } else {
      fileCounts.set(test.file, (fileCounts.get(test.file) ?? 0) + 1);
    }
  }

  if (!setupFiles.size) {
    throw new Error('Studio browser inventory has no setup file');
  }
  if (fileCounts.size < count) {
    throw new Error('Studio browser files cannot fill the shards');
  }

  const weightedFiles = [...fileCounts.entries()]
    .map(([file, testCount]) => {
      const measured = Object.hasOwn(fileTimings, file) ? fileTimings[file] : undefined;
      const perTest = Number.isFinite(measured) && measured > 0 ? measured : FALLBACK_SECONDS_PER_TEST;
      return { file, seconds: perTest * testCount };
    })
    .sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

  const parts = Array.from({ length: count }, () => ({ files: [], seconds: 0 }));
  for (const entry of weightedFiles) {
    const lightest = parts.reduce((a, b) => (a.seconds <= b.seconds ? a : b));
    lightest.files.push(entry.file);
    lightest.seconds += entry.seconds;
  }

  if (parts.some((part) => !part.files.length)) {
    throw new Error('Empty Studio browser shard');
  }

  const setup = [...setupFiles].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return parts.map(({ files }) => [...setup, ...files]);
}

if (import.meta.main) {
  const [inventory, directory] = process.argv.slice(2);
  const parts = studioBrowserParts(JSON.parse(readFileSync(inventory, 'utf8')));
  for (const [index, files] of parts.entries()) {
    writeFileSync(join(directory, `studio-part-${index + 1}.txt`), files.join('\n') + '\n');
  }
}
