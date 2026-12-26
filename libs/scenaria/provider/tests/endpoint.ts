import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { json, buffer } from 'node:stream/consumers';
import type { TestContext } from 'node:test';
import { createComfyProvider } from '../index.ts';
const promptId = 'd83b2e11-396c-45c0-b919-a448e999aab9';
type Submission = {
  client_id: string;
  prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }>;
};

export async function endpoint(t: TestContext, png: Buffer, model: string, progress = false) {
  const uploads: File[] = [];
  const requests: URL[] = [];
  const submitted = Promise.withResolvers<Submission>();
  const polled = Promise.withResolvers<void>();
  const fake = {
    menus: {
      control_net_name: ['flux1-dev-controlnet-union-pro-2.0.safetensors'],
      unet_name: ['flux1-dev-kontext_fp8_scaled.safetensors'], weight_dtype: ['default'],
    },
    files: new Map([
      ['checkpoints', [model]],
      ['controlnet', ['flux1-dev-controlnet-union-pro-2.0.safetensors']],
      ['diffusion_models', ['flux1-dev-kontext_fp8_scaled.safetensors']],
    ]),
    notFound: '',
    models: [model], image: png, status: 'success', missing: '', drop: false, redirect: false,
    uploadStatus: 200, dropUpload: false, fileCount: 0, ignoreClose: false,
    badUpload: false, weights: true, pending: false, output: {}, otherClient: false, otherGraph: false, otherId: false,
    oldPrefix: false, otherOutputClient: false, extraImage: false,
    rejection: 0, chunked: false, wrongPromptId: false, offline: false, probeStatus: 200, viewStatus: 200, dropView: false,
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    requests.push(url);
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === fake.notFound) return res.writeHead(404).end();
    if (url.pathname.startsWith('/object_info/')) {
      if (fake.offline) return req.socket.destroy();
      res.statusCode = fake.probeStatus;
      const name = url.pathname.split('/').at(-1)!;
      const image = name === 'LoadImage' ? [Array(fake.fileCount).fill('scenaria_' + 'a'.repeat(38) + '.png')] : [];
      const required = { image, model: [['BiRefNet-general']], ckpt_name: [fake.models],
        sampler_name: [['euler']], scheduler: [['simple']],
        ...Object.fromEntries(Object.entries(fake.menus).map(([key, menu]) => [key, [menu]])) };
      res.end(JSON.stringify(name === fake.missing ? {} : { [name]: { input: { required } } }));
    } else if (url.pathname === '/models/rmbg') {
      res.end(JSON.stringify(fake.weights ? ['BiRefNet/BiRefNet-general.safetensors', 'BiRefNet/birefnet.py',
        'BiRefNet/BiRefNet_config.py', 'BiRefNet/config.json'] : []));
    } else if (url.pathname.startsWith('/models/')) {
      const files = fake.files.get(url.pathname.slice('/models/'.length));
      if (!files) return res.writeHead(404).end();
      res.end(JSON.stringify(files));
    } else if (url.pathname === '/upload/image') {
      const data = await new Response(await buffer(req), {
        headers: { 'Content-Type': req.headers['content-type']! },
      }).formData();
      const image = data.get('image') as File;
      uploads.push(image);
      if (fake.dropUpload) return req.socket.destroy();
      res.statusCode = fake.uploadStatus;
      res.end(JSON.stringify({ name: fake.badUpload ? 'other.png' : image.name, type: 'input', subfolder: '' }));
    } else if (url.pathname === '/prompt' && req.method === 'POST') {
      submitted.resolve(await json(req) as Submission);
      if (fake.drop) return req.socket.destroy();
      if (fake.rejection) {
        res.writeHead(fake.rejection).end(JSON.stringify({ error: { type: 'prompt_outputs_failed_validation' } }));
        return;
      }
      res.end(JSON.stringify({ prompt_id: fake.wrongPromptId ? '../other' : promptId, number: 2, node_errors: {} }));
    } else if (url.pathname === '/history/' + promptId) {
      polled.resolve();
      const { client_id, prompt } = await submitted.promise;
      const prefix = fake.oldPrefix ? 'scenerra_' + client_id
        : fake.otherOutputClient ? 'scenaria_00000000-0000-4000-8000-000000000000'
          : String(prompt['8']?.inputs.filename_prefix);
      const filename = prefix + '_00001_.png';
      const image = { filename, type: 'output', subfolder: '', ...fake.output };
      const record = {
        prompt: [2, promptId, fake.otherGraph ? {} : prompt, { client_id: fake.otherClient ? 'other' : client_id }, ['8']],
        status: { completed: fake.status === 'success', status_str: fake.status },
        outputs: { '8': { images: fake.extraImage ? [image, image] : [image] } },
      };
      res.end(JSON.stringify(fake.pending ? {} : { [fake.otherId ? 'other' : promptId]: record }));
    } else if (url.pathname === '/view') {
      if (fake.dropView) return req.socket.destroy();
      res.statusCode = fake.viewStatus;
      if (fake.redirect) res.writeHead(302, { Location: '/untrusted' });
      else res.setHeader('Content-Type', 'image/png');
      if (fake.chunked) res.write(png);
      res.end(fake.image);
    } else res.writeHead(404).end();
  });
  const connected = Promise.withResolvers<{
    clientId: string | null; send(value: unknown): Promise<void>; drop(): void; disconnected: Promise<void>;
  }>();
  if (progress) server.on('upgrade', (req, socket) => {
    const url = new URL(req.url!, 'http://localhost');
    const key = req.headers['sec-websocket-key'];
    if (url.pathname !== '/ws' || typeof key !== 'string') return socket.destroy();
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + 'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    const disconnected = Promise.withResolvers<void>();
    socket.once('end', () => {
      disconnected.resolve();
      socket.end();
    });
    socket.on('data', () => { if (!fake.ignoreClose) socket.end(Buffer.from([0x88, 0])); });
    t.after(() => { socket.destroy(); });
    connected.resolve({ clientId: url.searchParams.get('clientId'), disconnected: disconnected.promise,
      drop: () => socket.destroy(), send(value) {
      const bytes = Buffer.from(JSON.stringify(value));
      assert.ok(bytes.length <= 65535);
      const header = bytes.length < 126 ? Buffer.from([0x81, bytes.length])
        : Buffer.from([0x81, 126, bytes.length >> 8, bytes.length & 255]);
      return new Promise<void>((resolve, reject) =>
        socket.write(Buffer.concat([header, bytes]), error => error ? reject(error) : resolve()));
    } });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  return { origin, uploads, fake, requests, submitted: submitted.promise, polled: polled.promise, connected: connected.promise,
    promptId, provider: createComfyProvider(origin) };
}
