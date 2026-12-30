import { lightEffectPixels, lightEffectSource } from '@slotbench/scene';
import { BufferImageSource, Container, defaultFilterVert, Filter, GlProgram, Graphics, Matrix, RenderTexture, Sprite, Texture, WebGLRenderer } from 'pixi.js';
import { contains, Region, type Dimensions, type Point } from '../contracts/index.ts';
import { coveragePicture, pixelAt, symbolImage, type Clip, type Matrix as SceneMatrix } from '../scene/index.ts';
import { layerPath, type View } from './views.ts';

export { conceptView, prepareSceneView, sceneView, type View } from './views.ts';

export type RenderOptions = {
  crop?: Region;
  /** Show the previous view left of this fraction of the visible width. */
  compare?: { before: View; split: number };
};

type Images = ReadonlyMap<string, Uint8Array>;
type Hit = { sprite: Sprite; id: string; pixels: Uint8Array; cell?: (point: Point) => boolean };
type Rasterize = (clip: Clip, size: Dimensions, images: Images) => Uint8Array;
type TextureLookup = (bytes: Uint8Array, size: Dimensions, smooth: boolean, lightSource?: Uint8Array | null) => Texture;

// How far to move a clipped reel's symbols, in picture pixels, so that a pixel center
// between two symbol pixels falls clearly on the one the worker picks. Graphics cards
// round corners, to 1/16 of a pixel at worst, so a smaller step could be lost.
const nudge = 1 / 16;

function pointInCell(m: SceneMatrix) {
  const det = m.a * m.d - m.b * m.c;
  if (!det || !Number.isFinite(det)) throw new RangeError('Invalid transform');
  return (point: Point, size: Dimensions, columnOnly: boolean) => {
    const dx = point.x - m.tx;
    const dy = point.y - m.ty;
    const u = (m.d * dx - m.c * dy) / det;
    if (u < 0 || u >= size.width) return false;
    if (columnOnly) return true;
    const v = (m.a * dy - m.b * dx) / det;
    return v >= 0 && v < size.height;
  };
}

function buildLayer(view: View, images: Images, texture: TextureLookup,
  symbols: Map<string, Uint8Array>, rasterize: Rasterize,
  renderNightShadows?: (group: Container, floor: Container | Texture, size: Dimensions) => Texture) {
  const layer = new Container();
  const targets: Hit[] = [];
  const smooth = Boolean(view.smooth);
  let reels: Container | undefined;
  let coverage: Uint8Array | undefined;
  let reelsHitAdded = false;
  let nightShadowGroup: Container | undefined;
  let nightFloorGroup: Container | undefined;
  const flushNightShadows = () => {
    if (!nightShadowGroup || !nightFloorGroup || !renderNightShadows) return;
    const single = nightFloorGroup.children[0];
    const floorArg = nightFloorGroup.children.length === 1 && single instanceof Sprite
      && single.position.x === 0 && single.position.y === 0
      && single.width === view.size.width && single.height === view.size.height
      ? single.texture
      : nightFloorGroup;
    const shadowSprite = layer.addChild(new Sprite({ texture: renderNightShadows(nightShadowGroup, floorArg, view.size) }));
    shadowSprite.blendMode = 'multiply';
    nightShadowGroup.destroy({ children: true });
    nightShadowGroup = undefined;
    nightFloorGroup.destroy({ children: true });
    nightFloorGroup = undefined;
  };
  for (const item of view.sprites) {
    const { elementId, imageId, size, transform: m, clip } = item;
    if (item.blend !== 'lighten' && !item.nightShadow) flushNightShadows();
    const cell = item.kind === 'reels';
    const inReels = cell || item.kind === 'symbolShadow';
    if (inReels && !reels) {
      const window = layer.addChild(new Container());
      if (clip) {
        // The worker's own coverage, one pixel for each picture pixel. Placed without a
        // fraction, every graphics card reads it back exactly, so no symbol can show outside.
        coverage = rasterize(clip, view.size, images);
        window.mask = layer.addChild(new Sprite(texture(coverage, view.size, false)));
      }
      // Hide the baked-in symbols only for the exact concept overlay.
      if (view.cover) {
        const { x, y, width, height } = view.cover;
        window.addChild(new Graphics().rect(x, y, width, height).fill(0x221736));
      }
      reels = window.addChild(new Container({ label: view.reelName ?? elementId }));
    }
    const isProvisional = cell && !item.stored;
    if (isProvisional && !symbols.has(imageId)) symbols.set(imageId, symbolImage(imageId).rgba);
    const pixels = item.kind === 'lightEffect' ? lightEffectPixels(item, images) : (isProvisional ? symbols : images).get(imageId);
    if (!pixels || pixels.length !== size.width * size.height * 4) {
      throw new RangeError('Missing or incorrectly sized RGBA image ' + imageId);
    }
    const sourceId = item.kind === 'lightEffect' ? lightEffectSource(item) : undefined;
    const source = sourceId === undefined ? (item.imageId === ':light:spot' ? null : undefined) : images.get(sourceId);
    const parent = item.nightShadow && renderNightShadows
      ? (nightShadowGroup ??= new Container())
      : item.blend === 'lighten' && nightShadowGroup && renderNightShadows
        ? (nightFloorGroup ??= new Container())
        : inReels ? reels! : layer;
    const tex = texture(pixels, size, smooth, source);
    const sprite = parent.addChild(new Sprite({ texture: tex, label: inReels ? imageId : elementId }));
    const matrix = new Matrix(m.a, m.b, m.c, m.d, m.tx, m.ty);
    if (!smooth && cell && clip) {
      const x = -nudge / Math.hypot(m.a, m.b);
      const y = -nudge / Math.hypot(m.c, m.d);
      matrix.translate(m.a * x + m.c * y, m.b * x + m.d * y);
    }
    sprite.setFromMatrix(matrix);
    sprite.alpha = item.opacity;
    sprite.tint = item.tint;
    if (item.kind === 'lightEffect') {
      if (item.blend && item.blend !== 'lighten') sprite.blendMode = item.blend;
      if (item.holes?.length) {
        const mask = new Graphics()
          .rect(0, 0, view.size.width, view.size.height)
          .fill(0xffffff);
        for (const h of item.holes) mask.rect(h.x, h.y, h.width, h.height).cut();
        sprite.mask = parent.addChild(mask);
      } else if (item.bounds) {
        const { x, y, width: cw, height: ch } = item.bounds;
        sprite.mask = parent.addChild(
          new Graphics()
            .rect(x, y, cw, ch)
            .fill(0xffffff),
        );
      }
      continue;
    }
    if (item.kind === 'symbolShadow') continue;
    if (!cell) {
      if (clip) sprite.mask = layer.addChild(new Sprite(texture(rasterize(clip, view.size, images), view.size, false)));
      targets.push({ sprite, id: elementId, pixels });
      continue;
    }
    const shown = coverage;
    if (smooth && view.cells) {
      if (reelsHitAdded) continue;
      reelsHitAdded = true;
      const cellTests = (shown ? view.cells.filter(c => c.row === 0) : view.cells)
        .map(c => ({ size: c.size, test: pointInCell(c.transform) }));
      targets.push({ sprite, id: elementId, pixels, cell(point) {
        if (shown && !shown[(Math.floor(point.y) * view.size.width + Math.floor(point.x)) * 4]) return false;
        return cellTests.some(({ size: s, test }) => test(point, s, Boolean(shown)));
      } });
      continue;
    }
    // A reel owns its full cell, as far as its mask shows it.
    const locate = pixelAt(m);
    targets.push({ sprite, id: elementId, pixels, cell(point) {
      const { u, v } = locate(point);
      return u >= 0 && v >= 0 && u < size.width && v < size.height
        && (!shown || !!shown[(Math.floor(point.y) * view.size.width + Math.floor(point.x)) * 4]);
    } });
  }
  flushNightShadows();

  function hitTest(point: Point) {
    for (let i = targets.length - 1; i >= 0; i--) {
      const { sprite, id, pixels, cell } = targets[i]!;
      if (!sprite.alpha) continue;
      if (cell) {
        if (cell(layer.toLocal(point))) return layerPath(view, id);
        continue;
      }
      const { x, y } = sprite.toLocal(point);
      const { width, height } = sprite.texture;
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      // Transparent artwork lets lower layers through.
      if (pixels[4 * (Math.floor(y) * width + Math.floor(x)) + 3]) return layerPath(view, id);
    }
    return [];
  }
  return { layer, reels, hitTest };
}

// Pixi loses the WebGL context on destroy. Keep the reservation across module reloads.
const claimed = Symbol.for('scenaria.sceneRenderer.canvas');

/** Each initialization requires a fresh canvas, even after failure or destruction. */
export async function createSceneRenderer(canvas: HTMLCanvasElement) {
  if (claimed in canvas) throw new Error('Scene renderer requires a fresh canvas for each initialization');
  Object.defineProperty(canvas, claimed, { value: true });
  const renderer = new WebGLRenderer();
  await renderer.init({ canvas, backgroundAlpha: 0, antialias: false, resolution: 1 });
  const symbols = new Map<string, Uint8Array>();
  const nearestTextures = new Map<Uint8Array, Texture>();
  const smoothTextures = new Map<Uint8Array, Texture>();
  const textureSources = new WeakMap<Uint8Array, Uint8Array | null>();
  // A spin reuses its coverage, because only the symbols move.
  let rasters = new Map<string, { mask: Uint8Array | undefined; coverage: Uint8Array }>();
  let stage = new Container();
  let shadowTarget: RenderTexture | undefined;
  let floorTarget: RenderTexture | undefined;
  const clampedTargets: RenderTexture[] = [];
  let clampedIndex = 0;
  let floorFilter: Filter | undefined;
  let destroyed = false;

  function renderNightShadows(group: Container, floor: Container | Texture, size: Dimensions) {
    if (!shadowTarget || shadowTarget.width !== size.width || shadowTarget.height !== size.height) {
      shadowTarget?.destroy(true);
      shadowTarget = RenderTexture.create({ width: size.width, height: size.height, resolution: 1 });
    }
    let floorTex: Texture;
    if (floor instanceof Texture) {
      floorTex = floor;
    } else {
      if (!floorTarget || floorTarget.width !== size.width || floorTarget.height !== size.height) {
        floorTarget?.destroy(true);
        floorTarget = RenderTexture.create({ width: size.width, height: size.height, resolution: 1 });
      }
      renderer.render({ container: floor, target: floorTarget, clear: true, clearColor: 0xffffff });
      floorTex = floorTarget;
    }
    let clampedTarget = clampedTargets[clampedIndex];
    if (!clampedTarget || clampedTarget.width !== size.width || clampedTarget.height !== size.height) {
      clampedTarget?.destroy(true);
      clampedTarget = RenderTexture.create({ width: size.width, height: size.height, resolution: 1 });
      clampedTargets[clampedIndex] = clampedTarget;
    }
    clampedIndex++;
    renderer.render({ container: group, target: shadowTarget, clear: true, clearColor: 0xffffff });
    if (!floorFilter) {
      floorFilter = new Filter({
        glProgram: GlProgram.from({
          vertex: defaultFilterVert,
          fragment: `
            in vec2 vTextureCoord;
            out vec4 finalColor;
            uniform sampler2D uTexture;
            uniform sampler2D uFloor;
            uniform highp vec4 uInputSize;
            uniform highp vec4 uOutputFrame;
            void main(void) {
              vec4 shadow = texture(uTexture, vTextureCoord);
              highp vec2 uv = (vTextureCoord * uInputSize.xy) / uOutputFrame.zw;
              vec4 floorCol = texture(uFloor, uv);
              finalColor = vec4(max(shadow.rgb, floorCol.rgb), 1.0);
            }
          `,
          preferredVertexPrecision: 'highp',
          preferredFragmentPrecision: 'highp',
        }),
        resources: { uFloor: floorTex.source },
      });
    } else {
      floorFilter.resources.uFloor = floorTex.source;
    }
    const clampedContainer = new Container();
    clampedContainer.addChild(new Sprite({ texture: shadowTarget }));
    clampedContainer.filters = [floorFilter];
    renderer.render({ container: clampedContainer, target: clampedTarget, clear: true });
    floorFilter.resources.uFloor = Texture.EMPTY.source;
    clampedContainer.destroy({ children: true });
    return clampedTarget;
  }

  function render(view: View, images: Images, options: RenderOptions = {}) {
    if (destroyed) throw new Error('Scene renderer has been destroyed');
    const { compare } = options;
    const crop = Region.parse(options.crop ?? { x: 0, y: 0, ...view.size });
    if (!contains(view.size, crop) || (compare && !contains(compare.before.size, crop))) {
      throw new RangeError('Crop exceeds view');
    }
    if (compare && !(compare.split >= 0 && compare.split <= 1)) throw new RangeError('Invalid split');
    const usedNearest = new Set<Uint8Array>();
    const usedSmooth = new Set<Uint8Array>();
    const texture: TextureLookup = (bytes, size, smooth, lightSource) => {
      if (lightSource !== undefined) textureSources.set(bytes, lightSource);
      const cache = smooth ? smoothTextures : nearestTextures;
      const used = smooth ? usedSmooth : usedNearest;
      used.add(bytes);
      const cached = cache.get(bytes);
      if (cached) {
        if (cached.width !== size.width || cached.height !== size.height) throw new RangeError('Image dimensions changed');
        return cached;
      }
      const source = smooth
        ? new BufferImageSource({ ...size, resource: bytes, format: 'rgba8unorm', scaleMode: 'linear', autoGenerateMipmaps: true })
        : new BufferImageSource({ ...size, resource: bytes, format: 'rgba8unorm', scaleMode: 'nearest' });
      const result = new Texture({ source });
      cache.set(bytes, result);
      return result;
    };

    const kept: typeof rasters = new Map();
    const rasterize: Rasterize = (clip, size, images) => {
      const key = JSON.stringify([clip, size]);
      const mask = clip.imageId === undefined ? undefined : images.get(clip.imageId);
      let raster = kept.get(key) ?? rasters.get(key);
      if (!raster || raster.mask !== mask) {
        raster = { mask, coverage: coveragePicture(clip, size, images) };
      }
      kept.set(key, raster);
      return raster.coverage;
    };
    clampedIndex = 0;
    const current = buildLayer(view, images, texture, symbols, rasterize, renderNightShadows);
    const previous = compare && buildLayer(compare.before, images, texture, symbols, rasterize, renderNightShadows);
    rasters = kept;
    stage.destroy({ children: true });
    stage = new Container();
    const split = Math.round((compare?.split ?? 0) * crop.width);
    function attach(layer: Container, x: number, width: number) {
      stage.addChild(layer);
      layer.position.set(-crop.x, -crop.y);
      if (!width) layer.visible = false;
      else if (width < crop.width) {
        layer.mask = stage.addChild(new Graphics().rect(x, 0, width, crop.height).fill(0xffffff));
      }
    }
    if (previous) attach(previous.layer, 0, split);
    attach(current.layer, split, crop.width - split);
    if (canvas.width !== crop.width || canvas.height !== crop.height) renderer.resize(crop.width, crop.height);
    renderer.render(stage);
    const loaded = new Set(images.values());
    for (const [cache, used] of [[nearestTextures, usedNearest], [smoothTextures, usedSmooth]] as const) {
      for (const [bytes, cached] of cache) {
        const source = textureSources.get(bytes);
        if (used.has(bytes) || source === null || (source && loaded.has(source))) continue;
        cached.destroy(true);
        cache.delete(bytes);
      }
    }
    return {
      reels: current.reels,
      hitTest(this: void, point: Point) {
        if (point.x < 0 || point.y < 0 || point.x >= crop.width || point.y >= crop.height) return [];
        // Invert the same pixel centre used by the rasterizer, even at integer pointer coordinates.
        const centre = { x: Math.floor(point.x) + 0.5, y: Math.floor(point.y) + 0.5 };
        return (previous && centre.x < split ? previous : current).hitTest(centre);
      },
    };
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    floorFilter?.destroy();
    floorFilter = undefined;
    stage.destroy({ children: true });
    shadowTarget?.destroy(true);
    shadowTarget = undefined;
    floorTarget?.destroy(true);
    floorTarget = undefined;
    for (const target of clampedTargets) target.destroy(true);
    clampedTargets.length = 0;
    for (const texture of nearestTextures.values()) texture.destroy(true);
    for (const texture of smoothTextures.values()) texture.destroy(true);
    nearestTextures.clear();
    smoothTextures.clear();
    renderer.destroy();
  }
  return { render, destroy };
}
