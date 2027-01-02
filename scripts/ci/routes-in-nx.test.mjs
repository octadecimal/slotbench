// Runs the real Nx over changes in a temporary copy of the workspace, and checks the
// route of each one. route.test.mjs covers the rest of route.mjs without Nx.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { libraryAt } from '../../libs/mechanaria/tools/src/libraries.ts';
import { libraryFiles } from '../../libs/mechanaria/tools/src/library-files.ts';
import { promisify } from 'node:util';
import { checkJobs } from './check.mjs';
import { decideRoute, nxIn } from './route.mjs';
import { emotiona, jobNames, productJobs, scenariaCompanionJobs } from './route-table.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'ci-routes-in-nx-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const workspace = join(scratch, 'workspace');
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const gitArgs = (args) => ['-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', ...args];
const gitOptions = (cwd) => ({ cwd, encoding: 'utf8', env: gitEnv, maxBuffer: 64 * 1024 * 1024 });
const git = (cwd, ...args) => execFileSync('git', gitArgs(args), gitOptions(cwd)).trim();
// The cases use this one, so that Git for one case does not hold up the Nx calls of the others.
const runFile = promisify(execFile);
const gitLater = async (cwd, ...args) => (await runFile('git', gitArgs(args), gitOptions(cwd))).stdout.trim();
// The cases share the repository of the workspace, so they add their checkouts in turn.
let added = Promise.resolve();
const addCheckout = (cwd) => (added = added.then(() => gitLater(workspace, 'worktree', 'add', '-q', '--detach', cwd, base)));

// The working tree, so that a local edit is tested before it is committed.
for (const path of git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0')) {
  if (path && existsSync(join(root, path))) cpSync(join(root, path), join(workspace, path));
}
const lockfilePath = join(workspace, 'pnpm-lock.yaml');
writeFileSync(lockfilePath, readFileSync(lockfilePath, 'utf8').replaceAll('\r\n', '\n'));
git(workspace, 'init', '-q', '-b', 'main');
git(workspace, 'add', '-A');
git(workspace, 'commit', '-qm', 'base');
const base = git(workspace, 'rev-parse', 'HEAD');

let projects;
let copies = 0;
// Decides the route for one change, in a checkout of its own.
// changes maps a path to its new content, or to a function of the old content.
async function routeFor({ changes, event = 'pull_request', reshapes = false, unknownBase = false, unlistedRoot }) {
  const cwd = join(scratch, `case-${++copies}`);
  await addCheckout(cwd);
  symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'junction');
  for (const [path, change] of Object.entries(changes)) {
    const file = join(cwd, path);
    const old = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    if (typeof change === 'function') assert.notEqual(old, undefined, `${path} has to exist`);
    const content = typeof change === 'function' ? change(old) : change;
    assert.notEqual(content, old, `${path} has to change`);
    if (content === null) {
      rmSync(file);
      continue;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  await gitLater(cwd, 'add', '-A', '--', ...Object.keys(changes).filter((path) => !path.includes('/node_modules/')));
  const tree = await gitLater(cwd, 'write-tree');
  const head = await gitLater(cwd, 'commit-tree', tree, '-p', base, '-m', 'change');
  const sha = event === 'push' ? head : await gitLater(cwd, 'commit-tree', tree, '-p', base, '-p', head, '-m', 'merge');
  await gitLater(cwd, 'checkout', '-q', '--detach', sha);

  const nx = nxIn(cwd);
  // Only a change to the projects themselves needs a new list of them.
  const list = reshapes ? nx.projects : () => (projects ??= nx.projects());
  const decision = await decideRoute(cwd, {
    GITHUB_EVENT_NAME: event, GITHUB_SHA: sha, PR_HEAD_SHA: head, BASE_SHA: unknownBase ? 'f'.repeat(40) : base,
  }, { ...nx, projects: async () => (await list()).filter(({ root }) => root !== unlistedRoot) });
  // The required check accepts the route once its jobs pass.
  checkJobs({
    hygiene: { result: 'success', outputs: { route: JSON.stringify(decision.route) } },
    routing_tests: { result: decision.route.documentsOnly ? 'skipped' : 'success' },
    ...Object.fromEntries(jobNames.map((job) => [job, { result: decision.route.jobs[job] ? 'success' : 'skipped' }])),
  }, { eventName: event, versionState: decision.change.version });
  return decision;
}

const edit = (text) => `${text}\n`;
// Changes the recorded content of one package, as an update of it does.
const updatePackage = (name) => (lockfile) => {
  const entry = new RegExp(`^(  '?${name}@[^:('\n]+'?:\r?\n    resolution: \\{integrity: sha512-)(.)`, 'gm');
  assert.equal(lockfile.match(entry)?.length, 1, `expected one version of ${name} in pnpm-lock.yaml`);
  return lockfile.replace(entry, (_, start, first) => start + (first === 'A' ? 'B' : 'A'));
};
const lockfileChange = (editLock) => ({
  'pnpm-lock.yaml': (text) => editLock(text.replaceAll('\r\n', '\n')),
});
const changeText = (text, old, next) => {
  assert.ok(text.includes(old), `expected ${old} in pnpm-lock.yaml`);
  return text.replace(old, next);
};
const dependency = (name, specifier, version) => `      ${name}:\n        specifier: ${specifier}\n        version: ${version}\n`;
const addLink = (text, root, target) => {
  const section = new RegExp(`^  ${root}:\\n    (?:devDependencies|dependencies):\\n`, 'm').exec(text)?.[0];
  assert.ok(section, `expected dependencies of ${root}`);
  return changeText(text, section, section + dependency('new-workspace-link', 'workspace:*', `link:${target}`));
};
// The four complete entries added in the actual lockfile diff of #698. Replay
// the diff in reverse so the case works independently of the checkout's Git history.
const undo698 = (text) => [
  ["'@fontsource-variable/inter'", '5.3.2', '5.3.2'],
  ["'@slotbench/ui'", 'workspace:*', 'link:../../../libs/shared/ui'],
  ['mechanaria-studio-parts', 'workspace:*', 'link:../../../libs/mechanaria/studio/parts'],
  ['mechanaria-theme', 'workspace:*', 'link:../../../libs/mechanaria/theme'],
].reduce((lock, args) => {
  const importer = /^  apps\/mechanaria\/studio:\n(?: +[^\n]*\n)+/m.exec(lock)?.[0];
  assert.ok(importer);
  return changeText(lock, importer, changeText(importer, dependency(...args), ''));
}, text);
// A library as Mechanaria's command makes it, with what an install adds to the lockfile.
// ownPackage is a package that no other project uses.
function newLibrary(folder, ownPackage) {
  const files = Object.fromEntries(Object.entries(libraryFiles(libraryAt(folder))).map(([path, content]) => [`${folder}/${path}`, content]));
  const manifest = JSON.parse(files[`${folder}/package.json`]);
  if (ownPackage) {
    manifest.dependencies[ownPackage] = '1.0.0';
    // Nx looks up the installed package, as it is in the hygiene job. Git leaves it out.
    files[`${folder}/node_modules/${ownPackage}/package.json`] = JSON.stringify({ name: ownPackage, version: '1.0.0' });
  }
  return {
    ...files,
    [`${folder}/package.json`]: JSON.stringify(manifest),
    'pnpm-lock.yaml': (text) => {
      const lockfile = text.replaceAll('\r\n', '\n');
      const [, game] = /^  libs\/mechanaria\/games\/pocket-lines:\n    dependencies:\n((?: {4}.*\n)+)/m.exec(lockfile);
      const own = ownPackage ? `      ${ownPackage}:\n        specifier: 1.0.0\n        version: 1.0.0\n` : '';
      const added = { importers: `  ${folder}:\n    dependencies:\n${own}${game.replaceAll('link:../../', 'link:../../../')}\n` };
      if (ownPackage) {
        added.packages = `  ${ownPackage}@1.0.0:\n    resolution: {integrity: sha512-${'A'.repeat(86)}==}\n\n`;
        added.snapshots = `  ${ownPackage}@1.0.0: {}\n\n`;
      }
      // The first of the file's two documents is about pnpm itself.
      const start = lockfile.lastIndexOf('\n---\n');
      return lockfile.slice(0, start) + lockfile.slice(start).replace(/^(\w+):\n\n/gm, (heading, name) => heading + (added[name] ?? ''));
    },
  };
}
const newLibraryUsingZod = () => {
  const folder = 'libs/mechanaria/modules/made-by-a-test/frontend';
  const changes = newLibrary(folder);
  const manifest = JSON.parse(changes[`${folder}/package.json`]);
  manifest.dependencies.zod = '4.6.7';
  return {
    ...changes,
    [`${folder}/package.json`]: JSON.stringify(manifest),
    'pnpm-lock.yaml': (text) => {
      const heading = `  ${folder}:\n    dependencies:\n`;
      return changeText(changes['pnpm-lock.yaml'](text), heading, heading + dependency('zod', '4.6.7', '4.6.7'));
    },
  };
};
const project = (name, ...tags) => ({ [`apps/${name}/project.json`]: JSON.stringify({ name, tags }) });

const site = ['site'];
const mechanaria = ['mechanaria'];
const studio = ['workspace', 'browser_api', 'browser', 'release_studio_preview'];
const rust = ['workspace', 'browser_api', 'browser', 'release'];
const otherProductJobs = Object.values(productJobs).filter((job) => job !== productJobs[emotiona]);
const scenaria = ['scenaria', ...scenariaCompanionJobs];
const everything = ['hosted_release', ...otherProductJobs, ...scenariaCompanionJobs, ...rust, 'deploy_checks', 'other_projects'];
const studioSource = 'apps/emotiona/studio/src/main.tsx';
const consumerSource = 'libs/shared/emotiona-consumer/src/index.ts';

const mechanariaProjects = git(root, 'ls-files', 'apps/mechanaria/**/project.json', 'libs/mechanaria/**/project.json').trim().split('\n')
  .map((file) => {
    const project = JSON.parse(readFileSync(join(root, file), 'utf8'));
    const manifest = JSON.parse(readFileSync(join(root, dirname(file), 'package.json'), 'utf8'));
    return { ...project, packages: { ...manifest.dependencies, ...manifest.devDependencies } };
  });
const hasKind = (project, kinds) => kinds.some((kind) => project.tags.includes(`type:${kind}`));
const mechanariaNames = (takes) => mechanariaProjects.filter(takes).map(({ name }) => name).join();
const usingMechanariaCore = mechanariaNames((project) => !hasKind(project, ['tools', 'theme', 'parts']));
const projectsByName = new Map(mechanariaProjects.map((project) => [project.name, project]));
function reachesPackage(project, name, seen = new Set()) {
  if (project.name === name || Object.hasOwn(project.packages, name)) return true;
  if (seen.has(project.name)) return false;
  seen.add(project.name);
  return Object.entries(project.packages).some(([dependency, version]) => {
    const next = projectsByName.get(dependency);
    return next && version.startsWith('workspace:') && reachesPackage(next, name, seen);
  });
}
const usingSharedUi = mechanariaNames((project) => reachesPackage(project, '@slotbench/ui'));
const usingMechanariaTheme = mechanariaNames((project) => reachesPackage(project, 'mechanaria-theme'));

// Every Emotiona project, by the part of the workspace job that checks it.
const emotionaFolders = git(root, 'ls-files', '*/project.json').split('\n').map(dirname)
  .filter((folder) => JSON.parse(readFileSync(join(root, folder, 'project.json'), 'utf8')).tags?.includes('product:emotiona'));
const namesIn = (takes) => emotionaFolders.filter(takes)
  .map((folder) => JSON.parse(readFileSync(join(root, folder, 'project.json'), 'utf8')).name).join();
const isCrate = (folder) => existsSync(join(root, folder, 'Cargo.toml'));
const allParts = {
  'rust-apps': namesIn((folder) => isCrate(folder) && folder.startsWith('apps/')),
  'rust-libs': namesIn((folder) => isCrate(folder) && !folder.startsWith('apps/')),
  web: namesIn((folder) => !isCrate(folder)),
};

// runs lists the jobs, ships says whether a push builds a release of Scenaria, checks the projects of a job, and parts the projects of each part of
// the workspace job. Every case here runs in parallel.
const cases = {
  // One or more for each row of the table in docs/plans/slotbench-monorepo.md.
  documents: { changes: { 'README.md': edit, 'apps/emotiona/studio/README.md': '# Studio\n', 'docs/plans.md': edit }, runs: [] },
  "Animatica's frame": { changes: { 'apps/animatica/src/frame.tsx': edit }, runs: ['animatica'], checks: { animatica: 'animatica' } },
  "Animatica's parts trial": {
    changes: { 'apps/animatica/trials/parts/src/kinds.ts': edit },
    runs: ['animatica'],
    checks: { animatica: 'animatica-parts-trial' },
  },
  "Animatica's contributor instructions": { changes: { 'apps/animatica/AGENTS.md': edit }, runs: [] },
  'the site': { changes: { 'apps/site/src/index.ts': edit }, runs: site },
  'a package only the site uses': {
    changes: { 'apps/site/package.json': edit, 'pnpm-lock.yaml': updatePackage('@cloudflare/vite-plugin') }, runs: everything,
  },
  Studio: {
    changes: { [studioSource]: edit }, runs: studio, checks: { workspace: 'emotiona-studio' }, parts: { web: 'emotiona-studio' }, rust: false,
  },
  'a package only Studio uses': {
    changes: { 'pnpm-lock.yaml': updatePackage('react-joyride') }, runs: everything,
  },
  'React, which both studios, Scenaria and the shared interface library use': {
    changes: { 'pnpm-lock.yaml': updatePackage('react') },
    runs: everything,
  },
  'the shared interface library': {
    changes: { 'libs/shared/ui/src/button/button.css': edit }, runs: ['mechanaria', 'animatica', ...scenaria, ...studio, 'other_projects'],
    checks: { mechanaria: usingSharedUi, animatica: 'animatica', scenaria: 'scenaria,scenaria-libs', workspace: 'emotiona-studio', other_projects: 'shared-ui' },
    parts: { web: 'emotiona-studio' }, rust: false,
  },
  "a color of Mechanaria's theme": {
    changes: { 'libs/mechanaria/theme/src/mechanaria.css': edit }, runs: mechanaria, checks: { mechanaria: usingMechanariaTheme },
  },
  // Two products read math packages with it.
  'the consumer SDK': {
    changes: { [consumerSource]: edit }, runs: [...studio, 'mechanaria', 'other_projects'],
    checks: {
      workspace: 'emotiona-studio',
      mechanaria: 'mechanaria-client,mechanaria-game-folder,mechanaria-play-money-operator-backend,mechanaria-round-picker-backend,mechanaria-server',
      other_projects: 'emotiona-consumer',
    },
    parts: { web: 'emotiona-studio' }, rust: false,
  },
  'an archive that the consumer SDK tests read': {
    changes: { 'libs/emotiona/export/tests/fixtures/new.json': '{}\n' }, runs: [...rust, 'mechanaria', 'other_projects'],
    checks: { other_projects: 'emotiona-consumer' }, rust: true,
  },
  'the shared image-host library': {
    changes: { 'libs/shared/image-host/src/client.ts': edit },
    runs: ['animatica', ...scenaria, 'other_projects'],
    checks: {
      animatica: 'animatica,animatica-parts-trial',
      scenaria: 'scenaria,scenaria-libs',
      other_projects: 'shared-image-host,shared-pictures',
    },
    rust: false,
  },
  'the shared scene library': {
    changes: { 'libs/shared/scene/src/drawing.ts': edit },
    runs: ['animatica', 'mechanaria', ...scenaria, 'other_projects'],
    checks: {
      animatica: 'animatica,animatica-document,animatica-motion-trial,animatica-parts-trial',
      mechanaria: 'mechanaria-client,mechanaria-engine-frontend,mechanaria-game-folder,mechanaria-server,mechanaria-studio,mechanaria-studio-preview',
      scenaria: 'scenaria,scenaria-libs',
      other_projects: 'shared-motion,shared-pictures,shared-scene',
    },
    rust: false,
  },
  'the shared lint rule': {
    changes: { 'libs/shared/lint/src/product-boundaries.ts': edit }, runs: ['site', 'mechanaria', 'animatica', ...scenaria, ...studio, 'other_projects'],
    checks: { site: 'site', animatica: 'animatica,animatica-document,animatica-motion-trial,animatica-parts-trial', scenaria: 'scenaria,scenaria-libs', workspace: 'emotiona-studio', other_projects: 'emotiona-consumer,hosted-app,login-pages,shared-image-host,shared-lint,shared-motion,shared-pictures,shared-scene,shared-ui' }, rust: false,
  },
  'a crate': {
    changes: { 'libs/emotiona/core/src/lib.rs': edit },
    runs: rust, checks: { workspace: 'emotiona-api,emotiona-core,emotiona-studio' }, rust: true,
    parts: { 'rust-apps': 'emotiona-api', 'rust-libs': 'emotiona-core', web: 'emotiona-studio' },
  },
  'a Studio package with the runtime package list': {
    changes: { 'pnpm-lock.yaml': updatePackage('react-joyride'), 'apps/emotiona/runtime-packages.json': edit },
    runs: everything,
  },
  // The consumer SDK is checked with the list, so whatever uses the SDK is too.
  'the runtime package list': {
    changes: { 'apps/emotiona/runtime-packages.json': edit }, runs: [...studio, 'mechanaria', 'other_projects'],
    checks: { workspace: 'emotiona-studio', other_projects: 'emotiona-consumer' }, parts: { web: 'emotiona-studio' }, rust: false,
  },
  'the version rule': { changes: { 'apps/emotiona/release-rule.json': edit }, runs: everything },
  'a Cargo file': { changes: { 'Cargo.lock': edit }, runs: rust, rust: true },
  'a shared fixture': {
    changes: { 'docs/emotiona/reel-strips/v3/examples.json': edit },
    runs: rust, checks: { workspace: 'emotiona-api,emotiona-core,emotiona-studio' }, rust: true,
  },
  // A crate with a workspace of its own, which the browser tests and the release leave out.
  'the chat worker': {
    changes: { 'apps/emotiona/chat-worker/src/main.rs': edit }, runs: ['workspace'], checks: { workspace: 'emotiona-chat-worker' }, rust: true,
    parts: { 'rust-apps': 'emotiona-chat-worker' },
  },
  'the chat scripts': { changes: { 'scripts/chat/send.ts': edit }, runs: ['workspace'], checks: { workspace: 'chat-scripts' }, rust: false },
  'a Mechanaria library': {
    changes: { 'libs/mechanaria/engine/core/src/contract/index.ts': edit },
    runs: mechanaria, checks: { mechanaria: usingMechanariaCore },
  },
  "Mechanaria's tools": {
    changes: { 'libs/mechanaria/tools/src/eslint.ts': edit },
    runs: mechanaria, checks: { mechanaria: mechanariaProjects.map(({ name }) => name).join() },
  },
  'a new Mechanaria library with a package of its own': {
    changes: newLibrary('libs/mechanaria/modules/made-by-a-test/frontend', 'only-this-library-uses-it'),
    reshapes: true, runs: everything,
  },
  'a new Mechanaria library without a new package': {
    changes: newLibrary('libs/mechanaria/modules/made-by-a-test/frontend'), reshapes: true,
    runs: mechanaria, checks: { mechanaria: 'mechanaria-made-by-a-test-frontend' },
  },
  'a new Mechanaria library with an already resolved package': {
    changes: newLibraryUsingZod(), reshapes: true, runs: mechanaria, checks: { mechanaria: 'mechanaria-made-by-a-test-frontend' },
  },
  'a workspace link in one product': {
    changes: lockfileChange((text) => addLink(text, 'apps/mechanaria/studio', '../../../libs/shared/lint')), runs: mechanaria,
    checks: { mechanaria: 'mechanaria-studio' },
  },
  'workspace links in two products': {
    changes: lockfileChange((text) => addLink(addLink(text, 'apps/site', '../../libs/shared/ui'), 'apps/mechanaria/studio', '../../../libs/shared/lint')),
    runs: [...site, ...mechanaria],
  },
  'a workspace link in a shared library': {
    changes: lockfileChange((text) => addLink(text, 'libs/shared/scene', '../ui')),
    runs: ['animatica', 'mechanaria', ...scenaria, 'other_projects'],
    checks: { animatica: 'animatica,animatica-document,animatica-motion-trial,animatica-parts-trial', other_projects: 'shared-motion,shared-pictures,shared-scene' },
  },
  'a removed importer with workspace links and an already resolved dependency': {
    changes: lockfileChange((text) => text.replace(/^  apps\/mechanaria\/studio:\n(?: +[^\n]*\n)+/m, '')), runs: mechanaria,
  },
  'the workspace links and font dependency from #698': { changes: lockfileChange(undo698), runs: everything },
  'the first lockfile document': { changes: lockfileChange((text) => changeText(text, 'specifier: 12.29.0', 'specifier: 12.29.1')), runs: everything },
  'a lockfile setting': { changes: lockfileChange((text) => changeText(text, 'autoInstallPeers: true', 'autoInstallPeers: false')), runs: everything },
  'a lockfile override': { changes: lockfileChange((text) => changeText(text, 'overrides:\n', 'overrides:\n  new-override: 1.0.0\n')), runs: everything },
  'a patched dependency': {
    changes: lockfileChange((text) => changeText(text, 'overrides:\n', 'patchedDependencies:\n  zod@4.6.7:\n    hash: deadbeef\n    path: zod.patch\n\noverrides:\n')),
    runs: everything,
  },
  'a changed snapshot': { changes: lockfileChange((text) => changeText(text, '  zod@4.6.7: {}', '  zod@4.6.7:\n    optional: true')), runs: everything },
  'a removed snapshot alongside a link': {
    changes: lockfileChange((text) => changeText(addLink(text, 'apps/site', '../../libs/shared/ui'), '  zod@4.6.7: {}\n', '')), runs: everything,
  },
  'a removed package alongside a link': {
    changes: lockfileChange((text) => {
      const entry = /^  zod@4\.6\.7:\n(?: {4}[^\n]*\n)+/m.exec(text)?.[0];
      assert.ok(entry);
      return changeText(addLink(text, 'apps/site', '../../libs/shared/ui'), entry, '');
    }),
    runs: everything,
  },
  'a link outside the workspace': { changes: lockfileChange((text) => addLink(text, 'apps/site', '../../../outside')), runs: everything },
  'a link to the workspace root': { changes: lockfileChange((text) => addLink(text, 'apps/site', '../..')), runs: everything },
  'a link to an importer without an Nx project': {
    changes: lockfileChange((text) => addLink(text, 'apps/site', '../../libs/shared/ui')),
    unlistedRoot: 'libs/shared/ui', runs: everything,
  },
  'a removed link to an importer without an Nx project': {
    changes: lockfileChange((text) => {
      const importer = /^  apps\/site:\n(?: +[^\n]*\n)+/m.exec(text)?.[0];
      assert.ok(importer);
      return changeText(text, importer, changeText(importer,
        dependency("'@slotbench/lint'", 'workspace:*', 'link:../../libs/shared/lint'), ''));
    }),
    unlistedRoot: 'libs/shared/lint', runs: site,
  },
  'a malformed lockfile': { changes: { 'pnpm-lock.yaml': '[' }, runs: everything },
  'an absent lockfile': { changes: { 'pnpm-lock.yaml': null }, runs: everything },
  Scenaria: { changes: { 'apps/scenaria/api/http.ts': edit }, runs: scenaria, checks: { scenaria: 'scenaria' } },
  "a Scenaria library that the app uses": {
    changes: { 'libs/scenaria/scene/index.ts': edit }, runs: scenaria, checks: { scenaria: 'scenaria,scenaria-libs' },
  },
  "Scenaria's documents": { changes: { 'apps/scenaria/README.md': edit, 'libs/scenaria/renderer/README.md': edit, 'docs/plans/concept-layers.md': edit }, runs: [] },
  'a package only Scenaria uses': { changes: { 'pnpm-lock.yaml': updatePackage('fastify') }, runs: everything },
  'deploy scripts': { changes: { 'deploy/ci/deploy.sh': edit }, runs: ['deploy_checks'] },
  'release scripts': { changes: { 'scripts/release/build.sh': edit }, runs: ['release'] },
  'a workflow': { changes: { '.github/workflows/promote.yml': edit }, runs: everything },
  'a CI script': { changes: { 'scripts/ci/check.mjs': edit }, runs: everything },
  'nx.json': { changes: { 'nx.json': edit }, runs: everything, parts: allParts },
  // New Emotiona projects land in a part without an entry in a list.
  'a new crate and a new library of Emotiona': {
    changes: {
      'libs/emotiona/new-crate/project.json': JSON.stringify({ name: 'new-crate', tags: ['product:emotiona'] }),
      'libs/emotiona/new-crate/Cargo.toml': '[package]\nname = "new-crate"\n',
      'libs/emotiona/new-library/project.json': JSON.stringify({ name: 'new-library', tags: ['product:emotiona'] }),
    },
    reshapes: true, runs: rust, rust: true,
    parts: { ...allParts, 'rust-libs': `${allParts['rust-libs']},new-crate`, web: `${allParts.web},new-library` },
  },
  'the root package.json': { changes: { 'package.json': edit }, runs: everything },
  'pnpm-workspace.yaml': { changes: { 'pnpm-workspace.yaml': edit }, runs: everything },
  '.nvmrc': { changes: { '.nvmrc': edit }, runs: everything },
  'a path no row covers': { changes: { 'new-area/file.txt': 'new\n', [studioSource]: edit }, runs: everything },
  'a lockfile change that affects no project': { changes: { 'pnpm-lock.yaml': updatePackage('jose') }, runs: everything },

  // Several rows run all of their jobs.
  'the site and a document of Studio': { changes: { 'apps/site/src/index.ts': edit, 'apps/emotiona/studio/README.md': '# Studio\n' }, runs: site },
  'the site, Studio and deploy scripts': {
    changes: { 'apps/site/src/index.ts': edit, [studioSource]: edit, 'deploy/ci/deploy.sh': edit }, runs: ['site', ...studio, 'deploy_checks'],
  },
  'Studio and release scripts': { changes: { [studioSource]: edit, 'scripts/release/build.sh': edit }, runs: rust, rust: false },
  'a package every product and the shared libraries use': {
    changes: { 'pnpm-lock.yaml': updatePackage('typescript') },
    runs: everything,
  },

  // A tag without a job of its own never leaves a project unchecked.
  'projects without a job of their own': {
    changes: {
      ...project('new-game', 'product:new-game'), ...project('shared', 'product:shared'),
      ...project('untagged'), ...project('two-products', 'product:emotiona', 'product:site'),
    },
    reshapes: true, runs: ['other_projects'], checks: { other_projects: 'new-game,shared,two-products,untagged' },
  },
  'a shared library that the site uses': {
    changes: {
      ...project('shared', 'product:shared'),
      'apps/site/project.json': (text) => JSON.stringify({ ...JSON.parse(text), implicitDependencies: ['shared'] }),
    },
    reshapes: true, runs: ['site', 'other_projects'], checks: { other_projects: 'shared' },
  },
  // Nx cannot read the projects, so the jobs select theirs by tag.
  'a broken project': {
    changes: { 'apps/site/project.json': '{' },
    reshapes: true, runs: everything,
    checks: {
      ...Object.fromEntries(Object.entries(productJobs).map(([tag, job]) => [job, `tag:${tag}`])),
      other_projects: ['*', ...Object.keys(productJobs).map((tag) => `!tag:${tag}`)].join(','),
    },
    parts: { all: 'tag:product:emotiona' },
  },

  // A push that counts runs all of Emotiona and builds the release, whatever Nx says.
  'a push of Studio': {
    event: 'push', changes: { [studioSource]: edit }, version: 'counted', runs: [...rust, 'deploy_checks'], rust: true,
  },
  'a push of Studio and the site': {
    event: 'push', changes: { [studioSource]: edit, 'apps/site/src/index.ts': edit }, version: 'counted', runs: ['site', ...rust, 'deploy_checks'], rust: true,
  },
  // Any other push runs what changed, and builds no release.
  'a push of Mechanaria': {
    event: 'push', changes: { 'libs/mechanaria/engine/core/src/contract/index.ts': edit }, version: 'uncounted', runs: mechanaria,
  },
  'a push of the site': { event: 'push', changes: { 'apps/site/src/index.ts': edit }, version: 'uncounted', runs: site },
  'a push of Studio tests': {
    event: 'push', changes: { 'apps/emotiona/studio/src/new.test.ts': 'test\n' }, version: 'uncounted', runs: ['workspace', 'browser_api', 'browser'],
  },
  'a push of a new Mechanaria library with a package of its own': {
    event: 'push', changes: newLibrary('libs/mechanaria/modules/made-by-a-test/frontend', 'only-this-library-uses-it'),
    reshapes: true, version: 'uncounted', runs: everything.filter((job) => job !== 'release'), ships: false,
  },
  'a push of a new Mechanaria library': {
    event: 'push', changes: newLibrary('libs/mechanaria/modules/made-by-a-test/frontend'), reshapes: true, version: 'uncounted',
    runs: mechanaria, rust: false, ships: false,
  },
  'a push of a link in Scenaria': {
    event: 'push', changes: lockfileChange((text) => addLink(text, 'apps/scenaria', '../../libs/shared/emotiona-consumer')),
    version: 'uncounted', runs: scenaria, ships: true,
  },
  "a push of a link in Emotiona's Studio": {
    event: 'push', changes: lockfileChange((text) => addLink(text, 'apps/emotiona/studio', '../../../libs/shared/lint')),
    version: 'uncounted', runs: ['workspace', 'browser_api', 'browser'], rust: false, ships: false,
  },
  'a push of a workflow': {
    event: 'push', changes: { '.github/workflows/promote.yml': edit }, version: 'uncounted', runs: everything.filter((job) => job !== 'release'), ships: false,
  },
  'a push of Scenaria': { event: 'push', changes: { 'apps/scenaria/api/http.ts': edit }, version: 'uncounted', runs: scenaria, ships: true },
  'a push of a Scenaria library': { event: 'push', changes: { 'libs/scenaria/scene/index.ts': edit }, version: 'uncounted', runs: scenaria, ships: true },
  'a push of the shared image-host library': {
    event: 'push', changes: { 'libs/shared/image-host/src/client.ts': edit }, version: 'uncounted',
    runs: ['animatica', ...scenaria, 'other_projects'], checks: { animatica: 'animatica,animatica-parts-trial', scenaria: 'scenaria,scenaria-libs', other_projects: 'shared-image-host,shared-pictures' }, ships: true,
  },
  "a push of the shared image-host library's documents": {
    event: 'push', changes: { 'libs/shared/image-host/README.md': edit }, version: 'uncounted', runs: [], ships: false,
  },
  'a push of the shared scene library': {
    event: 'push', changes: { 'libs/shared/scene/src/drawing.ts': edit }, version: 'uncounted',
    runs: ['animatica', 'mechanaria', ...scenaria, 'other_projects'], ships: true,
  },
  'a push of the hosted server': {
    event: 'push', changes: { 'libs/shared/hosted-app/src/server.ts': edit }, version: 'uncounted',
    runs: ['hosted_release', 'other_projects'], checks: { other_projects: 'hosted-app' }, hosted: true,
  },
  'a push of the shared motion library': {
    event: 'push', changes: { 'libs/shared/motion/src/moment.ts': edit }, version: 'uncounted',
    runs: ['animatica', 'mechanaria', 'other_projects'],
    checks: {
      animatica: 'animatica,animatica-document,animatica-motion-trial,animatica-parts-trial',
      mechanaria: 'mechanaria-client,mechanaria-engine-frontend,mechanaria-game-folder,mechanaria-server,mechanaria-studio,mechanaria-studio-preview',
      other_projects: 'shared-motion,shared-pictures',
    },
    ships: false,
  },
  "a push of the shared scene library's documents": {
    event: 'push', changes: { 'libs/shared/scene/README.md': edit }, version: 'uncounted', runs: [], ships: false,
  },
  'a push of the shared interface library reset': {
    event: 'push', changes: { 'libs/shared/ui/src/base.css': edit }, version: 'uncounted',
    runs: ['animatica', 'mechanaria', ...scenaria, 'workspace', 'browser_api', 'browser', 'other_projects'], ships: true,
  },
  "a push of the shared interface library's Storybook settings": {
    event: 'push', changes: { 'libs/shared/ui/.storybook/main.ts': edit }, version: 'uncounted',
    runs: ['animatica', 'mechanaria', ...scenaria, 'workspace', 'browser_api', 'browser', 'other_projects'], ships: false,
  },
  "a push of Scenaria's theme colors": {
    event: 'push', changes: { 'libs/scenaria/ui/scenaria.css': edit }, version: 'uncounted', runs: scenaria, ships: true,
  },
  'a push of the Pocket Lines scene': {
    event: 'push', changes: { 'libs/mechanaria/games/pocket-lines/scene/scene.json': edit }, runs: ['animatica', ...mechanaria], ships: false,
  },
  'a push of the Mechanaria client size': {
    event: 'push', changes: { 'apps/mechanaria/client/client-size.json': edit }, runs: ['animatica', ...mechanaria], ships: false,
  },
  "a push of Scenaria's packages": {
    event: 'push', changes: { 'pnpm-lock.yaml': updatePackage('fastify') }, version: 'uncounted',
    runs: everything.filter((job) => job !== 'release'), ships: false,
  },
  'a push of release scripts': { event: 'push', changes: { 'scripts/release/build.sh': edit }, version: 'uncounted', runs: [] },
  'a push of a CI script': {
    event: 'push', changes: { 'scripts/ci/check.mjs': edit }, version: 'uncounted', runs: everything.filter((job) => job !== 'release'), rust: true,
  },
  'a push with an unknown base': {
    event: 'push', unknownBase: true, ships: true, hosted: true, changes: { 'README.md': edit }, version: 'uncounted', runs: everything.filter((job) => job !== 'release'), rust: true,
  },
};

// The route names the affected projects, or the tag of all of them when it cannot tell.
describe('the two parts of the Mechanaria job test each app in a browser once', { concurrency: 4 }, () => {
  const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  const exclusions = [...workflow.matchAll(/ nx run-many --projects="\$PROJECTS" --exclude=(\S+) --targets=e2e /g)].map(([, value]) => value.replaceAll("'", ''));
  const withBrowserTests = async (projects, exclude) => JSON.parse((await runFile(process.execPath, [
    fileURLToPath(import.meta.resolve('nx')), 'show', 'projects', `--projects=${projects}`, '--with-target=e2e', '--json', ...(exclude ? [`--exclude=${exclude}`] : []),
  ], { cwd: root, env: { ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true', FORCE_COLOR: '0' } })).stdout);
  for (const [projects, apps] of [
    ['tag:product:mechanaria', ['mechanaria-client', 'mechanaria-studio']],
    ['mechanaria-client,mechanaria-engine-core,mechanaria-studio', ['mechanaria-client', 'mechanaria-studio']],
    ['mechanaria-client', ['mechanaria-client']],
    ['mechanaria-studio', ['mechanaria-studio']],
    ['mechanaria-engine-core', []],
  ]) {
    test(projects, async () => {
      assert.equal(exclusions.length, 2);
      const [all, ...parts] = await Promise.all([undefined, ...exclusions].map((exclude) => withBrowserTests(projects, exclude)));
      for (const app of apps) assert.ok(all.includes(app), app);
      assert.deepEqual(parts.flat().sort(), all.sort());
    });
  }
});

describe('the two parts of the Mechanaria job test each project unit suite once', { concurrency: 4 }, () => {
  const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  const exclusions = [...workflow.matchAll(/ nx run-many --projects="\$PROJECTS" --exclude=(\S+) --targets=test /g)].map(([, value]) => value.replaceAll("'", ''));
  const withUnitTests = async (projects, exclude) => JSON.parse((await runFile(process.execPath, [
    fileURLToPath(import.meta.resolve('nx')), 'show', 'projects', `--projects=${projects}`, '--with-target=test', '--json', ...(exclude ? [`--exclude=${exclude}`] : []),
  ], { cwd: root, env: { ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true', FORCE_COLOR: '0' } })).stdout);
  for (const [projects, expected] of [
    ['tag:product:mechanaria', ['mechanaria-client', 'mechanaria-studio']],
    ['mechanaria-client,mechanaria-engine-core,mechanaria-studio', ['mechanaria-client', 'mechanaria-engine-core', 'mechanaria-studio']],
    ['mechanaria-client', ['mechanaria-client']],
    ['mechanaria-studio', ['mechanaria-studio']],
    ['mechanaria-engine-core', ['mechanaria-engine-core']],
  ]) {
    test(projects, async () => {
      assert.equal(exclusions.length, 2);
      const [all, ...parts] = await Promise.all([undefined, ...exclusions].map((exclude) => withUnitTests(projects, exclude)));
      for (const project of expected) assert.ok(all.includes(project), project);
      assert.deepEqual(parts.flat().sort(), all.sort());
    });
  }
});

const sorted = (list) => list.split(',').sort().join();
test('a pull request changing shared motion routes Animatica and Mechanaria and leaves unrelated jobs off', async () => {
  const { route } = await routeFor({ changes: { 'libs/shared/motion/src/moment.ts': edit } });
  assert.deepEqual(jobNames.filter((job) => route.jobs[job]).sort(), ['animatica', 'mechanaria', 'other_projects']);
  assert.equal(sorted(route.projects.animatica), 'animatica,animatica-document,animatica-motion-trial,animatica-parts-trial');
  assert.equal(sorted(route.projects.mechanaria), 'mechanaria-client,mechanaria-engine-frontend,mechanaria-game-folder,mechanaria-server,mechanaria-studio,mechanaria-studio-preview');
  assert.equal(sorted(route.projects.other_projects), 'shared-motion,shared-pictures');
});

describe('the route of a change to', { concurrency: Math.min(8, availableParallelism()) }, () => {
  for (const [name, { runs, ships = false, hosted = false, checks = {}, parts, version, rust: checksRust, ...change }] of Object.entries(cases)) {
    test(name, async () => {
      const { change: { version: state }, route } = await routeFor(change);
      assert.deepEqual(jobNames.filter((job) => route.jobs[job]).sort(), [...runs].sort());
      assert.equal(route.hostedRelease, hosted, 'a release of Animatica and Mechanaria');
      assert.equal(route.scenariaRelease, ships, 'a release of Scenaria');
      for (const [job, names] of Object.entries(checks)) assert.equal(sorted(route.projects[job]), sorted(names), job);
      if (parts) {
        const found = route.parts.map(({ name: part, projects: names }) => [part, sorted(names)]);
        assert.deepEqual(Object.fromEntries(found), Object.fromEntries(Object.entries(parts).map(([part, names]) => [part, sorted(names)])));
      }
      if (checksRust !== undefined) assert.equal(route.rust, checksRust, 'Rust checks');
      if (version) assert.equal(state, version);
      if (state === 'counted') {
        for (const job of ['workspace', 'browser_api', 'browser']) assert.ok(route.jobs[job], `a change with a version runs ${job}`);
        assert.ok(route.jobs.release || route.jobs.release_studio_preview, 'a change with a version builds or rehearses a release');
      }
    });
  }
});
