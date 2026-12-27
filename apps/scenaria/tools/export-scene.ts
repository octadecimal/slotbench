import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openApiDatabase } from '../api/database.ts';
import { exportScene, type ExportSceneResult } from '../../../libs/scenaria/scene/export.ts';

function usage() {
  return [
    'Usage: node tools/export-scene.ts --db <path> --artwork <dir> --owner <id> --project <id> --game <dir> [--scene-name <name>] [--remove-stale]',
    '',
    'Exports a built Scenaria scene and its referenced pictures into a Mechanaria game folder.',
  ].join('\n');
}

export function formatExportReport(result: ExportSceneResult): string {
  const lines: string[] = [
    `Exported scene "${result.sceneName}" (id: ${result.sceneId}, revision: ${result.revisionId})`,
    `Images written: ${result.writtenImages.length}`,
  ];

  if (result.gameJsonStatus === 'updated') {
    lines.push(`game.json updated: scenes.${result.sceneName}.revision = "${result.revisionId}"`);
  } else if (result.gameJsonStatus === 'unresolved_key') {
    lines.push(`game.json has no matching scene key; pass --scene-name <name> to set revision = "${result.revisionId}"`);
  } else {
    lines.push(`game.json not found; set scenes.${result.sceneName}.revision = "${result.revisionId}"`);
  }

  if (result.staleImages.length > 0) {
    lines.push(`Unused images in manifest (${result.staleImages.length}): ${result.staleImages.join(', ')}`);
    if (result.removedStaleImages.length > 0) {
      lines.push(`Removed owned unused images (${result.removedStaleImages.length}): ${result.removedStaleImages.join(', ')}`);
    } else {
      lines.push('Unused images were kept (pass --remove-stale to remove owned entries).');
    }
  }

  lines.push('', 'Provenance and licenses:');
  for (const item of result.provenance) {
    const notes = item.notes.length > 0 ? ` (${item.notes.join('; ')})` : '';
    lines.push(
      `  ${item.id} -> ${item.file} | models: ${item.models.join(', ')} | workflows: ${item.workflows.join(', ')} | licenses: ${item.licenses.join(', ')} | commercial: ${item.commercialUse}${notes}`,
    );
  }

  return lines.join('\n');
}

async function main(argv: readonly string[]) {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      db: { type: 'string' },
      artwork: { type: 'string' },
      owner: { type: 'string' },
      project: { type: 'string' },
      game: { type: 'string' },
      'scene-name': { type: 'string' },
      'remove-stale': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });

  if (values.help) {
    console.log(usage());
    return;
  }

  if (!values.db || !values.artwork || !values.owner || !values.project || !values.game) {
    throw new Error('Missing required arguments.\n' + usage());
  }

  const db = await openApiDatabase(values.db, { readOnly: true });
  try {
    const result = await exportScene({
      db,
      dbPath: values.db,
      artworkRoot: values.artwork,
      scope: { ownerId: values.owner, projectId: values.project },
      gameDir: values.game,
      ...(values['scene-name'] !== undefined ? { sceneName: values['scene-name'] } : {}),
      removeStale: values['remove-stale'],
    });
    console.log(formatExportReport(result));
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
