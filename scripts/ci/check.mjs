import { readFileSync } from 'node:fs';
import { versionState as readVersionState } from '../release/rule.ts';
import { emotiona, jobNames, otherProjectsJob, productJobs, scenariaCompanionJobs, undividedPart, workspaceParts, workspaceTasks } from './route-table.mjs';

// Fails unless the parts of the workspace job together check each of its projects once,
// and do each of its other tasks once.
function checkParts(route, fail) {
  const { parts } = route;
  if (!Array.isArray(parts)) fail('it has no list of workspace parts');
  const names = [...workspaceParts.map(({ name }) => name), undividedPart];
  for (const part of parts) {
    if (!names.includes(part?.name)) fail(`"${part?.name}" is not a workspace part`);
    if (typeof part.projects !== 'string' || !part.projects) fail(`the workspace part ${part.name} has no projects`);
    if (typeof part.rust !== 'boolean' || !Array.isArray(part.tasks)) fail(`the workspace part ${part.name} is incomplete`);
  }
  const compare = (what, expected, found) => {
    const twice = found.find((name, index) => found.indexOf(name) !== index);
    if (twice !== undefined) fail(`the workspace parts have the ${what} "${twice}" twice`);
    const missing = expected.find((name) => !found.includes(name));
    if (missing !== undefined) fail(`the workspace parts miss the ${what} "${missing}"`);
    const extra = found.find((name) => !expected.includes(name));
    if (extra !== undefined) fail(`the workspace parts have the ${what} "${extra}", which the route does not name`);
  };
  const projects = route.projects[productJobs[emotiona]];
  compare('name', [...new Set(parts.map(({ name }) => name))], parts.map(({ name }) => name));
  compare('project', projects ? projects.split(',') : [], parts.flatMap((part) => part.projects.split(',')));
  compare('task', parts.length ? Object.keys(workspaceTasks).filter((task) => workspaceTasks[task].when(route)) : [], parts.flatMap(({ tasks }) => tasks));
  if (route.rust !== parts.some((part) => part.rust)) fail('the workspace parts and the Rust answer disagree');
}

// Reads the route that the hygiene job worked out, and fails unless it makes sense.
// versionState says whether the commit gets a version, judged again by this job: a push
// that counts runs all of Emotiona and builds a release, and one that doesn't builds none.
export function readRoute(text, { eventName, versionState }) {
  const fail = (problem) => {
    throw new Error(`The route from the hygiene job is not valid: ${problem}. Route: ${text}`);
  };
  let route;
  try {
    route = JSON.parse(text);
  } catch {
    fail('it is not JSON');
  }
  const { jobs, projects, documentsOnly, version, rust, rustReference, hostedRelease, scenariaRelease } = route ?? {};
  if (Object.keys(jobs ?? {}).sort().join() !== [...jobNames].sort().join()) fail('it does not name every job');
  if (![...Object.values(jobs), documentsOnly, rust, hostedRelease, scenariaRelease].every((value) => typeof value === 'boolean')) fail('an answer is not true or false');
  if (!['off', 'counted', 'uncounted'].includes(version)) fail('it has no version state');
  if (version !== versionState) fail(`it says "${version}", but this commit is ${versionState}`);
  if (eventName !== 'push' && eventName !== 'pull_request') fail(`the event is "${eventName}"`);

  const push = eventName === 'push';
  const works = jobs.workspace || jobs.workspace_trusted;
  const rehearses = jobs.release || jobs.release_studio_preview;
  if (jobs.workspace && jobs.workspace_trusted) fail('two workspace jobs run');
  if (jobs.workspace_trusted && !push) fail('a pull request uses the shared cache');
  if (jobs.browser !== jobs.browser_api) fail('the browser tests and their API do not run together');
  if (jobs.browser && !works) fail('the browser tests run without the list of all tests');
  if (jobs.release && jobs.release_studio_preview) fail('two release jobs run');
  if (jobs.release_studio_preview && (push || !jobs.browser_api)) fail('the release rehearsal cannot run');
  const scenaria = productJobs['product:scenaria'];
  if (scenariaCompanionJobs.some((job) => jobs[job] !== jobs[scenaria])) fail('the jobs of Scenaria do not run together');
  if (hostedRelease && (!push || !jobs.hosted_release)) fail('the hosted release cannot be built');
  if (scenariaRelease && (!push || !jobs[scenaria])) fail('the release of Scenaria cannot be built');
  for (const job of [...Object.values(productJobs), otherProjectsJob]) {
    const runs = job === productJobs[emotiona] ? works : jobs[job];
    if (typeof projects?.[job] !== 'string' || (projects[job] !== '') !== runs) fail(`${job} and its projects disagree`);
  }
  checkParts(route, fail);
  if (documentsOnly) {
    if (Object.values(jobs).some(Boolean)) fail('a job runs for documents alone');
    if (version === 'counted') fail('a change with a version is not documents alone');
  } else if (version === 'counted' || (push && version === 'off')) {
    if (!works || !jobs.browser || !rehearses || (push && !jobs.deploy_checks)) fail('a change with a version does not run all of Emotiona');
  } else if (!push && !Object.values(jobs).some(Boolean)) {
    fail('no job runs for a pull request that changes more than documents');
  }
  if (push && jobs.release !== (version !== 'uncounted' && !documentsOnly)) fail('the release does not match the version');
  if (rustReference !== '' && (!push || rust || version === 'uncounted' || !/^[0-9a-f]{40}$/.test(rustReference))) fail('the Rust skip is not allowed');
  if (push && jobs.release && !rust && !rustReference) fail('a release skips the Rust checks without a reason');
  return route;
}

// needs is GitHub's `needs` of the check job. Every job of the route has to be there:
// success when the route names it, skipped when it does not.
export function checkJobs(needs, context) {
  if (needs?.hygiene?.result !== 'success') throw new Error(`The hygiene job must succeed (got ${needs?.hygiene?.result ?? 'nothing'}).`);
  const { jobs, documentsOnly } = readRoute(needs.hygiene.outputs?.route ?? '', context);
  const problems = Object.keys(needs).filter((job) => job !== 'hygiene' && job !== 'routing_tests' && !Object.hasOwn(jobs, job))
    .map((job) => `${job} is not in the route`);
  const expectedRoutingTests = documentsOnly ? 'skipped' : 'success';
  const routingTestsResult = needs.routing_tests?.result ?? 'missing';
  if (routingTestsResult !== expectedRoutingTests) {
    problems.push(`routing_tests must be ${expectedRoutingTests} (got ${routingTestsResult})`);
  }
  for (const job of jobNames) {
    const expected = jobs[job] ? 'success' : 'skipped';
    const result = needs[job]?.result ?? 'missing';
    if (result !== expected) problems.push(`${job} must be ${expected} (got ${result})`);
  }
  if (problems.length) throw new Error(`Required CI jobs did not complete as the route says: ${problems.join('; ')}.`);
}

// The browser job in .github/workflows/ci.yml uses the same count.
// check.test.mjs fails when they differ.
export const browserShards = 6;
export const scenariaBrowserShards = 8;
export const mechanariaParts = ['checks', 'client-unit', 'studio', 'client pages', 'client server', 'client folder', 'client games', 'client controls', 'client wins', 'client boxes', 'client skips'];
export const animaticaParts = ['checks', 'browser 1', 'browser 2', 'browser 3', 'browser 4', 'browser 5'];

function shardNames(job, count) {
  return Array.from({ length: count }, (_, index) => `${job} (${index + 1}/${count})`);
}

// The jobs that run in parts, by the name of each part. `needs` gives one result for all of them.
export function partJobs({ jobs, parts }) {
  const workspace = jobs.workspace_trusted ? 'workspace_trusted' : 'workspace';
  return [
    ...parts.map(({ name }) => `${workspace} (${name})`),
    ...(jobs.browser ? shardNames('browser', browserShards) : []),
    ...(jobs.mechanaria ? mechanariaParts.map((part) => `mechanaria (${part})`) : []),
    ...(jobs.animatica ? animaticaParts.map((part) => `animatica (${part})`) : []),
    ...(jobs.scenaria_browser ? shardNames('scenaria_browser', scenariaBrowserShards) : []),
  ];
}

export function checkPartJobs(jobs, names) {
  for (const name of names) {
    // A partial rerun can retain a successful sibling from a previous attempt.
    const latest = jobs.filter((job) => job.name === name)
      .sort((a, b) => b.run_attempt - a.run_attempt)[0];
    if (latest?.status !== 'completed' || latest.conclusion !== 'success') {
      throw new Error(`Required job ${name} must complete with success (got ${latest?.conclusion ?? latest?.status ?? 'missing'}).`);
    }
  }
}

// Each exception records the in-test skip reason for one journey and project,
// keyed `<project>:<file>:<title>`. No journey skips today.
export const skipExceptions = new Map();

function indexTests(tests, label, projects) {
  if (!Array.isArray(tests)) throw new Error(`Missing ${label} test manifest`);
  const indexed = new Map();
  for (const entry of tests) {
    if (
      !entry || !projects.includes(entry.project) ||
      !['id', 'file', 'title', 'status'].every((field) => typeof entry[field] === 'string' && entry[field])
    ) {
      throw new Error(`Invalid browser test entry in ${label}`);
    }
    const key = `${entry.project}:${entry.id}`;
    if (indexed.has(key)) throw new Error(`Duplicate browser test ${key} in ${label}`);
    indexed.set(key, entry);
  }
  return indexed;
}

export function checkBrowser(inventory, ...shards) {
  return checkBrowserShards(inventory, shards, {
    count: browserShards, projects: ['setup', 'desktop', 'narrow-phone'], exceptions: skipExceptions,
  });
}

export function checkScenariaBrowser(inventory, ...shards) {
  return checkBrowserShards(inventory, shards, {
    count: scenariaBrowserShards, projects: ['scenaria'], exceptions: new Map(),
  });
}

function checkBrowserShards(inventory, shards, { count, projects, exceptions }) {
  if (shards.length !== count) {
    throw new Error(`Expected ${count} browser shards, got ${shards.length}`);
  }
  const expected = indexTests(inventory, 'unsharded', projects);
  if (!projects.every(
    (project) => inventory.some((entry) => entry.project === project),
  )) {
    throw new Error(`Unsharded inventory must include ${projects.join(', ')}`);
  }
  const seen = new Set();
  const counts = [];
  const setupIds = [...expected.keys()].filter((key) => key.startsWith('setup:'));
  for (const [offset, tests] of shards.entries()) {
    const label = `browser shard ${offset + 1}`;
    const shard = indexTests(tests, label, projects);
    if (!setupIds.every((key) => shard.has(key))) {
      throw new Error(`Missing setup test IDs in ${label}`);
    }
    let passed = 0;
    let skipped = 0;
    for (const [key, entry] of shard) {
      const original = expected.get(key);
      if (!original || original.file !== entry.file || original.title !== entry.title) {
        throw new Error(`Unexpected browser test ${key} in ${label}`);
      }
      if (entry.project !== 'setup') {
        if (seen.has(key)) throw new Error(`Duplicate browser test ${key} in ${label}`);
        seen.add(key);
      }
      if (entry.status === 'skipped') {
        const exception = exceptions.get(`${entry.project}:${entry.file}:${entry.title}`);
        if (!exception || entry.skipReason !== exception) {
          throw new Error(`Unexpected skip in ${label}: ${entry.project} ${entry.file} ${entry.title}`);
        }
        skipped++;
      } else if (entry.status !== 'passed') {
        throw new Error(`Browser test did not pass in ${label}: ${key} ${entry.title} (${entry.status})`);
      } else if (entry.project !== 'setup') {
        passed++;
      }
    }
    if (passed === 0) throw new Error(`${label}: no browser journeys passed`);
    counts.push({ label, passed, skipped });
  }
  for (const key of expected.keys()) {
    if (!key.startsWith('setup:') && !seen.has(key)) throw new Error(`Missing browser test ${key}`);
  }
  return counts;
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'jobs' && args.length === 0) {
    checkJobs(JSON.parse(process.env.NEEDS), {
      eventName: process.env.GITHUB_EVENT_NAME,
      // Judges the commit for itself instead of trusting the result from hygiene.
      versionState: readVersionState(process.cwd(), 'HEAD'),
    });
  } else if (command === 'part-jobs' && args.length === 0) {
    checkPartJobs(JSON.parse(readFileSync(0, 'utf8')).flatMap((page) => page.jobs), partJobs(JSON.parse(process.env.ROUTE)));
  } else if ((command === 'browser' || command === 'scenaria-browser') && args.length > 0) {
    const verify = command === 'browser' ? checkBrowser : checkScenariaBrowser;
    const counts = verify(...args.map((path) => JSON.parse(readFileSync(path, 'utf8'))));
    for (const { label, passed, skipped } of counts) {
      console.log(`${label}: ${passed} passed, ${skipped} documented skips`);
    }
    console.log(command === 'browser' ? 'Desktop and narrow-phone test IDs match the unsharded inventory.'
      : 'Scenaria test IDs and names match the unsharded inventory.');
  } else {
    throw new Error('Use check.mjs jobs with NEEDS, part-jobs with ROUTE, or browser/scenaria-browser INVENTORY and one manifest for each shard in order');
  }
}
