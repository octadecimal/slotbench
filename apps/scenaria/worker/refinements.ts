import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import sharp from 'sharp';
import { ZodError } from 'zod';
import { artworkStore, DamagedFile, getArtwork, UnknownFile, type Artwork } from '../../../libs/scenaria/artwork/index.ts';
import { assessPlate } from '../../../libs/scenaria/assessment/index.ts';
import { ApprovedBreakdown, type CropTransform, type Dimensions, type OperationResult, type Region,
  type VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import { MissingReference, publishResult, reportIssue } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase, Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { expandCrop, lightingClearance } from '../../../libs/scenaria/provider/masks.ts';
import { InvalidLayerArtwork } from '../../../libs/scenaria/provider/layers.ts';
import { isDesignProcessing } from '../../../libs/scenaria/provider/design.ts';
import { isTrialDesign, lookupLayer, outlineId, ProviderError } from '../../../libs/scenaria/provider/workflows.ts';
import { detachedLimit, detachedShare } from '../../../libs/scenaria/shapes/index.ts';
import { InvalidTransition, type Advance, type Decision, type Job } from '../../../libs/scenaria/queue/index.ts';
import { colorWorkflow, recolor } from '../../../libs/scenaria/refinements/color.ts';
import { authorizeComparison, type Trial, validateComparison } from '../../../libs/scenaria/refinements/comparisons.ts';
import { brushFits, frozen, matchesDesignResult, publicationInputs, toneSource, validateFrozenInputs, type Spec } from '../../../libs/scenaria/refinements/index.ts';
import { RevisionConflict, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import { framePivot, propPivot } from '../../../libs/scenaria/scene/index.ts';
import { inspectFrame, layerSeed, plateWarnings, readImage, registeredSource, subjects } from './build-art.ts';
import type { Handler } from './runner.ts';
import type { JobLayerResolver } from './layer-provider.ts';

type Database = ReturnType<typeof openDatabase>;
type Store = ReturnType<typeof artworkStore>;

async function readSource(store: Store, project: string, spec: Spec, id?: string) {
  const op = spec.operation;
  if (op.kind === 'concept') throw new ProviderError('failed', 'Expected a layer');
  const { width, height, bytes } = await store.read(project, id ?? op.sourceId);
  if (width !== op.dimensions.width || height !== op.dimensions.height) throw new DamagedFile('Wrong source size');
  return sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer();
}

function holds(room: Region, crop: Region) {
  return crop.x >= room.x && crop.y >= room.y && crop.x + crop.width <= room.x + room.width
    && crop.y + crop.height <= room.y + room.height;
}

async function readPrior(store: Store, project: string, spec: Spec) {
  const { sourceId, maskId, crop } = spec.designInput ?? spec.maskInput ?? spec.prior ?? spec.parent;
  const { operation } = spec;
  if (!maskId || operation.kind === 'concept' || operation.sourceId !== sourceId || (spec.designInput
    ? operation.kind !== 'regenerate' || !(operation.drawing ? holds(operation.region, crop.region)
      : equal(operation.region, crop.region))
    : operation.kind !== 'refine' || operation.maskId !== maskId)) {
    throw new DamagedFile('Wrong prior mask');
  }
  const { bytes, width, height } = await store.read(project, maskId);
  const { region, output, source } = crop;
  let image = sharp(bytes);
  if (width === source.width && height === source.height && (width !== output.width || height !== output.height)) {
    image = image.extract({ left: region.x, top: region.y, width: region.width, height: region.height });
  } else if (width === output.width && height === output.height) {
    image = image.resize(region.width, region.height, { fit: 'fill' });
  } else throw new DamagedFile('Wrong mask size');
  const { hasAlpha } = await image.metadata();
  const alpha = await image.extractChannel(hasAlpha ? 'alpha' : 0).raw().toBuffer();
  if (spec.designInput && !alpha.some(Boolean)) throw new DamagedFile('Empty design mask');
  return { sourceId, maskId, region, alpha, ...(spec.sourceBounds && { bounds: spec.sourceBounds }) };
}

export function refinementResolver(db: Database, artworkRoot: string): JobLayerResolver {
  const store = artworkStore(db, artworkRoot);
  return async (job, operation, signal) => {
    const spec = db.read(tx => {
      if (job.comparisonId) validateComparison(tx, job.projectId, job.comparisonId);
      return frozen(tx, job.projectId, job.id);
    });
    if (!equal(operation, spec.operation)) throw new ProviderError('failed', 'Wrong layer inputs');
    let opening = spec.role === 'frame' ? spec.grid.opening : undefined;
    if (spec.role === 'background' && operation.kind === 'inpaint'
      && spec.workflow.id === 'flux-plate' && spec.workflow.version === 'v6') {
      // Use the opening only for the original concept and matching
      // frame-first removal list.
      const row = db.read(tx => tx.get(`
        SELECT r.scene, CASE WHEN json_valid(r.request) THEN r.request -> '$.approval' END AS approval FROM scene_receipts r
        JOIN scenes s ON s.id=r.scene WHERE s.project_id=? ORDER BY r.seq LIMIT 1`, job.projectId));
      if (row?.approval) {
        const plan = ApprovedBreakdown.safeParse(JSON.parse(String(row.approval))).data;
        if (plan && plan.projectId === job.projectId && plan.sceneId === row.scene && plan.conceptId === operation.sourceId
          && equal(plan.source, operation.dimensions)
          && equal(subjects(plan).slice(1).map(s => s.region), operation.regions)) opening = plan.grid.opening;
      }
    }
    try {
      const source = await readSource(store, job.projectId, spec);
      signal.throwIfAborted();
      return { source, ...(opening && { opening }),
        ...((operation.kind === 'refine' || spec.designInput) && { prior: await readPrior(store, job.projectId, spec) }) };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof DamagedFile || error instanceof UnknownFile) {
        throw new InvalidLayerArtwork();
      }
      throw error;
    }
  };
}

type Publication = ReturnType<typeof publicationInputs>;

function pivotFor(spec: Publication, crop: CropTransform, result: OperationResult) {
  if (spec.role === 'frame') return framePivot(crop, spec.grid.opening);
  if (spec.role === 'background') return spec.legacyPlatePivot ?? spec.parent.pivot;
  const from = spec.designInput;
  if (spec.operation.kind === 'regenerate' && spec.operation.drawing && from) {
    // A drawn change is painted in the prop's own picture, so its contact point stays where it was.
    const scale = (value: number, size: number, of: number) => value * size / of;
    return {
      x: scale(from.crop.region.x + scale(from.pivot.x, from.crop.region.width, from.crop.output.width) - crop.region.x,
        crop.output.width, crop.region.width),
      y: scale(from.crop.region.y + scale(from.pivot.y, from.crop.region.height, from.crop.output.height) - crop.region.y,
        crop.output.height, crop.region.height),
    };
  }
  return propPivot(result.dimensions, result.rgba);
}

function png(pixels: Uint8Array, size: Dimensions, channels: 1 | 4 = 4) {
  return sharp(pixels, { raw: { ...size, channels } }).png().toBuffer();
}

async function stage(store: Store, project: string, spec: Publication, record: Artwork, result: OperationResult) {
  const { operation, parent, role } = spec;
  const { dimensions, rgba, layer, provider, model, workflow } = result;
  if (!layer || operation.kind === 'concept' || !equal(layer.operation, operation)
    || !equal(workflow, spec.workflow)) return;
  const { variant: cut, original, ...evidence } = layer;
  const independentArtwork = workflow.id === 'flux-artwork';
  const design = spec.designInput;
  if ((design || isDesignProcessing(lookupLayer(workflow)?.processing))
    && !matchesDesignResult(spec, model, evidence)) return;
  if (spec.comparisonId && (!cut || !equal(cut.crop.region, parent.crop.region)
    || !equal(cut.crop.source, parent.crop.source))) return;
  const warnings: { region: Region; text: string }[] = [];
  if (role === 'frame') {
    if (!cut || !equal(layer.opening, spec.grid.opening)) return;
    const concept = !independentArtwork && spec.frameConceptId
      ? await readImage(store, project, spec.frameConceptId) : undefined;
    if (!independentArtwork && (!concept || !equal(concept.dimensions, cut.crop.source))) return;
    const advice = inspectFrame({ crop: cut.crop, frame: result, grid: spec.grid, ...(concept && { concept }) });
    if (!advice) return;
    for (const { region, text } of advice.warnings) warnings.push({ region, text });
  }
  if (role === 'prop' && (!cut?.effects || !layer.lighting || !cut.alpha.some(Boolean))) return;
  // A drawn part must come out joined to the prop. Other redesigns aren't checked for this.
  if (operation.kind === 'regenerate' && operation.drawing) {
    if (!cut) return;
    if (detachedShare(cut.alpha, dimensions) > detachedLimit) return 'detached' as const;
  }
  if (role === 'background') {
    if (operation.kind !== 'inpaint') return;
    // Texture and transparency checks work on the frozen removal regions.
    const findings = assessPlate({ source: operation.dimensions, plate: result, concept: null, occluded: operation.regions });
    if (findings.some(f => f.category === 'hole')) return;
    warnings.push(...plateWarnings(layer, findings));
  }
  const crop = cut?.crop ?? { source: dimensions, region: { x: 0, y: 0, ...dimensions }, output: dimensions };
  if (cut && (!cut.alpha.every((value, i) => value === rgba[i * 4 + 3])
    || !cut.unmasked.every((value, i) => i % 4 === 3 ? value === 255 : value === rgba[i]))) return;
  if (operation.kind === 'refine'
    && !equal(crop.region, expandCrop(operation, await readPrior(store, project, spec)))) return;

  const id = randomUUID();
  const originalId = randomUUID();
  const files: { id: string; bytes: Uint8Array }[] = [
    { id, bytes: await png(rgba, dimensions) }, { id: originalId, bytes: original },
  ];
  const variant: VariantRef = { id, assetId: parent.assetId, crop,
    sourceId: workflow.id === 'flux-scenery' ? id : operation.sourceId,
    pivot: pivotFor(spec, crop, result) };
  if (cut) {
    variant.maskId = randomUUID();
    files.push({ id: variant.maskId, bytes: await png(cut.alpha, dimensions, 1) });
    if (cut.effects) {
      variant.effects = { shadow: randomUUID(), glow: randomUUID() };
      for (const kind of ['shadow', 'glow'] as const) {
        files.push({ id: variant.effects[kind], bytes: await png(cut.effects[kind], dimensions) });
      }
    }
    if (operation.kind === 'regenerate') {
      // Future Keep strokes must reveal the generated RGB, including pixels
      // currently hidden by the matte, in the same full-source coordinates.
      const base = independentArtwork ? undefined : await readSource(store, project, spec);
      const full = await registeredSource(crop, cut.unmasked, base);
      variant.sourceId = randomUUID();
      files.push({ id: variant.sourceId, bytes: await png(full, crop.source) });
    }
  }
  const input = spec.prior ?? parent;
  // A 1900 API still reads inputVariantId to replay the original brush
  // strokes. Keep the corrected artwork that raised the issue separate.
  const settings = JSON.parse(JSON.stringify({ ...evidence, originalId, designVariantId: design?.id,
    sourceBounds: independentArtwork ? crop.region : spec.sourceBounds,
    inputVariantId: (spec.maskInput ?? input).id, reportedVariantId: spec.maskInput && input.id }));
  const insert = await store.stagePublication(project, {
    variant, workflow, provider, model, settings, prompt: 'prompt' in operation ? operation.prompt : record.prompt,
    references: [...new Set([input.id, operation.sourceId, ...input.maskId ? [input.maskId] : [],
      ...operation.kind === 'refine' ? [operation.maskId] : [], ...design ? [design.id, design.maskId!] : []])],
    derivatives: [originalId],
  }, files);
  return { insert, variant, originalId, warnings, tight: layer.lightingClearance === 'tight' };
}

async function stageColor(store: Store, project: string, spec: Publication, input: Artwork) {
  const { operation, color, workflow, parent, prior } = spec;
  const { id, sourceId, maskId, effects, crop } = input.variant;
  const { source, region, output } = crop;
  // A repeat reads the original cutout. The reported color candidate has
  // distinct file IDs but must still have identical registration.
  const registered = prior ? { ...input.variant, id: prior.id, sourceId: prior.sourceId } : input.variant;
  if (!color || color.variantId !== id || !maskId || !effects || spec.role !== 'prop'
    || !equal(registered, prior ?? parent) || input.variant.assetId !== parent.assetId || operation.kind !== 'regenerate'
    || operation.sourceId !== sourceId || !equal(operation.region, region) || !equal(operation.dimensions, source)
    || region.width !== output.width || region.height !== output.height) throw new DamagedFile('Unregistered input');

  const cut = await store.read(project, id);
  const rgba = await sharp(cut.bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  const mask = await store.read(project, maskId);
  const image = sharp(mask.bytes);
  if (mask.width === source.width && mask.height === source.height) {
    image.extract({ ...output, left: region.x, top: region.y });
  }
  const { hasAlpha } = await image.metadata();
  const alpha = await image.extractChannel(hasAlpha ? 'alpha' : 0).raw().toBuffer();
  if (cut.width !== output.width || cut.height !== output.height || alpha.length !== output.width * output.height
    || !alpha.some(Boolean) || !alpha.every((v, i) => rgba[i * 4 + 3] === v)) throw new DamagedFile('Wrong mask');

  // Validate the selected source, then start from freshly decoded pre-color
  // pixels. A future Keep must never reveal paint removed by an earlier mask.
  async function opaque(id: string) {
    const pixels = await readSource(store, project, spec, id);
    if (pixels.some((value, i) => i % 4 === 3 && value !== 255)) throw new DamagedFile('Expected an opaque source');
    return pixels;
  }
  const current = await opaque(sourceId);
  const full = color.toneSourceId === sourceId ? current : await opaque(color.toneSourceId);
  function samples(copy: (cut: number, full: number) => void) {
    for (let i = 0; i < alpha.length; i++) {
      const x = region.x + i % output.width, y = region.y + Math.floor(i / output.width);
      copy(4 * i, 4 * (y * source.width + x));
    }
  }
  samples((i, offset) => {
    // Preserve a cutout's own transparent RGB unless previous paint changed
    // the underlying sample before it was masked out.
    if (!rgba[i + 3] && current[offset] === full[offset] && current[offset + 1] === full[offset + 1]
      && current[offset + 2] === full[offset + 2]) return;
    for (let c = 0; c < 3; c++) rgba[i + c] = full[offset + c]!;
  });
  recolor(rgba, color.hex);
  samples((i, offset) => {
    if (!rgba[i + 3]) return;
    for (let c = 0; c < 3; c++) full[offset + c] = rgba[i + c]!;
  });
  const variant = { ...input.variant, id: randomUUID(), sourceId: randomUUID() };
  const originalId = randomUUID();
  const original = await sharp(full, { raw: { ...source, channels: 4 } })
    .extract({ ...output, left: region.x, top: region.y }).png().toBuffer();
  const clearance = lightingClearance(alpha, output);
  const inputVariantId = (prior ?? parent).id;
  const insert = await store.stagePublication(project, {
    variant, workflow, provider: 'local', model: 'none', prompt: operation.prompt,
    settings: { originalId, inputVariantId, operation, color, lighting: input.settings.lighting ?? 'retained',
      ...(spec.sourceBounds && { sourceBounds: spec.sourceBounds }),
      lightingClearance: clearance },
    references: [...new Set([inputVariantId, id, sourceId, maskId, color.toneSourceId])], derivatives: [originalId],
  }, [
    { id: variant.id, bytes: await png(rgba, output) },
    { id: variant.sourceId, bytes: await png(full, source) },
    { id: originalId, bytes: original },
  ]);
  return { insert, variant, originalId, warnings: [], tight: clearance === 'tight' };
}

export function refinementHandler(db: Database, artworkRoot: string, localRedesign = false, intent?: Trial,
  localMaterialRouting = false): Handler {
  const store = artworkStore(db, artworkRoot);
  const prepared = new WeakMap<Advance, { claim: Job['claim']; spec: Publication; insert(tx: Transaction): void }>();
  async function prepare(job: Job, result?: OperationResult): Promise<Decision> {
    const { projectId } = job;
    const spec = db.read(tx => publicationInputs(tx, job));
    const record = db.read(tx => getArtwork(tx, projectId, spec.color?.variantId ?? (spec.prior ?? spec.parent).id));
    let staged;
    try {
      if (spec.color && spec.color.toneSourceId !== db.read(tx => toneSource(tx, projectId, record))) {
        return { kind: 'blocked', reason: 'invalid_artwork' };
      }
      staged = result ? await stage(store, projectId, spec, record, result)
        : await stageColor(store, projectId, spec, record);
    } catch (error) {
      if (error instanceof DamagedFile || error instanceof UnknownFile || error instanceof MissingReference) {
        return { kind: 'blocked', reason: 'invalid_artwork' };
      }
      throw error;
    }
    // Only the joined-part check may say that a drawn part came out separate.
    if (staged === 'detached') return { kind: 'blocked', reason: 'detached_output' };
    if (!staged) return { kind: 'blocked', reason: 'rejected_output' };
    const step: Advance = { kind: 'advance', progress: 1, checkpoint: { candidate: staged.variant.id } };
    prepared.set(step, { claim: job.claim, spec, insert(tx) {
      const { elementId } = spec;
      staged.insert(tx);
      tx.run('UPDATE refinements SET candidate=?, original=? WHERE project=? AND job=?',
        staged.variant.id, staged.originalId, projectId, job.id);
      publishResult(tx, projectId, job.id, { kind: 'candidate', elementId, variantId: staged.variant.id });
      for (const warning of staged.warnings) reportIssue(tx, projectId, job.id, { elementId, ...warning });
      if (staged.tight) reportIssue(tx, projectId, job.id, {
        elementId, text: 'Tight crop. Inspect the shadow and glow at the edges.',
      });
    } });
    return step;
  }
  return {
    input(job) {
      // Deny restored members before reading any provider inputs.
      if (job.comparisonId && !intent) {
        return { async local() { return { kind: 'blocked', reason: 'unknown_workflow' }; } };
      }
      let spec: Spec;
      try {
        spec = db.read(tx => frozen(tx, job.projectId, job.id));
      } catch (error) {
        if (!(error instanceof MissingReference || error instanceof SyntaxError || error instanceof ZodError)) throw error;
        return { async local() { return { kind: 'blocked', reason: 'invalid_artwork' }; } };
      }
      const trial = isTrialDesign(spec.workflow.id);
      const controlDefault = localMaterialRouting && spec.routed
        && (spec.workflow.id === 'flux-control' || spec.workflow.id === outlineId);
      const harnessDesign = trial || (spec.designRun && spec.workflow.id === 'flux-variant');
      const grouped = job.comparisonId || spec.comparisonId;
      if ((!grouped && trial && !localRedesign && !controlDefault) || (harnessDesign && !lookupLayer(spec.workflow))) {
        return { async local() { return { kind: 'blocked', reason: 'unknown_workflow' }; } };
      }
      if (grouped || trial || spec.designRun) {
        try {
          if (grouped && job.comparisonId !== spec.comparisonId) throw new MissingReference();
          if (grouped) db.read(tx => authorizeComparison(tx, job.projectId, grouped, intent));
          else db.read(tx => validateFrozenInputs(tx, job, spec));
        } catch (error) {
          if (!(error instanceof MissingReference || error instanceof RevisionConflict || error instanceof RevisionMissing
            || error instanceof InvalidTransition || error instanceof SyntaxError || error instanceof ZodError || error instanceof ProviderError)) throw error;
          return { async local() { return { kind: 'blocked', reason: 'invalid_artwork' }; } };
        }
      }
      if (spec.color || spec.workflow.id === colorWorkflow.id) {
        if (!equal(spec.workflow, colorWorkflow)) {
          return { async local() { return { kind: 'blocked', reason: 'unknown_workflow' }; } };
        }
        return { local: () => prepare(job) };
      }
      // The old API could accept a valid stroke count with excessive area.
      if (!brushFits(spec)) return { async local() { return { kind: 'blocked', reason: 'invalid_artwork' }; } };
      const { operation, workflow, elementId } = spec;
      if (spec.designRun) return { operation, workflow, seed: spec.designRun.seed };
      const independent = workflow.id === 'flux-scenery' || workflow.id === 'flux-artwork';
      return { operation, workflow, ...(independent && { seed: layerSeed(job, elementId) }) };
    },
    prepare,
    canPublish(tx, job, step) {
      const staged = prepared.get(step);
      if (!job.claim || staged?.claim !== job.claim) return false;
      if (!job.comparisonId && !staged.spec.comparisonId) return true;
      if (!intent || !job.comparisonId) return false;
      try {
        authorizeComparison(tx, job.projectId, job.comparisonId, intent);
        return equal(publicationInputs(tx, job), staged.spec);
      } catch { return false; }
    },
    publish(tx, _job, step) { prepared.get(step)!.insert(tx); },
  };
}
