import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { buffer } from 'node:stream/consumers';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import { OperationInput } from '../../../../libs/scenaria/contracts/index.ts';
import { createComfyProvider, selectConceptWorkflow, selectLayerWorkflow, selectRepairWorkflow } from '../../../../libs/scenaria/provider/index.ts';
import { outlineId, selectFillWorkflow } from '../../../../libs/scenaria/provider/workflows.ts';
import { promiseOf } from '../../../../libs/scenaria/testing/async.ts';

const FIXED_CLIENT = '00000000-0000-4000-8000-000000000000';
const FIXED_PROMPT_ID = 'd83b2e11-396c-45c0-b919-a448e999aab9';
const CHECKPOINT = 'flux1-dev-fp8.safetensors';
const CONTROL_NET = 'flux1-dev-controlnet-union-pro-2.0.safetensors';
const KONTEXT_UNET = 'flux1-dev-kontext_fp8_scaled.safetensors';
const SPLIT_UNET = 'qwen_image_layered_fp8mixed.safetensors';
const SPLIT_CLIP = 'qwen_2.5_vl_7b_fp8_scaled.safetensors';
const SPLIT_VAE = 'qwen_image_layered_vae.safetensors';

const dimensions = { width: 128, height: 96 };
const region = { x: 16, y: 12, width: 64, height: 48 };
const render512 = { width: 512, height: 384 };
const render768 = { width: 768, height: 576 };
const splitSize = { width: 768, height: 448 };

const source = new Uint8Array(dimensions.width * dimensions.height * 4);
for (let y = 0; y < dimensions.height; y++) {
  for (let x = 0; x < dimensions.width; x++) {
    const i = (y * dimensions.width + x) * 4;
    const insideOpening = x >= 30 && x < 98 && y >= 22 && y < 74;
    if (insideOpening) {
      source.set([20, 20, 20, 255], i);
    } else {
      const shade = 60 + ((x * 5 + y * 7) % 120);
      source.set([shade + 25, shade + 10, shade, 255], i);
    }
  }
}

const paintedReelArea = new Uint8Array(source);
for (let y = 22; y < 74; y++) {
  for (let x = 30; x < 98; x++) {
    paintedReelArea.set([0, 255, 0, 255], (y * dimensions.width + x) * 4);
  }
}

const priorAlpha = new Uint8Array(region.width * region.height);
for (let y = 18; y < 38; y++) {
  priorAlpha.fill(255, y * region.width + 18, y * region.width + 46);
}
const prior = { sourceId: 'art-1', maskId: 'mask-1', region, alpha: priorAlpha };

function makeCenteredPropRgba(size: { width: number; height: number }) {
  const rgba = new Uint8Array(size.width * size.height * 4);
  const x0 = Math.floor(size.width * 0.25);
  const x1 = Math.floor(size.width * 0.75);
  const y0 = Math.floor(size.height * 0.25);
  const y1 = Math.floor(size.height * 0.75);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const inside = x >= x0 && x < x1 && y >= y0 && y < y1;
      rgba.set(inside ? [180, 120, 60, 255] : [40, 50, 60, 0], (y * size.width + x) * 4);
    }
  }
  return rgba;
}

const pngScene = await sharp(source, { raw: { ...dimensions, channels: 4 } }).png().toBuffer();
const pngReelArea = await sharp(paintedReelArea, { raw: { ...dimensions, channels: 4 } }).png().toBuffer();
const pngRegion = await sharp({ create: { width: region.width, height: region.height, channels: 3, background: '#808080' } }).png().toBuffer();
const pngRender512 = await sharp(makeCenteredPropRgba(render512), { raw: { ...render512, channels: 4 } }).png().toBuffer();
const pngRender768 = await sharp(makeCenteredPropRgba(render768), { raw: { ...render768, channels: 4 } }).png().toBuffer();
const pngSplit = await Promise.all([255, 180, 100, 0].map(alpha =>
  sharp({ create: { ...splitSize, channels: 4, background: { r: 22, g: 33, b: 44, alpha: alpha / 255 } } }).png().toBuffer(),
));

const RecordedUpload = z.strictObject({
  filename: z.string(),
  contentType: z.string(),
  isPng: z.literal(true),
  width: z.int().positive(),
  height: z.int().positive(),
  channels: z.int().positive(),
  pixelSha256: z.string(),
});
type RecordedUpload = z.infer<typeof RecordedUpload>;

const RecordedCase = z.strictObject({
  key: z.string(),
  workflow: z.strictObject({ id: z.string(), version: z.string() }),
  operationKind: z.string(),
  upload: RecordedUpload.nullable(),
  promptRequest: z.strictObject({
    method: z.string(),
    pathname: z.string(),
    contentType: z.string(),
    bodyUtf8: z.string(),
  }),
  viewQueries: z.array(z.string()),
});
type RecordedCase = z.infer<typeof RecordedCase>;

const PromptEnvelope = z.object({
  client_id: z.uuid(),
  prompt: z.record(z.string(), z.object({
    class_type: z.string(),
    inputs: z.record(z.string(), z.unknown()),
  })),
});

async function recordServer(t: TestContext, pictures: readonly Buffer[]) {
  let rawUpload: { name: string; type: string; bytes: Buffer } | null = null;
  let promptMethod = '';
  let promptPathname = '';
  let promptContentType = '';
  let promptBodyBytes: Buffer | null = null;
  let parsedPrompt: z.infer<typeof PromptEnvelope> | null = null;
  const viewQueries: string[] = [];

  const files = new Map<string, string[]>([
    ['checkpoints', [CHECKPOINT]],
    ['controlnet', [CONTROL_NET]],
    ['diffusion_models', [KONTEXT_UNET, SPLIT_UNET]],
    ['text_encoders', [SPLIT_CLIP]],
    ['vae', [SPLIT_VAE]],
    ['rmbg', ['BiRefNet/BiRefNet-general.safetensors', 'BiRefNet/birefnet.py', 'BiRefNet/BiRefNet_config.py', 'BiRefNet/config.json']],
  ]);

  const server = createServer((req, res) => { void serve(req, res); });
  async function serve(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://localhost');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname.startsWith('/object_info/')) {
      const name = url.pathname.split('/').at(-1)!;
      const required = {
        image: name === 'LoadImage' ? [[]] : [],
        model: [['BiRefNet-general']],
        ckpt_name: [[CHECKPOINT]],
        control_net_name: [[CONTROL_NET]],
        unet_name: [[KONTEXT_UNET, SPLIT_UNET]],
        weight_dtype: [['default']],
        clip_name: [[SPLIT_CLIP]],
        vae_name: [[SPLIT_VAE]],
        sampler_name: [['euler']],
        scheduler: [['simple']],
      };
      res.end(JSON.stringify({ [name]: { input: { required } } }));
    } else if (url.pathname.startsWith('/models/')) {
      const folder = url.pathname.slice('/models/'.length);
      const list = files.get(folder);
      if (!list) return res.writeHead(404).end();
      res.end(JSON.stringify(list));
    } else if (url.pathname === '/upload/image' && req.method === 'POST') {
      const body = await buffer(req);
      const data = await new Response(body, { headers: { 'Content-Type': req.headers['content-type']! } }).formData();
      const image = data.get('image');
      assert.ok(image instanceof File);
      rawUpload = { name: image.name, type: image.type, bytes: Buffer.from(await image.arrayBuffer()) };
      res.end(JSON.stringify({ name: image.name, type: 'input', subfolder: '' }));
    } else if (url.pathname === '/prompt' && req.method === 'POST') {
      promptMethod = req.method;
      promptPathname = url.pathname;
      promptContentType = String(req.headers['content-type'] ?? '');
      promptBodyBytes = await buffer(req);
      parsedPrompt = PromptEnvelope.parse(JSON.parse(promptBodyBytes.toString('utf8')));
      res.end(JSON.stringify({ prompt_id: FIXED_PROMPT_ID, number: 1, node_errors: {} }));
    } else if (url.pathname === '/history/' + FIXED_PROMPT_ID) {
      assert.ok(parsedPrompt);
      const { client_id, prompt } = parsedPrompt;
      const prefix = String(prompt['8']?.inputs.filename_prefix);
      const images = pictures.map((_, i) => ({
        filename: `${prefix}_${String(i + 1).padStart(5, '0')}_.png`,
        type: 'output',
        subfolder: '',
      }));
      res.end(JSON.stringify({
        [FIXED_PROMPT_ID]: {
          prompt: [1, FIXED_PROMPT_ID, prompt, { client_id }, ['8']],
          status: { completed: true, status_str: 'success' },
          outputs: { '8': { images } },
        },
      }));
    } else if (url.pathname === '/view') {
      viewQueries.push(url.search);
      const index = Number(url.searchParams.get('filename')?.match(/_(\d+)_\.png$/)?.[1]) - 1;
      res.setHeader('Content-Type', 'image/png');
      res.end(pictures[index] ?? pictures[0]!);
    } else {
      res.writeHead(404).end();
    }
  }

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    origin: 'http://127.0.0.1:' + address.port,
    async finalize(key: string, workflow: { id: string; version: string }, operationKind: string): Promise<RecordedCase> {
      assert.ok(parsedPrompt && promptBodyBytes, `Expected /prompt submission for ${key}`);
      const client = parsedPrompt.client_id;
      const bodyUtf8 = promptBodyBytes.toString('utf8').replaceAll(client, FIXED_CLIENT);
      let upload: RecordedUpload | null = null;
      if (rawUpload) {
        assert.ok(rawUpload.bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')));
        const decoded = await sharp(rawUpload.bytes).raw().toBuffer({ resolveWithObject: true });
        upload = {
          filename: rawUpload.name.replaceAll(client, FIXED_CLIENT),
          contentType: rawUpload.type,
          isPng: true,
          width: decoded.info.width,
          height: decoded.info.height,
          channels: decoded.info.channels,
          pixelSha256: createHash('sha256').update(decoded.data).digest('hex'),
        };
      }
      return {
        key,
        workflow,
        operationKind,
        upload,
        promptRequest: {
          method: promptMethod,
          pathname: promptPathname,
          contentType: promptContentType,
          bodyUtf8,
        },
        viewQueries: viewQueries.map(query => query.replaceAll(client, FIXED_CLIENT)),
      };
    },
  };
}

interface CaseSpec {
  key: string;
  input: OperationInput;
  pictures: readonly Buffer[];
  localRedesign?: boolean;
  localConceptLayers?: boolean;
}

const common = { sourceId: 'art-1', dimensions };

const cases: readonly CaseSpec[] = [
  {
    key: 'flux-concept/v1',
    input: OperationInput.parse({
      requestId: 'rec-concept',
      workflow: selectConceptWorkflow(),
      seed: 101,
      operation: {
        kind: 'concept',
        prompt: 'Lantern lit harbor at twilight',
        instructions: 'Wide view with central frame',
        dimensions,
        references: [],
      },
    }),
    pictures: [pngScene],
  },
  {
    key: 'flux-scenery/v1',
    input: OperationInput.parse({
      requestId: 'rec-scenery',
      workflow: selectLayerWorkflow('inpaint', { id: 'flux-scenery', version: 'v1' }),
      seed: 102,
      operation: { kind: 'inpaint', ...common, regions: [region], prompt: 'Empty harbor boardwalk' },
    }),
    pictures: [pngScene],
  },
  {
    key: 'flux-reel-area/v1',
    input: OperationInput.parse({
      requestId: 'rec-reel-area',
      workflow: selectLayerWorkflow('reelArea'),
      seed: 103,
      operation: { kind: 'reelArea', ...common },
    }),
    pictures: [pngReelArea],
    localConceptLayers: true,
  },
  {
    key: 'flux-artwork/v2',
    input: OperationInput.parse({
      requestId: 'rec-artwork',
      workflow: selectLayerWorkflow('regenerate', { id: 'flux-artwork', version: 'v2' }),
      seed: 104,
      operation: { kind: 'regenerate', ...common, region, prompt: 'Isolated brass lantern on plain gray' },
    }),
    pictures: [pngRender768],
  },
  {
    key: 'flux-plate/v6',
    input: OperationInput.parse({
      requestId: 'rec-plate',
      workflow: selectLayerWorkflow('reconstruct'),
      seed: 105,
      operation: {
        kind: 'inpaint',
        ...common,
        regions: [region],
        prompt: 'Empty scenery only, no props, frame, reels or symbols. Calm moonlit sea',
      },
    }),
    pictures: [pngScene],
  },
  {
    key: 'flux-layer-fill/v1',
    input: OperationInput.parse({
      requestId: 'rec-layer-fill',
      workflow: selectFillWorkflow(false),
      seed: 106,
      operation: { kind: 'inpaint', ...common, regions: [region], prompt: 'Continue stone terrace' },
    }),
    pictures: [pngScene],
  },
  {
    key: 'flux-frame-fill/v1',
    input: OperationInput.parse({
      requestId: 'rec-frame-fill',
      workflow: selectFillWorkflow(true),
      seed: 107,
      operation: { kind: 'inpaint', ...common, regions: [region], prompt: 'Complete brass rail' },
    }),
    pictures: [pngScene],
    localConceptLayers: true,
  },
  {
    key: 'flux-empty/v2',
    input: OperationInput.parse({
      requestId: 'rec-empty',
      workflow: selectLayerWorkflow('inpaint'),
      seed: 108,
      operation: { kind: 'inpaint', ...common, regions: [region], prompt: 'Empty twilight pier' },
    }),
    pictures: [pngScene],
  },
  {
    key: 'biref-cut/v4',
    input: OperationInput.parse({
      requestId: 'rec-extract',
      workflow: selectLayerWorkflow('extract'),
      seed: 109,
      operation: { kind: 'extract', ...common, region },
    }),
    pictures: [pngRegion],
  },
  {
    key: 'guided-mask/v2',
    input: OperationInput.parse({
      requestId: 'rec-refine',
      workflow: selectLayerWorkflow('refine'),
      seed: 110,
      operation: {
        kind: 'refine',
        ...common,
        maskId: 'mask-1',
        marks: [
          { mode: 'keep', radius: 2, points: [{ x: region.x + 12, y: region.y + 12 }] },
          { mode: 'remove', radius: 2, points: [{ x: region.x + 50, y: region.y + 30 }] },
        ],
      },
    }),
    pictures: [pngRegion],
  },
  {
    key: 'flux-variant/v1',
    input: OperationInput.parse({
      requestId: 'rec-variant-v1',
      workflow: selectRepairWorkflow(),
      seed: 111,
      operation: { kind: 'regenerate', ...common, region, prompt: 'Brass lantern with amber glass' },
    }),
    pictures: [pngRender512],
  },
  {
    key: 'flux-variant/v2',
    input: OperationInput.parse({
      requestId: 'rec-variant-v2',
      workflow: selectLayerWorkflow('regenerate', { id: 'flux-variant', version: 'v2' }),
      seed: 112,
      operation: { kind: 'regenerate', ...common, region, prompt: 'Copper lantern with patina' },
    }),
    pictures: [pngRender512],
  },
  {
    key: 'flux-variant/v4',
    input: OperationInput.parse({
      requestId: 'rec-variant-v4',
      workflow: selectLayerWorkflow('regenerate'),
      seed: 113,
      operation: { kind: 'regenerate', ...common, region, prompt: 'Carved wooden lantern' },
    }),
    pictures: [pngRender768],
  },
  {
    key: 'flux-control/v1',
    input: OperationInput.parse({
      requestId: 'rec-control',
      workflow: selectLayerWorkflow('regenerate', { id: 'flux-control', version: 'v1' }),
      seed: 114,
      operation: { kind: 'regenerate', ...common, region, prompt: 'Iron lantern with lattice' },
    }),
    pictures: [pngRender768],
    localRedesign: true,
  },
  {
    key: 'flux-outline/v1',
    input: OperationInput.parse({
      requestId: 'rec-outline',
      workflow: selectLayerWorkflow('regenerate', { id: outlineId, version: 'v1' }),
      seed: 115,
      operation: {
        kind: 'regenerate',
        ...common,
        region,
        prompt: 'Wider lantern cap',
        drawing: {
          room: region,
          ops: [{ tool: 'brush', color: '#446688', size: 6, points: [{ x: region.x + 20, y: region.y + 18 }, { x: region.x + 44, y: region.y + 18 }] }],
        },
      },
    }),
    pictures: [pngRender768],
    localRedesign: true,
  },
  {
    key: 'flux-kontext/v1',
    input: OperationInput.parse({
      requestId: 'rec-kontext',
      workflow: selectLayerWorkflow('regenerate', { id: 'flux-kontext', version: 'v1' }),
      seed: 116,
      operation: { kind: 'regenerate', ...common, region, prompt: 'Silver filigree lantern' },
    }),
    pictures: [pngRender768],
    localRedesign: true,
  },
  {
    key: 'flux-remove-foreground/v1',
    input: OperationInput.parse({
      requestId: 'rec-remove-foreground',
      workflow: selectLayerWorkflow('removeForeground'),
      seed: 117,
      operation: { kind: 'removeForeground', ...common, prompt: 'Remove the foreground objects' },
    }),
    pictures: [pngScene],
    localConceptLayers: true,
  },
  {
    key: 'flux-remove-frame/v1',
    input: OperationInput.parse({
      requestId: 'rec-remove-frame',
      workflow: selectLayerWorkflow('removeFrame'),
      seed: 118,
      operation: { kind: 'removeFrame', ...common, prompt: 'Remove the frame' },
    }),
    pictures: [pngScene],
    localConceptLayers: true,
  },
  {
    key: 'qwen-image-layered/v1',
    input: OperationInput.parse({
      requestId: 'rec-split',
      workflow: selectLayerWorkflow('splitImage'),
      seed: 119,
      operation: { kind: 'splitImage', ...common, prompt: 'Lantern lit harbor at twilight' },
    }),
    pictures: pngSplit,
    localConceptLayers: true,
  },
];

const fixtureUrl = new URL('./recorded-requests.json', import.meta.url);

void test('every Scenaria operation kind and workflow submits byte-identical requests and graphs', async t => {
  const recorded: RecordedCase[] = [];
  for (const spec of cases) {
    const server = await recordServer(t, spec.pictures);
    const provider = createComfyProvider(server.origin, {
      resolve: () => promiseOf(() => ({ source, prior })),
      ...(spec.localRedesign ? { localRedesign: true } : {}),
      ...(spec.localConceptLayers ? { localConceptLayers: true } : {}),
    });
    await provider.run(spec.input, new AbortController().signal);
    recorded.push(await server.finalize(spec.key, spec.input.workflow, spec.input.operation.kind));
  }
  const expected = z.array(RecordedCase).parse(JSON.parse(readFileSync(fixtureUrl, 'utf8')));
  assert.equal(recorded.length, 19);
  assert.equal(expected.length, recorded.length);
  for (let i = 0; i < recorded.length; i++) {
    const actual = recorded[i]!;
    const golden = expected[i]!;
    assert.equal(actual.key, golden.key);
    assert.deepEqual(actual.workflow, golden.workflow, actual.key);
    assert.equal(actual.operationKind, golden.operationKind, actual.key);
    assert.deepEqual(actual.upload, golden.upload, actual.key);
    assert.equal(actual.promptRequest.method, golden.promptRequest.method, actual.key);
    assert.equal(actual.promptRequest.pathname, golden.promptRequest.pathname, actual.key);
    assert.equal(actual.promptRequest.contentType, golden.promptRequest.contentType, actual.key);
    assert.ok(
      Buffer.from(actual.promptRequest.bodyUtf8, 'utf8').equals(Buffer.from(golden.promptRequest.bodyUtf8, 'utf8')),
      `Prompt request bytes differed for ${actual.key}`,
    );
    assert.deepEqual(actual.viewQueries, golden.viewQueries, actual.key);
  }
});
