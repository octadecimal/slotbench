import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { Artwork, artworkStore, DamagedFile, findArtwork, UnknownFile } from '../../../libs/scenaria/artwork/index.ts';
import {
  CONCEPT_MAX_FILE_BYTES, isSymbolStageOperation, StepJob, type Dimensions, type OperationResult, type PlaceDiagnostic, type Region,
} from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, publishResult } from '../../../libs/scenaria/jobs/index.ts';
import type { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { ProviderError } from '../../../libs/scenaria/provider/index.ts';
import { InvalidLayerArtwork } from '../../../libs/scenaria/provider/layers.ts';
import { isDesignProcessing } from '../../../libs/scenaria/provider/design.ts';
import { lookupConceptLayerStage, lookupLayer } from '../../../libs/scenaria/provider/workflows.ts';
import { currentClaim, type Job } from '../../../libs/scenaria/queue/index.ts';
import {
  applySymbolFinish,
  computeMatchedFinish,
  createSymbolShadow,
  defaultSymbolSettings,
  extractBoardPlaces,
  fitSymbolToCell,
  measureScene,
  measureSymbolSet,
  separateSheetSymbols,
  SYMBOL_SETTINGS_VERSION,
} from '../../../libs/scenaria/symbols/index.ts';
import { firstStepJobId, measureTry, parseTriesCheckpoint, trySeed } from '../../../libs/scenaria/tries/index.ts';
import { readImage } from './build-art.ts';
import { advance, publishStep, type BuildStep } from './build-step.ts';
import type { JobLayerResolver } from './layer-provider.ts';
import type { Handler } from './runner.ts';

type Database = ReturnType<typeof openDatabase>;

async function stripMetadata(result: OperationResult): Promise<Buffer> {
  const pngBytes = result.png ?? result.layer?.original;
  if (pngBytes) {
    return sharp(pngBytes, { ignoreIcc: true }).png().toBuffer();
  }
  return sharp(result.rgba, {
    raw: { width: result.dimensions.width, height: result.dimensions.height, channels: 4 },
  }).png().toBuffer();
}

function holds(room: Region, crop: Region) {
  return crop.x >= room.x && crop.y >= room.y && crop.x + crop.width <= room.x + room.width
    && crop.y + crop.height <= room.y + room.height;
}

async function extractMaskAlpha(
  store: ReturnType<typeof artworkStore>,
  project: string,
  maskId: string,
  source: Dimensions,
  region: Region,
  output: Dimensions,
) {
  const { bytes, width, height } = await store.read(project, maskId);
  let image = sharp(bytes);
  if (width === source.width && height === source.height && (width !== output.width || height !== output.height)) {
    image = image.extract({ left: region.x, top: region.y, width: region.width, height: region.height });
  } else if (width === output.width && height === output.height) {
    image = image.resize(region.width, region.height, { fit: 'fill' });
  } else if (width === region.width && height === region.height) {
    // Already region-sized.
  } else {
    throw new DamagedFile('Wrong mask size');
  }
  const { hasAlpha } = await image.metadata();
  return new Uint8Array(await image.extractChannel(hasAlpha ? 'alpha' : 0).raw().toBuffer());
}

export function stepResolver(db: Database, root: string, wholeGame: boolean): JobLayerResolver {
  const store = artworkStore(db, root);
  return async (job, operation, signal) => {
    if (!wholeGame) throw new ProviderError('failed', 'Whole-game steps are disabled');
    const payload = StepJob.parse(job.payload);
    if (!equal(operation, payload.operation) || !('sourceId' in operation)) {
      throw new ProviderError('failed', 'Mismatched step operation');
    }
    try {
      let sourceFileId = operation.sourceId;
      let prior;
      if (operation.kind === 'refine') {
        const maskOwner = db.read(tx => {
          const row = tx.get(
            `SELECT record FROM artwork_variants WHERE project = ? AND record ->> '$.variant.maskId' = ? LIMIT 1`,
            job.projectId, operation.maskId,
          );
          return row ? Artwork.parse(JSON.parse(String(row.record))) : findArtwork(tx, job.projectId, operation.sourceId);
        });
        const crop = maskOwner?.variant.crop ?? {
          source: operation.dimensions,
          region: { x: 0, y: 0, ...operation.dimensions },
          output: operation.dimensions,
        };
        const alpha = await extractMaskAlpha(store, job.projectId, operation.maskId, crop.source, crop.region, crop.output);
        prior = { maskId: operation.maskId, sourceId: operation.sourceId, region: crop.region, alpha };
      } else if (operation.kind === 'regenerate') {
        const art = db.read(tx => findArtwork(tx, job.projectId, operation.sourceId));
        if (art && art.variant.sourceId !== art.variant.id && equal(art.variant.crop.source, operation.dimensions)) {
          sourceFileId = art.variant.sourceId;
        }
        const maskId = art?.variant.maskId;
        const layerEntry = lookupLayer(payload.workflow);
        if (maskId) {
          const crop = art.variant.crop;
          const matchesRegion = operation.drawing
            ? holds(operation.region, crop.region)
            : equal(operation.region, crop.region);
          if (layerEntry && isDesignProcessing(layerEntry.processing) && !matchesRegion) {
            throw new ProviderError('failed', 'Design mask region does not match requested region');
          }
          const alpha = await extractMaskAlpha(store, job.projectId, maskId, crop.source, crop.region, crop.output);
          prior = { maskId, sourceId: operation.sourceId, region: crop.region, alpha };
        } else if (layerEntry && isDesignProcessing(layerEntry.processing)) {
          throw new InvalidLayerArtwork();
        }
      }
      if (isSymbolStageOperation(operation)) {
        const srcArt = db.read(tx => findArtwork(tx, job.projectId, sourceFileId));
        if (!srcArt || srcArt.workflow.id !== 'flux-concept'
          || operation.dimensions.width > 2048 || operation.dimensions.height > 2048
          || operation.dimensions.width * operation.dimensions.height > 1_572_864) {
          throw new ProviderError('failed', 'Source artwork is not an eligible concept');
        }
        const stored = await store.read(job.projectId, sourceFileId);
        if (stored.bytes.byteLength > CONCEPT_MAX_FILE_BYTES) {
          throw new ProviderError('failed', 'Concept source exceeds 8 MiB limit');
        }
      }
      const image = await readImage(store, job.projectId, sourceFileId);
      if (!equal(image.dimensions, operation.dimensions)) {
        throw new ProviderError('failed', 'Source image dimensions do not match operation dimensions');
      }
      signal.throwIfAborted();
      return { source: image.rgba, ...(prior && { prior }) };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof DamagedFile || error instanceof UnknownFile) {
        throw new InvalidLayerArtwork();
      }
      throw error;
    }
  };
}

export function triesHandler(db: Database, artworkRoot: string, wholeGame = false): Handler {
  const store = artworkStore(db, artworkRoot);

  function isAuthorized(tx: Parameters<typeof currentClaim>[0], job: Job) {
    if (!wholeGame || !job.claim) return false;
    return currentClaim(tx, { ...job, claim: job.claim })?.state === 'running';
  }

  function authorized(job: Job) {
    return db.read(tx => isAuthorized(tx, job));
  }

  function recordFailure(
    job: Job,
    reason: string,
    places?: readonly PlaceDiagnostic[],
    variantId?: string,
    register?: (tx: Parameters<typeof publishResult>[0]) => void,
  ): BuildStep | undefined {
    const payload = StepJob.parse(job.payload);
    const checkpoint = parseTriesCheckpoint(job.checkpoint);
    const tryIndex = checkpoint.tries.length + 1;
    if (tryIndex > payload.count) return undefined;
    const seed = trySeed(job.id, tryIndex);
    const nextTries = [
      ...checkpoint.tries,
      {
        index: tryIndex,
        status: 'failed' as const,
        seed,
        reason,
        ...(variantId !== undefined && { variantId }),
        ...(places && { places: [...places] }),
      },
    ];
    const progress = nextTries.length / payload.count;
    const firstJobId = firstStepJobId(job, payload);
    return advance(z.json().parse({ tries: nextTries }), progress, (tx, { projectId, id }) => {
      register?.(tx);
      publishResult(tx, projectId, id, {
        kind: 'tries',
        step: payload.step,
        firstJobId,
        tries: nextTries,
      });
    });
  }

  return {
    input(job) {
      if (!wholeGame) {
        return {
          local: () => Promise.resolve({
            kind: 'blocked',
            reason: 'unknown_workflow',
            message: 'Whole-game steps are disabled on this worker.',
          }),
        };
      }
      const payload = StepJob.parse(job.payload);
      const isOldSymbolSheet = payload.operation.kind === 'symbolSheet'
        && payload.operation.promptVersion !== SYMBOL_SETTINGS_VERSION;
      const isOldNamedConcept = payload.operation.kind === 'concept'
        && (payload.step === 'symbol-concept' || payload.look !== undefined || payload.settingsVersion !== undefined)
        && payload.settingsVersion !== SYMBOL_SETTINGS_VERSION;
      if (isOldSymbolSheet || isOldNamedConcept) {
        return {
          local: () => Promise.resolve({
            kind: 'blocked',
            reason: 'unknown_workflow',
            message: 'This symbol step uses an older prompt version and cannot run anymore. Please start it again.',
          }),
        };
      }
      const checkpoint = parseTriesCheckpoint(job.checkpoint);
      const tryIndex = checkpoint.tries.length + 1;
      if (tryIndex > payload.count) {
        return { local: () => Promise.resolve({ kind: 'blocked' }) };
      }
      return {
        workflow: payload.workflow,
        seed: trySeed(job.id, tryIndex),
        operation: payload.operation,
      };
    },

    async prepare(job, result) {
      if (!authorized(job)) return { kind: 'blocked' };
      const payload = StepJob.parse(job.payload);
      const checkpoint = parseTriesCheckpoint(job.checkpoint);
      const tryIndex = checkpoint.tries.length + 1;
      if (tryIndex > payload.count) return { kind: 'blocked' };
      if (!equal(result.workflow, payload.workflow)) return { kind: 'reject' };
      const { operation } = payload;
      if (operation.kind === 'extract' || operation.kind === 'regenerate') {
        const expected = result.layer?.variant?.crop.output ?? { width: operation.region.width, height: operation.region.height };
        if (!equal(result.dimensions, expected)) return { kind: 'reject' };
      } else if (operation.kind === 'refine') {
        const expected = result.layer?.variant?.crop.output;
        if (!expected || !equal(result.dimensions, expected)) return { kind: 'reject' };
      } else if (operation.kind === 'splitImage') {
        const stage = lookupConceptLayerStage(payload.workflow);
        const expected = stage?.size ?? operation.dimensions;
        if (!equal(result.dimensions, expected)
          || (result.layer?.additionalPictures?.length ?? 0) !== (stage ? stage.pictures - 1 : 3)) {
          return { kind: 'reject' };
        }
      } else if (operation.kind === 'symbolSheet' || operation.kind === 'enlargeBoard') {
        if (!equal(result.dimensions, operation.outputDimensions)) return { kind: 'reject' };
      } else if (!equal(result.dimensions, operation.dimensions)) {
        return { kind: 'reject' };
      }

      const seed = trySeed(job.id, tryIndex);
      if (operation.kind === 'concept') {
        const rawBytes = result.png ?? result.layer?.original;
        if (rawBytes && rawBytes.byteLength > CONCEPT_MAX_FILE_BYTES) {
          return { kind: 'reject' };
        }
      }
      const strippedPng = await stripMetadata(result);
      if (operation.kind === 'concept' && strippedPng.byteLength > CONCEPT_MAX_FILE_BYTES) {
        return { kind: 'reject' };
      }
      const sourceFileId = 'sourceId' in operation
        ? (() => {
          if (operation.kind !== 'regenerate') return operation.sourceId;
          const art = db.read(tx => findArtwork(tx, job.projectId, operation.sourceId));
          return art && art.variant.sourceId !== art.variant.id && equal(art.variant.crop.source, operation.dimensions)
            ? art.variant.sourceId : operation.sourceId;
        })()
        : undefined;
      if (sourceFileId && isSymbolStageOperation(operation)) {
        const storedSource = await store.read(job.projectId, sourceFileId);
        if (storedSource.bytes.byteLength > CONCEPT_MAX_FILE_BYTES) {
          return { kind: 'reject' };
        }
      }
      const rawSource = sourceFileId ? await readImage(store, job.projectId, sourceFileId) : undefined;
      const cropMeta = result.layer?.variant?.crop;
      const sourceRgba = rawSource && cropMeta
        ? new Uint8Array(await sharp(rawSource.rgba, { raw: { ...rawSource.dimensions, channels: 4 } })
          .extract({ left: cropMeta.region.x, top: cropMeta.region.y, width: cropMeta.region.width, height: cropMeta.region.height })
          .resize(cropMeta.output.width, cropMeta.output.height, { fit: 'fill' })
          .raw().toBuffer())
        : rawSource?.rgba;
      const regions = cropMeta
        ? [{ x: 0, y: 0, ...cropMeta.output }]
        : 'region' in payload.operation ? [payload.operation.region]
        : 'regions' in payload.operation ? payload.operation.regions : undefined;
      const baseMeasures = measureTry({
        dimensions: result.dimensions,
        rgba: result.rgba,
        ...(sourceRgba && { sourceRgba }),
        ...(regions && { regions }),
        ...(payload.areas && { areas: payload.areas }),
      });

      let extraSettings: Record<string, z.JSONType> = {};
      let measures = baseMeasures;
      const sheetVariantId = randomUUID();
      const symbolFiles: { id: string; bytes: Buffer }[] = [];
      const pieceRegisters: Awaited<ReturnType<typeof store.stagePublication>>[] = [];
      let symbolReferences: string[] = 'references' in payload.operation ? [...payload.operation.references] : [];

      if (operation.kind === 'concept') {
        let hasOpaque = false;
        for (let i = 3; i < result.rgba.length; i += 4) {
          if (result.rgba[i]! >= 128) {
            hasOpaque = true;
            break;
          }
        }
        if (!hasOpaque) {
          return recordFailure(job, 'Concept image is empty or transparent.') ?? { kind: 'blocked' };
        }
      }

      if (operation.kind === 'concept' && (payload.look !== undefined || payload.settingsVersion !== undefined)) {
        extraSettings = {
          ...(payload.settingsVersion !== undefined && { settingsVersion: payload.settingsVersion }),
          ...(payload.look !== undefined && { look: payload.look }),
        };
      }

      if (operation.kind === 'symbolSheet' || operation.kind === 'enlargeBoard') {
        symbolReferences = [operation.sourceId];
        if (result.layer?.unmasked) {
          const unmaskedId = randomUUID();
          const unmaskedBytes = await sharp(result.layer.unmasked, { ignoreIcc: true }).png().toBuffer();
          symbolFiles.push({ id: unmaskedId, bytes: unmaskedBytes });
          extraSettings.unmaskedId = unmaskedId;
        }

        const grid = operation.kind === 'enlargeBoard'
          ? operation.grid
          : (payload.plan?.grid ?? { columns: 5, rows: 3 });
        const opening = operation.kind === 'enlargeBoard'
          ? operation.region
          : (operation.boardOpening ?? defaultSymbolSettings.defaultBoardOpening);
        const cellSize = {
          width: Math.max(32, Math.floor((opening.width * 2) / grid.columns)),
          height: Math.max(32, Math.floor((opening.height * 2) / grid.rows)),
        };

        const rawPieces: {
          index: number;
          rgba: Uint8Array;
          dimensions: Dimensions;
          region: Region;
          touchesEdge?: boolean;
          row?: number;
          column?: number;
        }[] = [];

        let failedLift: { reason: string; places: PlaceDiagnostic[] } | undefined;

        if (operation.kind === 'symbolSheet') {
          const separation = separateSheetSymbols(result.rgba, result.dimensions);
          if (separation.pieces.length === 0) {
            return recordFailure(job, 'Symbol sheet returned no usable pieces.') ?? { kind: 'blocked' };
          }
          for (const piece of separation.pieces) {
            rawPieces.push({
              index: piece.index,
              rgba: piece.rgba,
              dimensions: piece.dimensions,
              region: piece.region,
              touchesEdge: piece.touchesEdge,
            });
          }
          measures = {
            ...baseMeasures,
            symbolCount: separation.pieces.length,
            settingsVersion: SYMBOL_SETTINGS_VERSION,
          };
          extraSettings = {
            ...extraSettings,
            settingsVersion: SYMBOL_SETTINGS_VERSION,
            look: operation.look,
            boardState: operation.boardState,
            symbolNames: operation.symbolNames,
            symbolCount: separation.pieces.length,
            countStatus: separation.countStatus,
            ...(separation.warning && { warning: separation.warning }),
          };
        } else {
          const extraction = extractBoardPlaces(result.rgba, result.dimensions, operation.grid);
          const placeDiagnostics: PlaceDiagnostic[] = extraction.places.map(p => ({
            index: p.index,
            row: p.row,
            column: p.column,
            status: p.status,
          }));
          if (!extraction.canLift) {
            failedLift = {
              reason: extraction.reason ?? 'Board has fewer than 6 usable places and cannot be lifted.',
              places: placeDiagnostics,
            };
          }
          for (const place of extraction.places) {
            if (!place.piece) continue;
            rawPieces.push({
              index: place.index,
              rgba: place.piece.rgba,
              dimensions: place.piece.dimensions,
              region: place.piece.region,
              row: place.row,
              column: place.column,
            });
          }
          measures = {
            ...baseMeasures,
            usablePlaces: extraction.usableCount,
            settingsVersion: SYMBOL_SETTINGS_VERSION,
            places: placeDiagnostics,
          };
          extraSettings = {
            ...extraSettings,
            settingsVersion: SYMBOL_SETTINGS_VERSION,
            grid: operation.grid,
            usableCount: extraction.usableCount,
            places: placeDiagnostics,
          };
        }

        if (rawSource && rawPieces.length > 0) {
          const useNone = operation.kind === 'enlargeBoard' && operation.finishMode === 'none';
          const sceneStats = measureScene(rawSource.rgba, rawSource.dimensions, opening);
          const setStats = measureSymbolSet(rawPieces);
          const finishPlan = useNone
            ? { settingsVersion: SYMBOL_SETTINGS_VERSION, mode: 'none' as const }
            : computeMatchedFinish(sceneStats, setStats);
          measures = {
            ...measures,
            ...('limitsReached' in finishPlan && { limitsReached: [...finishPlan.limitsReached] }),
          };
          extraSettings.finishPlan = z.json().parse(finishPlan);

          const pieceRecords: z.JSONType[] = [];
          for (const piece of rawPieces) {
            const rawId = randomUUID();
            const finishedId = randomUUID();
            const shadowId = randomUUID();
            const rawBytes = await sharp(piece.rgba, { raw: { ...piece.dimensions, channels: 4 } }).png().toBuffer();
            const finishedRgba = applySymbolFinish(piece.rgba, piece.dimensions, finishPlan);
            const fitted = await fitSymbolToCell(finishedRgba, piece.dimensions, cellSize);
            const shadowRgba = createSymbolShadow(fitted.rgba, fitted.dimensions);
            const finishedBytes = await sharp(fitted.rgba, { raw: { ...fitted.dimensions, channels: 4 } }).png().toBuffer();
            const shadowBytes = await sharp(shadowRgba, { raw: { ...fitted.dimensions, channels: 4 } }).png().toBuffer();
            if (operation.kind === 'enlargeBoard') {
              symbolFiles.push(
                { id: rawId, bytes: rawBytes },
                { id: finishedId, bytes: finishedBytes },
                { id: shadowId, bytes: shadowBytes },
              );
            } else {
              symbolFiles.push({ id: rawId, bytes: rawBytes });
              const pieceDims = { width: fitted.dimensions.width, height: fitted.dimensions.height };
              const pieceCrop = {
                source: pieceDims,
                output: pieceDims,
                region: { x: 0, y: 0, ...pieceDims },
              };
              const piecePivot = { x: pieceDims.width / 2, y: pieceDims.height / 2 };
              pieceRegisters.push(
                await store.stagePublication(job.projectId, {
                  variant: {
                    id: finishedId,
                    assetId: finishedId,
                    sourceId: finishedId,
                    pivot: piecePivot,
                    crop: pieceCrop,
                  },
                  prompt: payload.step,
                  provider: result.provider,
                  model: result.model,
                  workflow: result.workflow,
                  references: [],
                  derivatives: [],
                  settings: { step: payload.step, tryIndex, pieceIndex: piece.index, role: 'finished' },
                }, [{ id: finishedId, bytes: finishedBytes }]),
                await store.stagePublication(job.projectId, {
                  variant: {
                    id: shadowId,
                    assetId: shadowId,
                    sourceId: shadowId,
                    pivot: piecePivot,
                    crop: pieceCrop,
                  },
                  prompt: payload.step,
                  provider: result.provider,
                  model: result.model,
                  workflow: result.workflow,
                  references: [],
                  derivatives: [],
                  settings: { step: payload.step, tryIndex, pieceIndex: piece.index, role: 'shadow' },
                }, [{ id: shadowId, bytes: shadowBytes }]),
              );
            }
            pieceRecords.push({
              index: piece.index,
              rawId,
              finishedId,
              shadowId,
              region: piece.region,
              ...(piece.touchesEdge !== undefined && { touchesEdge: piece.touchesEdge }),
              ...(piece.row !== undefined && { row: piece.row }),
              ...(piece.column !== undefined && { column: piece.column }),
            });
          }
          extraSettings.pieces = pieceRecords;
        }

        if (failedLift) {
          const failedVariantId = sheetVariantId;
          const { dimensions, provider, model, workflow, requestId } = result;
          const crop = result.layer?.variant?.crop
            ?? { source: dimensions, output: dimensions, region: { x: 0, y: 0, ...dimensions } };
          const registerFailed = await store.stagePublication(job.projectId, {
            variant: {
              id: failedVariantId,
              assetId: failedVariantId,
              sourceId: failedVariantId,
              pivot: { x: dimensions.width / 2, y: dimensions.height / 2 },
              crop,
            },
            prompt: payload.step,
            provider,
            model,
            workflow,
            references: symbolReferences,
            derivatives: symbolFiles.map(f => f.id),
            settings: { step: payload.step, tryIndex, seed, requestId, ...extraSettings },
          }, [{ id: failedVariantId, bytes: strippedPng }, ...symbolFiles]);
          return recordFailure(job, failedLift.reason, failedLift.places, failedVariantId, tx => {
            registerFailed(tx);
            for (const reg of pieceRegisters) reg(tx);
          }) ?? { kind: 'blocked' };
        }
      }

      const variantId = sheetVariantId;
      const { dimensions, provider, model, workflow, requestId } = result;
      const crop = result.layer?.variant?.crop
        ?? { source: dimensions, output: dimensions, region: { x: 0, y: 0, ...dimensions } };
      const variantSourceId = sourceFileId && result.layer?.variant ? sourceFileId : variantId;
      const extraLayers = operation.kind === 'splitImage' && result.layer?.additionalPictures?.length
        ? await Promise.all(result.layer.additionalPictures.map(async pic => ({
          id: randomUUID(),
          bytes: await sharp(pic.png, { ignoreIcc: true }).png().toBuffer(),
        })))
        : [];
      const register = await store.stagePublication(job.projectId, {
        variant: {
          id: variantId,
          assetId: variantId,
          sourceId: variantSourceId,
          pivot: { x: dimensions.width / 2, y: dimensions.height / 2 },
          crop,
        },
        prompt: 'prompt' in payload.operation ? payload.operation.prompt : payload.step,
        provider,
        model,
        workflow,
        references: symbolReferences,
        derivatives: [...extraLayers.map(l => l.id), ...symbolFiles.map(f => f.id)],
        settings: { step: payload.step, tryIndex, seed, requestId, ...extraSettings },
      }, [{ id: variantId, bytes: strippedPng }, ...extraLayers, ...symbolFiles]);

      const nextTries = [
        ...checkpoint.tries,
        { index: tryIndex, status: 'ready' as const, variantId, seed, measures },
      ];
      const progress = nextTries.length / payload.count;
      const firstJobId = firstStepJobId(job, payload);
      return advance(z.json().parse({ tries: nextTries }), progress, (tx, { projectId, id }) => {
        register(tx);
        for (const reg of pieceRegisters) reg(tx);
        publishResult(tx, projectId, id, {
          kind: 'tries',
          step: payload.step,
          firstJobId,
          tries: nextTries,
        });
      });
    },

    maxStepRetries: () => 0,

    refused: () => ({ kind: 'reject' }),

    exhausted(job) {
      return recordFailure(job, 'The image model did not return a usable picture.');
    },

    canPublish(tx, job) {
      return isAuthorized(tx, job);
    },

    publish: publishStep,

    stopped(tx, job, _now, reason, message) {
      if (wholeGame && reason && message) {
        appendChat(tx, job.projectId, job.id, { kind: 'summary', text: message });
      }
      return 'blocked';
    },
  };
}
