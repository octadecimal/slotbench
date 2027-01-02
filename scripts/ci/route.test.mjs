import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { rulePath } from '../release/rule.ts';
import { findPassingRun } from './passing-run.mjs';
import { chooseRoute, decideRoute, describeRoute, readChange, usesTrustedWorkspace } from './route.mjs';
import { emotiona, jobNames, otherProjectsJob, productJobs, scenariaCompanionJobs } from './route-table.mjs';

const bash = process.env.CI_TEST_BASH ?? (process.platform === 'win32'
  ? resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe')
  : 'bash');

function repository(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-route-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'repo');
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const write = (files) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), content);
    }
  };
  const commit = (files, subject = 'test: change') => {
    write(files);
    git('add', '-A');
    git('commit', '-qm', subject);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'core.autocrlf', 'false');
  // Runs route.mjs or check.mjs as CI does.
  const run = (script, command, env) => {
    const [output, summary] = [join(dir, 'output'), join(dir, 'summary')];
    for (const file of [output, summary]) writeFileSync(file, '');
    const { status, stdout, stderr } = spawnSync(process.execPath, [resolve(`scripts/ci/${script}`), command], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env, GITHUB_REF: '', DEPLOY_ENABLED: '', GITHUB_SHA: git('rev-parse', 'HEAD'), PR_HEAD_SHA: '',
        GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...env,
      },
    });
    const outputs = Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    return { status, stdout, stderr, outputs, summary: readFileSync(summary, 'utf8') };
  };
  return { cwd, git, write, commit, run };
}

// Answers like Nx for a small workspace. routes-in-nx.test.mjs uses the real one.
const tags = ['product:emotiona'];
const workspace = {
  'hosted-app': { root: 'libs/shared/hosted-app', tags: ['product:shared'], dependents: [] },
  'login-pages': { root: 'apps/login-pages', tags: ['product:shared'], dependents: [] },
  'emotiona-api': { root: 'apps/emotiona/api', tags, dependents: ['emotiona-studio'], inputs: ['Cargo.toml', 'Cargo.lock', 'docs/emotiona/reel-strips/'] },
  'emotiona-consumer': { root: 'libs/shared/emotiona-consumer', tags: ['product:shared'], dependents: ['emotiona-studio'] },
  'emotiona-studio': { root: 'apps/emotiona/studio', tags, dependents: [] },
  'mechanaria-tools': { root: 'libs/mechanaria/tools', tags: ['product:mechanaria'], dependents: [] },
  'scenaria-libs': { root: 'libs/scenaria', tags: ['product:scenaria'], dependents: ['scenaria'] },
  scenaria: { root: 'apps/scenaria', tags: ['product:scenaria'], dependents: [] },
  animatica: { root: 'apps/animatica', tags: ['product:animatica'], dependents: [] },
  'shared-image-host': { root: 'libs/shared/image-host', tags: ['product:shared'], dependents: ['scenaria-libs', 'scenaria'] },
  'shared-scene': { root: 'libs/shared/scene', tags: ['product:shared'], dependents: ['scenaria-libs', 'scenaria', 'mechanaria-tools'] },
  'shared-ui': { root: 'libs/shared/ui', tags: ['product:shared'], dependents: ['emotiona-studio', 'mechanaria-tools', 'scenaria-libs', 'scenaria'] },
  site: { root: 'apps/site', tags: ['product:site'], dependents: [], inputs: ['pnpm-lock.yaml'] },
};
const fakeNx = {
  projects: async () => Object.entries(workspace).map(([name, { root, tags: list }]) => ({ name, root, tags: list })),
  affected: async (_, paths) => {
    const changed = Object.keys(workspace).filter((name) => {
      const { root, inputs = [] } = workspace[name];
      return paths.some((path) => [`${root}/`, ...inputs].some((entry) => path.startsWith(entry)));
    });
    return Object.keys(workspace).filter((name) => changed.some((own) => own === name || workspace[own].dependents.includes(name)));
  },
};
// Marks the API as a Rust project.
const manifest = { 'apps/emotiona/api/Cargo.toml': '[package]\n' };
const jobsOf = ({ route }) => jobNames.filter((job) => route.jobs[job]).sort();
const studioJobs = ['workspace', 'browser_api', 'browser', 'release_studio_preview'];
const rustJobs = ['workspace', 'browser_api', 'browser', 'release'];
const scenariaJobs = ['scenaria', ...scenariaCompanionJobs];
const everything = ['hosted_release', 'site', 'mechanaria', 'animatica', ...scenariaJobs, ...rustJobs, 'deploy_checks', 'other_projects'];
// The parts of the workspace job, as `part: projects | tasks`.
const partsOf = ({ parts }) => parts.map(({ name, projects, tasks }) => `${name}: ${projects} | ${tasks.join()}`);

test('CI compares a verified test merge with its first parent', (t) => {
  const { git, commit, run } = repository(t);
  const compare = (event, base, head) => run('route.mjs', 'compare', { GITHUB_EVENT_NAME: event, BASE_SHA: base, PR_HEAD_SHA: head });
  const expectCompare = (result, expected) => {
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, result.outputs[key]])), expected);
  };
  const stale = commit({ 'runtime.js': 'old\n' }, 'chore: initial');
  const base = commit({ 'runtime.js': 'new\n' }, 'invalid base subject');
  git('checkout', '-qb', 'pr');
  const head = commit({ 'readme.md': 'documentation\n' }, 'docs: update');
  git('checkout', '-q', '-');
  git('merge', '--no-ff', '-qm', 'merge', 'pr');
  expectCompare(compare('pull_request', stale, head), { base_sha: base, docs_only: 'true' });
  assert.match(git('log', '--no-merges', '--format=%s', `${stale}..${head}`), /invalid base subject/);
  assert.equal(git('log', '--no-merges', '--format=%s', `${base}..${head}`), 'docs: update');
  for (const wrong of [base, '']) {
    const result = compare('pull_request', stale, wrong);
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.outputs, {});
  }
  expectCompare(compare('push', base, ''), { base_sha: base, docs_only: 'true' });
  expectCompare(compare('push', stale, ''), { base_sha: stale, docs_only: 'false' });
  // Without a usable base, a push is compared with its parent and never counts as documents.
  for (const missing of ['f'.repeat(40), '0'.repeat(40), '', head.slice(0, 12), git('rev-parse', 'HEAD')]) {
    expectCompare(compare('push', missing, ''), { base_sha: base, docs_only: 'false' });
  }
  git('checkout', '-q', 'pr');
  const mixed = commit({ 'feature.js': 'feature\n' }, 'feat: feature');
  git('checkout', '-q', '-');
  git('merge', '--no-ff', '-qm', 'merge mixed', 'pr');
  expectCompare(compare('pull_request', stale, mixed), { docs_only: 'false' });
  // The prior merge put feature.js on the base, so the rename removes a runtime file.
  git('checkout', '-q', 'pr');
  git('mv', 'feature.js', 'feature.md');
  const renamed = commit({}, 'docs: rename');
  assert.notEqual(compare('pull_request', stale, renamed).status, 0);
  git('checkout', '-q', '-');
  git('merge', '--no-ff', '-qm', 'merge rename', 'pr');
  expectCompare(compare('pull_request', stale, renamed), { docs_only: 'false' });
  expectCompare(compare('push', mixed, ''), { docs_only: 'false' });

  // The checkout has to be the commit of the event, and only these two events have a route.
  const event = { GITHUB_EVENT_NAME: 'push', BASE_SHA: base };
  for (const changes of [{ GITHUB_SHA: base }, { GITHUB_SHA: '' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' }, { GITHUB_EVENT_NAME: '' }]) {
    const result = run('route.mjs', 'compare', { ...event, ...changes });
    assert.notEqual(result.status, 0, JSON.stringify(changes));
    assert.deepEqual(result.outputs, {});
  }
  // Whitespace errors and conflict markers fail, in documents too.
  for (const text of ['trailing \n', '<<<<<<< ours\n']) {
    const before = git('rev-parse', 'HEAD');
    commit({ 'readme.md': text });
    const result = compare('push', before, '');
    assert.notEqual(result.status, 0, text);
    assert.match(result.stderr, /whitespace errors or conflict markers/);
  }
});

test('each changed path starts its jobs, and a rename counts both names', async (t) => {
  const { cwd, git, write, commit } = repository(t);
  const base = commit({
    ...manifest,
    'README.md': 'initial\n',
    'apps/emotiona/studio/src/main.tsx': 'export const app = 1;\n',
    'apps/emotiona/studio/src/a.ts': 'export const a = 1;\n',
    'libs/shared/emotiona-consumer/src/index.ts': 'export const sdk = 1;\n',
    'apps/emotiona/api/src/lib.rs': 'pub fn api() {}\n',
    'deploy/ci/helper.sh': 'echo deploy\n',
    'scripts/release/helper.sh': 'echo release\n',
    'scripts/ci/helper.sh': 'echo ci\n',
    '.github/workflows/old.yml': 'old\n',
  });
  const decide = async (name, change, nx = fakeNx) => {
    git('checkout', '-qB', 'pr', 'main');
    if (typeof change === 'function') change();
    else write(change);
    const head = commit({}, `test: ${name}`);
    git('checkout', '-qB', 'merge-test', 'main');
    git('merge', '--no-ff', '-qm', `merge ${name}`, 'pr');
    const decision = await decideRoute(cwd, {
      GITHUB_EVENT_NAME: 'pull_request', GITHUB_SHA: git('rev-parse', 'HEAD'), BASE_SHA: base, PR_HEAD_SHA: head,
    }, nx);
    assert.equal(decision.route.base, base, name);
    return decision;
  };
  const move = (from, to) => () => git('mv', from, to);
  const documents = { 'README.md': 'updated\n', 'docs/plans/mockups/plan-a/1.html': '<html></html>\n', 'docs/img/diagram.svg': '<svg></svg>\n' };
  const runsEverything = [
    'package.json', 'project.json', 'nx.json', '.nvmrc', 'pnpm-workspace.yaml', 'LICENSE', 'new-area/file.txt',
    '.github/workflows/ci.yml', 'scripts/ci/new.mjs', 'scripts/new.mjs',
    // Only a mockup directly in its plan's folder is a document.
    'docs/plans/mockups/plan-a/sub/nested.html',
  ];

  for (const [name, change, jobs, rust] of [
    ['documents', documents, [], false],
    ['Studio with documents', {
      ...documents, 'apps/emotiona/studio/src/main.tsx': 'export const app = 2;\n', 'apps/emotiona/studio/public/icon.png': 'png\n',
    }, studioJobs, false],
    ['the consumer SDK', {
      'libs/shared/emotiona-consumer/src/index.ts': 'export const sdk = 2;\n', 'libs/shared/emotiona-consumer/README.md': '# sdk\n',
    }, [...studioJobs, 'other_projects'], false],
    ['deploy', { 'deploy/vps/install.sh': 'echo install\n' }, ['deploy_checks'], false],
    ['release scripts', { 'scripts/release/build.sh': 'echo build\n' }, ['release'], false],
    ['a crate', { 'apps/emotiona/api/src/lib.rs': 'pub fn api() -> u32 { 1 }\n' }, rustJobs, true],
    ['a Cargo file', { 'Cargo.toml': '[workspace]\n' }, rustJobs, true],
    ['a shared fixture', { 'docs/emotiona/reel-strips/v3/base.json': '{}\n' }, rustJobs, true],
    ['the site with a document of Studio', {
      'apps/site/src/index.ts': 'site\n', 'apps/emotiona/studio/README.md': '# Studio\n',
    }, ['site'], false],
    ['Scenaria with a document of it', {
      'apps/scenaria/studio/main.tsx': 'scenaria\n', 'libs/scenaria/README.md': '# Libraries\n',
    }, scenariaJobs, false],
    ["Scenaria's libraries", { 'libs/scenaria/scene/index.ts': 'scene\n' }, scenariaJobs, false],
    ["Scenaria's theme colors", { 'libs/scenaria/ui/scenaria.css': 'theme\n' }, scenariaJobs, false],
    ...runsEverything.map((path) => [path, { [path]: 'changed\n' }, everything, true]),
    ['more paths outside every project than Nx is asked about', Object.fromEntries(
      Array.from({ length: 21 }, (_, index) => [`docs/emotiona/reel-strips/${index}.json`, '{}\n']),
    ), everything, true],
    ['Rust to Studio', move('apps/emotiona/api/src/lib.rs', 'apps/emotiona/studio/src/moved.rs'), rustJobs, true],
    ['deploy to Studio', move('deploy/ci/helper.sh', 'apps/emotiona/studio/src/moved.sh'), [...studioJobs, 'deploy_checks'], false],
    ['release scripts to Studio', move('scripts/release/helper.sh', 'apps/emotiona/studio/src/moved.sh'), rustJobs, false],
    ['a CI script to Studio', move('scripts/ci/helper.sh', 'apps/emotiona/studio/src/moved.sh'), everything, true],
    ['a workflow to a document', move('.github/workflows/old.yml', 'old.md'), everything, true],
    ['within Studio', move('apps/emotiona/studio/src/a.ts', 'apps/emotiona/studio/src/b.ts'), studioJobs, false],
  ]) {
    const decision = await decide(name, change);
    assert.deepEqual(jobsOf(decision), [...jobs].sort(), name);
    assert.equal(decision.route.rust, rust, `${name}: Rust`);
    assert.equal(decision.route.documentsOnly, name === 'documents', name);
    // A pull request rehearses the package, and never ships it.
    assert.equal(decision.route.scenariaRelease, false, name);
    assert.equal(decision.route.hostedRelease, false, name);
  }

  // Any doubt about the projects runs everything. After an error, the jobs select their projects by tag.
  const change = { 'apps/emotiona/studio/src/main.tsx': 'export const app = 3;\n' };
  const failing = async () => { throw Object.assign(new Error('failed'), { stderr: 'NX  Failed to process\nmore\n' }); };
  const without = (missing) => async () => (await fakeNx.projects()).filter(({ name }) => name !== missing);
  for (const [name, nx, byTag] of [
    ['no graph', { ...fakeNx, projects: failing }, true],
    ['no answer', { ...fakeNx, affected: failing }, true],
    ['an unknown project', { ...fakeNx, affected: async () => ['new'] }, true],
    ['Studio renamed', { ...fakeNx, projects: without('emotiona-studio') }, false],
    ['the API renamed', { ...fakeNx, projects: without('emotiona-api') }, false],
  ]) {
    const decision = await decide(name, change, nx);
    // With the tags alone, every product's job runs, whether the small workspace has a project for it or not.
    const byTags = byTag ? [...Object.values(productJobs), otherProjectsJob] : [];
    assert.deepEqual(jobsOf(decision), [...new Set([...everything, ...byTags])].sort(), name);
    if (byTag) {
      assert.equal(decision.route.projects[productJobs[emotiona]], `tag:${emotiona}`);
      // One part does all of the job, so nothing depends on how the projects divide.
      assert.deepEqual(partsOf(decision.route), [`all: tag:${emotiona} | remote-cache-test,cargo-cache-test,studio-cache-test,browser-list`]);
      assert.equal(decision.notes[0].level, 'warning');
    }
  }
});

test('the workspace job runs only the parts with projects, and each of its own tests in one of them', () => {
  const change = { event: 'pull_request', base: 'a'.repeat(40), version: 'uncounted', documentsOnly: false, code: ['a'] };
  const crate = (name, root) => ({ name, root, tags, rust: true });
  const projects = {
    api: crate('emotiona-api', 'apps/emotiona/api'), worker: crate('emotiona-chat-worker', 'apps/emotiona/chat-worker'),
    core: crate('emotiona-core', 'libs/emotiona/core'), studio: { name: 'emotiona-studio', root: 'apps/emotiona/studio', tags, rust: false },
    scripts: { name: 'chat-scripts', root: 'scripts/chat', tags, rust: false },
    // New projects that nobody added to a list.
    newCrate: crate('new-crate', 'tools/new'), newLibrary: { name: 'new-library', root: 'libs/emotiona/new', tags, rust: false },
  };
  const partsFor = (...names) => partsOf(chooseRoute({
    change, answer: { projects: Object.values(projects), affected: names.map((name) => projects[name]) },
  }).route);
  const rustTests = 'remote-cache-test,cargo-cache-test';
  assert.deepEqual(partsFor(), []);
  assert.deepEqual(partsFor('studio'), ['web: emotiona-studio | studio-cache-test,browser-list']);
  assert.deepEqual(partsFor('scripts', 'newLibrary'), ['web: chat-scripts,new-library | studio-cache-test']);
  // A test whose part doesn't run moves to one that does.
  assert.deepEqual(partsFor('worker'), [`rust-apps: emotiona-chat-worker | ${rustTests},studio-cache-test`]);
  assert.deepEqual(partsFor('newCrate'), [`rust-libs: new-crate | ${rustTests},studio-cache-test`]);
  assert.deepEqual(partsFor('core', 'studio'), [`rust-libs: emotiona-core | ${rustTests}`, 'web: emotiona-studio | studio-cache-test,browser-list']);
  assert.deepEqual(partsFor(...Object.keys(projects)), [
    'rust-apps: emotiona-api,emotiona-chat-worker | ',
    `rust-libs: emotiona-core,new-crate | ${rustTests}`,
    'web: emotiona-studio,chat-scripts,new-library | studio-cache-test,browser-list',
  ]);
});

test('only the login pages and their runtime ship both hosted apps', async (t) => {
  const { cwd, git, commit } = repository(t);
  commit(manifest);
  for (const [path, checks, ships] of [
    ['apps/login-pages/shared/page.ts', true, true],
    ['libs/shared/hosted-app/src/server.ts', true, true],
    ['libs/shared/hosted-app/server/install.sh', true, false],
    ['libs/shared/hosted-app/release/deploy.sh', true, false],
    ['.github/workflows/ci.yml', true, false],
    ['scripts/ci/route.mjs', true, false],
    ['apps/login-pages/README.md', false, false],
    ['libs/shared/hosted-app/src/README.md', false, false],
    ['apps/scenaria/api/http.ts', false, false],
    ['apps/emotiona/studio/src/main.tsx', false, false],
    ['libs/mechanaria/tools/src/index.ts', false, false],
  ]) {
    const base = git('rev-parse', 'HEAD');
    const sha = commit({ [path]: 'change\n' });
    const decision = await decideRoute(cwd, { GITHUB_EVENT_NAME: 'push', GITHUB_SHA: sha, BASE_SHA: base }, fakeNx);
    assert.equal(decision.route.jobs.hosted_release, checks, path);
    assert.equal(decision.route.hostedRelease, ships, path);
    assert.equal(describeRoute(decision).includes('SLOTBENCH_APPS_DEPLOY_ENABLED'), ships, path);
  }
});

test('only a push that changes Scenaria beyond its documents ships it', async (t) => {
  const { cwd, git, commit } = repository(t);
  const first = commit({ ...manifest, 'apps/scenaria/api/http.ts': 'one\n', 'libs/scenaria/scene/index.ts': 'one\n' });
  const push = async (files, env = {}) => {
    const base = git('rev-parse', 'HEAD');
    if (typeof files === 'function') files();
    const sha = commit(typeof files === 'function' ? {} : files);
    const decision = await decideRoute(cwd, { GITHUB_EVENT_NAME: 'push', GITHUB_SHA: sha, BASE_SHA: base, ...env }, fakeNx);
    return [decision.route.jobs.scenaria, decision.route.scenariaRelease, describeRoute(decision).includes('**Scenaria:** This run builds its release and deploys it')];
  };
  const [ships, checks, nothing] = [[true, true, true], [true, false, false], [false, false, false]];
  assert.deepEqual(await push({ 'apps/scenaria/api/http.ts': 'two\n' }), ships);
  assert.deepEqual(await push({ 'libs/scenaria/scene/index.ts': 'two\n' }), ships);
  assert.deepEqual(await push({ 'libs/shared/image-host/src/client.ts': 'two\n' }), ships);
  assert.deepEqual(await push({ 'libs/shared/image-host/README.md': '# Image host\n' }), nothing);
  assert.deepEqual(await push({ 'libs/shared/scene/src/drawing.ts': 'two\n' }), ships);
  assert.deepEqual(await push({ 'libs/shared/scene/README.md': '# Scene\n' }), nothing);
  assert.deepEqual(await push({ 'libs/shared/ui/src/base.css': 'two\n' }), ships);
  assert.deepEqual(await push({ 'libs/shared/ui/package.json': '{}\n' }), ships);
  assert.deepEqual(await push({ 'libs/shared/ui/.storybook/main.ts': 'two\n' }), checks);
  assert.deepEqual(await push({ 'libs/shared/ui/README.md': '# UI\n' }), nothing);
  assert.deepEqual(await push({ 'apps/scenaria/api/http.ts': 'three\n', 'scripts/ci/a.mjs': 'a\n' }), ships, 'with a CI edit');
  assert.deepEqual(await push(() => git('mv', 'libs/scenaria/scene/index.ts', 'elsewhere.ts')), ships, 'a file that leaves Scenaria');
  for (const path of ['scripts/ci/b.mjs', '.github/workflows/ci.yml', 'package.json', 'pnpm-workspace.yaml', 'new-area/file.txt']) {
    assert.deepEqual(await push({ [path]: 'changed\n' }), checks, path);
  }
  // With its documents, a CI edit still ships nothing.
  assert.deepEqual(await push({ 'scripts/ci/b.mjs': 'two\n', 'apps/scenaria/README.md': '# Scenaria\n' }), checks);
  for (const path of ['apps/scenaria/README.md', 'libs/scenaria/scene/README.md', 'docs/scenaria/design/a.png', 'apps/site/a.ts', 'apps/emotiona/studio/a.ts']) {
    assert.deepEqual(await push({ [path]: 'changed\n' }), nothing, path);
  }
  // A push of several commits counts them all. Without a usable base, an earlier one may have changed it.
  const before = git('rev-parse', 'HEAD');
  commit({ 'apps/scenaria/api/http.ts': 'four\n' });
  assert.deepEqual(await push({ 'apps/site/a.ts': 'two\n' }, { BASE_SHA: before }), ships);
  assert.deepEqual(await push({ 'apps/site/a.ts': 'three\n' }, { BASE_SHA: 'f'.repeat(40) }), ships);
  assert.ok(first);
});

test('documents take the short path on main whatever dev runs', async (t) => {
  const { cwd, git, commit } = repository(t);
  const deployed = commit({ 'app.js': 'v1\n' }, 'feat: v1');
  const code = commit({ 'app.js': 'v2\n' }, 'feat: v2');
  commit({ 'README.md': 'documentation\n' }, 'docs: second');
  let health = {};
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    assert.equal(req.url, '/api/health');
    assert.equal(req.headers['cache-control'], 'no-cache');
    res.setHeader('connection', 'close');
    res.writeHead(health.status ?? 200);
    res.end(health.body ?? JSON.stringify({ status: 'ok', release: health.release }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const decide = (env = {}) => decideRoute(cwd, {
    GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_SHA: git('rev-parse', 'HEAD'), BASE_SHA: code,
    DEPLOY_ENABLED: 'true', PUBLIC_URL: `http://127.0.0.1:${server.address().port}`, ...env,
  }, {});
  for (const [name, answer, warnings] of [
    ['an app change still waits', { release: deployed }, 0],
    ['dev is up to date', { release: code }, 0],
    ['an unknown release', { release: 'a'.repeat(40) }, 0],
    ['an unreachable release', { status: 503, body: 'unavailable' }, 1],
    ['an unexpected answer', { body: '{"status":"ok"}' }, 1],
  ]) {
    health = answer;
    const { route, notes } = await decide();
    assert.equal(route.documentsOnly, true, name);
    assert.ok(!Object.values(route.jobs).some(Boolean), name);
    assert.equal(notes.length, warnings, name);
  }
  // Without deployment or on another branch, nothing asks dev.
  const before = requests;
  await decide({ DEPLOY_ENABLED: 'false' });
  await decide({ GITHUB_REF: 'refs/heads/other' });
  assert.equal(requests, before);
});

test('only configured protected main pushes in Slotbench use the trusted workspace', () => {
  const trusted = {
    CACHE_CONFIGURED: 'true',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REPOSITORY: 'octadecimal/slotbench',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REF_PROTECTED: 'true',
  };
  assert.equal(usesTrustedWorkspace(trusted), true);
  for (const overrides of [
    { CACHE_CONFIGURED: 'false' },
    { CACHE_CONFIGURED: undefined },
    { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/42/merge' },
    { GITHUB_EVENT_NAME: 'pull_request_target' },
    { GITHUB_REPOSITORY: 'fork/emotiona' },
    { GITHUB_REF: 'refs/heads/feature' },
    { GITHUB_REF_PROTECTED: 'false' },
  ]) {
    assert.equal(usesTrustedWorkspace({ ...trusted, ...overrides }), false);
  }
  // The trusted job replaces the regular one, and only where the workspace runs at all.
  const change = { event: 'push', base: 'a'.repeat(40), version: 'counted', documentsOnly: false, code: ['apps/emotiona/studio/a.ts'] };
  const projects = [{ name: 'emotiona-studio', tags }];
  const pair = (version, affected) => {
    const { jobs } = chooseRoute({ change: { ...change, version }, answer: { projects, affected }, trusted: true }).route;
    return [jobs.workspace, jobs.workspace_trusted];
  };
  assert.deepEqual(pair('counted', projects), [false, true]);
  assert.deepEqual(pair('uncounted', []), [false, false]);
});

test('the run summary says what changed, which jobs run and why, and whether a version follows', () => {
  const change = {
    event: 'pull_request', base: 'a'.repeat(40), version: 'counted', documentsOnly: false, documentCount: 1,
    code: ['apps/emotiona/studio/a.ts', 'deploy/ci/a.sh'],
  };
  const projects = [{ name: 'emotiona-studio', root: 'apps/emotiona/studio', tags }, { name: 'site', root: 'apps/site', tags: ['product:site'] }];
  const describe = (overrides = {}, answer = { projects, affected: [projects[0]] }, options = {}) => {
    const next = { ...change, ...overrides };
    return describeRoute({ change: next, answer, notes: [], ...chooseRoute({ change: next, answer, ...options }) });
  };
  assert.equal(describe(), [
    '### Checks for this change',
    '**Changed:** `emotiona-studio` (1 file), `deploy/` (1 file), 1 document',
    [
      '| Runs | What it checks | Why |',
      '| --- | --- | --- |',
      '| `workspace` | Emotiona format, lint, types, unit tests and build | Affects `emotiona-studio` |',
      '| `browser_api` | The API that the browser tests use | Affects `emotiona-studio` |',
      '| `browser` | Emotiona browser tests, in six parts | Affects `emotiona-studio` |',
      '| `release_studio_preview` | Emotiona release rehearsal with the API already built | Affects `emotiona-studio` |',
      '| `deploy_checks` | Deploy script tests | `deploy/` changed |',
    ].join('\n'),
    '**Emotiona checks in parallel:** `web` (`emotiona-studio`)',
    // Emotiona's job runs here, so none of the other jobs for projects is needed.
    `**Not needed:** ${jobNames.filter((job) => job !== productJobs[emotiona] && [...Object.values(productJobs), ...scenariaCompanionJobs, 'hosted_release', otherProjectsJob].includes(job))
      .map((job) => `\`${job}\``).join(', ')}`,
    "**Emotiona's version and release:** Merging this gives it a new version and builds a release for dev. This run only rehearses a release.",
    '**Scenaria:** Nothing here ships it.',
    '**Animatica and Mechanaria:** No deployment.',
    '',
  ].join('\n\n'));
  const push = describe({ event: 'push', code: ['apps/emotiona/studio/a.ts'] }, undefined, { rustReference: 'b'.repeat(40) });
  assert.match(push, /\| `release` \| .* \| A new version runs all of Emotiona \|/);
  assert.match(push, /\*\*Rust checks skipped:\*\* no Rust changed since the live release `b{12}`/);
  assert.match(push, /This commit gets a new version, and this run builds its release for dev\.$/m);
  const sitePush = describe({ event: 'push', version: 'uncounted', code: ['apps/site/a.ts'] }, { projects, affected: [projects[1]] });
  assert.match(sitePush, /No new version, no release and no deploy\.$/m);
  assert.match(describe({ version: 'uncounted' }), /No new version\. Merging this builds no release and deploys nothing\. This run only rehearses a release\.$/m);
  // Each product says for itself what a merge deploys.
  const scenaria = { code: ['apps/scenaria/api/http.ts'], version: 'uncounted' };
  const scenariaAnswer = { projects: [...projects, { name: 'scenaria', root: 'apps/scenaria', tags: ['product:scenaria'] }] };
  scenariaAnswer.affected = scenariaAnswer.projects.slice(-1);
  const pull = describe(scenaria, scenariaAnswer);
  assert.match(pull, /^\*\*Emotiona's version and release:\*\* No new version\. Merging this builds no release and deploys nothing\.$/m);
  assert.match(pull, /^\*\*Scenaria:\*\* Merging this builds its release and deploys it to www\.scenaria\.app\. This run only rehearses the release\./m);
  assert.match(describe({ ...scenaria, event: 'push' }, scenariaAnswer), /^\*\*Scenaria:\*\* This run builds its release and deploys it to www\.scenaria\.app\./m);
  assert.match(describe({ code: ['scripts/ci/a.mjs'], version: 'uncounted' }, scenariaAnswer), /^\*\*Scenaria:\*\* Nothing here ships it\.$/m);
  const documents = describe({ documentsOnly: true, code: [], version: 'uncounted' }, {});
  assert.match(documents, /\*\*Changed:\*\* 1 document\n\n\*\*Runs:\*\* only the quick checks/);
  const all = describe({}, { projects, affected: projects, everything: '`nx.json` can change any check' });
  assert.match(all, /\| `site` \| .* \| Everything runs: `nx\.json` can change any check \|/);
});

const WORKFLOW = 77;
const CURRENT_RUN = 900;
const passed = (name, attempt = 1) => ({ name, run_attempt: attempt, status: 'completed', conclusion: 'success' });
const ended = (name, conclusion, attempt = 1) => ({ ...passed(name, attempt), conclusion });
const pushRun = (id, sha, jobs, overrides = {}) => ({
  id, head_sha: sha, head_branch: 'main', event: 'push', workflow_id: WORKFLOW,
  run_attempt: Math.max(...jobs.map((job) => job.run_attempt)), jobs, ...overrides,
});

// Answers the GitHub API calls findPassingRun makes from a list of runs. Like
// GitHub, filter=latest returns only the jobs of a run's latest attempt.
function answerGitHub(url, runs) {
  const { pathname, searchParams } = new URL(url, 'http://localhost');
  const prefix = '/repos/octadecimal/slotbench/actions';
  if (pathname === `${prefix}/runs/${CURRENT_RUN}`) return { id: CURRENT_RUN, workflow_id: WORKFLOW };
  const size = Number(searchParams.get('per_page'));
  const start = (Number(searchParams.get('page')) - 1) * size;
  if (pathname === `${prefix}/workflows/${WORKFLOW}/runs`) {
    assert.equal(searchParams.get('branch'), 'main');
    assert.equal(searchParams.get('event'), 'push');
    const matching = runs.filter((run) => run.head_sha === searchParams.get('head_sha'));
    return {
      total_count: matching.length,
      workflow_runs: matching.slice(start, start + size).map(({ jobs: _, ...run }) => run),
    };
  }
  const run = runs.find(({ id }) => pathname === `${prefix}/runs/${id}/jobs`);
  assert.ok(run, `unexpected GitHub API request ${url}`);
  assert.equal(searchParams.get('filter'), 'latest');
  const latest = Math.max(...run.jobs.map((job) => job.run_attempt));
  const jobs = run.jobs.filter((job) => job.run_attempt === latest);
  return { total_count: jobs.length, jobs: jobs.slice(start, start + size) };
}

const apiEnv = {
  GITHUB_API_URL: 'http://localhost', GITHUB_REPOSITORY: 'octadecimal/slotbench',
  GITHUB_RUN_ID: String(CURRENT_RUN), GH_TOKEN: 'test-token',
};

test('a commit counts as passing only when one run passed check and release in its latest attempt', async () => {
  const sha = 'a'.repeat(40);
  const find = (runs) => findPassingRun(sha, {
    env: apiEnv,
    request: async (url, { headers }) => {
      assert.equal(headers.authorization, 'Bearer test-token');
      return Response.json(answerGitHub(url, runs));
    },
  });
  const both = [passed('check'), passed('release')];
  const manyJobs = Array.from({ length: 150 }, (_, index) => passed(`job ${index}`));

  assert.equal(await find([pushRun(1, sha, both)]), 1);
  // A later failure, such as the public check, does not undo the proof.
  assert.equal(await find([pushRun(1, sha, [...both, ended('deploy', 'failure')])]), 1);
  // A partial rerun lists carried-over jobs again under the new attempt.
  assert.equal(await find([pushRun(1, sha, [
    ended('check', 'failure'), passed('release'), passed('check', 2), passed('release', 2),
  ])]), 1);
  // The jobs sit on the second page.
  assert.equal(await find([pushRun(1, sha, [...manyJobs, ...both])]), 1);
  // Another run for the same commit meets the whole rule by itself.
  assert.equal(await find([pushRun(1, sha, [ended('check', 'failure'), passed('release')]), pushRun(2, sha, both)]), 2);

  for (const [name, runs] of Object.entries({
    'no run': [],
    'check failed but release uploaded': [pushRun(1, sha, [ended('check', 'failure'), passed('release')])],
    'release failed': [pushRun(1, sha, [passed('check'), ended('release', 'failure')])],
    'docs-only run': [pushRun(1, sha, [passed('check'), ended('release', 'skipped')])],
    'full rerun passed only check': [pushRun(1, sha, [...both, passed('check', 2), ended('release', 'skipped', 2)])],
    'full rerun failed check': [pushRun(1, sha, [...both, ended('check', 'failure', 2), passed('release', 2)])],
    'full rerun still running': [pushRun(1, sha, [...both, { ...passed('release', 2) }])],
    'jobs lag behind a new attempt': [pushRun(1, sha, both, { run_attempt: 2 })],
    'unfinished check': [pushRun(1, sha, [{ ...passed('check'), status: 'in_progress', conclusion: null }, passed('release')])],
    'halves from two runs': [
      pushRun(1, sha, [passed('check'), ended('release', 'skipped')]),
      pushRun(2, sha, [ended('check', 'failure'), passed('release')]),
    ],
    'duplicate job names': [pushRun(1, sha, [...both, passed('check')])],
    'another event': [pushRun(1, sha, both, { event: 'workflow_dispatch' })],
    'another branch': [pushRun(1, sha, both, { head_branch: 'feature' })],
    'another workflow': [pushRun(1, sha, both, { workflow_id: 78 })],
  })) {
    await assert.rejects(find(runs), /No run of this workflow on main passed/, name);
  }
});

test('any doubtful GitHub API answer is an error, never a passing run', async () => {
  const sha = 'a'.repeat(40);
  const runs = [pushRun(1, sha, [passed('check'), passed('release')])];
  const find = (change, { env = apiEnv, commit = sha } = {}) => findPassingRun(commit, {
    env,
    request: async (url) => change(url, answerGitHub(url, runs)),
  });
  const same = async (_, body) => Response.json(body);
  assert.equal(await find(same), 1);
  for (const part of [`/runs/${CURRENT_RUN}`, `/workflows/${WORKFLOW}/runs`, '/runs/1/jobs']) {
    const only = (answer) => (url, body) => (url.split('?')[0].endsWith(part) ? answer(body) : Response.json(body));
    for (const [name, answer] of Object.entries({
      'HTTP error': () => new Response('{}', { status: 502 }),
      'rate limit': () => new Response('{}', { status: 403 }),
      'not JSON': () => new Response('<html>'),
      'empty object': () => Response.json({}),
      null: () => Response.json(null),
      'network failure': () => { throw new TypeError('fetch failed'); },
    })) {
      await assert.rejects(find(only(answer)), Error, `${part}: ${name}`);
    }
  }
  for (const part of ['/jobs', `/workflows/${WORKFLOW}/runs`]) {
    // A list that promises more than its pages hold is incomplete.
    await assert.rejects(
      find((url, body) => Response.json(url.split('?')[0].endsWith(part) ? { ...body, total_count: 102 } : body)),
      /incomplete/,
      part,
    );
  }
  // A run and its jobs that agree on a missing or invalid attempt prove nothing.
  for (const attempt of [undefined, null, 0, -1, 1.5, '1']) {
    const replace = (items) => items?.map((item) => ({ ...item, run_attempt: attempt }));
    await assert.rejects(
      find(async (_, body) => Response.json({ ...body, workflow_runs: replace(body.workflow_runs), jobs: replace(body.jobs) })),
      /No run of this workflow on main passed/,
      `run_attempt ${attempt}`,
    );
  }
  for (const name of Object.keys(apiEnv)) {
    await assert.rejects(find(same, { env: { ...apiEnv, [name]: '' } }), /are required/, name);
  }
  await assert.rejects(find(same, { commit: 'main' }), /full commit SHA/);
});

// A server that answers for dev and GitHub, and the pushes to main that ask it.
async function mainServer(t, { cwd, git }) {
  const state = { live: '', runs: [], apiStatus: 200, apiRequests: 0 };
  const server = createServer((req, res) => {
    // The Git commands block this process, so a connection kept open can go stale.
    res.setHeader('connection', 'close');
    if (req.url === '/api/health') {
      res.writeHead(state.live ? 200 : 503);
      res.end(JSON.stringify({ status: 'ok', release: state.live }));
      return;
    }
    state.apiRequests++;
    res.writeHead(state.apiStatus, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answerGitHub(req.url, state.runs)));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  state.decide = (env = {}) => decideRoute(cwd, {
    ...apiEnv, GITHUB_API_URL: origin, GITHUB_SERVER_URL: 'https://github.test', PUBLIC_URL: origin,
    GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', DEPLOY_ENABLED: 'true',
    GITHUB_SHA: git('rev-parse', 'HEAD'), BASE_SHA: git('rev-parse', 'HEAD^'), ...env,
  }, fakeNx);
  return state;
}

test('a push to main skips Rust only when no Rust project differs from a confirmed live release', async (t) => {
  const repo = repository(t);
  const { git, commit } = repo;
  const main = await mainServer(t, repo);
  const studio = (content) => commit({ 'apps/emotiona/studio/src/main.tsx': `${content}\n` });
  const rust = (content) => commit({ 'apps/emotiona/api/src/lib.rs': `${content}\n` });
  // The release still needs every other job, and the workspace job leaves out the crates.
  const skips = async (reference, name) => {
    const { route } = await main.decide();
    assert.deepEqual([route.rust, route.rustReference], [false, reference], name);
    assert.equal(route.projects.workspace, 'emotiona-studio', name);
    assert.deepEqual(route.parts.map((part) => part.name), ['web'], name);
    for (const job of ['workspace', 'browser_api', 'browser', 'release', 'deploy_checks']) assert.equal(route.jobs[job], true, `${name}: ${job}`);
  };
  const runsRust = async (name, env) => {
    const { route } = await main.decide(env);
    assert.deepEqual([route.rust, route.rustReference], [true, ''], name);
    assert.equal(route.projects.workspace, 'emotiona-api,emotiona-studio', name);
    assert.deepEqual(route.parts.map((part) => part.name), ['rust-apps', 'web'], name);
    assert.equal(route.jobs.release, true, name);
  };

  const base = commit({
    ...manifest,
    'apps/emotiona/studio/src/main.tsx': 'one\n',
    'apps/emotiona/api/src/lib.rs': 'one\n',
    'docs/emotiona/reel-strips/v3/examples.json': '{}\n',
  });
  const confirmedRuns = [pushRun(1, base, [passed('check'), passed('release')])];
  main.live = base;
  main.runs = confirmedRuns;
  const first = studio('two');
  await skips(base, 'Studio-only push');

  // Anything in doubt runs Rust, without failing the job.
  await runsRust('deployment disabled', { DEPLOY_ENABLED: '' });
  await runsRust('another branch', { GITHUB_REF: 'refs/heads/other' });
  await runsRust('no token', { GH_TOKEN: '' });
  await runsRust('no public URL', { PUBLIC_URL: '' });
  main.apiStatus = 500;
  await runsRust('GitHub API error');
  main.apiStatus = 200;
  main.runs = [];
  await runsRust('live release activated by hand');
  main.runs = [pushRun(1, base, [passed('check'), passed('release'), passed('check', 2), ended('release', 'skipped', 2)])];
  await runsRust('full rerun passed only check');
  main.runs = confirmedRuns;
  main.live = '';
  await runsRust('unreadable live release');
  main.live = first;
  await runsRust('nothing differs from the live release');
  main.live = 'b'.repeat(40);
  await runsRust('unknown live release');

  // A live release on another line of history is not an ancestor.
  git('checkout', '-qb', 'side', base);
  const side = studio('side');
  git('checkout', '-q', 'main');
  main.live = side;
  main.runs = [...confirmedRuns, pushRun(2, side, [passed('check'), passed('release')])];
  await runsRust('live release is not an ancestor');

  main.live = base;
  main.runs = confirmedRuns;
  commit({
    'deploy/ci/a.sh': 'a\n', 'scripts/release/a.sh': 'a\n', 'libs/shared/emotiona-consumer/src/a.ts': 'a\n', 'docs/a.svg': 'a\n',
    'README.md': 'docs\n', 'apps/site/src/index.ts': 'site\n',
  });
  await skips(base, 'every area without Rust, the site included');

  // A Rust commit that has not deployed, whether it failed or is waiting, keeps Rust on.
  rust('broken');
  const requestsBefore = main.apiRequests;
  await runsRust('Rust push');
  studio('three');
  await runsRust('Studio push after an undeployed Rust commit');
  assert.equal(main.apiRequests, requestsBefore, 'a Rust difference settles it without the API');
  const deployedRust = git('rev-parse', 'HEAD');

  // Reverting that undeployed commit leaves Rust as the live release has it.
  rust('one');
  studio('four');
  await skips(base, 'Studio push after reverting an undeployed Rust commit');

  // Reverting a deployed Rust commit is a Rust change.
  main.live = deployedRust;
  main.runs = [pushRun(3, deployedRust, [passed('check'), passed('release')])];
  await runsRust('Studio push after reverting a deployed Rust commit');

  // Reverting everything undeployed leaves no difference, which runs everything.
  git('checkout', '-qB', 'reverted', base);
  rust('undeployed');
  rust('one');
  main.live = base;
  main.runs = confirmedRuns;
  await runsRust('revert back to the live release');

  for (const path of [
    'docs/emotiona/reel-strips/v3/examples.json', 'new-area/file.txt', '.github/workflows/ci.yml', 'scripts/ci/route.mjs',
    'Cargo.lock', 'package.json',
  ]) {
    // An earlier push changed the path, so only the comparison with the live release sees it.
    git('checkout', '-qB', 'path', base);
    commit({ [path]: 'changed\n' });
    studio('changed');
    await runsRust(path);
  }
  // A rename out of a crate counts both names.
  git('checkout', '-qB', 'path', base);
  git('mv', 'apps/emotiona/api/src/lib.rs', 'apps/emotiona/studio/src/lib.rs');
  commit({});
  await runsRust('rename out of a crate');

  // A live release from before Emotiona moved has the old paths, so the move builds everything.
  const old = commit({ 'apps/studio/src/old.tsx': 'one\n' });
  main.live = old;
  main.runs = [pushRun(4, old, [passed('check'), passed('release')])];
  git('mv', 'apps/studio/src/old.tsx', 'apps/emotiona/studio/src/old.tsx');
  commit({});
  await runsRust('the move out of the old Studio folder');
  studio('after the move');
  await runsRust('Studio push while the live release is from before the move');
});

test('with the version rule on, only a counted push releases, and documents keep the short path while a deploy is outstanding', async (t) => {
  const repo = repository(t);
  const { cwd, git, commit, run } = repo;
  const main = await mainServer(t, repo);
  const expectRoute = async (jobs, version, name) => {
    const decision = await main.decide();
    assert.deepEqual(jobsOf(decision), [...jobs].sort(), name);
    assert.equal(decision.route.version, version, name);
    return decision;
  };
  const packagesChanged = () => run('route.mjs', 'compare', { GITHUB_EVENT_NAME: 'push', BASE_SHA: git('rev-parse', 'HEAD^') }).outputs.packages_changed;
  const release = [...rustJobs, 'deploy_checks'];

  const app = 'apps/emotiona/studio/src/main.tsx';
  const uncountedJobs = everything.filter((job) => job !== 'release');
  commit({ ...manifest, [app]: 'one\n', 'README.md': 'one\n', 'apps/emotiona/api/src/lib.rs': 'one\n' });
  main.live = commit({ 'pnpm-lock.yaml': 'one\n' });
  assert.equal(packagesChanged(), 'false', 'rule off');
  commit({ 'apps/site/src/main.ts': 'zero\n' });
  await expectRoute(['site', ...release], 'off', 'without the rule, every push beyond documents releases');

  // A Windows checkout can have CRLF line endings, which compare rejects as trailing whitespace.
  const rule = readFileSync(resolve(rulePath), 'utf8').replaceAll('\r\n', '\n');
  const move = commit({ [rulePath]: rule, 'apps/emotiona/runtime-packages.json': '[]\n' });
  await expectRoute(everything, 'counted', 'the commit that adds the rule');
  assert.equal(packagesChanged(), 'true');

  // App change A fails to deploy, then documents and the site change.
  main.live = move;
  const a = commit({ [app]: 'three\n' });
  await expectRoute(release, 'counted', 'app change');
  assert.equal(packagesChanged(), 'false');
  main.runs = [
    pushRun(41, a, [passed('check'), passed('release'), ended('deploy_dev', 'failure')], { status: 'completed' }),
    ...Array.from({ length: 150 }, (_, index) => pushRun(100 + index, 'c'.repeat(40), [passed('check')], { status: 'completed' })),
  ];
  const waiting = `App change ${a} is not live yet; dev runs ${move}. Re-run its CI run to deploy it: https://github.test/octadecimal/slotbench/actions/runs/41`;
  commit({ 'README.md': 'four\n' });
  let decision = await expectRoute([], 'uncounted', 'documents over an outstanding deploy');
  assert.deepEqual(decision.notes, [{ level: 'warning', message: waiting }]);
  assert.ok(describeRoute(decision).includes(`\n\n${waiting}\n\n`));

  commit({ 'apps/site/src/main.ts': 'one\n', 'pnpm-lock.yaml': 'two\n' });
  decision = await expectRoute(uncountedJobs, 'uncounted', 'site change with an unreadable lockfile');
  assert.deepEqual(decision.notes, [{ level: 'warning', message: waiting }]);
  assert.equal(packagesChanged(), 'true');

  // The re-run deployed A, so nothing waits. Without a live release, only a warning is possible.
  main.live = a;
  decision = await expectRoute(uncountedJobs, 'uncounted', 'site change with an unreadable lockfile after the re-run');
  assert.deepEqual(decision.notes, []);
  main.live = '';
  commit({ 'README.md': 'five\n' });
  decision = await expectRoute([], 'uncounted', 'documents with an unreadable live release');
  assert.match(decision.notes[0].message, /^Cannot read the live release .*, or tell whether an earlier app change/);
  main.live = move;
  assert.deepEqual((await main.decide({ DEPLOY_ENABLED: '' })).notes, [], 'deployment disabled');
  // A failed lookup still names the change, and never fails the job.
  decision = await main.decide({ GH_TOKEN: '' });
  assert.ok(decision.notes[0].message.startsWith(`App change ${a} is not live yet`), decision.notes[0].message);

  // Documents need no installed packages. CI passes the route on as one line of JSON.
  const push = { GITHUB_EVENT_NAME: 'push', BASE_SHA: git('rev-parse', 'HEAD^') };
  const result = run('route.mjs', 'decide', push);
  assert.equal(result.status, 0, result.stderr);
  const { route } = await main.decide();
  assert.deepEqual(JSON.parse(result.outputs.route), route);
  assert.match(result.summary, /\*\*Changed:\*\* 1 document\n/);

  // The check job judges the commit again.
  const check = (reported, changes = {}) => run('check.mjs', 'jobs', {
    ...push,
    NEEDS: JSON.stringify({
      hygiene: { result: 'success', outputs: { route: JSON.stringify({ ...reported, ...changes }) } },
      routing_tests: { result: reported.documentsOnly ? 'skipped' : 'success' },
      ...Object.fromEntries(jobNames.map((job) => [job, { result: reported.jobs[job] ? 'success' : 'skipped' }])),
    }),
  });
  assert.equal(check(route).status, 0);
  assert.match(check(route, { version: 'counted' }).stderr, /says "counted", but this commit is uncounted/);
  git('checkout', '-q', a);
  const counted = (await main.decide()).route;
  assert.equal(check(counted).status, 0);
  assert.match(check(counted, { version: 'uncounted' }).stderr, /this commit is counted/);
  assert.match(check(route).stderr, /this commit is counted/);
  // A real route with one part dropped, or with another project in one's place.
  assert.match(check(counted, { parts: counted.parts.slice(1) }).stderr, /parts miss the project "emotiona-api"/);
  const withoutStudio = counted.parts.map((part) => ({ ...part, projects: part.projects.replace('emotiona-studio', 'chat-scripts') }));
  assert.match(check(counted, { parts: withoutStudio }).stderr, /parts miss the project "emotiona-studio"/);
  git('checkout', '-q', 'main');

  // The revert removes the rule file, and with it the package list check.
  git('revert', '--no-edit', move);
  assert.equal((await main.decide()).route.version, 'counted', 'revert of the move');
  assert.equal(packagesChanged(), 'false');
  commit({ [rulePath]: '{' });
  const broken = { GITHUB_EVENT_NAME: 'push', GITHUB_SHA: git('rev-parse', 'HEAD'), BASE_SHA: git('rev-parse', 'HEAD^') };
  assert.throws(() => readChange(cwd, broken), 'a broken rule file fails the job');
});

// Pushes that add no version run no deploy job, so the last activation can be older than
// the 100 runs that deploy.sh reads. The live release then decides. If that can't be read
// either, the run goes ahead, and the server refuses an older release with exit 66. These
// cases cover that refusal:
// - case_ordering_guard_refuses_older_and_preserves_on_failure in deploy/vps/test-activate-release.sh
// - "order: server refuses older release (exit 66) skips cleanly with warning" in deploy/ci/test-deploy.sh
test('deploy order holds after more than 100 runs without a deploy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-deploy-order-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const [live, older, current] = ['a', 'b', 'c'].map((digit) => digit.repeat(40));
  const stub = (name, body) => writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}`, { mode: 0o755 });
  const runLines = Array.from({ length: 100 }, (_, index) =>
    `${1000 + index} ${String(index).padStart(40, '0')} completed 2026-12-25T00:00:00Z`).join('\n');
  writeFileSync(join(dir, 'runs'), `100\n${runLines}\n`);
  stub('gh', `case "$2" in
  */workflows/77/runs*'&page=1') cat "$STUB_DIR/runs" ;;
  */runs/900) echo 77 ;;
  */jobs*) echo 12 ;; # Twelve jobs, none with a marker step.
  */compare/${current}...${live}) echo behind ;;
  */compare/${older}...${live}) echo ahead ;;
  *) echo "unexpected request $2" >&2; exit 1 ;;
esac
`);
  stub('curl', `[[ -z "\${HEALTH_DOWN:-}" ]] || exit 22
printf '{"status":"ok","release":"${live}"}'\n`);
  const output = join(dir, 'output');
  const deploy = resolve('deploy/ci/deploy.sh').replaceAll('\\', '/');
  const checkOrder = (sha, env = {}) => {
    writeFileSync(output, '');
    const result = spawnSync(bash, ['-c', 'PATH="$(cd "$STUB_DIR/bin" && pwd):$PATH" exec bash "$1" current', 'bash', deploy], { encoding: 'utf8', env: {
      ...process.env, STUB_DIR: dir.replaceAll('\\', '/'),
      DEPLOY_INSTANCE: 'dev', GITHUB_SHA: sha, GITHUB_REPOSITORY: 'octadecimal/slotbench', GITHUB_RUN_ID: '900',
      GITHUB_OUTPUT: output.replaceAll('\\', '/'), ...env,
    } });
    assert.equal(result.status, 0, result.stderr);
    return { log: result.stdout, warnings: result.stderr, output: readFileSync(output, 'utf8') };
  };
  try {
    assert.equal(checkOrder(current).output, 'ok=true\n', 'a newer app change deploys');
    const skipped = checkOrder(older);
    assert.equal(skipped.output, '', 'an older app change never replaces the live release');
    assert.match(skipped.log, new RegExp(`the active release ${live} is newer`));
    const unknown = checkOrder(older, { HEALTH_DOWN: '1' });
    assert.equal(unknown.output, 'ok=true\n', 'with no marker and no live release, only the server can refuse an older one');
    assert.match(unknown.log, /No earlier activation found in the recent runs/);
    assert.match(unknown.warnings, /::warning::Cannot read the release from/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
