import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findStalePaths, trackedFiles } from './watched-paths.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
let copy;

const git = (...args) => execFileSync('git', args, { cwd: copy, stdio: ['ignore', 'pipe', 'pipe'] });

// A temporary copy of the tracked files, as they are in the working tree.
before(() => {
  copy = mkdtempSync(join(tmpdir(), 'watched-paths-'));
  for (const file of trackedFiles(root)) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    copyFileSync(join(root, file), join(copy, file));
  }
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A', '-f');
});

after(() => rmSync(copy, { recursive: true, force: true }));

// Moves a folder in the copy, checks it, and moves it back.
function withRenamed(folder, check) {
  const moved = `${folder}-moved`;
  renameSync(join(copy, folder), join(copy, moved));
  git('add', '-A', '-f');
  try {
    check(findStalePaths(copy));
  } finally {
    renameSync(join(copy, moved), join(copy, folder));
    git('add', '-A', '-f');
  }
}

test('every watched path in this repository matches a tracked file', () => {
  assert.deepEqual(findStalePaths(root), []);
});

for (const [folder, expected] of [
  ...['apps/emotiona/api', 'libs/emotiona/contract', 'libs/emotiona/core', 'libs/emotiona/export']
    .map((crate) => [crate, [new RegExp(`ci\\.yml: hashFiles.*'${crate}/`), new RegExp(`bin-cache\\.ts.*${crate}`)]]),
  ['libs/emotiona/contract', [/studio\/project\.json: .*libs\/emotiona\/contract/]],
  ['libs/shared/emotiona-consumer', [/studio\/project\.json: .*libs\/shared\/emotiona-consumer/]],
  ['docs/emotiona/solar-ridge', [/project\.json: .*docs\/emotiona\/solar-ridge/]],
  ['deploy', [/route-table\.mjs: .*deploy/]],
  ['scripts/release', [/route-table\.mjs: .*scripts\/release/]],
  ['libs/shared/hosted-app/src', [/route-table\.mjs: .*libs\/shared\/hosted-app\/src/]],
  ['apps/login-pages', [/route-table\.mjs: .*apps\/login-pages/]],
  ['apps/scenaria', [/route-table\.mjs: .*apps\/scenaria/]],
  ['libs/scenaria', [/route-table\.mjs: .*libs\/scenaria/]],
  ['.github', [/route-table\.mjs: .*\.github/]],
]) {
  test(`renaming ${folder} fails the guard`, () => {
    withRenamed(folder, (problems) => {
      for (const pattern of expected) {
        assert.ok(problems.some((problem) => pattern.test(problem)), `${pattern} not in:\n${problems.join('\n')}`);
      }
    });
  });
}

// Replaces one tracked file in the copy, checks it, and restores it.
function withFile(file, content, check) {
  const path = join(copy, file);
  copyFileSync(path, `${path}.saved`);
  writeFileSync(path, content);
  try {
    check(findStalePaths(copy));
  } finally {
    renameSync(`${path}.saved`, path);
  }
}

test('renaming a file that the route table names fails the guard', () => {
  renameSync(join(copy, '.nvmrc'), join(copy, '.nvmrc-moved'));
  git('add', '-A', '-f');
  try {
    assert.match(findStalePaths(copy).join('\n'), /route-table\.mjs: '\.nvmrc' is not a tracked file/);
  } finally {
    renameSync(join(copy, '.nvmrc-moved'), join(copy, '.nvmrc'));
    git('add', '-A', '-f');
  }
});

test('the guard fails closed on what it cannot read', () => {
  withFile('.github/workflows/ci.yml', "key: ${{ hashFiles(format('{0}', 'x')) }}\n", (problems) => {
    assert.match(problems.join('\n'), /ci\.yml: cannot check hashFiles/);
  });
  withFile('apps/emotiona/studio/e2e/bin-cache.ts', 'export {};\n', (problems) => {
    assert.match(problems.join('\n'), /bin-cache\.ts: found no crate folder/);
  });
  withFile('libs/emotiona/core/project.json', JSON.stringify({ namedInputs: { a: ['missingInput'] } }), (problems) => {
    assert.match(problems.join('\n'), /project\.json: unknown named input 'missingInput'/);
  });
});

test('Nx inputs are resolved against their project and workspace roots', () => {
  const inputs = [
    '{workspaceRoot}/LICENSE',
    { fileset: '{projectRoot}/no-such/**/*' },
    { runtime: 'node scripts/ci/no-such.mjs' },
    { runtime: 'node -v' },
    '!{projectRoot}/dist/**/*',
    '!{workspaceRoot}/no-such-exclusion/**',
  ];
  withFile('apps/emotiona/studio/project.json', JSON.stringify({ targets: { build: { inputs } } }), (problems) => {
    const own = problems.filter((problem) => problem.startsWith('apps/emotiona/studio/project.json'));
    assert.equal(own.length, 3, own.join('\n'));
    assert.match(own.join('\n'), /apps\/emotiona\/studio\/no-such/);
    assert.match(own.join('\n'), /scripts\/ci\/no-such\.mjs/);
    assert.match(own.join('\n'), /no-such-exclusion/);
  });
});
