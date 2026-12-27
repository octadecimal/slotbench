import { openApiDatabase } from '../api/database.ts';
import { refuseRetiredSettings, wholeGameSetting } from '../api/settings.ts';
import { creativeWorker } from './creative.ts';
import { runWorker } from './runner.ts';

refuseRetiredSettings();
const { SCENARIA_DATABASE: path, SCENARIA_COMFY_ORIGIN: origin, SCENARIA_ARTWORK_ROOT: root,
  SCENARIA_SPLIT_CONCEPTS: splitConcepts } = process.env;
if (!path || !origin) throw new Error('Set SCENARIA_DATABASE and SCENARIA_COMFY_ORIGIN');

const db = await openApiDatabase(path);
const stop = new AbortController();
const shutdown = () => stop.abort();
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
try {
  const worker = creativeWorker(db, root ?? path + '.artwork', {
    splitConcepts: splitConcepts === '1',
    wholeGame: wholeGameSetting(),
  });
  await runWorker(db, worker.provider(origin), worker.handler, stop.signal);
} finally {
  process.off('SIGINT', shutdown);
  process.off('SIGTERM', shutdown);
  db.close();
}
