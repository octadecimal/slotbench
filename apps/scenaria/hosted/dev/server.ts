import { openApiDatabase } from '../../api/database.ts';
import { createApi } from '../../api/http.ts';
import { refuseRetiredSettings, refuseWholeGameSetting } from '../../api/settings.ts';

refuseRetiredSettings();
refuseWholeGameSetting();
const {
  SCENARIA_ORIGIN: origin, SCENARIA_SESSION_KEY: secret, SCENARIA_DEV_GENERATION_USER: privateDevGenerationUser,
  SCENARIA_DEV_SPLIT_CONCEPTS: splitConcepts, SCENARIA_DEV_GUIDED_CONCEPTS: guidedConcepts, LISTEN_PID, LISTEN_FDS,
} = process.env;
if (!origin?.startsWith('https://') || !secret || !/^[0-9a-f]{64}$/i.test(secret)) {
  throw new Error('Set SCENARIA_ORIGIN (HTTPS) and SCENARIA_SESSION_KEY (32 random bytes in hex)');
}
if (LISTEN_PID !== String(process.pid) || LISTEN_FDS !== '1') {
  throw new Error('Expected one systemd listener for private dev');
}

const db = await openApiDatabase('/var/lib/scenaria-dev/scenaria.sqlite');
try {
  const app = await createApi({ db, origin, key: Buffer.from(secret, 'hex'),
    privateDevRoot: process.cwd(), privateDevGenerationUser, splitConcepts: splitConcepts === '1',
    guidedConcepts: guidedConcepts === '1', artworkRoot: '/var/lib/scenaria-dev/art' });
  app.getHttpAdapter().getInstance().addHook('onClose', () => new Promise<void>(resolve => {
    db.close();
    resolve();
  }));
  app.enableShutdownHooks();
  // systemd passes the host loopback listener across the namespace boundary.
  // Explicit host suppresses Fastify's extra localhost address bindings.
  await app.listen({ fd: 3, host: '127.0.0.1' });
} catch (error) {
  db.close();
  throw error;
}
