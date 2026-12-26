# Playtest & /verify cascade drop animations

**Status:** complete
**Area:** Emotiona

All three slices merged on Dec 19, 2026 (#444, #449, and #454), following merged Plan PR #439 (`f2f20923761f91c770fda4aef81eabb3997cd646`). Follow-up slice 4 (#596) later settled `collect` and `remove` effects on their resulting grid. The plan delivered the shared `apps/studio/src/grid-motion/` engine, animated single spins and forward replay on offline `/verify`, and Studio Playtest's 3-beat cascades, clipped column drops, grid effects, and ascending cascade cues. The motion study `cascade-motion@1` was proposed from design review on Dec 18, 2026.

[Planning index](../plans.md) · [Studio Interactive Playtest](studio-playtest.md) · [Unified Global Sound & Studio Preferences](studio-preferences.md) · [Buy Bonus & Ante Bet (Alternate Wager Modes)](buy-bonus-ante-bet.md) · [TypeScript consumer SDK and offline drop-to-verify player](consumer-sdk-verify-player.md) · [Custom Symbol Artwork Upload & Visual Theme Kit](custom-symbol-artwork-theme-kit.md) · [Flexible grid dimensions UI](flexible-grid-dimensions.md)

**Goal** Give Emotiona Studio Playtest and the standalone offline `/verify` player real-game cascade drop physics (highlight → burst/clear → staggered gravity drop & top-edge/below-barrier refill), cohesive clipped full-column initial and free-spin drops, bespoke non-cascade grid-effect animations (`mystery`, `expand`, `collect`, `lock`/`carry-lock`/`hold`, `remove`, `refill`, `respin`), and subtle ascending-pitch Web Audio cascade cues—reconstructed 100% deterministically on the frontend from existing playback traces with zero Rust, contract, or `.tar` archive format changes.

## Why

1. **Cascades and initial drops currently feel synthetic rather than physical:**
   - [playtest.css](../../apps/emotiona/studio/src/playtest/playtest.css) animates initial and free-spin reveals with a 16px nudge (`@keyframes ptReelDrop { 0% { transform: translateY(-16px); } }`) and animates every `grid-transformed` cell with a generic scale pop (`ptPopIn`), while stamping a noisy `DROP` pill tag ([cabinet.tsx](../../apps/emotiona/studio/src/playtest/cabinet.tsx)) onto every changed cell.
   - Falling tiles have no vertical column clipping, no exact `fromRow -> toRow` gravity travel distance, no clear/burst beat before gravity engages, and no layering distinction between sticky/locked/inactive barriers and tiles refilling below them.
2. **Base-game wins before the first cascade are currently skipped in Studio Playtest:**
   - In [playtest-view.tsx](../../apps/emotiona/studio/src/playtest/playtest-view.tsx), Phase 1 drops `choreography.baseGrid` with empty `winCells` (290ms) and immediately jumps into `choreography.steps`. When a base spin wins and triggers a cascade, the player never sees which base-grid cells won or cleared before the post-cascade grid appears.
3. **Non-cascade grid effects lack distinct visual grammar and cascade chains lack audio momentum:**
   - `mystery`, `expand`, `collect`, `lock`, `carry-lock`, `hold`, `remove`, `refill`, and `respin` all reuse the same generic changed-cell state instead of communicating what happened on the grid.
   - [sound-engine.ts](../../apps/emotiona/studio/src/preferences/sound-engine.ts) and [audio.ts](../../apps/emotiona/studio/src/playtest/audio.ts) play a flat `playFeatureStepChime` on every step instead of clear/landing ticks and ascending-pitch chain chimes that escalate across multi-hit tumbles.
4. **The standalone offline `/verify` player renders static grids only:**
   - [grid-cabinet.tsx](../../apps/emotiona/studio/src/verifier/grid-cabinet.tsx) renders a flat row-major grid matrix (`.verifier-grid-matrix`) with no column tracks or drop animation, [offline-playtest.tsx](../../apps/emotiona/studio/src/verifier/offline-playtest.tsx) jumps straight to the settled frame on single spins with no speed control or Space-snap, and [round-replay.tsx](../../apps/emotiona/studio/src/verifier/round-replay.tsx) steps through frames statically without showing gravity drops or grid-effect motion during forward playback.
5. **Exact drop trajectories are already deterministically implied by existing traces:**
   - Both Evaluator 7 ([grid_effects.rs](../../libs/emotiona/contract/src/grid_effects.rs)) and Evaluator 8 ([engine.rs](../../libs/emotiona/contract/src/composed/engine.rs)) execute the exact same 10-line bottom-up per-column barrier compaction (`drop_symbols`). Reconstructing per-cell `fromRow -> toRow` offsets and refill entry distances on the frontend requires zero Rust, contract, or `.tar` archive schema changes.

## Decisions

1. **Full Playtest + Grid Effects + `/verify` Scope (user, Dec 18, 2026):** Upgrade cascade steps with real gravity drops, upgrade initial and free-spin reveal drops from the 16px nudge to clipped full-column drops, add bespoke animations for non-cascade grid effects (`mystery`, `expand`, `collect`, `lock`/`carry-lock`/`hold`, `remove`, `refill`, `respin`), and bring shared animated playback to `/verify` (`OfflinePlaytest` single spins with `1× / 2× / Instant` + Space snap while keeping `Auto 100 spins` instant; plus forward playback in `RoundReplay`).
2. **Classic 3-Beat Cascade Rhythm with Chain Acceleration (user, Dec 18, 2026):** At `1×`, each cascade plays three sequential beats: (1) highlight winning cells + paylines (~320ms, fixing the Studio Playtest bug where base-grid wins before cascade 1 are skipped), (2) burst/clear winning non-barrier cells (~180ms) while survivors and barriers stay steady, and (3) staggered gravity drop & top-edge/below-barrier refill with subtle landing settle (~280ms base, scaled slightly by drop distance). Chains 3+ tighten ~15–20% per step (`0.84^(chain - 2)`) down to a `0.56×` floor; `2×` halves timings; `Turbo` (Studio Playtest) / `Instant` (`/verify`), Space-snap, `Skip feature`, and reduced motion snap cleanly to settled.
3. **Clean Real-Game Visuals + Ascending Cascade Audio (user, Dec 18, 2026):** Remove the noisy `DROP` pill tag on cascading cells (keep `STICKY`, `HELD`, and coin-value badges, plus a subtle brief landing glint on newly refilled tiles), layer sticky/locked/inactive barriers above falling tiles (`z-index`) so sub-barrier refills emerge cleanly from behind their barrier, and add subtle Web Audio clear/land ticks + ascending-pitch cascade chain chimes and effect cues routed through Studio Preferences ([sound-engine.ts](../../apps/emotiona/studio/src/preferences/sound-engine.ts) and [audio.ts](../../apps/emotiona/studio/src/playtest/audio.ts)).
4. **Approved Visual & Motion Study `cascade-motion@1` (user, Dec 18, 2026):** The interactive study (`cascade-motion@1`, verified at 728px and 390px with 0 console errors) is the visual and motion specification for both cabinet surfaces, committed verbatim at [mockups/playtest-cascade-animations/2.html](mockups/playtest-cascade-animations/2.html) (Slice 2) and [mockups/playtest-cascade-animations/3.html](mockups/playtest-cascade-animations/3.html) (Slice 3).
5. **`/verify` Mockup Scope — Motion & Physics Only (user, Dec 19, 2026):** For Slice 3 (`/verify`), `mockups/playtest-cascade-animations/3.html` specifies the motion grammar, column-track clipping, gravity physics, timing curves, and beat indicator behavior only; `/verify` retains its existing `verifier.css` palette (`verifier-sym-0..7`), `HOLD`/`SPIN` badges, and `Spin (1.00×)` copy (these shell styling differences from `3.html` are pre-approved under `AGENTS.md`).
6. **Sequence Ahead of `custom-symbol-artwork-theme-kit/6` (user, Dec 19, 2026):** Keep `playtest-cascade-animations/2` and `/3` unblocked by proposed `custom-symbol-artwork-theme-kit/6`; coordinate `custom-symbol-artwork-theme-kit/6` against the updated `.pt-reel-track` / column-tracked `GridCabinet` DOM when it enters build.
7. **Cascade winners come from the preceding trace segment (promoted from Slice 2, #454):** Studio Playtest reads each cascade's winners and credited payout from the trace segment immediately before that cascade. It counts cascades separately for each spin, and keeps a settled-timing feature entry on its post-cascade trigger grid.
8. **Shared motion lives on cell containers inside clipped inner tracks (promoted from Slice 2, #454):** Every surface applies the shared `grid-motion` classes and timing to its cell containers, never to artwork. The outer reel column stays unclipped for halos, and the inner track clips. Each surface sets `--gm-gap` to its inner track's row gap, and held, locked, and inactive cells stay in the barrier layer above falling tiles.
9. **One cancellation path settles each draw once (promoted from Slice 2, #454):** Space, SNAP, Skip feature, Turbo, and reduced motion share one cancellation path that cancels pending beats and queued motion audio and commits the draw exactly once. Frame builders stay formatter-aware, so a display-preference change refreshes the frame without replaying playback. Cascade and effect audio route through the Playtest category in Studio Preferences. Direct Buy Bonus entry, including zero-reveal `carry-lock` rounds, and settled-trigger feature banners stay tied to their recorded grids.

## Architecture and shared contracts

- **Zero-Studio-Dependency Shared Motion Core (`apps/studio/src/grid-motion/`):**
  - **Mechanically enforced `/verify` isolation boundary:** `apps/studio/src/grid-motion/` MUST import ZERO private Studio modules (`playtest/`, `preferences/`, `studio-preview/`, `round-contract/`, etc.), ZERO `verifier/` modules, and ZERO Studio-only runtime packages (`@tanstack/react-router`, `@hookstate/core`, `react-joyride`, `ajv`), and emit zero dynamic imports. In Slice 1, harden BOTH guards so this invariant is mechanically enforced before Slices 2 or 3 start:
    - Add `"preferences"` to `STUDIO_PRIVATE_DIRS` in [eslint.config.mjs](../../apps/emotiona/studio/eslint.config.mjs) and add a `no-restricted-imports` override covering `src/grid-motion/**/*.{ts,tsx}` (blocking `VERIFIER_BLOCKED_STUDIO_PATTERNS` plus `./verifier*` / `../verifier*` / `**/verifier/**`).
    - Add `preferences` to `STUDIO_PRIVATE_SOURCE_PATTERN` in [verify-build.test.ts](../../apps/emotiona/studio/src/verifier/verify-build.test.ts) so `.vite/manifest.json` import-closure tests fail if `verify.html` ever pulls in `apps/studio/src/preferences/*`.
  - **Core types (`apps/studio/src/grid-motion/types.ts`):**
    - `MotionGrid = readonly (readonly (string | null)[])[]`, `CellKey = string` (`"${col},${row}"`), `MotionSpeed = number` (`0` or non-finite/non-positive = instant/snap; any finite positive multiplier `> 0`, covering Playtest/OfflinePlaytest `1 | 2` and RoundReplay `0.5 | 1 | 2 | 4`, scales durations by `1 / speed`).
    - `CellMotionKind = "stay" | "barrier" | "fall" | "refill" | "clear" | "mystery" | "expand" | "collect" | "lock"`.
    - `CellMotion`: `{ readonly kind: CellMotionKind; readonly dropRows: number; readonly startOpacity: number; readonly durationMs: number; readonly delayMs: number; readonly glint?: boolean }`.
    - `GridMotionPlan`: `{ readonly operation: string; readonly cells: ReadonlyMap<CellKey, CellMotion>; readonly clearedKeys: ReadonlySet<CellKey>; readonly fellColumnCount: number; readonly exactMatch: boolean }` (`exactMatch: false` signals that the safe fallback path was taken).
    - `CascadeTiming`: `{ readonly chainIndex: number; readonly factor: number; readonly highlightMs: number; readonly clearMs: number; readonly dropBaseMs: number; readonly dropWaitMs: number; readonly staggerMs: number }`.
  - **Exact Rust `drop_symbols` Reconstruction & Safe Fallback (`apps/studio/src/grid-motion/reconstruct.ts`):**
    - `reconstructCascadeMotion({ before, after, clearedKeys, barrierKeys, inactiveKeys, dense, speed, chainIndex, maxDurationMs })`:
      1. Computes combined column barriers `barriers = barrierKeys ∪ inactiveKeys` (where `barrierKeys` comes from `heldCells` / `held` and `inactiveKeys` comes from staggered/masked `layout` active cells).
      2. Mirrors Rust `drop_symbols` ([engine.rs:304-316](../../libs/emotiona/contract/src/composed/engine.rs#L304-L316) and [grid_effects.rs:617-630](../../libs/emotiona/contract/src/grid_effects.rs#L617-L630)) per column: removes `clearedKeys \ barriers` from `before` (preserving any pre-existing `null` cells from prior `remove`/`collect` steps), compacts surviving non-null entries `{ sym, origRow }` bottom-up resetting `bottom = row` at every barrier, and verifies that every surviving slot matches `after[col][row]` and every barrier slot satisfies `before[col][row] === after[col][row]`.
      3. For each unblocked segment `[segStart, segEnd)` between barriers:
         - Survivors get `kind: dropRows > 0 ? "fall" : "stay"` with `dropRows = row - origRow`, `startOpacity: 1`.
         - Refilled slots above compacted survivors get `kind: "refill"`, `glint: true`: top segment (`segStart === 0`) uses `dropRows = emptyCount` and `startOpacity = 1` (coherent stack entering from above the clipped track edge); sub-barrier segments (`barrierAbove = segStart - 1`) use `dropRows = Math.max(1, row - barrierAbove)` and `startOpacity = 0.25` (emerging cleanly from behind the barrier cell).
      4. **Safe verification fallback:** If `clearedKeys` is empty or survivor symbols fail exact verification against `after` (for example on non-standard traces or unusual edits), attempt bottom-up per-segment subsequence matching between unblocked `before` and `after` to recover exact survivor shifts; if any cell still fails verification, emit `exactMatch: false` with changed cells as `refill` (`dropRows: 1`, `glint: true`) and unchanged cells as `stay` (`dropRows: 0`)—never throwing or corrupting the grid.
    - `reconstructInitialDropMotion({ reels, rows, barrierKeys, inactiveKeys, dense, speed, maxDurationMs })`: assigns unblocked cells `kind: "fall"`, `dropRows: rows`, `startOpacity: 1`, column-staggered by `staggerMs`, while carried feature barriers (`barrierKeys`) stay locked in place (`kind: "barrier"`, `dropRows: 0`)—critical for Hold & Spin / Free Spins sticky wilds that persist across sub-spins!
    - `reconstructGridEffectMotion({ operation, before, after, changedKeys, barrierKeys, inactiveKeys, lockedDiffKeys, dense, speed, maxDurationMs })`: covers every Rust `GridTransformed.operation`:
      - `"mystery"`: column-staggered `kind: "mystery"` (3D Y-axis flip, ~320ms) on `changedKeys`.
      - `"expand"`: row-staggered `kind: "expand"` (vertical sweep, ~280ms, `row * 55ms` delay scaled by speed) on `changedKeys`.
      - `"collect"`: coin-pulse `kind: "collect"` (~300ms, column-staggered) on collected cells (`changedKeys` where `before` held a symbol and `after` cleared to `null`, or non-empty `changedKeys`), allowing players to run a pulse beat on `before` before settling to `after`.
      - `"lock"` / `"carry-lock"` / `"hold"`: crisp lock-in `kind: "lock"` (~240ms) on `lockedDiffKeys` (or `changedKeys` / newly added `barrierKeys`, since atomic `lock` keeps `before === after` and empty `positions`).
      - `"remove"`: burst-clear `kind: "clear"` (~180ms) on removed cells (`changedKeys` where `before !== null && after === null`) so removed symbols pop out before settling to `after`.
      - `"refill"`: gravity refill `kind: "refill"` (`glint: true`) on newly filled cells (`before === null && after !== null`, or `changedKeys`), computing exact `dropRows` from the top edge (`row + 1`) or nearest barrier above (`row - barrierAbove`).
      - `"respin"`: column drop `kind: "refill"` (`glint: false`) on unblocked cells (with `dropRows` from segment top or barrier above) while held/locked barriers remain `kind: "barrier"` on top.
      - Unknown / `"forced-grid"`: safe subtle `kind: "refill"` (`dropRows: 1`, `glint: false`) on `changedKeys` only.
  - **Timing & Chain Acceleration (`apps/studio/src/grid-motion/timing.ts`):**
    - `cascadeChainFactor(chainIndex: number): number`: returns `1.0` for `chainIndex <= 2`, else `Math.max(0.56, Math.pow(0.84, chainIndex - 2))` (Decision 2).
    - `scaledMotionMs(baseMs, chainIndex, speed, maxDurationMs?)`: returns `0` when `!Number.isFinite(speed) || speed <= 0`, else `Math.round((baseMs * cascadeChainFactor(chainIndex)) / speed)` clamped to `maxDurationMs` when provided (and when clamping per-cell `delayMs + durationMs` inside `reconstruct*`, proportionally scales delay + duration so every cell completes within `maxDurationMs`).
    - `computeCascadeTiming(chainIndex, reels, dense, speed)`: at `speed <= 0`, returns all zeros; at positive `speed`, scales `highlightMs = 320 * factor`, `clearMs = 185 * factor`, `dropBaseMs = 230 * factor`, `staggerMs = (dense ? 22 : 32) * factor`, and `dropWaitMs = (330 + reels * 18) * factor` by `1 / speed`.
    - `cellDropDurationMs(dropRows, chainIndex, speed, maxDurationMs?)`: `scaledMotionMs(230 + Math.min(Math.max(1, dropRows), 5) * 24, chainIndex, speed, maxDurationMs)` matching `cascade-motion@1`.
    - `initialDropDurationMs(rows, speed, maxDurationMs?)` and `initialDropWaitMs(reels, rows, dense, speed)`: `scaledMotionMs(240 + rows * 18, 1, speed, maxDurationMs)` per cell and `scaledMotionMs(290 + reels * 24, 1, speed)` stage wait.
  - **Shared Keyframes & Cell-Container CSS (`apps/studio/src/grid-motion/grid-motion.css`):**
    - Defines shared keyframes (`gmCascadeClear`, `gmBurstRing`, `gmGravityDrop`, `gmLandGlint`, `gmMysteryFlip`, `gmExpandSweep`, `gmCoinPulse`, `gmLockSnap`) and utility classes (`.gm-anim-clear`, `.gm-anim-drop`, `.gm-anim-refill-glint`, `.gm-anim-mystery`, `.gm-anim-expand`, `.gm-anim-collect`, `.gm-anim-lock`) driven purely by CSS custom properties (`--gm-gap`, `--gm-drop-rows`, `--gm-drop-start-opacity`, `--gm-anim-dur`, `--gm-anim-delay`, `--gm-glint-color`, `--gm-burst-color`, `--gm-expand-color`, `--gm-collect-color`, `--gm-lock-color`).
    - Exact zero-measurement travel distance: `transform: translateY(calc(-1 * var(--gm-drop-rows, 1) * (100% + var(--gm-gap, 6px))))` with subtle `3.5px` settle bounce at `82%` (matching `cascade-motion@1`).
    - **Artwork-agnostic animation targeting:** Every animation class targets the cell container (`.pt-cell` / `.verifier-grid-cell`) and never assumes `<svg>` children inside `SymbolGlyph`, ensuring 100% compatibility with uploaded PNG/WebP/SVG `<img>` artwork in [Custom Symbol Artwork Upload & Visual Theme Kit](custom-symbol-artwork-theme-kit.md).
    - **Barrier z-index layering:** Unblocked tiles sit at `z-index: 1`, winning tiles at `z-index: 2`, clearing/coin tiles at `z-index: 3`, and sticky/feature-held/spin-held/inactive barriers at `z-index: 4` so falling tiles drop visually behind locked barriers.
    - **Preferences-aware reduced motion precedence:** Suppress `.gm-anim-*` animations under `:root[data-reduced-motion="true"]`, and scope the OS media query as `@media (prefers-reduced-motion: reduce) { :root:not([data-reduced-motion="false"]) .gm-anim-* { ... } }` (and apply the same `:root:not([data-reduced-motion="false"])` guard to the reduced-motion block in `playtest.css` in Slice 2). In Studio, `motion: "full"` (`data-reduced-motion="false"`) runs both JS beats and CSS animations even when OS reduced motion is enabled; `motion: "reduced"` (`data-reduced-motion="true"`) suppresses both; on `/verify` (no `data-reduced-motion` attribute on `:root`), OS `prefers-reduced-motion: reduce` suppresses both JS and CSS cleanly.
- **Studio Preferences Web Audio Extension (Slice 2 — `apps/studio/src/preferences/sound-engine.ts` + `apps/studio/src/playtest/audio.ts`):**
  - Add optional `readonly endFrequency?: number | undefined` on `SoundCueNote` in `sound-engine.ts` (when finite and `> 0`, schedules `oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration)`), keeping all existing cues 100% unchanged.
  - Add Playtest motion cue helpers under the `"playtest"` category (honoring Master Sound, Master Volume `volume ** 1.6`, Playtest category switch, and zero-oscillator short-circuiting):
    - `playPlaytestCascadeWinCue(chainIndex)`: ascending whole-tone ladder (`440 * 2^(min(chainIndex, 7) * 2 / 12)` triangle dyad).
    - `playPlaytestCascadeClearCue(chainIndex)`: ascending sine chirp (`520 + min(chainIndex, 6) * 55` sweeping `× 1.45`).
    - `playPlaytestLandTicksCue(columnCount, staggerMs)`: subtle column-staggered triangle landing ticks (`145 + col * 14` → `82` Hz, capped at 6 ticks).
    - `playPlaytestGridEffectCue(kind)`: distinct subtle cues for `mystery`, `expand`, `collect`, `lock`/`carry-lock`/`hold`, `remove`, `refill`, and `respin`.
  - Keep `/verify` silent (visual motion only, zero imports from `apps/studio/src/preferences/`) so public `/verify` stays strictly isolated from Studio `localStorage` preferences.
- **Outer Column vs. Inner Track DOM Contract (Slices 2 & 3):**
  - **Studio Playtest (`cabinet.tsx` / `playtest.css`):** Because `.pt-reel-col.is-near-miss::after` paints an outer anticipation halo at `inset: -3px`, `.pt-reel-col` stays unclipped (`position: relative; min-width: 0`) and wraps a new `.pt-reel-track` inner grid (`display: grid; grid-template-rows: repeat(var(--pt-rows, 3), minmax(0, 1fr)); gap: var(--pt-gap); overflow: hidden; border-radius: 8px`) with `--pt-gap: 6px` (normal), `4px` (`data-dense="true"`), and `2px` (`data-dense="true"` on `<= 520px` phones), synced cleanly to `--gm-gap: var(--pt-gap)`.
  - **Offline `/verify` (`grid-cabinet.tsx` / `verifier.css`):** Refactor `.verifier-grid-matrix` from flat row-major cells to column wrappers (`.verifier-grid-col` → `.verifier-grid-track` with `overflow: hidden` and `--gm-gap: 6px` / `4px` compact) while preserving every existing `data-pos="${reel},${row}"`, `data-active`, `title`, badge, and responsive style so all existing selectors remain valid.

## Slices

Slice 1 delivers the standalone, zero-overlap shared motion engine and CSS keyframes (`apps/studio/src/grid-motion/`) and can start immediately with no prerequisites. Once Slice 1 and their respective in-flight prerequisites merge, Slice 2 (Studio Playtest + Preferences audio cues) and Slice 3 (`/verify` `GridCabinet`, `OfflinePlaytest`, and `RoundReplay`) branch and execute in parallel across completely disjoint files.

### Slice 1: Shared Grid Motion Engine, Gravity Reconstruction & Keyframe Stylesheet

- **Status:** merged in #444
- **Merge:** after testing

Added the pure, zero-Studio-dependency `apps/studio/src/grid-motion/` module: `types.ts` (`MotionGrid`, `CellMotion`, `GridMotionPlan`, `CascadeTiming`, `cellKey`, `cellStyleVars`, `cellMotionClasses`), `timing.ts` (chain acceleration, speed scaling, and `maxDurationMs` clamping), `reconstruct.ts` (`reconstructCascadeMotion` mirroring Rust `drop_symbols` with subsequence recovery and a safe `exactMatch: false` fallback, `reconstructInitialDropMotion`, `reconstructGridEffectMotion`), and `grid-motion.css` (`gm*` keyframes from `cascade-motion@1`, `gm-layer-*` z-index hooks, preferences-aware reduced motion). Node Vitest suites pin hand-derived `drop_symbols` outcomes plus an independent oracle across every 1..8 × 1..8 grid. `eslint.config.mjs` and `verify-build.test.ts` now block `preferences/` from `/verify`, and private Studio modules, `verifier/`, Studio-only packages, and dynamic imports from `src/grid-motion/`.

Rules:

- Import grid motion only through `apps/studio/src/grid-motion/index.ts` and `grid-motion/grid-motion.css`. Keep the module free of private Studio, `verifier/`, Studio-only package, and dynamic imports; lint enforces this.
- Grids are column-major (`grid[col][row]`, row 0 at the top), and cell keys are `"${col},${row}"`, matching `data-pos`.
- Apply `cellMotionClasses` and `cellStyleVars` to the cell container (`.pt-cell` / `.verifier-grid-cell`), never to artwork. Set `--gm-gap` on each surface to its reel track's row gap.
- An instant speed (`0`, non-positive, or non-finite) gives zero durations and no animation classes, so cells render settled. Barriers always carry `gm-layer-barrier` (z-index 4).
- `initialDropWaitMs` waits until the last staggered column lands, never less than `290 + reels * 24` ms at `1x`.

### Slice 2: Studio Playtest 3-Beat Cascades, Column Drops, Grid Effects & Ascending Cascade Audio

- **Status:** merged in #454
- **Depends on:** Slice 1, studio-preferences/3, studio-preferences/4, buy-bonus-ante-bet/6
- **Merge:** on green

Studio Playtest highlights accepted wins before each cascade, clears the winning non-barrier cells, and uses the shared motion engine to drop survivors and refills. The cabinet clips full-column initial and free-spin drops inside its reel tracks, keeps held cells above moving tiles, and plays distinct effects and ascending cascade cues through Studio Preferences. The Playwright coverage drives Cascade Temple and Prism Clusters against the natural Playtest API on desktop and phone.

Rules:

- Use the immediately preceding trace segment for each cascade's winners and credited payout. Count cascades separately for each spin and keep settled-timing feature entry on its post-cascade trigger grid.
- Apply shared motion classes and timing to the reel cell containers. Keep the outer column unclipped for near-miss halos, match the shared motion gap to the inner track gap, and layer held, locked, and inactive barriers above falling tiles.
- Cancel pending beats and settle the draw once on Space, SNAP, Skip feature, Turbo, or reduced motion. Keep frame builders formatter-aware, and preserve direct Buy Bonus entry including zero-reveal carry-lock rounds.
- Schedule motion cues through the Playtest category in Studio Preferences and cancel queued motion audio when playback snaps.

### Slice 3: Offline /verify Cabinet Column Tracks, Animated Single Spins & Replay Playback

- **Status:** merged in #449
- **Depends on:** Slice 1, consumer-sdk-verify-player/4
- **Merge:** after testing

The standalone `/verify` player uses clipped column tracks and shared grid motion for single spins and forward replay. Offline Playtest adds playback speed and Space-to-snap while keeping pool sampling and archive verification offline. Replay keeps its existing transport cadence.

Rules:

- Keep the column wrapper unclipped and clip the track at its inner edge. Match `--gm-gap` to the track's row gap and apply shared motion classes to cell containers. Held, locked and inactive cells keep the barrier layer.
- Reserve each deterministic draw once and commit playtest metrics and history on settlement. Snap, Instant, hiding the tab and Auto 100 settle any active draw first. Reset and archive changes cancel pending playback.
- Animate replay only on a forward step. Scrubbing, restarting and stepping backward render settled frames. Clamp stagger and cell animation to the existing transport cadence.
- Keep `/verify` offline and silent, with the verifier palette, HOLD/SPIN badges and wager copy. Respect the operating system's reduced-motion setting.

### Slice 4: Settle Collect and Remove Effects on Their Post-Effect Grid

- **Status:** merged in #596
- **Depends on:** Slice 2
- **Merge:** after testing

Studio Playtest follows a `collect` or `remove` effect beat with a short, silent settle beat on the resulting grid, showing its emptied cells, wins and chips before the next step. It skips that beat when a cascade or refill comes next, since each shows that grid itself. Space, SNAP, Skip feature, Turbo and reduced motion still settle the draw once.

## Considered and set aside

- **Adding explicit per-cell drop-offset telemetry to `GridTransformed` in Rust (`crates/emotiona-contract`) and `.tar` archives:** Set aside because both Evaluator 7 and Evaluator 8 execute the exact same deterministic bottom-up `drop_symbols` barrier compaction. Reconstructing trajectories on the frontend requires zero contract or archive version changes, works retroactively on all existing retained runs and exported `v2`–`v8` archives, and carries a verified safe fallback.
- **Upgrading cascades only while keeping the 16px initial spin nudge:** Set aside per Decision 1 because mixing a 16px initial reveal with full-column cascade drops feels visually disjointed across base spins, free spins, grid effects, and `/verify`.
- **Overlapped 2-beat cascades or constant-cadence 3-beat cascades:** Set aside per Decision 2 because 3-beat cascades preserve cluster/payline readability on dense 6×5–8×8 grids while `0.84^(chain - 2)` acceleration (floored at `0.56×`) keeps long 5–8-hit chains crisp and exciting.
- **Keeping diagnostic `DROP` cell badges or shipping visuals without cascade audio:** Set aside per Decision 3 in favor of real-game visual polish (subtle refill landing glint + barrier layering) and subtle ascending Web Audio cascade cues governed by Studio Preferences.
- **Wiring Studio Preferences audio into public `/verify`:** Set aside because `/verify` is a strictly isolated public page (`apps/studio/eslint.config.mjs` and `verify-build.test.ts`) with zero dependency on Studio's authenticated modules or persisted `localStorage` preferences.

## Risks

- **Hidden divergence between frontend reconstruction and Rust `drop_symbols` on edge-case grids (staggered layouts, multi-barrier columns, pre-existing `null` cells from prior `remove`/`collect`):** Mitigated in Slice 1 by mirroring Rust's exact bottom-up barrier compaction line-for-line, verifying every compacted survivor symbol against `after[col][row]`, falling back to per-segment subsequence matching and then a guaranteed-safe `refill`/`stay` plan (`exactMatch: false`), and pinning comprehensive unit tests across `5×3`, `6×5`, `8×8`, staggered, multi-barrier, and pre-null grids.
- **Accidental leakage of private Studio modules (including `preferences/`) into public `/verify`:** Mitigated in Slice 1 by keeping `apps/studio/src/grid-motion/` 100% pure TypeScript + standalone CSS, adding `"preferences"` to `STUDIO_PRIVATE_DIRS` and a `no-restricted-imports` rule for `src/grid-motion/**` in `apps/studio/eslint.config.mjs`, adding `preferences` to `STUDIO_PRIVATE_SOURCE_PATTERN` in `verify-build.test.ts`, and re-verifying `.vite/manifest.json` import-closure isolation in Slice 3.
- **Reduced-motion precedence mismatch when Studio Preferences is set to `motion: "full"` under OS reduced motion:** Mitigated in Slices 1 and 2 by scoping `@media (prefers-reduced-motion: reduce)` with `:root:not([data-reduced-motion="false"])` in both `grid-motion.css` and `playtest.css` while suppressing animations unconditionally under `:root[data-reduced-motion="true"]`, keeping JS beat timers and CSS animations in lockstep across Studio and `/verify`.
- **Merge conflicts with active work in flight (`studio-preferences/3`, `studio-preferences/4`, `buy-bonus-ante-bet/6`, `consumer-sdk-verify-player/4`, `custom-symbol-artwork-theme-kit/6`):** Mitigated by isolating Slice 1 in `apps/studio/src/grid-motion/` (+ isolation guards in `eslint.config.mjs` and `verify-build.test.ts`, zero `Depends on`), declaring exact `Depends on` edges for Slice 2 (`Slice 1, studio-preferences/3, studio-preferences/4, buy-bonus-ante-bet/6`) and Slice 3 (`Slice 1, consumer-sdk-verify-player/4`), shipping ahead of proposed `custom-symbol-artwork-theme-kit/6` (Decision 6), and targeting cell containers rather than `<svg>` descendants so `custom-symbol-artwork-theme-kit` `<img>` artwork works without conflict.
- **Timer races, stale frames, or leaked Web Audio nodes on rapid Space-snap, `Skip feature`, `Auto-Spin`, or tab switches:** Mitigated by monotonic epoch/token cancellation in both `playtest-view.tsx` and `offline-playtest.tsx`, deterministic timer cleanup on unmount/reset/tab-switch, clamping all Web Audio `exponentialRampToValueAtTime` targets strictly `> 0`, and testing rapid snap/skip/auto/reduced-motion paths under fake timers in Vitest.
- **Breaking existing Playtest or `/verify` E2E selectors (`Turbo` button, `data-pos`, `data-dropping`, synchronous `OfflinePlaytest` multi-spin tests):** Mitigated by preserving Studio Playtest's `1× / 2× / Turbo` button labels, preserving `data-dropping` on `LiveMathCabinet` and `data-pos`/`data-active` on `GridCabinet`, updating `cabinet.test.tsx` (removing the obsolete `DROP` badge assertion) and `verifier.test.tsx` (`Instant` mode for synchronous multi-click assertions + dedicated `1×`/`2×` fake-timer animation tests), and running both `studio-playtest.spec.ts` and `consumer-verifier.spec.ts`.
