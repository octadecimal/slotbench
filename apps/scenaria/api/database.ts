import { setTimeout as delay } from 'node:timers/promises';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { isBusy, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';

// A failed open closes its connection and a failed migration rolls back.
// Keep retries private to those two steps, before any application writes.
async function retryStartup<T>(step: () => T): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return step();
    } catch (error) {
      if (!isBusy(error) || attempt >= 3) throw error;
      await delay(10 * 2 ** attempt);
    }
  }
}

export function openApiDatabase(path: string, options?: { readonly readOnly?: boolean }) {
  return retryStartup(() => openDatabase(path, options));
}

export function migrateApiDatabase(db: ReturnType<typeof openDatabase>) {
  return retryStartup(() => db.migrate(appMigrations));
}
