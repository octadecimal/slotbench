import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { test, type TestContext } from 'node:test';
import { createComfyProvider, selectLayerWorkflow } from '../../../../libs/scenaria/provider/index.ts';
import { runTurn } from '../../worker/runner.ts';
import { splitSetup } from '../split-setup.ts';

const checkpoint = 'flux1-dev-fp8.safetensors';
const kontext = 'flux1-dev-kontext_fp8_scaled.safetensors';

async function startComfyDouble(
  t: TestContext,
  mode: 'stall-upload' | 'redirect-upload' | 'missing-rmbg-node',
  redirectTarget?: string,
) {
  const requests: URL[] = [];
  let uploadCount = 0;
  let promptCount = 0;
  let dropRmbg = false;
  let emptyRmbg = false;
  const server = createServer((req, res) => { void serve(req, res); });

  async function serve(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://127.0.0.1');
    requests.push(url);
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname.startsWith('/object_info/')) {
      const name = url.pathname.split('/').at(-1)!;
      if (mode === 'missing-rmbg-node' && name === 'BiRefNetRMBG') {
        res.end('{}');
        return;
      }
      const required = {
        image: [[]],
        model: [['BiRefNet-general']],
        ckpt_name: [[checkpoint]],
        unet_name: [[kontext]],
        weight_dtype: [['default']],
        sampler_name: [['euler']],
        scheduler: [['simple']],
      };
      res.end(JSON.stringify({ [name]: { input: { required } } }));
      return;
    }
    if (url.pathname === '/models/rmbg') {
      if (dropRmbg) { req.socket.destroy(); return; }
      res.end(JSON.stringify(emptyRmbg ? [] : [
        'BiRefNet/BiRefNet-general.safetensors',
        'BiRefNet/birefnet.py',
        'BiRefNet/BiRefNet_config.py',
        'BiRefNet/config.json',
      ]));
      return;
    }
    if (url.pathname === '/models/checkpoints') {
      res.end(JSON.stringify([checkpoint]));
      return;
    }
    if (url.pathname === '/models/diffusion_models') {
      res.end(JSON.stringify([kontext]));
      return;
    }
    if (url.pathname === '/upload/image' && req.method === 'POST') {
      uploadCount++;
      await buffer(req);
      if (mode === 'stall-upload') return;
      if (mode === 'redirect-upload') {
        res.writeHead(302, { Location: redirectTarget ?? '/escaped' });
        res.end();
        return;
      }
    }
    if (url.pathname === '/prompt' && req.method === 'POST') {
      promptCount++;
      res.writeHead(500).end();
      return;
    }
    res.writeHead(404).end();
  }

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    requests,
    counts: () => ({ uploads: uploadCount, prompts: promptCount }),
    setRmbgMode(next: { drop: boolean; empty: boolean }) {
      dropRmbg = next.drop;
      emptyRmbg = next.empty;
    },
  };
}

void test('a stalled removeForeground upload with its own timeoutMs interrupts the queued job without submitting', async t => {
  const f = await splitSetup(t, { method: 'step-by-step' });
  const comfy = await startComfyDouble(t, 'stall-upload');
  const provider = createComfyProvider(comfy.origin, {
    timeoutMs: 250,
    localConceptLayers: true,
    resolve: (op, sig) => f.worker.resolve(f.job(), op, sig),
  });

  // Turn 1 runs preflight model check; turn 2 dispatches `removeForeground`.
  assert.equal(await runTurn(f.db, provider, f.worker.handler), true);
  assert.equal(await runTurn(f.db, provider, f.worker.handler), true);
  assert.equal(f.job().state, 'interrupted');
  assert.deepEqual(comfy.counts(), { uploads: 1, prompts: 0 });
});

void test('a redirected removeForeground upload leaves the queued job waiting without spending retries', async t => {
  const trapHits: string[] = [];
  const trap = createServer((req, res) => {
    trapHits.push(`${req.method ?? 'GET'} ${req.url ?? '/'}`);
    res.writeHead(200).end('trap');
  });
  trap.listen(0, '127.0.0.1');
  await once(trap, 'listening');
  t.after(() => { trap.close(); trap.closeAllConnections(); });
  const trapAddr = trap.address();
  assert.ok(trapAddr && typeof trapAddr !== 'string');

  const f = await splitSetup(t, { method: 'step-by-step' });
  const comfy = await startComfyDouble(t, 'redirect-upload', `http://127.0.0.1:${trapAddr.port}/escaped`);
  const provider = createComfyProvider(comfy.origin, {
    localConceptLayers: true,
    resolve: (op, sig) => f.worker.resolve(f.job(), op, sig),
  });

  // Turn 1 runs preflight model check; turn 2 dispatches `removeForeground`.
  assert.equal(await runTurn(f.db, provider, f.worker.handler), true);
  assert.equal(await runTurn(f.db, provider, f.worker.handler), true);
  assert.equal(f.job().state, 'waiting');
  assert.equal(f.job().retries, 0);
  assert.deepEqual(comfy.counts(), { uploads: 1, prompts: 0 });
  assert.deepEqual(trapHits, []);
});

void test('missing BiRefNetRMBG reports missing_dependency without querying /models/rmbg', async t => {
  const comfy = await startComfyDouble(t, 'missing-rmbg-node');
  const provider = createComfyProvider(comfy.origin);
  const workflow = selectLayerWorkflow('extract');

  comfy.setRmbgMode({ drop: true, empty: false });
  assert.deepEqual(await provider.dependencies(workflow), { status: 'missing_dependency', missingFiles: [] });

  comfy.setRmbgMode({ drop: false, empty: true });
  assert.deepEqual(await provider.dependencies(workflow), { status: 'missing_dependency', missingFiles: [] });

  assert.equal(comfy.requests.some(url => url.pathname === '/models/rmbg'), false);
});
