import { syntheticImages } from '../../../../libs/scenaria/testing/images.ts';

export function lanternImages() {
  const images = syntheticImages();
  const blue = images.get('left-1')!.slice();
  for (let i = 0; i < blue.length; i += 4) {
    if (blue[i] === 255) {
      blue[i] = 85;
      blue[i + 2] = 255;
    }
  }
  images.set('left-2', blue);
  return images;
}
