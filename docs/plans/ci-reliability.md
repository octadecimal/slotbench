# CI and test reliability

**Status:** complete
**Area:** Shared
**Affects:** Emotiona

Proposed on Dec 18, 2026 to make Studio Vitest and Playwright E2E suites faster, more deterministic, and less coupled to high-churn UI copy without introducing a branch-update rebase cascade on `main`.

[Planning index](../plans.md) · [CI performance](ci-performance.md) · [Frontend and Rust build isolation](frontend-rust-isolation.md) · [Saved-game lifecycle management](saved-game-lifecycle.md)

**Goal** Studio unit tests and Playwright browser journeys run faster and deterministically on CI runners and local machines—without unnecessary `jsdom` startups, 5-second timeout flakes, lingering React `act(...)` leaks, Vite dev-server mid-test dependency reloads, autoplay timer races, duplicated CTA copy selectors, or repeat E2E generation/workflow flakes.

## Why

1. **Vitest spends ~45% of tracked time booting `jsdom` unnecessarily and flakes on 5s timeouts under load:**
   - In `apps/studio`, **63** test files are `.test.ts` and **57** are `.test.tsx`, yet `apps/studio/vitest.config.ts` sets `environment: "jsdom"` globally for all 120 files. An audit confirmed **55 of 63** `.test.ts` files (640 tests) pass in `node` without `jsdom` or DOM setup (only 8 `.test.ts` files touch `window`, `document`, `localStorage`, `sessionStorage`, or `AudioContext`). During a full `corepack pnpm check` run, Vitest reported `jsdom was created 120 times · 387.45s total, 45% of tracked time`.
   - With Vitest's default `5000ms` timeout, long multi-step `userEvent` integration tests under `reactStrictMode: true` spike past 5s and fail intermittently (e.g., `apps/studio/src/tour/Guide.test.tsx:88`, which runs ~25 sequential clicks/queries in a single `it`, timed out at `5021ms` during `corepack pnpm check` despite normally completing in `~2.3s`).
   - Five component suites (`release-update.test.tsx`, `paytable.test.tsx`, `live-mix-preview.test.tsx`, `production.test.tsx`, and `shell.test.tsx`) emit **118** `not wrapped in act(...)` / suspended-in-`act` warning lines when run with `--reporter=default --silent=false` (103 in `release-update.test.tsx`), indicating unawaited async updates or timers outliving tests.
2. **Playwright E2E has preventable dev-server reload risk, live autoplay timer races, and duplicated CTA copy selectors:**
   - `apps/studio/vite.config.ts` currently prebundles only `ajv/dist/2020` in `optimizeDeps.include`. Because 8 E2E specs (`studio-shell`, `landscape`, `payout-editor`, `paylines`, `reel-editor`, `symbol-editor`, `legacy-conversion`, `studio-migration`) load dev-only `/e2e/...` harnesses, `/src/.../index.html` fixtures, or dynamic `import("/src/....ts")` modules, Playwright must continue running against Vite's dev server; pre-declaring Studio's runtime dependencies in `optimizeDeps.include` prevents lazy mid-test dependency optimization reloads without breaking those 8 specs or shipping test fixtures in production builds.
   - `apps/studio/e2e/studio-tour.spec.ts:1041-1046` launches the hands-free Quick Tour and guards pausing with `if (await pauseAutoplay.isVisible()) { await pauseAutoplay.click(); }`. On `narrow-phone` (`reducedMotion: "reduce"` in `playwright.config.ts`), `controller.tsx:737-743` intentionally starts paused (`Resume tour autoplay`), while on `desktop` (`no-preference`) it starts active and races Step 1's live autoplay timer.
   - Copy/CTA label updates on high-churn surfaces (like PR #311 renaming Welcome's tour launcher to `Start live tour` minutes after PR #312 merged a new test querying `/Quick Tour\s+Guided · ~50s/u`) break unrelated behavior tests when every test duplicates the exact marketing string instead of calling a shared test helper.
3. **Observed Playwright CI flakes need targeted root-cause fixes:**
   - Recent CI runs surfaced two concrete browser failures:
     - Run `50268839530` (`browser (1/4)`): `apps/studio/e2e/studio-live-generation.spec.ts:744` (`[desktop] › runs >4,096 seeds with slim progress, per-bucket saturation, and downstream inspection`) waited on `.generation-m-tick` with no resolved element (rendered only when `milestoneTicks` is non-empty in `apps/studio/src/generation/discovery.tsx`).
     - Run `50264056792` (`browser (3/4)`): `apps/studio/e2e/studio-full-workflow.spec.ts:101` (`[narrow-phone] › fits, forks, resumes, sweeps and exports the original feature run`) failed after `15000ms` because the `Result <id>` button rendered by `RailSavedResults` (`apps/studio/src/generation/generate.tsx`) detached from the DOM during click and never resolved again.

## Decisions

1. **Keep `strict: false` on `main` and skip custom merge-queue workflow automation (Option B):** `octadecimal/emotiona` is owned by a personal GitHub user account, so GitHub's native Merge Queue is unavailable without an organization transfer; enabling `strict: true` would trigger cascading manual rebases across parallel open PRs; and a custom Actions merge-queue workflow adds token/re-trigger and runner-minute complexity. Focus this plan on test speed, determinism, selector decoupling, and flake burn-down (user, Dec 18, 2026).
2. **Do not touch `package.json`'s `scripts.upshot` pin:** A separate `upshot-release` thread manages bumping Upshot from `3.2.0` to `3.4.0+` (user, Dec 18, 2026).
3. **Use independent cross-provider review and `- **Merge:** on green` for the plan and every slice** (user, Dec 18, 2026).
4. **Default Studio `.test.ts` suites to Vitest's `node` project:** In `apps/studio/vitest.config.ts`, `src/**/*.test.ts` runs in `environment: "node"` without `jsdom` or `test-setup.ts`; add a `.test.ts` file to `jsdomTsTests` only when it touches DOM, Web Storage, or Web Audio globals (promoted from #362).
5. **Audit Vitest warnings with `--reporter=default --silent=false`:** Disable Vitest 5's agent-shell console suppression when checking Studio tests so React `act(...)` or suspension warnings cannot be hidden on passing suites (promoted from #362).
6. **Avoid `Promise.race` with Playwright `locator.click(...)` on auto-closing dialogs:** In helpers such as `closePhonePanelSheet` (`apps/studio/e2e/studio-panels.ts`), use a strictly awaited `ElementHandle` retry loop so an auto-closing phone sheet detaches and stops immediately without leaking a background click onto a later sheet (promoted from #372).
7. **Await `aria-pressed="true"` on `RailSavedResults` selections before unmounting:** In Playwright E2E specs, wait for the clicked `Result <id>` button to report `aria-pressed="true"` before closing the phone sheet or switching stages so `RailSavedResults` unmount cleanup cannot abort `verifyGenerationSelection` (promoted from #372).
8. **Keep `apps/studio/e2e/flaky.ts` pure and emit both CI flake log and summary:** Maintain zero I/O or side effects in `flaky.ts` with Node-project unit tests in `apps/studio/src/e2e-flaky.test.ts`, and emit both `flakyLogLine` (`FLAKY_TESTS=<N>: ...` via `console.warn`) and `flakySummary` (`### Flaky browser tests (N)`) from `apps/studio/e2e/run.ts` in CI (promoted from #372).

## Proposed design

### Parallel-work boundary

This plan coordinates cleanly with active `frontend-rust-isolation` and `saved-game-lifecycle` builds:

- **Zero edits** to `.github/workflows/ci.yml`, `scripts/ci/*`, `scripts/release/*`, `package.json`, `apps/studio/project.json`, `crates/`, `apps/studio/src/games/`, or `apps/studio/src/studio-preview/saved-history.*`.
- **Slice 1 and Slice 2 touch strictly disjoint files** and can start immediately in parallel:
  - Slice 1 owns `apps/studio/vitest.config.ts`, `apps/studio/src/test-setup.ts`, `apps/studio/src/tour/Guide.test.tsx`, and the 5 `act(...)` test files (`release-update.test.tsx`, `paytable.test.tsx`, `live-mix-preview.test.tsx`, `production.test.tsx`, `shell.test.tsx`).
  - Slice 2 owns `apps/studio/vite.config.ts` (`optimizeDeps.include` only), `apps/studio/src/tour-v1/test-helpers.ts`, `apps/studio/src/tour-v1/controller.test.tsx`, `apps/studio/e2e/tour-steps.ts`, `apps/studio/e2e/studio-tour.spec.ts`, and `apps/studio/e2e/studio-welcome.spec.ts`.
- **Slice 3 depends on `Slice 2`, `saved-game-lifecycle/2`, and `frontend-rust-isolation/2`:**
  - Waiting on `saved-game-lifecycle/2` eliminates any concurrent edit conflict if root-causing the `Result <id>` detachment flake (`Run 50264056792`) requires a fix in `apps/studio/src/generation/generate.tsx` alongside `apps/studio/src/generation/discovery.tsx`.
  - Waiting on `frontend-rust-isolation/2` allows Slice 3 to wire a pure `flakyLogLine(...)` helper from `apps/studio/e2e/flaky.ts` into `apps/studio/e2e/run.ts` cleanly without adding side effects to `flaky.ts` or colliding on `run.ts`.

## Slices

### Slice 1: Vitest environment split, timeout resilience, and async leak cleanup

- **Status:** merged in #362
- **Merge:** on green

Split Studio Vitest execution into `node` (60 DOM-free `.test.ts` suites) and `jsdom` (68 `.test.tsx` + DOM-touching `.test.ts` suites) projects with a 15s test timeout and a `vi.restoreAllMocks()`-resilient `window.scrollTo` stub. Split the sequential `Guide.test.tsx` mega-test into three focused `reactStrictMode: true` tests (all `< 2s`) and eliminated all 118 React `act(...)` / suspension warnings across the five noisy suites.

Rules:

- In `apps/studio/vitest.config.ts`, `src/**/*.test.ts` defaults to the `node` Vitest project without `jsdom` or `test-setup.ts`; add a `.test.ts` file to `jsdomTsTests` only when it touches DOM, Web Storage, or Web Audio globals.
- Return a Promise from `await act(...)` callbacks that dispatch DOM events so React Testing Library keeps `IS_REACT_ACT_ENVIRONMENT` active through React 19's async flush, and wrap `StudioShell` / `StudioPreviewHost` `rerender(...)` calls that shift focus away from a `userEvent`-edited input in `act(() => { flushSync(() => { rerender(...); }); })`.
- Audit Studio Vitest console warnings with `--reporter=default --silent=false` so Vitest 5's agent-shell suppression does not hide React `act(...)` or suspension warnings from passing tests.

### Slice 2: Deterministic Vite dev prebundling, race-free tour E2E, and shared CTA helpers

- **Status:** merged in #364
- **Merge:** on green

Pre-declared Studio's JS runtime dependencies (`ajv/dist/2020.js`, `react`, `react/jsx-runtime`, `react/jsx-dev-runtime`, `react-dom`, `react-dom/client`, `@hookstate/core`, `@radix-ui/react-alert-dialog`, `@radix-ui/react-dialog`, `@radix-ui/react-popover`, `@tanstack/react-router`, and `react-joyride`) in `apps/studio/vite.config.ts` `optimizeDeps.include` while omitting CSS-only `@fontsource-variable/inter`. Added shared Welcome and Help-popover tour-launcher helpers in `apps/studio/src/tour-v1/test-helpers.ts` and `apps/studio/e2e/tour-steps.ts`, adopted them across `apps/studio/src/tour-v1/controller.test.tsx` and `apps/studio/e2e/studio-tour.spec.ts` while retaining exact `Start live tour` / `Start tour here →` accessible-name assertions in one unit test and `apps/studio/e2e/studio-welcome.spec.ts` (under `reducedMotion: "reduce"` to avoid showcase auto-cycle races), and split Live Tour E2E into a `reducedMotion: "reduce"` 28-step walkthrough plus a zero-skip autoplay test covering desktop `no-preference` auto-advance/pause and `narrow-phone` default reduced-motion pause.

Rules:

- Keep `apps/studio/vite.config.ts` `optimizeDeps.include` aligned with Studio's exact JS runtime import specifiers (including `ajv/dist/2020.js` rather than `ajv/dist/2020`, and excluding CSS-only packages such as `@fontsource-variable/inter`) so Vite's E2E dev server bundles everything up front with zero warnings or mid-test reloads.
- Keep behavior tests in `apps/studio/src/tour-v1/controller.test.tsx` and `apps/studio/e2e/studio-tour.spec.ts` launching Welcome and Help-popover tours through `test-helpers.ts` / `tour-steps.ts` (`[data-tour="welcome-live-tour"]`, `[data-tour-stage]`, and `Help` -> `Live tour` helpers), while preserving exact Welcome CTA accessible-label coverage in one unit test (`controller.test.tsx`) and `apps/studio/e2e/studio-welcome.spec.ts` (with `reducedMotion: "reduce"` when asserting the initial `"game"` slide).
- Keep the 28-step Live Tour E2E walkthrough explicitly emulating `reducedMotion: "reduce"` and unconditionally asserting `Resume tour autoplay` (`aria-pressed="false"`), and keep the Live Tour autoplay test free of `test.skip(...)` by verifying desktop `no-preference` auto-advance/pause and `narrow-phone` default `reduce` paused state directly.

### Slice 3: Burn down repeat CI browser flakes and sharpen flake reporting

- **Status:** merged in #372
- **Merge:** on green
- **Depends on:** Slice 2, saved-game-lifecycle/2, and frontend-rust-isolation/2

Root-caused the `studio-full-workflow.spec.ts:101` (`narrow-phone`) flake to `closePhonePanelSheet` leaking an uncancelled `Promise.race` `Close panels` click onto the next opened sheet and replaced it with a strictly awaited `ElementHandle` click in `apps/studio/e2e/studio-panels.ts`. Added `apps/studio/src/generation/live-run.test.tsx` locking down terminal `/result` frame delivery for `studio-live-generation.spec.ts:744` (Run `50268839530`), fixed the 2x repeat `studio-features-preview.spec.ts:736` and matching `studio-lines-journey.spec.ts:274` `RailSavedResults` unmount-abort races found in the 20-run CI audit by awaiting `aria-pressed="true"`, and sharpened CI flake reporting with `flakySummary` counts (`### Flaky browser tests (N)`) and pure `flakyLogLine` (`FLAKY_TESTS=<N>: ...`) wired into `apps/studio/e2e/run.ts`.

Rules:

- Never `Promise.race` a Playwright `locator.click(...)` against `waitFor(...)` in `apps/studio/e2e/studio-panels.ts`; use a strictly awaited `ElementHandle` click so an auto-closing phone sheet detaches and stops immediately without ambushing a later dialog.
- Always await `aria-pressed="true"` on a `RailSavedResults` `Result <id>` button before closing the phone sheet or switching stages so `RailSavedResults` unmount cleanup cannot abort `verifyGenerationSelection`.
- Keep `apps/studio/e2e/flaky.ts` pure with Node-project unit tests in `apps/studio/src/e2e-flaky.test.ts`, and emit both `flakyLogLine` (`FLAKY_TESTS=<N>: ...`) and `flakySummary` (`### Flaky browser tests (N)`) from `apps/studio/e2e/run.ts` in CI.

## Considered and set aside

- **Enabling `required_status_checks.strict: true` on `main`:** Rejected (Decision 1) because every merge to `main` forces every other open PR to rebase and re-run full CI, creating a cascading slowdown when multiple slices are in flight.
- **GitHub native Merge Queue:** Unavailable on `octadecimal/emotiona` because GitHub restricts Merge Queue to organization-owned repositories, and transferring the repository to an organization would require updating OIDC trust policies, Tailscale cache claims, and external links (Decision 1).
- **Custom GitHub Actions merge-queue workflow:** Set aside for now (Decision 1) because `GITHUB_TOKEN` pushes do not trigger downstream `pull_request` workflows without a PAT/App, queued waits burn runner minutes, and a custom bot can contend with T3's `merge on green` flow.
- **Switching Playwright `webServer[1]` from `vite` dev server to `vite preview --outDir <staticDir>`:** Set aside after empirical verification showed 8 existing E2E specs (`studio-shell`, `landscape`, `payout-editor`, `paylines`, `reel-editor`, `symbol-editor`, `legacy-conversion`, `studio-migration`) load dev-only `/e2e/...` harnesses, `/src/.../index.html` fixtures, or dynamic `import("/src/....ts")` modules absent from production `staticDir` (42 of 60 tests failed on `vite preview`, 0 on `vite` dev server). Shipping those test fixtures in `vite.config.ts` build inputs would bloat/pollute production bundles, and running both `vite preview` and `vite` dev simultaneously would increase CI memory usage. Pre-declaring `optimizeDeps.include` in `vite.config.ts` eliminates mid-test dependency optimization reloads while keeping one server and all 8 fixture specs intact.
- **Switching Vitest from `jsdom` to `happy-dom`:** Set aside to avoid subtle DOM/Radix/Joyride compatibility regressions; moving the 55 DOM-free `.test.ts` files to `environment: "node"` captures nearly half the environment-creation savings with zero DOM-API risk.

## Risks

- **Missed DOM dependency when moving `.test.ts` files to `node` environment:** Mitigated in Slice 1 by verifying all 55 Node-environment `.test.ts` files (640 tests) pass without `jsdom` or `test-setup.ts`, keeping the 8 DOM-touching `.test.ts` files in the `jsdom` project, guarding `window` in `test-setup.ts`, and running `vitest run --reporter=default --silent=false`.
- **Silent suppression of `act(...)` warnings in agent shells:** Mitigated in Slice 1 by requiring `--reporter=default --silent=false` in Verify so Vitest 5's AI-agent reporter cannot hide `stderr` console warnings from passing tests.
- **Overlap with in-flight `frontend-rust-isolation` or `saved-game-lifecycle` slices:** Mitigated by keeping Slices 1 and 2 strictly disjoint from both plans and gating Slice 3 on `saved-game-lifecycle/2` (`src/generation/generate.tsx`) and `frontend-rust-isolation/2` (`apps/studio/e2e/run.ts`).
- **Playwright `vite.config.ts` `optimizeDeps.include` affecting production bundle determinism:** `optimizeDeps` applies strictly to Vite's dev server and is ignored by `vite build`, leaving `reproducibility.sh` and `sign-in.html` manifest closure untouched; verified by full CI `release` / `release_studio_preview` checks.
