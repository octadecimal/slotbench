// Runs one of the fixed lists of jobs, and draws the page that shows what came of it. Trial code: the app never imports it.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { conceptGuide, ParkedComparison, runParkedComparison } from './trial-concept-guide.ts';
import { check, readResult, runJobs, type JobList, type Result } from './trial-jobs.ts';
import { splitEdits } from './trial-split-edits.ts';

/** Every list of jobs by its name. Each is built from a private inputs file. */
const lists: Readonly<Record<string, (file: string, raw: string) => Promise<JobList>>> = {
  'split-edits': splitEdits,
  'concept-guide': conceptGuide,
};

const escape = (text: string) => text.replace(/[&<>"]/g, found => `&#${found.charCodeAt(0)};`);
const figure = ({ label, file }: { label: string; file: string }) =>
  `<figure><a href="${file}"><img src="${file}" loading="lazy" alt=""></a><figcaption>${escape(label)}</figcaption></figure>`;
const value = (number: number | null, unit = '') => number === null ? 'not measured' : number.toFixed(2) + unit;

function cell(result: Result | undefined, parked?: ParkedComparison) {
  if (!result) return '<p>Not run yet</p>';
  const { state, reason, seed, earlier, steps, numbers, notes, pictures } = result;
  const files = [...steps.flatMap(({ input, raw }) => [...(input ? [input] : []), ...raw]), ...pictures, ...earlier.flatMap(({ raw }) => raw.map(file => ({ ...file, label: 'From a try that failed' })))];
  // One request that wasn't measured leaves the whole job without a number.
  const all = (key: 'seconds' | 'peak', join: (a: number, b: number) => number) => steps.map(step => step[key]).reduce((a, b) => a === null || b === null ? null : join(a, b), 0);
  const peak = all('peak', Math.max), rows = state !== 'done' ? [['Numbers', value(null)]] : [...Object.entries(numbers).map(([name, number]) => [name, value(number)]),
    ['Time', value(all('seconds', (a, b) => a + b), ' s')], ['Most graphics memory seen in use on the whole card', value(peak && peak / 2 ** 30, ' GiB')]];
  const parkedHtml = parked
    ? `<div class="parked"><h4>Parked cutting (${escape(parked.status)})</h4>${parked.reason ? `<p>${escape(parked.reason)}</p>` : ''}<div class="pictures">${parked.pictures.map(figure).join('')}</div></div>`
    : '';
  return `<p><strong>${state === 'done' ? 'Finished' : state === 'failed' ? 'Failed' : 'Skipped'}</strong>, seed ${seed}${reason ? ': ' + escape(reason) : ''}</p>`
    + [...earlier.map(before => 'Failed before: ' + before.reason), ...notes].map(text => `<p>${escape(text)}</p>`).join('')
    + `<dl>${rows.map(([name, text]) => `<dt>${name}</dt><dd>${text}</dd>`).join('')}</dl>`
    + `<div class="pictures">${files.filter(({ file }, i) => files.findIndex(other => other.file === file) === i).map(figure).join('')}</div>`
    + parkedHtml;
}

/** One table for each game and step. Each row is a seed, with every version of it side by side. */
export async function writePage(list: JobList, out: string) {
  const all = await Promise.all(list.jobs.map(async job => {
    const result = await readResult(out, job);
    const parkedFile = join(out, job.id, 'parked-comparison.json');
    const parked = existsSync(parkedFile) ? ParkedComparison.parse(JSON.parse(await readFile(parkedFile, 'utf8'))) : undefined;
    return { ...job.identity, result, parked };
  }));
  const names = <K extends 'role' | 'version' | 'seed'>(jobs: typeof all, key: K) => [...new Set(jobs.map(job => job[key]))];
  const sections = list.games.map(({ name, about, concept }) => {
    const own = all.filter(({ game }) => game === name), beside = concept ? figure({ label: 'Concept', file: `concepts/${name}.png` }) : '';
    return `<h2>${escape(name)}</h2><p>${escape(about)}</p>` + names(own, 'role').map(role => {
      const jobs = own.filter(job => job.role === role), versions = names(jobs, 'version');
      return `<h3>${role}</h3><table><tr><th>Seed</th>${versions.map(version => `<th>${version}</th>`).join('')}</tr>${names(jobs, 'seed').map(seed => `<tr><th>${seed}${beside}</th>`
        + versions.map(version => {
          const found = jobs.find(job => job.seed === seed && job.version === version);
          return `<td>${cell(found?.result, found?.parked)}</td>`;
        }).join('') + '</tr>').join('')}</table>`;
    }).join('');
  });
  const count = (state?: string) => all.filter(({ result }) => result?.state === state).length;
  const concepts = all.filter(j => j.role === 'concept');
  const conceptSummary = concepts.length
    ? `<p>${concepts.filter(j => j.result?.state === 'done').length} of ${concepts.length} concepts finished.</p>`
    : '';
  await writeFile(join(out, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escape(list.title)}</title><style>
body{font:15px/1.5 system-ui;margin:24px;color:#222}pre{white-space:pre-wrap;max-width:80ch;font:inherit}table{border-collapse:collapse;width:100%}th,td{border:1px solid #bbb;padding:8px;vertical-align:top;text-align:left}
th{width:200px}td{min-width:380px}figure{margin:0}img{width:100%;background:repeating-conic-gradient(#ccc 0 25%,#fff 0 50%) 0/16px 16px}.pictures{display:grid;grid-template-columns:1fr 1fr;gap:8px}dt{float:left;margin-right:8px}dt::after{content:":"}
</style><h1>${escape(list.title)}</h1><p>This page shows results and gives no verdict. ${count('done')} of ${all.length} jobs are finished, ${count('failed')} failed, ${count('skipped')} were skipped and ${count()} have not run.</p>
${conceptSummary}<pre>${escape(list.criteria)}</pre>${sections.join('')}</html>`);
}

async function main() {
  const { values } = parseArgs({ options: { list: { type: 'string', default: 'split-edits' }, inputs: { type: 'string' }, out: { type: 'string' },
    comfy: { type: 'string', default: 'http://127.0.0.1:8188' }, 'check-only': { type: 'boolean', default: false }, parked: { type: 'string' } } });
  const { inputs, out, comfy, 'check-only': only, parked } = values, build = lists[values.list];
  if (!build || !inputs || (!out && !only) || !/^http:\/\/127\.0\.0\.1:\d+$/.test(comfy)) {
    throw new Error(`Supply --inputs FILE, and --out DIRECTORY or --check-only. --list is one of ${Object.keys(lists).join()}, and --comfy is http://127.0.0.1:PORT.`);
  }
  const list = await build(resolve(inputs), await readFile(inputs, 'utf8'));
  if (out && !only) {
    if (parked) {
      if (values.list !== 'concept-guide') throw new Error('--parked comparison is only supported for --list concept-guide');
      await runParkedComparison(list, resolve(out), parked);
      await writePage(list, resolve(out));
      return;
    }
    return runJobs(list, comfy, resolve(out), writePage);
  }
  const { found, missing, faults } = await check(list, comfy);
  console.log([`${list.jobs.length} jobs. Nothing was started.`, 'Found: ' + found.join(', '), 'Missing files: ' + (missing.join(', ') || 'none'), 'Other faults: ' + (faults.join('; ') || 'none')].join('\n'));
  if (missing.length || faults.length) process.exitCode = 1;
}

if (import.meta.main) await main();
