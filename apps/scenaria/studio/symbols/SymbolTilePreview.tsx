import { useEffect, useRef, useState } from 'react';
import type { BuiltScene, VariantRef } from '../../../../libs/scenaria/contracts/index.ts';
import { sceneView } from '../../../../libs/scenaria/renderer/index.ts';
import { composite } from '../../../../libs/scenaria/scene/index.ts';

/**
 * Renders a lightweight 2D reel-cropped preview of a scene (with optional
 * candidate symbols applied) from decoded RGBA artwork buffers.
 */
export function SymbolTilePreview({
  scene,
  artwork,
  preload,
  width = 560,
  height = 330,
  emptySlots = false,
  className = 'art',
}: {
  scene: BuiltScene;
  artwork: (s: BuiltScene) => ReadonlyMap<string, Uint8Array>;
  preload?: (variant: VariantRef) => Promise<void>;
  width?: number;
  height?: number;
  emptySlots?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const images = artwork(scene);
    const view = sceneView(scene, undefined, 0);
    const missing = view.sprites.some(sprite => sprite.stored && !images.has(sprite.imageId));
    if (missing && preload) {
      void Promise.all(scene.variants.map(v => preload(v))).then(() => {
        if (cancelled) return;
        const after = artwork(scene);
        if (after.size > images.size || !view.sprites.some(sprite => sprite.stored && !after.has(sprite.imageId))) {
          setTick(t => t + 1);
        }
      }, () => {});
    }
    const opening = scene.grid.opening;
    const sceneSize = scene.layouts.landscape.size;
    const targetRatio = width / height;
    const baseW = Math.min(sceneSize.width, Math.round(opening.width * 1.16));
    const cropH = Math.min(sceneSize.height, Math.round(baseW / targetRatio));
    const cropW = Math.min(sceneSize.width, Math.round(cropH * targetRatio));
    const cx = opening.x + opening.width / 2;
    const cy = opening.y + opening.height / 2;
    const crop = {
      x: Math.max(0, Math.min(sceneSize.width - cropW, Math.round(cx - cropW / 2))),
      y: Math.max(0, Math.min(sceneSize.height - cropH, Math.round(cy - cropH / 2))),
      width: cropW,
      height: cropH,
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

      if (emptySlots) {
        offCtx.fillStyle = '#26182c';
        offCtx.fillRect(opening.x, opening.y, opening.width, opening.height);
        const cols = scene.grid.columns;
        const rows = scene.grid.rows;
        const cellW = opening.width / cols;
        const cellH = opening.height / rows;
        const padX = Math.max(6, Math.round(cellW * 0.14));
        const padY = Math.max(6, Math.round(cellH * 0.14));
        offCtx.save();
        offCtx.strokeStyle = 'rgba(255, 224, 178, 0.28)';
        offCtx.lineWidth = 2;
        offCtx.setLineDash([6, 5]);
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            offCtx.strokeRect(
              opening.x + c * cellW + padX,
              opening.y + r * cellH + padY,
              cellW - padX * 2,
              cellH - padY * 2,
            );
          }
        }
        offCtx.restore();
      }

      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(offscreen, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    } catch {
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#1d1a19';
      ctx.fillRect(0, 0, width, height);
    }
    return () => { cancelled = true; };
  }, [scene, artwork, preload, width, height, emptySlots, tick]);

  return <canvas ref={ref} width={width} height={height} className={className} aria-hidden="true" />;
}
