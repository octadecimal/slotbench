import {
  createImageHost,
  defineImageHostJob,
  ImageHostError,
  type ImageHostGraph,
  type ImageHostRequirements,
} from '@slotbench/image-host';
import sharp from 'sharp';
import {
  isConceptLayerOperation,
  OperationInput,
  OperationResult,
  Workflow,
  type ConceptLayerOperation,
  type Dimensions,
  type ImageOperations,
  type ReportOperationSteps,
  type WorkflowDependencies,
} from '../contracts/index.ts';
import { prepareLayer, readLayerSource, type LayerResolver } from './layers.ts';
import {
  conceptGuideKind,
  conceptGuideSpec,
  conceptGuideSvg,
  isGuidedConcept,
  lookup,
  lookupConceptLayerStage,
  lookupLayer,
  lookupSymbolStage,
  outlineId,
  prepareConcept,
  ProviderError,
  selectLayerWorkflow,
  workflowRequirements,
} from './workflows.ts';

export { ReelAreaRefused } from './layers.ts';
export { chooseKeyColor, findReelArea, keyColors, reelAreaLimits,
  type KeyColor, type ReelArea, type ReelAreaRefusal } from './reel-area.ts';
export {
  conceptGuideKind, conceptGuideSpec, conceptGuideSpecFor, conceptGuideSvg, conceptInstructions, ConceptProvenance,
  enlargeBoardWorkflow, enlargerModel, guidedConceptWorkflow, isGuidedConcept, localConceptWorkflowDefault,
  lookupSymbolStage, ProviderError, selectConceptWorkflow, selectLayerWorkflow, selectRepairWorkflow, symbolSheetWorkflow,
  type ConceptGuideSpec,
} from './workflows.ts';

export async function conceptGuidePng(dimensions?: Dimensions, kind: 'cells' | 'strips' = 'cells') {
  if (dimensions && (dimensions.width !== conceptGuideSpec.width || dimensions.height !== conceptGuideSpec.height)) {
    throw new ProviderError('failed', `Concept guide requires ${conceptGuideSpec.width}x${conceptGuideSpec.height} dimensions`);
  }
  return sharp(Buffer.from(conceptGuideSvg(kind))).png().toBuffer();
}

const SCENARIA_PREFIX = 'scenaria_';
export const SCENARIA_PNG_LIMIT = 8 * 1024 * 1024;
const PROBE_PREFIX = 'scenaria_00000000-0000-4000-8000-000000000000';

function rethrowProviderError(error: unknown): never {
  if (error instanceof ImageHostError) throw new ProviderError(error.kind, error.message);
  throw error;
}

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export type CaptureOperation = (input: OperationInput, pictures: readonly Buffer[],
  upload: Uint8Array | undefined) => Promise<void>;

/** Worker configuration only. Never accept a service address from an operation. */
export function createComfyProvider(endpoint: string, {
  timeoutMs, resolve, localRedesign = false, localConceptLayers = false, wholeGame = false, capture,
}: { timeoutMs?: number; resolve?: LayerResolver; localRedesign?: boolean | 'control';
  localConceptLayers?: boolean; wholeGame?: boolean; capture?: CaptureOperation } = {}) {
  const host = createImageHost(endpoint, timeoutMs !== undefined ? { timeoutMs } : {});

  /** A workflow without its grant is treated as one that doesn't exist. */
  function granted<T extends ReturnType<typeof lookup> | ReturnType<typeof lookupConceptLayerStage> | ReturnType<typeof lookupSymbolStage>>(workflow: Workflow, entry: T) {
    if (!entry) return undefined;
    if ('wholeGame' in entry && entry.wholeGame) return wholeGame ? entry : undefined;
    return (entry.localRedesign && !allowsLocalRedesign(workflow))
      || (entry.conceptLayers && !localConceptLayers) ? undefined : entry;
  }

  function allowsLocalRedesign(workflow: Workflow) {
    return localRedesign === true
      || (localRedesign === 'control' && (workflow.id === 'flux-control' || workflow.id === outlineId));
  }

  async function dependencies(workflow: Workflow, cancellation?: AbortSignal): Promise<WorkflowDependencies> {
    cancellation?.throwIfAborted();
    const parsed = Workflow.safeParse(workflow);
    const entry = parsed.success && granted(parsed.data,
      lookupSymbolStage(parsed.data) ?? lookupConceptLayerStage(parsed.data) ?? lookup(parsed.data));
    if (!entry) return { status: 'unknown_workflow', missingFiles: [] };
    try {
      return await host.checkDependencies(workflowRequirements(entry), cancellation);
    } catch (error) {
      rethrowProviderError(error);
    }
  }

  async function probe(workflow: Workflow, cancellation?: AbortSignal) {
    return (await dependencies(workflow, cancellation)).status;
  }

  async function available(workflow: Workflow) {
    return await probe(workflow) === 'ready';
  }

  async function execute(
    requirements: ImageHostRequirements,
    graph: (runPrefix: string) => ImageHostGraph,
    outputNode: string,
    size: Dimensions,
    cancellation: AbortSignal,
    upload?: { bytes: Uint8Array },
    report?: ReportOperationSteps,
    count = 1,
    stageTimeout?: number,
    maxFileBytes = SCENARIA_PNG_LIMIT,
  ) {
    try {
      const job = defineImageHostJob({
        prefix: SCENARIA_PREFIX,
        requirements,
        output: {
          node: outputNode,
          pictures: count,
          format: 'png',
          size,
          maxFileBytes,
        },
        ...(stageTimeout !== undefined ? { timeoutMs: stageTimeout } : {}),
        ...(upload ? { uploads: [{ bytes: upload.bytes, format: 'png' }] } : {}),
        graph,
      });
      const { pictures } = await host.run(job, cancellation, report);
      const mapped = pictures.map(picture => ({ rgba: picture.rgba, png: asBuffer(picture.bytes) }));
      return { first: mapped[0]!, remaining: mapped.slice(1) };
    } catch (error) {
      rethrowProviderError(error);
    }
  }

  async function runWithProvenance(raw: unknown, signal: AbortSignal, report?: ReportOperationSteps) {
    signal.throwIfAborted();
    const concept = prepareConcept(raw, PROBE_PREFIX);
    const { provenance } = concept;
    const { requestId, provider, model, workflow, dimensions } = provenance;
    const entry = lookup(workflow);
    if (!entry) throw new ProviderError('unavailable', 'Recorded workflow unavailable. Choose latest explicitly to upgrade.');
    const upload = isGuidedConcept(workflow)
      ? { bytes: await conceptGuidePng(dimensions, conceptGuideKind(workflow)) }
      : undefined;
    const { first: { rgba, png } } = await execute(
      workflowRequirements(entry),
      concept.graphFor,
      concept.output,
      dimensions,
      signal,
      upload,
      report,
    );
    if (capture) await capture(OperationInput.parse(raw), [png], upload?.bytes);
    const result = OperationResult.parse({ requestId, provider, model, workflow, dimensions, rgba, png, provenance });
    return { result, provenance, png };
  }

  async function runLayer(raw: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    const job = await prepareLayer(raw, PROBE_PREFIX, resolve, signal,
      id => granted(id, lookupLayer(id))).catch(error => {
      signal.throwIfAborted();
      if (error instanceof ProviderError && error.kind !== 'interrupted') throw error;
      throw new ProviderError('failed', 'Cannot prepare layer source');
    });
    const entry = granted(job.workflow, lookupLayer(job.workflow));
    if (!entry) throw new ProviderError('unavailable', 'Recorded layer workflow unavailable');
    const status = await probe(job.workflow, signal);
    if (status !== 'ready') {
      signal.throwIfAborted();
      throw new ProviderError(status === 'missing_dependency' ? status : 'unavailable', 'Layer workflow dependencies unavailable');
    }
    const { first: { rgba, png } } = await execute(
      workflowRequirements(entry),
      job.graphFor,
      job.output,
      job.size,
      signal,
      job.upload,
    );
    if (capture) await capture(OperationInput.parse(raw), [png], job.upload?.bytes);
    try {
      const layer = await job.finish(rgba);
      signal.throwIfAborted();
      const { provenance, variant } = layer;
      const evidence = {
        original: png, variant, operation: provenance.operation, processing: provenance.processing,
        seed: provenance.seed, settings: provenance.settings,
        ...('crop' in provenance ? {
          render: provenance.render, segmenter: provenance.segmenter, opening: provenance.opening,
          lighting: provenance.lighting, lightingClearance: provenance.lightingClearance,
        } : {}),
      };
      const result = OperationResult.safeParse({ ...layer.result, layer: evidence });
      if (!result.success) throw new ProviderError('failed', 'Invalid layer evidence');
      return { ...layer, result: result.data, png };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ProviderError && error.kind === 'failed') throw error;
      throw new ProviderError('failed', 'Cannot process layer output');
    }
  }

  async function runStage(input: OperationInput, operation: ConceptLayerOperation, signal: AbortSignal, report?: ReportOperationSteps) {
    const { requestId, workflow, seed } = input;
    const sourceSize = operation.dimensions;
    const { width, height } = sourceSize;
    const { prompt } = operation;
    if (seed === undefined || width > 2048 || height > 2048 || width * height > 1_572_864 || prompt.length > 8192
      || (operation.kind !== 'splitImage' && (width % 16 || height % 16))) {
      throw new ProviderError('failed', 'Unsupported concept layer inputs');
    }
    selectLayerWorkflow(operation.kind, workflow);
    const stage = granted(workflow, lookupConceptLayerStage(workflow));
    if (stage?.kind !== operation.kind) throw new ProviderError('unavailable', 'Recorded layer workflow unavailable');
    const { status, missingFiles } = await dependencies(workflow, signal);
    if (status !== 'ready') {
      if (status !== 'missing_dependency') throw new ProviderError('unavailable', 'Layer workflow dependencies unavailable');
      throw new ProviderError(status, missingFiles.length ? 'Missing model files: ' + missingFiles.join(', ') : 'Layer workflow nodes unavailable');
    }
    const { source } = await readLayerSource(operation, resolve, signal);
    const dimensions = stage.size ?? sourceSize;
    const image = sharp(source, { raw: { ...sourceSize, channels: 4 } });
    if (stage.size) image.removeAlpha().resize({ ...stage.size, fit: 'fill', kernel: 'lanczos3' });
    const bytes = await image.png().toBuffer();
    const { first, remaining } = await execute(
      workflowRequirements(stage),
      runPrefix => stage.graph({ seed, dimensions, prompt }, runPrefix),
      '8',
      dimensions,
      signal,
      { bytes },
      report,
      stage.pictures,
      stage.timeoutMs,
    );
    if (capture) await capture(input, [first.png, ...remaining.map(picture => picture.png)], bytes);
    return OperationResult.parse({ requestId, workflow, provider: 'comfyui', model: stage.model, dimensions, rgba: first.rgba,
      layer: { operation, original: first.png, seed, settings: stage.settings, processing: workflow.id + '-' + workflow.version,
        ...(remaining.length && { additionalPictures: remaining }) } });
  }

  async function runSymbolStage(
    input: OperationInput,
    operation: Extract<OperationInput['operation'], { kind: 'symbolSheet' | 'enlargeBoard' }>,
    signal: AbortSignal,
    report?: ReportOperationSteps,
  ) {
    signal.throwIfAborted();
    const { requestId, workflow } = input;
    const stage = granted(workflow, lookupSymbolStage(workflow));
    if (stage?.kind !== operation.kind) {
      throw new ProviderError('unavailable', 'Symbol workflow unavailable');
    }
    const { status, missingFiles } = await dependencies(workflow, signal);
    if (status !== 'ready') {
      if (status !== 'missing_dependency') throw new ProviderError('unavailable', 'Symbol workflow dependencies unavailable');
      throw new ProviderError(status, missingFiles.length ? 'Missing model files: ' + missingFiles.join(', ') : 'Symbol workflow nodes unavailable');
    }
    const { source } = await readLayerSource(operation, resolve, signal);
    const sourceSize = operation.dimensions;
    const image = sharp(source, { raw: { ...sourceSize, channels: 4 } });
    const cropRegion = operation.kind === 'symbolSheet' ? operation.referenceRegion : operation.region;
    if (cropRegion) {
      image.extract({
        left: cropRegion.x,
        top: cropRegion.y,
        width: cropRegion.width,
        height: cropRegion.height,
      });
    }
    if (operation.kind === 'symbolSheet') {
      const refW = cropRegion?.width ?? sourceSize.width;
      const refH = cropRegion?.height ?? sourceSize.height;
      if (refW !== operation.outputDimensions.width || refH !== operation.outputDimensions.height) {
        image.resize(operation.outputDimensions.width, operation.outputDimensions.height, { fit: 'fill', kernel: 'lanczos3' });
      }
    }
    const bytes = await image.removeAlpha().png().toBuffer();
    const usedSeed = input.seed ?? 0;
    const promptText = operation.kind === 'symbolSheet' ? operation.prompt : 'enlarge board';
    const outputNode = operation.kind === 'enlargeBoard' ? '7' : '8';
    const { first, remaining } = await execute(
      workflowRequirements(stage),
      runPrefix => stage.graph({ seed: usedSeed, dimensions: operation.outputDimensions, prompt: promptText }, runPrefix),
      outputNode,
      operation.outputDimensions,
      signal,
      { bytes },
      report,
      2,
      stage.timeoutMs,
      stage.maxFileBytes,
    );
    const unmasked = first;
    const cut = remaining[0] ?? first;
    if (capture) await capture(input, [unmasked.png, cut.png], bytes);
    return OperationResult.parse({
      requestId,
      workflow,
      provider: 'comfyui',
      model: stage.model,
      dimensions: operation.outputDimensions,
      rgba: cut.rgba,
      layer: {
        operation,
        original: cut.png,
        unmasked: unmasked.png,
        seed: usedSeed,
        settings: stage.settings,
        processing: workflow.id + '-' + workflow.version,
      },
    });
  }

  const run: ImageOperations['run'] = async (input, signal, report) => {
    const parsed = OperationInput.safeParse(input);
    if (!parsed.success) throw new ProviderError('failed', 'Invalid operation');
    const { operation } = parsed.data;
    if (operation.kind === 'concept') return (await runWithProvenance(parsed.data, signal, report)).result;
    if (isConceptLayerOperation(operation)) return runStage(parsed.data, operation, signal, report);
    if (operation.kind === 'symbolSheet' || operation.kind === 'enlargeBoard') {
      return runSymbolStage(parsed.data, operation, signal, report);
    }
    return (await runLayer(parsed.data, signal)).result;
  };
  return { probe, dependencies, available, run, runWithProvenance, runLayer };
}
