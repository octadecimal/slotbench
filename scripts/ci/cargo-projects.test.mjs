// Nx cannot see Cargo, so each crate's project.json repeats what Cargo knows. These
// tests compare the two. They compile nothing, so the quick checks run them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob, posix, relative } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { productJobs } from './route-table.mjs';
import { trackedFiles } from './watched-paths.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const nxBin = fileURLToPath(import.meta.resolve('nx'));
const scratch = mkdtempSync(join(tmpdir(), 'cargo-projects-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const read = (file) => readFileSync(join(root, file), 'utf8');
const run = (command, args) => execFileSync(command, args, {
  cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true' },
});
const nx = (...args) => run(process.execPath, [nxBin, ...args]);
const files = trackedFiles(root);

const crates = JSON.parse(run('cargo', ['metadata', '--no-deps', '--locked', '--format-version=1'])).packages.map((crate) => ({
  name: crate.name,
  folder: relative(root, crate.manifest_path).replaceAll('\\', '/').replace(/\/Cargo\.toml$/, ''),
  uses: crate.dependencies.filter((dependency) => dependency.path).map((dependency) => dependency.name).sort(),
}));
const folders = crates.map(({ folder }) => folder).sort();

test('each crate is one Nx project that names the crates it uses', () => {
  for (const { name, folder, uses } of crates) {
    const project = JSON.parse(read(`${folder}/project.json`));
    assert.equal(project.name, name);
    assert.deepEqual([...project.implicitDependencies ?? []].sort(), uses, name);
    for (const [target, { command }] of Object.entries(project.targets)) {
      assert.match(command, new RegExp(` -p ${name}( |$)`), `${name}:${target}`);
    }
    // Checks compile the crates it uses, so their files are inputs too.
    for (const target of ['lint', 'typecheck']) {
      assert.equal(project.targets[target].inputs.includes('^cargoCrate'), uses.length > 0, `${name}:${target}`);
    }
  }
});

test('the caches of the compiled API watch every crate', () => {
  const binCache = /const crateFolders = \[([^\]]*)\]/.exec(read('apps/emotiona/studio/e2e/bin-cache.ts'))[1];
  assert.deepEqual([...binCache.matchAll(/"([^"]+)"/g)].map((match) => match[1]).sort(), folders);
  const hashed = [...read('.github/workflows/ci.yml').matchAll(/hashFiles\(([^)]*)\)/g)].filter(([, list]) => list.includes('/api/**'));
  assert.ok(hashed.length > 0);
  for (const [, list] of hashed) {
    for (const folder of folders) assert.ok(list.includes(`'${folder}/**'`), `${folder} is not in hashFiles(${list})`);
  }
});

test('every file that Rust code includes from outside its crate is an input', () => {
  let outside = 0;
  for (const { name, folder, uses } of crates) {
    const { namedInputs } = JSON.parse(read(`${folder}/project.json`));
    const inputs = namedInputs.cargoCompile.filter((input) => input.startsWith('{workspaceRoot}/'))
      .map((input) => input.replace('{workspaceRoot}/', ''));
    const inside = [folder, ...crates.filter((crate) => uses.includes(crate.name)).map((crate) => crate.folder)];
    for (const file of files.filter((path) => path.startsWith(`${folder}/`) && path.endsWith('.rs'))) {
      for (const [, path] of read(file).matchAll(/include_(?:str|bytes)!\(\s*"([^"]+)"/g)) {
        const target = posix.join(posix.dirname(file), path);
        assert.ok(files.includes(target), `${file} includes ${path}, which is not tracked`);
        if (inside.some((crate) => target.startsWith(`${crate}/`))) continue;
        outside += 1;
        assert.ok(inputs.some((input) => matchesGlob(target, input)), `${name} does not declare ${target}, which ${file} includes`);
      }
    }
  }
  assert.ok(outside > 0, 'found no included file');
});

// Cargo compiles only main.rs and the modules it declares, so the tests in a file that it
// does not declare would never run, without an error.
test('every file in a tests/suite folder is a module of its program', () => {
  let modules = 0;
  for (const { folder } of crates) {
    const suite = `${folder}/tests/suite/`;
    for (const file of files.filter((path) => path.startsWith(suite) && path.endsWith('.rs') && path !== `${suite}main.rs`)) {
      modules += 1;
      const name = file.slice(suite.length, -'.rs'.length);
      assert.ok(read(`${suite}main.rs`).split(/\r?\n/).includes(`mod ${name};`), `${suite}main.rs does not declare "mod ${name};"`);
    }
  }
  assert.ok(modules > 0, 'found no module');
});

// Every project has one product, and uses only that product and shared libraries. A folder
// named after a product with a job of its own holds only that product's projects.
// Otherwise a wrong tag would send a project past the checks that its product adds.
function boundaryProblems({ nodes, dependencies }) {
  const products = Object.fromEntries(Object.entries(nodes).map(([name, { data }]) => [
    name, (data.tags ?? []).filter((tag) => tag.startsWith('product:')),
  ]));
  return [
    ...Object.entries(products).filter(([, tags]) => tags.length !== 1).map(([name]) => `${name} needs one product tag`),
    ...Object.entries(nodes).flatMap(([name, { data }]) => {
      const tag = `product:${/^(?:apps|libs)\/([^/]+)/.exec(data.root ?? '')?.[1]}`;
      return tag in productJobs && products[name].length === 1 && products[name][0] !== tag
        ? [`${name} is in a folder of ${tag}`] : [];
    }),
    ...Object.entries(dependencies).flatMap(([name, edges]) => edges
      .filter(({ target }) => products[target] && ![products[name][0], 'product:shared'].includes(products[target][0]))
      .map(({ target }) => `${name} must not use ${target}`)),
  ];
}

test('a project uses only its own product and shared libraries', () => {
  const output = join(scratch, 'graph.json');
  nx('graph', `--file=${output}`);
  const { graph } = JSON.parse(readFileSync(output, 'utf8'));
  assert.deepEqual(boundaryProblems(graph), []);
  assert.deepEqual(
    graph.nodes.animatica.data.tags.filter((tag) => tag.startsWith('product:')),
    ['product:animatica'],
  );
  // A product with a job of its own in the route table still has a project.
  const tags = new Set(Object.values(graph.nodes).flatMap(({ data }) => data.tags ?? []));
  for (const tag of Object.keys(productJobs)) assert.ok(tags.has(tag), `no project has the tag ${tag} from route-table.mjs`);

  const change = (nodes, edges = {}) => boundaryProblems({
    nodes: { ...graph.nodes, ...nodes }, dependencies: { ...graph.dependencies, ...edges },
  });
  const project = (...list) => ({ data: { tags: list } });
  const uses = (name, target) => ({ [name]: [...(graph.dependencies[name] ?? []), { source: name, target }] });
  assert.deepEqual(change({}, uses('site', 'emotiona-consumer')), []);
  assert.deepEqual(change({}, uses('site', 'emotiona-core')), ['site must not use emotiona-core']);
  assert.deepEqual(change({}, uses('emotiona-studio', 'site')), ['emotiona-studio must not use site']);
  assert.deepEqual(change({}, uses('emotiona-consumer', 'emotiona-export')), ['emotiona-consumer must not use emotiona-export']);
  assert.deepEqual(change({ untagged: project(), both: project('product:site', 'product:emotiona') }), ['untagged needs one product tag', 'both needs one product tag']);
  const inFolder = (folder, tag) => ({ moved: { data: { root: folder, tags: [tag] } } });
  assert.deepEqual(change(inFolder('libs/mechanaria/modules/moved/frontend', 'product:site')), ['moved is in a folder of product:mechanaria']);
  assert.deepEqual(change(inFolder('apps/mechanaria/moved', 'product:shared')), ['moved is in a folder of product:mechanaria']);
  assert.deepEqual(change(inFolder('libs/shared/moved', 'product:shared')), []);
});
