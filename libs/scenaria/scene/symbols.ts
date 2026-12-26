export const symbolSize = Object.freeze({ width: 32, height: 32 });
export const provisionalSymbols: readonly string[] = Object.freeze(['sun', 'moon', 'star']);

// Shared provisional artwork in straight RGBA. A fresh buffer keeps a
// renderer's texture upload or edits from mutating another render.
export function symbolImage(id: string) {
  const { width, height } = symbolSize;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - width / 2;
      const dy = y + 0.5 - height / 2;
      const radius = Math.hypot(dx, dy);
      const angle = Math.atan2(dx, -dy);
      const offset = (y * width + x) * 4;
      switch (id) {
        case 'sun':
          if (radius <= 10 + 3 * Math.cos(8 * angle)) rgba.set([255, 172, 60, 255], offset);
          break;
        case 'moon':
          if (radius <= 12 && Math.hypot(dx - 6, dy + 4) > 10) rgba.set([165, 203, 255, 255], offset);
          break;
        case 'star':
          if (radius <= 9 + 4 * Math.cos(5 * angle)) rgba.set([255, 239, 157, 255], offset);
          break;
        default: throw new RangeError('Unknown provisional symbol ' + id);
      }
    }
  }
  return { width, height, rgba };
}
