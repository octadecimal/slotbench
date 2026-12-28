import { mkdir, writeFile } from 'node:fs/promises';
import { format } from 'prettier';
import sharp from 'sharp';
import { composite, drawScene } from '../../../../libs/scenaria/scene/index.ts';
import { lightCases, lightFixturePose } from './cases.ts';
import { syntheticLightImages, syntheticScene } from './synthetic.ts';

const root = new URL('../../../../libs/shared/scene/fixtures/', import.meta.url);
const refs = new URL('scene-light/', root);
const fixture = syntheticScene();
await mkdir(refs, { recursive: true });
await writeFile(new URL('scene-light.json', root), await format(JSON.stringify(fixture), { parser: 'json' }));
const images = syntheticLightImages(fixture);
for (const pose of lightCases) {
  const { scene, size, options } = lightFixturePose(fixture, pose);
  const { sprites, smooth } = drawScene(scene, 0, options);
  const rgba = composite(size, sprites, images, smooth);
  const bytes = await sharp(rgba, { raw: { ...size, channels: 4 } }).png().toBuffer();
  await writeFile(new URL(pose.name + '.png', refs), bytes);
}
