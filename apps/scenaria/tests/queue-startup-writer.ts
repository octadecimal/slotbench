import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

// Keep the write lock in another process so the worker's synchronous
// SQLite busy timeout cannot delay its release.
const writer = new DatabaseSync(process.argv[2]!);
try {
  // Before WAL conversion the writer also needs an exclusive commit lock.
  // Use the application's busy timeout while a concurrent reader releases it.
  writer.exec('PRAGMA busy_timeout = 2000');
  writer.exec('BEGIN IMMEDIATE');
  process.send?.('locked');
  await delay(4000);
  writer.exec('COMMIT');
} finally {
  writer.close();
}
