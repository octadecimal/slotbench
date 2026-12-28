import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import sharp from 'sharp';
import { z } from 'zod';
import { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';

const fixturePath = (name: string) => fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/' + name));

export async function bundleRenderer() {
  const result = await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      lib: { entry: '../../libs/scenaria/renderer/index.ts', name: 'SceneRenderer', formats: ['iife'] },
    },
  });
  const built = Array.isArray(result) ? result[0] : result;
  if (!built || !('output' in built)) throw new Error('Expected a renderer bundle');
  return built.output[0].code;
}

export async function loadWholeGameFixture() {
  const doc = BuiltScene.parse(JSON.parse(readFileSync(fixturePath('whole-game.json'), 'utf8')));
  const files = z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(fixturePath('whole-game-images.json'), 'utf8')));
  const images: Record<string, number[]> = {};
  const rawImages = new Map<string, Uint8Array>();
  for (const [id, file] of Object.entries(files)) {
    const { data } = await sharp(fixturePath(file)).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    rawImages.set(id, bytes);
    images[id] = Array.from(bytes);
  }
  return { doc, images, rawImages };
}
