import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { buffer } from 'node:stream/consumers';
import sharp from 'sharp';
import type { Graph } from '../../../libs/scenaria/provider/workflows.ts';
import { Submission } from '../../../libs/scenaria/testing/comfy.ts';
import { png } from './journey-provider.ts';
import { journeyWire } from './journey-wire.ts';
import { redesignProvider } from './redesign-provider.ts';

// The journey fixture paints a warm prop. Its saturated guide separates
// the foreground from the neutral backdrop even after resizing.
async function patina(guide: Buffer) {
  const { data, info: { width, height } } = await sharp(guide).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    const visible = data[i]! - data[i + 2]! > 80;
    data.set(visible ? [28, 154, 128, 255] : [64, 64, 64, 0], i);
  }
  return png(data, { width, height });
}

export async function materialWire() {
  await using resources = new AsyncDisposableStack();
  const build = resources.use(await journeyWire());
  build.releasePlate();
  const discovery = await redesignProvider(true);
  resources.defer(discovery.close);
  const uploads = new Map<string, Buffer>();
  const histories = new Map<string, object>();
  const outputs = new Map<string, Buffer>();
  const graphs: Graph[] = [];
  const server = createServer((req, res) => { void serve(req, res); });
  async function serve(req: IncomingMessage, res: ServerResponse) {
    try {
      const url = new URL(req.url!, 'http://127.0.0.1');
      const path = url.pathname;
      const reply = (value: object) => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(value));
      const body = req.method === 'POST' ? new Uint8Array(await buffer(req)) : undefined;
      const headers = { 'Content-Type': req.headers['content-type'] ?? 'application/json' };
      // The graph determines the route only after upload. Retain the same
      // multipart bytes and filename in both stores for normal edits too.
      if (body && path === '/upload/image') {
        const image = (await new Response(body, { headers }).formData()).get('image');
        assert.ok(image instanceof File);
        uploads.set(image.name, Buffer.from(await image.arrayBuffer()));
      }
      if (body && path === '/prompt') {
        const { client_id, prompt } = Submission.parse(JSON.parse(Buffer.from(body).toString()));
        if (prompt['15']?.class_type === 'ControlNetApplyAdvanced' && prompt['12']?.class_type === 'JoinImageWithAlpha') {
          const prefix = 'scenaria_' + client_id;
          assert.equal(prompt['8']?.inputs.filename_prefix, prefix);
          assert.equal(prompt['9']?.inputs.image, prefix + '.png');
          const guide = uploads.get(prefix + '.png');
          assert.ok(guide);
          const id = randomUUID();
          const file = { filename: prefix + '_00001_.png', type: 'output', subfolder: '' };
          outputs.set(file.filename, await patina(guide));
          histories.set(id, { prompt: [1, id, prompt, { client_id }, ['8']],
            status: { completed: true, status_str: 'success' }, outputs: { '8': { images: [file] } } });
          graphs.push(prompt);
          return reply({ prompt_id: id, number: 1, node_errors: {} });
        }
      }
      if (path.startsWith('/history/')) {
        const id = path.slice('/history/'.length);
        if (histories.has(id)) return reply({ [id]: histories.get(id) });
      }
      const output = path === '/view' && outputs.get(url.searchParams.get('filename') ?? '');
      if (output) return res.setHeader('Content-Type', 'image/png').end(output);
      const upstream = path.startsWith('/models/') || path.startsWith('/object_info/ControlNet')
        || path === '/object_info/Canny' ? discovery : build;
      const response = await fetch(upstream.origin + path + url.search, body ? { method: 'POST', body, headers } : {});
      res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') ?? 'application/json' })
        .end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(400).end();
    }
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  resources.defer(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const active = resources.move();
  return { origin: 'http://127.0.0.1:' + address.port, graphs, sampled: build.sampled,
    unavailable: discovery.unavailable, async [Symbol.asyncDispose]() { await active.disposeAsync(); } };
}
