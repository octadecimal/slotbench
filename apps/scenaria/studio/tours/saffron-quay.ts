import type { Element } from '../../../../libs/scenaria/contracts/index.ts';
import { scene } from '../../../../libs/scenaria/testing/scenes.ts';

type Prop = Extract<Element, { kind: 'prop' }>;

/** Saffron Quay, a complete scene of drawn, synthetic art. saffron-quay.png holds its pictures. */
export function harborScene() {
  const document = scene();
  const { elements, roots } = document.hierarchy;
  const layout = document.layouts.landscape;
  const { placements } = layout;
  const source = { width: 1600, height: 900 };
  layout.size = source;
  layout.safeArea = { x: 0, y: 0, ...source };
  document.grid.opening = { x: 374, y: 174, width: 852, height: 512 };
  const lantern = elements.find((element): element is Prop => element.id === 'left' && element.kind === 'prop')!;
  const original = document.variants.find(variant => variant.id === 'left-1')!;
  const props = [
    { id: 'urn', name: 'Stone urn' },
    { id: 'sign', name: 'Title sign' },
  ];
  for (const { id, name } of props) {
    const children = lantern.children.map(child => child.replace('left', id));
    elements.push({ ...lantern, id, name, children, variantId: id + '-1', assetId: id });
    for (const [index, child] of lantern.children.entries()) {
      const sprite = elements.find(element => element.id === child)!;
      elements.push({ ...sprite, id: children[index]! });
      placements[children[index]!] = { ...placements[child]! };
    }
    placements[id] = { ...placements.left! };
    document.variants.push({
      ...original, id: id + '-1', assetId: id,
      maskId: id + '-cutout', effects: { shadow: id + '-shadow-1', glow: id + '-glow-1' },
    });
  }
  roots.splice(0, roots.length, 'sign', 'left', 'right', 'urn', 'frame', 'reels', 'plate');
  elements.find(element => element.id === 'frame')!.name = 'Brass frame';
  elements.find(element => element.id === 'reels')!.name = 'Reels';
  elements.find(element => element.id === 'plate')!.name = 'Harbor dusk';
  const bounds = {
    sign: [584, 40, 432, 112], left: [78, 130, 234, 430], right: [1288, 130, 234, 430],
    urn: [1296, 640, 218, 220], frame: [350, 150, 900, 560], plate: [2, 2, 1596, 896],
  } as const;
  for (const [id, [x, y, width, height]] of Object.entries(bounds)) {
    const variant = document.variants.find(item => item.assetId === id)!;
    const pivot = { x: width / 2, y: height / 2 };
    variant.pivot = pivot;
    variant.crop = { source, region: { x, y, width, height }, output: { width, height } };
    placements[id] = { ...placements[id]!, position: { x: x + pivot.x, y: y + pivot.y } };
  }
  return document;
}
