// A disposable preview of the reels in the real editor: synthetic slot screens, with and without
// the three layers, and a project with no reel mask. Run it after `npm run build`:
//   node --import tsx tests/reels-preview.ts <port> [folder]...
// Each folder adds a three-layer project from its own pictures, all the same size: background,
// foreground, mask and, if they were separated, frame and panel, as PNG or JPEG. Its scene.json holds
// { "name", "opening" }, where opening is the grid's { x, y, width, height }. A mask is gray, or
// clear where symbols are hidden.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { preview } from 'vite';
import { z } from 'zod';
import { createApi } from '../api/http.ts';
import { artworkStore, type Artwork } from '../../../libs/scenaria/artwork/index.ts';
import { Region, type ApprovedBreakdown, type BuiltScene, type Dimensions } from '../../../libs/scenaria/contracts/index.ts';
import { submitJob, publishResult } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { claimNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { approval, syntheticImages } from '../../../libs/scenaria/testing/index.ts';
import { seedArtwork } from './revision-fixture.ts';
import { bars as paintedBars, box as paintedBox, carved as paintedCarve, size as paintedSize } from './painted-opening-fixture.ts';
import { layeredSlot, layeredSlotImages, layeredSlotPictures, slotImages, slotMaskId, slotPictures, slotScene, slotSize,
  type LayerPictures, type SlotPictures } from './slot-fixture.ts';

const [port = '0', ...rest] = process.argv.slice(2);
// A test opens one project, so it asks for just that one with --only=<pattern>.
const only = new RegExp(rest.find(value => value.startsWith('--only='))?.slice(7) ?? '');
const folders = rest.filter(value => !value.startsWith('--only='));
const dir = mkdtempSync(join(tmpdir(), 'reels-preview-'));
const db = openDatabase(join(dir, 'demo.sqlite'));
const store = artworkStore(db, join(dir, 'art'));
const origin = 'https://fixture.example';
const app = await createApi({ db, origin, key: randomBytes(32), artworkRoot: join(dir, 'art') });
const digest = await hash('test');
const ownerId = db.write(tx => insertAccount(tx, 'artist', digest));

function project(name: string) {
  return db.write(tx => createProject(tx, ownerId, { requestId: 'demo-' + randomBytes(6).toString('hex'), name }).project);
}
type Seeded = Pick<Awaited<ReturnType<typeof seedArtwork>>, 'plan' | 'command'>;
/** Finish a build for the project, as the worker does, so it opens in the editor. */
function build({ plan, command }: Seeded) {
  const { projectId } = plan;
  db.write(tx => {
    const job = submitJob(tx, projectId, 'build', { kind: 'build', approval: plan, references: [] });
    const now = Date.now();
    settle(tx, claimNext(tx, now)!, { kind: 'advance', progress: 1, checkpoint: null }, {
      canPublish: () => true,
      publish(tx) {
        const { scene } = initialize(tx, { ownerId, projectId }, plan, command, 'Build',
          command.document.grid.maskId ? { verifiedMaskId: slotMaskId } : {});
        publishResult(tx, projectId, job.id, { kind: 'build', revisionId: scene.revisionId,
          previews: scene.variants.map(variant => variant.id) });
      },
    }, now);
  });
}

async function addScene(name: string, scene: BuiltScene, approved: ApprovedBreakdown, images: ReadonlyMap<string, Uint8Array>) {
  const { projectId, sceneId } = project(name);
  const document: BuiltScene = { ...scene, projectId, sceneId };
  const { size } = document.layouts.landscape;
  const png = (bytes: Uint8Array, channels: 1 | 4 = 4) => {
    const image = sharp(bytes, { raw: { ...size, channels } });
    return (channels === 1 ? image.toColourspace('b-w') : image).png().toBuffer();
  };
  // The background's record brings the concept and the reel mask, saved as one gray channel like other masks.
  const background = document.hierarchy.elements.find(element => element.kind === 'background')!.id;
  const order = [...document.variants].sort((a, b) => Number(b.assetId === background) - Number(a.assetId === background));
  for (const variant of order) {
    const plate = variant.assetId === background;
    const files = [{ id: variant.id, bytes: await png(images.get(variant.id)!) }];
    for (const id of Object.values(variant.effects ?? {})) files.push({ id, bytes: await png(images.get(id)!) });
    if (variant.maskId) {
      const alpha = images.get(variant.id)!.filter((_, i) => i % 4 === 3);
      files.push({ id: variant.maskId, bytes: await png(alpha, 1) });
    }
    if (plate) {
      files.push({ id: variant.sourceId, bytes: await png(images.get(variant.id)!) },
        { id: slotMaskId, bytes: await png(images.get(slotMaskId)!.filter((_, i) => i % 4 === 0), 1) });
    }
    const record: Artwork = { variant, prompt: name, provider: 'fixture', model: 'test', workflow: { id: 'test', version: '1' },
      settings: {}, references: [], derivatives: plate ? [slotMaskId] : [] };
    await store.publish(projectId, record, files);
  }
  build({
    plan: { ...approved, projectId, sceneId },
    command: { type: 'InitializeScene', commandId: 'build', approvalId: approved.approvalId,
      planRevision: approved.planRevision, document },
  });
}

async function addSlot(name: string, pictures: SlotPictures) {
  const scene = slotScene();
  const { opening, columns, rows, symbols } = scene.grid;
  const elements = scene.hierarchy.elements.flatMap(({ id, name, kind }): ApprovedBreakdown['elements'] => kind === 'reels' ? [{ id, name, kind }]
    : kind === 'background' || kind === 'frame' || kind === 'prop' ? [{ id, name, kind, region: { x: 0, y: 0, ...slotSize } }] : []);
  await addScene(name, scene, { ...approval, source: slotSize, grid: { opening, columns, rows, symbols },
    roots: scene.hierarchy.roots, elements }, slotImages(pictures));
}

async function addLayers(name: string, pictures: LayerPictures, size?: Dimensions, opening?: Region) {
  const { document, plan } = layeredSlot(pictures, opening, size);
  await addScene(name, document, plan, layeredSlotImages(pictures));
}

async function readFolder(folder: string) {
  const { name, opening } = z.object({ name: z.string().min(1), opening: Region })
    .parse(JSON.parse(readFileSync(join(folder, 'scene.json'), 'utf8')));
  const names = readdirSync(folder);
  const find = (part: string) => names.find(file => new RegExp(`^${part}\\.(png|jpe?g)$`, 'i').test(file));
  async function load(part: string) {
    const file = find(part);
    if (!file) throw new Error(`${folder} has no ${part} picture`);
    const { data, info } = await sharp(join(folder, file)).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { rgba: new Uint8Array(data), size: { width: info.width, height: info.height } };
  }
  const { rgba: background, size } = await load('background');
  async function layer(part: string) {
    const picture = await load(part);
    if (picture.size.width !== size.width || picture.size.height !== size.height) throw new Error(part + ' has another size');
    return picture.rgba;
  }
  const picture = await layer('mask');
  const seeThrough = picture.some((value, i) => i % 4 === 3 && value < 255);
  return { name, opening, size, pictures: {
    background, foreground: await layer('foreground'),
    ...find('frame') && { frame: await layer('frame') }, ...find('panel') && { panel: await layer('panel') },
    mask: picture.filter((_, i) => i % 4 === (seeThrough ? 3 : 0)),
  } };
}

const projects: Record<string, (name: string) => Promise<void>> = {
  'Lantern garden · no reel mask': async name => {
    const { projectId, sceneId } = project(name);
    build(await seedArtwork(db, dir, projectId, sceneId, 'left-2', syntheticImages()));
  },
  'Moonlit quay · ornate frame': async name => addSlot(name, await slotPictures('ornate')),
  'Moonlit quay · curved frame': async name => addSlot(name, await slotPictures('curved')),
  'Lantern bay · frame left in the background': async name => addLayers(name, await layeredSlotPictures('curved', false)),
  'Lantern bay · three layers': async name => addLayers(name, await layeredSlotPictures('ornate')),
  'Lantern bay · grid needs fitting': async name => addLayers(name, await layeredSlotPictures('ornate'), slotSize,
    { x: 400, y: 240, width: 325, height: 200 }),
  'Lantern bay · passing grid off center': async name => {
    const size = { width: 310, height: 164 };
    const { width, height } = size;
    const mask = Uint8Array.from({ length: width * height }, (_, i) => {
      const x = i % width, y = Math.floor(i / width);
      return y >= 20 && y < 140 && [53, 103, 153, 203, 253].some(center => x >= center - 23 && x < center + 23) ? 255 : 0;
    });
    await addLayers(name, { background: new Uint8Array(mask.length * 4).fill(255), foreground: new Uint8Array(mask.length * 4), mask },
      size, { x: 27, y: 20, width: 250, height: 120 });
  },
  'Lantern bay · passing notched grid': async name => {
    const mask = Uint8Array.from({ length: paintedSize.width * paintedSize.height }, (_, i) => {
      const x = i % paintedSize.width, y = Math.floor(i / paintedSize.width);
      return paintedBox(x, y) && !(x < 75 && y < 47) ? 255 : 0;
    });
    await addLayers(name, { background: new Uint8Array(mask.length * 4).fill(255), foreground: new Uint8Array(mask.length * 4), mask },
      paintedSize, { x: 30, y: 28, width: 244, height: 168 });
  },
  'Lantern bay · carved strips need fitting': async name => {
    const mask = Uint8Array.from({ length: paintedSize.width * paintedSize.height }, (_, i) => {
      const x = i % paintedSize.width, y = Math.floor(i / paintedSize.width);
      return paintedBars(x, y) && paintedCarve(x, y) ? 255 : 0;
    });
    const pictures = { background: new Uint8Array(mask.length * 4).fill(255), foreground: new Uint8Array(mask.length * 4), mask };
    const { document, plan } = layeredSlot(pictures, { x: 30, y: 28, width: 244, height: 168 }, paintedSize);
    document.grid.symbols.fill('sun');
    plan.grid.symbols = [...document.grid.symbols];
    await addScene(name, document, plan, layeredSlotImages(pictures));
  },
  'Lantern bay · empty mask': async name => {
    const pictures = await layeredSlotPictures('ornate');
    pictures.mask.fill(0);
    await addLayers(name, pictures);
  },
};
for (const [name, add] of Object.entries(projects)) if (only.test(name)) await add(name);
for (const folder of folders) {
  const { name, opening, size, pictures } = await readFolder(folder);
  await addLayers(name, pictures, size, opening);
}

await app.listen(0, '127.0.0.1');
// Loopback HTTP can't hold the API's secure cookies, so rename them on the way through.
const prefix = 'reels' + randomBytes(6).toString('hex');
const server = await preview({
  configFile: false, build: { outDir: 'dist/harness' },
  preview: { host: '127.0.0.1', port: Number(port), strictPort: true, cors: false,
    proxy: { '^/(projects|session|concepts)(/|$)': {
      target: await app.getUrl(),
      configure(proxy) {
        proxy.on('proxyReq', (out, req) => {
          out.setHeader('origin', origin);
          const cookies = (req.headers.cookie ?? '').split('; ').filter(cookie => cookie.startsWith(prefix));
          out.setHeader('cookie', cookies.map(cookie => cookie.replace(prefix, '__Host-scenaria')).join('; '));
        });
        proxy.on('proxyRes', incoming => {
          const cookies = incoming.headers['set-cookie'];
          if (cookies) incoming.headers['set-cookie'] = cookies.map(cookie => cookie.replace('__Host-scenaria', prefix));
        });
      },
    } } },
});
const url = server.resolvedUrls!.local[0]!;
const stopFile = join(dir, 'stop');
console.log({ url, stopFile, pid: process.pid, account: 'artist', password: 'test' });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  await app.close();
  await server.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
const timer = setInterval(() => { if (existsSync(stopFile)) void close(); }, 500);
process.once('SIGINT', () => { void close(); });
process.once('SIGTERM', () => { void close(); });
if (process.send) {
  process.once('disconnect', () => { void close(); });
  process.send(url);
}
