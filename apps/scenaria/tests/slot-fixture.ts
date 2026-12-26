import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import type { ApprovedBreakdown, BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { layerApproval, layerMaskId, layerScene } from '../../../libs/scenaria/testing/layers.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';

// A whole synthetic slot screen, drawn as SVG. The frame, its panel and the reel
// mask share one path, so the mask follows the frame's inner edge by construction.
export const slotSize = { width: 1152, height: 672 };
// Cells of 128 px keep every pixel center away from a boundary between two symbol
// texels, where the renderer and the worker may round apart.
const opening = { x: 256, y: 158, width: 640, height: 384 };
export const slotMaskId = 'reel-mask';
const edges = {
  curved: 'M238 546V186C300 100 440 66 576 66C712 66 852 100 914 186V546C824 572 700 586 576 586C452 586 328 572 238 546Z',
  ornate: 'M242 524V200Q272 192 276 154A54 66 0 0 1 384 154A64 76 0 0 1 512 154A64 90 0 0 1 640 154A64 76 0 0 1 768 154'
    + 'A54 66 0 0 1 876 154Q880 192 910 200V524Q880 530 876 556A54 22 0 0 1 768 556A64 26 0 0 1 640 556A64 30 0 0 1 512 556'
    + 'A64 26 0 0 1 384 556A54 22 0 0 1 276 556Q272 530 242 524Z',
};
export type SlotEdge = keyof typeof edges;

const svg = (body: string) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${slotSize.width}" height="${slotSize.height}">${body}</svg>`);

const scenery = (() => {
  const stars = Array.from({ length: 90 }, (_, i) =>
    `<circle cx="${(i * 397) % 1152}" cy="${(i * 211) % 300}" r="${0.6 + (i % 4) * 0.35}" fill="#fff" opacity="${0.35 + (i % 5) * 0.12}"/>`).join('');
  const glints = Array.from({ length: 46 }, (_, i) => {
    const y = 430 + i * 3.4;
    const width = 26 + (i * 37) % 90;
    return `<rect x="${1030 - width / 2 + Math.sin(i * 2.1) * 26}" y="${y}" width="${width}" height="1.6" rx=".8" fill="#ffe2ad" opacity="${0.5 - i * 0.008}"/>`;
  }).join('');
  return `<defs>
    <linearGradient id="sky" x2="0" y2="1"><stop offset="0" stop-color="#141a46"/><stop offset=".45" stop-color="#5a3f86"/>
      <stop offset=".66" stop-color="#e2837f"/></linearGradient>
    <linearGradient id="sea" x2="0" y2="1"><stop offset="0" stop-color="#8a5f92"/><stop offset=".5" stop-color="#2c3a72"/>
      <stop offset="1" stop-color="#121b40"/></linearGradient>
    <radialGradient id="halo"><stop offset="0" stop-color="#ffe9bd" stop-opacity=".85"/><stop offset="1" stop-color="#ffb58a" stop-opacity="0"/></radialGradient>
    <linearGradient id="far" x2="0" y2="1"><stop offset="0" stop-color="#6b4c8d"/><stop offset="1" stop-color="#b0708f"/></linearGradient>
    <linearGradient id="near" x2="0" y2="1"><stop offset="0" stop-color="#372a63"/><stop offset="1" stop-color="#5b3e77"/></linearGradient>
    </defs>
    <rect width="1152" height="672" fill="url(#sky)"/>${stars}
    <circle cx="1030" cy="190" r="190" fill="url(#halo)"/><circle cx="1030" cy="190" r="52" fill="#fff0cf"/>
    <path d="M0 330L110 220L190 290L300 170L420 310L560 230L700 320L820 250L960 340L1060 270L1152 330V430H0Z" fill="url(#far)"/>
    <path d="M0 380L70 300L170 390L260 330L380 410L620 380L860 412L980 350L1080 392L1152 340V432H0Z" fill="url(#near)"/>
    <rect y="428" width="1152" height="244" fill="url(#sea)"/>${glints}
    <path d="M0 610Q180 560 380 612T780 618T1152 588V672H0Z" fill="#171233"/>`;
})();

const panel = (edge: string) => `<defs><radialGradient id="panel" cy=".35" r=".8"><stop offset="0" stop-color="#46286f"/>
  <stop offset="1" stop-color="#170c33"/></radialGradient></defs><path d="${edge}" fill="url(#panel)"/>`;

function frame(edge: string) {
  const rosette = (x: number, y: number) => `<g transform="translate(${x} ${y})"><circle r="30" fill="#6d3216"/><circle r="26" fill="url(#gold)"/>
    ${[0, 45, 90, 135].map(turn => `<ellipse rx="22" ry="7" fill="#ffe6a3" opacity=".75" transform="rotate(${turn})"/>`).join('')}
    <circle r="9" fill="#d8315b"/><circle cx="-3" cy="-3" r="3" fill="#fff" opacity=".8"/></g>`;
  // Cut the inside away last, so no rail reaches past the inner edge.
  return `<defs>
    <linearGradient id="gold" x2=".3" y2="1"><stop offset="0" stop-color="#ffe9a8"/><stop offset=".45" stop-color="#d9912f"/><stop offset="1" stop-color="#7c3c14"/></linearGradient>
    <mask id="cut"><rect width="1152" height="672" fill="#fff"/><path d="${edge}" fill="#000"/></mask></defs>
    <g mask="url(#cut)">
      <path d="${edge}" fill="none" stroke="#3b1a10" stroke-width="86" stroke-linejoin="round"/>
      <path d="${edge}" fill="none" stroke="url(#gold)" stroke-width="78" stroke-linejoin="round"/>
      <path d="${edge}" fill="none" stroke="#6a1f3d" stroke-width="56" stroke-linejoin="round"/>
      <path d="${edge}" fill="none" stroke="#a5385a" stroke-width="46" stroke-linejoin="round"/>
      <path d="${edge}" fill="none" stroke="#ffe19a" stroke-width="5" stroke-dasharray="1 17" stroke-linecap="round" transform="translate(0 -14)"/>
      <path d="${edge}" fill="none" stroke="#5b2a12" stroke-width="22" stroke-linejoin="round"/>
      <path d="${edge}" fill="none" stroke="url(#gold)" stroke-width="16" stroke-linejoin="round"/>
      ${rosette(226, 182)}${rosette(926, 182)}${rosette(226, 556)}${rosette(926, 556)}
    </g>
    <g transform="translate(0 -11)"><path d="M536 62L576 12L616 62L576 76Z" fill="#6d3216"/><path d="M544 60L576 20L608 60L576 71Z" fill="url(#gold)"/>
    <path d="M556 56L576 32L596 56L576 64Z" fill="#37c6c0"/><path d="M556 56L576 32L576 50Z" fill="#c9fff5"/></g>`;
}

function lantern(x: number, y: number, scale: number) {
  return `<g transform="translate(${x} ${y}) scale(${scale})"><ellipse cx="0" cy="4" rx="74" ry="13" fill="#0a0820" opacity=".6"/>
    <path d="M-46 0H46L34-26H-34Z" fill="#5c5878"/><path d="M-18-26H18L14-112H-14Z" fill="#757095"/><path d="M-18-26H-4L-5-112H-14Z" fill="#9d98bd"/>
    <path d="M-44-112H44L36-128H-36Z" fill="#8d88ac"/><rect x="-30" y="-182" width="60" height="54" fill="#4b4768"/>
    <rect x="-23" y="-176" width="46" height="42" rx="4" fill="#ffd27a"/><circle cy="-154" r="15" fill="#fff6d6"/>
    <path d="M-2-182H2V-128H-2Z" fill="#4b4768"/><path d="M-62-178Q-30-196 0-232Q30-196 62-178L50-170H-50Z" fill="#6c678c"/>
    <path d="M-62-178Q-30-196 0-232L0-216Q-24-190-50-170Z" fill="#a19cc4"/><circle cy="-236" r="8" fill="#a19cc4"/></g>`;
}

function blossoms(x: number, y: number, seed: number) {
  return Array.from({ length: 26 }, (_, i) => {
    const angle = i * 2.4 + seed;
    const reach = Math.sqrt(i) * 17;
    const at = `${x + Math.cos(angle) * reach * 1.5} ${y - Math.abs(Math.sin(angle)) * reach * 0.8}`;
    return i % 3 === 0 ? `<ellipse transform="translate(${at}) rotate(${i * 40})" rx="19" ry="7" fill="${i % 2 ? '#1f6a5b' : '#2f8a6c'}"/>`
      : `<g transform="translate(${at})">${[0, 72, 144, 216, 288].map(turn =>
        `<ellipse cy="-6" rx="4.6" ry="7" fill="${i % 2 ? '#ff9dbd' : '#ffc4d6'}" transform="rotate(${turn})"/>`).join('')}<circle r="3" fill="#ffe08a"/></g>`;
  }).join('');
}

const raw = async (body: string) => new Uint8Array(await sharp(svg(body)).ensureAlpha().raw().toBuffer());

/** The reel mask as it is stored: one coverage value for each pixel of the picture. */
export async function slotMask(kind: SlotEdge) {
  const rgba = await raw(`<rect width="1152" height="672"/><path d="${edges[kind]}" fill="#fff"/>`);
  return rgba.filter((_, i) => i % 4 === 0);
}

/** A stored mask as it reads back from its gray PNG. */
export function readBack(mask: Uint8Array) {
  const rgba = new Uint8Array(mask.length * 4);
  for (const [i, value] of mask.entries()) rgba.set([value, value, value, 255], i * 4);
  return rgba;
}

/** Pictures that are not a reel mask, as PNG files. Each would read differently in the editor and the worker. */
export async function badMasks(size: { width: number; height: number }) {
  const count = size.width * size.height;
  const png = (pixel: number[], channels: 1 | 2 | 4) => sharp(Uint8Array.from({ length: count * channels },
    (_, i) => pixel[i % channels]!), { raw: { ...size, channels } }).png().toBuffer();
  const gray = await sharp(new Uint8Array(count).fill(255), { raw: { ...size, channels: 1 } }).toColourspace('b-w').png().toBuffer();
  // One gray level can be marked transparent in a chunk of its own, right after the 33-byte header.
  const chunk = Buffer.from([0, 0, 0, 2, ...Buffer.from('tRNS'), 0, 255, 0, 0, 0, 0]);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 10)), 10);
  return {
    'clear RGBA': await png([255, 255, 255, 0], 4), 'half-clear RGBA': await png([255, 255, 255, 128], 4),
    'gray with alpha': await png([255, 0], 2), 'gray with a transparent level': Buffer.concat([gray.subarray(0, 33), chunk, gray.subarray(33)]),
    color: await png([255, 200, 200, 255], 4),
  };
}

/** Full-size pictures for each layer of a slot screen, with nothing outside its own shape. */
export type SlotPictures = { background: Uint8Array; frame: Uint8Array; foreground: Uint8Array; mask: Uint8Array };

const front = lantern(104, 640, 1.35) + lantern(1052, 646, 1.35) + blossoms(236, 652, 0) + blossoms(930, 656, 1) + blossoms(30, 660, 2);

export async function slotPictures(kind: SlotEdge): Promise<SlotPictures> {
  const edge = edges[kind];
  const [background, rails, foreground, mask] = await Promise.all([raw(scenery + panel(edge)), raw(frame(edge)), raw(front), slotMask(kind)]);
  return { background, frame: rails, foreground, mask };
}

/** The scene for those pictures. Its foreground is one full-size prop with an empty glow and shadow. */
export function slotScene(grid: BuiltScene['grid']['opening'] = opening, size = slotSize): BuiltScene {
  const document = scene();
  const region = { x: 0, y: 0, ...size };
  const { hierarchy, layouts: { landscape: layout } } = document;
  const drop = new Set(['right', 'right-art', 'right-glow', 'right-shadow']);
  hierarchy.elements = hierarchy.elements.filter(element => !drop.has(element.id));
  hierarchy.roots = ['left', 'frame', 'reels', 'plate'];
  for (const id of drop) delete layout.placements[id];
  document.variants = document.variants.filter(variant => variant.assetId !== 'right');
  const names: Record<string, string> = { left: 'Foreground', frame: 'Frame', plate: 'Background' };
  for (const element of hierarchy.elements) element.name = names[element.id] ?? element.name;
  layout.size = size;
  layout.safeArea = region;
  for (const variant of document.variants) {
    variant.crop = { source: size, region, output: size };
    variant.pivot = { x: size.width / 2, y: size.height / 2 };
    layout.placements[variant.assetId]!.position = { ...variant.pivot };
  }
  document.grid = { ...document.grid, opening: grid, maskId: slotMaskId };
  return document;
}

/** Decoded pictures by ID, as the editor and the worker hold them. */
export function slotImages({ background, frame: rails, foreground, mask }: SlotPictures) {
  const clear = new Uint8Array(background.length);
  return new Map([['plate-1', background], ['frame-1', rails], ['left-1', foreground], ['left-glow-1', clear],
    ['left-shadow-1', clear], [slotMaskId, readBack(mask)]]);
}

/** The same screen with its panel apart. Leave out the frame and panel of a concept that could not be separated. */
export type LayerPictures = Omit<SlotPictures, 'frame'> & { frame?: Uint8Array; panel?: Uint8Array };

export async function layeredSlotPictures(kind: SlotEdge, separate = true): Promise<LayerPictures> {
  const edge = edges[kind];
  const [foreground, mask] = await Promise.all([raw(front), slotMask(kind)]);
  if (!separate) return { background: await raw(scenery + panel(edge) + frame(edge)), foreground, mask };
  // The panel reaches under the rails, as a split paints it.
  const under = panel(edge).replace('<path ', '<path stroke="url(#panel)" stroke-width="28" ');
  const [background, back, rails] = await Promise.all([raw(scenery), raw(under), raw(frame(edge))]);
  return { background, panel: back, frame: rails, foreground, mask };
}

/** The three-layer scene for those pictures, and the plan that concept review approves for it. */
export function layeredSlot({ frame: rails, panel: back }: LayerPictures, grid: BuiltScene['grid']['opening'] = opening, size = slotSize) {
  const document = layerScene({ frame: !!rails, panel: !!back });
  const region = { x: 0, y: 0, ...size };
  const { landscape: layout } = document.layouts;
  layout.size = size;
  layout.safeArea = region;
  for (const variant of document.variants) {
    variant.crop = { source: size, region, output: size };
    variant.pivot = { x: size.width / 2, y: size.height / 2 };
    layout.placements[variant.assetId]!.position = { ...variant.pivot };
  }
  document.grid.opening = grid;
  const plan: ApprovedBreakdown = { ...structuredClone(layerApproval), source: size, grid: { ...layerApproval.grid, opening: grid } };
  for (const element of plan.elements) if ('region' in element) element.region = region;
  return { document, plan };
}

export function layeredSlotImages({ background, mask, ...cutouts }: LayerPictures) {
  const images = new Map([['scenery-1', background], [layerMaskId, readBack(mask)]]);
  for (const [id, picture] of Object.entries(cutouts)) {
    images.set(id + '-1', picture);
    images.set(id + '-coverage', readBack(picture.filter((_, i) => i % 4 === 3)));
  }
  return images;
}
