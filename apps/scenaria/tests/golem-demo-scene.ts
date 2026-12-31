import { randomBytes } from 'node:crypto';
import { BuiltScene, type Element, type Placement, type VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import { LAYOUT_STANDARD } from '../../../libs/scenaria/scene/index.ts';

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

const place = (x: number, y: number, scale = 1): Placement => ({
  position: { x, y },
  scaleX: scale,
  scaleY: scale,
  rotation: 0,
  visible: true,
  opacity: 1,
});

export function buildGolemDemoScene(options: {
  projectId: string;
  sceneId: string;
  includePortrait: boolean;
  bgW?: number;
  bgH?: number;
  golemW?: number;
  golemH?: number;
  frameW?: number;
  frameH?: number;
}): BuiltScene {
  const {
    projectId,
    sceneId,
    includePortrait,
    bgW = LAYOUT_STANDARD.painting,
    bgH = LAYOUT_STANDARD.painting,
    golemW = 464,
    golemH = 612,
    frameW = 1100,
    frameH = 740,
  } = options;

  const bgVar = makeVariant('bg-1', 'bg', bgW, bgH, { x: bgW / 2, y: bgH / 2 });
  const golemVar = makeVariant('golem-1', 'golem', golemW, golemH, { x: golemW / 2, y: golemH });
  const frameVar = makeVariant('frame-1', 'frame', frameW, frameH, { x: frameW / 2, y: frameH / 2 });
  const drumVar = makeVariant('drum-1', 'drum', 928, 312, { x: 464, y: 312 });
  const backingVar = makeVariant('backing-1', 'backing', 1040, 660, { x: 520, y: 330 });
  const variants: VariantRef[] = [bgVar, golemVar, frameVar, drumVar, backingVar];

  const landView = LAYOUT_STANDARD.landscape.view;
  const portView = LAYOUT_STANDARD.portrait.view;
  const bgScaleLand = bgW >= landView.width ? 1 : landView.width / bgW;
  const bgScalePort = bgH >= portView.height ? 1 : portView.height / bgH;

  const aperture = { width: 1040, height: 660 };
  const landBoardX = 1015;
  const landBoardY = 855;
  const boardScaleLand = 1.23;
  const boardScalePort = 1.11;
  const openingX = Math.round(landBoardX - aperture.width / 2);
  const openingY = Math.round(landBoardY - aperture.height / 2);
  const reelsLocalX = -landBoardX;
  const reelsLocalY = -landBoardY;

  const roots = ['golem', 'drum', 'board', 'background'];

  const elements: Element[] = [
    { id: 'background', name: 'Background', kind: 'background', assetId: 'bg', variantId: 'bg-1' },
    { id: 'board', name: 'Board', kind: 'group', children: ['frame', 'reels', 'backing'] },
    { id: 'frame', name: 'Frame', kind: 'frame', assetId: 'frame', variantId: 'frame-1' },
    { id: 'reels', name: 'Runtime reels', kind: 'reels' },
    { id: 'backing', name: 'Reel backing', kind: 'prop', assetId: 'backing', variantId: 'backing-1', children: ['backing-art'] },
    { id: 'backing-art', name: 'Backing art', kind: 'artwork' },
    { id: 'drum', name: 'Stone drum', kind: 'prop', assetId: 'drum', variantId: 'drum-1', children: ['drum-art'] },
    { id: 'drum-art', name: 'Drum art', kind: 'artwork' },
    { id: 'golem', name: 'Stone golem', kind: 'prop', assetId: 'golem', variantId: 'golem-1', children: ['golem-art'] },
    { id: 'golem-art', name: 'Golem art', kind: 'artwork' },
  ];

  const landPlacements: Record<string, Placement> = {
    background: place(landView.width / 2, landView.height / 2, bgScaleLand),
    board: place(landBoardX, landBoardY, boardScaleLand),
    frame: place(0, 0, 1),
    reels: place(reelsLocalX, reelsLocalY, 1),
    backing: place(0, 0, 1),
    'backing-art': place(0, 0, 1),
    drum: place(landBoardX, 399, 0.95),
    'drum-art': place(0, 0, 1),
    golem: place(170, 1280, 0.68),
    'golem-art': place(0, 0, 1),
  };

  const portPlacements: Record<string, Placement> = {
    background: place(portView.width / 2, portView.height / 2, bgScalePort),
    board: place(portView.width / 2, 1090, boardScalePort),
    frame: place(0, 0, 1),
    reels: place(reelsLocalX, reelsLocalY, 1),
    backing: place(0, 0, 1),
    'backing-art': place(0, 0, 1),
    drum: place(portView.width / 2, 679, 0.85),
    'drum-art': place(0, 0, 1),
    golem: place(portView.width / 2, 1885, 0.55),
    'golem-art': place(0, 0, 1),
  };

  return BuiltScene.parse({
    projectId,
    sceneId,
    state: 'built',
    schemaVersion: 1,
    revisionId: 'rev-' + randomBytes(4).toString('hex'),
    hierarchy: { roots, elements },
    layouts: {
      landscape: {
        size: { ...landView },
        safeArea: { x: 0, y: 0, ...landView },
        placements: landPlacements,
      },
      ...(includePortrait && {
        portrait: {
          size: { ...portView },
          safeArea: { x: 0, y: 0, ...portView },
          placements: portPlacements,
        },
      }),
    },
    grid: {
      columns: 5,
      rows: 3,
      opening: { x: openingX, y: openingY, width: aperture.width, height: aperture.height },
      symbols: [
        'sun', 'star', 'moon', 'sun', 'star',
        'moon', 'sun', 'star', 'moon', 'sun',
        'star', 'moon', 'sun', 'star', 'moon',
      ],
    },
    variants,
  });
}
