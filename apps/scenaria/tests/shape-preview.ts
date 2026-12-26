import { pathToFileURL } from 'node:url';
import { redesignPreview } from './redesign-preview.ts';

// A synthetic stack for trying the drawing step by hand: `node tests/shape-preview.ts 4470`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stack = await redesignPreview(Number(process.argv[2] ?? 0), undefined, 'default-routing');
  console.log({ origin: stack.origin, pid: process.pid, path: stack.path });
  const close = () => { void stack.close(); };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  await stack.loop;
}
