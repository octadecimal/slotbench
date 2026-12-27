import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BuiltScene } from '@slotbench/scene';
import { Artwork, artworkStore } from '../artwork/index.ts';
import type { openDatabase } from '../persistence/src/index.ts';
import { lookupModelLicense, type CommercialUse } from '../provider/licenses.ts';
import { openScene } from '../revisions/index.ts';

const MANIFEST_FILE_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const SOUND_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const ManifestLevel = z.strictObject({
  file: z.string().regex(MANIFEST_FILE_PATTERN),
});

const AssetManifest = z.strictObject({
  $schema: z.string().optional(),
  images: z.record(z.string().min(1), z.strictObject({ levels: z.array(ManifestLevel).length(1) })),
  sounds: z.record(
    z.string().regex(SOUND_ID_PATTERN),
    z.strictObject({ levels: z.array(ManifestLevel).length(1), seconds: z.number().positive() }),
  ),
});
type AssetManifest = z.infer<typeof AssetManifest>;

export type ImageProvenance = {
  readonly id: string;
  readonly file: string;
  readonly models: readonly string[];
  readonly workflows: readonly string[];
  readonly licenses: readonly string[];
  readonly commercialUse: CommercialUse;
  readonly notes: readonly string[];
};

export type ExportSceneOptions = {
  readonly db: ReturnType<typeof openDatabase>;
  readonly dbPath?: string;
  readonly artworkRoot: string;
  readonly scope: { readonly ownerId: string; readonly projectId: string };
  readonly gameDir: string;
  readonly sceneName?: string;
  readonly removeStale?: boolean;
  readonly onBeforeRename?: (targetPath: string) => void | Promise<void>;
};

export type ExportSceneResult = {
  readonly sceneId: string;
  readonly sceneName: string;
  readonly revisionId: string;
  readonly gameJsonUpdated: boolean;
  readonly gameJsonStatus: 'updated' | 'not_found' | 'unresolved_key';
  readonly writtenImages: readonly string[];
  readonly staleImages: readonly string[];
  readonly removedStaleImages: readonly string[];
  readonly provenance: readonly ImageProvenance[];
};

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function validateRelativeManifestPath(file: string) {
  if (!MANIFEST_FILE_PATTERN.test(file) || file.split('/').some(seg => seg === '..' || seg === '.')) {
    throw new Error(`Invalid manifest file path: ${file}`);
  }
}

function normalizeForOverlap(p: string) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function escapesRoot(rel: string) {
  return rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel);
}

function pathsOverlap(a: string, b: string) {
  const na = normalizeForOverlap(a);
  const nb = normalizeForOverlap(b);
  if (na === nb) return true;
  const relAB = relative(na, nb);
  if (relAB && !escapesRoot(relAB)) return true;
  const relBA = relative(nb, na);
  return Boolean(relBA && !escapesRoot(relBA));
}

async function assertSafePath(rootDir: string, relativeParts: readonly string[], expectFile = false) {
  const resolvedRoot = resolve(rootDir);
  let current = resolvedRoot;
  const rootStat = await fs.lstat(current);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Unsafe root directory (symlink or non-directory): ${current}`);
  }
  const realRoot = await fs.realpath(resolvedRoot);
  for (let i = 0; i < relativeParts.length; i++) {
    const part = relativeParts[i]!;
    if (!part || part === '.' || part === '..' || part.includes('/') || part.includes('\\')) {
      throw new Error(`Unsafe path segment: ${part}`);
    }
    current = join(current, part);
    const rel = relative(resolvedRoot, current);
    if (escapesRoot(rel)) {
      throw new Error(`Path escapes target directory: ${current}`);
    }
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink escape detected at: ${current}`);
      }
      const isLast = i === relativeParts.length - 1;
      if (!isLast && !stat.isDirectory()) {
        throw new Error(`Expected directory at: ${current}`);
      }
      if (isLast && expectFile && !stat.isFile()) {
        throw new Error(`Expected regular file at: ${current}`);
      }
      if (stat.isDirectory()) {
        const real = await fs.realpath(current);
        const realRel = relative(realRoot, real);
        if (escapesRoot(realRel)) {
          throw new Error(`Directory resolves outside target root: ${current}`);
        }
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        continue;
      }
      throw error;
    }
  }
  return current;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectUsedImageIds(scene: BuiltScene): string[] {
  const usedVariantIds = new Set<string>();
  for (const el of scene.hierarchy.elements) {
    if ('variantId' in el) usedVariantIds.add(el.variantId);
  }
  for (const vid of Object.values(scene.layouts.portrait?.pictures ?? {})) {
    usedVariantIds.add(vid);
  }
  for (const look of scene.looks ?? []) {
    for (const vid of Object.values(look.pictures ?? {})) usedVariantIds.add(vid);
    for (const vid of Object.values(look.portraitPictures ?? {})) usedVariantIds.add(vid);
    for (const sym of look.symbols ?? []) {
      if (sym.variantId !== undefined) usedVariantIds.add(sym.variantId);
      if (sym.shadowVariantId !== undefined) usedVariantIds.add(sym.shadowVariantId);
    }
  }
  for (const sym of scene.symbols ?? []) {
    usedVariantIds.add(sym.variantId);
    if (sym.shadow) usedVariantIds.add(sym.shadow.variantId);
  }
  for (const fit of scene.animation?.fitted ?? []) {
    usedVariantIds.add(fit.variant);
    if (fit.kept !== undefined) usedVariantIds.add(fit.kept);
  }

  const variantsById = new Map(scene.variants.map(v => [v.id, v]));
  const imageIds = new Set<string>();
  for (const vid of usedVariantIds) {
    imageIds.add(vid);
    const v = variantsById.get(vid);
    if (v) {
      if (v.maskId !== undefined) imageIds.add(v.maskId);
      if (v.effects) {
        imageIds.add(v.effects.shadow);
        imageIds.add(v.effects.glow);
      }
    }
  }
  if (scene.grid.maskId !== undefined) imageIds.add(scene.grid.maskId);
  for (const pic of scene.animation?.pictures ?? []) imageIds.add(pic);

  return [...imageIds].sort();
}

function findSceneRevisionSpan(rawText: string, sceneKey: string): { start: number; end: number } | undefined {
  let pos = 0;
  const len = rawText.length;

  const skipWs = () => {
    while (pos < len && (rawText[pos] === ' ' || rawText[pos] === '\t' || rawText[pos] === '\n' || rawText[pos] === '\r')) {
      pos++;
    }
  };

  const readString = (): { start: number; end: number; value: string } => {
    const start = pos;
    pos++; // skip opening quote
    while (pos < len) {
      const ch = rawText[pos]!;
      if (ch === '\\') {
        pos += 2;
      } else if (ch === '"') {
        pos++;
        const raw = rawText.slice(start, pos);
        return { start, end: pos, value: String(JSON.parse(raw)) };
      } else {
        pos++;
      }
    }
    throw new Error('Unterminated JSON string');
  };

  const skipValue = () => {
    skipWs();
    const ch = rawText[pos];
    if (ch === '"') {
      readString();
      return;
    }
    if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']';
      pos++;
      skipWs();
      if (rawText[pos] === close) {
        pos++;
        return;
      }
      while (pos < len) {
        if (ch === '{') {
          skipWs();
          readString();
          skipWs();
          pos++; // ':'
        }
        skipValue();
        skipWs();
        if (rawText[pos] === ',') {
          pos++;
        } else if (rawText[pos] === close) {
          pos++;
          return;
        } else {
          break;
        }
      }
      return;
    }
    while (pos < len && !',}] \t\n\r'.includes(rawText[pos]!)) pos++;
  };

  const scanObject = (onEntry: (key: string) => boolean | void) => {
    skipWs();
    if (rawText[pos] !== '{') return;
    pos++;
    skipWs();
    if (rawText[pos] === '}') {
      pos++;
      return;
    }
    while (pos < len) {
      skipWs();
      const key = readString();
      skipWs();
      if (rawText[pos] !== ':') return;
      pos++;
      skipWs();
      const handled = onEntry(key.value);
      if (handled === true) return;
      skipWs();
      if (rawText[pos] === ',') {
        pos++;
      } else if (rawText[pos] === '}') {
        pos++;
        return;
      } else {
        return;
      }
    }
  };

  let result: { start: number; end: number } | undefined;
  scanObject(rootKey => {
    if (rootKey !== 'scenes') {
      skipValue();
      return;
    }
    scanObject(sKey => {
      if (sKey !== sceneKey) {
        skipValue();
        return;
      }
      scanObject(propKey => {
        if (propKey !== 'revision') {
          skipValue();
          return;
        }
        if (rawText[pos] === '"') {
          const span = readString();
          result = { start: span.start, end: span.end };
          return true;
        }
        skipValue();
      });
      return true;
    });
    return true;
  });
  return result;
}

function replaceSceneRevisionInRawGameJson(
  rawText: string,
  sceneKey: string,
  newRevision: string,
  originalParsed: Record<string, unknown>,
): string | undefined {
  const span = findSceneRevisionSpan(rawText, sceneKey);
  if (!span) return undefined;
  const candidate = rawText.slice(0, span.start) + JSON.stringify(newRevision) + rawText.slice(span.end);
  const parsed: unknown = JSON.parse(candidate);
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.scenes)) return undefined;
  const entry = parsed.scenes[sceneKey];
  if (!isPlainRecord(entry) || entry.revision !== newRevision) return undefined;
  const origScenes = originalParsed.scenes;
  if (!isPlainRecord(origScenes)) return undefined;
  const origEntry = origScenes[sceneKey];
  const restored = {
    ...parsed,
    scenes: {
      ...parsed.scenes,
      [sceneKey]: isPlainRecord(origEntry) ? { ...entry, revision: origEntry.revision } : origEntry,
    },
  };
  if (!isDeepStrictEqual(restored, originalParsed)) return undefined;
  return candidate;
}

/**
 * Export a built Scenaria scene and its referenced artwork into a Mechanaria game folder.
 * Validates all source artwork, paths, symlinks, hardlinks, and collisions before modifying anything.
 */
export async function exportScene(options: ExportSceneOptions): Promise<ExportSceneResult> {
  const { db, artworkRoot, scope, gameDir, removeStale = false } = options;

  // Check overlapping directories before any read/write
  const realGameDir = await fs.realpath(resolve(gameDir));
  const realArtworkRoot = await fs.realpath(resolve(artworkRoot));
  if (pathsOverlap(realGameDir, realArtworkRoot)) {
    throw new Error('Game directory overlaps the artwork directory');
  }
  if (options.dbPath !== undefined) {
    const realDbPath = await fs.realpath(resolve(options.dbPath));
    if (pathsOverlap(realGameDir, realDbPath)) {
      throw new Error('Game directory overlaps the database path');
    }
  }

  // 1. Read and validate scene, lineage, and project artwork files from database (read-only)
  const { scene, imageIds, artworkFilesMap, lineageById } = db.read(tx => {
    const opened = openScene(tx, scope);
    if (opened.scene.state !== 'built') {
      throw new Error(`Scene ${opened.scene.sceneId} is not built`);
    }
    const parsed = BuiltScene.parse(opened.scene);
    const ids = collectUsedImageIds(parsed);

    const filesMap = new Map<string, { format: string; sha256: string }>();
    for (const row of tx.all('SELECT id, format, sha256 FROM artwork_files WHERE project = ?', scope.projectId)) {
      filesMap.set(String(row.id), { format: String(row.format), sha256: String(row.sha256) });
    }

    const records: Artwork[] = [];
    for (const row of tx.all('SELECT record FROM artwork_variants WHERE project = ?', scope.projectId)) {
      records.push(Artwork.parse(JSON.parse(String(row.record))));
    }

    const byFileId = new Map<string, Artwork[]>();
    const addFileLink = (fid: string | undefined, rec: Artwork) => {
      if (!fid) return;
      const list = byFileId.get(fid) ?? [];
      list.push(rec);
      byFileId.set(fid, list);
    };
    const bySplitId = new Map<string, Artwork[]>();

    for (const rec of records) {
      addFileLink(rec.variant.id, rec);
      addFileLink(rec.variant.maskId, rec);
      addFileLink(rec.variant.effects?.shadow, rec);
      addFileLink(rec.variant.effects?.glow, rec);
      for (const deriv of rec.derivatives) addFileLink(deriv, rec);
      const splitId = rec.settings.split;
      if (typeof splitId === 'string') {
        const list = bySplitId.get(splitId) ?? [];
        list.push(rec);
        bySplitId.set(splitId, list);
      }
    }

    const lineageMap = new Map<string, { models: string[]; workflows: string[] }>();
    for (const id of ids) {
      const queue = [id];
      const visitedIds = new Set<string>();
      const visitedRecords = new Set<Artwork>();
      const models = new Set<string>();
      const workflows = new Set<string>();

      while (queue.length > 0) {
        const currentId = queue.shift()!;
        if (visitedIds.has(currentId)) continue;
        visitedIds.add(currentId);
        for (const rec of byFileId.get(currentId) ?? []) {
          if (visitedRecords.has(rec)) continue;
          visitedRecords.add(rec);
          models.add(rec.model);
          for (const key of ['segmenter', 'controlNet', 'checkpoint', 'unet', 'model'] as const) {
            const aux = rec.settings[key];
            if (typeof aux === 'string' && aux.length > 0) models.add(aux);
          }
          workflows.add(`${rec.workflow.id}/${rec.workflow.version}`);
          queue.push(rec.variant.id, rec.variant.sourceId);
          if (rec.variant.maskId) queue.push(rec.variant.maskId);
          for (const ref of rec.references) queue.push(ref);
          const splitId = rec.settings.split;
          if (typeof splitId === 'string') {
            for (const sibling of bySplitId.get(splitId) ?? []) {
              if (!visitedRecords.has(sibling)) {
                queue.push(sibling.variant.id);
              }
            }
          }
        }
      }

      lineageMap.set(id, {
        models: [...models].sort(),
        workflows: [...workflows].sort(),
      });
    }

    return { scene: parsed, imageIds: ids, artworkFilesMap: filesMap, lineageById: lineageMap };
  });

  // 2. Read and verify every required image from artworkStore before touching gameDir
  const store = artworkStore(db, artworkRoot);
  const loadedImages = new Map<string, { format: 'png' | 'jpeg' | 'webp'; bytes: Buffer; manifestFile: string }>();
  for (const id of imageIds) {
    const file = await store.read(scope.projectId, id);
    const manifestFile = `images/${id}.${file.format}`;
    validateRelativeManifestPath(manifestFile);
    loadedImages.set(id, { format: file.format, bytes: file.bytes, manifestFile });
  }

  // 3. Validate target paths, regular files, symlinks, existing manifest.json, and game.json
  const assetsDir = await assertSafePath(gameDir, ['assets']);
  await assertSafePath(gameDir, ['assets', 'images']);
  const sceneJsonPath = await assertSafePath(gameDir, ['scene', 'scene.json'], true);
  const manifestPath = await assertSafePath(gameDir, ['assets', 'manifest.json'], true);
  const gameJsonPath = await assertSafePath(gameDir, ['game.json'], true);

  let existingManifest: AssetManifest = { images: {}, sounds: {} };
  let protoImageEntry: { levels: { file: string }[] } | undefined;
  try {
    const rawManifest = await fs.readFile(manifestPath, 'utf8');
    const parsedRaw: unknown = JSON.parse(rawManifest);
    if (isPlainRecord(parsedRaw) && isPlainRecord(parsedRaw.images) && Object.hasOwn(parsedRaw.images, '__proto__')) {
      protoImageEntry = z.strictObject({ levels: z.array(ManifestLevel).length(1) }).parse(parsedRaw.images['__proto__']);
    }
    existingManifest = AssetManifest.parse(parsedRaw);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }

  const existingImageEntries: [string, { levels: { file: string }[] }][] = Object.entries(existingManifest.images);
  if (protoImageEntry !== undefined) {
    existingImageEntries.push(['__proto__', protoImageEntry]);
  }

  for (const [, entry] of existingImageEntries) {
    const file = entry.levels[0]!.file;
    validateRelativeManifestPath(file);
    await assertSafePath(gameDir, ['assets', ...file.split('/')], true);
  }
  for (const entry of Object.values(existingManifest.sounds)) {
    const file = entry.levels[0]!.file;
    validateRelativeManifestPath(file);
    await assertSafePath(gameDir, ['assets', ...file.split('/')], true);
  }

  for (const [id, img] of loadedImages) {
    const targetParts = img.manifestFile.split('/');
    const targetPath = await assertSafePath(gameDir, ['assets', ...targetParts], true);
    const prior = existingManifest.images[id];
    if (prior) {
      const priorFile = prior.levels[0]!.file;
      if (priorFile !== img.manifestFile) {
        throw new Error(
          `Name collision for image "${id}": manifest already maps it to "${priorFile}" instead of "${img.manifestFile}"`,
        );
      }
    }
    try {
      const existingBytes = await fs.readFile(targetPath);
      if (!existingBytes.equals(img.bytes)) {
        throw new Error(
          `Name collision for image "${id}": file "${img.manifestFile}" already exists with different contents`,
        );
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
  }

  // Read game.json if present and resolve existing scene key
  let rawGameJson: string | undefined;
  let existingGameJson: Record<string, unknown> | undefined;
  let targetGameSceneKey: string | undefined;
  try {
    rawGameJson = await fs.readFile(gameJsonPath, 'utf8');
    const parsedGame: unknown = JSON.parse(rawGameJson);
    if (!isPlainRecord(parsedGame) || !isPlainRecord(parsedGame.scenes)) {
      throw new Error('game.json must be a JSON object with a scenes object');
    }
    existingGameJson = parsedGame;
    const scenesObj = parsedGame.scenes;
    const sceneKeys = Object.keys(scenesObj);
    if (options.sceneName !== undefined) {
      if (Object.hasOwn(scenesObj, options.sceneName)) {
        targetGameSceneKey = options.sceneName;
      }
    } else if (Object.hasOwn(scenesObj, scene.sceneId)) {
      targetGameSceneKey = scene.sceneId;
    } else if (sceneKeys.length === 1) {
      targetGameSceneKey = sceneKeys[0]!;
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }

  // 4. Compute manifest updates and prove ownership of stale entries before deletion
  const usedIdSet = new Set(imageIds);
  const staleImages = existingImageEntries
    .map(([id]) => id)
    .filter(id => !usedIdSet.has(id))
    .sort();

  const nextImagesMap = new Map<string, { levels: { file: string }[] }>();
  const removedStaleImages: string[] = [];

  for (const [id, entry] of existingImageEntries) {
    if (usedIdSet.has(id)) continue;
    const file = entry.levels[0]!.file;
    const ownedRecord = artworkFilesMap.get(id);
    let provenOwned = false;
    if (removeStale && ownedRecord && file === `images/${id}.${ownedRecord.format}`) {
      const candidatePath = join(assetsDir, ...file.split('/'));
      try {
        const stat = await fs.lstat(candidatePath);
        if (stat.isFile() && !stat.isSymbolicLink()) {
          const diskBytes = await fs.readFile(candidatePath);
          if (sha256(diskBytes) === ownedRecord.sha256) {
            provenOwned = true;
          }
        }
      } catch {
        provenOwned = false;
      }
    }
    if (provenOwned) {
      removedStaleImages.push(id);
    } else {
      nextImagesMap.set(id, entry);
    }
  }
  for (const [id, img] of loadedImages) {
    nextImagesMap.set(id, { levels: [{ file: img.manifestFile }] });
  }

  // Case-insensitive collision check across all kept manifest paths
  const seenLowerPaths = new Map<string, string>();
  const checkCasePath = (file: string) => {
    const lower = file.toLowerCase();
    const prev = seenLowerPaths.get(lower);
    if (prev !== undefined && prev !== file) {
      throw new Error(`Case-insensitive path collision between "${prev}" and "${file}"`);
    }
    seenLowerPaths.set(lower, file);
  };
  for (const entry of nextImagesMap.values()) checkCasePath(entry.levels[0]!.file);
  for (const entry of Object.values(existingManifest.sounds)) checkCasePath(entry.levels[0]!.file);

  // Use Object.fromEntries so keys such as "__proto__" remain own enumerable properties.
  const sortedImages = Object.fromEntries(
    [...nextImagesMap.keys()].sort().map(id => [id, nextImagesMap.get(id)!]),
  ) as AssetManifest['images'];

  const sortedSounds = Object.fromEntries(
    Object.keys(existingManifest.sounds).sort().map(id => [id, existingManifest.sounds[id]!]),
  ) as AssetManifest['sounds'];

  const nextManifest: AssetManifest = {
    ...(existingManifest.$schema !== undefined ? { $schema: existingManifest.$schema } : {}),
    images: sortedImages,
    sounds: sortedSounds,
  };

  const keptFilesLower = new Set<string>([
    ...Object.values(nextManifest.images).map(e => e.levels[0]!.file.toLowerCase()),
    ...Object.values(nextManifest.sounds).map(e => e.levels[0]!.file.toLowerCase()),
  ]);
  const filesToUnlink: string[] = [];
  for (const id of removedStaleImages) {
    const file = existingManifest.images[id]!.levels[0]!.file;
    if (!keptFilesLower.has(file.toLowerCase())) {
      filesToUnlink.push(join(assetsDir, ...file.split('/')));
    }
  }

  // Prepare updated game.json content if updating
  let nextGameJsonText: string | undefined;
  if (existingGameJson && rawGameJson !== undefined && targetGameSceneKey !== undefined) {
    const scenesObj = existingGameJson.scenes;
    if (!isPlainRecord(scenesObj)) {
      throw new Error('game.json must contain a scenes object');
    }
    const existingEntry = scenesObj[targetGameSceneKey];
    const targeted = replaceSceneRevisionInRawGameJson(rawGameJson, targetGameSceneKey, scene.revisionId, existingGameJson);
    if (targeted !== undefined) {
      nextGameJsonText = targeted;
    } else {
      const updatedEntry = isPlainRecord(existingEntry)
        ? { ...existingEntry, revision: scene.revisionId }
        : { revision: scene.revisionId };
      nextGameJsonText = JSON.stringify({
        ...existingGameJson,
        scenes: { ...scenesObj, [targetGameSceneKey]: updatedEntry },
      }, null, 2) + '\n';
    }
  }

  const gameJsonStatus: ExportSceneResult['gameJsonStatus'] = nextGameJsonText !== undefined
    ? 'updated'
    : existingGameJson !== undefined
      ? 'unresolved_key'
      : 'not_found';

  // Verify writability of all existing targets and deepest existing ancestor directories before staging
  const assertWritableTarget = async (targetPath: string) => {
    try {
      await fs.access(targetPath, fs.constants.W_OK);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        let dir = dirname(targetPath);
        for (;;) {
          try {
            await fs.access(dir, fs.constants.W_OK);
            return;
          } catch (dirErr) {
            if (dirErr instanceof Error && 'code' in dirErr && dirErr.code === 'ENOENT') {
              const parent = dirname(dir);
              if (parent === dir) return;
              dir = parent;
              continue;
            }
            throw dirErr;
          }
        }
      }
      throw error;
    }
  };

  for (const img of loadedImages.values()) {
    await assertWritableTarget(join(assetsDir, ...img.manifestFile.split('/')));
  }
  await assertWritableTarget(manifestPath);
  await assertWritableTarget(sceneJsonPath);
  if (nextGameJsonText !== undefined) {
    await assertWritableTarget(gameJsonPath);
  }

  // 5. Stage all temp files first, then atomically rename into place with rollback on failure
  await fs.mkdir(join(gameDir, 'scene'), { recursive: true });
  await fs.mkdir(join(assetsDir, 'images'), { recursive: true });

  const staged: { tmp: string; target: string; priorBytes: Buffer | undefined }[] = [];
  const stageFile = async (target: string, content: Buffer | string) => {
    let priorBytes: Buffer | undefined;
    try {
      priorBytes = await fs.readFile(target);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
    const tmp = join(dirname(target), `.export-tmp-${randomUUID()}`);
    await fs.writeFile(tmp, content);
    staged.push({ tmp, target, priorBytes });
  };

  const completed: { target: string; priorBytes: Buffer | undefined }[] = [];
  try {
    const writtenImages: string[] = [];
    for (const id of imageIds) {
      const img = loadedImages.get(id)!;
      const targetPath = join(assetsDir, ...img.manifestFile.split('/'));
      await stageFile(targetPath, img.bytes);
      writtenImages.push(img.manifestFile);
    }

    await stageFile(manifestPath, Buffer.from(JSON.stringify(nextManifest, null, 2) + '\n', 'utf8'));
    await stageFile(sceneJsonPath, Buffer.from(JSON.stringify(scene, null, 2) + '\n', 'utf8'));
    if (nextGameJsonText !== undefined) {
      await stageFile(gameJsonPath, Buffer.from(nextGameJsonText, 'utf8'));
    }

    try {
      for (const item of staged) {
        if (options.onBeforeRename) {
          await options.onBeforeRename(item.target);
        }
        await fs.rename(item.tmp, item.target);
        completed.push({ target: item.target, priorBytes: item.priorBytes });
      }
      staged.length = 0;
    } catch (renameError) {
      for (let i = completed.length - 1; i >= 0; i--) {
        const entry = completed[i]!;
        if (entry.priorBytes !== undefined) {
          const rollbackTmp = join(dirname(entry.target), `.export-rollback-${randomUUID()}`);
          await fs.writeFile(rollbackTmp, entry.priorBytes).catch(() => undefined);
          await fs.rename(rollbackTmp, entry.target).catch(() => undefined);
        } else {
          await fs.unlink(entry.target).catch(() => undefined);
        }
      }
      throw renameError;
    }

    for (const filePath of filesToUnlink) {
      try {
        await fs.unlink(filePath);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw error;
        }
      }
    }

    const provenance: ImageProvenance[] = imageIds.map(id => {
      const info = lineageById.get(id) ?? { models: [], workflows: [] };
      const models = info.models.length > 0 ? info.models : ['unknown'];
      const workflows = info.workflows.length > 0 ? info.workflows : ['unknown'];
      const licenseInfos = models.map(m => lookupModelLicense(m));
      const nonLocal = licenseInfos.filter(l => l.model !== 'none' && l.model !== 'mask-composite');

      let commercialUse: CommercialUse;
      if (nonLocal.length === 0) {
        commercialUse = 'not checked';
      } else if (nonLocal.some(l => l.commercialUse === 'no')) {
        commercialUse = 'no';
      } else if (nonLocal.some(l => l.commercialUse === 'not checked')) {
        commercialUse = 'not checked';
      } else {
        commercialUse = 'yes';
      }

      const licenses = [...new Set(licenseInfos.map(l => l.license))];
      const notes = [...new Set(licenseInfos.flatMap(l => l.note ? [l.note] : []))];
      return {
        id,
        file: loadedImages.get(id)!.manifestFile,
        models,
        workflows,
        licenses,
        commercialUse,
        notes,
      };
    });

    return {
      sceneId: scene.sceneId,
      sceneName: targetGameSceneKey ?? options.sceneName ?? scene.sceneId,
      revisionId: scene.revisionId,
      gameJsonUpdated: nextGameJsonText !== undefined,
      gameJsonStatus,
      writtenImages,
      staleImages,
      removedStaleImages: removedStaleImages.sort(),
      provenance,
    };
  } finally {
    for (const { tmp } of staged) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
    }
  }
}
