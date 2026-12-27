import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build } from 'vite';
import { workbenchStory } from './workbench-fixture.ts';
import { workbenchThumbnail } from './workbench-thumbnails.ts';
import { workbenchReads } from './workbench-reads.ts';

const story = workbenchStory();
const reads = workbenchReads(story);
const marker = 'Scenaria Workbench synthetic demo';
const evidence = process.argv[3];
const output = await build({
  logLevel: 'error',
  build: { write: false, cssCodeSplit: false, assetsInlineLimit: Infinity, rolldownOptions: {
    input: 'tests/browser/workbench-chat.tsx', output: { codeSplitting: false },
  } },
});
if (!('output' in output)) throw new Error('Expected a Workbench demo bundle');
const script = output.output.filter(file => file.type === 'chunk').map(file => file.code).join('\n');
const css = output.output.flatMap(file => file.type === 'asset' && file.fileName.endsWith('.css') ? [file.source] : []).join('\n');
const brand = await readFile(new URL('../studio/public/assets/scenaria-icon.svg', import.meta.url));
const server = createServer((request, response) => { void serve(request, response); });
async function serve(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET', 'Cache-Control': 'no-store' });
    response.end();
    return;
  }
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  let body: string | Buffer | undefined;
  let type = 'application/json';
  if (path === '/') {
    type = 'text/html';
    body = `<!doctype html><html lang="en" data-theme="scenaria"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${marker}</title><link rel="icon" href="/assets/scenaria-icon.svg">
<link rel="stylesheet" href="/demo.css"><script type="module" src="/demo.js"></script><body></body></html>`;
  } else if (path === '/demo.js') {
    type = 'text/javascript';
    body = script;
  } else if (path === '/demo.css') {
    type = 'text/css';
    body = css;
  } else if (path === '/assets/scenaria-icon.svg') {
    type = 'image/svg+xml';
    body = brand;
  } else if (path === '/health') {
    body = JSON.stringify({ marker, transcriptRows: story.rows.length, comparisons: story.snapshot.comparisons?.length });
  } else if (evidence && path === '/evidence/') {
    type = 'text/html';
    body = await readFile(join(evidence, 'index.html')).catch(() => undefined);
  } else if (evidence && /^\/evidence\/\d{3,4}x\d{3}-(reference|editor)-\d\.png$/.test(path)) {
    type = 'image/png';
    body = await readFile(join(evidence, path.slice('/evidence/'.length))).catch(() => undefined);
  } else {
    const filePath = reads.prefix + '/files/';
    const result = reads.get(path);
    if (result) body = JSON.stringify(result);
    if (path.startsWith(filePath)) {
      type = 'image/png';
      body = await workbenchThumbnail(path.slice(filePath.length));
    }
  }
  response.writeHead(body === undefined ? 404 : 200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  response.end(body);
}
const stopFile = join(mkdtempSync(join(tmpdir(), 'scenaria-workbench-')), 'stop');
const timer = setInterval(() => { if (existsSync(stopFile)) close(); }, 500);
let closing = false;
function close() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  server.close(() => {
    if (existsSync(stopFile)) unlinkSync(stopFile);
    rmdirSync(dirname(stopFile));
  });
}
process.once('SIGINT', close);
process.once('SIGTERM', close);
server.listen(Number(process.argv[2] ?? 0), '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing demo port');
  const url = `http://127.0.0.1:${address.port}/`;
  console.log(JSON.stringify({ marker, url, stopFile, pid: process.pid }));
  process.send?.(url);
});
if (process.send) process.once('disconnect', close);
