# Showcase starters for Ways, Clusters, Cascades & Hold & Spin

**Status:** complete
**Area:** Emotiona

Authorized by the owner on Dec 18, 2026 for best-judgment design (no backwards-compatibility constraints), Gemini 4 Neon reviews (selected after Antigravity's third-party Claude quota limit), and merge on green across the plan and all slices. All three slices merged on Dec 18, 2026 (#367, #378, and #385).

[Planning index](../plans.md) · [Per-mode overrides and composable Free Spins × Grid Effects](composable-modes-and-effects.md) · [Feature showcase on Welcome and Sign-in](feature-showcase.md) · [Studio 1.x visual fidelity](studio-visual-fidelity.md)

**Goal** Ship four mathematically verified, fast-generating built-in Studio 1.x Showcase Starters covering **243 Ways + Wilds/Multipliers + Sticky Wild Free Spins**, **Cascade Free Spins with progressive cascade multiplier & richer Free Spins strips/paytable**, **Cluster Pays & Grid Effects (Mystery + Collect + Refill + Cascades)**, and **Hold & Spin (carried trigger coins, 3-spin reset, locked coins & full-grid bonus)**—showcasing the full `Evaluator 8` multi-mode and composable feature foundation end-to-end across Game, Targets, Optimize, Generate, Playtest, Analyze, and Export while keeping the Welcome screen desktop zero-scroll and phone-ready.

## Why

1. **Built-in starters lag behind `Evaluator 8`:** Today [production.ts](../../apps/emotiona/studio/src/studio/production.ts) exposes five starters (`orchard-quick` as the hero Quick Start plus four template cards: `orchard-lines`, `orchard-free-spins`, `pocket-lines`, `pocket-free-spins`), all 5×3 Lines or Lines + Free Spins. Visitors and designers opening Studio cannot immediately explore 243 Ways, Cluster Pays, Cascade Free Spins with progressive multipliers and per-mode overrides, Grid Effects (Mystery, Collect, Sticky Holds), or Hold & Spin without authoring a game from scratch.
2. **Real-game discoverability and fast iteration matter:** A showcase starter is only useful if its targets sum to an exact 96.00% RTP with reachable exact buckets (`remainder: 0`) that freeze cleanly under `NaturalSupport::Seeded`, fill and fit reliably under the `Preview` generation preset (`512` searched seeds / `retainedOutcomesFloor <= 512`), optimize cleanly in `lines-optimizer-v2`, play crisply in Interactive Playtest with bespoke vector symbol glyphs, and produce Verified export archives.
3. **Welcome zero-scroll and existing tests must stay intact:** [studio-welcome.spec.ts](../../apps/emotiona/studio/e2e/studio-welcome.spec.ts) enforces `scrollHeight <= 955` on a `1920×955` desktop viewport with the footer 100% in view, `>= 44px` touch targets and zero horizontal overflow on `320×640` phones, and 20+ E2E specs directly click the existing starter buttons on `/` by exact accessible name.

## Decisions

1. **Four flagship `Evaluator 8` showcase archetypes (Dec 18, 2026):** Ship four distinct, mathematically tuned 5×3 Showcase Starters, all resolving through `Evaluator 8` (`emotiona-composed-math`) with explicit exact targets (`remainder: 0`), exact `96.00%` planned RTP (`24/25`), zero unresolved target probability, and `retainedOutcomesFloor <= 512`:
   - **`solar-ways` ("Solar 243 Ways", button `"Start 243 Ways"`, badge `"243 Ways"`):** 5×3 collapsed 243-Ways (`kind: "ways"`, `overlap: true`, `within: "sum"`) with tiered symbol rules, Wild substitution (`sun`, `ownPay: false`, excluding the dedicated Free Spins scatter symbol), 2× substitution multiplier (`scope: "substitution"`), and Sticky-Wild Free Spins (`modeOverrides["free-spins"]` with richer cyclic strips and `gridEffects` using `repeat: "none"`, `limit: 0`, omitted `refill`, and `ActionKind::Hold` `scope: "feature"` on `sun`).
   - **`cascade-temple` ("Cascade Temple", button `"Start Cascade Free Spins"`, badge `"Cascades + FS"`):** 5×3 Lines with base-game tumble cascades (`repeat: "cascade"`, `limit: 4`, weighted `refill`), Free Spins triggered on `timing: "accumulated"` with a progressive cascade multiplier (`initial: 1`, `increment: 1`, `stepOn: "cascade"`, `resetPerSpin: false`), and per-mode `free-spins` overrides for both richer cyclic strips and a boosted paytable.
   - **`prism-clusters` ("Prism Clusters", button `"Start Cluster & Effects"`, badge `"Clusters"`):** 5×3 orthogonal Cluster Pays (`kind: "cluster"`, `adjacency: "orthogonal"`, `minimum: 4`) composed with `repeat: "cascade"` (`limit: 3`), ordered actions `Mystery` → `Collect` → `Refill` (Mystery Prism transforms into paying symbols, Coin Collect awards weighted coin values, Refill repopulates cleared cells cleanly for cluster synergy, with `mystery` excluded from `refill` weights).
   - **`vault-hold-spin` ("Vault Hold & Spin", button `"Start Hold & Spin"`, badge `"Hold & Spin"`):** 5×3 Lines base game with `holdSpin` (`FeatureBehavior::Reset`, `initialSpins: 3`, `carryTriggerHolds: true`, `fullGridBonus`) and per-mode `hold-spin` overrides for: (a) `paytable: { awards: [] }` (preventing stray line wins and dead multiplier genes during Hold & Spin), (b) independent coin/filler `reels` with explicit `[symbolId, 0]` entries for base-only symbols (all base symbols using `policy: "Auto"`, never `Bounded`; any dedicated `blank` filler symbol count-locked to `0` on base reels via `reelConstraints`, and `coin` free of base line awards), and (c) atomic `ActionKind::Lock` targeting the trigger Coin symbol (`repeat: "none"`, `limit: 0`, omitted `refill`, `scope: "feature"`).
2. **Welcome layout and non-breaking registration (Dec 18, 2026):** Keep all five existing `studioPreviewRegistry.sources` entries (`orchard-quick` as the hero Quick Start at `sources[0]`, plus the four existing template cards in `sources.slice(1)`) with their exact IDs and button labels so every existing E2E spec remains valid. Extend `StudioSource` with optional `badge` and `category` (`"classic" | "showcase"`) fields and render all eight template cards (`sources.slice(1)`) in a compact 4×2 desktop grid (2×4 tablet, 1×8 phone) with `aria-hidden="true"` mechanic pill badges and preserved `aria-label={source.label}`—tuning Welcome vertical spacing and hero height alongside template card sizing so both empty and populated Saved Games states keep `scrollHeight <= 955` at `1920×955` with the footer 100% in viewport and `>= 44px` phone touch targets.
3. **Parallel-work boundary with PAR Sheet Export (#7) (Dec 18, 2026):** Do not modify any files under `crates/emotiona-export/` or `apps/studio/src/export/`. Keep all changes strictly scoped to starter definitions, custom symbol vectors, starter registration/Welcome chooser UI, Feature Showcase copy, Rust contract fixture tests (`crates/emotiona-contract/tests/`), and Studio unit/E2E tests.
4. **Clean design, Gemini 4 Neon reviews, and merge on green (Dec 18, 2026):** No legacy compatibility shims; review the plan and every slice PR with Gemini 4 Neon (`gemini-4-neon` via `antigravity`, `thought_level: "high"`, confirmed by the owner after Antigravity's third-party Claude quota was exhausted); merge the plan and all slices on green.

## Slices

The slices form a three-step chain: Slice 1 builds and mathematically proves the four `Evaluator 8` starter fixtures and custom SVG symbol glyphs; Slice 2 wires them into Studio's registry, compact 4×2 Welcome grid, and Feature Showcase copy; Slice 3 verifies all four starters end-to-end in real browser workflows across every Studio stage.

### Slice 1: Flagship `Evaluator 8` showcase starter fixtures and contract/math verification

- **Status:** merged in #367
- **Merge:** on green

Added the four mathematically tuned `Evaluator 8` (`emotiona-composed-math`) Showcase Starters (`solarWays`, `cascadeTemple`, `prismClusters`, `vaultHoldSpin`) under `apps/studio/src/studio-preview/starters/` (re-exported via `apps/studio/src/studio-preview/showcase-starters.ts`) alongside 22 bespoke 48×48 SVG symbol vectors in `apps/studio/src/showcase/symbol-vectors.tsx` and golden authoring, full `fitGeneticSettings` optimizer wire, and deterministic mutated champion fixtures under `crates/emotiona-contract/tests/fixtures/`. Verified Rust ↔ TypeScript canonical `mathHash` parity (both baseline and mutated optimizer champions), `composed::fast_outcome_with_draws` vs. `play_resolved_round` bit-for-bit equality, balanced natural RTP/hit-rate calibration, `NaturalSupport::Seeded` feasibility freezing and 10/10 512-seed Preview pool completion across all four starters, signature-mechanic firing in natural rounds, and full `lines-optimizer-v2` (`GeneticSearch`) wire round-trip compatibility in `crates/emotiona-contract/tests/showcase_starters.rs` and `apps/studio/src/studio-preview/showcase-starters.test.ts`.

Rules:

- Keep all four showcase starters on exact targets (`remainder: 0`), exact `96.00%` planned RTP (`24/25`), `35.00%` planned hit rate, and `retainedOutcomesFloor <= 512`, keeping golden JSON fixtures and pinned Rust ↔ TypeScript `mathHash` constants synchronized whenever starter math changes.
- Preserve all six existing Orchard symbol vectors in `apps/studio/src/showcase/symbol-vectors.tsx` untouched and never add `"🦊"` (tested as the missing-vector fallback in `symbol-glyph.test.tsx`).
- Keep `vault-hold-spin` base symbols on `policy: "Auto"` with `blank` count-locked to `0` across all five base reels, zero base line awards on `coin`/`blank`, `paytable: { awards: [] }` in `modeOverrides["hold-spin"]`, explicit `[symbolId, 0]` entries for base-only symbols in Hold & Spin independent weights, and omitted `refill` on `repeat: "none"` Grid Effects.

### Slice 2: Welcome starter chooser UI, registry registration, and Feature Showcase refresh

- **Status:** merged in #378
- **Merge:** on green
- **Depends on:** Slice 1

Extended `StudioSource` in `apps/studio/src/studio-preview/registry.ts` with optional `badge` and `category` (`"classic" | "showcase"`) fields and registered all four Showcase Starters (`solar-ways`, `cascade-temple`, `prism-clusters`, `vault-hold-spin`) in `apps/studio/src/studio-preview/production.ts` alongside the five existing starters (`orchard-quick` at `sources[0]` plus the four classic templates with unchanged IDs, names, labels, and kinds). Updated the Welcome Templates UI in `apps/studio/src/studio-preview/host.tsx`, `apps/studio/src/studio-preview/shell.css`, and Welcome-scoped sizing in `apps/studio/src/showcase/feature-showcase.css` to render all eight templates in a compact 4×2 desktop / 2×4 tablet / 1×8 phone grid with `aria-hidden="true"` mechanic pill badges and preserved exact `aria-label={source.label}` buttons, keeping `scrollHeight <= 955` and the footer 100% in viewport at `1920×955` for both empty and populated Saved Games. Updated `SHOWCASE_SLIDES[0].description` in `apps/studio/src/showcase/feature-showcase.tsx` without em dashes or card clipping, and expanded `apps/studio/src/studio-preview/production.test.tsx` and `apps/studio/e2e/studio-welcome.spec.ts` to verify all eight templates, mechanic badges, showcase launches/modes, tablet/phone grids, and `1920×955` empty + populated zero-scroll compliance.

Rules:

- Preserve all five existing `studioPreviewRegistry.sources` entries (`orchard-quick` at `sources[0]`, followed by `orchard-lines`, `orchard-free-spins`, `pocket-lines`, `pocket-free-spins`) with exact IDs, names, labels, and kinds, and keep `aria-hidden="true"` on template card badges with `aria-label={source.label}` on every template button so exact-name selectors stay intact.
- Keep the Welcome screen zero-scroll (`scrollHeight <= 955` and `footer.studio-preview-start-footer` `ratio: 1`) on `1920×955` desktop in both empty and populated Saved Games states, while maintaining `>= 44px` phone touch targets, zero horizontal overflow, and zero Feature Showcase card clipping (`scrollHeight <= clientHeight`).
- Keep `SHOWCASE_SLIDES` free of em dashes (`\u2014`) and preserve `title: "Reels, paylines & features"` on Slide 0.

### Slice 3: End-to-end full-workflow verification across all four Showcase Starters

- **Status:** merged in #385
- **Merge:** on green
- **Depends on:** Slice 2

Added `apps/studio/e2e/studio-showcase-starters.spec.ts` to verify all four Showcase Starters (`Start 243 Ways`, `Start Cascade Free Spins`, `Start Cluster & Effects`, and `Start Hold & Spin`) end-to-end against the live Studio + Rust API server across both `desktop` and `narrow-phone` Playwright projects with zero skipped tests. The suite verifies Welcome launches, Win Rules (`ways` + Wild/2× multiplier and orthogonal `cluster`), per-mode Grid Effects (`cascade`, `mystery`, `collect`, `refill`, sticky `hold`, and `lock`), reactive `ModeSelector` overrides with undo/redo safety, exact `96%` Planned RTP / `35%` Hit share targets, unblocked `lines-optimizer-v2` gene controls with live `Quick` GA runs (Champion A, Holdout verified, apply + undo fit) on Cascade Temple and Vault Hold & Spin, real 512-seed `Preview` generation (`evaluatorVersion: 8`, `missingProbability: 0`, exact `96%` fitted RTP, zero shortfalls), Interactive Playtest spins with `Final Pool` and Spin Inspector traces, Analyze breakdowns, Verified Export readiness and Rust consumer archive verification, plus `390×844` phone zero-overflow and `>= 44px` touch target compliance—without touching `crates/emotiona-export/` or `apps/studio/src/export/`.

Rules:

- Keep `apps/studio/e2e/studio-showcase-starters.spec.ts` free of `test.skip(...)` across both `desktop` and `narrow-phone` Playwright projects so `scripts/ci/check.mjs` never fails with unexpected skips.
- Verify real 512-seed `Preview` generation reports (`missingProbability: 0`, `assignedRtp: 96`, zero shortfalls, full bucket coverage) and retained-round Verified Export archive parity via the actual `Retained round` ordinal rather than hardcoding ordinal `0`.

## Considered and set aside

- **Hidden category tabs on Welcome (`Classic` vs `Showcase`) by default:** Set aside because hiding the four new Showcase Starters behind a tab reduces discoverability, whereas defaulting away from Classics would break 20+ existing E2E specs. A compact 4×2 desktop grid keeps all eight templates one click away within the `955px` zero-scroll viewport.
- **Non-5×3 grid dimensions (e.g., 6×4 or 7×7) in Showcase Starters:** Set aside because Studio's `LinesDraft` authoring editor currently fixes `defaultDimensions = { reels: 5, rows: 3 }` (`decodeStrips` validates 5 reels). Adding variable-dimension Studio UI authoring is a separate future plan; all four showcase starters use 5×3 so every Game editor tab (Reels, Paylines, Win Rules, Features, Playtest) works natively with full editing and undo/redo.
- **Editing `crates/emotiona-export/` or `apps/studio/src/export/`:** Explicitly excluded to keep merges 100% conflict-free with the parallel Human-Readable PAR Sheet Export (#7) effort.

## Risks

- **Welcome vertical overflow at `1920×955` when signed in with Saved Games visible:** Mitigated in Slice 2 by tightening Welcome container spacing, hero height, and template card padding/typography (`clamp()` heights), keeping descriptions concise (1–2 lines), and asserting `scrollHeight <= 955` and footer visibility for both empty and populated Saved Games in `studio-welcome.spec.ts`.
- **Unreachable target buckets or `NaturalSupport::Seeded` freeze blocks under 512-seed Preview generation on high-variance multi-spin mechanics:** Mitigated in Slice 1 by authoring explicit exact targets (`remainder: 0`) calibrated against real Rust `Evaluator 8` runs and asserting full `feasibility::inspect_support` → `assess` → `Generation::scan(0..512)` → `fit()` in `crates/emotiona-contract/tests/showcase_starters.rs`.
- **Optimizer gene-space, Hold & Spin filler leakage, or overflow rejections on complex `v8` drafts:** Mitigated in Slice 1 by overriding `hold-spin` paytable to `{ awards: [] }`, locking any base-unused filler to count `0` via `reelConstraints`, using `policy: "Auto"` on base symbols, and asserting `fitGeneticSettings` → `GeneticSearch` round-trip parity across all four starters before Slice 2 exposes them in the UI.
