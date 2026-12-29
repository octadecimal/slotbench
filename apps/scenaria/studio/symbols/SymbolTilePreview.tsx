import { useEffect, useRef } from 'react';
import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { sceneView } from '../../../../libs/scenaria/renderer/index.ts';
import { composite } from '../../../../libs/scenaria/scene/index.ts';

/**
 * Renders a lightweight 2D reel-cropped preview of a scene (with optional
 * candidate symbols applied) from decoded RGBA artwork buffers.
 */
export function SymbolTilePreview({
  scene,
  artwork,
  width = 280,
  height = 165,
  className = 'art',
}: {
  scene: BuiltScene;
  artwork: (s: BuiltScene) => ReadonlyMap<string, Uint8Array>;
  width?: number;
  height?: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const images = artwork(scene);
    const view = sceneView(scene, undefined, 0);
    const opening = scene.grid.opening;
    const padX = Math.max(24, Math.round(opening.width * 0.08));
    const padY = Math.max(24, Math.round(opening.height * 0.08));
    const crop = {
      x: Math.max(0, opening.x - padX),
      y: Math.max(0, opening.y - padY),
      width: Math.min(scene.layouts.landscape.size.width, opening.width + padX * 2),
      height: Math.min(scene.layouts.landscape.size.height, opening.height + padY * 2),
    };

    try {
      const rgba = composite(view.size, view.sprites, images);
      const offscreen = document.createElement('canvas');
      offscreen.width = view.size.width;
      offscreen.height = view.size.height;
      const offCtx = offscreen.getContext('2d');
      if (!offCtx) return;
      const imgData = offCtx.createImageData(view.size.width, view.size.height);
      imgData.data.set(rgba);
      offCtx.putImageData(imgData, 0, 0);

      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(offscreen, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    } catch {
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#1d1a19';
      ctx.fillRect(0, 0, width, height);
    }
  }, [scene, artwork, width, height]);

  return <canvas ref={ref} width={width} height={height} className={className} aria-hidden="true" />;
}
