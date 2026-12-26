import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const sections = ['dependencies', 'devDependencies', 'optionalDependencies'];
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function workspaceLock(text) {
  // Use the YAML parser supplied by the pinned Nx install.
  const { isMap, parseAllDocuments } = createRequire(import.meta.resolve('nx'))('yaml');
  const documents = parseAllDocuments(text);
  if (documents.length !== 2 || documents.some(({ errors, warnings }) => errors.length || warnings.length)) return;
  const workspace = documents[1];
  const node = workspace.get('importers', true);
  if (workspace.get('lockfileVersion') !== '9.0' || !isMap(node) || node.flow) return;
  const { importers, snapshots } = workspace.toJS({ maxAliasCount: 0 });
  if (!record(importers) || !record(snapshots) || !Object.values(importers).every(record)) return;
  // Keep every byte outside the workspace importers, including the pnpm document.
  const [start, end] = node.range;
  return { importers, snapshots, before: text.slice(0, start), after: text.slice(end) };
}

function dependencies(importer = {}) {
  const entries = new Map();
  for (const section of sections) {
    if (!Object.hasOwn(importer, section)) continue;
    if (!record(importer[section])) return;
    for (const [name, entry] of Object.entries(importer[section])) {
      entries.set(`${section}/${name}`, { name, entry });
    }
  }
  return entries;
}

function allowed(root, { name, entry }, own, other, wholeImporter, projectRoots) {
  if (!record(entry) || Object.keys(entry).length !== 2
    || typeof entry.specifier !== 'string' || typeof entry.version !== 'string') return false;
  const { version } = entry;
  if (version.startsWith('link:')) {
    const path = version.slice(5);
    if (!/^[\w@./-]+$/.test(path) || posix.isAbsolute(path)) return false;
    const target = posix.normalize(posix.join(root, path));
    // A removed link only affects the importer that used it.
    return !projectRoots || (target !== root && projectRoots.has(target) && Object.hasOwn(own.importers, target));
  }
  return wholeImporter && Object.hasOwn(own.snapshots, `${name}@${version}`)
    && Object.values(other.importers).some((importer) => sections.some((section) =>
      Object.hasOwn(importer[section] ?? {}, name) && importer[section][name]?.version === version));
}

// Return the importer roots only when every change can be assigned to them.
export function workspaceLinkRoots(before, after, projectRoots) {
  const base = workspaceLock(before);
  const head = workspaceLock(after);
  if (!base || !head || base.before !== head.before || base.after !== head.after) return;

  const roots = [];
  for (const root of new Set([...Object.keys(base.importers), ...Object.keys(head.importers)])) {
    const previous = Object.hasOwn(base.importers, root) ? base.importers[root] : undefined;
    const next = Object.hasOwn(head.importers, root) ? head.importers[root] : undefined;
    if (isDeepStrictEqual(previous, next)) continue;
    if (!projectRoots.has(root)) return;
    const metadata = (value = {}) => Object.entries(value).filter(([key]) => !sections.includes(key));
    if (!isDeepStrictEqual(metadata(previous), metadata(next))) return;
    const oldDeps = dependencies(previous);
    const newDeps = dependencies(next);
    if (!oldDeps || !newDeps) return;
    const wholeImporter = !previous || !next;
    const changed = [...new Set([...oldDeps.keys(), ...newDeps.keys()])]
      .filter((key) => !isDeepStrictEqual(oldDeps.get(key), newDeps.get(key)));
    if (!wholeImporter && !changed.length) return;
    for (const key of changed) {
      const oldDep = oldDeps.get(key);
      const newDep = newDeps.get(key);
      if (oldDep && !allowed(root, oldDep, base, head, wholeImporter)) return;
      if (newDep && !allowed(root, newDep, head, base, wholeImporter, projectRoots)) return;
    }
    roots.push(root);
  }
  return roots.length ? roots : undefined;
}
