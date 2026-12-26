# Frontend and Rust build isolation

**Status:** complete
**Area:** Shared
**Affects:** Emotiona

Proposed on Dec 18, 2026. All five slices merged on Dec 18, 2026 (#330, #334, #327, #335, and #346).

[Planning index](../plans.md)

**Goal** Contributors and pull-request CI skip unchanged Rust builds, checks, and tests when only frontend (`apps/studio/`) or other non-Rust files change—locally across Windows GNU/MSVC and multiple worktrees as well as in CI—while preserving full verification when Rust, Cargo, or shared fixtures change and keeping `push` to `main` release builds 100% clean from source.

## Why

An audit of the last 28 non-docs merged pull requests showed that 19 (**67.9%**) changed only frontend or non-Rust files, with zero changes to Rust sources, Cargo manifests, lockfiles, or shared fixtures. Yet both local workflows and CI rebuild and re-test Rust unconditionally:

- **CI pull requests** (verified across four frontend-only runs: `50257882216`, `50257169270`, `50256102511`, `50246906651`) took **6m 43s–9m 37s** wall time and **29.4–33.8 runner-minutes**:
  - `workspace` ran **314–524s** (critical path in three of four PRs); Rust targets consumed **184–323s** (**67.0–68.6%** of `corepack pnpm check`, led by `rust-workspace:test` at **160–285s**) plus **9–13s** for Rust toolchain/cache setup.
  - `browser_api` ran **69–95s** (including **53–73s** compiling workspace crates in `--release` because `Swatinem/rust-cache` defaults to `cache-workspace-crates: false`, plus **9–16s** cache restore), blocking all four Playwright shards.
  - `release` spent **133–163s** running two clean uncached `cargo build --release -p emotiona-api` passes compared to **~1.8s** total for two `studio:build` passes.
  - `deploy_checks` consumed **150–193s** off the critical path even when `deploy/`, workflows, and CI change-detection scripts were untouched.
  - Combined Rust overhead on frontend-only PRs totaled **7.2–9.1 runner-minutes** per PR, plus **2.5–3.2 runner-minutes** for unchanged `deploy_checks`.
  - Remote Nx caching (`EMOTIONA_CACHE_*`) is unconfigured and intentionally restricted to protected `push` to `main` runs (`ci-performance/2`).
- **Local development** hits four separate sources of unnecessary work:
  - `scripts/ci/cargo-cache-input.mjs` unconditionally invokes `vswhere.exe` on `win32`, throwing `ENOENT` on Windows GNU (`x86_64-pc-windows-gnu`) hosts and falling back to `randomUUID()` on every invocation (causing 0% local Nx cache hits for Rust format/lint/typecheck).
  - `project.json` omits `docs/reel-strips/v3/*.json` from `cargoCompile`, even though `crates/emotiona-api` (`src/v3/search.rs`, `tests/drain.rs`, `tests/games.rs`, `tests/reels.rs`) and `crates/emotiona-core` (`src/reels/stream.rs`, `src/reels/tests.rs`) embed those fixtures via `include_str!`.
  - `apps/studio/project.json` defines no `cache: true`, `inputs`, `outputs`, or `implicitDependencies`, so Studio checks never hit local Nx cache and `nx affected` misses Studio when shared fixtures under `crates/emotiona-contract/tests/fixtures/` or `docs/` change.
  - `apps/studio/e2e/run.ts` always runs `cargo build --locked --release` unless `EMOTIONA_E2E_PREBUILT_API=true`. In fresh worktrees this incurs a **~2m 00s** cold release build (119.7s measured) and duplicates **~8.3–12.0 GB** `target/` trees across worktrees.

The workspace dependency graph is strictly asymmetric: `crates/` has zero references to `apps/studio/`, and non-test binary builds (`emotiona-api`, `inspect`) depend strictly on `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, and `crates/**` (every `docs/` `include_str!` sits inside `#[cfg(test)]` or `tests/`). Conversely, `apps/studio/` imports JSON and text fixtures from `crates/emotiona-contract/tests/fixtures/**` and `docs/{solar-ridge,symbol-model,reel-strips}/**/*.json`, so Rust or fixture changes must continue running Studio checks and browser E2E.

## Decisions

1. Fix local Nx caching for Rust on Windows GNU and MSVC (`scripts/ci/cargo-cache-input.mjs`), add the missing `docs/reel-strips/v3/*.json` input to `project.json`, enable Nx caching with complete inputs on `apps/studio/project.json`, add an automatic content-addressed prebuilt binary cache to `apps/studio/e2e/run.ts` (keyed on Rust inputs and toolchain, with opt-out), and add Studio/affected local check scripts in `package.json` while keeping `corepack pnpm check` full-workspace by default (user, Dec 18, 2026).
2. Extend `scripts/ci/changes.sh` to emit fail-closed change flags (`rust_changed`, `deploy_changed`, `release_changed`) from the verified merge-parent diff. On pull requests, skip unchanged `rust-workspace` checks in `workspace` and skip `deploy_checks` when deploy inputs are untouched. On `push` to `main`, keep full Rust checks, full `deploy_checks`, and full from-source `release` builds whenever `docs_only` is `false` as defense-in-depth (user, Dec 18, 2026). Only the full Rust checks on `main` are replaced, by [CI performance Slice 4](ci-performance.md#slice-4-skip-rust-checks-on-main-when-rust-is-unchanged) once it merges.
3. Cache compiled `target/release/emotiona-api` and `target/release/examples/inspect` in the CI `browser_api` job via `actions/cache` keyed on runner OS/arch and the hash of `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, and `crates/**`, falling back to `Swatinem/rust-cache` and `cargo build --locked --release` on cache miss. Keep `browser_api` strictly as a test/PR-preview binary, never used for `main` production releases (user, Dec 18, 2026).
4. On `pull_request` when Rust and release inputs are unchanged (`rust_changed == 'false'` and `release_changed == 'false'`), verify release packaging in Studio-only preview mode (Option A): reuse the current run's `browser_api` `emotiona-api` binary to run 2× clean `studio:build` reproducibility checks, `package.sh`, `stamp.ts verify`, and `smoke.sh`. On `push` to `main` and on Rust or release-input PRs, keep `release` 100% unchanged: clean from-source double build of both `emotiona-api` and Studio, full reproducibility check, smoke test, and upload/deploy on `main` (user, Dec 18, 2026).
5. Every slice in this plan uses `- **Merge:** on green` (user, Dec 18, 2026).
6. Live frontend-only draft probe PR verification for CI path-scoping slices (Slices 4 and 5) runs post-merge targeting `main` rather than pre-merge targeting an unmerged slice branch, keeping `scripts/release/history.ts` base-branch PR reconciliation strict (user, Dec 18, 2026; promoted from #335).

## Slices

Slices 1 and 3 are independent and can start immediately in parallel. Once Slice 1 merges, Slices 2 and 4 can run in parallel (Slice 2 imports Slice 1's shared Cargo override/toolchain helpers; Slice 4 gates Slice 1's `cargo-cache.test.mjs` CI step and calls `check:studio`). Slice 5 starts once Slices 3 and 4 merge. Shared-surface ownership and work in flight:

- `.github/workflows/ci.yml`: Slice 1 adds `cargo-cache.test.mjs` and `studio-cache.test.mjs` to `&workspace-steps`; Slice 3 owns `browser_api`; Slice 4 owns `hygiene`, `deploy_checks`, `&workspace-steps` Rust-scoping, and `check` after Slice 1 merges; Slice 5 owns `release`, `release_studio_preview`, and `check`'s release-path validation after Slices 3 and 4 merge. Open PR #316 (`hosting/10`) edits only the `deploy` job (`fetch-depth: 0`), which does not overlap any job in this plan.
- `scripts/ci/cargo-cache-input.mjs` and `scripts/ci/cargo-cache-input.d.ts`: owned by Slice 1 (self-contained single `.mjs` file so `remote-cache.test.mjs`'s single-file copy stays intact); consumed read-only by Slice 2.
- `apps/studio/project.json` and `README.md`: owned by Slice 1 first, then extended by Slice 2 after Slice 1 merges (zero concurrent conflict).
- `scripts/ci/check.mjs` and `scripts/ci/check.test.mjs`: owned by Slice 4 first (`checkJobs` flag validation), then extended by Slice 5 (`release` vs `release_studio_preview` mutual exclusivity and workflow-contract tests).

### Slice 1: Fix local Nx caching, fixture inputs, and scoped Studio checks

- **Status:** merged in #330
- **Merge:** on green

Fixed local Cargo Nx fingerprinting across Windows MSVC (`vswhere.exe`) and Windows GNU (`gcc`, `ar`, `ld`) with parameterized exports and TypeScript declarations in `scripts/ci/cargo-cache-input.{mjs,d.ts}`, added `docs/reel-strips/v3/*.json` to `rust-workspace` compile inputs, enabled outputless Nx caching and asymmetric `implicitDependencies` on `studio`, added `check:studio` and `check:affected` scripts, and wired both `cargo-cache.test.mjs` and `studio-cache.test.mjs` into CI `&workspace-steps`.

Rules:

- Keep `scripts/ci/cargo-cache-input.mjs` self-contained in a single file guarded by `if (import.meta.main)` with matching `scripts/ci/cargo-cache-input.d.ts` declarations; import its exported override, custom-config, and Windows GNU/MSVC native-tool helpers rather than duplicating them.
- Keep `apps/studio/project.json` caching only outputless Studio checks (`format`, `lint`, `typecheck`, `test` with `outputs: []`) and `studio:build`, `studio:dev`, `studio:e2e`, `rust-workspace:test`, and `rust-workspace:build` uncached (`cache: false`).
- Keep `studioFixtures` in `apps/studio/project.json` and `cargoCompile` in `project.json` updated whenever Studio or Rust reads additional files outside its project root, and keep `corepack pnpm check` full-workspace by default.

### Slice 2: Add content-addressed local E2E binary cache

- **Status:** merged in #334
- **Merge:** on green
- **Depends on:** Slice 1

Added `apps/studio/e2e/bin-cache.ts` (typed against `scripts/ci/cargo-cache-input.d.ts` via `apps/studio/e2e/cargo-cache-input.d.ts`) and wired it into `apps/studio/e2e/run.ts` so local `studio:e2e` runs reuse content-addressed `emotiona-api` and `inspect` release binaries across worktrees while failing closed on env overrides, target-dir vars, custom `.cargo/config*`, symlinks, mid-build source edits, and contended worktree locks. Added `scripts/ci/cargo-cache-input.{mjs,d.ts}` to `studioFixtures` in `apps/studio/project.json`, guarded `window.scrollTo` in `apps/studio/src/test-setup.ts` for Node-environment Vitest tests, added unit tests in `apps/studio/src/e2e-bin-cache.test.ts`, and documented the cache and opt-outs in `README.md`.

Rules:

- Keep `apps/studio/e2e/bin-cache.ts` importing override, custom-Cargo-config, and Windows GNU/MSVC native-tool helpers from `scripts/ci/cargo-cache-input.mjs` (never duplicate override lists), and keep `scripts/ci/cargo-cache-input.{mjs,d.ts}` listed in `apps/studio/project.json` `studioFixtures`.
- Keep `EMOTIONA_E2E_PREBUILT_API=true` (used by CI) unchanged and bypass the local binary cache whenever `EMOTIONA_E2E_BIN_CACHE=false`, `--no-bin-cache`, any build-affecting env override, `CARGO_TARGET_DIR`/`CARGO_BUILD_TARGET_DIR`/`CARGO_BUILD_BUILD_DIR`, custom `.cargo/config*`, or a symlink in Rust inputs is present.
- Keep local E2E cache verification, staging, atomic rename, and LRU pruning non-fatal on I/O or Windows file-lock errors, falling back to a local Cargo build rather than failing E2E.

### Slice 3: Cache compiled `browser_api` binaries in CI

- **Status:** merged in #327
- **Merge:** on green

Pinned `browser_api` in `.github/workflows/ci.yml` to `ubuntu-24.04` and added SHA-pinned `actions/cache/restore` and `actions/cache/save` steps keyed on `runner.arch` and `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, and `crates/**`. Exact cache hits skip `Swatinem/rust-cache`, Cargo compilation, and `actions/cache/save` while still verifying and uploading both binaries; cache misses build, verify, and save both binaries before `Swatinem/rust-cache` post-job cleanup runs.

Rules:

- Keep `browser_api` pinned to `ubuntu-24.04` and strictly separate from production `main` release builds.
- Use exact-key `actions/cache/restore` with no `restore-keys`, and run `actions/cache/save` immediately after binary verification so `Swatinem/rust-cache` post-job cleanup cannot remove `target/release/emotiona-api` or `target/release/examples/inspect` first.

### Slice 4: Scope PR workspace and deploy checks by changed paths

- **Status:** merged in #335
- **Merge:** on green
- **Depends on:** Slice 1

Extended `scripts/ci/changes.sh` to emit fail-closed `rust_changed`, `deploy_changed`, and `release_changed` outputs alongside `base_sha` and `docs_only`, gated Rust setup/cache/test steps, `corepack pnpm check:studio`, and `deploy_checks` in `.github/workflows/ci.yml`, and updated `scripts/ci/check.mjs` plus `changes.test.mjs` and `check.test.mjs` to enforce explicit flags and non-PR defense-in-depth.

Rules:

- Keep `is_docs_only_diff` and its `(exclude,glob)` lines in `scripts/ci/changes.sh` verbatim (with no extra `(exclude,glob)` strings) so `deploy/ci/test-deploy.sh`'s glob-parity check stays exact, and keep PR path classification allowlist-based (`apps/studio/**`, `deploy/**`, `scripts/release/**`, and docs-only paths) so any unrecognized path fails closed to `rust_changed=true` and `release_changed=true` (and `.github/workflows/**` or `scripts/ci/**` sets all three flags `true`).
- Require explicit `'true'`/`'false'` values for `rust_changed`, `deploy_changed`, and `release_changed` plus `event_name` in `scripts/ci/check.mjs` (`checkJobs`), failing any non-`pull_request` run with `docs_only == 'false'` that carries a `'false'` flag and enforcing `deploy_checks` against `deploy_changed`.
- Keep `studio-cache.test.mjs` ungated in `&workspace-steps`, run `corepack pnpm check:studio` only when `GITHUB_EVENT_NAME == 'pull_request'` and `RUST_CHANGED == 'false'`, and run full checks on all non-docs `push` to `main` runs.
- Live frontend-only draft probe PR verification for CI path-scoping slices (Slices 4 and 5) runs post-merge targeting `main` rather than pre-merge targeting an unmerged slice branch, keeping `scripts/release/history.ts` base-branch PR reconciliation strict (user, Dec 18, 2026).

### Slice 5: Reuse `browser_api` binary for Studio-only PR release verification

- **Status:** merged in #346
- **Merge:** on green
- **Depends on:** Slice 3 and Slice 4

Added explicit `--studio-only` modes to `scripts/release/build.sh` and `scripts/release/reproducibility.sh`, added a mutually exclusive `release_studio_preview` CI job in `.github/workflows/ci.yml` that reuses the current run's `browser_api` binary on Studio-only pull requests, and updated `scripts/ci/check.mjs`, `scripts/release/test-smoke.sh`, `scripts/ci/check.test.mjs`, and `scripts/release/README.md` to enforce and document the two release verification paths.

Rules:

- Keep `release` depending only on `hygiene` (never `browser_api`), running full clean from-source double builds (`build.sh .` and `reproducibility.sh .`) on all non-docs `push` to `main` runs and on pull requests where `rust_changed != 'false'` or `release_changed != 'false'`, and keep `deploy` depending strictly on `[check, release]`.
- Keep `release_studio_preview` gated strictly on `github.event_name == 'pull_request'` with `docs_only == 'false'`, `rust_changed == 'false'`, and `release_changed == 'false'`, running on `ubuntu-24.04` with `BUILD_KIND: preview`, numeric artifact-ID validation for both `history.json` and `browser_api`, `--studio-only` reproducibility verification, `package.sh`, `stamp.ts verify`, and `smoke.sh`, with no artifact upload and no outputs consumed by `deploy`.
- Keep `scripts/ci/check.mjs` (`checkJobs`) enforcing strict mutual exclusivity between `release` and `release_studio_preview` (both `'skipped'` on `docs_only == 'true'`; `release == 'skipped'` and `release_studio_preview == 'success'` only on Studio-only PRs; `release == 'success'` and `release_studio_preview == 'skipped'` on every other non-docs run).
- Keep `--studio-only` in `scripts/release/build.sh` and `scripts/release/reproducibility.sh` rejecting unknown or misplaced flags, validating an executable non-symlink `target/release/emotiona-api`, and running all four Tailwind non-runtime probes while leaving default full builds unchanged.

## Considered and set aside

- **Leaving `release` unchanged on frontend-only PRs (Option B):** Set aside because Option A retains 100% of Studio reproducibility, Tailwind non-runtime isolation, packaging, history stamping, and `smoke.sh` coverage on PRs while saving ~2.5 runner-minutes per frontend PR and keeping `push` to `main` 100% clean from source.
- **Skipping `release` on frontend-only PRs (Option C):** Set aside because it would defer `smoke.sh`, Tailwind isolation (`reproducibility.sh`), and `package.sh` verification until after merge to `main`.
- **Adding `browser_api` to `release.needs` directly:** Set aside because it would delay full from-source `release` builds on `push` to `main` and Rust PRs by ~70–95s and couple `main` release execution to `browser_api`; a mutually exclusive `release_studio_preview` job keeps `release` 100% unchanged on `main` and Rust/release PRs.
- **Skipping Rust checks or `deploy_checks` on `push` to `main`:** Set aside to preserve defense-in-depth on `main` before production release upload and VPS deployment.
- **Caching `rust-workspace:test` or `studio:build` in Nx:** Kept uncached to preserve `ci-performance/1` and `ci-performance/2` rules (Rust tests exercise host networking, filesystem permissions, and timing; builds emit artifacts and `studio:build` runs in <1s).
- **Reopening `docs/plans/ci-performance.md`:** That plan is `complete` and left untouched per repository plan-format rules.

## Risks

- **Path-classification omissions in `scripts/ci/changes.sh`:** Adding a new top-level directory or fixture path that affects Rust or release builds could silently skip checks if handled by a denylist. Mitigated by using a strict allowlist of known non-Rust paths (`apps/studio/**`, `deploy/**`, `scripts/release/**`, and docs-only globs) so any unrecognized path fails closed to `rust_changed=true` and `release_changed=true`, plus full defense-in-depth runs on `push` to `main`.
- **ABI drift between `browser_api` and `release_studio_preview`:** If `browser_api` stayed on `ubuntu-latest` while `release_studio_preview` stayed pinned to `ubuntu-24.04`, a future `ubuntu-latest` upgrade could produce a glibc mismatch when Option A reuses the binary. Mitigated by pinning `browser_api` to `ubuntu-24.04` in Slice 3 and embedding `ubuntu-24.04` in the cache key.
- **Post-job cleanup ordering in `browser_api`:** `Swatinem/rust-cache`'s post-step cleans `target/release` executables and runs before earlier steps' post-hooks. Mitigated by using explicit `actions/cache/restore` and `actions/cache/save` steps in Slice 3 so binaries are saved immediately after verification before any post-job cleanup runs.
- **Concurrent, mid-build-mutated, or custom-target local E2E cache entries:** Parallel worktrees, mid-build source edits, or custom/relative `CARGO_TARGET_DIR` settings could otherwise publish a mismatched binary or fail on Windows file locks. Mitigated in Slice 2 by reusing `cargo-cache-input.mjs`'s full override check, bypassing the cache when `CARGO_TARGET_DIR`/`CARGO_BUILD_TARGET_DIR`/`CARGO_BUILD_BUILD_DIR` is set, acquiring a per-worktree build lock, reading exact artifact paths from Cargo JSON messages, recomputing the key before publishing, staging via temp dir + atomic rename, verifying SHA-256 checksums before reuse, and treating Windows lock errors (`EBUSY`/`EPERM`/`EACCES`) non-fatally.
- **Interaction with `deploy/ci/test-deploy.sh` glob parity:** `test-deploy.sh` greps `(exclude,glob)` patterns directly out of `scripts/ci/changes.sh`. Mitigated by keeping `is_docs_only_diff` unchanged and classifying non-docs paths via `git diff --name-only --no-renames -z` without adding extra `(exclude,glob)` strings, and by setting `deploy_changed=true` whenever `scripts/ci/**` or `.github/workflows/**` change.
