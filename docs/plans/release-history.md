# Release versions and Studio changelog

**Status:** complete
**Area:** Emotiona

All five slices have merged, covering release identity, history and Studio updates.

[Planning index](../plans.md) · [Hosting and deployment](hosting.md) · [Emotiona Studio](solar-ridge.md)

**Goal** Members can see which version they are running, inspect every merged PR and refresh safely when an update is ready. Contributors get automatic versioning without editing a shared counter or changelog.

## Why

Folkstead derives versions from first-parent Git history in CI. It stamps the web build, bundles its history for the account menu and polls a live JSON copy every three minutes. Its update can be dismissed with Escape. A squash gives it a single subject even when the original PR had many commits. Emotiona needs mandatory refresh, compact rows and the original subjects.

At `c86955d`, GitHub's 49 merged PRs to `main` matched all 49 first-parent changes after initialization, one per SHA. PRs #1 and #2 have no PR suffix. The order includes #9, #8, #7, #6, and ends with #50, #46, #49, #48. Running Folkstead's calculator with Emotiona's root gave `0.19.0`. These are reproducible checkpoints, never a cutoff for future builds.

Emotiona's [CI](../../.github/workflows/ci.yml) checks full history, skips expensive jobs on docs-only PRs, and packages an uncached build from a separate checkout. A successful archive can remain undeployed. Deployment is opt-in and skips superseded revisions. The VPS switches `current` before restarting and verifying the service. Studio currently holds games in memory, so a reload can lose work.

## Decisions

1. Start at `0.0.0`, backfill merged PRs and bump versions automatically in CI as in Folkstead. Open history from the running version. Confirmed 2026-12-14.
2. Show changes in a non-dismissible update dialog with a refresh button. During play, show a notice until safe exit or confirmed autosave recovery. Confirmed 2026-12-14.
3. Use the compact expandable rows in R2 for both dialogs. Keep one version per PR and retrieve the original commit subjects for multi-commit details, including squash merges. Confirmed 2026-12-14.
4. Keep a unique version for every merged PR. Require a refresh only when the running client or server changes. Documentation, CI and test changes that leave the shipped app unchanged must never interrupt a session. Confirmed 2026-12-14.

- Match merged PRs by integration SHA on the first-parent chain of `main`. Prefer squash merges. Require reviewed mappings for direct commits and rebased ranges, and fail closed on ambiguity. Read history newest first, with original non-merge subjects in PR order for display only. The first SHA identifies the build and packaging supplies the runtime digest. [#59](https://github.com/octadecimal/emotiona/pull/59)
- Bind generation and archive verification to the same event SHA and the check job's exact history artifact. Only main pushes publish production archives. Compute `runtimeDigest` from the shipped API and unstamped browser files, excluding private Vite metadata. Embed identical inert JSON in the signed-in index and private snapshot. Only a release build can poll for updates. [#73](https://github.com/octadecimal/emotiona/pull/73)
- Keep active and hidden work protected from a required refresh until safe exit or confirmed restoration of the exact revision, drafts, runs and selection. A replay export alone cannot establish recovery. Background update checks must stop on session expiry without redirecting the tab or extending the session. [#77](https://github.com/octadecimal/emotiona/pull/77)

## Slices

Slices 1, 3 and 4 can start together using fixtures. Slice 1 owns derivation and the shared fixture, Slice 2 owns CI, packaging and Vite stamping, Slice 3 owns serving and activation, Slice 4 owns the header and shared list, and Slice 5 connects the live update flow.

Use the same newest-first history in the bundled and live views. Each entry contains the full integration SHA, numeric dotted version, commit calendar date, summary, optional PR number and ordered original commit subjects. The first entry identifies the build. The snapshot also carries one `runtimeDigest` for the packaged build. Historical entries need no rebuilt binaries. Use plain text throughout. Derive links from validated identifiers and Emotiona's repository URL. Never ship commit bodies, emails or PR descriptions.

### Slice 1: Derive and audit release history

- **Status:** merged in #59
- **Merge:** on green

The [release history CLI](../../scripts/release/HISTORY.md) derives one version per integration from a full Git checkout and GitHub's merged PRs. Its [shared snapshot](../../scripts/release/fixtures/release-history.json) covers the root through #48 at 0.19.0.

Rules:

- Walk first parents from `df01c60` at 0.0.0 to the exact requested SHA. Breaking changes bump major even before 1.0, features bump minor and all other changes bump patch. Use the landed squash message or the strongest new non-merge commit in a merge.
- Match merged PRs to integration SHAs on `main`. Prefer squash merges. Stop for missing or ambiguous metadata and review exceptional direct commits or rebase ranges before publishing.
- Read `entries` newest first. The first SHA identifies the build. Original non-merge subjects stay in PR order for display only. Omit `pr` for commit links. Packaging supplies the snapshot's `runtimeDigest`.

### Slice 2: Generate previews and stamp release archives

- **Status:** merged in #73
- **Depends on:** Slice 1
- **Merge:** on green

CI predicts each PR's version, including docs-only changes, and regenerates history for every push to main. The [release scripts](../../scripts/release/README.md) compare independent builds and verify the stamped archive after extraction.

Rules:

- Generate from the full event SHA and pin the PR head for previews. Pass the check job's exact history artifact ID to the release job and verify its head before building. Only main pushes publish production archives.
- Hash a sorted manifest of relative paths and SHA-256 content hashes for the API executable and unstamped browser files. Exclude private Vite files and release metadata. Keep build paths, timestamps and revision IDs out of runtime bytes.
- Embed the same newest-first snapshot with `runtimeDigest` in the signed-in index's inert `emotiona-release-history` script and `web/.vite/release-history.json`. Leave the public sign-in page untouched. Only `data-build-kind="release"` enables update checks. Previews and unstamped development builds never poll.

### Slice 3: Serve only verified updates

- **Status:** merged in #62
- **Merge:** on green

Signed-in tabs can read the verified release history without extending their session. The [activation helper](../../deploy/vps/README.md#before-enabling-release-updates) publishes readiness after checking health and the signed-out page, including on repeat activation and rollback.

Rules:

- Fetch `GET /api/changelog` from the Studio origin. It returns the newest-first packaged snapshot, 401 for a missing or expired session, or 503 with `Retry-After` when unavailable. Polling never advances the idle timer.
- The head SHA in `web/.vite/release-history.json` must match `EMOTIONA_RELEASE`. The startup release directory, `current` and the exact `<sha>-<artifact id>` in `/opt/emotiona/ready-release` must agree. Never offer an update from public health alone.
- Install the updated helper before enabling updates. Under the activation lock, clear readiness before switching or rechecking and publish it atomically only after verification. Bypass proxy caching for the feed and preserve `Cache-Control: private, no-store` and `Vary: Cookie`.

### Slice 4: Browse compact release history

- **Status:** merged in #63
- **Merge:** on green

Members open Changelog from the version beside the account controls on Welcome or in the workspace. The dialog shows the running build’s history and lets members expand multi-commit releases independently.

Rules:

- Read `runningRelease` and `runningBuildKind` once from the signed-in document’s inert `emotiona-release-history` JSON script. Opening history must work without a network request after a server update.
- Mark the script with `data-build-kind="preview"` for a provisional version or `data-build-kind="release"` for a released version. Show Preview beside provisional versions and Development on unstamped builds.
- At 320px keep the logo, version and account controls together with Sign out at the top right. Keep the full brand name accessible.
- Pass newest-first entries to `ReleaseList` in `apps/studio/src/release-history/`. Group adjacent dates without reordering integrations. Keep GitHub links separate from the disclosures and derive them only from validated PR numbers or full commit SHAs.
- Keep the history dialog dismissible with Close or Escape and return focus to the version. The shared list leaves dismissal and refresh actions to its parent.

### Slice 5: Require refresh when work is safe

- **Status:** merged in #77
- **Depends on:** Slice 2, Slice 3, Slice 4
- **Merge:** on green

Studio checks for activated releases while members work. A changed runtime shows a notice during play and a required update on an idle Welcome screen. Members can review every intervening version before refreshing.

Rules:

- Only signed-in release builds check `/api/changelog`. Check at startup, on focus, visibility return, page restoration and reconnect, and every three visible minutes. Stop on session expiry without redirecting the tab or extending the session.
- Compare the activated version and runtime digest with the loaded document. Require strictly ordered, unique entries and the loaded SHA and version. Show only the newer entries. Withdraw the offer on a confirmed rollback or return to the loaded runtime.
- Keep active and hidden work protected until safe exit or confirmed restoration of the exact revision, drafts, runs and selection. A replay export alone cannot establish recovery. Wait for the entire guided sample, pending work and other dialogs to close.
- Keep **Refresh Emotiona** available below the shared list. Recheck safety and activation on click. Ask again if the target changed. Preserve the current URL and recovery data, remove the one-time marker on startup and verify the loaded stamp. Offer a retry on failure without reloading automatically.

## Delivery checks

For each future slice, run the pinned plan checker and the applicable workspace checks in the [contributor instructions](../../AGENTS.md). Include `corepack pnpm check`, focused Playwright journeys, release smoke and deployment shell tests as applicable. Verify the UI and API in an isolated demo before PR checks. Record the tested revision and current green head. Deployment, release tags and repository setting changes are outside this plan.
