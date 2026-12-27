import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempDisposableSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer, json } from 'node:stream/consumers';
import test from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { Submission } from '../../../libs/scenaria/testing/comfy.ts';
import { largerGuide, planComparison, renderComparisonHtml, sha256Hex, writeComparisonBundle } from '../tools/trial-concept-guide.ts';

const exec = promisify(execFile);

void test('comparison tool plans 24 paired images, 3 separate judgments, 3x3 split evidence, and optional 6 larger-opening samples', async () => {
  const syntheticPond = 'A synthetic lotus pond at twilight with a carved slate frame and two brass lanterns.';
  const manifest = planComparison({ includeLargeOpening: true, pondPrompt: syntheticPond });
  assert.equal(manifest.games.length, 4);
  assert.equal(manifest.games.filter(g => g.kind === 'baseline').length, 1);
  assert.equal(manifest.games.filter(g => g.kind === 'new-bright').length, 1);
  assert.equal(manifest.games.filter(g => g.prompt.includes('observatory') || g.prompt.includes('temple chamber')).length, 0);
  assert.equal(manifest.games.find(g => g.id === 'pond')?.prompt, syntheticPond);
  assert.equal(manifest.seeds.length, 3);
  assert.equal(manifest.conceptJobs.length, 24);
  assert.equal(manifest.conceptJobs.filter(j => j.version === 'v1').length, 12);
  assert.equal(manifest.conceptJobs.filter(j => j.version === 'v2').length, 12);

  assert.equal(Object.keys(manifest.judgments).length, 30);
  for (const j of Object.values(manifest.judgments)) {
    assert.deepEqual(Object.keys(j).sort(), ['boundedAllFourSides', 'look', 'sidePiecesWholeAndClear']);
  }
  assert.equal(manifest.splitJobs.length, 9);
  assert.equal(manifest.largeOpeningJobs.length, 12);
  assert.equal(manifest.largeOpeningJobs.filter(j => j.opening === '46x49' && j.reusedFrom).length, 6);
  assert.equal(manifest.largeOpeningJobs.filter(j => j.opening === '55x58' && !j.reusedFrom).length, 6);

  manifest.checksums['concepts/pond-26126101-v2.png'] = sha256Hex(Buffer.from('sample'));
  const dir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-guide-tool-'));
  try {
    await writeComparisonBundle(dir.path, manifest);
    const html = readFileSync(join(dir.path, 'index.html'), 'utf8');
    assert.match(html, /390px upright phone/);
    assert.match(html, /390px sideways phone/);
    assert.match(html, /Per-Game Look Verdict/);
    assert.match(html, /Download judgments\.json/);
    assert.ok(html.includes(manifest.runId));
    const shaFile = readFileSync(join(dir.path, 'SHA256.txt'), 'utf8');
    assert.match(shaFile, /concepts\/pond-26126101-v2\.png/);
    assert.equal(html, renderComparisonHtml(manifest));
  } finally {
    dir.remove();
  }
});

async function makeStandInPng(width: number, height: number, rgb: readonly [number, number, number], alpha = 255) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = rgb[0]; rgba[i + 1] = rgb[1]; rgba[i + 2] = rgb[2]; rgba[i + 3] = alpha;
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

void test('Windows CLI child process runs full 24 concepts, 9 splits, and 6 larger-opening samples against stand-in host and resumes', async t => {
  const width = 1152, height = 672;
  const conceptRgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < conceptRgba.length; i += 4) {
    conceptRgba[i] = 40; conceptRgba[i + 1] = 70; conceptRgba[i + 2] = 90; conceptRgba[i + 3] = 255;
  }
  for (let y = 150; y < 510; y++) for (let x = 296; x < 856; x++) {
    if (x < 312 || x >= 840 || y < 166 || y >= 494) {
      const i = (y * width + x) * 4;
      conceptRgba[i] = 160; conceptRgba[i + 1] = 130; conceptRgba[i + 2] = 90; conceptRgba[i + 3] = 255;
    }
  }
  const conceptPng = await sharp(conceptRgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const splitConceptPng = await sharp(conceptPng).resize(768, 448).png().toBuffer();
  const bgPng = await makeStandInPng(768, 448, [40, 70, 90]);
  const fgPng = await makeStandInPng(768, 448, [0, 0, 0], 0);
  const frameRgba = new Uint8Array(768 * 448 * 4);
  for (let y = 100; y < 340; y++) for (let x = 197; x < 571; x++) {
    if (x < 208 || x >= 560 || y < 111 || y >= 329) {
      const i = (y * 768 + x) * 4;
      frameRgba[i] = 160; frameRgba[i + 1] = 130; frameRgba[i + 2] = 90; frameRgba[i + 3] = 255;
    }
  }
  const framePng = await sharp(frameRgba, { raw: { width: 768, height: 448, channels: 4 } }).png().toBuffer();
  const maskRgba = conceptRgba.slice();
  for (let y = 166; y < 494; y++) for (let x = 312; x < 840; x++) {
    const i = (y * width + x) * 4;
    maskRgba[i] = 0; maskRgba[i + 1] = 255; maskRgba[i + 2] = 0; maskRgba[i + 3] = 255;
  }
  const reelMaskPng = await sharp(maskRgba, { raw: { width, height, channels: 4 } }).png().toBuffer();

  const uploads: Buffer[] = [];
  const prompts = new Map<string, { prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }>; clientId: string; files: Buffer[] }>();
  let seq = 0;
  const promptTexts: string[] = [];
  let failOneSplitPrompt = false;

  const server = createServer((req, res) => { void handle(req, res); });
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname.startsWith('/object_info/')) {
      const node = url.pathname.split('/').at(-1)!;
      res.end(JSON.stringify({ [node]: { input: { required: {
        image: [[]],
        ckpt_name: [['flux1-dev-fp8.safetensors']],
        control_net_name: [['flux1-dev-controlnet-union-pro-2.0.safetensors']],
        unet_name: [['flux1-dev-kontext_fp8_scaled.safetensors', 'qwen_image_layered_fp8mixed.safetensors']],
        weight_dtype: [['default']],
        clip_name: [['qwen_2.5_vl_7b_fp8_scaled.safetensors']],
        vae_name: [['qwen_image_layered_vae.safetensors']],
        sampler_name: [['euler']],
        scheduler: [['simple']],
      } } } }));
    } else if (url.pathname === '/models/checkpoints') {
      res.end(JSON.stringify(['flux1-dev-fp8.safetensors']));
    } else if (url.pathname === '/models/controlnet') {
      res.end(JSON.stringify(['flux1-dev-controlnet-union-pro-2.0.safetensors']));
    } else if (url.pathname === '/models/diffusion_models') {
      res.end(JSON.stringify(['flux1-dev-kontext_fp8_scaled.safetensors', 'qwen_image_layered_fp8mixed.safetensors']));
    } else if (url.pathname === '/models/text_encoders') {
      res.end(JSON.stringify(['qwen_2.5_vl_7b_fp8_scaled.safetensors']));
    } else if (url.pathname === '/models/vae') {
      res.end(JSON.stringify(['qwen_image_layered_vae.safetensors']));
    } else if (url.pathname === '/upload/image' && req.method === 'POST') {
      const form = await new Response(new Uint8Array(await buffer(req)), { headers: { 'Content-Type': req.headers['content-type']! } }).formData();
      const image = form.get('image');
      assert.ok(image instanceof File);
      uploads.push(Buffer.from(await image.arrayBuffer()));
      res.end(JSON.stringify({ name: image.name, type: 'input', subfolder: '' }));
    } else if (url.pathname === '/prompt' && req.method === 'POST') {
      const body = Submission.parse(await json(req));
      const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
      const isSplit = Object.values(body.prompt).some(n => n.class_type === 'EmptyQwenImageLayeredLatentImage');
      const textInput = body.prompt['2']?.inputs.text;
      if (typeof textInput === 'string') promptTexts.push(textInput);
      if (failOneSplitPrompt && typeof textInput === 'string' && textInput.includes('Remove the pearl-inlaid frame')) {
        failOneSplitPrompt = false;
        res.writeHead(400).end(JSON.stringify({ error: { type: 'failed' } }));
        return;
      }
      const isReels = typeof textInput === 'string' && textInput.includes('Fill the whole area inside the frame');
      const files = isSplit ? [splitConceptPng, bgPng, framePng, fgPng] : isReels ? [reelMaskPng] : [conceptPng];
      prompts.set(id, { prompt: body.prompt, clientId: body.client_id, files });
      res.end(JSON.stringify({ prompt_id: id, number: seq, node_errors: {} }));
    } else if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/').at(-1)!;
      const entry = prompts.get(id)!;
      const prefix = String(entry.prompt['8']?.inputs.filename_prefix);
      const images = entry.files.map((_, i) => ({ filename: `${prefix}_${String(i + 1).padStart(5, '0')}_.png`, type: 'output', subfolder: '' }));
      res.end(JSON.stringify({ [id]: { prompt: [1, id, entry.prompt, { client_id: entry.clientId }, ['8']], status: { completed: true, status_str: 'success' }, outputs: { '8': { images } } } }));
    } else if (url.pathname === '/view') {
      const filename = url.searchParams.get('filename') ?? '';
      const idx = Number(filename.match(/_(\d+)_\.png$/)?.[1] ?? 1) - 1;
      const clientId = filename.match(/^scenaria_([0-9a-f-]+)_/)?.[1];
      const entry = [...prompts.values()].find(e => e.clientId === clientId)!;
      res.setHeader('Content-Type', 'image/png');
      res.end(entry.files[idx] ?? conceptPng);
    } else {
      res.writeHead(404).end();
    }
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = `http://127.0.0.1:${addr.port}`;

  const outDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-cli-dryrun-'));
  t.after(() => outDir.remove());
  const promptDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-cli-prompt-'));
  t.after(() => promptDir.remove());
  const promptFile = join(promptDir.path, 'pond.txt');
  writeFileSync(promptFile, 'A synthetic lotus pond at twilight with two brass lanterns.');

  // 0. Whitespace-only pond prompt file must fail before submitting any host request.
  const blankPrompt = join(promptDir.path, 'blank.txt');
  writeFileSync(blankPrompt, '   \n\t  ');
  const blankDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-cli-blank-'));
  t.after(() => blankDir.remove());
  const beforeBlank = prompts.size;
  await assert.rejects(exec(process.execPath, ['tools/trial-concept-guide.ts', '--origin', origin, '--out', blankDir.path, '--pond-prompt-file', blankPrompt]));
  assert.equal(prompts.size, beforeBlank);

  // 1. Run without --large-opening first (24 concepts + 9 splits).
  await exec(process.execPath, ['tools/trial-concept-guide.ts', '--origin', origin, '--out', outDir.path, '--pond-prompt-file', promptFile]);

  // Verify app removalWords(readDirection) were sent (left/right named removals + short frame phrase).
  assert.ok(promptTexts.some(t => t.includes('cheerful sea turtle on the left')));
  assert.ok(promptTexts.some(t => t.includes('treasure chest on the right')));
  assert.ok(promptTexts.some(t => t.includes('Remove the pearl-inlaid frame in the middle of the picture')));

  // 2. Resume with --large-opening added -> generates the 6 larger-opening samples without repeating concepts/splits.
  const beforeLarge = prompts.size;
  await exec(process.execPath, ['tools/trial-concept-guide.ts', '--origin', origin, '--out', outDir.path, '--pond-prompt-file', promptFile, '--large-opening']);
  assert.equal(prompts.size - beforeLarge, 6);

  // 3. Resume with a different --pond-prompt-file -> must fail instead of silently reusing.
  const otherPrompt = join(promptDir.path, 'other.txt');
  writeFileSync(otherPrompt, 'A completely different pond prompt.');
  await assert.rejects(exec(process.execPath, ['tools/trial-concept-guide.ts', '--origin', origin, '--out', outDir.path, '--pond-prompt-file', otherPrompt]));

  const manifest = z.object({
    conceptJobs: z.array(z.unknown()),
    splitOutcomes: z.record(z.string(), z.object({
      status: z.string(),
      reason: z.string().optional(),
      files: z.object({ assembled: z.string().optional() }),
      measures: z.object({
        foregroundInReelShare: z.number(),
        guideDistance: z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number() }),
      }).optional(),
    })),
  }).parse(JSON.parse(readFileSync(join(outDir.path, 'manifest.json'), 'utf8')));
  assert.equal(manifest.conceptJobs.length, 24);
  assert.equal(Object.keys(manifest.splitOutcomes).length, 9);
  for (const outcome of Object.values(manifest.splitOutcomes)) {
    assert.equal(outcome.status, 'completed', outcome.reason);
    assert.ok(existsSync(join(outDir.path, outcome.files.assembled!)));
    assert.equal(outcome.measures?.foregroundInReelShare, 0);
  }

  // 12 v2 concept uploads + 6 larger-opening uploads = 18 guide uploads (plus split uploads).
  // Verify the 6 larger-opening uploads actually used the 634x390 (55%x58%) guide!
  let foundLargerGuide = 0;
  for (const buf of uploads) {
    const { data } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    // At (245, 130) inside larger frame (243..909, 125..547) but outside starting frame (296..856, 150..510):
    const pixel = data[(130 * 1152 + 245) * 3]!;
    if (pixel === 0xaa) foundLargerGuide++;
  }
  assert.equal(foundLargerGuide, 6, `expected 6 uploads with ${largerGuide.opening.width}x${largerGuide.opening.height} larger guide`);

  // Resume on an already-complete outDir must do zero extra /prompt requests, and regenerate missing index.html / SHA256.txt.
  rmSync(join(outDir.path, 'index.html'));
  rmSync(join(outDir.path, 'SHA256.txt'));
  const countBefore = prompts.size;
  await exec(process.execPath, ['tools/trial-concept-guide.ts', '--origin', origin, '--out', outDir.path, '--pond-prompt-file', promptFile, '--large-opening']);
  assert.equal(prompts.size, countBefore);
  assert.ok(existsSync(join(outDir.path, 'index.html')));
  assert.ok(existsSync(join(outDir.path, 'SHA256.txt')));

  // Offline reassembly from saved raw split pictures/masks (no --origin, no server).
  rmSync(join(outDir.path, 'splits', 'sunlit-reef', 'combined', 'assembled.png'));
  await exec(process.execPath, ['tools/trial-concept-guide.ts', '--out', outDir.path, '--pond-prompt-file', promptFile, '--large-opening', '--reassemble']);
  assert.ok(existsSync(join(outDir.path, 'splits', 'sunlit-reef', 'combined', 'assembled.png')));

  // Verify true original reel painting was saved separately from processed mask, and one-pass flags limitation.
  const fullManifest = z.looseObject({
    splitRaw: z.record(z.string(), z.array(z.looseObject({ stage: z.string(), files: z.array(z.string()), refused: z.boolean().optional() }))),
    splitOutcomes: z.record(z.string(), z.looseObject({ status: z.string(), flags: z.array(z.string()).optional() })),
  }).parse(JSON.parse(readFileSync(join(outDir.path, 'manifest.json'), 'utf8')));
  const reefOnePass = fullManifest.splitOutcomes['sunlit-reef-26126101-one-pass'];
  assert.ok(reefOnePass?.flags?.some(f => /One pass/i.test(f)), 'one-pass should flag overlap limitation');
  const combinedRaw = fullManifest.splitRaw['sunlit-reef-26126101-combined'] ?? [];
  const reelRaw = combinedRaw.find(s => s.stage === 'reels');
  assert.ok(reelRaw?.files.some(f => f.includes('original')), 'must save true original reel painting');

  // Verify swapped raw-stage evidence is rejected on resume.
  const swappedDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-cli-swap-'));
  t.after(() => swappedDir.remove());
  const swappedManifest = z.looseObject({
    splitRaw: z.record(z.string(), z.array(z.looseObject({ requestId: z.string(), stage: z.string(), files: z.array(z.string()) }))),
  }).parse(JSON.parse(readFileSync(join(outDir.path, 'manifest.json'), 'utf8')));
  swappedManifest.splitRaw['sunlit-reef-26126101-combined'] = swappedManifest.splitRaw['moonlit-canyon-26126101-combined']!;
  writeFileSync(join(swappedDir.path, 'manifest.json'), JSON.stringify(swappedManifest));
  await assert.rejects(exec(process.execPath, ['tools/trial-concept-guide.ts', '--out', swappedDir.path, '--pond-prompt-file', promptFile, '--reassemble']));

  // Resume must reject a stale manifest whose saved instructions/games differ from the requested plan.
  const staleDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-cli-stale-'));
  t.after(() => staleDir.remove());
  const staleManifest = z.looseObject({
    conceptJobs: z.array(z.looseObject({ instructions: z.string() })),
    checksums: z.record(z.string(), z.string()),
  }).parse(JSON.parse(readFileSync(join(outDir.path, 'manifest.json'), 'utf8')));
  staleManifest.conceptJobs[0]!.instructions = 'stale instructions';
  staleManifest.checksums = {};
  writeFileSync(join(staleDir.path, 'manifest.json'), JSON.stringify(staleManifest));
  await assert.rejects(exec(process.execPath, ['tools/trial-concept-guide.ts', '--origin', origin, '--out', staleDir.path, '--pond-prompt-file', promptFile]));

  // Mixed refusal during offline --reassemble preserves the refused split and continues rebuilding remaining splits.
  const mixedManifest = z.looseObject({
    splitRaw: z.record(z.string(), z.array(z.looseObject({ requestId: z.string(), stage: z.string(), files: z.array(z.string()), refused: z.boolean().optional() }))),
    splitOutcomes: z.record(z.string(), z.looseObject({ status: z.string(), reason: z.string().optional(), files: z.record(z.string(), z.string()) })),
  }).parse(JSON.parse(readFileSync(join(outDir.path, 'manifest.json'), 'utf8')));
  const refusedId = 'moonlit-canyon-26126101-combined';
  mixedManifest.splitRaw[refusedId] = [{ ...mixedManifest.splitRaw[refusedId]![0]!, refused: true, files: [mixedManifest.splitRaw[refusedId]![0]!.files[0]!] }];
  mixedManifest.splitOutcomes[refusedId] = { status: 'refused', reason: 'Simulated refusal', files: {} };
  writeFileSync(join(outDir.path, 'manifest.json'), JSON.stringify(mixedManifest));
  rmSync(join(outDir.path, 'splits', 'sunlit-reef', 'combined', 'assembled.png'));
  await exec(process.execPath, ['tools/trial-concept-guide.ts', '--out', outDir.path, '--pond-prompt-file', promptFile, '--large-opening', '--reassemble']);
  const afterMixed = z.object({
    splitOutcomes: z.record(z.string(), z.object({ status: z.string() })),
  }).parse(JSON.parse(readFileSync(join(outDir.path, 'manifest.json'), 'utf8')));
  assert.equal(afterMixed.splitOutcomes[refusedId]?.status, 'refused');
  assert.equal(afterMixed.splitOutcomes['sunlit-reef-26126101-combined']?.status, 'completed');
  assert.ok(existsSync(join(outDir.path, 'splits', 'sunlit-reef', 'combined', 'assembled.png')));

  // 4. A failed split stage records status 'failed' and continues running remaining splits.
  const failDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-cli-fail-'));
  t.after(() => failDir.remove());
  failOneSplitPrompt = true;
  await exec(process.execPath, ['tools/trial-concept-guide.ts', '--origin', origin, '--out', failDir.path, '--pond-prompt-file', promptFile]);
  const failManifest = z.object({
    splitOutcomes: z.record(z.string(), z.object({ status: z.string() })),
  }).parse(JSON.parse(readFileSync(join(failDir.path, 'manifest.json'), 'utf8')));
  const statuses = Object.values(failManifest.splitOutcomes).map(o => o.status);
  assert.equal(statuses.length, 9);
  assert.equal(statuses.filter(s => s === 'failed').length, 1);
  assert.equal(statuses.filter(s => s === 'completed').length, 8);
});
