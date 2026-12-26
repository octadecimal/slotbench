import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { buffer, json } from 'node:stream/consumers';
import sharp from 'sharp';
import { bronze, cropSize, lanternCoverage } from '../tools/trial-scene.ts';
export { cropSize, lanternCoverage } from '../tools/trial-scene.ts';
import type { Graph } from '../../../libs/scenaria/provider/workflows.ts';

export const redesignPrompt = 'Give the left lantern alternating cobalt and ivory enamel stripes';
export const colorPrompt = 'Make this cobalt blue';
export const baselineSeed = 101;
export const missedRequestSeed = 102;
export const changedShapeSeed = 103;
export const shiftedContactSeed = 104;
export const detachedSeed = 105;
export function stripe(x: number) {
  return x < 16 || x >= 24 ? [20, 75, 230] : [238, 230, 205];
}

async function design(seed: number, width: number, height: number) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const shifted = seed === shiftedContactSeed;
    const u = x * cropSize.width / width;
    const v = y * cropSize.height / height - (shifted ? 3 : 0);
    const shoulder = seed === changedShapeSeed && v < 32;
    const visible = (lanternCoverage(u, v, shifted ? 73 : 75) && (!shoulder || (u >= 16 && u < 24)))
      // A part that came out separate from the prop.
      || (seed === detachedSeed && u < 5 && v < 5);
    const rgb = !visible ? [150, 150, 150] : seed === missedRequestSeed ? bronze
      : v >= 70 ? [238, 230, 205] : stripe(u);
    const alpha = visible && (seed !== baselineSeed || v < 70) ? 255 : 0;
    rgba.set([...rgb, alpha], 4 * (y * width + x));
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

export async function redesignProvider(comparison = false) {
  const uploads = new Map<string, Buffer>();
  const histories = new Map<string, object>();
  const outputs = new Map<string, Buffer>();
  const seeds: number[] = [];
  const checkpoint = 'flux1-dev-fp8.safetensors';
  const controlNet = 'flux1-dev-controlnet-union-pro-2.0.safetensors';
  const unet = 'flux1-dev-kontext_fp8_scaled.safetensors';
  const methods: string[] = [];
  const unavailable = new Set<string>();
  const gates = new Map<string, Promise<void>>();
  const submissionErrors = new Map<string, number>();
  const fixture = { seeds, methods, offline: false, rejectedDesigns: 0, requests: 0, unavailable, gates, submissionErrors };
  const server = createServer(async (req, res) => {
    try {
      fixture.requests++;
      const url = new URL(req.url!, 'http://localhost');
      const { pathname } = url;
      const reply = (value: object) => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(value));
      if (fixture.offline) return res.writeHead(503).end();
      await gates.get(pathname);
      if (unavailable.has(pathname)) return res.writeHead(404).end();
      if (pathname.startsWith('/object_info/')) {
        const node = pathname.slice('/object_info/'.length);
        return reply({ [node]: { input: { required: { ckpt_name: [[checkpoint]],
          control_net_name: [[controlNet]], unet_name: [[unet]], weight_dtype: [['default']],
          sampler_name: [['euler']], scheduler: [['simple']], model: [['BiRefNet-general']] } } } });
      }
      if (pathname === '/models/checkpoints') return reply([checkpoint]);
      if (pathname === '/models/controlnet') return reply([controlNet]);
      if (pathname === '/models/diffusion_models') return reply([unet]);
      if (pathname === '/models/rmbg') {
        return reply(['BiRefNet-general.safetensors', 'birefnet.py', 'BiRefNet_config.py', 'config.json']
          .map(name => 'BiRefNet/' + name));
      }
      if (pathname === '/upload/image' && req.method === 'POST') {
        const form = await new Response(await buffer(req), { headers: { 'Content-Type': req.headers['content-type']! } })
          .formData();
        const image = form.get('image');
        assert.ok(image instanceof File);
        uploads.set(image.name, Buffer.from(await image.arrayBuffer()));
        return reply({ name: image.name, type: 'input', subfolder: '' });
      }
      if (pathname === '/prompt' && req.method === 'POST') {
        const { client_id, prompt } = await json(req) as { client_id: string; prompt: Graph };
        const sampler = prompt['6'];
        const sampled = sampler?.class_type === 'KSampler';
        const input = String(prompt[sampled ? '9' : '1']?.inputs.image);
        const uploaded = uploads.get(input);
        assert.ok(uploaded);
        uploads.delete(input);
        const save = prompt['8']!;
        const { width, height } = await sharp(uploaded).metadata();
        let output: Buffer;
        if (sampled) {
          const seed = sampler.inputs.seed;
          assert.ok(typeof seed === 'number' && Number.isSafeInteger(seed) && seed >= 0);
          if (!comparison) assert.ok(seed === baselineSeed || seed === missedRequestSeed || seed === changedShapeSeed
            || seed === shiftedContactSeed);
          seeds.push(seed);
          assert.equal(prompt['10']?.class_type, 'BiRefNetRMBG');
          const text = String(prompt['2']?.inputs.text);
          if (!comparison) assert.ok(text.startsWith(redesignPrompt) || text.startsWith(colorPrompt));
          const method = prompt['15']?.class_type ?? prompt['5']!.class_type;
          methods.push(method);
          const status = submissionErrors.get(method);
          if (status) return res.writeHead(status).end();
          // A decoded image with the wrong dimensions is rejected and retried by the real queue.
          const rejected = fixture.rejectedDesigns > 0;
          if (rejected) fixture.rejectedDesigns--;
          output = await design(seed, rejected ? width / 2 : width, height);
        } else {
          assert.equal(sampler?.class_type, 'MaskComposite');
          const pixels = await sharp(uploaded).removeAlpha().raw().toBuffer();
          const coverage = Buffer.alloc(width * height);
          for (let i = 0; i < coverage.length; i++) {
            const j = 3 * i;
            coverage[i] = Math.max(0, Math.min(255, pixels[j]! + pixels[j + 1]!) - pixels[j + 2]!);
          }
          output = await sharp(coverage, { raw: { width, height, channels: 1 } }).png().toBuffer();
        }
        const id = randomUUID();
        const filename = String(save.inputs.filename_prefix) + '_00001_.png';
        outputs.set(filename, output);
        histories.set(id, {
          prompt: [0, id, prompt, { client_id }, ['8']], status: { completed: true, status_str: 'success' },
          outputs: { '8': { images: [{ filename, type: 'output', subfolder: '' }] } },
        });
        return reply({ prompt_id: id, number: 0, node_errors: {} });
      }
      if (pathname.startsWith('/history/')) {
        const id = pathname.slice('/history/'.length);
        return reply(histories.has(id) ? { [id]: histories.get(id) } : {});
      }
      const image = pathname === '/view' && outputs.get(url.searchParams.get('filename') ?? '');
      if (image) return res.setHeader('Content-Type', 'image/png').end(image);
      res.writeHead(404).end();
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return Object.assign(fixture, { origin: 'http://127.0.0.1:' + address.port,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) });
}
