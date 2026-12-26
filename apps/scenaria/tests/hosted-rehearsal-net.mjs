import { readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';

const [phase, dir] = process.argv.slice(2);
const host = '100.90.80.70';
const port = 8188;
if (phase === 'provider') {
  const { journeyWire } = await import('./journey-wire.ts');
  await journeyWire(host, port);
  console.log('ready');
} else if (phase === 'proxy') {
  const { preview } = await import('vite');
  await preview({
    configFile: false,
    build: { outDir: 'dist/harness' },
    preview: {
      host: '127.0.0.1', port: 3443, strictPort: true,
      https: { key: await readFile(join(dir, 'key.pem')), cert: await readFile(join(dir, 'cert.pem')) },
      proxy: { '^/(projects|session|concepts)(/|$)': 'http://127.0.0.1:3000' },
    },
  });
  console.log('ready');
} else if (phase === 'deny') {
  await new Promise((resolve, reject) => {
    const socket = connect({ host, port, timeout: 1500 });
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error('API reached the provider'));
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve();
    });
    socket.once('error', err => {
      if (err.code === 'EPERM' || err.code === 'EACCES') resolve();
      else reject(err);
    });
  });
  console.log('Provider egress denied inside the API unit');
} else {
  throw new Error('Expected provider, proxy or deny');
}
