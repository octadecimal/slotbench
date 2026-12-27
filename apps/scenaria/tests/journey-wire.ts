import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { buffer, json } from 'node:stream/consumers';
import sharp from 'sharp';
import { Dimensions } from '../../../libs/scenaria/contracts/index.ts';
import { Submission } from '../../../libs/scenaria/testing/comfy.ts';
import { paintSample, png, themes } from './journey-provider.ts';

// Local HTTP double for the packaged worker. Exercise its real HTTP client,
// workflow paths, uploads, correlated history replies and PNG decoding.
export async function journeyWire(host = '127.0.0.1', port = 0) {
  const model = 'flux1-dev-fp8.safetensors';
  const uploads = new Map<string, Buffer>();
  const results = new Map<string, object>();
  const images = new Map<string, Buffer>();
  const sampled: string[] = [];
  const plate = Promise.withResolvers<void>();
  let plateFile: string | undefined;
  let plateRequested = false;
  const server = createServer((req, res) => { void serve(req, res); });
  async function serve(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');
    try {
      if (url.pathname.startsWith('/object_info/')) {
        const node = url.pathname.split('/').at(-1)!;
        const required = { image: [[]], ckpt_name: [[model]], model: [['BiRefNet-general']],
          control_net_name: [['flux1-dev-controlnet-union-pro-2.0.safetensors']],
          sampler_name: [['euler']], scheduler: [['simple']] };
        res.end(JSON.stringify({ [node]: { input: { required } } }));
      } else if (url.pathname === '/models/controlnet') {
        res.end(JSON.stringify(['flux1-dev-controlnet-union-pro-2.0.safetensors']));
      } else if (url.pathname === '/models/rmbg') {
        res.end(JSON.stringify(['BiRefNet-general.safetensors', 'birefnet.py', 'BiRefNet_config.py', 'config.json']
          .map(file => 'BiRefNet/' + file)));
      } else if (url.pathname === '/upload/image' && req.method === 'POST') {
        const form = await new Response(new Uint8Array(await buffer(req)), {
          headers: { 'Content-Type': req.headers['content-type']! },
        }).formData();
        const image = form.get('image');
        if (!(image instanceof File)) throw new Error('Missing image');
        uploads.set(image.name, Buffer.from(await image.arrayBuffer()));
        res.end(JSON.stringify({ name: image.name, type: 'input', subfolder: '' }));
      } else if (url.pathname === '/prompt' && req.method === 'POST') {
        const { client_id, prompt } = Submission.parse(await json(req));
        const name = prompt['8']?.inputs.filename_prefix;
        if (name !== 'scenaria_' + client_id) throw new Error('Uncorrelated request');
        const inputNode = prompt['9'] ?? prompt['1'];
        const upload = inputNode?.class_type === 'LoadImage' ? uploads.get(String(inputNode.inputs.image)) : undefined;
        if (inputNode?.class_type === 'LoadImage' && !upload) throw new Error('Missing routed upload');
        const { width, height } = upload ? await sharp(upload).metadata() : prompt['5']!.inputs;
        const size = Dimensions.parse({ width, height });
        const text = String(prompt['2']?.inputs.text);
        const segmented = prompt['12']?.class_type === 'JoinImageWithAlpha';
        const kind = upload
          ? segmented ? 'variant'
            : prompt['13']?.class_type === 'ControlNetLoader' ? 'concept'
            : prompt['9'] ? 'plate'
            : prompt['6']?.class_type === 'MaskComposite' ? 'marks' : size.width > 160 ? 'frame' : 'prop'
          : segmented
            ? text.startsWith('Paint one isolated, straight-on rectangular reel frame') ? 'studio-frame' : 'studio-prop'
            : text.startsWith('Paint an empty, unobstructed scenic environment') ? 'plate' : 'concept';
        const sample = await paintSample(kind, size, themes[0], upload);
        const file = { filename: name + '_00001_.png', type: 'output', subfolder: '' };
        images.set(file.filename, await png(sample, size));
        if (kind === 'plate') plateFile = file.filename;
        const id = randomUUID();
        results.set(id, {
          prompt: [1, id, prompt, { client_id }, ['8']], status: { completed: true, status_str: 'success' },
          outputs: { '8': { images: [file] } },
        });
        sampled.push(kind);
        res.end(JSON.stringify({ prompt_id: id, number: 1, node_errors: {} }));
      } else if (url.pathname.startsWith('/history/')) {
        const id = url.pathname.split('/').at(-1)!;
        res.end(JSON.stringify({ [id]: results.get(id) }));
      } else if (url.pathname === '/view') {
        const filename = url.searchParams.get('filename') ?? '';
        const png = images.get(filename);
        if (!png) return res.writeHead(404).end();
        if (filename === plateFile) {
          plateRequested = true;
          await plate.promise;
        }
        res.setHeader('Content-Type', 'image/png');
        res.end(png);
      } else {
        res.writeHead(404).end();
      }
    } catch (error) {
      res.writeHead(400).end(JSON.stringify({ error: String(error) }));
    }
  }
  server.listen(port, host);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
  return { origin: 'http://' + host + ':' + address.port, sampled, get uploads() { return uploads.size; },
    get plateRequested() { return plateRequested; },
    releasePlate: plate.resolve,
    async [Symbol.asyncDispose]() {
      plate.resolve();
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
