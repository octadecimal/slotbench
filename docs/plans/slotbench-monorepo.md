# Slotbench monorepo

**Status:** complete
**Area:** Shared

Proposed on Dec 25, 2026 from a design discussion with the owner. Merging this plan authorizes its eight slices. None starts before slices 12, 24 and 26 of [Studio desktop UX](studio-desktop-ux.md) merge. They are the last Emotiona work in flight. No slice authorizes a production promotion, a repository or server setting, or a deploy of slotbench.com.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [Version rule](#version-rule) · [CI routes](#ci-routes) · [Owner checklist](#owner-checklist) · [Slices](#slices)

**Goal** One public repository, `octadecimal/slotbench`, holds Emotiona and the Slotbench landing page in a layout that Scenaria and Mechanaria can join. Emotiona keeps working and deploying as it does today. A change to the landing page runs no Emotiona tests, and Emotiona's changelog lists only changes to Emotiona.

## Why

Slotbench is becoming a family of products that will share accounts, interface parts and tooling. Today Emotiona and the landing page live in separate repositories with separate CI, lint rules and contributor instructions.

This is step 2 of 6. Step 1 finishes the Emotiona work in flight. Shared UI with Storybook, Scenaria's move, one accounts service and Mechanaria follow, each with its own plan.

Measured on Dec 25, 2026:

- Twelve recent green pull requests that ran the full suite took 405 to 756 seconds, with a median of 440 seconds and about 34 runner-minutes. Four recent pushes to `main` took 500 to 1,001 seconds. The slowest runs recompiled Rust. The landing page's own CI takes 63 to 87 seconds.
- Of the last 100 merges to `main`, 73 changed the app by the [version rule](#version-rule) below. The other 27 were documentation, CI, tests or server setup, yet each one has an Emotiona version.

## Decisions

1. Use an Nx monorepo with applications under `apps` and libraries under `libs` (user, Dec 24, 2026).
2. Take the safest route. Wait for the Emotiona work in flight to finish, and start no new Emotiona plan before the move (user, Dec 24, 2026).
3. Move the whole Emotiona app first. Split it into libraries later (user, Dec 24, 2026).
4. Turn the Emotiona repository into `slotbench`. Set the current `slotbench` repository aside, rename `emotiona` and bring the landing page in. Git history, pull requests, issues and deployment settings stay (user, Dec 24, 2026).
5. The repository is public (user, Dec 24, 2026).
6. CI stays short. A change to another product never runs Emotiona's tests (user, Dec 24, 2026).
7. Work on each product in its own clone (user, Dec 24, 2026).
8. Bring over the contributor instructions that fit from the owner's other projects. Use Upshot, strict types, and clean, well separated files (user, Dec 24, 2026).
9. One Slotbench account will serve all products, in a later plan (user, Dec 25, 2026).
10. The PolyForm Noncommercial License 1.0.0 covers all code, the landing page included. A short notice reserves all rights in the names, logos and brand artwork (user, Dec 25, 2026).
11. The landing page comes in as files only, in one commit that links back. Its old repository is renamed, stays private and is archived (user, Dec 25, 2026).
12. From the move on, Emotiona's version and in-app changelog count only changes to the app. Documentation, CI, workspace and other-product changes add nothing. Versions and entries from before the move never change (user, Dec 25, 2026).
13. Rename the repository first, then move the files. dev.emotiona.app must deploy cleanly under the new name before the move (user, Dec 25, 2026).
14. Emotiona's four Rust packages become one Nx project each during the move, not in a later step (user, Dec 25, 2026).

## Design

Everything from here to the slices is proposed. Merging the plan approves it.

### Layout

| Today | After | Nx project |
| --- | --- | --- |
| `apps/studio` | `apps/emotiona/studio` | `emotiona-studio` |
| `crates/emotiona-api` | `apps/emotiona/api` | `emotiona-api` |
| `crates/emotiona-core`, `-contract`, `-export` | `libs/emotiona/core`, `contract`, `export` | `emotiona-core`, `emotiona-contract`, `emotiona-export` |
| `packages/emotiona-consumer` | `libs/emotiona/consumer` | `emotiona-consumer` |
| `docs/{brand,reel-strips,solar-ridge,studio-design,symbol-model}` | `docs/emotiona/…` | none |
| the landing page repository | `apps/site` | `site` |

- Each product's main web app is called `studio`. Later products follow the same shape, such as `apps/scenaria/studio`. Code for several products goes in `libs/shared`.
- A product uses its own libraries and shared ones, never another product's. Each project carries a `product:` tag, and a CI test over Nx's project graph fails on a forbidden edge. The matching lint rule arrives with the first shared library.
- Crate names, npm package names, the `emotiona-api` binary, service settings and the archive layout do not change.

What stays put, and why:

- **`docs/plans.md` and `docs/plans/`** stay for good, because Upshot fixes those paths. New plan names start with the product.
- **`deploy/`** stays during this plan. The server compares hashes of files in `deploy/vps`, and `install.sh` mentions that path, so a move needs the server runbook. It moves to `deploy/emotiona/` in the plan that deploys a second product to a server.
- **`scripts/release/`** is Emotiona's and moves together with `deploy/`. **`scripts/ci/`** serves the whole workspace and stays.
- **Cargo files, `rust-toolchain.toml` and `target/`** stay at the root, the one folder above every crate.
- **Brand files** go with their product: Emotiona's to `docs/emotiona/brand`, the site's to `apps/site/brand`. Step 3 removes the overlap.
- **Skills** stay in the root `.agents/skills` and `.claude/skills`, where tools look for them.
- **Job, step and artifact names, `ci.yml`, `promote.yml` and `rerun-main.yml`** keep their names. Promotion and rollback find older builds by them.

### Version rule

The rule is a list of paths in `apps/emotiona/release-rule.json`, read by one function that both the changelog and CI use. A merged commit counts when it changes one of these:

- Anything under `apps/emotiona` or `libs/emotiona`, except files that cannot ship: Markdown, `*.test.ts` and `*.test.tsx`, `apps/emotiona/studio/e2e`, Rust files under a crate's `tests` folder, `project.json`, the ESLint, Vitest and Playwright configs, and the rule file. So a change to tests alone adds no version. Test fixtures do count, because Studio and the verifier ship some of them.
- `Cargo.toml`, `Cargo.lock` or `rust-toolchain.toml`. Emotiona is the only Rust product. The plan that adds another narrows this.
- `apps/emotiona/runtime-packages.json`, a list of every npm package and version that Studio and the consumer SDK use at run time, 51 today. `pnpm-lock.yaml` never counts by itself. When it changes, the quick checks rebuild the list with `pnpm list --prod --lockfile-only` and fail if the file is out of date. So a new React version counts, and a site or test package does not. Build and test tools count only through Studio's own `package.json`.

Paths decide, not the commit type. A pull request that touches the app and something else counts once. Changes to Node, pnpm, Nx, CI, `scripts`, `deploy` or the licence do not count. If one alters the shipped files, it ships with the next app change.

**Start.** The move adds the rule file. Where a commit or its first parent has no rule file, the commit counts, as every merge does today. So the move itself gets a version and deploys, nothing earlier changes, and no commit SHA has to be known in advance.

**Later changes to the rule.** Each commit is judged by the rule in its own tree and in its parent's, and counts if either says so. A new rule therefore applies only from its own commit. A committed checkpoint of past versions fails CI if a change to the reading code would rewrite one.

**Releases.** Once the rule is on, CI on `main` builds, uploads and deploys a release exactly when the commit counts. The newest changelog entry is then always the released commit, which the packaging script, the server and open Studio tabs all require. Two checks keep the rule and CI in agreement: packaging refuses history whose newest entry is another commit, and `check` fails when a counted commit has no release or an uncounted one has. While there is no rule file, CI ignores the rule and keeps today's paths, including the short one for documents.

**Pull requests** still get a provisional entry, so a change to release scripts or CI rehearses a full release. The summary says "No new version" when the change will not count.

**A deploy still outstanding.** Suppose app change A fails to deploy, then site change B merges. B builds no Emotiona release, so dev stays on the release before A. B's run warns and links A's run. Re-running A deploys it, and `rerun-main.yml` already tries once. Otherwise the next app change carries A along. Today a documentation merge runs full CI to pick up the missed deploy. That stops, so documents always take the short path.

**What members see.** Fewer changelog entries after the move, all about Emotiona. Version numbers continue from the last one.

### CI routes

`check` stays the one required check and always reports. Quick checks always run: whitespace, commit titles, plans and history, plus the routing tests when more than documents changed. A change that matches several rows runs all of them.

| Changed | Also runs |
| --- | --- |
| Documents only | nothing |
| `apps/site`, or a package only it uses | the `site` job |
| Studio or the consumer SDK | their checks, the six browser shards with the cached API binary, the Studio release rehearsal |
| A crate, a Cargo file or a shared fixture | that crate and everything that depends on it, the browser shards, the full release rehearsal |
| `deploy/` | the deploy script tests |
| `scripts/release/` | the release script tests and the full release rehearsal |
| `.github`, `scripts/ci`, `nx.json`, the root `package.json`, `pnpm-workspace.yaml`, `.nvmrc`, or any path no row covers | everything |

- Nx decides which projects a change affects. A small table in `scripts/ci` covers paths outside every project. An error, an unknown path or a missing base runs everything. Rehearsals and the release script tests run on pull requests. On `main`, a commit that counts builds the real release, and any other push builds none.
- A trial with Nx 24.1.1 settled the lockfile question. By default any lockfile change affects every project. With `projectsAffectedByDependencyUpdates: "auto"`, a site dependency affects only the site, but only if no Emotiona project lists `pnpm-lock.yaml` among its inputs. Studio and the consumer list it today, so that line goes. Cached results still expired when a dependency changed. A file outside every project affects nothing, unless a project lists it as an input.
- On `main`, a commit that counts runs all of Emotiona's jobs, whatever Nx says, and the `site` job only if it changed the site. This is the backstop for a routing mistake. Its Rust checks can still be skipped when no Rust path differs from the live release, and a site change no longer counts as one. Any other push runs what changed since the previous commit.

CI limits, measured as in Slice 1:

- A document change finishes in 90 seconds and a site change in 3 minutes.
- An Emotiona pull request has a median of at most 8 minutes and 37 runner-minutes over five runs with a warm Rust cache. An app push to `main` has a median of at most 10 minutes.

### Earlier decisions this changes

Those plans stay as they are. From the move on:

- [Release history](release-history.md#decisions) Decisions 3 and 4 give every merged pull request a version. Decision 12 here limits that to app changes.
- [Frontend and Rust build isolation](frontend-rust-isolation.md#decisions) Decision 2 builds a release and runs the deploy tests for every push to `main` that is not documentation. A release now needs a counted commit. The deploy tests need a counted commit or a change in `deploy/` or CI.
- [Hosting](hosting.md#decisions) Decision 12 deploys every merge to dev. Now every app change deploys.
- [CI performance](ci-performance.md#decisions) Decision 3 names `octadecimal/emotiona` for the cache, which is switched off. The name follows the rename. Its Slice 4 has `check` repeat the Rust comparison. From Slice 6 here, the quick checks decide the route once.

### Existing clones and branches

Slice 8 puts this in the README.

1. After the rename, run `git remote set-url origin https://github.com/octadecimal/slotbench.git`. Linked worktrees share the setting. Old links redirect.
2. Merge or close open branches before the move. Bring any other branch up to date with `git merge origin/main`, which follows renamed files, and check for new files left in an old folder.
3. After pulling the move, run `corepack pnpm install`. Then delete what is left of `apps/studio`, `crates` and `packages`. Only ignored files, such as `node_modules` and `dist`, should remain.
4. Use one clone per product. Folder names are free to choose.
5. Remove a leftover remote branch only after checking that its work has merged.

## Owner checklist

These steps change settings or live services, so only the owner takes them.

**A. Rename, before Slice 3.** Done on Dec 25, 2026.

1. Check that no CI, deploy or Promote run is active. Write down the releases that dev.emotiona.app and emotiona.app report at `/api/health`.
2. Rename the private landing page repository, which holds the name `slotbench` today, to the name agreed on Dec 25. Do not archive it yet.
3. Rename `octadecimal/emotiona` to `octadecimal/slotbench`.
4. Check that the repository is public, `main` still requires `check`, the `dev` and `production` environments still accept only `main` and hold their secrets, and `EMOTIONA_DEV_DEPLOY_ENABLED` is still `true`.
5. Never create a repository named `emotiona` again. It would break every old link.
6. Tell the build it is done. The build removes the gate from Slice 3 in a small plan pull request, which also shows that CI runs under the new name.

To undo, rename both back in the opposite order.

**B. Deploy the site from its new home, after Slice 5.**

1. In `apps/site`, list the database migrations and check that none is waiting. Do not open the signups.
2. Write down the live Worker version. Run `cf deploy --dry-run`. The option exists in the pinned `cf` 1.4.0, but nobody has tried it on this project. Stop if it fails or shows a change to the name, domain or database. Then deploy.
3. Check that slotbench.com serves the same page. Submit an invalid email address, which must be refused and stores nothing.
4. Archive the old landing page repository.

To undo step 2, return to the noted version in Cloudflare. To undo step 4, unarchive.

**C. Promote** Emotiona to production whenever you choose, as today. The move needs no promotion, and older dev builds stay available for 90 days.

## Slices

Slices 1 and 2 can run together once those three Studio slices merge. Both edit the CI files, so Slice 1 merges first. Slice 3 follows both and waits for the owner's rename. The move, Slice 4, runs alone: merge nothing else while its pull request is open. Slice 5 comes next. Then Slices 6 and 8 can run together, and Slice 7 follows Slice 6.

Nothing starts early. Slices 1 and 2 change the CI files that every open pull request runs, and a baseline taken before the Studio slices merge would be out of date.

The first milestone is complete when Slice 7 merges.

### Slice 1: Baseline and input guard

- **Status:** merged in #604
- **Merge:** on green
- **Depends on:** studio-desktop-ux/12, studio-desktop-ux/24, studio-desktop-ux/26
- **Touches:** `docs/plans/evidence/slotbench-monorepo/**`, `scripts/ci/**`, `.github/workflows/ci.yml`

The baseline records the built Studio files, the version list, dev's signed-out routes, both live releases, dev's promotion lookup and recent CI times. A guard in the quick checks now fails when a cache or check watches a path that no longer exists.

The guard reads:

- `nx.json` and every `project.json` input, including named input references and files named by runtime inputs;
- every `hashFiles` argument under `.github`;
- the folders `changes.sh` routes on;
- the folders and root files `apps/studio/e2e/bin-cache.ts` reads for the browser binary cache.

Rules:

- A folder move updates the inputs, `hashFiles` arguments, `changes.sh` and `bin-cache.ts` together; the guard fails otherwise.
- The guard fails on an input it cannot read. If `changes.sh` or `bin-cache.ts` changes shape, update `watched-paths.mjs` with it.
- Compare a later record with `baseline.json` using `node scripts/ci/baseline.mjs --commit <sha> --out <file>`, built on the same platform.

Exemptions: a project's own exclusions (`!{projectRoot}/dist/**/*` and the like) name ignored build outputs, so they need no match. `docs/plans/mockups` is empty between uses.

### Slice 2: Version rule, switched off

- **Status:** merged in #603
- **Merge:** after testing
- **Depends on:** studio-desktop-ux/12, studio-desktop-ux/24, studio-desktop-ux/26
- **Risk:** shared protocol
- **Touches:** `scripts/release/**`, `scripts/ci/**`, `deploy/ci/README.md`, `.github/workflows/ci.yml`

CI can apply the version rule, and the rule is off. `scripts/release/rule.ts` judges each commit from Git alone, and the history generator, `changes.sh` and `check` act on the answer. The independent release build proves that the files the rule leaves out do not ship, and the smoke test reads the changelog from a release folder laid out like the server's.

Rules:

- `apps/emotiona/release-rule.json` turns the rule on. The planned content is `scripts/release/fixtures/release-rule.json`. Add `apps/emotiona/runtime-packages.json` in the same commit, written by `runtime-packages.ts write`.
- A commit counts if the rule in its own tree or in its first parent's says so, or if only one of them has a rule.
- `version_state` from the `hygiene` job is `off`, `counted` or `uncounted`. Use it to decide on a release, and keep `check` recomputing it.
- Never edit existing lines in `fixtures/versions.txt`. Append new ones.
- After more than 100 runs without a deploy, `deploy.sh` finds no earlier activation. The live release then decides the order, and the server refuses an older release if that cannot be read.
- When the rule file exists, `reproducibility.sh` uses it, and `scripts/release/draft-rule.json` can go.

### Slice 3: Follow the new repository name

- **Status:** merged in #608
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 2
- **Risk:** shared protocol
- **Touches:** `.github/workflows/ci.yml`, `scripts/**`, `apps/studio/src/**`, `apps/studio/e2e/**`, `deploy/vps/README.md`, `README.md`, `.agents/skills/promote/**`, `docs/studio-design/roadmap.md`

Current references and checks now use the repository's new name, `octadecimal/slotbench`. The release history's version list is unchanged and the promotion lookup finds the same build.

Rules:

- Use `octadecimal/slotbench` for new links and checks. Never create a repository named `emotiona` again.

### Slice 4: Move Emotiona

- **Status:** merged in #610
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 2, Slice 3
- **Risk:** shared protocol, migration
- **Touches:** `apps/**`, `libs/**`, `crates/**`, `packages/**`, `docs/**`, `scripts/**`, `deploy/**/*.md`, `.github/workflows/ci.yml`, `.gitignore`, `project.json`, `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `Cargo.toml`, `Cargo.lock`, `README.md`, `AGENTS.md`, `.agents/skills/**`

Emotiona lives in `apps/emotiona`, `libs/emotiona` and `docs/emotiona`. Each Rust package is its own Nx project, and the version rule is on: only changes that can ship in Emotiona get a version, a release and a deploy.

Rules:

- A crate's `project.json` lists the crates it uses, and its inputs cover every file that its Rust code includes from outside. `cargo-projects.test.mjs` fails otherwise.
- Set features of a dependency that several crates share in the root `Cargo.toml`, so a crate alone behaves as in the server.
- A new crate also goes into the `hashFiles` lists in `ci.yml` and `crateFolders` in `bin-cache.ts`.
- After a dependency change, run `node scripts/release/runtime-packages.ts write`.
- Tag every project with its product. A product uses only its own and shared libraries.

### Slice 5: Bring in the landing page

- **Status:** merged in #616
- **Merge:** after testing
- **Depends on:** Slice 4
- **Risk:** data
- **Touches:** `apps/site/**`, `NOTICE.md`, `tsconfig.base.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `package.json`, `.github/workflows/ci.yml`, `scripts/ci/**`, `README.md`

The landing page's files come from commit `76de54ffeca1ba87a4bf02ef9e4ee4c2aa36e638` of the private landing page repository, without its history. Of its 82 files, 70 are copied unchanged, 10 are edited, and its own CI workflow and `package-lock.json` are left out. The site uses pnpm and Nx (`site`, tagged `product:site`) and keeps its own Vite, Playwright and typescript-eslint. A new `site` CI job runs its lint, types, API tests, build and signup journey, and `check` requires it on every change except documents. No job deploys the site.

Rules:

- `apps/site/test/settings.test.ts` pins the Worker name, domain, database and migrations. Add a new migration instead of editing one.
- The `vite@…>esbuild` override in `pnpm-workspace.yaml` names Studio's Vite version. Change both together. `scripts/ci/site-packages.test.mjs` fails if Studio or the consumer SDK picks up the site's Vite or esbuild.
- `corepack pnpm check` covers both products, `check:emotiona` and `check:site` one each. `check:emotiona` selects projects by their `product:emotiona` tag.
- Commands that read signups, abuse-limit notes and account settings stay out of this repository.

### Slice 6: Run only what a change affects

- **Status:** merged in #628
- **Merge:** after testing
- **Depends on:** Slice 5
- **Risk:** shared protocol
- **Touches:** `.github/workflows/ci.yml`, `scripts/ci/**`, `deploy/ci/**`, `nx.json`, `package.json`, `apps/**/project.json`, `libs/**/project.json`

The `hygiene` job works out once which jobs a change needs, asks Nx which projects it affects, and passes that route to every job. Re-running failed jobs keeps it. `check` passes only if the route is valid, every job it names succeeded and every other job was skipped. The run summary shows the route. The graph checks, product boundary test included, now run on every change beyond documents. The Cargo cache also notices settings in the crates' own folders.

Rules:

- `scripts/ci/route-table.mjs` holds the document paths, the paths that no project covers, and the job for each product tag. `deploy.sh` keeps its own copy of the document paths, and its tests compare the two.
- No project lists `pnpm-lock.yaml` as an input. Nx reads the lockfile itself and finds the projects whose packages changed.
- A project with a new product tag, `product:shared`, no tag or two tags is checked by the `other_projects` job whenever Nx says it is affected.
- To give a product its own job, tag its projects `product:<name>`, copy `other_projects` in `ci.yml` under the new name, add it to the `needs` of `check`, and add the tag and the job to `productJobs` and `jobPurposes` in `route-table.mjs`. `check.test.mjs` fails when these disagree.
- A push that counts runs all of Emotiona's jobs, whatever Nx says. Any error, unknown path or missing base runs everything.

### Slice 7: Strict types for the site

- **Status:** merged in #640
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `apps/site/**`

The landing page now meets the workspace's strict type rules, with type-aware lint that rejects `any` and unsafe assertions in its TypeScript. Nothing visible or stored changes.

Rules:

- A new TypeScript file in `apps/site` must be covered by `tsconfig.json` or `tsconfig.node.json`, or lint fails.
- A site target that needs the generated Cloudflare types declares `"dependsOn": ["types"]`.
- `site/main.js` stays on the lint rules without type information.

### Slice 8: Contributor instructions and README

- **Status:** merged in #625
- **Merge:** on green
- **Depends on:** Slice 5
- **Touches:** `AGENTS.md`, `CLAUDE.md`, `README.md`, `apps/emotiona/**/*.md`, `libs/emotiona/**/*.md`, `docs/plans.md`

Contributor instructions are split by product and the README introduces Slotbench.

Rules:

- A rule every product shares goes in the root `AGENTS.md`; a product's own rule goes in that product's file, and not in both.
- A new product folder gets an `AGENTS.md`, a `CLAUDE.md` that only imports it, and a row in the root repository map.

## Considered and set aside

- **Simpler options the owner declined:** moving before the rename (Decision 13), one Nx project for all of Rust (Decision 14), and a changelog that skips only other products (Decision 12).
- **Separate the release commit from the newest changelog entry.** Open Studio tabs read the changelog strictly, so a new field would stop their update prompt.
- **Start the version rule at a fixed commit.** The move cannot contain its own SHA.
- **Decide versions with Nx or by reading the lockfile.** Nx's answer changes with its settings and version. The lockfile holds two documents, and one product's packages can change another's build tools in it. A committed list of runtime packages needs only Git.
- **Move product documents later.** Rust tests and plans link to them by relative path, so the same files would change twice.

## Risks

- **A file outside the rule reaches the app.** It would ship unlisted with the next version. The release build with the excluded files deleted catches most cases, and the plan that adds a shared library must extend the rule to it.
- **A deploy script change first runs for real at the next app change**, not at its own merge. Its tests and the release rehearsal still run in its pull request.
- **Builds expire.** Dev builds can be promoted for 90 days. If Emotiona goes that long without an app change, promotion waits for the next one.
- **The move hides a real change.** The three commits, the matching build and the baseline record show it.
- **The first runs after the move recompile Rust** and may take 15 minutes. They do not count toward the limits.
