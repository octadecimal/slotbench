import { parentPort, workerData } from 'node:worker_threads';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { editScene, RevisionConflict } from '../../../libs/scenaria/revisions/index.ts';

const { path, scope, command } = workerData;
const db = openDatabase(path);
parentPort!.once('message', () => {
  try {
    const result = db.write(tx => editScene(tx, scope, command));
    parentPort!.postMessage({ committed: true, scene: result.scene });
  } catch (error) {
    if (!(error instanceof RevisionConflict)) throw error;
    parentPort!.postMessage({ committed: false, scene: error.saved });
  } finally {
    db.close();
  }
});
parentPort!.postMessage('ready');
