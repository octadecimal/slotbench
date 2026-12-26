import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import sharp from 'sharp';
import type { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { assessFrame, type assessPlate, type Image } from '../../../libs/scenaria/assessment/index.ts';
import {
  BuiltScene, type ApprovedBreakdown, type CropTransform, type Dimensions, type Element, type OperationResult,
  type Placement, type Region, type VariantRef,
} from '../../../libs/scenaria/contracts/index.ts';
import { composite, drawScene, propPivot } from '../../../libs/scenaria/scene/index.ts';
import type { Job } from '../../../libs/scenaria/queue/index.ts';

type Store = ReturnType<typeof artworkStore>;
export type Subject = Extract<ApprovedBreakdown['elements'][number], { region: Region }>;
export type Issue = { elementId: string; region: Region; text: string };

export function layerSeed(job: Job, elementId: string) {
  return createHash('sha256').update(JSON.stringify([job.id, elementId, job.stepRetries])).digest().readUInt32BE();
}

export function subjects(plan: ApprovedBreakdown) {
  const order = { background: 0, frame: 1, prop: 2, foreground: 3 };
  return plan.elements.filter((e): e is Subject => 'region' in e)
    .sort((a, b) => order[a.kind] - order[b.kind]);
}

export async function readImage(store: Store, project: string, id: string): Promise<Image> {
  const { width, height, bytes } = await store.read(project, id);
  const rgba = await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  return { dimensions: { width, height }, rgba };
}

/** The assembled scene. `offset` moves the reels down by that many cells. */
export async function renderBuild(store: Store, scene: BuiltScene, offset = 0): Promise<Image> {
  const { sprites } = drawScene(scene, offset);
  const dimensions = scene.layouts.landscape.size;
  const images = new Map<string, Image['rgba']>();
  for (const { kind, imageId, clip } of sprites) {
    // Symbols are built in. Their reel mask is a saved picture.
    const id = kind === 'reels' ? clip?.imageId : imageId;
    if (id && !images.has(id)) images.set(id, (await readImage(store, scene.projectId, id)).rgba);
  }
  return { dimensions, rgba: composite(dimensions, sprites, images) };
}

function overlaps(a: Region, b: Region) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function plateWarnings(layer: NonNullable<OperationResult['layer']>, findings: ReturnType<typeof assessPlate>) {
  const warnings = findings.filter(f => f.category === 'smooth-patch').map(({ region }) => ({
    region, text: 'Check this unusually smooth rectangle in the background. Compare with the surrounding scenery or Retry element.',
  }));
  // A texture repair can erase the seam that would otherwise prompt
  // inspection. Use only indices into the verified operation's regions.
  const local = layer.processing === 'plate-v8';
  if ((layer.processing === 'plate-v4' || local) && layer.operation.kind === 'inpaint') {
    const repaired = layer.settings?.repairedRegions;
    const uncertain = local ? layer.settings?.uncertainRegions : undefined;
    for (const [i, region] of layer.operation.regions.entries()) {
      if (i === 0 && local && layer.settings?.preservedInterior === null) {
        warnings.push({ region, text: 'Check the scenery here. The entire reel opening was filled to avoid keeping frame details or painted symbols.' });
      } else if (Array.isArray(uncertain) && uncertain.includes(i)) {
        warnings.push({ region, text: 'Check the background texture and color here. Local fill may differ from the surrounding scenery.' });
      } else if (Array.isArray(repaired) && repaired.includes(i)) {
        warnings.push({ region, text: 'Check the repaired background texture for seams or repeated details.' });
      }
    }
  }
  return warnings;
}

export function inspectFrame(input: Parameters<typeof assessFrame>[0] & { frame: OperationResult }) {
  const { pivot, findings } = assessFrame(input);
  if (!pivot || findings.some(f => f.category !== 'rail-gap')) return;
  const { opening } = input.grid;
  const warnings = findings.map<Omit<Issue, 'elementId'>>(({ region }) => {
    const side = region.y < opening.y ? 'top' : region.y >= opening.y + opening.height ? 'bottom'
      : region.x < opening.x ? 'left' : 'right';
    return { region, text: 'The ' + side + ' frame rail may be missing. Compare with the concept or retry using Regenerate frame.' };
  });
  if (input.frame.workflow.id === 'flux-artwork') {
    const { region } = input.crop;
    const { x, y, width, height } = opening;
    const horizontalDepth = Math.max(1, Math.ceil(height * .04));
    const verticalDepth = Math.max(1, Math.ceil(width * .04));
    const top = Math.min(horizontalDepth, y - region.y);
    const bottom = Math.min(horizontalDepth, region.y + region.height - (y + height));
    const left = Math.min(verticalDepth, x - region.x);
    const right = Math.min(verticalDepth, region.x + region.width - (x + width));
    const rails = [
      { side: 'top', band: { x, y: y - top, width, height: top }, horizontal: true },
      { side: 'bottom', band: { x, y: y + height, width, height: bottom }, horizontal: true },
      { side: 'left', band: { x: x - left, y, width: left, height }, horizontal: false },
      { side: 'right', band: { x: x + width, y, width: right, height }, horizontal: false },
    ];
    for (const { side, band, horizontal } of rails) {
      const length = horizontal ? band.width : band.height;
      const depth = horizontal ? band.height : band.width;
      let gap = 0;
      for (let along = 0; along < length; along++) {
        let covered = false;
        for (let across = 0; across < depth; across++) {
          const x = band.x - region.x + (horizontal ? along : across);
          const y = band.y - region.y + (horizontal ? across : along);
          if (input.frame.rgba[(y * region.width + x) * 4 + 3]! >= 128) {
            covered = true;
            break;
          }
        }
        gap = covered ? 0 : gap + 1;
        if (gap < Math.min(length, Math.max(3, Math.ceil(length * .1)))) continue;
        warnings.push({ region: depth ? band : opening,
          text: `The ${side} frame rail may have a gap along the approved opening. Inspect this edge or retry the frame.` });
        break;
      }
    }
  }
  // Even a narrow restored strip can hide a missing side from the gap check.
  const restored = input.frame.layer?.settings?.restoredRailPixels;
  if (typeof restored === 'number' && restored > 0) {
    warnings.push({ region: input.crop.region,
      text: 'Parts of the frame rails were restored automatically. Check all four edges against the concept or retry using Regenerate frame.' });
  }
  return { pivot, warnings };
}

export function assessLayer(plan: ApprovedBreakdown, subject: Subject, result: OperationResult) {
  const { layer, dimensions: output, rgba } = result;
  const { source, grid } = plan;
  const { region, id: elementId } = subject;
  const issues: Issue[] = [];
  const flag = (text: string, area = region) => issues.push({ elementId, region: area, text });
  if (!layer) return;
  if (subject.kind === 'background') {
    if (layer.operation.kind !== 'inpaint' || !equal(source, output)
      || rgba.some((value, i) => i % 4 === 3 && value !== 255)) return;
    return { pivot: { x: source.width / 2, y: source.height / 2 }, issues };
  }
  const variant = layer.variant;
  if (!variant || !equal(variant.crop.region, region) || !equal(variant.crop.source, source)
    || output.width !== region.width || output.height !== region.height
    || !variant.alpha.some(a => a >= 128) || !variant.alpha.includes(0)
    || variant.alpha.some((a, i) => a !== rgba[i * 4 + 3])) return;
  if (subject.kind === 'frame') {
    if (!equal(layer.opening, grid.opening)) return;
    const advice = inspectFrame({ crop: variant.crop, frame: result, grid });
    if (!advice) return;
    for (const warning of advice.warnings) issues.push({ elementId, ...warning });
    return { pivot: advice.pivot, issues };
  }
  if (!layer.lighting || !variant.effects) return;
  if (overlaps(region, grid.opening)) {
    const o = grid.opening;
    for (let y = Math.max(o.y, region.y); y < Math.min(o.y + o.height, region.y + region.height); y++) {
      for (let x = Math.max(o.x, region.x); x < Math.min(o.x + o.width, region.x + region.width); x++) {
        if (variant.alpha[(y - region.y) * region.width + x - region.x]) return;
      }
    }
  }
  if (layer.lightingClearance === 'tight') flag('The crop may clip the glow or shadow.');
  return { pivot: propPivot(output, rgba), issues };
}

export async function registeredSource(crop: CropTransform, unmasked: Uint8Array, base?: Uint8Array) {
  const { region, source, output } = crop;
  const { width, height, x, y } = region;
  const full = base ? new Uint8Array(base) : new Uint8Array(source.width * source.height * 4);
  if (!base) for (let i = 3; i < full.length; i += 4) full[i] = 255;
  const patch = output.width === width && output.height === height ? unmasked
    : await sharp(unmasked, { raw: { ...output, channels: 4 } }).resize(width, height, { fit: 'fill' }).raw().toBuffer();
  for (let row = 0; row < height; row++) {
    const offset = row * width * 4;
    full.set(patch.subarray(offset, offset + width * 4), ((y + row) * source.width + x) * 4);
  }
  return full;
}

export async function stageLayer(store: Store, plan: ApprovedBreakdown, subject: Subject,
  result: OperationResult, pivot: VariantRef['pivot']) {
  const { source, projectId, conceptId } = plan;
  const { dimensions: output, layer, provider, model, workflow } = result;
  const { variant: pixels, original, ...evidence } = layer!;
  const files: { id: string; bytes: Uint8Array }[] = [];
  const put = (bytes: Uint8Array) => {
    const id = randomUUID();
    files.push({ id, bytes });
    return id;
  };
  const png = async (bytes: Uint8Array, dimensions: Dimensions = output, channels: 1 | 4 = 4) => {
    const image = sharp(bytes, { raw: { ...dimensions, channels } });
    return put(await (channels === 1 ? image.toColourspace('b-w') : image).png().toBuffer());
  };
  const crop = pixels?.crop ?? { source, region: subject.region, output };
  const id = await png(result.rgba);
  const variant: VariantRef = { id, assetId: subject.id, crop, pivot, sourceId: pixels ? conceptId : id };
  const derivatives = [put(original)];
  if (pixels) {
    variant.maskId = await png(pixels.alpha, output, 1);
    derivatives.push(await png(pixels.unmasked));
    if (pixels.effects) {
      variant.effects = { shadow: await png(pixels.effects.shadow), glow: await png(pixels.effects.glow) };
    }
    variant.sourceId = await png(await registeredSource(crop, pixels.unmasked), source);
  }
  const insert = await store.stagePublication(projectId, {
    variant, workflow, provider, model, derivatives, references: [conceptId],
    prompt: 'prompt' in evidence.operation ? evidence.operation.prompt : '',
    settings: JSON.parse(JSON.stringify({ ...evidence, ...(pixels && { sourceBounds: crop.region }) })),
  }, files);
  return { insert, variant };
}

function placement(x = 0, y = 0, opacity = 1): Placement {
  return { position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity };
}

export function assemble(plan: ApprovedBreakdown, variants: VariantRef[]) {
  const { projectId, sceneId, roots, grid, source } = plan;
  const elements: Element[] = [];
  const placements: Record<string, Placement> = Object.create(null);
  for (const node of plan.elements) {
    if (!('region' in node)) {
      placements[node.id] = placement();
      elements.push(node);
      continue;
    }
    const { id, name, kind, region } = node;
    const variant = variants.find(v => v.assetId === id)!;
    const binding = { id, name, assetId: id, variantId: variant.id };
    placements[id] = placement(region.x + variant.pivot.x, region.y + variant.pivot.y);
    if (kind !== 'prop') {
      elements.push({ ...binding, kind });
      continue;
    }
    const art = randomUUID(), glow = randomUUID(), shadow = randomUUID();
    elements.push({ ...binding, kind, children: [art, glow, shadow] },
      { id: art, name: 'Artwork', kind: 'artwork' },
      { id: glow, name: 'Glow', kind: 'glow', tint: '#ffb445' },
      { id: shadow, name: 'Shadow', kind: 'shadow', tint: '#191226' });
    placements[art] = placement();
    placements[glow] = placement(0, 0, 0.75);
    placements[shadow] = placement(0, 0, 0.6);
  }
  return BuiltScene.parse({ projectId, sceneId, state: 'built', schemaVersion: 1, revisionId: randomUUID(),
    hierarchy: { roots, elements }, variants, grid,
    layouts: { landscape: { size: source, safeArea: { x: 0, y: 0, ...source }, placements } } });
}
