# CI performance

**Status:** complete
**Area:** Shared
**Affects:** Emotiona

This plan covers task caching, browser test sharding, and skipping CI work that a change can't affect. Slices 1–4 and 6–8 merged. The replay for Slice 5 fell short of its threshold, so CI keeps running the full browser suite.

[Planning index](../plans.md) · [Frontend and Rust build isolation](frontend-rust-isolation.md) · [CI and test reliability](ci-reliability.md) · [Retire Studio 0.x](retire-studio-0x.md)

**Goal** Reuse verified task results across CI runs and run independent browser journeys in parallel while preserving the required `check` and the docs-only fast path.

## Why

Emotiona runs Cargo checks through Nx and Studio browser journeys through Playwright. In [the main run for 93a9d25](https://github.com/octadecimal/emotiona/actions/runs/49526165535), the workspace step took 3 minutes 22 seconds and the Studio browser step took 5 minutes 42 seconds, including setup.

## Decisions

1. Adopt remote caching and browser sharding for Emotiona (user, December 14, 2026).
2. Benchmark sharding against the 25 Studio spec files at `93a9d25` and include newer journeys in the implementation. The desktop and narrow-phone projects use isolated test data. Measure end-to-end elapsed time and total runner minutes, including setup and the final required check. Keep the unsharded path if no measured configuration reduces elapsed time.
3. Target a private cache endpoint at `https://emotiona:8443` on the existing tailnet, configurable for the host's certificate name. Use a dedicated cache-only runner identity and service account, separate from deployment credentials. Require verified GitHub OIDC claims for `octadecimal/emotiona`, `.github/workflows/ci.yml`, the cache audience and a push to protected `refs/heads/main`. Deny PR and fork access. Keep the cache disabled when unconfigured.
4. Use a separate cache directory and quota outside application data, backups and releases. Retain entries for up to seven days with a hard 1 GiB total cap including temporary writes. Refuse uploads safely when full. Allow no new paid services. Confirm disk headroom, tailnet access and TLS before enabling anything. Infrastructure changes and activation require separate approval. Verify the implementation against a disposable endpoint first.
5. Skip the full Rust checks on `main` when Rust matches a live release that passed CI. This replaces that part of Decision 2 in [Frontend and Rust build isolation](frontend-rust-isolation.md) (user, Dec 19, 2026).
6. Benchmark six browser shards before choosing specs by area. Merge Slices 4 and 6 on green (user, Dec 19, 2026).

## Slices

### Slice 1: Make deterministic checks cacheable

- **Status:** merged in #117
- **Merge:** on green

Nx now reuses successful Rust format, lint and typecheck results locally. An isolated regression test checks cache hits, forced runs, invalidation and failure reporting.

Rules:

- Include Rust sources, tests, manifests, lockfile, toolchain, platform and configuration in cache decisions. Include external fixtures for checks that compile the tests. Run Cargo again when overrides make reuse unsafe.
- Keep the mixed Rust test suite uncached because it exercises host networking, filesystem permissions and timing. Keep the build uncached until a clean workspace can restore its artifacts.

### Slice 2: Share Nx results across trusted CI runs

- **Status:** merged in #162
- **Depends on:** Slice 1
- **Merge:** on green

CI can reuse successful Nx results across protected main pushes when the private cache is configured. The disposable endpoint tests verify cache hits across workspaces, fallback on rejected access and invalid entries, and capacity under concurrent uploads. Live activation requires separate approval.

Rules:

- Restrict cache access to the opted-in, protected-main workspace job using verified GitHub OIDC claims and a dedicated cache-only tailnet identity.
- Accept only immutable, successful outputless results. Retain entries for up to seven days and reserve space for pending uploads within the 1 GiB cap.
- Treat cache failures as misses or skipped uploads and preserve the task's exit status. Keep the remote cache off by default and keep release and deployment builds uncached.

### Slice 3: Shard browser journeys

- **Status:** merged in #160
- **Depends on:** solar-ridge/3
- **Merge:** on green

The two-shard workflow reached the required check in 13m 11s, down from 19m 54s for the comparable unsharded PR with the same Studio source. Gate jobs consumed 23m 53s of runner time, up from 19m 36s. These first-attempt measurements include setup and aggregation. [Unsharded run](https://github.com/octadecimal/emotiona/actions/runs/49667082279), [two-shard run](https://github.com/octadecimal/emotiona/actions/runs/49676740670).

Rules:

- Run Studio browser journeys once across two isolated shards. Keep failure traces separate for each shard and attempt.
- Require both shard jobs to succeed and cover the complete unsharded desktop and narrow-phone inventory exactly once. Reject empty shards and any skip outside the documented project exceptions.
- Keep the required check on the aggregator. Docs-only changes require successful hygiene and skip workspace and browser jobs. Forward the hygiene job's release-history artifact to the release job.

### Slice 4: Skip Rust checks on `main` when Rust is unchanged

- **Status:** merged in #472
- **Merge:** on green

A push to `main` skips the Rust checks when only paths that can't affect Rust differ from the live release and that release passed CI. `scripts/ci/changes.sh` makes the comparison and `scripts/ci/passing-run.mjs` confirms the passing run through the GitHub API. The [CI deploy README](../../deploy/ci/README.md#ordering-rules) describes the conditions.

Rules:

- Run everything whenever a skip can't be proven, including when the live release or the GitHub API can't be read. Never fail `hygiene` for it.
- Compare with a commit that passed, not with the previous push. Being live isn't proof: one push run on `main` must have passed both `check` and `release` in its latest attempt.
- Have `check` confirm the skip for itself, with the same deployment switch as `hygiene`. Reject every other false flag outside pull requests that isn't docs-only.
- Keep `deploy_checks` and the clean double build in `release` on every push to `main` that isn't docs-only.
- Add a path to the list in `classify_changes` only when no Rust source, test or build reads it.

### Slice 5: Run only the affected browser specs on pull requests

- **Status:** not kept
- **Depends on:** Slice 6, retire-studio-0x/13
- **Gates:** a replay of the first 20 pull requests that change `apps/studio/` and merge after the whole retire-studio-0x plan, including any that also change Rust, shows that half or more would run a subset

On Dec 20, 2026 we replayed the first 20 Studio changes on the first-parent history after `dedf424d`, through [#536](https://github.com/octadecimal/emotiona/pull/536). Only [#519](https://github.com/octadecimal/emotiona/pull/519) qualified for a subset. The gate required at least 10 of 20.

**Outcome** A pull request that changes only one area of Studio runs that area's browser specs and a core set. Every push to `main` that isn't docs-only still runs the full suite before deployment.

The projected benefit is small. These figures come from replaying the last 40 merged pull requests that changed Studio, with today's folders mapped to the new layout, an estimated spec table, and test durations from one CI run. Of the 40, 11 would have run a subset. Eight changed Rust or other shared inputs, and 21 changed shared Studio folders, configuration or browser-test helpers. Browser test time would fall by about 22% overall. For those 11, the median run would go from about 7m 0s to 5m 15s, where the workspace job becomes the slowest part. Averaged over the pull requests that changed no Rust, that is about 37 seconds each. The gate repeats the replay once the new layout is in use. It waits for the whole retirement plan because that plan's extractions each change one area and would skew the result. If it isn't met, mark this slice `not kept`.

The slice covers:

- **Table:** `apps/studio/e2e/areas.mjs` maps each spec to the areas it exercises. An area is a stage folder (layer 9 in the [folder layers](retire-studio-0x.md#folder-layers)), `tour/`, `accounts/`, `verifier/`, `showcase/` or `release-history/`. A spec that covers only shared folders, such as `studio-preferences`, has an empty list. A test fails if a spec is missing, an entry has no file, or an area isn't in `module-layers.mjs`.
- **Selection:** A change in an area selects every spec that lists it, plus the core set: `auth`, `studio-shell`, `studio-lines-journey` and `studio-full-workflow`. Every subset includes the core set. An edited spec runs too, even when nothing else changed. Adding, deleting or renaming a spec runs the full suite.
- **Full suite:** Anything else runs all specs: other layers, `studio/`, root modules, browser-test helpers and fixtures, the two tables, configuration, dependencies, the consumer package, Rust and unrecognized paths.
- **Shared files inside an area:** A file that another folder imports also runs all specs, unless `studio/` is the only importer. After the folder move, that includes `accounts/views.tsx` and `showcase/symbol-vectors.tsx`, whose glyphs appear in most stages. List these files in the table, and have a test compare the list with the import graph from retire-studio-0x/13.
- **On request:** A line reading `Browser tests: full` in the pull request's description runs all specs. CI already reruns when a description is edited, while a label would need a new trigger. Read the description through an environment variable, as the title check does, and match the whole line. Descriptions edited on GitHub use CRLF line endings, so allow a trailing carriage return.
- **Shards:** A subset uses two shards and the full suite keeps the count that Slice 6 settles on. Even four would leave some empty for a subset: with the core set alone, two get no tests. With two, Playwright puts the desktop tests in one and the phone tests in the other. `checkShardJobs` and `checkBrowser` take the expected count from the selection.
- **Guarantee:** The workspace job still lists the full inventory. The `check` job works out the selection again, requires it to match what the shards were given, and filters the inventory to it. For this it needs the test merge's parents, which its shallow checkout doesn't fetch today, plus the pull request's head commit and description. Every selected spec must have tests. Missing, extra, duplicate and undocumented skipped tests still fail.

Stages share one game, so an editor change can break Generate or Export. The core set catches some of these before merge, but others will reach `main`. The full run there blocks deployment and names the failing test. After the automatic rerun also fails, whoever merged the change reverts it or opens a fix that requests the full suite, and adds the missed area to that spec's row. Nothing else deploys until `main` passes. Document this in `deploy/ci/README.md`.

**Verify** `corepack pnpm check` and `node --test scripts/ci/changes.test.mjs scripts/ci/check.test.mjs`. Tests cover one area, two areas, an edited, new and deleted spec, each full-suite trigger, the request line with LF and CRLF endings, a rename between areas, and a push to `main`. They also prove that `check` rejects a selection that differs from its own, a missing selected test and an empty shard. Then open draft pull requests that change one stage and one shared folder, and confirm what runs. Compare elapsed and runner time with the previous five comparable pull requests.

### Slice 6: Benchmark six browser shards

- **Status:** merged in #487
- **Merge:** on green
- **Depends on:** Slice 4, retire-studio-0x/2

The browser suite runs in six shards instead of four. Over three runs of each on the same 300 tests, the median time to a finished `check` on a Studio-only pull request fell from 377 to 294 seconds. That time is computed from the measured jobs without their Rust work, because a pull request that changes CI files always runs the Rust checks.

| Median of three runs | Four shards | Six shards |
| --- | --- | --- |
| Finished `check`, Studio-only (computed) | 377 s | 294 s |
| Finished `check`, as measured with Rust checks | 1,007 s | 818 s |
| Slowest shard | 301 s | 214 s |
| Runner time of all shards | 1,037 s | 1,095 s |
| Tests that needed a retry, all three runs | 1 | 1 |

The Rust tests decide the measured `check` time and vary by minutes between runs, so its difference doesn't show a gain from sharding. Eleven Studio-only pull request runs with four shards on the same day took 348 to 404 seconds, with a median of 365. Runs with four shards: [1](https://github.com/octadecimal/emotiona/actions/runs/50545245863/attempts/1), [2](https://github.com/octadecimal/emotiona/actions/runs/50548592298/attempts/1), [3](https://github.com/octadecimal/emotiona/actions/runs/50548592298/attempts/2). Runs with six: [1](https://github.com/octadecimal/emotiona/actions/runs/50543704160/attempts/1), [2](https://github.com/octadecimal/emotiona/actions/runs/50546761809/attempts/1), [3](https://github.com/octadecimal/emotiona/actions/runs/50546761809/attempts/2).

The new layout runs one sweep test beside a heavy starter test, which exposed a wait that was too short. It now has 30 seconds.

Rules:

- Change the shard count in `browserShards` in `scripts/ci/check.mjs` and in the `browser` and `check` jobs of the workflow together. A test fails when the matrix, the job name, the `--shard` total or the manifest list differs from the constant.
- Don't add shards beyond six without measuring. The Studio-only workspace job finishes about 30 seconds before the slowest of six shards.

### Slice 7: Make the Prism Clusters browser journey reproducible

- **Status:** merged in #558
- **Merge:** on green

Pinned a deterministic 24-byte `seedPrefix` (`0x33` × 24) for the Prism Clusters 512-seed Preview journey in `apps/studio/e2e/studio-showcase-starters.spec.ts` so browser runs no longer depend on random `crypto.getRandomValues` prefixes, and added `apps/studio/e2e/preview-evidence.ts` to attach starter inputs, `seedPrefix`, job settings, shortfalls, and per-group bucket counts to every preview-generation assertion while keeping the six-seed requirement intact.

Rules:

- Pin the Prism Clusters Preview journey's `seedPrefix` and attach `formatPreviewGenerationEvidence` to preview-generation assertions so any shortfall reports the exact inputs and observed counts.

### Slice 8: Isolate the Evaluator 8 sweep fixture on retry

- **Status:** merged in #558
- **Merge:** on green

Gave the Evaluator 8 parameter-sweep journey in `apps/studio/e2e/studio-sweep.spec.ts` a unique per-attempt title (`Evaluator 8 sweep fixture <uuid-prefix>`) and opened that exact game, matching the 5-point sweep journey so retries never collide with a game left behind by an earlier attempt.

Rules:

- Generate a unique per-attempt game title in `studio-sweep.spec.ts` whenever a test creates and reopens a saved fixture.

## Considered and set aside

- **Nx libraries with `nx affected`:** They wouldn't shorten the browser tests. Every spec drives the whole application, and the application depends on every library, so any change would affect all of them. They become worthwhile for lint and unit tests under the conditions in [Retire Studio 0.x](retire-studio-0x.md#considered-and-set-aside).
- **Comparing with the newest successful `CI` run on `main`:** It wouldn't depend on the site being reachable. But a docs-only run also succeeds, without running the Rust checks, so each candidate's jobs would need checking too. The live release is the commit that deployment already trusts, and it's only a minute or so older than the newest passing check.
- **More than six browser shards:** The workspace job becomes the slowest part soon after six, so further shards would add setup time without finishing sooner.

## Risks

- **A wrong path list skips Rust checks that were needed:** The list names what is known not to affect Rust, so a new path runs everything. No Rust source reads files from the listed folders today.
- **The site or the GitHub API is unavailable:** Rust runs, as it does now. CI is slower but not less safe.
- **Browser failures reach `main` more often with Slice 5:** Deployment stops until they are fixed, which can delay unrelated merges.
