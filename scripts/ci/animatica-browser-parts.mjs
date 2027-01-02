import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { animaticaParts } from './check.mjs';
import { packWeightedFiles } from './weighted-browser-parts.mjs';
// Per-file means from Animatica CI run 53278407908.
import timings from './animatica-browser-times.json' with { type: 'json' };

const FALLBACK_SECONDS_PER_TEST = 6;
const defaultShardCount = animaticaParts.filter((part) => part.startsWith('browser ')).length;

function countSuiteTests(suite, fileCounts, parentFile = undefined, topLevelFile = suite?.file) {
  if (!suite || typeof suite !== 'object') return;
  const suiteFile = suite.file ?? parentFile;
  for (const spec of suite.specs ?? []) {
    const file = spec?.file ?? suiteFile;
    const tests = Array.isArray(spec?.tests) ? spec.tests.length : 0;
    if (tests > 0) {
      if (!file || typeof file !== 'string' || /[\r\n]/u.test(file)) {
        throw new Error('Invalid Animatica browser inventory entry');
      }
      if (topLevelFile && file !== topLevelFile) {
        throw new Error(`Animatica spec file ${file} does not match suite file ${topLevelFile}`);
      }
      fileCounts.set(file, (fileCounts.get(file) ?? 0) + tests);
    }
  }
  for (const child of suite.suites ?? []) {
    countSuiteTests(child, fileCounts, suiteFile, topLevelFile);
  }
}

export function animaticaBrowserParts(report, count = defaultShardCount, fileTimings = timings.files) {
  if (!report || !Array.isArray(report.suites) || (Array.isArray(report.errors) && report.errors.length > 0)) {
    throw new Error('Invalid Animatica browser inventory');
  }
  const fileCounts = new Map();
  for (const suite of report.suites) {
    countSuiteTests(suite, fileCounts);
  }
  if (fileCounts.size < count) {
    throw new Error('Animatica browser files cannot fill the shards');
  }

  const parts = packWeightedFiles(fileCounts, count, fileTimings, FALLBACK_SECONDS_PER_TEST);
  if (parts.some((part) => !part.files.length)) {
    throw new Error('Empty Animatica browser shard');
  }
  return parts.map(({ files }) => files);
}

if (import.meta.main) {
  const [inventory, directory] = process.argv.slice(2);
  const parts = animaticaBrowserParts(JSON.parse(readFileSync(inventory, 'utf8')));
  for (const [index, files] of parts.entries()) {
    writeFileSync(join(directory, `animatica-part-${index + 1}.txt`), files.join('\n') + '\n');
  }
}
