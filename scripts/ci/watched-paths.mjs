// Fails when a cache or check watches a path that no tracked file matches.
//
// After a folder moves, hashFiles('old/**') hashes nothing, an Nx input selects
// nothing and the route table names nothing, all without an error. CI would then
// reuse an old result. This reads every such pattern and requires a match.
//
// Usage: node scripts/ci/watched-paths.mjs [repository]

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, matchesGlob, posix, resolve } from 'node:path';
import { deployPaths, documentPaths, hostedReleasePaths, releasePaths, scenariaReleasePaths, sharedPaths } from './route-table.mjs';

// Folders that are empty between uses. Plan mockups are removed once delivered.
const transientFolders = new Set(['docs/plans/mockups']);

export function trackedFiles(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean);
}

export function findStalePaths(root) {
  const files = trackedFiles(root);
  const tracked = new Set(files);
  const problems = [];
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const matches = (pattern) => tracked.has(pattern) || files.some((file) => matchesGlob(file, pattern));
  const hasFolder = (folder) => files.some((file) => file.startsWith(`${folder}/`));
  const require = (source, what, pattern) => {
    if (!matches(pattern)) problems.push(`${source}: ${what} '${pattern}' matches no tracked file`);
  };

  checkNxInputs(files, read, require, problems);
  checkHashFiles(files, read, require, problems);
  checkRouteTable(tracked, hasFolder, problems);
  checkBinaryCache(files, read, require, hasFolder, problems);
  return problems;
}

// Every input pattern in nx.json and each project.json.
function checkNxInputs(files, read, require, problems) {
  const nx = files.includes('nx.json') ? JSON.parse(read('nx.json')) : {};
  const projects = files.filter((file) => posix.basename(file) === 'project.json');
  if (!projects.length) problems.push('project.json: found none');
  for (const file of ['nx.json', ...projects]) {
    if (!files.includes(file)) continue;
    const config = file === 'nx.json' ? nx : JSON.parse(read(file));
    const names = new Set(['default', ...Object.keys(nx.namedInputs ?? {}), ...Object.keys(config.namedInputs ?? {})]);
    const lists = [
      ...Object.values(config.namedInputs ?? {}),
      ...Object.values({ ...config.targets, ...config.targetDefaults }).map((target) => target.inputs ?? []),
    ];
    const root = posix.dirname(file);
    const expand = (text) => posix.normalize(text
      .replace('{projectRoot}', root)
      .replace('{workspaceRoot}', '.'));
    const name = (input) => {
      if (!names.has(input.replace(/^\^/, ''))) problems.push(`${file}: unknown named input '${input}'`);
    };
    const pattern = (text) => {
      const excluded = text.startsWith('!');
      const body = excluded ? text.slice(1) : text;
      if (!/^\{(projectRoot|workspaceRoot)\}/.test(body)) {
        name(text);
      } else if (!excluded || body.startsWith('{workspaceRoot}')) {
        // A project's own exclusions name ignored build outputs and move with it.
        require(file, excluded ? 'excluded input' : 'input', expand(body));
      }
    };
    for (const input of lists.flat()) {
      if (typeof input === 'string') {
        pattern(input);
      } else if (typeof input.fileset === 'string') {
        pattern(input.fileset);
      } else if (typeof input.input === 'string') {
        name(input.input);
      } else if (typeof input.runtime === 'string') {
        for (const word of input.runtime.split(/\s+/)) {
          if (word.includes('/') && !word.startsWith('-')) require(file, 'runtime input', posix.normalize(word));
        }
      } else if (!['env', 'externalDependencies', 'dependentTasksOutputFiles'].some((key) => key in input)) {
        problems.push(`${file}: cannot check input ${JSON.stringify(input)}`);
      }
    }
  }
}

// Every hashFiles argument in the workflows and composite actions.
function checkHashFiles(files, read, require, problems) {
  for (const file of files.filter((path) => /^\.github\/.*\.ya?ml$/.test(path))) {
    for (const [call, list] of read(file).matchAll(/hashFiles\(([^)]*)\)/g)) {
      const args = list.split(',').map((arg) => /^\s*'([^']+)'\s*$/.exec(arg)?.[1]);
      if (args.some((arg) => arg === undefined)) {
        problems.push(`${file}: cannot check ${call}; pass quoted paths`);
        continue;
      }
      for (const arg of args) require(file, 'hashFiles argument', arg.replace(/^!/, ''));
    }
  }
}

// The folders and files that route-table.mjs names.
function checkRouteTable(tracked, hasFolder, problems) {
  const folders = documentPaths.map((glob) => {
    const segments = glob.split('/');
    return segments.slice(0, segments.findIndex((segment) => segment.includes('*'))).join('/');
  });
  for (const path of [...deployPaths, ...releasePaths, ...hostedReleasePaths, ...scenariaReleasePaths, ...sharedPaths]) {
    if (path.endsWith('/')) folders.push(path.slice(0, -1));
    else if (!tracked.has(path)) problems.push(`route-table.mjs: '${path}' is not a tracked file`);
  }
  for (const folder of new Set(folders.filter(Boolean))) {
    if (!transientFolders.has(folder) && !hasFolder(folder)) {
      problems.push(`route-table.mjs: watched folder '${folder}' holds no tracked file`);
    }
  }
}

// What the browser tests' binary cache hashes before reusing a compiled API.
function checkBinaryCache(files, read, require, hasFolder, problems) {
  const file = files.find((path) => path.endsWith('/e2e/bin-cache.ts'));
  if (!file) {
    problems.push('bin-cache.ts was not found');
    return;
  }
  const source = read(file);
  const folders = [...source.matchAll(/join\(repoRoot, ((?:"[^"]+"(?:, )?)+)\)/g)]
    .map((match) => [...match[1].matchAll(/"([^"]+)"/g)].map((part) => part[1]).join('/'))
    // The build output is read, not watched.
    .filter((folder) => folder !== 'target' && !folder.startsWith('target/'));
  const crates = [...(/const crateFolders = \[([^\]]*)\]/.exec(source)?.[1] ?? '').matchAll(/"([^"]+)"/g)];
  folders.push(...crates.map((match) => match[1]));
  if (!crates.length) problems.push(`${file}: found no crate folder that it reads`);
  for (const folder of folders) {
    if (!hasFolder(folder)) problems.push(`${file}: folder '${folder}' holds no tracked file`);
  }
  for (const [, list] of source.matchAll(/requiredFile of \[([^\]]*)\]/g)) {
    for (const [, path] of list.matchAll(/"([^"]+)"/g)) require(file, 'required file', path);
  }
  for (const [, prefix] of source.matchAll(/of rootEntries\)[\s\S]*?startsWith\("([^"]+)"\)/g)) {
    require(file, 'root file prefix', `${prefix}*`);
  }
}

if (import.meta.main) {
  const problems = findStalePaths(resolve(process.argv[2] ?? '.'));
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
}
