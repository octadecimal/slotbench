import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { colorNames } from '@slotbench/ui/color-names';

/** The colors a sheet sets, which it does in one block under the theme's attribute. */
function colorsIn(file: string): Map<string, string> {
  const source = readFileSync(join(import.meta.dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .trim();
  const match = /^\[data-theme="scenaria"\]\s*\{([\s\S]*)\}$/u.exec(source);
  assert.ok(match, `${file} must contain one [data-theme="scenaria"] block`);
  const body = match[1]!;
  assert.ok(!body.includes('{') && !body.includes('}'), `${file} must contain only one rule block`);
  const colors = new Map<string, string>();
  for (const entry of body.split(';')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    assert.ok(colon > 0, `Malformed declaration in ${file}: ${trimmed}`);
    const prop = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1).trim();
    assert.equal(colors.has(prop), false, `${prop} is set twice in ${file}`);
    colors.set(prop, value);
  }
  return colors;
}

const theme = colorsIn('scenaria.css');
const own = colorsIn('product-colors.css');

const ownNames = [
  '--color-action-label',
  '--color-preview',
  '--color-preview-ink',
  '--color-preview-soft',
  '--color-preview-line',
  '--color-keep',
  '--color-remove',
  '--color-done',
] as const;

void test('Scenaria theme defines exactly the listed color names', () => {
  assert.deepEqual([...theme.keys()].sort(), [...colorNames].sort());
});

void test('Scenaria product colors stay outside the shared theme names', () => {
  assert.deepEqual([...own.keys()], [...ownNames]);
  assert.deepEqual([...own.keys()].filter(name => theme.has(name)), []);
});

const allColors = new Map([...theme, ...own]);

function luminance(name: string): number {
  const value = allColors.get(name) ?? '';
  assert.match(value, /^#[\da-f]{6}$/u, `${name} is "${value}", not a 6-digit hex color`);
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map(at => {
    const channel = parseInt(value.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(a: string, b: string): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

void test('Scenaria theme text and button contrast meet 4.5:1', () => {
  const surfaces = [
    '--color-canvas',
    '--color-chrome',
    '--color-card',
    '--color-input',
    '--color-raised',
    '--color-raised-hover',
    '--color-row-hover',
    '--color-action-soft',
  ] as const;
  const text = ['--color-foreground', '--color-secondary', '--color-muted'] as const;
  const pairs: Array<readonly [string, string]> = [
    ...text.flatMap(color => surfaces.map(surface => [color, surface] as const)),
    ['--color-action-ink', '--color-action'],
    ['--color-action-ink', '--color-action-hover'],
    ['--color-action-label', '--color-raised'],
    ['--color-action-label', '--color-raised-hover'],
    ['--color-secondary', '--color-canvas'],
    ['--color-secondary', '--color-chrome'],
    ['--color-secondary', '--color-card'],
    ['--color-danger', '--color-canvas'],
    ['--color-danger', '--color-chrome'],
    ['--color-danger', '--color-card'],
    ['--color-preview-ink', '--color-preview'],
    ['--color-preview', '--color-preview-soft'],
  ];
  for (const [foreground, background] of pairs) {
    const ratio = contrast(foreground, background);
    assert.ok(ratio >= 4.5, `${foreground} on ${background} contrast is ${ratio.toFixed(2)}, expected >= 4.5`);
  }
});

void test('Scenaria field outlines meet 3:1 contrast on cards and panels', () => {
  for (const surface of ['--color-canvas', '--color-chrome', '--color-card', '--color-input'] as const) {
    const ratio = contrast('--color-line-strong', surface);
    assert.ok(ratio >= 3, `--color-line-strong on ${surface} contrast is ${ratio.toFixed(2)}, expected >= 3`);
  }
});

function cssFilesIn(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...cssFilesIn(full));
    else if (entry.isFile() && entry.name.endsWith('.css')) files.push(full);
  }
  return files;
}

void test('Scenaria styles use no old color names or old button/error classes', () => {
  const root = join(import.meta.dirname, '..', '..', '..');
  const sheets = [
    ...cssFilesIn(join(root, 'libs', 'scenaria', 'ui')),
    ...cssFilesIn(join(root, 'apps', 'scenaria', 'studio')),
  ];
  const old = /--(?:canvas|chrome|panel|well|raised|raised-hover|row-hover|line|line-strong|text|secondary|muted|accent|accent-ink|accent-hover|danger|danger-soft|workbench-quiet|workbench-preview|workbench-warning)(?![\w-])|\.(?:ember-button|ember-error)(?![\w-])/u;
  const hits: string[] = [];
  for (const file of sheets) {
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
    const match = old.exec(source);
    if (match) hits.push(`${file}: ${match[0]}`);
  }
  assert.deepEqual(hits, []);
});
