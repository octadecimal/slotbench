# Planning index

Read the plan for the work and its explicit dependencies. Follow the repository's [contributor instructions](../AGENTS.md) for plan validation and approvals. A new plan's name starts with its product, as in `emotiona-ai-chat`.

## Areas

- Animatica
- Emotiona
- Mechanaria
- Scenaria
- Shared

## Projects

- **Animatica:** `apps/animatica`
- **Emotiona:** `apps/emotiona`
- **Mechanaria:** `apps/mechanaria`
- **Scenaria:** `apps/scenaria`
- **Shared**

## Animatica

| Plan | Read when |
| --- | --- |
| [Animatica foundation](plans/animatica-foundation.md) | Changing the shared motion format and player, the shared connection to the image host, how Mechanaria plays clips, or finding what the animation trial proved and which decisions the owner made |
| [Animatica studio](plans/animatica-studio.md) | Building or changing Animatica's editor: its approved mockup and how to follow it, opening and saving a scene, making and adjusting clips, effects, sequences, moments, cutting and correcting parts, or what happens when artwork changes |

## Emotiona

| Plan | Read when |
| --- | --- |
| [Emotiona Studio](plans/solar-ridge.md) | Planning or implementing the synthetic math, Studio workflow, export and replay, or guided demo |
| [Emotiona navigation and game settings](plans/studio-navigation.md) | Changing sticky workspace navigation, game saving and sharing controls, or access to examples and the tour |
| [Studio landscape](plans/studio-landscape.md) | Changing the decorative skyline, symbol dissolve or alternate artwork in Studio |
| [Studio saved games](plans/saved-games.md) | Saving drafts and runs to an account, resuming saved games, or opening and copying public games |
| [Visual configuration](plans/visual-configuration.md) | Editing payout odds and quotas in Studio, adding the guided slider exercise, or deciding how to author symbols and custom payouts |
| [Symbol-driven generation](plans/symbol-model.md) | Authoring executable symbols, deriving payout probabilities, or fitting, generating and replaying symbol runs alongside v1 studies |
| [Reel-strip authoring](plans/reel-strips.md) | Editing ordered cyclic reels, forecasting how adjacency changes payouts, or generating, comparing and replaying reel-strip runs |
| [Hosting and deployment](plans/hosting.md) | Working on the VPS, release packaging, CI deployment, sign-in and accounts, opening emotiona.app, running the dev instance, promoting releases from dev to production, or the shared-server contract with Folkstead |
| [Release versions and Studio changelog](plans/release-history.md) | Deriving versions in CI, packaging release history, or showing changes and required updates in Studio |
| [Emotiona help page](plans/studio-help.md) | Explaining how Emotiona builds a payout pool and searches for better odds |
| [Guided tour introduction](plans/guided-tour.md) | Teaching the basics of Emotiona and walking through Midnight Valley from a payout plan to verified and shared results |
| [Hands-on guided tour for 0.x](plans/interactive-tour.md) | Replaying one of six sections or guiding a visitor through exercises in the current Midnight Valley sample |
| [Studio 1.x foundation](plans/studio-foundation.md) | Defining exact units, deterministic execution, replay identities or legacy conversion |
| [Studio workspace and integration](plans/studio-shell.md) | Connecting the six stages, proving the first playable journey or switching the default workspace |
| [Studio game configuration](plans/studio-game.md) | Editing symbols, reel strips, weights, clustering, paytables, paylines or win rules |
| [Studio features and round state](plans/studio-features.md) | Authoring structured behaviors, retriggers, transformations or maximum-return policies |
| [Studio payout targets](plans/studio-targets.md) | Balancing payout ranges, exact returns, contributions and feasibility constraints |
| [Studio game optimization](plans/studio-optimize.md) | Fitting unlocked game parameters or comparing and applying candidates |
| [Studio generation and pool fitting](plans/studio-generation.md) | Discovering seeds, resuming jobs, weighting outcomes or measuring diversity |
| [Large-scale Lines generation](plans/generation-scale.md) | Scaling Lines generation to 500,000 searched seeds, 10,000 retained outcomes and per-bucket retention caps |
| [Studio analysis](plans/studio-analysis.md) | Analyzing distributions, session replays, convergence or award contributions |
| [Studio revisions and experiments](plans/studio-experiments.md) | Saving revisions, comparing runs, sweeping parameters or managing reusable components |
| [Studio export and verification](plans/studio-export.md) | Packaging precomputed rounds, enforcing export eligibility or verifying serialized bytes |
| [Studio 1.x visual fidelity](plans/studio-visual-fidelity.md) | Aligning Studio 1.x shell, typography, controls, single right-rail inspector, and all six stages with the approved HTML mockups |
| [Studio 1.x interactive guided tour](plans/studio-tour.md) | Building interactive spotlight-click tours over Studio 1.x, nested section and subsection tours, the Help dropdown menu, and the Orchard Free Spins tour fixture |
| [Studio Generation live demo dashboard](plans/generation-demo-dashboard.md) | Designing or building the zero-scroll Studio Generate live-demo cockpit, Command Strip, layered Quota/Saturation vessels, 48-cell Seed Decision Matrix, Telemetry Bento Deck, and active right-rail console |
| [Studio Genetic Optimization & Evolution Cockpit](plans/studio-genetic-optimization.md) | Designing or building the deterministic multi-gene Rust Genetic Algorithm, live `/progress` telemetry, and zero-scroll Studio Optimize Evolution Cockpit |
| [Studio Interactive Playtest](plans/studio-playtest.md) | Building or updating the interactive "Spin it yourself" Playtest workspace, Natural vs. Final Pool playtest endpoints, Live Math Cabinet, Free Spins/Grid Effects playback, virtual bankroll telemetry, or Spin Inspector |
| [Real-game optimization extensions](plans/optimize-real-games.md) | Extending `lines-optimizer-v2` to unblock all Maximum Return policies, non-line Ways/Clusters/Topology awards, Grid Effects refill weights, Free Spins rules, and contextual Inspector Fit shortcuts |
| [Feature showcase on Welcome and Sign-in](plans/feature-showcase.md) | Extending the Welcome hero and Sign-in screen with the shared interactive 5-slide Feature Showcase, stacked peek deck, stage rail, and seamless sign-in handoff |
| [Studio 1.x Quick Tour and Welcome Tour Prominence](plans/quick-tour.md) | Building the ~50-second recruiter-focused Guided Quick Tour, Option A Welcome screen tour prominence with sheen animation, and Quick/Full Tour Help popover controls |
| [Optimizer indefinite GA until target threshold](plans/optimize-until-target.md) | Running `lines-optimizer-v2` in indefinite **Until target** mode with editable RTP/Hit tolerances, 3-stage verification funnel, graceful **Stop & verify**, soft safety caps, and client heartbeat protection |
| [Consolidated Live Tour on Welcome and Help](plans/welcome-live-tour.md) | Replacing the dual Quick/Full tour buttons on Welcome and `?` Help with the Option B Hands-free Tour card (`Start live tour`) and `Start tour here →` Showcase link |
| [Impact-first Studio 1.x Live Tour (~2m)](plans/live-tour-resequence.md) | Resequencing the consolidated hands-free Live Tour (`launchId: "quick"`) to open on live Playtest, promote the 10,000-seed Generate run, trim Game highlights to ~2m, and update wrap-up and Welcome/Help copy |
| [Saved-game lifecycle management](plans/saved-game-lifecycle.md) | Searching, renaming, duplicating, soft-archiving/restoring, permanently deleting, or making saved games public or private, with lease-safe generation-job quota reclamation across Studio 1.x and 0.x |
| [Per-mode overrides and composable Free Spins × Grid Effects](plans/composable-modes-and-effects.md) | Authoring per-mode cyclic reel strips, paytables, paylines, win rules, and grid effects with inherit/override/revert/detach semantics, or composing Free Spins, Grid Effects, Topology, and Hold & Spin on unified Evaluator 8 |
| [Showcase starters for Ways, Clusters, Cascades & Hold & Spin](plans/showcase-starters.md) | Adding or updating the four Evaluator 8 Showcase Starters (243 Ways, Cascade Free Spins, Cluster & Grid Effects, Hold & Spin), their custom symbol glyphs, Welcome starter chooser layout, or starter verification tests |
| [Human-readable PAR sheet export](plans/par-sheet-export.md) | Extracting, rendering, serving, or previewing deterministic human-readable PAR sheets in Markdown, CSV, or print-ready HTML/PDF for drafts, retained runs, and exported archives |
| [Broader parameter sweeps](plans/broader-parameter-sweeps.md) | Expanding Analyze → Experiments → Parameter Sweep across Evaluator 8 parameter families (paytable/win-rule awards, cell weights/reel stop counts, Free Spins, Hold & Spin, Grid Effects), multi-point grids, CRN sensitivity metrics, or single-undo adoption |
| [Flexible grid dimensions UI](plans/flexible-grid-dimensions.md) | Configuring non-5×3 grid dimensions (1..=8 reels × 1..=8 rows, presets like 3×3, 5×4, 6×4, 6×5, 7×7, 8×8) and per-reel row heights across Studio Game, Features, Playtest, Round Player, Analysis, and Optimizer |
| [Targets volatility presets and math-first game synthesis](plans/targets-volatility-synthesis.md) | Generalizing exact mix hit/RTP conservation, adding Volatility Profiles (Low/Medium/High/Extreme at 92%–98% RTP), synthesizing constraint-respecting starter paytables and reels from Targets, or handing off to Optimize (`Until target`) and Playtest |
| [TypeScript consumer SDK and offline drop-to-verify player](plans/consumer-sdk-verify-player.md) | Building or updating the zero-dependency `@emotiona/consumer` SDK (`v1`–`v8` USTAR/canonical-JSON/SHA-256 verification, unbiased `PoolSampler`, `RoundPlayerController`) or the public standalone offline `/verify` Drop-to-Verify & Replay Player |
| [Admin Ops and Worker Observability Dashboard](plans/admin-ops-observability.md) | Building or updating the root-only `GET /api/admin/ops` read-only telemetry endpoint or the Operations observability tab alongside Studio's Accounts page (workers, queues, storage/retention ledgers, sessions, and redacted rate-limit activity) |
| [Buy Bonus & Ante Bet (Alternate Wager Modes)](plans/buy-bonus-ante-bet.md) | Authoring, executing, optimizing (including `wager_cost` price discovery), generating, playtesting, analyzing, or exporting verified archives and PAR sheets for Ante Bet and Buy Bonus alternate wager modes on Evaluator 8 |
| [Unified Global Sound & Studio Preferences](plans/studio-preferences.md) | Building or updating the unified Studio Preferences store (`emotiona:studio-preferences`), Web Audio sound engine and per-category cues, global reduced-motion override, desktop layout-width unification, presentation-only currency/precision formatting, or the global Preferences popover/sheet |
| [Custom Symbol Artwork Upload & Visual Theme Kit](plans/custom-symbol-artwork-theme-kit.md) | Uploading validated/sanitized PNG, WebP, or SVG symbol and logo artwork per saved game, authoring Visual Theme Kits, or rendering visual kits across Studio, Playtest, PAR sheets, `v9` `.tar` archives, `@emotiona/consumer`, and `/verify` |
| [Rayon parallel engine execution and fast-path acceleration](plans/rayon-parallel-engine-execution.md) | Parallelizing Rust Discovery, Optimizer v2 (`Until target`, holdout, confirmation), Export replay verification, or Natural Monte Carlo sampling with bounded `ComputePool` (`EMOTIONA_COMPUTE_THREADS`) and compiled bitmask `Cluster` evaluation |
| [Playtest & /verify cascade drop animations](plans/playtest-cascade-animations.md) | Upgrading Studio Playtest and offline `/verify` with real-game 3-beat gravity cascade drops, clipped full-column reveals, bespoke non-cascade grid-effect animations, and ascending Web Audio cascade cues |
| [Retire Studio 0.x and modularize Studio 1.x](plans/retire-studio-0x.md) | Removing the original Studio, changing Studio's folder layout or import layers, loading stages on demand, or splitting its largest modules |
| [Studio redesign](plans/studio-redesign.md) | Changing Studio's shell, navigation, design tokens, style guide or the layout of any stage, Home, sign-in, Playtest, the offline verifier or the live tour |
| [Studio desktop UX](plans/studio-desktop-ux.md) | Following the desktop critique from starting or reopening a game through editing, generation, analysis, export and Playtest, including shared controls and layout. Also runs made before the first save, unapplied edits, result status and expiry, sharing a game, and the live tour’s names and wording |
| [Emotiona AI chat](plans/emotiona-ai-chat.md) | Adding or changing the Ask Studio chat, its model sources, the worker on the owner's PC, members' OpenRouter keys, the server's secrets file, or starting a game from a prompt |
| [Emotiona moments](plans/emotiona-moments.md) | Counting, showing, setting goals for or optimizing what happens between the wins: anticipation, spins that end one symbol short and quiet stretches. Also when changing how Playtest shows anticipation, or when comparing a finished set of spins with its reels |

## Mechanaria

| Plan | Read when |
| --- | --- |
| [Mechanaria engine](plans/mechanaria-engine.md) | Building or changing Mechanaria, the slot game engine: its module contract, game document, orchestrations, play-money backend, stage, first module library or the Pocket Lines demo round. Also when a later Mechanaria plan needs the settled architecture or the approved editor shell study |
| [Mechanaria studio](plans/mechanaria-studio.md) | Building or changing Mechanaria's editor: opening, previewing, tuning and saving a game, its commands and undo, the rail, inspector and round scrubber, or the views of problems, the mode map, groups, orchestrations and sounds. Also when a later editor plan needs its shared interfaces |
| [Mechanaria: play a finished game for real](plans/mechanaria-play-a-game.md) | Opening another game than Pocket Lines, a game's folder outside the repository, the six-symbol math, or turning a folder of finished pictures into a game that plays |
| [Mechanaria: a full screen demo on the engine](plans/mechanaria-full-screen-demo.md) | Changing the frame rate, its limit or the speed check, the page around a game with its loading screen, full screen and text, a page that needs no server, a figure of whole drawings with weight and light, or moving a hand-made demo to the engine |

## Scenaria

| Plan | Read when |
| --- | --- |
| [Scenaria: the first editable scene](plans/workspace.md) | Working on Scenaria's desktop journey from prompt to a saved, editable scene, including generation, storage and recovery |
| [Scenaria: generation fidelity](plans/generation-fidelity.md) | Changing the drawing step for a prop's new shape, or finding what was tried for frame cutouts, frame requests and props that look like the concept |
| [Scenaria: layers from the concept](plans/concept-layers.md) | Changing how a chosen concept becomes a scene's background, reels and foreground, how the reels are cut by the frame and spin in the editor, choosing how a concept is split or splitting a finished scene again, the comparison of ways to split a concept, or what happens to the frame and prop repairs |
| [Scenaria: prompted redesign](plans/prompted-redesign.md) | Comparing and improving prompted changes to a selected prop while preserving its shape and placement |
| [Scenaria: UI Revision v2](plans/ui-revision-v2.md) | Arranging the scene editor, finding earlier prompts and reviewing candidates in the Workbench |
| [Scenaria: guided tours](plans/guided-tours.md) | Adding or changing a tour, the Tours menu or the sample scene, or changing a workflow that a tour shows |
| [Scenaria rename](plans/scenaria-rename.md) | Finding why the earlier product name remains somewhere, or restoring data or the installation from before the rename |
| [Scenaria's move](plans/scenaria-move.md) | Bringing Scenaria into this repository, carrying over its open branches, deploying www.scenaria.app from here, changing its CI jobs, or sharing the scene format and drawing with Mechanaria |
| [Scenaria: the shared interface library](plans/scenaria-shared-ui.md) | Changing Scenaria's colors, typeface, buttons, fields, dialog or phone top bar, moving one of its screens onto the shared parts, or changing which library changes check and deploy Scenaria |
| [Scenaria: a whole game from one concept](plans/scenaria-whole-game.md) | Keeping the concept's look on the live site, making a game's separate pieces, logo, symbols, shadows, reel windows, portrait layout or bonus look in Scenaria, picking one of three tries, choosing image models whose license allows a sold game, or copying a scene into a game's folder |

## Shared

| Plan | Read when |
| --- | --- |
| [CI performance](plans/ci-performance.md) | Designing or implementing remote Nx caching or browser test sharding, or choosing which Rust checks and browser specs CI runs for a change |
| [Frontend and Rust build isolation](plans/frontend-rust-isolation.md) | Isolating frontend changes from unchanged Rust builds, checks, or tests locally (Windows GNU/MSVC, Nx, E2E binary cache) or in CI |
| [CI and test reliability](plans/ci-reliability.md) | Splitting Vitest node/jsdom environments, tuning timeouts and act cleanup, prebundling Vite E2E dev dependencies, decoupling tour CTA test helpers, or burning down flaky browser specs |
| [Slotbench monorepo](plans/slotbench-monorepo.md) | Renaming the repository, moving Emotiona into `apps/emotiona` and `libs/emotiona`, bringing in the landing page, choosing which checks CI runs for each product, or changing which merges get an Emotiona version |
| [Slotbench shared interface library](plans/slotbench-shared-ui.md) | Adding or changing a shared React part, a product color theme, the shared styles or Storybook in `libs/shared/ui`, or moving Emotiona's screens onto the shared parts |
| [The shared scene format for a whole game](plans/shared-scene-format.md) | Changing what a scene can hold or how it is drawn in Scenaria, Animatica or Mechanaria: two layouts, separate pieces, shadows with their own picture, the reel overlay, symbol pictures, looks such as the bonus, or its field for animations, or finding which Scenaria release a rollback must not pass |
| [Animatica and Mechanaria online](plans/animatica-mechanaria-hosting.md) | Putting Animatica or Mechanaria online at animatica.app and mechanaria.app: their sign-in and accounts, the online studio and game, their place on the server, what deploys them, or the owner's steps on the server, in Cloudflare, Tailscale and GitHub |
| [Slotbench landing page: a page for each product](plans/landing-product-pages.md) | Changing the landing page at slotbench.com: its home page, the page for each product, the carousels and their clips, the moves between pages, or its page weight limits |
