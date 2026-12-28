import { openApiDatabase } from './database.ts';
import { createApi } from './http.ts';
import { refuseRetiredSettings, refuseWholeGameSetting } from './settings.ts';

refuseRetiredSettings();
refuseWholeGameSetting();
const {
  SCENARIA_DATABASE: path, SCENARIA_ORIGIN: origin, SCENARIA_SESSION_KEY: secret,
  SCENARIA_GUIDED_CONCEPTS: guidedConcepts,
} = process.env;
if (!path || !origin?.startsWith('https://') || !secret || !/^[0-9a-f]{64}$/i.test(secret)) {
  throw new Error('Set SCENARIA_DATABASE, SCENARIA_ORIGIN (HTTPS) and SCENARIA_SESSION_KEY (32 random bytes in hex)');
}

const db = await openApiDatabase(path);
try {
  const app = await createApi({ db, origin, key: Buffer.from(secret, 'hex'), buildEnabled: true,
    guidedConcepts: guidedConcepts === '1',
    artworkRoot: process.env.SCENARIA_ARTWORK_ROOT ?? path + '.artwork' });
  app.getHttpAdapter().getInstance().addHook('onClose', () => new Promise<void>(resolve => {
    db.close();
    resolve();
  }));
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000), '127.0.0.1');
} catch (error) {
  db.close();
  throw error;
}
