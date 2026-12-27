// Works out which CI jobs a change needs, from route-table.mjs and Nx.
//
//   node scripts/ci/route.mjs compare   Checks whitespace and says whether only documents changed.
//   node scripts/ci/route.mjs decide    Prints the route and explains it in the run summary.
//                                       Needs the installed packages unless only documents changed.
//
// Any doubt runs everything: an error in Nx, a missing base or a path that nothing covers.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { rulePath, versionState } from '../release/rule.ts';
import { findPassingRun } from './passing-run.mjs';
import { describeUndeployed } from './undeployed.mjs';
import { workspaceLinkRoots } from './workspace-links.mjs';
import {
  apiProject, deployPaths, documentPaths, emotiona, hostedReleasePaths, jobNames, jobPurposes, otherProjectsJob, productJobs, releasePaths,
  scenariaCompanionJobs, scenariaReleasePaths, sharedPaths, studioProject, undividedPart, workspaceParts, workspaceTasks,
} from './route-table.mjs';

const shaPattern = /^[0-9a-f]{40}$/;
const maxBuffer = 64 * 1024 * 1024;
// Each path outside the projects costs one Nx call. More of them than this run everything.
const maxOutsidePaths = 20;
const lockfile = 'pnpm-lock.yaml';

function git(cwd, args, options = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer, stdio: ['pipe', 'pipe', 'pipe'], ...options });
}

function isAncestor(cwd, ancestor, commit) {
  return shaPattern.test(ancestor)
    && spawnSync('git', ['merge-base', '--is-ancestor', ancestor, commit], { cwd, stdio: 'ignore' }).status === 0;
}

// Both names of a renamed file count.
function changedPaths(cwd, base, ...pathspecs) {
  return git(cwd, ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--', ...pathspecs]).split('\0').filter(Boolean);
}
const codePaths = (cwd, base) => changedPaths(cwd, base, '.', ...documentPaths.map((glob) => `:(exclude,glob)${glob}`));

// Reads what this event changed. It needs only Git.
export function readChange(cwd, env) {
  const { GITHUB_EVENT_NAME: event, GITHUB_SHA: sha } = env;
  if (event !== 'pull_request' && event !== 'push') throw new Error(`No route for the event "${event}".`);
  if (!shaPattern.test(sha ?? '') || git(cwd, ['rev-parse', 'HEAD']).trim() !== sha) {
    throw new Error(`The checkout is not the commit of this event, "${sha}".`);
  }
  const [, ...parents] = git(cwd, ['rev-list', '--parents', '--max-count=1', sha]).trim().split(' ');
  let base = env.BASE_SHA ?? '';
  let missingBase = false;
  if (event === 'pull_request') {
    // The event's base may be stale. The pinned test merge records the actual one.
    if (parents.length !== 2 || !env.PR_HEAD_SHA || parents[1] !== env.PR_HEAD_SHA) {
      throw new Error('The test merge must have two parents, with the head of the pull request as the second.');
    }
    base = parents[0];
  } else if (base === sha || !isAncestor(cwd, base, sha)) {
    missingBase = true;
    base = parents[0] ?? git(cwd, ['hash-object', '-t', 'tree', '--stdin'], { input: '' }).trim();
  }

  const version = versionState(cwd, 'HEAD');
  const all = changedPaths(cwd, base);
  const code = codePaths(cwd, base);
  return {
    event, sha, base, missingBase, version, code,
    documentCount: all.length - code.length,
    // A counted push has to build its release, whatever it changed.
    documentsOnly: code.length === 0 && !missingBase && version !== 'counted',
  };
}

const inList = (path, list) => list.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));

// A commit on top of the base that holds only these changes. Nx then leaves out the
// documents in a project's folder, and still reads both versions of the lockfile.
function commitOnly(cwd, base, paths) {
  const scratch = mkdtempSync(join(tmpdir(), 'ci-route-'));
  try {
    const env = {
      ...process.env, GIT_INDEX_FILE: join(scratch, 'index'),
      GIT_AUTHOR_NAME: 'CI', GIT_AUTHOR_EMAIL: 'ci@invalid', GIT_COMMITTER_NAME: 'CI', GIT_COMMITTER_EMAIL: 'ci@invalid',
    };
    const wanted = new Set(paths);
    const kept = git(cwd, ['ls-tree', '-r', '-z', 'HEAD']).split('\0').filter((entry) => wanted.has(entry.slice(entry.indexOf('\t') + 1)));
    git(cwd, ['read-tree', base], { env });
    git(cwd, ['update-index', '-z', '--index-info'], {
      env, input: [...paths.map((path) => `0 ${'0'.repeat(40)}\t${path}`), ...kept].map((entry) => `${entry}\0`).join(''),
    });
    const tree = git(cwd, ['write-tree'], { env }).trim();
    return git(cwd, ['commit-tree', tree, '-p', base, '-m', 'route'], { env }).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const runFile = promisify(execFile);

// The two questions for Nx. Tests can pass their own answers.
export function nxIn(cwd) {
  const nxBin = fileURLToPath(import.meta.resolve('nx'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^NX_(BASE|HEAD)$/i.test(name)));
  const run = async (...args) => (await runFile(process.execPath, [nxBin, ...args], {
    // Without isolation, no process starts for each plugin, which saves about a third of every call.
    cwd, maxBuffer, env: { ...env, NX_DAEMON: 'false', NX_ISOLATE_PLUGINS: 'false', NX_NO_CLOUD: 'true', FORCE_COLOR: '0' },
  })).stdout;
  return {
    async projects() {
      const scratch = mkdtempSync(join(tmpdir(), 'ci-graph-'));
      try {
        await run('graph', `--file=${join(scratch, 'graph.json')}`);
        const { nodes } = JSON.parse(readFileSync(join(scratch, 'graph.json'), 'utf8')).graph;
        return Object.values(nodes).map(({ name, data }) => ({ name, root: data.root, tags: data.tags ?? [] }));
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    async affected(base, paths) {
      return JSON.parse(await run('show', 'projects', '--affected', `--base=${base}`, `--head=${commitOnly(cwd, base, paths)}`, '--json'));
    },
    async affectedFiles(paths) {
      return JSON.parse(await run('show', 'projects', '--affected', `--files=${paths.join(',')}`, '--json'));
    },
  };
}

// The product of a project, or undefined unless it has exactly one.
export function productOf({ tags }) {
  const products = tags.filter((tag) => tag.startsWith('product:'));
  return products.length === 1 ? products[0] : undefined;
}
const jobOf = (project) => productJobs[productOf(project)] ?? otherProjectsJob;

// Which projects the changed paths affect. `everything` is the reason to run every
// check. After an error there are no projects, and `error` holds its first line.
export async function readAffected(cwd, { base, code, missingBase = false }, nx) {
  let projects;
  let importerPaths = [];
  try {
    projects = (await nx.projects()).map((project) => ({ ...project, rust: existsSync(join(cwd, project.root, 'Cargo.toml')) }));
    const everything = (reason) => ({ everything: reason, projects, affected: projects, importerPaths });
    for (const name of [studioProject, apiProject]) {
      if (!projects.some((project) => project.name === name)) return everything(`Nx has no project named ${name}`);
    }
    if (missingBase) return everything('the commit before this push is unknown');
    if (code.includes(lockfile)) {
      if (!git(cwd, ['diff', '--raw', '--no-renames', base, 'HEAD', '--', lockfile]).startsWith(':100644 100644 ')) {
        return everything(`\`${lockfile}\` is missing or changed file type`);
      }
      const projectRoots = new Set(projects.map(({ root }) => root).filter((root) => root !== '.' && /^[\w@./-]+$/.test(root)));
      const roots = workspaceLinkRoots(git(cwd, ['show', `${base}:${lockfile}`]), git(cwd, ['show', `HEAD:${lockfile}`]), projectRoots);
      if (!roots) {
        return everything(`\`${lockfile}\` changed beyond assignable workspace links`);
      }
      importerPaths = roots.map((root) => `${root}/package.json`);
      code = code.filter((path) => path !== lockfile);
    }
    const shared = code.find((path) => inList(path, sharedPaths));
    if (shared) return everything(`\`${shared}\` can change any check`);

    const outside = code.filter((path) => !inList(path, [...deployPaths, ...releasePaths])
      && !projects.some(({ root }) => root !== '.' && path.startsWith(`${root}/`)));
    if (outside.length > maxOutsidePaths) return everything(`${outside.length} files outside every project changed`);
    const names = code.length ? await nx.affected(base, code) : [];
    for (const path of outside) {
      // A change of a single file has its answer already.
      const own = code.length === 1 ? names : await nx.affected(base, [path]);
      if (own.length === 0) return everything(`nothing says which checks \`${path}\` needs`);
    }
    if (importerPaths.length) {
      const linked = await nx.affectedFiles(importerPaths);
      if (importerPaths.some((path) => !projects.some(({ name, root }) => path === `${root}/package.json` && linked.includes(name)))) {
        return everything(`Nx could not assign every changed importer in \`${lockfile}\``);
      }
      names.push(...linked);
    }
    const unknown = names.find((name) => !projects.some((project) => project.name === name));
    if (unknown) throw new Error(`Nx reported an unknown project ${unknown}.`);
    return { projects, affected: projects.filter(({ name }) => names.includes(name)), importerPaths };
  } catch (error) {
    const [detail] = `${error.stderr || error.message}`.trim().split('\n');
    return { everything: 'CI could not say what this change affects', error: detail, importerPaths };
  }
}

// Divides the projects of the workspace job over its parts, and leaves out the empty ones.
function divide(projects) {
  const partOf = (project) => workspaceParts.find(({ takes }) => takes(project)).name;
  return workspaceParts.map(({ name }) => {
    const own = projects.filter((project) => partOf(project) === name);
    return { name, projects: own.map((project) => project.name).join(','), rust: own.some((project) => project.rust) };
  }).filter((part) => part.projects);
}

// Gives each task that the route needs to one of its parts.
function assignTasks(route) {
  const needed = Object.entries(workspaceTasks).filter(([, { when }]) => when(route));
  const partFor = ({ part }) => route.parts.find(({ name }) => name === part) ?? route.parts[0];
  return route.parts.map((part) => ({ ...part, tasks: needed.filter(([, task]) => partFor(task) === part).map(([name]) => name) }));
}

const affects = (projects) => `Affects ${projects.map(({ name }) => `\`${name}\``).join(', ')}`;
const shipsHosted = (code) => code.some((path) => inList(path, hostedReleasePaths));
const shipsScenaria = (code, answer) => [...code, ...(answer.importerPaths ?? [])].some((path) => inList(path, scenariaReleasePaths));

// Turns what a change affects into the route, with the reason for each job that runs.
export function chooseRoute({ change, answer, rustReference = '', trusted = false }) {
  const { event, base, version, documentsOnly, code } = change;
  const { everything, projects, affected = [] } = answer;
  const push = event === 'push';
  const released = push && !documentsOnly && version !== 'uncounted';
  const find = (name) => affected.filter((project) => project.name === name);
  const changes = (list) => list.find((entry) => code.some((path) => inList(path, [entry])));

  // Why all of Emotiona runs, whatever Nx says. A counted pull request that does not
  // affect Studio is included, so that it still rehearses its release.
  const all = everything && `Everything runs: ${everything}`;
  const whole = all || (released && 'A new version runs all of Emotiona')
    || (!documentsOnly && version === 'counted' && !find(studioProject).length && 'This change gets a version');

  // The projects each job checks, as a value for Nx's --projects.
  const lists = {};
  const reasons = {};
  // Without a list from Nx, the tags have to do.
  const byTag = Boolean(everything) && !projects;
  let rust = byTag;
  let parts = [];
  for (const [job, selector] of [
    ...Object.entries(productJobs).map(([tag, job]) => [job, `tag:${tag}`]),
    [otherProjectsJob, ['*', ...Object.keys(productJobs).map((tag) => `!tag:${tag}`)].join(',')],
  ]) {
    const isEmotiona = job === productJobs[emotiona];
    const chosen = (isEmotiona && whole ? projects ?? [] : affected).filter((project) => jobOf(project) === job
      && !(isEmotiona && rustReference && project.rust));
    lists[job] = byTag ? selector : chosen.map(({ name }) => name).join(',');
    if (lists[job]) reasons[job] = all || (isEmotiona && whole) || affects(chosen);
    if (isEmotiona) {
      rust ||= chosen.some((project) => project.rust);
      parts = byTag ? [{ name: undividedPart, projects: selector, rust }] : divide(chosen);
    }
  }
  if (trusted && reasons.workspace) {
    reasons.workspace_trusted = reasons.workspace;
    delete reasons.workspace;
  }
  const studio = whole || (find(studioProject).length && affects(find(studioProject)));
  const releaseScripts = changes(releasePaths);
  const deploy = changes(deployPaths);
  const hosted = changes(['libs/shared/hosted-app/', ...hostedReleasePaths]);
  // Rehearsals and the release script tests run on pull requests only.
  const release = push ? released && whole
    : whole || (find(apiProject).length && affects(find(apiProject))) || (releaseScripts && `\`${releaseScripts}\` changed`);
  Object.assign(reasons, {
    hosted_release: all || (hosted && `\`${hosted}\` changed`),
    browser_api: studio,
    browser: studio,
    ...Object.fromEntries(scenariaCompanionJobs.map((job) => [job, reasons[productJobs['product:scenaria']]])),
    release,
    release_studio_preview: !push && !release && studio,
    deploy_checks: all || (released && whole) || (deploy && `\`${deploy}\` changed`),
  });

  const route = {
    base,
    version,
    documentsOnly,
    // Whether the workspace job checks Rust. When a push skips it, rustReference is the release that passed.
    rust,
    rustReference,
    jobs: Object.fromEntries(jobNames.map((job) => [job, Boolean(reasons[job])])),
    projects: lists,
    // Which products this push ships. A pull request always rehearses the package. Without a usable
    // base, an earlier commit of the push may have changed it. The server refuses an older release.
    hostedRelease: push && (change.missingBase || shipsHosted(code)),
    scenariaRelease: push && (change.missingBase || shipsScenaria(code, answer)),
    // How the workspace job divides its projects and its own tests over runners.
    parts,
  };
  return { route: { ...route, parts: assignTasks(route) }, reasons };
}

// The protected cache is for pushes to main in this repository only.
export function usesTrustedWorkspace(env) {
  return env.CACHE_CONFIGURED === 'true'
    && env.GITHUB_EVENT_NAME === 'push'
    && env.GITHUB_REPOSITORY === 'octadecimal/slotbench'
    && env.GITHUB_REF === 'refs/heads/main'
    && env.GITHUB_REF_PROTECTED === 'true';
}

async function readLiveRelease(publicUrl) {
  try {
    const response = await fetch(`${publicUrl}/api/health`, {
      headers: { 'cache-control': 'no-cache', 'user-agent': 'emotiona-ci-route' }, signal: AbortSignal.timeout(10_000),
    });
    const body = response.ok ? (await response.text()).trim() : '';
    return /^\{"status":"ok","release":"([0-9a-f]{40})"\}$/.exec(body)?.[1] ?? '';
  } catch {
    return '';
  }
}

// Says why this push cannot rely on the Rust checks of the live release, or nothing if it can.
async function rustDoubt(cwd, env, live, nx) {
  if (live === env.GITHUB_SHA || !isAncestor(cwd, live, 'HEAD')) return `the live release ${live} is not an earlier commit`;
  if (changedPaths(cwd, live).length === 0) return `nothing differs from the live release ${live}`;
  const { everything, affected } = await readAffected(cwd, { base: live, code: codePaths(cwd, live) }, nx);
  if (everything) return `since the live release ${live}, ${everything}`;
  const rust = affected.find((project) => project.rust);
  if (rust) return `${rust.name} is affected by the changes since the live release ${live}`;
  try {
    await findPassingRun(live, { env });
  } catch (error) {
    return error.message;
  }
  return undefined;
}

// Decides the route for this event. notes are for the log, and those with a level are for people.
export async function decideRoute(cwd, env, nx = undefined) {
  const change = readChange(cwd, env);
  const uncounted = change.version === 'uncounted';
  const notes = [];
  const warn = (message) => notes.push({ level: 'warning', message });
  // Only a push to main compares itself with the live release, and nothing reads it again later.
  let live = '';
  if (change.event === 'push' && env.GITHUB_REF === 'refs/heads/main' && env.DEPLOY_ENABLED === 'true') {
    live = await readLiveRelease(env.PUBLIC_URL);
    const unknown = 'tell whether an earlier app change is still waiting to deploy';
    if (!live) {
      warn(`Cannot read the live release from ${env.PUBLIC_URL || '<unset>'}/api/health${uncounted ? `, or ${unknown}` : ''}.`);
    } else if (uncounted) {
      try {
        const waiting = await describeUndeployed(live, { cwd, env });
        if (waiting) notes.push(waiting);
      } catch (error) {
        warn(`Cannot ${unknown}: ${error.message}`);
      }
    }
  }
  if (change.documentsOnly) return { change, answer: {}, notes, ...chooseRoute({ change, answer: {} }) };

  nx ??= nxIn(cwd);
  const answer = await readAffected(cwd, change, nx);
  if (answer.error) warn(`Cannot tell what this change affects, so everything runs. ${answer.error}`);
  let rustReference = '';
  if (live && !uncounted && !answer.everything) {
    const doubt = await rustDoubt(cwd, env, live, nx);
    if (doubt) notes.push({ message: `The Rust checks run: ${doubt}.` });
    else rustReference = live;
  }
  return { change, answer, notes, ...chooseRoute({ change, answer, rustReference, trusted: usesTrustedWorkspace(env) }) };
}

const count = (number, noun) => `${number} ${noun}${number === 1 ? '' : 's'}`;

// Explains the route in the run summary.
export function describeRoute({ change, answer, notes, route, reasons }) {
  const { event, version, code, documentCount } = change;
  const places = new Map();
  for (const path of code) {
    const project = answer.projects?.find(({ root }) => root !== '.' && path.startsWith(`${root}/`));
    const place = project?.name ?? [...deployPaths, ...releasePaths, ...sharedPaths].find((entry) => inList(path, [entry])) ?? path;
    places.set(place, (places.get(place) ?? 0) + 1);
  }
  const changed = [...places].map(([place, files]) => (code.includes(place) ? `\`${place}\`` : `\`${place}\` (${count(files, 'file')})`));
  if (changed.length > 12) changed.splice(12, changed.length, `${changed.length - 12} more places`);
  if (documentCount) changed.push(count(documentCount, 'document'));

  const running = jobNames.filter((job) => route.jobs[job]);
  // Of each pair, at most one runs, so the other is not worth a mention.
  const pairs = [['workspace', 'workspace_trusted'], ['release', 'release_studio_preview']];
  const skipped = jobNames.filter((job) => !route.jobs[job]
    && !pairs.some(([first, second]) => job === second || (job === first && route.jobs[second])));

  let outcome;
  if (event === 'push') {
    outcome = route.jobs.release ? 'This commit gets a new version, and this run builds its release for dev.' : 'No new version, no release and no deploy.';
  } else if (version === 'uncounted') {
    outcome = 'No new version. Merging this builds no release and deploys nothing.';
  } else {
    outcome = route.documentsOnly ? 'Merging this builds no release and deploys nothing.' : 'Merging this gives it a new version and builds a release for dev.';
  }
  if (event !== 'push' && (route.jobs.release || route.jobs.release_studio_preview)) outcome += ' This run only rehearses a release.';

  // A pull request has no release of its own, so its paths say what merging it does.
  const ships = event === 'push' ? route.scenariaRelease : shipsScenaria(code, answer);
  let scenaria = 'Nothing here ships it.';
  if (ships) {
    scenaria = event === 'push' ? 'This run builds its release and deploys it to www.scenaria.app.'
      : 'Merging this builds its release and deploys it to www.scenaria.app. This run only rehearses the release.';
    scenaria += ' Nothing deploys while `SCENARIA_DEV_DEPLOY_ENABLED` is off.';
  }

  return [
    '### Checks for this change',
    `**Changed:** ${changed.join(', ') || 'nothing'}`,
    running.length ? [
      '| Runs | What it checks | Why |', '| --- | --- | --- |',
      ...running.map((job) => `| \`${job}\` | ${jobPurposes[job]} | ${reasons[job]} |`),
    ].join('\n') : '**Runs:** only the quick checks',
    ...(route.parts.length ? [`**Emotiona checks in parallel:** ${route.parts.map(({ name, projects }) =>
      `\`${name}\` (${projects.split(',').map((project) => `\`${project}\``).join(', ')})`).join(', ')}`] : []),
    ...(skipped.length ? [`**Not needed:** ${skipped.map((job) => `\`${job}\``).join(', ')}`] : []),
    ...(route.rustReference ? [`**Rust checks skipped:** no Rust changed since the live release \`${route.rustReference.slice(0, 12)}\`, which passed them.`] : []),
    `**Emotiona's version and release:** ${outcome}`,
    `**Scenaria:** ${scenaria}`,
    '**Animatica and Mechanaria:** ' + ((event === 'push' ? route.hostedRelease : shipsHosted(code))
      ? 'A green push to main deploys both login pages when `SLOTBENCH_APPS_DEPLOY_ENABLED` is on.' : 'No deployment.'),
    ...notes.filter(({ level }) => level).map(({ message }) => message),
    '',
  ].join('\n\n');
}

function compare(cwd, env) {
  const { base, missingBase, documentsOnly } = readChange(cwd, env);
  const { status } = spawnSync('git', ['diff', '--check', base, 'HEAD', '--'], { cwd, stdio: 'inherit' });
  if (status !== 0) throw new Error('Fix the whitespace errors or conflict markers above.');
  // With a rule file, these can change the list that scripts/release/runtime-packages.ts checks.
  const packages = existsSync(join(cwd, rulePath)) && (missingBase || changedPaths(cwd, base,
    'pnpm-lock.yaml', 'pnpm-workspace.yaml', ':(glob)**/package.json', ':(glob)**/runtime-packages.json').length > 0);
  return { base_sha: base, docs_only: documentsOnly, packages_changed: packages };
}

if (import.meta.main) {
  const cwd = process.cwd();
  try {
    let outputs;
    if (process.argv[2] === 'compare') {
      outputs = compare(cwd, process.env);
    } else if (process.argv[2] === 'decide') {
      const decision = await decideRoute(cwd, process.env);
      for (const { level, message } of decision.notes) console.log(level ? `::${level}::${message}` : message);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${describeRoute(decision)}\n`);
      outputs = { route: JSON.stringify(decision.route) };
    } else {
      throw new Error('Usage: route.mjs compare, or route.mjs decide');
    }
    const lines = Object.entries(outputs).map(([name, value]) => `${name}=${value}\n`).join('');
    process.stdout.write(lines);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
