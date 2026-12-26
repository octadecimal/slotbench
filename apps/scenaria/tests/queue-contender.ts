import { runTurn } from '../worker/runner.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { approval } from '../../../libs/scenaria/testing/index.ts';
import { fakeOperations } from '../../../libs/scenaria/testing/operations.ts';

const db = openDatabase(process.argv[2]!);
db.migrate(appMigrations);
process.once('message', async () => {
  try {
    await runTurn(db, fakeOperations, {
      input: () => ({
        workflow: { id: 'garden', version: 'v1' },
        operation: { kind: 'concept', dimensions: approval.source, references: [], prompt: 'garden' },
      }),
      async prepare() { return { kind: 'advance', progress: 1, checkpoint: 'done' }; },
      canPublish: () => true,
      publish(tx, job) { tx.run('INSERT INTO published VALUES (?)', job.requestId); },
    });
  } finally {
    db.close();
    process.disconnect();
  }
});
process.send?.('ready');
