import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import prettier from 'prettier';
import { z } from 'zod';
import { BuiltScene } from '@slotbench/scene';
import { Artwork, artworkStore } from '../artwork/index.ts';
import type { openDatabase } from '../persistence/src/index.ts';
import { lookupModelLicense, type CommercialUse } from '../provider/licenses.ts';
import { openScene } from '../revisions/index.ts';

const execFileAsync = promisify(execFile);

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

const GameSceneEntry = z.object({
  revision: z.string().min(1),
}).loose();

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
  readonly onBeforeWrite?: (targetPath: string) => void | Promise<void>;
};

export type ExportSceneResult = {
  readonly sceneId: string;
  readonly sceneName: string;
  readonly revisionId: string;
  readonly gameJsonUpdated: boolean;
  readonly gameJsonStatus: 'updated' | 'not_found' | 'unresolved_key';
  readonly referencedImages: readonly string[];
  readonly writtenImages: readonly string[];
  readonly staleImages: readonly string[];
  readonly unreferencedFiles: readonly string[];
  readonly provenance: readonly ImageProvenance[];
};

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function readUtf8Strict(filePath: string): Promise<string> {
  const bytes = await fs.readFile(filePath);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

async function formatJsonPrettier(value: unknown): Promise<string> {
  return prettier.format(JSON.stringify(value), { parser: 'json', endOfLine: 'auto' });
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

async function resolveExistingOrParent(target: string): Promise<string> {
  const resolved = resolve(target);
  try {
    return await fs.realpath(resolved);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
    const parent = dirname(resolved);
    if (parent === resolved) return resolved;
    const realParent = await resolveExistingOrParent(parent);
    return join(realParent, resolved.slice(parent.length).replace(/^[/\\]+/, ''));
  }
}

/** Verify that gameDir, artworkRoot, and optional dbPath are pairwise disjoint before opening DB. */
export async function assertDisjointPaths(gameDir: string, artworkRoot: string, dbPath?: string) {
  const realGameDir = await resolveExistingOrParent(gameDir);
  const realArtworkRoot = await resolveExistingOrParent(artworkRoot);
  if (pathsOverlap(realGameDir, realArtworkRoot)) {
    throw new Error('Game directory overlaps the artwork directory');
  }
  if (dbPath !== undefined) {
    const realDbPath = await resolveExistingOrParent(dbPath);
    if (pathsOverlap(realGameDir, realDbPath)) {
      throw new Error('Game directory overlaps the database path');
    }
    if (pathsOverlap(realArtworkRoot, realDbPath)) {
      throw new Error('Database path overlaps the artwork directory');
    }
  }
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

function collectAuxModels(value: unknown, models: Set<string>, depth = 0) {
  if (depth > 4 || !isPlainRecord(value)) return;
  for (const key of ['segmenter', 'controlNet', 'checkpoint', 'unet', 'model'] as const) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.length > 0) {
      models.add(candidate);
    }
  }
  if (isPlainRecord(value.settings)) {
    collectAuxModels(value.settings, models, depth + 1);
  }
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
    while (
      pos < len &&
      (rawText[pos] === ' ' || rawText[pos] === '\t' || rawText[pos] === '\n' || rawText[pos] === '\r' ||
        (pos === 0 && rawText[pos] === '\uFEFF'))
    ) {
      pos++;
    }
  };

  const readString = (): { start: number; end: number; value: string } => {
    const start = pos;
    pos++;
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
          pos++;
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
  const parsed: unknown = JSON.parse(candidate.replace(/^\uFEFF/, ''));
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

async function assertCleanGitTargets(gameDir: string, targetPaths: readonly string[]) {
  let repoRoot: string;
  try {
    const { stdout } = await execFileAsync('git', ['-C', gameDir, 'rev-parse', '--show-toplevel']);
    repoRoot = stdout.trim();
  } catch (error) {
    throw new Error(`Game directory must be inside a Git repository: ${gameDir}`, { cause: error });
  }
  if (!repoRoot) {
    throw new Error(`Game directory must be inside a Git repository: ${gameDir}`);
  }

  const realRepoRoot = await fs.realpath(repoRoot);
  const realGameDir = await fs.realpath(resolve(gameDir));
  const relTargets = targetPaths.map(target => {
    const relFromGame = relative(resolve(gameDir), resolve(target));
    const realTarget = join(realGameDir, relFromGame);
    return relative(realRepoRoot, realTarget).replace(/\\/g, '/');
  });

  if (relTargets.length === 0) return;

  // 1. Refuse ignored destinations (even if absent or identical on disk)
  const ignoredPaths: string[] = [];
  for (const relPath of relTargets) {
    try {
      await execFileAsync('git', ['-C', realRepoRoot, 'check-ignore', '-q', '--', relPath]);
      ignoredPaths.push(relPath);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 1)) {
        throw new Error(`Git ignore check failed for ${relPath}`, { cause: error });
      }
    }
  }
  if (ignoredPaths.length > 0) {
    throw new Error(`Refusing export because target files are ignored by Git: ${ignoredPaths.join(', ')}`);
  }

  // 2. Refuse modified, untracked, or staged (including staged deletion) destinations.
  // Use :(icase,literal) pathspecs when core.ignorecase=true so mixed-case paths like Scene/scene.json are caught.
  let ignoreCase = false;
  try {
    const { stdout: icaseOut } = await execFileAsync('git', ['-C', realRepoRoot, 'config', '--bool', '--get', 'core.ignorecase']);
    ignoreCase = icaseOut.trim() === 'true';
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 1)) {
      throw new Error('Git core.ignorecase check failed', { cause: error });
    }
  }
  const pathspecs = ignoreCase ? relTargets.map(p => `:(icase,literal)${p}`) : relTargets;

  const { stdout: statusOut } = await execFileAsync('git', [
    '-C',
    realRepoRoot,
    'status',
    '--porcelain',
    '--untracked-files=all',
    '--',
    ...pathspecs,
  ]);
  if (statusOut.trim().length > 0) {
    throw new Error(`Refusing export because target files in Git game folder are dirty, staged, or untracked:\n${statusOut.trim()}`);
  }

  const { stdout: stagedOut } = await execFileAsync('git', [
    '-C',
    realRepoRoot,
    'diff',
    '--cached',
    '--name-only',
    '--',
    ...pathspecs,
  ]);
  if (stagedOut.trim().length > 0) {
    throw new Error(`Refusing export because target files have staged Git changes:\n${stagedOut.trim()}`);
  }
}

/**
 * Export a built Scenaria scene and its referenced artwork into a clean Git Mechanaria game folder.
 * Validates all source artwork, paths, symlinks, Git state, and collisions before writing.
 * Publishes assets/manifest.json last so an interrupted write keeps prior manifest references valid.
 */
export async function exportScene(options: ExportSceneOptions): Promise<ExportSceneResult> {
  const { db, artworkRoot, scope, gameDir } = options;

  await assertDisjointPaths(gameDir, artworkRoot, options.dbPath);

  // 1. Read and validate scene, lineage, and project artwork files from database (read-only)
  const { scene, imageIds, artworkFilesMap, ownedDigests, lineageById } = db.read(tx => {
    const opened = openScene(tx, scope);
    if (opened.scene.state !== 'built') {
      throw new Error(`Scene ${opened.scene.sceneId} is not built`);
    }
    const parsed = BuiltScene.parse(opened.scene);
    if (parsed.night !== undefined) {
      throw new Error('Cannot export a scene with Night enabled to Mechanaria. Return the scene to Day before exporting.');
    }
    const ids = collectUsedImageIds(parsed);

    const filesMap = new Map<string, { batch: string; format: string; sha256: string }>();
    const digests = new Set<string>();
    for (const row of tx.all('SELECT id, batch, format, sha256 FROM artwork_files WHERE project = ?', scope.projectId)) {
      const digest = String(row.sha256);
      filesMap.set(String(row.id), {
        batch: String(row.batch),
        format: String(row.format),
        sha256: digest,
      });
      digests.add(digest);
    }

    const records: Artwork[] = [];
    for (const row of tx.all('SELECT record FROM artwork_variants WHERE project = ?', scope.projectId)) {
      records.push(Artwork.parse(JSON.parse(String(row.record))));
    }

    const creatorsByFileId = new Map<string, Artwork[]>();
    const addCreator = (fid: string | undefined, rec: Artwork) => {
      if (!fid) return;
      const list = creatorsByFileId.get(fid) ?? [];
      list.push(rec);
      creatorsByFileId.set(fid, list);
    };
    const bySplitId = new Map<string, Artwork[]>();

    for (const rec of records) {
      const recBatch = filesMap.get(rec.variant.id)?.batch;
      addCreator(rec.variant.id, rec);
      if (rec.variant.maskId && filesMap.get(rec.variant.maskId)?.batch === recBatch) {
        addCreator(rec.variant.maskId, rec);
      }
      if (rec.variant.effects) {
        if (filesMap.get(rec.variant.effects.shadow)?.batch === recBatch) {
          addCreator(rec.variant.effects.shadow, rec);
        }
        if (filesMap.get(rec.variant.effects.glow)?.batch === recBatch) {
          addCreator(rec.variant.effects.glow, rec);
        }
      }
      for (const deriv of rec.derivatives) {
        if (filesMap.get(deriv)?.batch === recBatch) {
          addCreator(deriv, rec);
        }
      }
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
        for (const rec of creatorsByFileId.get(currentId) ?? []) {
          if (visitedRecords.has(rec)) continue;
          visitedRecords.add(rec);
          models.add(rec.model);
          collectAuxModels(rec.settings, models);
          workflows.add(`${rec.workflow.id}/${rec.workflow.version}`);
          queue.push(rec.variant.id, rec.variant.sourceId);
          if (rec.variant.maskId) queue.push(rec.variant.maskId);
          for (const ref of rec.references) queue.push(ref);
          if (typeof rec.settings.fill === 'string') {
            queue.push(rec.settings.fill);
          }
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

    return { scene: parsed, imageIds: ids, artworkFilesMap: filesMap, ownedDigests: digests, lineageById: lineageMap };
  });

  // 2. Read and verify every required image from artworkStore before touching gameDir
  const store = artworkStore(db, artworkRoot);
  const loadedImages = new Map<string, { format: 'png' | 'jpeg' | 'webp'; bytes: Buffer; sha256: string; manifestFile: string }>();
  for (const id of imageIds) {
    const file = await store.read(scope.projectId, id);
    const digest = sha256(file.bytes);
    const manifestFile = `images/${digest}.${file.format}`;
    validateRelativeManifestPath(manifestFile);
    loadedImages.set(id, { format: file.format, bytes: file.bytes, sha256: digest, manifestFile });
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
    const rawManifest = await readUtf8Strict(manifestPath);
    const parsedRaw: unknown = JSON.parse(rawManifest.replace(/^\uFEFF/, ''));
    if (isPlainRecord(parsedRaw) && isPlainRecord(parsedRaw.sounds) && Object.hasOwn(parsedRaw.sounds, '__proto__')) {
      throw new Error('Invalid sound id "__proto__" in assets/manifest.json');
    }
    if (isPlainRecord(parsedRaw) && isPlainRecord(parsedRaw.images) && Object.hasOwn(parsedRaw.images, '__proto__')) {
      protoImageEntry = z.strictObject({ levels: z.array(ManifestLevel).length(1) }).parse(parsedRaw.images['__proto__']);
    }
    existingManifest = AssetManifest.parse(parsedRaw);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }

  const existingImagesMap = new Map<string, { levels: { file: string }[] }>(Object.entries(existingManifest.images));
  if (protoImageEntry !== undefined) {
    existingImagesMap.set('__proto__', protoImageEntry);
  }

  for (const entry of existingImagesMap.values()) {
    const file = entry.levels[0]!.file;
    validateRelativeManifestPath(file);
    await assertSafePath(gameDir, ['assets', ...file.split('/')], true);
  }
  for (const entry of Object.values(existingManifest.sounds)) {
    const file = entry.levels[0]!.file;
    validateRelativeManifestPath(file);
    await assertSafePath(gameDir, ['assets', ...file.split('/')], true);
  }

  const imageTargets: string[] = [];
  const existingImageMatches = new Set<string>();
  const replacedOwnedFiles: string[] = [];
  for (const [id, img] of loadedImages) {
    const targetParts = img.manifestFile.split('/');
    const targetPath = await assertSafePath(gameDir, ['assets', ...targetParts], true);
    imageTargets.push(targetPath);

    const prior = existingImagesMap.get(id);
    if (prior) {
      const priorFile = prior.levels[0]!.file;
      if (priorFile !== img.manifestFile) {
        let ownedPrior = false;
        try {
          const priorPath = await assertSafePath(gameDir, ['assets', ...priorFile.split('/')], true);
          const priorBytes = await fs.readFile(priorPath);
          if (ownedDigests.has(sha256(priorBytes))) {
            ownedPrior = true;
          }
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
            throw error;
          }
        }
        if (!ownedPrior) {
          throw new Error(
            `Name collision for image "${id}": manifest already maps it to "${priorFile}" instead of "${img.manifestFile}"`,
          );
        }
        replacedOwnedFiles.push(priorFile);
      }
    }

    try {
      const existingBytes = await fs.readFile(targetPath);
      if (!existingBytes.equals(img.bytes)) {
        throw new Error(
          `Name collision for image "${id}": file "${img.manifestFile}" already exists with different contents`,
        );
      }
      existingImageMatches.add(id);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
  }

  // Read game.json if present and validate only schemaVersion === 1, scenes object, and chosen scene entry.
  let rawGameJson: string | undefined;
  let existingGameJson: Record<string, unknown> | undefined;
  let targetGameSceneKey: string | undefined;
  try {
    rawGameJson = await readUtf8Strict(gameJsonPath);
    const parsedGame: unknown = JSON.parse(rawGameJson.replace(/^\uFEFF/, ''));
    if (!isPlainRecord(parsedGame) || parsedGame.schemaVersion !== 1 || !isPlainRecord(parsedGame.scenes)) {
      throw new Error('game.json must be a JSON object with schemaVersion 1 and a scenes object');
    }
    existingGameJson = parsedGame;
    const scenesObj = parsedGame.scenes;
    if (options.sceneName !== undefined) {
      if (Object.hasOwn(scenesObj, options.sceneName)) {
        targetGameSceneKey = options.sceneName;
      }
    } else if (Object.hasOwn(scenesObj, scene.sceneId)) {
      targetGameSceneKey = scene.sceneId;
    }
    if (targetGameSceneKey === '__proto__') {
      throw new Error('Invalid scene id "__proto__" in game.json');
    }
    if (targetGameSceneKey !== undefined) {
      GameSceneEntry.parse(scenesObj[targetGameSceneKey]);
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error;
    }
  }

  let nextGameJsonText: string | undefined;
  if (existingGameJson && rawGameJson !== undefined && targetGameSceneKey !== undefined) {
    const targeted = replaceSceneRevisionInRawGameJson(rawGameJson, targetGameSceneKey, scene.revisionId, existingGameJson);
    if (targeted === undefined) {
      throw new Error(`Unable to safely update scenes.${targetGameSceneKey}.revision in game.json`);
    }
    nextGameJsonText = targeted;
  }

  const gameJsonStatus: ExportSceneResult['gameJsonStatus'] = nextGameJsonText !== undefined
    ? 'updated'
    : existingGameJson !== undefined
      ? 'unresolved_key'
      : 'not_found';

  // 4. Verify Git game folder and clean status of all destinations before writing
  const allTargets = [
    ...imageTargets,
    sceneJsonPath,
    manifestPath,
    ...(nextGameJsonText !== undefined ? [gameJsonPath] : []),
  ];
  await assertCleanGitTargets(gameDir, allTargets);

  // 5. Compute manifest updates and list unused owned entries / unreferenced files for manual cleanup
  const usedIdSet = new Set(imageIds);
  const staleImages: string[] = [];
  for (const [id, entry] of existingImagesMap) {
    if (usedIdSet.has(id)) continue;
    const owned = artworkFilesMap.get(id);
    if (!owned) continue;
    const file = entry.levels[0]!.file;
    try {
      const diskBytes = await fs.readFile(join(assetsDir, ...file.split('/')));
      if (sha256(diskBytes) === owned.sha256) {
        staleImages.push(id);
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
  }
  staleImages.sort();

  const nextImagesMap = new Map<string, { levels: { file: string }[] }>(existingImagesMap);
  for (const [id, img] of loadedImages) {
    nextImagesMap.set(id, { levels: [{ file: img.manifestFile }] });
  }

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
  const unreferencedFiles = [...new Set(replacedOwnedFiles)]
    .filter(file => !keptFilesLower.has(file.toLowerCase()))
    .sort();

  // Format JSON outputs before writing
  const formattedSceneJson = await formatJsonPrettier(scene);
  const formattedManifestJson = await formatJsonPrettier(nextManifest);

  // 6. Write pictures, scene.json, game.json, and publish manifest.json LAST
  const tempPaths: string[] = [];
  const writtenTargets: string[] = [];
  const reportWriteFailure = (target: string, err: unknown): never => {
    const writtenList = writtenTargets.length > 0 ? writtenTargets.join(', ') : 'none';
    throw new Error(
      `Export failed writing ${target} (already written: ${writtenList}). Undo with Git (e.g. git restore / git clean) before retrying.`,
      { cause: err },
    );
  };

  const ensureDir = async (dirPath: string) => {
    try {
      await options.onBeforeWrite?.(dirPath);
      await fs.mkdir(dirPath, { recursive: true });
    } catch (err) {
      reportWriteFailure(dirPath, err);
    }
  };

  const stageAndRename = async (target: string, content: Buffer | string) => {
    const tmp = join(dirname(target), `.export-tmp-${randomUUID()}`);
    tempPaths.push(tmp);
    try {
      await options.onBeforeWrite?.(target);
      await fs.writeFile(tmp, content);
      await fs.rename(tmp, target);
      const idx = tempPaths.indexOf(tmp);
      if (idx !== -1) tempPaths.splice(idx, 1);
      writtenTargets.push(target);
    } catch (err) {
      reportWriteFailure(target, err);
    }
  };

  const cleanupTempFiles = async () => {
    const cleanupErrors: Error[] = [];
    for (const tmp of tempPaths) {
      try {
        await fs.rm(tmp, { force: true });
      } catch (cleanupErr) {
        cleanupErrors.push(new Error(`Failed to remove temporary file ${tmp}`, { cause: cleanupErr }));
      }
    }
    return cleanupErrors;
  };

  try {
    await ensureDir(join(assetsDir, 'images'));
    const referencedImages: string[] = [];
    const writtenImages: string[] = [];
    const seenContentPaths = new Set<string>();
    for (const id of imageIds) {
      const img = loadedImages.get(id)!;
      if (!existingImageMatches.has(id) && !seenContentPaths.has(img.manifestFile)) {
        const targetPath = join(assetsDir, ...img.manifestFile.split('/'));
        await stageAndRename(targetPath, img.bytes);
        writtenImages.push(img.manifestFile);
      }
      if (!seenContentPaths.has(img.manifestFile)) {
        referencedImages.push(img.manifestFile);
      }
      seenContentPaths.add(img.manifestFile);
    }

    await ensureDir(join(gameDir, 'scene'));
    await stageAndRename(sceneJsonPath, Buffer.from(formattedSceneJson, 'utf8'));
    if (nextGameJsonText !== undefined) {
      await stageAndRename(gameJsonPath, Buffer.from(nextGameJsonText, 'utf8'));
    }
    // Publish manifest LAST so an earlier write failure keeps prior manifest references valid.
    await stageAndRename(manifestPath, Buffer.from(formattedManifestJson, 'utf8'));

    const cleanupErrors = await cleanupTempFiles();
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, 'Temporary cleanup failed');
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
      referencedImages,
      writtenImages,
      staleImages,
      unreferencedFiles,
      provenance,
    };
  } catch (error) {
    const cleanupErrors = await cleanupTempFiles();
    if (cleanupErrors.length > 0) {
      throw new AggregateError([error, ...cleanupErrors], 'Export and temporary cleanup failed', { cause: error });
    }
    throw error;
  }
}
