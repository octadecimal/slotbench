// Isolated synthetic preview for Stone Golem two-layout editing in local whole-game mode.
// Run after `corepack pnpm exec nx run scenaria:build`:
//   node --import tsx tests/golem-layouts-preview.ts [port] [--trial-dir=C:/path/to/golem-trial-01]
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { preview } from 'vite';
import { createApi } from '../api/http.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene, type ApprovedBreakdown, type VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { LAYOUT_STANDARD } from '../../../libs/scenaria/scene/index.ts';

const args = process.argv.slice(2);
const portArg = args.find(arg => !arg.startsWith('--')) ?? '0';
const trialArg = args.find(arg => arg.startsWith('--trial-dir='))?.slice('--trial-dir='.length);

const dir = mkdtempSync(join(tmpdir(), 'golem-layouts-preview-'));
const db = openDatabase(join(dir, 'demo.sqlite'));
db.migrate(projectMigrations);
const origin = 'http://127.0.0.1:4173';
const digest = await hash('test');
const ownerId = db.write(tx => insertAccount(tx, 'test', digest));
db.migrate(appMigrations);
const store = artworkStore(db, join(dir, 'art'));

async function svgPng(width: number, height: number, body: string): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  return sharp(Buffer.from(svg)).ensureAlpha().png().toBuffer();
}

function makeVariant(id: string, assetId: string, width: number, height: number, pivot: { x: number; y: number }): VariantRef {
  return {
    id,
    assetId,
    sourceId: id,
    crop: {
      source: { width, height },
      region: { x: 0, y: 0, width, height },
      output: { width, height },
    },
    pivot,
  };
}

const canyonSvg = `
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f7fc4"/><stop offset=".62" stop-color="#a9d6ee"/></linearGradient>
    <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c79a6c"/><stop offset="1" stop-color="#7d5a43"/></linearGradient>
  </defs>
  <rect x="0" y="0" width="3000" height="3000" fill="url(#sky)"/>
  <g fill="#fff" opacity=".45"><ellipse cx="960" cy="560" rx="330" ry="34"/><ellipse cx="1130" cy="520" rx="200" ry="30"/><ellipse cx="2080" cy="980" rx="300" ry="26"/></g>
  <polygon points="760,1920 800,1420 900,1390 930,1240 1060,1230 1090,1480 1220,1500 1260,1920" fill="#8fa3b5"/>
  <polygon points="1720,1920 1760,1510 1850,1490 1890,1300 2030,1310 2060,1460 2180,1480 2230,1920" fill="#8fa3b5"/>
  <polygon points="0,2020 0,820 220,800 260,1010 470,1030 520,1290 700,1320 740,1600 900,1640 960,2020" fill="#b27d57"/>
  <polygon points="3000,2020 3000,760 2790,780 2750,980 2560,1000 2500,1280 2330,1300 2280,1590 2120,1630 2050,2020" fill="#b27d57"/>
  <rect x="0" y="1900" width="3000" height="1100" fill="url(#floor)"/>`;

const golemSvg = `
  <g transform="translate(232 604)">
    <ellipse cx="0" cy="-8" rx="225" ry="26" fill="#1d1210" opacity=".42"/>
    <rect x="-128" y="-205" width="82" height="150" rx="12" fill="#46434d"/>
    <rect x="46" y="-205" width="82" height="150" rx="12" fill="#46434d"/>
    <polygon points="-166,-4 -154,-74 -40,-74 -30,-4" fill="#5b5863"/>
    <polygon points="30,-4 40,-74 154,-74 166,-4" fill="#5b5863"/>
    <rect x="-120" y="-52" width="58" height="13" rx="4" fill="#3fe6d6"/>
    <rect x="62" y="-52" width="58" height="13" rx="4" fill="#3fe6d6"/>
    <rect x="-206" y="-432" width="74" height="120" rx="14" fill="#55525d"/>
    <rect x="132" y="-432" width="74" height="120" rx="14" fill="#55525d"/>
    <polygon points="-228,-330 -128,-342 -112,-176 -206,-160 -230,-200" fill="#65626d"/>
    <polygon points="228,-330 128,-342 112,-176 206,-160 230,-200" fill="#4d4a55"/>
    <rect x="-194" y="-280" width="48" height="74" rx="6" fill="#3fe6d6"/>
    <rect x="146" y="-280" width="48" height="74" rx="6" fill="#3fe6d6"/>
    <polygon points="-130,-588 -112,-600 122,-600 136,-584 130,-190 -118,-184" fill="#595661"/>
    <rect x="-84" y="-532" width="70" height="74" rx="5" fill="#3fe6d6"/>
    <rect x="24" y="-532" width="70" height="74" rx="5" fill="#3fe6d6"/>
  </g>`;

const drumSvg = `
  <g transform="translate(464 312)">
    <polygon points="-460,0 -450,-190 -370,-214 -330,-150 -330,0" fill="#5a5761"/>
    <polygon points="460,0 450,-190 370,-214 330,-150 330,0" fill="#5a5761"/>
    <rect x="-404" y="-140" width="34" height="96" rx="6" fill="#3fe6d6"/>
    <rect x="370" y="-140" width="34" height="96" rx="6" fill="#3fe6d6"/>
    <polygon points="-270,-20 -286,-150 -262,-282 262,-282 286,-150 270,-20" fill="#595661"/>
    <rect x="-330" y="-308" width="68" height="302" rx="20" fill="#9a5c2a"/>
    <rect x="262" y="-308" width="68" height="302" rx="20" fill="#9a5c2a"/>
    <path d="M-116-206-70-238V-76M-122-76H-20" stroke="#3fe6d6" stroke-width="36" fill="none" stroke-linejoin="round"/>
    <path d="M46-178 144-80M144-178 46-80" stroke="#3fe6d6" stroke-width="32"/>
    <polygon points="-42,-310 42,-310 0,-248" fill="#d8893b"/>
  </g>`;

const frameSvg = `
  <g transform="translate(600 400)">
    <rect x="-600" y="-400" width="1200" height="800" rx="26" fill="#4a4751"/>
    <rect x="-586" y="-386" width="1172" height="772" rx="20" fill="#696672"/>
    <rect x="-540" y="-350" width="1080" height="700" rx="12" fill="#18161d"/>
  </g>`;

const place = (x: number, y: number, scale = 1) => ({
  position: { x, y },
  scaleX: scale,
  scaleY: scale,
  rotation: 0,
  visible: true,
  opacity: 1,
});

async function seedGolemProject(name: string, options: { includePortrait: boolean; trialDir?: string | undefined }) {
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
    requestId: 'golem-' + randomBytes(6).toString('hex'), name,
  }).project);

  let bgBytes = await svgPng(LAYOUT_STANDARD.painting, LAYOUT_STANDARD.painting, canyonSvg);
  let bgW: number = LAYOUT_STANDARD.painting;
  let bgH: number = LAYOUT_STANDARD.painting;
  let golemBytes = await svgPng(464, 612, golemSvg);
  let golemW = 464;
  let golemH = 612;
  let frameBytes = await svgPng(1200, 800, frameSvg);
  let frameW = 1200;
  let frameH = 800;
  const drumBytes = await svgPng(928, 312, drumSvg);

  if (options.trialDir) {
    const loadTrial = async (file: string) => {
      const buf = readFileSync(join(options.trialDir!, file));
      const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const png = await sharp(data, { raw: info }).png().toBuffer();
      return { png, width: info.width, height: info.height };
    };
    const master = await loadTrial('master.png');
    bgBytes = master.png;
    bgW = master.width;
    bgH = master.height;
    const host = await loadTrial('host.png');
    golemBytes = host.png;
    golemW = host.width;
    golemH = host.height;
    const board = await loadTrial('board.png');
    frameBytes = board.png;
    frameW = board.width;
    frameH = board.height;
  }

  const bgVar = makeVariant('bg-1', 'bg', bgW, bgH, { x: bgW / 2, y: bgH / 2 });
  const golemVar = makeVariant('golem-1', 'golem', golemW, golemH, { x: golemW / 2, y: golemH });
  const drumVar = makeVariant('drum-1', 'drum', 928, 312, { x: 464, y: 312 });
  const frameVar = makeVariant('frame-1', 'frame', frameW, frameH, { x: frameW / 2, y: frameH / 2 });

  const variants = [bgVar, golemVar, drumVar, frameVar];
  const bytesByVariant: Record<string, Buffer> = {
    'bg-1': bgBytes,
    'golem-1': golemBytes,
    'drum-1': drumBytes,
    'frame-1': frameBytes,
  };

  for (const variant of variants) {
    await store.publish(projectId, {
      variant,
      prompt: 'Stone golem layout demo',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: [],
    }, [{ id: variant.id, bytes: bytesByVariant[variant.id]! }]);
  }

  const landView = LAYOUT_STANDARD.landscape.view;
  const portView = LAYOUT_STANDARD.portrait.view;
  // Shift reels + drum + golem left to clear the 570 right reserve, and hit >=60% landscape height & >=92% portrait width.
  const landBoardX = Math.round((landView.width - LAYOUT_STANDARD.landscape.rightReserve) * 0.56);
  const bgScaleLand = bgW >= landView.width ? 1 : landView.width / bgW;
  const bgScalePort = bgH >= portView.height ? 1 : portView.height / bgH;
  const frameScaleLand = frameW > 1200 ? 1100 / frameW : 1;
  const frameScalePort = frameW > 1200 ? 1100 / frameW : 1;
  const golemScaleLand = golemH > 700 ? 520 / golemH : 1;
  const golemScalePort = golemH > 700 ? 500 / golemH : 0.9;

  const scene = BuiltScene.parse({
    projectId,
    sceneId,
    state: 'built',
    schemaVersion: 1,
    revisionId: 'rev-' + randomBytes(4).toString('hex'),
    hierarchy: {
      roots: ['golem', 'drum', 'board', 'background'],
      elements: [
        { id: 'background', name: 'Background', kind: 'background', assetId: 'bg', variantId: 'bg-1' },
        { id: 'board', name: 'Board', kind: 'group', children: ['frame', 'reels'] },
        { id: 'frame', name: 'Frame', kind: 'frame', assetId: 'frame', variantId: 'frame-1' },
        { id: 'reels', name: 'Runtime reels', kind: 'reels' },
        { id: 'drum', name: 'Stone drum', kind: 'prop', assetId: 'drum', variantId: 'drum-1', children: ['drum-art'] },
        { id: 'drum-art', name: 'Drum art', kind: 'artwork' },
        { id: 'golem', name: 'Stone golem', kind: 'prop', assetId: 'golem', variantId: 'golem-1', children: ['golem-art'] },
        { id: 'golem-art', name: 'Golem art', kind: 'artwork' },
      ],
    },
    layouts: {
      landscape: {
        size: { ...landView },
        safeArea: { x: 0, y: 0, ...landView },
        placements: {
          background: place(landView.width / 2, landView.height / 2, bgScaleLand),
          board: place(landBoardX, 880, 1.25),
          frame: place(0, 0, frameScaleLand),
          reels: place(-landBoardX, -880, 1),
          drum: place(landBoardX, 390, 0.85),
          'drum-art': place(0, 0, 1),
          golem: place(200, 1262, golemScaleLand),
          'golem-art': place(0, 0, 1),
        },
      },
      ...(options.includePortrait && {
        portrait: {
          size: { ...portView },
          safeArea: { x: 0, y: 0, ...portView },
          placements: {
            background: place(portView.width / 2, portView.height / 2, bgScalePort),
            board: place(portView.width / 2, 940, 1.11),
            frame: place(0, 0, frameScalePort),
            reels: place(-landBoardX, -880, 1),
            drum: place(portView.width / 2, 470, 1),
            'drum-art': place(0, 0, 1),
            golem: place(portView.width / 2, 1932, golemScalePort),
            'golem-art': place(0, 0, 1),
          },
        },
      }),
    },
    grid: {
      columns: 5,
      rows: 3,
      opening: { x: landBoardX - 520, y: 860 - 330, width: 1040, height: 660 },
      symbols: [
        'sun', 'star', 'moon', 'sun', 'star',
        'moon', 'sun', 'star', 'moon', 'sun',
        'star', 'moon', 'sun', 'star', 'moon',
      ],
    },
    variants,
  });

  db.write(tx => {
    const approval: ApprovedBreakdown = {
      projectId, sceneId, approvalId: 'app-1', planRevision: 1, conceptId: 'bg-1',
      source: scene.layouts.landscape.size,
      grid: {
        columns: 5, rows: 3, opening: scene.grid.opening,
        symbols: Array<'sun'>(15).fill('sun'),
      },
      roots: ['background', 'reels'],
      elements: [
        { id: 'background', name: 'Background', kind: 'background', region: { x: 0, y: 0, width: 10, height: 10 } },
        { id: 'reels', name: 'Runtime reels', kind: 'reels' },
      ],
    };
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      sceneId, scene.revisionId, JSON.stringify(scene));
    tx.run(`INSERT INTO scene_receipts(scene, command, revision, account, request, point, inverse)
      VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    sceneId, 'init-1', scene.revisionId, ownerId,
    JSON.stringify({
      approval,
      command: { type: 'InitializeScene', commandId: 'init-1', approvalId: 'app-1', planRevision: 1, document: scene },
      promptId: 'prompt-1',
    }),
    JSON.stringify({
      commandId: 'init-1', revisionId: scene.revisionId, at: 1, actor: 'director', changes: [], kind: 'prompt', promptId: 'prompt-1',
    }));
    appendEvent(tx, projectId, JSON.stringify({ type: 'revision', sceneId, revisionId: scene.revisionId }));
  });
}

await seedGolemProject('Stone Golem · Two layouts', { includePortrait: true });
await seedGolemProject('Stone Golem · Single layout', { includePortrait: false });
if (trialArg && existsSync(join(trialArg, 'master.png'))) {
  await seedGolemProject('Stone Golem · Trial art (1254px)', { includePortrait: true, trialDir: trialArg });
}

const app = await createApi({
  db, origin, key: randomBytes(32), artworkRoot: join(dir, 'art'),
  wholeGame: true,
  buildEnabled: true,
  localComparison: true,
  checkModels: () => Promise.resolve({ status: 'offline', missingFiles: [] }),
});
await app.listen(0, '127.0.0.1');

const prefix = 'gl' + randomBytes(6).toString('hex');
const server = await preview({
  configFile: false, build: { outDir: 'dist/harness' },
  preview: {
    host: '127.0.0.1', port: Number(portArg), strictPort: true, cors: false,
    proxy: {
      '^/(projects|session|concepts)(/|$)': {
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
      },
    },
  },
});
const url = server.resolvedUrls!.local[0]!;
const stopFile = join(dir, 'stop');
console.log({ url, stopFile, pid: process.pid, account: 'test', password: 'test' });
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
