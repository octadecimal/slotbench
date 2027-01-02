import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import clientTests from '../../apps/mechanaria/client/playwright.config.mjs';
import { animaticaParts, browserShards, checkBrowser, checkJobs, checkPartJobs, mechanariaParts, partJobs, readRoute, checkScenariaBrowser, scenariaBrowserShards, skipExceptions } from './check.mjs';
import { browserParts } from './scenaria-browser-parts.mjs';
import { studioBrowserParts } from './studio-browser-parts.mjs';
import { animaticaBrowserParts } from './animatica-browser-parts.mjs';
import { emotiona, jobNames, jobPurposes, otherProjectsJob, productJobs, scenariaCompanionJobs, workspaceParts, workspaceTasks } from './route-table.mjs';

const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const jobBlock = (name) => {
  const match = workflow.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [A-Za-z0-9_-]+:\\n|(?![\\s\\S]))`, 'm'));
  assert.ok(match, `expected job ${name} in .github/workflows/ci.yml`);
  return match[1].replace(/^[ \t]*#.*\n/gm, '');
};

const studio = ['workspace', 'browser_api', 'browser', 'release_studio_preview'];
const rust = ['workspace', 'browser_api', 'browser', 'release'];
const otherProductJobs = Object.values(productJobs).filter((job) => job !== productJobs[emotiona]);
const scenaria = ['scenaria', ...scenariaCompanionJobs];
const everything = [...rust, 'deploy_checks', 'hosted_release', ...otherProductJobs, ...scenariaCompanionJobs];
const live = 'a'.repeat(40);

// A valid route that runs these jobs.
function routeOf(jobs, { version = 'counted', documentsOnly = false, checksRust = true, rustReference = '', scenariaRelease = false, hostedRelease = false } = {}) {
  const works = jobs.includes('workspace') || jobs.includes('workspace_trusted');
  const web = { name: 'web', projects: 'chat-scripts,emotiona-studio', rust: false, tasks: ['studio-cache-test', ...(jobs.includes('browser') ? ['browser-list'] : [])] };
  const crates = [
    { name: 'rust-apps', projects: 'emotiona-api', rust: true, tasks: [] },
    { name: 'rust-libs', projects: 'emotiona-contract,emotiona-core', rust: true, tasks: ['remote-cache-test', 'cargo-cache-test'] },
  ];
  const parts = works ? [...(checksRust ? crates : []), web] : [];
  return {
    base: 'b'.repeat(40), version, documentsOnly, rust: works && checksRust, rustReference, scenariaRelease, hostedRelease, parts,
    jobs: Object.fromEntries(jobNames.map((job) => [job, jobs.includes(job)])),
    projects: {
      workspace: parts.map(({ projects }) => projects).join(','), ...Object.fromEntries(otherProductJobs.map((job) => [job, jobs.includes(job) ? job : ''])),
      other_projects: jobs.includes('other_projects') ? 'new-game' : '',
    },
  };
}
const passing = (route) => Object.fromEntries(jobNames.map((job) => [job, { result: route.jobs[job] ? 'success' : 'skipped' }]));
const needsOf = (route, results = {}) => ({
  hygiene: { result: 'success', outputs: { route: JSON.stringify(route) } },
  routing_tests: { result: route.documentsOnly ? 'skipped' : 'success' },
  ...passing(route),
  ...results,
});
const contextOf = (route, eventName) => ({ eventName, versionState: route.version });

const valid = {
  'documents in a pull request': [routeOf([], { version: 'uncounted', documentsOnly: true }), 'pull_request'],
  'documents without the version rule': [routeOf([], { version: 'off', documentsOnly: true }), 'push'],
  'the site': [routeOf(['site'], { version: 'uncounted' }), 'pull_request'],
  Mechanaria: [routeOf(['mechanaria'], { version: 'uncounted' }), 'pull_request'],
  Scenaria: [routeOf(scenaria, { version: 'uncounted' }), 'pull_request'],
  Studio: [routeOf(studio, { checksRust: false }), 'pull_request'],
  'a crate': [routeOf(rust), 'pull_request'],
  'chat scripts': [routeOf(['workspace'], { version: 'uncounted', checksRust: false }), 'pull_request'],
  'deploy scripts': [routeOf(['deploy_checks'], { version: 'uncounted' }), 'pull_request'],
  'release scripts': [routeOf(['release'], { version: 'uncounted' }), 'pull_request'],
  'a new product': [routeOf(['other_projects'], { version: 'uncounted' }), 'pull_request'],
  'everything in a pull request': [routeOf(everything, { version: 'uncounted' }), 'pull_request'],
  'a counted push': [routeOf([...rust, 'deploy_checks']), 'push'],
  'a counted push with the site': [routeOf(everything), 'push'],
  'a counted push with the shared cache': [routeOf(['workspace_trusted', ...everything.slice(1)]), 'push'],
  'a counted push without Rust': [routeOf([...rust, 'deploy_checks'], { checksRust: false, rustReference: live }), 'push'],
  'a push without the version rule': [routeOf(everything, { version: 'off' }), 'push'],
  'an uncounted push of the site': [routeOf(['site'], { version: 'uncounted' }), 'push'],
  'a push of the hosted pages': [routeOf(['hosted_release', 'other_projects'], { version: 'uncounted', hostedRelease: true }), 'push'],
  'a push of Scenaria': [routeOf(scenaria, { version: 'uncounted', scenariaRelease: true }), 'push'],
  'an uncounted push that needs no job': [routeOf([], { version: 'uncounted' }), 'push'],
  'an uncounted push of CI': [routeOf(everything.filter((job) => job !== 'release'), { version: 'uncounted' }), 'push'],
};

test('required check passes when every job of the route succeeded and every other one was skipped', () => {
  for (const [name, [route, event]] of Object.entries(valid)) {
    assert.doesNotThrow(() => checkJobs(needsOf(route), contextOf(route, event)), name);
  }
});

test('required check rejects any other result of any job', () => {
  for (const [name, [route, event]] of Object.entries(valid)) {
    const expectedRoutingTests = route.documentsOnly ? 'skipped' : 'success';
    for (const result of ['success', 'failure', 'cancelled', 'skipped', '', undefined].filter((value) => value !== expectedRoutingTests)) {
      assert.throws(() => checkJobs(needsOf(route, { routing_tests: { result } }), contextOf(route, event)), new RegExp(`routing_tests must be ${expectedRoutingTests}`), `${name}: routing_tests ${result}`);
    }
    const { routing_tests: _, ...missingRoutingTests } = needsOf(route);
    assert.throws(() => checkJobs(missingRoutingTests, contextOf(route, event)), new RegExp(`routing_tests must be ${expectedRoutingTests} \\(got missing\\)`), `${name}: no routing_tests`);
    for (const job of jobNames) {
      const expected = route.jobs[job] ? 'success' : 'skipped';
      for (const result of ['success', 'failure', 'cancelled', 'skipped', '', undefined].filter((value) => value !== expected)) {
        assert.throws(() => checkJobs(needsOf(route, { [job]: { result } }), contextOf(route, event)), new RegExp(`${job} must be ${expected}`), `${name}: ${job} ${result}`);
      }
      const { [job]: _, ...missing } = needsOf(route);
      assert.throws(() => checkJobs(missing, contextOf(route, event)), new RegExp(`${job} must be ${expected} \\(got missing\\)`), `${name}: no ${job}`);
    }
  }
  const [route, event] = valid.Studio;
  assert.throws(() => checkJobs(needsOf(route, { new_job: { result: 'success' } }), contextOf(route, event)), /new_job is not in the route/);
  for (const hygiene of [undefined, { result: 'failure' }, { result: 'cancelled' }, { result: 'skipped' }]) {
    const needs = needsOf(route);
    assert.throws(() => checkJobs({ ...needs, hygiene: hygiene && { ...needs.hygiene, ...hygiene } }, contextOf(route, event)), /hygiene job must succeed/);
  }
  assert.throws(() => checkJobs({ ...needsOf(route), hygiene: { result: 'success' } }, contextOf(route, event)), /not JSON/);
});

test('required check rejects a missing, invalid or contradictory route', () => {
  const [push] = valid['a counted push'];
  const [pull] = valid.Studio;
  const [documents] = valid['documents in a pull request'];
  const [uncounted] = valid['an uncounted push of CI'];
  const change = (route, edits, jobs = {}, projects = {}) => ({
    ...route, ...edits, jobs: { ...route.jobs, ...jobs }, projects: { ...route.projects, ...projects },
  });
  const [scenariaPull] = valid.Scenaria;
  const [scenariaPush] = valid['a push of Scenaria'];
  const { site: _, ...jobsWithoutSite } = pull.jobs;
  for (const [name, event, route] of [
    ['no route', 'pull_request', ''],
    ['no JSON', 'pull_request', '{'],
    ['nothing', 'pull_request', 'null'],
    ['no answers', 'pull_request', '{}'],
    ['a job without an answer', 'pull_request', { ...pull, jobs: jobsWithoutSite }],
    ['an unknown job', 'pull_request', change(pull, {}, { new_job: false })],
    ['an answer in words', 'pull_request', change(pull, {}, { site: 'false' })],
    ['no documents answer', 'pull_request', change(pull, { documentsOnly: undefined })],
    ['no Rust answer', 'pull_request', change(pull, { rust: undefined })],
    ['no version state', 'pull_request', change(pull, { version: '' })],
    ['no projects', 'pull_request', { ...pull, projects: undefined }],
    ['a workspace job without projects', 'pull_request', change(pull, {}, {}, { workspace: '' })],
    ['projects without their job', 'pull_request', change(pull, {}, {}, { other_projects: 'new-game' })],
    ['another event', 'workflow_dispatch', push],
    ['no event', undefined, push],
    // Jobs that cannot run together, or not without each other.
    ['two workspace jobs', 'push', change(push, {}, { workspace_trusted: true })],
    ['the shared cache in a pull request', 'pull_request', change(pull, {}, { workspace: false, workspace_trusted: true })],
    ['browser tests without their API', 'pull_request', change(pull, {}, { browser_api: false })],
    ['browser tests without their list', 'pull_request', change(uncounted, {}, { workspace: false, release: true }, { workspace: '' })],
    ['two release jobs', 'pull_request', change(pull, {}, { release: true })],
    ['a rehearsal on main', 'push', change(uncounted, {}, { release_studio_preview: true })],
    // Scenaria's jobs run together, and only a push that checks Scenaria ships it.
    ['Scenaria without its recovery', 'pull_request', change(scenariaPull, {}, { scenaria_recovery: false })],
    ['the recovery without Scenaria', 'push', change(uncounted, {}, { scenaria: false }, { scenaria: '' })],
    ['no answer about a release of Scenaria', 'push', change(scenariaPush, { scenariaRelease: undefined })],
    ['a release of Scenaria in a pull request', 'pull_request', change(scenariaPull, { scenariaRelease: true })],
    ['a release of an unchecked Scenaria', 'push', change(push, { scenariaRelease: true })],
    ['no answer about the hosted release', 'push', change(push, { hostedRelease: undefined })],
    ['a hosted release in a pull request', 'pull_request', change(pull, { hostedRelease: true }, { hosted_release: true })],
    ['an unchecked hosted release', 'push', change(push, { hostedRelease: true })],
    // Documents, and changes beyond them.
    ['a job for documents', 'pull_request', change(documents, {}, { deploy_checks: true })],
    ['documents with a version', 'push', change(documents, { version: 'counted' })],
    ['a pull request without any job', 'pull_request', change(documents, { documentsOnly: false })],
    // A version needs all of Emotiona and a release, and no version means no release.
    ['a version without the browser tests', 'pull_request', change(pull, {}, { browser: false, browser_api: false, release: true, release_studio_preview: false })],
    ['a version without the workspace', 'push', change(push, {}, { workspace: false }, { workspace: '' })],
    ['a version without a rehearsal', 'pull_request', change(pull, {}, { release_studio_preview: false })],
    ['a counted push without a release', 'push', change(push, {}, { release: false })],
    ['a counted push without the deploy tests', 'push', change(push, {}, { deploy_checks: false })],
    ['a push without the rule and without a release', 'push', change(push, { version: 'off' }, { release: false })],
    ['an uncounted push with a release', 'push', change(uncounted, {}, { release: true })],
    // Rust is skipped only on a push that names the release that passed.
    ['a release without Rust checks', 'push', change(push, { rust: false })],
    ['a Rust skip that names no commit', 'push', change(push, { rust: false, rustReference: 'main' })],
    ['a Rust skip that runs Rust', 'push', change(push, { rustReference: live })],
    ['a Rust skip in a pull request', 'pull_request', change(pull, { rustReference: live })],
    ['a Rust skip without a version', 'push', change(uncounted, { rust: false, rustReference: live })],
  ]) {
    const text = typeof route === 'string' ? route : JSON.stringify(route);
    assert.throws(() => readRoute(text, { eventName: event, versionState: route.version ?? 'counted' }), /route from the hygiene job is not valid/, name);
  }
  // check judges the version for itself.
  for (const [route, event] of Object.values(valid)) {
    for (const versionState of ['off', 'counted', 'uncounted', '', undefined].filter((state) => state !== route.version)) {
      assert.throws(() => readRoute(JSON.stringify(route), { eventName: event, versionState }), /but this commit is/);
    }
  }
});

test('required check rejects workspace parts that do not add up to the route', () => {
  const [route, event] = valid['a counted push'];
  const [apps, libs, web] = route.parts;
  const refused = (parts, reason, edits = {}) => assert.throws(
    () => checkJobs(needsOf({ ...route, ...edits, parts }), contextOf(route, event)), reason,
  );
  assert.doesNotThrow(() => checkJobs(needsOf({ ...route, parts: [web, libs, apps] }), contextOf(route, event)));
  for (const [parts, reason] of [
    // A project that no part checks, that two parts check, or that the route does not name.
    [[apps, web], /miss the project "emotiona-contract"/],
    [[apps, { ...libs, projects: 'emotiona-contract' }, web], /miss the project "emotiona-core"/],
    [[apps, libs, { ...web, projects: `${web.projects},emotiona-core` }], /have the project "emotiona-core" twice/],
    [[apps, libs, { ...web, projects: `${web.projects},site` }], /have the project "site", which the route does not name/],
    [[apps, libs, { ...web, projects: 'tag:product:emotiona' }], /miss the project/],
    // The job's own tests and the list of browser tests.
    [[apps, { ...libs, tasks: ['cargo-cache-test'] }, web], /miss the task "remote-cache-test"/],
    [[{ ...apps, tasks: ['cargo-cache-test'] }, libs, web], /have the task "cargo-cache-test" twice/],
    [[apps, libs, { ...web, tasks: ['studio-cache-test'] }], /miss the task "browser-list"/],
    [[{ ...apps, tasks: ['new-test'] }, libs, web], /have the task "new-test", which/],
    // Nothing, or something that is not a part.
    [[], /miss the project/],
    [undefined, /no list of workspace parts/],
    ['web', /no list of workspace parts/],
    [[apps, libs, web, null], /is not a workspace part/],
    [[apps, { ...libs, name: 'new' }, web], /"new" is not a workspace part/],
    [[apps, { ...libs, name: 'rust-apps' }, web], /have the name "rust-apps" twice/],
    [[apps, libs, { ...web, projects: '' }], /web has no projects/],
    [[apps, libs, { ...web, projects: ['emotiona-studio'] }], /web has no projects/],
    [[apps, libs, { ...web, projects: `${web.projects},` }], /have the project "", which/],
    [[apps, libs, { ...web, rust: 'false' }], /web is incomplete/],
    [[apps, libs, { ...web, tasks: undefined }], /web is incomplete/],
    [[{ ...apps, rust: false }, { ...libs, rust: false }, web], /Rust answer disagree/],
  ]) refused(parts, reason);
  // Without a workspace job there are no parts.
  const [site] = valid['the site'];
  assert.throws(() => checkJobs(needsOf({ ...site, parts: [web] }), contextOf(site, 'pull_request')), /which the route does not name/);
  // Without a list from Nx, one part checks everything by its tag.
  const all = { name: 'all', projects: 'tag:product:emotiona', rust: true, tasks: Object.keys(workspaceTasks) };
  const byTag = { projects: { ...route.projects, workspace: all.projects } };
  assert.doesNotThrow(() => checkJobs(needsOf({ ...route, ...byTag, parts: [all] }), contextOf(route, event)));
  refused([all, { ...web, projects: all.projects, tasks: [] }], /have the project "tag:product:emotiona" twice/, byTag);
});

test('ci.yml runs each job of the route when the route says so, and check waits for all of them', () => {
  const inWorkflow = [...workflow.slice(workflow.indexOf('\njobs:\n')).matchAll(/^  ([A-Za-z0-9_-]+):\n/gm)].map(([, name]) => name);
  assert.deepEqual(inWorkflow.filter((name) => !['hygiene', 'routing_tests', 'check', 'deploy_dev', 'deploy_scenaria', 'deploy_hosted'].includes(name)).sort(), [...jobNames].sort());
  const routingTests = jobBlock('routing_tests');
  assert.match(routingTests, /^    needs: hygiene$/m);
  assert.match(routingTests, /^    if: \$\{\{ !fromJSON\(needs\.hygiene\.outputs\.route\)\.documentsOnly \}\}$/m);
  assert.doesNotMatch(jobBlock('hygiene'), /Test the routes, the required check and the project graph/);
  for (const name of jobNames) {
    const job = jobBlock(name);
    const dependencies = ['scenaria_browser', 'scenaria_release', 'scenaria_recovery'].includes(name)
      ? /^    needs: \[hygiene, scenaria_build\]$/m : /^    needs: (?:hygiene|\[hygiene, browser_api\])$/m;
    assert.match(job, dependencies, name);
    if (name === 'workspace_trusted') {
      assert.match(job, /^    if: >-\n      \$\{\{ fromJSON\(needs\.hygiene\.outputs\.route\)\.jobs\.workspace_trusted &&\n/m);
      for (const condition of ["github.repository == 'octadecimal/slotbench'", "github.event_name == 'push'", "github.ref == 'refs/heads/main'", 'github.ref_protected']) {
        assert.ok(job.split('    runs-on:')[0].includes(condition), condition);
      }
    } else {
      assert.match(job, new RegExp(`^    if: fromJSON\\(needs\\.hygiene\\.outputs\\.route\\)\\.jobs\\.${name}$`, 'm'));
    }
  }
  const check = jobBlock('check');
  assert.deepEqual(check.match(/^    needs: \[(.*)\]$/m)[1].split(', ').sort(), ['hygiene', 'routing_tests', ...jobNames].sort());
  assert.match(check, /^    if: >-\n      always\(\) &&/m);
  assert.match(check, /^          NEEDS: \$\{\{ toJSON\(needs\) \}\}\n        run: node scripts\/ci\/check\.mjs jobs$/m);
  // One answer for every job, which a re-run of the failed ones keeps.
  assert.match(jobBlock('hygiene'), /^      route: \$\{\{ steps\.route\.outputs\.route \}\}$/m);
  assert.equal(workflow.match(/route\.mjs decide/g).length, 1);

  // Without Nx, each job selects its projects by one product tag, so two tags cannot share a job.
  for (const tag of Object.keys(productJobs)) assert.match(tag, /^product:/);
  assert.equal(new Set(Object.values(productJobs)).size, Object.keys(productJobs).length);

  // Every job for projects checks the ones that the route names for it.
  for (const job of [...Object.values(productJobs), otherProjectsJob]) {
    assert.ok(Object.hasOwn(jobPurposes, job), job);
    // The site is a single project, the workspace job has a list for each part, and Mechanaria splits client unit tests.
    if (job === 'site' || job === 'workspace' || job === 'scenaria' || job === 'mechanaria') continue;
    assert.match(jobBlock(job), new RegExp(
      `^          PROJECTS: \\$\\{\\{ fromJSON\\(needs\\.hygiene\\.outputs\\.route\\)\\.projects\\.${job} \\}\\}\\n        run: corepack pnpm check --projects="\\$PROJECTS"$`, 'm',
    ));
  }
  // No change to one library decides whether the layout check runs.
  assert.match(jobBlock('mechanaria'), /^        run: corepack pnpm exec nx run mechanaria-tools:layout$/m);
  const animatica = jobBlock('animatica');
  assert.match(animatica, /^        working-directory: apps\/animatica\n        timeout-minutes: 4\n        run: bash "\$GITHUB_WORKSPACE\/scripts\/ci\/install-playwright.sh" --only-shell chromium$/m);
  const { scripts } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  for (const script of ['check', 'check:site']) assert.match(scripts[script], / --targets=format,lint,typecheck,test,build /, script);
});

test('the shared-project job runs motion browser tests when it selects motion', () => {
  const job = jobBlock(otherProjectsJob);
  const [install, testMotion] = job.split(/^      - name: /m).filter((step) =>
    /^(Install Chromium for motion drawing tests|Test motion drawing in Chromium)\n/.test(step));
  for (const step of [install, testMotion]) {
    assert.match(step, /contains\(format\(',\{0\},', fromJSON\(needs\.hygiene\.outputs\.route\)\.projects\.other_projects\), ',shared-motion,'\) \|\|/);
    assert.match(step, /startsWith\(fromJSON\(needs\.hygiene\.outputs\.route\)\.projects\.other_projects, '\*,'\)/);
  }
  assert.match(install, /working-directory: libs\/shared\/motion\n[\s\S]+install-playwright\.sh" --only-shell chromium/);
  assert.match(testMotion, /nx run shared-motion:e2e/);
});

test('the Animatica job runs browser tests for both project and fallback tag routes', () => {
  const job = jobBlock('animatica');
  const [install, testApp] = job.split(/^      - name: /m).filter((step) =>
    /^(Install Chromium for the Animatica browser tests|Test Animatica in a browser)\n/.test(step));
  for (const step of [install, testApp]) {
    assert.match(step, /contains\(format\(',\{0\},', fromJSON\(needs\.hygiene\.outputs\.route\)\.projects\.animatica\), ',animatica,'\) \|\|/);
    assert.match(step, /fromJSON\(needs\.hygiene\.outputs\.route\)\.projects\.animatica == 'tag:product:animatica'/);
  }
  assert.match(install, /working-directory: apps\/animatica\n[\s\S]+install-playwright\.sh" --only-shell chromium/);
  for (const step of [install, testApp]) assert.match(step, /^          startsWith\(matrix\.part, 'browser '\) && \($/m);
  assert.match(testApp, /^          PART: \$\{\{ matrix\.part \}\}$/m);
});

// Every browser part runs its share of the tests, and the parts together run all of them.
test('ci.yml runs, names and requires every part of the Animatica job', () => {
  const job = jobBlock('animatica');
  const browser = animaticaParts.filter((part) => part.startsWith('browser '));
  assert.deepEqual(animaticaParts, ['checks', ...browser.map((_, index) => `browser ${index + 1}`)]);
  assert.ok(job.startsWith('    name: animatica (${{ matrix.part }})\n'));
  assert.match(job, new RegExp(`^        part: \\[${animaticaParts.join(', ')}\\]$`, 'm'));
  const buildIdx = job.indexOf('      - name: Build Animatica browser test prerequisites\n');
  const assignIdx = job.indexOf('      - name: Assign Animatica browser files to shards\n');
  const testIdx = job.indexOf('      - name: Test Animatica in a browser\n');
  assert.ok(buildIdx !== -1 && assignIdx !== -1 && testIdx !== -1);
  assert.ok(buildIdx < assignIdx && assignIdx < testIdx);
  assert.ok(job.includes('        run: corepack pnpm exec nx run-many --projects=animatica,emotiona-consumer --targets=build\n'));
  assert.ok(job.includes('        run: |\n          corepack pnpm exec playwright test --list --reporter=json > "$RUNNER_TEMP/animatica-inventory.json"\n          node "$GITHUB_WORKSPACE/scripts/ci/animatica-browser-parts.mjs" "$RUNNER_TEMP/animatica-inventory.json" "$RUNNER_TEMP"\n'));
  assert.ok(job.includes('        run: corepack pnpm exec nx run animatica:e2e -- --test-list="$RUNNER_TEMP/animatica-part-${PART#browser }.txt"\n'));
  const steps = job.split(/^      - name: /m);
  for (const name of ['Check and build the affected projects', 'Build Mechanaria reader prerequisites for Animatica integration', 'Verify Mechanaria reads Animatica saves']) {
    const step = steps.find((candidate) => candidate.startsWith(`${name}\n`));
    assert.match(step ?? '', /matrix\.part == 'checks'/, name);
  }
  const names = partJobs(routeOf(['animatica']));
  const jobs = names.map((name) => ({ name, run_attempt: 1, status: 'completed', conclusion: 'success' }));
  checkPartJobs(jobs, names);
  for (const missing of names) {
    assert.throws(() => checkPartJobs(jobs.filter(({ name }) => name !== missing), names), /animatica \(.*missing/);
  }
});

test('ci.yml runs the parts of the workspace job that the route names, each with its projects and tasks', () => {
  const job = jobBlock('workspace');
  assert.match(job, /^    strategy: &workspace-strategy\n      fail-fast: false\n      matrix:\n        part: \$\{\{ fromJSON\(needs\.hygiene\.outputs\.route\)\.parts \}\}\n    steps: &workspace-steps$/m);
  assert.match(jobBlock('workspace_trusted'), /^    strategy: \*workspace-strategy\n    steps: \*workspace-steps$/m);
  for (const name of ['workspace', 'workspace_trusted']) {
    assert.ok(jobBlock(name).startsWith(`    name: ${name} (\${{ matrix.part.name }})\n`), name);
  }
  assert.match(job, /^          PROJECTS: \$\{\{ matrix\.part\.projects \}\}\n        run: corepack pnpm check --projects="\$PROJECTS"$/m);
  // Every test of the job and the browser list belong to a task, and every task has a step.
  const steps = job.split(/^      - /m).slice(1);
  const inPart = steps.map((step) => [/^        if: contains\(matrix\.part\.tasks, '([^']+)'\)$/m.exec(step)?.[1], step]);
  assert.deepEqual([...new Set(inPart.flatMap(([task]) => task ?? []))].sort(), Object.keys(workspaceTasks).sort());
  for (const [task, step] of inPart) assert.equal(task !== undefined, /node --test|playwright test|studio-inventory/.test(step), step);
  for (const { part } of Object.values(workspaceTasks)) assert.ok(workspaceParts.some(({ name }) => name === part), part);
  // The parts and both workspace jobs share a Rust cache. Its key follows the Cargo profiles
  // in the root manifest, not the job name. Only the part with both apps saves it.
  const cache = steps.find((step) => step.includes('uses: Swatinem/rust-cache@'));
  assert.match(cache, /^          shared-key: workspace-\$\{\{ hashFiles\('Cargo\.toml'\) \}\}$/m);
  assert.doesNotMatch(cache, /^          key:/m);
  const apps = [...cache.match(/^          save-if: \$\{\{ (.*) \}\}$/m)[1].matchAll(/contains\(matrix\.part\.projects, '([^']+)'\)( && )?/g)];
  assert.deepEqual(apps.map(([, name, and]) => [name, and]), [['emotiona-api', ' && '], ['emotiona-chat-worker', undefined]]);
  assert.doesNotMatch(job, /fromJSON\(needs\.hygiene\.outputs\.route\)\.(?:rust|jobs\.browser)/);
});

test('ci.yml runs the site apart from Emotiona, without a deploy or a Cloudflare credential', () => {
  const site = jobBlock('site');
  assert.match(site, /^    needs: hygiene$/m);
  assert.match(site, /corepack pnpm check:site$/m);
  assert.match(site, /nx run site:e2e$/m);
  assert.doesNotMatch(site, /secrets\.|vars\.|environment:|id-token|continue-on-error/);
  // Emotiona's jobs neither wait for the site nor repeat its checks.
  assert.equal(workflow.match(/^    needs:.*\bsite\b.*$/gm).length, 1);
  assert.doesNotMatch(jobBlock('workspace'), /pnpm check$|site/m);
  assert.doesNotMatch(workflow, /\bcf (?:deploy|auth)\b|wrangler|CLOUDFLARE_/i);
});

test('ci.yml workflow contract keeps release clean from source and isolates release_studio_preview to Studio-only PRs', () => {
  const release = jobBlock('release');
  assert.match(release, /^    needs:\s*hygiene$/m);
  assert.doesNotMatch(release, /\bbrowser_api\b/);
  assert.doesNotMatch(release, /--studio-only/);
  assert.match(release, /uses:\s*actions\/upload-artifact@/);

  const preview = jobBlock('release_studio_preview');
  assert.match(preview, /^    runs-on:\s*ubuntu-24\.04$/m);
  assert.match(preview, /^    timeout-minutes:\s*15$/m);
  assert.match(preview, /^    needs:\s*\[hygiene,\s*browser_api\]$/m);
  assert.match(preview, /^      BUILD_KIND:\s*preview$/m);
  assert.doesNotMatch(preview, /actions\/upload-artifact/);
  assert.doesNotMatch(preview, /^    outputs:/m);
  assert.doesNotMatch(preview, /\brustc\b|\bgcc-13\b/);
  assert.match(preview, /needs\.hygiene\.outputs\.history-artifact-id/);
  assert.match(preview, /needs\.browser_api\.outputs\.artifact-id/);
  assert.match(preview, /bash scripts\/release\/test-smoke\.sh/);
  assert.match(preview, /bash scripts\/release\/build\.sh --studio-only \./);
  assert.match(preview, /bash scripts\/release\/reproducibility\.sh --studio-only \./);
  assert.match(preview, /bash scripts\/release\/package\.sh target\/release\/emotiona-api apps\/emotiona\/studio\/dist/);
  assert.match(preview, /node scripts\/release\/stamp\.ts verify/);
  assert.match(preview, /bash scripts\/release\/smoke\.sh/);

  const deploy = jobBlock('deploy_dev');
  assert.doesNotMatch(workflow, /^  deploy:$/m);
  assert.deepEqual(workflow.match(/^    environment:.*$/gm), ['    environment: dev', '    environment: scenaria-dev', '    environment: slotbench-apps']);
  assert.match(deploy, /^    environment: dev$/m);
  assert.match(deploy, /^    needs:\s*\[check,\s*release\]$/m);
  assert.doesNotMatch(deploy, /\brelease_studio_preview\b/);
  // An uncounted push skips release, so this also keeps it from deploying.
  assert.match(deploy, /needs\.release\.result == 'success'/);
});

// apps/scenaria/tests/release-workflow.test.ts checks when it deploys.
test('ci.yml packages the Scenaria that it tested, and stores a release only for a push that ships it', () => {
  const build = jobBlock('scenaria_build');
  assert.match(build, /run: corepack pnpm exec nx run scenaria:build/);
  assert.match(build, /artifact: \$\{\{ steps\.build\.outputs\.artifact-id \}\}/);
  assert.match(build, /id: build\n        uses: actions\/upload-artifact@[^\n]*\n        with:[\s\S]*?path: \|\n            apps\/scenaria\/dist\n            libs\/shared\/image-host\/dist\n            libs\/shared\/scene\/dist\n/);
  for (const job of ['scenaria_browser', 'scenaria_release', 'scenaria_recovery']) {
    const consumer = jobBlock(job);
    assert.match(consumer, /BUILD_ARTIFACT_ID: \$\{\{ needs\.scenaria_build\.outputs\.artifact \}\}\n        run: '\[\[ "\$BUILD_ARTIFACT_ID" =~ \^\[1-9\]\[0-9\]\*\$ \]\]'\n      - name: Download the shared Scenaria build/);
    assert.match(consumer, /artifact-ids: \$\{\{ needs\.scenaria_build\.outputs\.artifact \}\}\n          path: \./);
    assert.doesNotMatch(consumer, /pnpm (?:run )?build|scenaria:build|pnpm check/);
  }
  assert.match(jobBlock('scenaria'), /run: corepack pnpm exec nx run-many --targets=format,lint,typecheck,test --parallel=1 --nxBail --projects="\$PROJECTS"/);
  const release = jobBlock('scenaria_release');
  const steps = release.split(/^      - /m).slice(1);
  const at = (text) => {
    const found = steps.findIndex((step) => step.includes(text));
    assert.notEqual(found, -1, text);
    return found;
  };
  const order = ['actions/download-artifact@', 'test-install.sh', 'package_release.py', 'actions/upload-artifact@'].map(at);
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
  assert.equal(steps.filter((step) => /pnpm (?:run )?build|scenaria:build/.test(step)).length, 0, 'nothing builds again after the tests');
  assert.match(steps[at('package_release.py')], /^        if: github\.event_name == 'pull_request' \|\| fromJSON\(needs\.hygiene\.outputs\.route\)\.scenariaRelease$/m);
  assert.match(steps[at('actions/upload-artifact@')], /^        if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && fromJSON\(needs\.hygiene\.outputs\.route\)\.scenariaRelease$/m);
  assert.match(release, /^      release: \$\{\{ steps\.upload\.outcome == 'success' && 'true' \|\| 'false' \}\}$/m);
  for (const job of scenaria) assert.doesNotMatch(jobBlock(job), /secrets\.|vars\.|environment:|id-token|continue-on-error/);
  // Emotiona's deploy knows nothing about it.
  assert.doesNotMatch(jobBlock('deploy_dev') + jobBlock('release'), /scenaria/i);
});

test('ci.yml gives hygiene the live release and the read access to confirm a Rust skip, and both jobs the whole history', () => {
  const hygiene = jobBlock('hygiene');
  const check = jobBlock('check');
  for (const job of [hygiene, check]) {
    assert.match(job, /^      actions: read$/m);
    assert.match(job, /^          fetch-depth: 0$/m);
  }
  const decide = hygiene.split('      - name: Decide which jobs run\n')[1].split('      - name: ')[0];
  assert.match(decide, /^          DEPLOY_ENABLED: \$\{\{ vars\.EMOTIONA_DEV_DEPLOY_ENABLED \}\}$/m);
  assert.match(decide, /^          PUBLIC_URL: https:\/\/dev\.emotiona\.app$/m);
  assert.match(decide, /^          GH_TOKEN: \$\{\{ github\.token \}\}$/m);
  // It always runs. Only changes beyond documents install the packages that it needs then.
  assert.doesNotMatch(decide, /^        if:/m);
  const install = hygiene.split('      - name: Install dependencies\n')[1].split('      - name: ')[0];
  assert.match(install, /^        if: steps\.changes\.outputs\.docs_only != 'true'$/m);
});

test('ci.yml runs, names and verifies exactly the browser shards that the guard expects', () => {
  const only = (job, pattern) => {
    const matches = [...jobBlock(job).matchAll(pattern)];
    assert.equal(matches.length, 1, `expected one match for ${pattern} in .github/workflows/ci.yml`);
    return matches[0][1];
  };
  for (const [job, count, command, prefix] of [
    ['browser', browserShards, 'browser', 'studio'],
    ['scenaria_browser', scenariaBrowserShards, 'scenaria-browser', 'scenaria'],
  ]) {
    const shards = Array.from({ length: count }, (_, index) => index + 1);
    assert.equal(only(job, /^        shard: \[(.*)\]$/gm), shards.join(', '));
    assert.ok(jobBlock(job).includes(`    name: ${job} (\${{ matrix.shard }}/${count})\n`));
    if (job === 'browser') {
      assert.match(jobBlock(job), /node "\$GITHUB_WORKSPACE\/scripts\/ci\/studio-browser-parts\.mjs"/);
      assert.match(jobBlock(job), /--test-list="\$RUNNER_TEMP\/studio-part-\$SHARD\.txt"/);
    } else {
      assert.match(jobBlock(job), /--fail-on-flaky-tests --test-list="\$RUNNER_TEMP\/scenaria-parts\/scenaria-part-\$SHARD\.txt"/);
      assert.match(jobBlock('scenaria_build'), /node scripts\/ci\/scenaria-browser-parts.mjs/);
    }
    assert.ok(jobBlock('check').includes(
      `check.mjs" ${command} ${prefix}-inventory.json ${shards.map((shard) => `${prefix}-shard-${shard}.json`).join(' ')}\n`,
    ));
  }
});

test('ci.yml gives the check job the route, to confirm every part by its name', () => {
  const step = jobBlock('check').split('      - name: Require every part of the jobs that run in parts\n')[1].split('      - name: ')[0];
  for (const job of ['workspace', 'workspace_trusted', 'browser', 'mechanaria', 'animatica', 'scenaria_browser']) assert.match(step, new RegExp(`outputs\\.route\\)\\.jobs\\.${job}\\b`));
  assert.match(step, /^          ROUTE: \$\{\{ needs\.hygiene\.outputs\.route \}\}$/m);
  assert.match(step, /jobs\?filter=all&per_page=100" \\\n            \| node scripts\/ci\/check\.mjs part-jobs$/m);
  const names = (jobs, options) => partJobs(routeOf(jobs, options));
  assert.deepEqual(names(['workspace'], { checksRust: false }), ['workspace (web)']);
  assert.deepEqual(names(['workspace_trusted']), ['workspace_trusted (rust-apps)', 'workspace_trusted (rust-libs)', 'workspace_trusted (web)']);
  assert.deepEqual(names(studio, { checksRust: false }), ['workspace (web)', ...Array.from({ length: browserShards }, (_, index) => `browser (${index + 1}/${browserShards})`)]);
  assert.deepEqual(names(['mechanaria']), ['mechanaria (checks)', 'mechanaria (client-unit)', 'mechanaria (studio)', 'mechanaria (client pages)', 'mechanaria (client server)', 'mechanaria (client folder)', 'mechanaria (client games)', 'mechanaria (client controls)', 'mechanaria (client wins)', 'mechanaria (client boxes)', 'mechanaria (client skips)']);
  assert.deepEqual(names(['animatica']), ['animatica (checks)', 'animatica (browser 1)', 'animatica (browser 2)', 'animatica (browser 3)', 'animatica (browser 4)', 'animatica (browser 5)']);
  assert.deepEqual(names(['site']), []);
});

// routes-in-nx.test.mjs shows that these two commands divide the projects. Every project
// in the client's Playwright settings has to be a part, or its tests would never run.
test('ci.yml runs the browser tests of Mechanaria in its parts', () => {
  const job = jobBlock('mechanaria');
  assert.ok(job.startsWith('    name: mechanaria (${{ matrix.part }})\n'));
  assert.match(job, /^    timeout-minutes: \$\{\{ matrix\.part == 'checks' && 30 \|\| 20 \}\}$/m);
  assert.match(job, new RegExp(`^        part: \\[${mechanariaParts.join(', ')}\\]$`, 'm'));
  const checks = job.split('\n      - ').find((step) => step.startsWith('name: Check and build the affected projects'));
  const unit = job.split('\n      - ').find((step) => step.startsWith('name: Test the client unit suite'));
  assert.match(checks, /if: matrix\.part == 'checks'/);
  assert.match(checks, /--projects="\$PROJECTS" --targets=format,lint,typecheck,build --parallel=1 --nxBail/);
  assert.match(checks, /--projects="\$PROJECTS" --exclude=mechanaria-client --targets=test --parallel=1 --nxBail/);
  assert.match(unit, /if: matrix\.part == 'client-unit'/);
  assert.match(unit, /--projects="\$PROJECTS" --exclude='\*,!mechanaria-client' --targets=test --parallel=1 --nxBail/);
  for (const step of [checks, unit]) assert.match(step, /PROJECTS: \$\{\{ fromJSON\(needs\.hygiene\.outputs\.route\)\.projects\.mechanaria \}\}/);
  assert.match(job, /name: Install Chromium for the browser tests\n        if: matrix\.part != 'checks' && matrix\.part != 'client-unit'/);
  const steps = job.split('\n      - ').filter((step) => /e2e/.test(step));
  assert.equal(steps.length, 2);
  const [others, client] = steps;
  assert.match(others, /^        if: matrix\.part == 'studio'$/m);
  assert.match(others, / nx run-many --projects="\$PROJECTS" --exclude=mechanaria-client --targets=e2e --parallel=1$/m);
  assert.match(client, /^        if: startsWith\(matrix\.part, 'client '\)$/m);
  assert.match(client, /^          PART: \$\{\{ matrix\.part \}\}$/m);
  for (const { name } of clientTests.projects) assert.ok(name, 'every project needs a name, so that CI can run it');
  assert.deepEqual(mechanariaParts, ['checks', 'client-unit', 'studio', ...clientTests.projects.map(({ name }) => `client ${name}`)]);
  assert.match(client, / nx run-many --projects="\$PROJECTS" --exclude='\*,!mechanaria-client' --targets=e2e --parallel=1 --outputStyle=stream -- --project="\$\{PART#client \}"$/m);
  const mechanariaNames = partJobs(routeOf(['mechanaria']));
  const mechanariaJobs = mechanariaNames.map((name) => ({ name, run_attempt: 1, status: 'completed', conclusion: 'success' }));
  checkPartJobs(mechanariaJobs, mechanariaNames);
  assert.throws(
    () => checkPartJobs(mechanariaJobs.filter((j) => j.name !== 'mechanaria (client-unit)'), mechanariaNames),
    /mechanaria \(client-unit\).*missing/,
  );
  assert.throws(
    () => checkPartJobs(mechanariaJobs.filter((j) => j.name !== 'mechanaria (studio)'), mechanariaNames),
    /mechanaria \(studio\).*missing/,
  );
  assert.throws(
    () => checkPartJobs(mechanariaJobs.filter((j) => j.name !== 'mechanaria (client wins)'), mechanariaNames),
    /mechanaria \(client wins\).*missing/,
  );
  assert.throws(
    () => checkPartJobs(mechanariaJobs.filter((j) => j.name !== 'mechanaria (client boxes)'), mechanariaNames),
    /mechanaria \(client boxes\).*missing/,
  );
  for (const step of steps) assert.match(step, /^          PROJECTS: \$\{\{ fromJSON\(needs\.hygiene\.outputs\.route\)\.projects\.mechanaria \}\}$/m);
});

test('Scenaria requires a successful latest job for every browser shard', () => {
  const names = partJobs(routeOf(scenaria));
  assert.deepEqual(names, Array.from({ length: scenariaBrowserShards }, (_, index) => `scenaria_browser (${index + 1}/${scenariaBrowserShards})`));
  const jobs = names.map((name) => ({ name, run_attempt: 1, status: 'completed', conclusion: 'success' }));
  checkPartJobs(jobs, names);
  assert.throws(() => checkPartJobs(jobs.slice(1), names), /scenaria_browser \(1\/\d\).*missing/);
  for (const conclusion of ['failure', 'skipped']) {
    assert.throws(() => checkPartJobs([...jobs, { ...jobs[0], run_attempt: 2, conclusion }], names),
      new RegExp(`scenaria_browser .*got ${conclusion}`));
  }
});

test('Scenaria browser manifests account for every named test once with a passing outcome', () => {
  const journeys = Array.from({ length: scenariaBrowserShards + 1 }, (_, index) => ({
    project: 'scenaria', id: `id-${index}`, file: 'tests/browser/tour.spec.ts', title: `journey ${index}`, status: 'passed',
  }));
  const listed = journeys.map((entry) => ({ ...entry, status: 'listed' }));
  const [first, second, ...other] = journeys;
  const remaining = other.map((journey) => [journey]);
  checkScenariaBrowser(listed, [first, second], ...remaining);
  assert.throws(() => checkScenariaBrowser(listed, undefined, ...remaining), /Missing browser shard 1/);
  assert.throws(() => checkScenariaBrowser(listed, [first], ...remaining), /Missing browser test scenaria:id-1/);
  assert.throws(() => checkScenariaBrowser(listed, [first, second, other[0]], ...remaining), /Duplicate browser test scenaria:id-2/);
  assert.throws(() => checkScenariaBrowser(listed, [first, { ...second, title: 'renamed' }], ...remaining), /Unexpected browser test/);
  for (const status of ['failed', 'skipped', 'not run', 'retried']) {
    assert.throws(() => checkScenariaBrowser(listed, [first, { ...second, status }], ...remaining),
      /Browser test did not pass|Unexpected skip/);
  }
});

test('Scenaria assigns every inventory entry once, even when it has no measured time', () => {
  const newTests = Array.from({ length: 12 }, (_, index) => ({
    file: 'tests/browser/new.spec.ts', id: `new-${index}`, title: `new test ${index}`, titleParts: [`new test ${index}`],
  }));
  const title = 'Play all runs every tour in the list, stops for a person, resumes and ends';
  const playlist = { file: 'tests/browser/tours-arrange.spec.ts', id: 'playlist', title, titleParts: [title] };
  const inventory = [...newTests, playlist];
  const parts = browserParts(inventory);
  assert.deepEqual(parts, browserParts([...inventory].reverse()));
  const selectors = (entries) => entries.map(({ file, titleParts }) =>
    `${file.replace('tests/browser/', '')} › ${titleParts.join(' › ')}`).sort();
  assert.deepEqual(parts[0], selectors([playlist]));
  assert.deepEqual(parts.flat().sort(), selectors(inventory));
  const renamed = { ...playlist, id: 'renamed', title: 'new title', titleParts: ['new title'] };
  assert.deepEqual(browserParts([...newTests, renamed]).flat().sort(),
    selectors([...newTests, renamed]));
  assert.throws(() => browserParts([...inventory, playlist]), /duplicate/);
  for (const titleParts of [[title, 'child'], [title], ['a > b'], ['a › b'], ['a\nb'], ['a\rb']]) {
    const ambiguous = { ...playlist, id: 'ambiguous', title: titleParts.join(' > '), titleParts };
    assert.deepEqual(browserParts([...inventory, ambiguous]).flat().sort(),
      [...selectors(newTests), 'tours-arrange.spec.ts'].sort());
  }
  assert.throws(() => browserParts(newTests.map((entry) => ({ ...entry, titleParts: ['same selector'] }))),
    /selection cannot fill the shards/, 'a collapsed file must not leave empty shards');
});

test('Scenaria uses only positive finite timing measurements', () => {
  const inventory = ['a', 'b', 'c'].map((title) => ({
    file: 'tests/browser/new.spec.ts', id: title, title, titleParts: [title],
  }));
  for (const invalid of [NaN, Infinity, -1, 0, '100', null]) {
    const parts = browserParts(inventory, 3, {
      'new.spec.ts': { seconds: invalid, slowerTests: { a: invalid, c: 25 } },
    });
    assert.deepEqual(parts, [['new.spec.ts › c'], ['new.spec.ts › a'], ['new.spec.ts › b']]);
  }
});

test('individual part jobs must have a successful latest result, including after a partial rerun', () => {
  const named = (name, attempt, conclusion) => ({ name, run_attempt: attempt, status: 'completed', conclusion });
  const job = (shard, ...rest) => named(`browser (${shard}/${browserShards})`, ...rest);
  const check = (jobs) => checkPartJobs(jobs, partJobs(routeOf(studio, { checksRust: false })));
  const web = named('workspace (web)', 1, 'success');
  const first = job(1, 1, 'success');
  const others = [web, ...Array.from({ length: browserShards - 2 }, (_, index) => job(index + 3, 1, 'success'))];
  const second = job(2, 1, 'success');
  check([...others, first, second, job(2, 2, 'success')]);
  check([...others, first, job(2, 2, 'success'), job(2, 1, 'failure')]);
  for (const conclusion of ['cancelled', 'skipped', 'failure', null]) {
    assert.throws(() => check([...others, first, second, job(2, 2, conclusion)]), /browser \(2\/\d\).*success/);
    assert.throws(() => check([...others, first, second, named('workspace (web)', 2, conclusion)]), /workspace \(web\).*success/);
  }
  assert.throws(() => check([...others, first]), /browser \(2\/\d\).*missing/);
  assert.throws(() => check([...others.slice(1), first, second]), /workspace \(web\).*missing/);
});

const setup = { project: 'setup', id: 'auth', status: 'passed', file: 'auth.setup.ts', title: 'sign in' };
const desktop = { project: 'desktop', id: 'shared', status: 'passed', file: 'tour.spec.ts', title: 'walk through' };
const phone = { ...desktop, project: 'narrow-phone' };
const phoneException = {
  ...phone,
  id: 'drag',
  file: 'drag.spec.ts',
  title: 'drags with a mouse',
  status: 'skipped',
  skipReason: 'The phone project exercises touch.',
};
skipExceptions.set(
  `${phoneException.project}:${phoneException.file}:${phoneException.title}`,
  phoneException.skipReason,
);
// One journey for each shard after the second.
const otherJourneys = Array.from({ length: browserShards - 2 }, (_, index) => ({ ...desktop, id: `shard-${index + 3}` }));
const otherShards = otherJourneys.map((journey) => [setup, journey]);
const inventory = [setup, desktop, phone, phoneException, ...otherJourneys];

test('browser guard compares exact IDs by project and accepts documented skips alongside executed journeys', () => {
  checkBrowser(inventory, [setup, desktop], [setup, phone, phoneException], ...otherShards);
});

test('browser guard rejects incomplete, duplicate, empty, skipped or failed shard results', () => {
  for (const [otherShard, diagnostic] of [
    [undefined, /Missing browser shard 2/],
    [[setup, phoneException], /no browser journeys passed/],
    [[setup, phone], /Missing browser test.*drag/],
    [[setup, desktop, phone, phoneException], /Duplicate browser test.*shared/],
    [[setup, { ...phone, id: 'different' }, phoneException], /Unexpected browser test.*different/],
    [[phone, phoneException], /setup test IDs/],
    [[setup, { ...phone, status: 'skipped' }, phoneException], /Unexpected skip/],
    [[setup, phone, { ...phoneException, skipReason: 'different reason' }], /Unexpected skip/],
    [[setup, { ...phone, status: 'failed' }, phoneException], /Browser test did not pass/],
  ]) {
    assert.throws(() => checkBrowser(inventory, [setup, desktop], otherShard, ...otherShards), diagnostic);
  }
  const complete = [[setup, desktop], [setup, phone, phoneException], ...otherShards];
  for (const shards of [complete.slice(0, -1), [...complete, [setup]]]) {
    assert.throws(() => checkBrowser(inventory, ...shards), /Expected \d browser shards/);
  }
});

test('only a stored hosted release on an enabled green main push reaches the deploy environment', () => {
  const release = jobBlock('hosted_release');
  assert.doesNotMatch(release, /secrets\.|vars\.|environment:|id-token|continue-on-error/);
  assert.match(release, /actions\/checkout@[\s\S]*?fetch-depth: 0[\s\S]*?node-version-file: \.nvmrc[\s\S]*?pnpm install --frozen-lockfile/);
  assert.match(release, /corepack pnpm exec nx run login-pages:e2e .*hosted-playwright\.config\.ts/);
  assert.match(release, /working-directory: apps\/login-pages\n        run: bash .*install-playwright.sh --only-shell chromium/);
  assert.match(release, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && fromJSON\(needs\.hygiene\.outputs\.route\)\.hostedRelease/);
  const job = jobBlock('deploy_hosted');
  assert.equal(job.slice(0, job.indexOf('    runs-on:')).trim(), [
    'needs: [check, hosted_release]',
    '    if: >-',
    '      !cancelled() &&',
    "      github.repository == 'octadecimal/slotbench' &&",
    "      github.event_name == 'push' && github.ref == 'refs/heads/main' &&",
    "      needs.check.result == 'success' && needs.hosted_release.result == 'success' &&",
    "      needs.hosted_release.outputs.release == 'true' && vars.SLOTBENCH_APPS_DEPLOY_ENABLED == 'true'",
  ].join('\n'));
  assert.match(job, /app: \[animatica, mechanaria\]/);
  assert.match(job, /group: slotbench-\$\{\{ matrix.app \}\}\n      queue: max/);
  assert.match(job, /tags: tag:ci/);
  assert.match(job, /artifact-ids: \$\{\{ needs\.hosted_release\.outputs\.artifact \}\}/);
  const steps = job.split(/^      - /m).slice(1);
  const decided = steps.findIndex((step) => step.includes('superseded.sh'));
  assert.ok(decided > 0);
  assert.match(steps[decided - 1], /fetch-depth: 0/);
  for (const step of steps.slice(decided + 1)) assert.match(step, /^        if: steps.current.outputs.deploy == 'true'$/m);
  assert.match(steps.at(-1), /deploy\.sh/);
});

test('Studio browserParts assigns every file once with setup on every shard, deterministic ties, and 6s fallback', () => {
  const inventory = [
    { id: 'setup-1', project: 'setup', file: 'auth.setup.ts' },
    { id: 'a-1', project: 'desktop', file: 'b.spec.ts' },
    { id: 'a-2', project: 'narrow-phone', file: 'b.spec.ts' },
    { id: 'b-1', project: 'desktop', file: 'a.spec.ts' },
    { id: 'b-2', project: 'narrow-phone', file: 'a.spec.ts' },
    { id: 'c-1', project: 'desktop', file: 'unmeasured.spec.ts' },
    { id: 'd-1', project: 'desktop', file: 'heavy.spec.ts' },
  ];
  const timings = { 'a.spec.ts': 5, 'b.spec.ts': 5, 'heavy.spec.ts': 20, 'unmeasured.spec.ts': -1 };
  const parts = studioBrowserParts(inventory, 3, timings);
  assert.equal(parts.length, 3);
  for (const part of parts) {
    assert.equal(part[0], 'auth.setup.ts');
    assert.ok(part.length >= 2);
  }
  const assignedFiles = parts.flatMap((part) => part.slice(1));
  assert.deepEqual(assignedFiles.toSorted(), ['a.spec.ts', 'b.spec.ts', 'heavy.spec.ts', 'unmeasured.spec.ts']);
  // heavy.spec.ts (20s) -> shard 0; a.spec.ts (10s) and b.spec.ts (10s) tie -> a.spec.ts first to shard 1, b.spec.ts to shard 2; unmeasured.spec.ts (6s fallback) -> shard 1 or 2.
  assert.deepEqual(parts[0], ['auth.setup.ts', 'heavy.spec.ts']);
  assert.deepEqual(parts[1], ['auth.setup.ts', 'a.spec.ts', 'unmeasured.spec.ts']);
  assert.deepEqual(parts[2], ['auth.setup.ts', 'b.spec.ts']);
});

test('Studio browserParts rejects malformed, duplicate, or insufficient inventories', () => {
  assert.throws(() => studioBrowserParts(null, 2), /cannot fill/);
  assert.throws(() => studioBrowserParts([{ id: '1', project: 'setup', file: 'auth.setup.ts' }], 2), /cannot fill/);
  assert.throws(
    () =>
      studioBrowserParts(
        [
          { id: '1', project: 'setup', file: 'auth.setup.ts' },
          { id: '1', project: 'desktop', file: 'a.spec.ts' },
          { id: '2', project: 'desktop', file: 'b.spec.ts' },
        ],
        2,
      ),
    /Invalid or duplicate/,
  );
  assert.throws(
    () =>
      studioBrowserParts(
        [
          { id: '1', project: 'setup', file: 'auth.setup.ts' },
          { id: '2', project: 'desktop', file: 'a\nspec.ts' },
          { id: '3', project: 'desktop', file: 'b.spec.ts' },
        ],
        2,
      ),
    /Invalid or duplicate/,
  );
  assert.throws(
    () =>
      studioBrowserParts(
        [
          { id: '1', project: 'desktop', file: 'a.spec.ts' },
          { id: '2', project: 'desktop', file: 'b.spec.ts' },
        ],
        2,
      ),
    /no setup file/,
  );
  assert.throws(
    () =>
      studioBrowserParts(
        [
          { id: '1', project: 'setup', file: 'auth.setup.ts' },
          { id: '2', project: 'desktop', file: 'a.spec.ts' },
          { id: '3', project: 'narrow-phone', file: 'a.spec.ts' },
        ],
        2,
      ),
    /files cannot fill/,
  );
});

test('animaticaBrowserParts assigns every file once with nested suites, deterministic ties, and 6s fallback', () => {
  const report = {
    errors: [],
    suites: [
      {
        file: 'heavy.test.ts',
        specs: [{ tests: [{}] }, { tests: [{}] }],
        suites: [{ specs: [{ tests: [{}] }] }],
      },
      {
        file: 'tie-b.test.ts',
        specs: [{ tests: [{}] }],
      },
      {
        file: 'tie-a.test.ts',
        specs: [{ tests: [{}] }],
      },
      {
        file: 'unmeasured.test.ts',
        specs: [{ tests: [{}] }, { tests: [{}] }],
      },
    ],
  };
  const timings = { 'heavy.test.ts': 10, 'tie-a.test.ts': 5, 'tie-b.test.ts': 5 };
  const parts = animaticaBrowserParts(report, 3, timings);
  assert.deepEqual(parts, [
    ['heavy.test.ts'],
    ['unmeasured.test.ts'],
    ['tie-a.test.ts', 'tie-b.test.ts'],
  ]);
  const assigned = parts.flat();
  assert.equal(assigned.length, 4);
  assert.equal(new Set(assigned).size, 4);
});

test('animaticaBrowserParts rejects malformed, error, or insufficient inventories', () => {
  assert.throws(() => animaticaBrowserParts(null, 2), /Invalid Animatica/);
  assert.throws(() => animaticaBrowserParts({ suites: [], errors: [{ message: 'boom' }] }, 2), /Invalid Animatica/);
  assert.throws(
    () =>
      animaticaBrowserParts(
        {
          suites: [{ file: 'a.test.ts', specs: [{ tests: [{}] }] }],
        },
        2,
      ),
    /files cannot fill/,
  );
  assert.throws(
    () =>
      animaticaBrowserParts(
        {
          suites: [{ file: 'a.test.ts', specs: [{ file: 'helper.ts', tests: [{}] }] }],
        },
        1,
      ),
    /does not match suite file/,
  );
});

test('ci.yml skips description-only PR edits without cancelling normal CI or emitting required check', () => {
  const foldedBlock = (section, key, indent) => {
    const match = section.match(new RegExp(`^${' '.repeat(indent)}${key}: >-\\n((?:${' '.repeat(indent + 2)}.*\\n?)+)`, 'm'));
    assert.ok(match, `expected folded ${key} block`);
    return match[1].split('\n').map((line) => line.trim()).filter(Boolean).join(' ');
  };
  const evalGha = (expr, github) => {
    const js = expr
      .replace(/\balways\(\)/g, 'true')
      .replace(/\bformat\(/g, 'fmt(')
      .replace(/\bgithub(\.[A-Za-z0-9_.]+)*/g, (path) =>
        path.split('.').reduce((acc, part, idx) => (idx === 0 ? 'github' : `${acc}?.['${part}']`), ''));
    const fmt = (template, ...args) => template.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ''));
    return Function('github', 'fmt', `return (${js});`)(github, fmt);
  };
  const evalTemplate = (template, github) =>
    template.replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g, (_, expr) => String(evalGha(expr, github)));

  const concurrencySection = workflow.match(/^concurrency:\n([\s\S]*?)(?=^jobs:\n)/m)?.[1] ?? '';
  const groupTemplate = foldedBlock(concurrencySection, 'group', 2);
  const hygieneIf = foldedBlock(jobBlock('hygiene'), 'if', 4);
  const check = jobBlock('check');
  const checkNameTemplate = foldedBlock(check, 'name', 4);
  const checkIf = foldedBlock(check, 'if', 4);

  const prBase = { event_name: 'pull_request', run_id: 999, event: { pull_request: { number: 42 } } };
  const bodyOnly = { ...prBase, event: { ...prBase.event, action: 'edited', changes: { body: { from: 'old' } } } };
  const bodyAndTitle = { ...prBase, event: { ...prBase.event, action: 'edited', changes: { body: { from: 'old' }, title: { from: 'old' } } } };
  const bodyAndBase = { ...prBase, event: { ...prBase.event, action: 'edited', changes: { body: { from: 'old' }, base: { ref: { from: 'other' }, sha: { from: 'abc' } } } } };
  const titleOnly = { ...prBase, event: { ...prBase.event, action: 'edited', changes: { title: { from: 'old' } } } };
  const baseOnly = { ...prBase, event: { ...prBase.event, action: 'edited', changes: { base: { ref: { from: 'other' }, sha: { from: 'abc' } } } } };
  const opened = { ...prBase, event: { ...prBase.event, action: 'opened' } };
  const synchronize = { ...prBase, event: { ...prBase.event, action: 'synchronize' } };
  const reopened = { ...prBase, event: { ...prBase.event, action: 'reopened' } };
  const pushMain = { event_name: 'push', run_id: 999, event: {} };

  // Body-only PR edit: skips hygiene and check, uses isolated concurrency group, and never names the skipped check `check`.
  assert.equal(evalGha(hygieneIf, bodyOnly), false);
  assert.equal(evalGha(checkIf, bodyOnly), false);
  const bodyOnlyGroup = evalTemplate(groupTemplate, bodyOnly);
  assert.equal(bodyOnlyGroup, 'ci-pull_request-pr-body-42');
  assert.notEqual(checkNameTemplate, 'check');
  assert.notEqual(evalTemplate(checkNameTemplate, bodyOnly), 'check');

  // Body+title, body+base, title-only, base-only, and normal events: run full CI in the normal group with exact name `check`.
  for (const [label, ctx, expectedGroup] of [
    ['body+title', bodyAndTitle, 'ci-pull_request-42'],
    ['body+base', bodyAndBase, 'ci-pull_request-42'],
    ['title-only', titleOnly, 'ci-pull_request-42'],
    ['base-only', baseOnly, 'ci-pull_request-42'],
    ['opened', opened, 'ci-pull_request-42'],
    ['synchronize', synchronize, 'ci-pull_request-42'],
    ['reopened', reopened, 'ci-pull_request-42'],
    ['push', pushMain, 'ci-push-999'],
  ]) {
    assert.equal(evalGha(hygieneIf, ctx), true, `${label}: hygiene should run`);
    assert.equal(evalGha(checkIf, ctx), true, `${label}: check should run`);
    const group = evalTemplate(groupTemplate, ctx);
    assert.equal(group, expectedGroup, `${label}: concurrency group`);
    assert.notEqual(group, bodyOnlyGroup, `${label}: must not collide with body-only group`);
    assert.equal(evalTemplate(checkNameTemplate, ctx), 'check', `${label}: check name must be exact`);
  }

  // Every other job in ci.yml depends on hygiene (without always()/!cancelled()) or gates on check success + push.
  const allJobs = [...workflow.slice(workflow.indexOf('\njobs:\n')).matchAll(/^  ([A-Za-z0-9_-]+):\n/gm)].map(([, name]) => name);
  for (const name of allJobs) {
    if (name === 'hygiene' || name === 'check') continue;
    const block = jobBlock(name);
    const jobHeader = block.split(/^    steps:/m)[0];
    if (['deploy_dev', 'deploy_scenaria', 'deploy_hosted'].includes(name)) {
      assert.match(jobHeader, /needs\.check\.result == 'success'/, name);
      assert.match(jobHeader, /github\.event_name == 'push'/, name);
    } else {
      assert.match(jobHeader, /^    needs: (?:hygiene|\[hygiene, [^\]]+\])$/m, name);
      assert.doesNotMatch(jobHeader, /\balways\(\)|!cancelled\(\)/, name);
    }
  }
});
