// Which CI jobs a change needs. route.mjs works the route out once, in the hygiene job,
// and every other job and `check` follow it.
//
// Nx decides which projects a change affects, and a project's `product:` tag decides
// which job checks them. The lists below cover only what Nx cannot know.
//
// A new product needs nothing here to be checked: the `other_projects` job runs the
// format, lint, typecheck, test and build targets of every affected project whose tag
// has no job in productJobs, shared libraries included. To give a product its own job:
//
// 1. Tag its projects `product:<name>`.
// 2. Add the job to .github/workflows/ci.yml. Copy `other_projects`, use the job's own
//    name in `if:` and PROJECTS, and add what only this product needs.
// 3. Add the job to the `needs` of `check`.
// 4. Add the tag and the job to productJobs and jobPurposes below.
//
// check.test.mjs fails when these disagree. The routing tests read the jobs from here. A case
// in routes-in-nx.test.mjs that names every product, such as a package that every product
// uses, still lists them.

// Files that no check reads, as Git globs. deploy.sh keeps a copy, and its tests compare the two.
export const documentPaths = [
  '**/*.md',
  'docs/plans/mockups/*/*.html',
  'docs/**/*.png',
  'docs/**/*.jpg',
  'docs/**/*.jpeg',
  'docs/**/*.gif',
  'docs/**/*.webp',
  'docs/**/*.avif',
  'docs/**/*.svg',
];

// Paths outside every project. A folder ends with a slash.
export const deployPaths = ['deploy/'];
export const releasePaths = ['scripts/release/'];

// These can change any check. A path that is in no project and in none of these lists,
// and that no project reads, also runs everything.
export const sharedPaths = [
  '.github/', 'scripts/ci/', 'nx.json', 'package.json', 'pnpm-workspace.yaml', '.nvmrc',
];

export const emotiona = 'product:emotiona';
// The browser tests run Studio, and the release holds the API.
export const studioProject = 'emotiona-studio';
export const apiProject = 'emotiona-api';

export const productJobs = {
  [emotiona]: 'workspace',
  'product:site': 'site',
  'product:mechanaria': 'mechanaria',
  'product:scenaria': 'scenaria',
  'product:animatica': 'animatica',
};
export const otherProjectsJob = 'other_projects';
// Run with the Scenaria project checks.
export const scenariaCompanionJobs = ['scenaria_build', 'scenaria_browser', 'scenaria_release', 'scenaria_recovery'];
// On main, only a change here beyond documents builds and deploys a release of Scenaria.
// A CI edit runs its checks, but ships nothing. A push whose range is unknown ships it, to be safe.
export const scenariaReleasePaths = [
  'apps/scenaria/',
  'libs/scenaria/',
  'libs/shared/image-host/',
  'libs/shared/scene/',
  'libs/shared/ui/src/',
  'libs/shared/ui/package.json',
];

// The two public login pages share their source and server. Installer changes only rehearse.
export const hostedReleasePaths = ['apps/login-pages/', 'libs/shared/hosted-app/src/'];

// The workspace job checks Emotiona in parts that run at the same time, each on its own
// runner. A project is checked in the first part that takes it, so a new project needs
// nothing here. `rust` says that a project has a Cargo.toml. Only parts with projects run.
export const workspaceParts = [
  { name: 'rust-apps', takes: ({ rust, root }) => rust && root.startsWith('apps/') },
  { name: 'rust-libs', takes: ({ rust }) => rust },
  { name: 'web', takes: () => true },
];
// Without a list of projects from Nx, this part checks all of them by their tag.
export const undividedPart = 'all';

// What the workspace job does besides checking projects. `when` says whether the route
// needs it. It runs in `part`, or in the first part that runs when that one doesn't. The
// Rust parts come first above, so the tests that need Rust always run in one of them.
export const workspaceTasks = {
  'remote-cache-test': { part: 'rust-libs', when: ({ rust }) => rust },
  'cargo-cache-test': { part: 'rust-libs', when: ({ rust }) => rust },
  'studio-cache-test': { part: 'web', when: () => true },
  'browser-list': { part: 'web', when: ({ jobs }) => jobs.browser },
};

// Every job that the route decides on, in the order the run summary lists them.
export const jobPurposes = {
  site: 'Landing page checks and signup journey',
  mechanaria: 'Mechanaria layout, format, lint, types, unit tests, build and browser tests',
  scenaria: 'Scenaria lint, types and unit tests',
  scenaria_build: 'The Scenaria build and browser test inventory',
  scenaria_browser: 'Scenaria browser tests, in eight parts',
  scenaria_release: 'Scenaria release checks and package',
  hosted_release: 'Animatica and Mechanaria login pages, packaging and rollback',
  scenaria_recovery: 'Scenaria restore of a packaged installation',
  animatica: 'Animatica format, lint, types, unit tests, build and browser tests',
  workspace: 'Emotiona format, lint, types, unit tests and build',
  workspace_trusted: 'Emotiona format, lint, types, unit tests and build, with the shared cache',
  browser_api: 'The API that the browser tests use',
  browser: 'Emotiona browser tests, in six parts',
  release: 'Emotiona release build and its script tests',
  release_studio_preview: 'Emotiona release rehearsal with the API already built',
  deploy_checks: 'Deploy script tests',
  other_projects: 'Checks for projects without a job of their own',
};
export const jobNames = Object.keys(jobPurposes);
