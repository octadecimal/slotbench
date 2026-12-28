import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { JobView } from '../../../libs/scenaria/contracts/index.ts';
import { DependencyRecovery, digest } from './scenaria-guide-local.ts';

export const GuideFile = z.object({
  file: z.string().regex(/^[a-z0-9-]+\.png$/), sha256: z.hash('sha256'),
});
const Entry = z.object({
  id: z.string(), game: z.string(), version: z.string(), seed: z.number(), job: JobView.optional(),
  conceptRequest: z.string().optional(), messages: z.array(z.string()).default([]),
  recovered: DependencyRecovery.optional(), priorBlockMessages: z.array(z.string()).default([]),
  missing: z.boolean().optional(),
  method: z.string().optional(), index: z.number().optional(), picture: GuideFile.optional(),
  pictures: z.array(GuideFile).default([]), refusal: z.unknown().optional(),
  manual: z.union([z.string(), z.object({ reason: z.string(), stage: z.string() })]).optional(),
  internal: z.object({ checkpoint: z.json().optional() }).optional(), fit: z.unknown().optional(),
});
const Pick = z.record(z.string(), z.object({
  selected: z.number().nullable(), rejected: z.array(z.object({ seed: z.number(), reason: z.string() })),
}));
const evidence = z.object({ checkpoint: z.hash('sha256').optional(),
  input: z.object({ seed: z.number(), operation: z.object({ kind: z.string(), prompt: z.string().optional() }) }),
  upload: GuideFile.optional(), pictures: z.array(GuideFile) });
const parked = z.object({ message: z.string(), pictures: z.array(GuideFile).default([]) });

const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));
async function optional<T>(path: string, schema: z.ZodType<T>) {
  try { return schema.parse(await json(path)); } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
}
const escape = (text: string) => text.replace(/[&<>"]/g, found => '&#' + found.charCodeAt(0) + ';');
function figures(folder: string, files: z.infer<typeof GuideFile>[]) {
  return '<div class="pictures">' + files.map(file => {
    const path = escape(folder + '/' + file.file);
    return '<figure><a href="' + path + '"><img loading="lazy" src="' + path + '" alt=""></a><figcaption>'
      + file.file + ' <code>' + file.sha256 + '</code></figcaption></figure>';
  }).join('') + '</div>';
}
const detail = (label: string, html: string) => '<details><summary>' + escape(label) + '</summary>' + html + '</details>';

export async function writeGuidePage(out: string) {
  const folders = await readdir(out, { withFileTypes: true });
  const rows = (await Promise.all(folders.filter(dir => dir.isDirectory() && dir.name !== 'artwork').map(async dir => {
    const result = await optional(join(out, dir.name, 'result.json'), Entry);
    if (!result) return;
    const stages = (await readdir(join(out, dir.name))).filter(name => /^stage-\d+$/.test(name));
    const raw = await Promise.all(stages.map(async stage => ({ stage, value: await optional(join(out, dir.name, stage, 'evidence.json'), evidence) })));
    const offline = await optional(join(out, dir.name, 'parked.json'), parked);
    const recovered = result.missing
      ? await optional(join(out, dir.name, 'dependency-recovery.json'), DependencyRecovery) : undefined;
    return { ...result, raw, offline, ...(recovered && (!result.recovered || recovered.through > result.recovered.through) && {
      recovered, job: undefined, priorBlockMessages: [...result.priorBlockMessages, ...result.messages], messages: [],
    }) };
  }))).filter(row => row !== undefined);
  const concepts = rows.filter(row => !row.method);
  const splits = rows.filter(row => row.method);
  const header = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Scenaria concept comparison</title>'
    + '<style>body{font:15px/1.4 system-ui;margin:24px;color:#202020}table{width:100%;border-collapse:collapse}td,th{border:1px solid #aaa;padding:8px;text-align:left;vertical-align:top}img{width:100%;background:#ddd}figure{margin:0}code{overflow-wrap:anywhere}.pictures,.comparison{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:8px}</style>'
    + '<h1>Scenaria concept comparison</h1><p>Check the four reel edges, both side pieces, board cleanliness and the look separately.</p>';
  const cell = (row: typeof rows[number]) => '<p>' + escape(row.version + ' · seed ' + row.seed + ' · ' +
    (row.job?.state ?? (row.recovered ? 'Resumed, result pending' : 'refused'))) + '</p>'
    + (row.job?.warning ? '<p>' + escape(row.job.warning) + '</p>' : '')
    + (row.picture ? figures(row.conceptRequest ?? row.id, [row.picture]) : '')
    + (row.pictures.length || row.offline ? '<div class="comparison"><section><h4>Current cutting</h4>' + figures(row.id, row.pictures)
      + (row.fit ? '<p>App grid fit · ' + escape(JSON.stringify(row.fit)) + '</p>' : '') + '</section>'
      + (row.offline ? '<section><h4>Parked cutting</h4><p>' + escape(row.offline.message) + '</p>' + figures(row.id, row.offline.pictures) + '</section>' : '')
      + '</div>' : '')
    + row.messages.map(message => '<p>' + escape(message) + '</p>').join('')
    + (row.recovered ? detail('Resumed after restoring a dependency · same attempt',
      row.priorBlockMessages.map(message => '<p>' + escape(message) + '</p>').join('')) : '')
    + (row.index === 0 && row.manual ? '<p>Manual failure · ' + escape(typeof row.manual === 'string' ? row.manual : row.manual.reason) + '</p>' : '')
    + (row.refusal ? '<p>' + escape(JSON.stringify(row.refusal)) + '</p>' : '')
    + '<p><a href="' + escape(row.id) + '/result.json">Job record</a></p>'
    + row.raw.map(({ stage, value }) => value
      ? detail(value.input.operation.kind + ' · seed ' + value.input.seed, figures(row.id + '/' + stage, [...value.upload ? [value.upload] : [], ...value.pictures]))
      : '<p>' + escape(stage) + ' evidence missing.</p>').join('');
  const games = [...new Set(concepts.map(row => row.game))];
  const versions = concepts.some(row => row.version === 'v5') ? ['v1', 'v3', 'v4', 'v5'] : ['v1', 'v3', 'v4'];
  const conceptTables = games.map(game => {
    const own = concepts.filter(row => row.game === game);
    return '<h2>' + escape(game) + '</h2><table><thead><tr><th>Seed</th>'
      + versions.map(version => '<th>' + version + '</th>').join('') + '</tr></thead><tbody>'
      + [...new Set(own.map(row => row.seed))].map(seed => '<tr><th>' + seed + '</th>'
        + versions.map(version => '<td>' + own.filter(row => row.seed === seed && row.version === version).map(cell).join('') + '</td>').join('')
        + '</tr>').join('') + '</tbody></table>';
  });
  const splitTables = [];
  for (const version of ['v3', 'v4', 'v5']) {
    const selection = await optional(join(out, 'selection-' + version + '.json'), z.object({ games: Pick }));
    if (!selection) continue;
    const all = splits.filter(row => row.version === version);
    const completed = (row: typeof rows[number]) => row.job?.state === 'completed' && (!row.manual || row.index === 1);
    splitTables.push('<h2>' + version + ' splits</h2><p>' + all.filter(r => completed(r) && r.index === 0).length
      + ' completed first try, ' + all.filter(r => completed(r) && r.index === 1).length
      + ' more completed on retry. Visual checks are pending.</p>');
    for (const [game, pick] of Object.entries(selection.games)) {
      const own = all.filter(row => row.game === game);
      splitTables.push('<h3>' + escape(game) + '</h3><p>' + (pick.selected === null ? 'No eligible seed' : 'Selected seed ' + pick.selected) + '</p><ul>'
        + pick.rejected.map(r => '<li>' + r.seed + ' · ' + escape(r.reason) + '</li>').join('') + '</ul>');
      const groups = new Map<string, { stage: string; seed: number; methods: Set<string> }>();
      for (const row of own) {
        if (completed(row) || !row.method) continue;
        const stage = row.index === 0 && typeof row.manual === 'object' ? row.manual.stage
          : row.job?.result?.kind === 'splitStage' ? row.job.result.stage : undefined;
        if (!stage) continue;
        const kind = { split: 'splitImage', objects: 'removeForeground', reels: 'reelArea', frame: 'removeFrame' }[stage];
        const checkpoint = row.internal?.checkpoint;
        const failedAt = checkpoint === undefined ? undefined : digest(JSON.stringify(checkpoint));
        const matches = row.raw.flatMap(({ value }) => value && value.input.operation.kind === kind
          && (row.job?.state === 'completed' || failedAt && failedAt === value.checkpoint) ? [value] : []);
        const input = stage === 'split' && (row.method === 'combined' || row.method === 'one-pass') ? row.conceptRequest
          : matches.length === 1 && matches[0]?.upload
            ? [matches[0].upload.sha256, matches[0].input.operation.prompt] : undefined;
        if (!input) continue;
        const key = JSON.stringify([stage, row.index, row.seed, input]);
        const group = groups.get(key) ?? { stage, seed: row.seed, methods: new Set<string>() };
        group.methods.add(row.method);
        groups.set(key, group);
      }
      for (const { stage, seed, methods } of groups.values()) if (methods.size > 1) {
        splitTables.push('<p>Shared failure at ' + escape(stage) + ' · seed ' + seed + ' · ' + escape([...methods].sort().join(', ')) + '</p>');
      }
      splitTables.push(...own.map(row => '<h4>' + escape(String(row.method)) + ' · try ' + ((row.index ?? 0) + 1) + '</h4>' + cell(row)));
    }
  }
  await writeFile(join(out, 'index.html'), header + conceptTables.join('') + splitTables.join('') + '</html>');
}
