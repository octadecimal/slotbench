import { spawnSync } from 'node:child_process';
import { globSync, readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const mockupRoot = resolve(root, 'docs/plans/mockups');
// The other products' plans are in the same folder. These are older than the rule that a plan's
// name starts with its product.
const plans = [
  'concept-layers', 'generation-fidelity', 'guided-tours', 'prompted-redesign', 'ui-revision-v2', 'workspace',
];
for (const plan of plans) {
  if (!statSync(resolve(root, `docs/plans/${plan}.md`), { throwIfNoEntry: false })) report(plan, 'no such plan');
}
const ours = `{${plans.join()},scenaria-*}`;

function report(file, message) {
  console.error(`${file}: ${message}`);
  process.exitCode = 1;
}

for (const file of globSync(['docs/scenaria/**/*.md', `docs/plans/${ours}.md`, `docs/plans/mockups/${ours}/**/*.md`], { cwd: root })) {
  const path = resolve(root, file);
  const markdown = readFileSync(path, 'utf8');
  for (const [, link] of markdown.matchAll(/\]\(<?([^\s<>)]+)/g)) {
    if (/^(?:[a-z][\w+.-]*:|\/|#)/i.test(link)) continue;
    const target = fileURLToPath(new URL(link, pathToFileURL(path)));
    const insideMockups = target.startsWith(`${mockupRoot}${sep}`);
    if (insideMockups && !statSync(target, { throwIfNoEntry: false })?.isFile()) {
      report(file, `missing mockup link ${link}`);
    }
  }
}

for (const file of globSync(`docs/plans/mockups/${ours}/**/*.html`, { cwd: root })) {
  const html = readFileSync(resolve(root, file), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const scriptBlocks = /(<script\b([^>]*)>)([\s\S]*?)<\/script\s*>/gi;
  const markup = html.replace(scriptBlocks, '$1</script>');
  const resources = [
    /\s(?:src|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    /<(?:link|image|use|feimage)\b[^>]*?\s(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    /<object\b[^>]*?\sdata\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/gi,
  ];
  for (const resource of resources) {
    for (const [, doubleQuoted, singleQuoted, unquoted] of markup.matchAll(resource)) {
      const value = (doubleQuoted ?? singleQuoted ?? unquoted).trim();
      if (!/^(?:#|data:)/i.test(value)) report(file, `embed resource ${value}`);
    }
  }
  if (/@import\b/i.test(markup)) report(file, 'embed styles directly');

  for (const [, , attributes, script] of html.matchAll(scriptBlocks)) {
    const type = /\btype\s*=\s*["']?([^\s"'>]+)/i.exec(attributes)?.[1]?.toLowerCase();
    if (type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/.test(type)) continue;
    const inputType = type === 'module' ? 'module' : 'commonjs';
    const result = spawnSync(process.execPath, ['--check', `--input-type=${inputType}`], {
      input: script,
      encoding: 'utf8',
    });
    if (result.status !== 0) report(file, result.error?.message ?? result.stderr.trim());
  }
}

if (!process.exitCode) console.log('Mockup checks passed.');
