# Studio 1.x visual fidelity

**Status:** complete
**Area:** Emotiona

Proposed on Dec 16, 2026 from the Studio 1.x visual audit against the 15 approved Studio 1.x HTML mockups (`41b4a86:docs/plans/mockups/`). All 13 slices merged (`#238`, `#249`–`#254`, `#256`–`#259`, `#261`, `#263`).

[Planning index](../plans.md) · [Studio navigation](studio-navigation.md) · [Studio shell](studio-shell.md) · [Large-scale Lines generation](generation-scale.md)

**Goal** Bring Studio 1.x into full visual fidelity with the 15 approved HTML mockups across the shell and all six stages—eliminating double sidebars and inline inspector cramping, restoring mockup typography and borderless button hierarchy, rebuilding downgraded charts and diagrams, moving draft controls cleanly into the header top right, and fixing every audited CSS and responsive layout defect without losing any persisted authoring, math, verification, or accessibility capability.

## Why

A side-by-side audit of the 15 approved Studio 1.x HTML mockups (at commit `41b4a86`) against `apps/studio/src/` found that most visual divergence comes from five shared architectural and CSS mismatches rather than isolated styling bugs:

1. **Right-hand `<aside>` rail miswiring across five stages:** [StudioShell](../../apps/emotiona/studio/src/studio/shell.tsx) keeps a `300px` utility panel open on desktop while Analyze ([view.tsx](../../apps/emotiona/studio/src/analysis/view.tsx)) and Export ([export.tsx](../../apps/emotiona/studio/src/export/export.tsx)) render a second `<aside>` inside the main column, squeezing charts and tables. Meanwhile [LinesInspector](../../apps/emotiona/studio/src/studio/lines-inspector.tsx) lacks branches for Optimize, Features, and Generate, leaving the right rail stuck on the Game inspector while those stages cram their inspectors inline into the main card.
2. **Global button chrome and missing `.soft` hierarchy:** [shell.css](../../apps/emotiona/studio/src/studio/shell.css) applies `border: 1px solid var(--preview-control)` to all buttons and defines no `.soft` utility, making secondary actions look boxed and heavy compared to the mockups' borderless base buttons, borderless `.soft` (`#203b3d` / `#68e5ca`) secondary emphasis, and opt-in `.outline` (`1px solid #364557`).
3. **Interactive visuals downgraded to forms, `<select>`s, and plain lists:** Features flow diagram, Generate pattern weights, Analyze convergence/breakdowns/experiments, Export package contents, and Export round replay were implemented as raw forms, dropdowns, or text tables instead of the approved SVG diagrams, stacked bars, colored sliders, `{ }` file cards, and SVG symbol grids.
4. **Extra chrome strips and cards pushing primary visuals down:** A full-width `.studio-preview-toolbar` bar below the hero on every stage plus extra cards above primary content in Reels, Targets, Analyze, and Export push core canvases below the fold.
5. **Typography and localized CSS bugs:** [shell.css](../../apps/emotiona/studio/src/studio/shell.css) overrides `--font-sans` (`Inter Variable`) with `system-ui`, and localized bugs break flush Targets rows (`8px` gap), Optimize candidate tables (`td:nth-child(3)` bold-teal `Hit rate`) and convergence dots (`preserveAspectRatio="none"` oval stretch), Paylines `"All"` overlays (uniform bright stroke tangle), Free Spins node hover (wiping out purple gradient), Generate phone vessels (wrapping 3+3), Analyze Experiments at `1024px–1199px` (grid breakpoint mismatch), and disabled Export download buttons (shrinking width).

**Work in flight:** [studio-navigation/4](studio-navigation.md#slice-4-compact-studio-1x-header-and-phone-stage-toolbar) merged in `#230` (delivering the `>= 1100px` single-row condensed desktop header, `<= 640px` phone top bar, retracting bottom stage toolbar, and modal Panels sheet). [generation-scale/3](generation-scale.md#slice-3-studio-500k10k-budgets-validators-and-bucket-saturation-ui) (`in progress`) owns the 500k/10k budgets, validators, and bucket saturation UI in `apps/studio/src/generation/`. Open PR #231 (`dh/make-v1-default-landing`) touches `host.tsx`, `entry.ts`, and `shell.css` to make Studio 1.x the default landing; Slice 1 reconciles cleanly with its landed base.

## Decisions

1. **Single right-hand `<aside>` rail for all inspectors:** Render every stage's contextual inspector inside the shell's single right-hand `<aside>` on desktop (and its modal Panels sheet on phones), never inline inside the main card and never doubled alongside the shell utility panel. Move Optimize, Features, and Generate inspectors into that rail and route Analyze and Export inspectors through it (Dec 16, 2026).
2. **Mockup CSS and typography by default:** Restore `var(--font-sans, system-ui)` (`Inter Variable`) inside `.studio-preview`, make base buttons borderless with borderless `.soft` secondary emphasis and opt-in `.outline` in [shell.css](../../apps/emotiona/studio/src/studio/shell.css), and copy approved mockup CSS values closely (Dec 16, 2026).
3. **Full visual rebuilds plus every audited quick win:** Rebuild downgraded stage visuals (Game Overview 5×3 grid, Symbols slider inspector, Win Rules interactive cards, Features SVG flow + option pills + numbered Rules + immediate Test replay, Generate separated Discovery history + Pattern Weights stacked bar and colored sliders, Analyze Convergence confidence polygon + Breakdown/Experiment charts + `.call` insights, Export `{ }` file cards + SVG Round Replay) and fix all audited CSS/layout bugs (Dec 16, 2026).
4. **Compact Draft controls in the header top right:** Remove the full-width `.studio-preview-toolbar` strip below the hero and move Undo, Redo, History, Save, and Named Revisions into compact controls in the header top right without losing any existing functionality (Dec 16, 2026).
5. **Coordinate with `studio-navigation/4` (PR #230):** Layer Slice 1's header top-right draft controls and single right-rail contract cleanly on top of `studio-navigation/4`'s `>= 1100px` condensed header and `<= 640px` phone top bar/modal sheet with an explicit dependency on `studio-navigation/4`, while keeping non-overlapping stage slices parallelizable after Slice 1 (Dec 16, 2026).
6. **Approve Slice 1 mockup Revision 1 for header top-right Draft controls:** Use Revision 1 ([1.html](mockups/studio-visual-fidelity/1.html)) as the approved visual specification for Slice 1's header top-right Undo/Redo/Draft controls across 1280px rest (with anchored Draft popover), 1100px condensed (32px icon controls alongside 5 panels and 6 inline stages), and 390px/320px phone top bar (single Draft icon with dirty dot opening the modal Draft bottom sheet), reconciling Decision 4 with `studio-navigation/4` Decision 7 (approved Dec 16, 2026).
7. **Per-stage persistent `<StageInspector>` portal hosts (Slice 1, #238):** Mount per-stage persistent `<StageInspector>` portal hosts inside `StudioShell`'s single right-hand `<aside>` and phone `PhonePanelsSheet` body whenever `panel === "inspector"`, keeping inactive stages hidden and inert so uncommitted `draft.pending` inspector input survives stage switches and capability rollbacks while only the active stage controls rail title, width (`300px` at `>= 900px`, `218px` at `641px–899px`, `235px` at `>= 1040px` when `width="narrow"`), and fallback visibility; enforce one mounted `<StageInspector>` per stage and scope `LinesInspector` strictly to `game` and `targets` (Dec 16, 2026).
8. **Single persistent `savedHistory` host inside `DraftMenu` (Slice 1, #238):** Keep `savedHistory` mounted in a single persistent DOM container moved into the open `DraftMenu` popover/sheet (and back to a hidden inert host when closed) so background autosave, conflict reporting, and `PersonalLibrary` disclosure state survive open/close and desktop/phone transitions without unmounting, while surfacing revision conflicts in the workspace banner when the menu is closed (Dec 16, 2026).
9. **Optional `StudioRegistry.footerSummary` and deterministic Game `Overview` grid (Slice 1, #238):** Read live footer metrics through `StudioRegistry.footerSummary` (omitted cleanly when absent) and keep Game `Overview` grid draws deterministic from live `strips` (or weighted enabled `symbols` for `independent` draw source) with `Shuffle grid` updating ephemeral view state only (Dec 16, 2026).
10. **Reels `<StageInspector>` portal and `ReelInspector` yield guard (Slice 3, #254):** Portal the Reels inspector via `<StageInspector title="Inspector">` from `ReelsEditor` (including header-only and `independent` source states), keep `Draw source` in a compact secondary disclosure inside that inspector, and have `ReelInspector` yield (`null`) whenever `gameView` is `"Reels"` so `LinesInspector`'s hidden fallback never duplicates inspector accessible labels (Dec 17, 2026, [#254](https://github.com/octadecimal/emotiona/pull/254)).
11. **Paytable `<StageInspector>` portal and inspector-hosted controls (Slice 4, #257):** Portal the Paytable inspector via `<StageInspector title="Inspector">` from `Paytable` and have `PaytableInspector` yield (`null`) whenever `gameView` is `"Paytable"` so `LinesInspector`'s hidden fallback never duplicates inspector accessible labels while keeping uncommitted `draft.pending` edits alive across stage switches and capability rollbacks; keep `Fit this paytable row` and the `Paytable settings` disclosure (`Default increment ×`) inside the portaled Paytable inspector rather than on the primary matrix card (Dec 17, 2026, [#257](https://github.com/octadecimal/emotiona/pull/257)).
12. **Generate single `<StageInspector>`, dedicated `#runbox`, and CSS-paused droplets (Slice 9, #250):** Always mount exactly one `<StageInspector title="Bucket inspector">` for the Generate stage across idle, connecting, and live discovery states (calling `openInspector()` on explicit vessel taps, never on seek/playback ticks); keep `#runbox` dedicated to live vessels, compact `[↺] [1×] [Pause/Play/Replay]` controls, chimes, and seek/timebar with `Discovery history` and `Pool summary` in sibling cards below and `.generation-buckets` driven by `--vessel-cols: Math.max(1, Math.min(visibleGroups.length, 6))`; and keep droplet elements mounted while paused and frozen via `animation-play-state: paused` on `.generation-stopped`, hiding droplets only on filled/saturated vessels and under `prefers-reduced-motion: reduce` (Dec 17, 2026, [#250](https://github.com/octadecimal/emotiona/pull/250)).
13. **Generate Pattern Weight Inspector coordination and inline phone sub-tabs (Slice 10, #256):** Coordinate Generate's single `<StageInspector>` across idle, connecting, live discovery, shortfall, and pattern weights states—switching its title and body between `Bucket inspector` (Discovery/Shortfall) and `Pool impact` (Pattern Weights) without mounting two `<StageInspector>` instances concurrently; keep Generate's `Discovery` / `Shortfall` sub-tabs as compact inline buttons at phone widths (overriding `.studio-preview-tabs`'s 3-column Game grid); and keep Pattern Weight Inspector sliders synced to exact basis-point rational pins with exact verification and `DiversityPanel` controls intact (Dec 17, 2026, [#256](https://github.com/octadecimal/emotiona/pull/256)).
14. **Analyze single `<StageInspector>`, Chromium-safe trace animation, and tablet Range Inspector layout (Slice 11, #251):** Always mount Analyze's single `<StageInspector>` in `AnalysisReport` (and the `!selection` fallback in `Analyze`) so `Range inspector` and `Session replay` share `StudioShell`'s single right-hand `<aside>` and phone `PhonePanelsSheet` without duplicate sidebars (explicit range/payout taps call `openInspector()`, while Sessions slider scrubbing and rank changes update lifted `SessionReplayState` in place without calling `openInspector()`); keep `.analysis-plot-session` borderless with `stroke-dasharray: 1` scoped strictly to `@keyframes analysis-stroke` (omitting `vector-effect: non-scaling-stroke` on the animated `<path>`) so Chromium renders continuous trace lines after the draw animation finishes; and keep Range Inspector's compact `Natural to final` matrix non-wrapping so `218px` (`768px` tablet) rails stay single-line (Dec 17, 2026, [#251](https://github.com/octadecimal/emotiona/pull/251)).
15. **Analyze narrow `<StageInspector>` across all 9 views, `1040px` alignment, and undistorted `CheckpointLinePlot` (Slice 12, #263):** Keep Analyze's single `<StageInspector width="narrow">` as the sole right-hand inspector across all 9 Analyze views (including Breakdowns' recorded-event inspection, Convergence, Compare Runs, and Parameter Sweep) without rendering any sibling `<aside>` inside `BreakdownView`, keep `analysis.css` and `experiments.css` aligned on `@media (min-width: 1040px)`, and keep `CheckpointLinePlot` (`analysis-plot-deep`) free of `preserveAspectRatio="none"` and free of `stroke-dasharray` draw animations on `<polyline>` so Convergence confidence polygons, circular checkpoint dots, and Parameter Sweep trajectories render complete and undistorted on every frame (Dec 17, 2026, [#263](https://github.com/octadecimal/emotiona/pull/263)).

## Proposed architecture and shared contracts

Merging this plan adopts the following shared contracts so stage slices can develop in parallel with disjoint file ownership after Slice 1 lands:

- **Single right-rail `<StageInspector>` slot:** Slice 1 adds a scoped context and `<StageInspector>` portal component ([inspector-slot.tsx](../../apps/emotiona/studio/src/stage-kit/inspector-slot.tsx)) hosted inside `StudioShell`'s single `<aside id="studio-utility-panel">` (desktop `> 640px`) and `PhonePanelsSheet` body (phone `<= 640px`) whenever `panel === "inspector"`.
  - *Per-stage persistent portal hosts and pending-edit survival:* `StudioShell` renders one `<div data-inspector-stage={id} hidden={id !== stage} />` container per visited stage inside the rail body and wraps each stage editor in a scoped provider carrying `stageId={id}`, `active={id === stage}`, and `openInspector()`. Each stage's `<StageInspector>` portals into its own per-stage container so uncommitted `draft.pending` inspector input stays mounted (hidden while another stage is active) across stage switches (`Return to {stage} to finish the unapplied edit`) and capability rollbacks (`Discard unapplied … input`). Only the currently active stage's metadata (`title`, `width`, `hasCustom`) controls the rail header, rail width, and whether the fallback `LinesInspector` is hidden; hidden `<Activity mode="hidden">` stages never hijack the visible rail.
  - *No Game-inspector bleed and single owner per stage:* Slice 1 extracts `ReelInspector` / `PaytableInspector` dispatch out of [symbol-inspector.tsx](../../apps/emotiona/studio/src/editor/symbol-inspector.tsx) into [lines-inspector.tsx](../../apps/emotiona/studio/src/studio/lines-inspector.tsx) and scopes `LinesInspector` strictly to `stage === "game"` and `stage === "targets"` (returning `null` for `optimize`, `generate`, `analyze`, and `export`). Every non-Game/non-Targets stage always mounts exactly one `<StageInspector>` (showing its stage-appropriate empty/default state when nothing is selected) and switches its contents by sub-view inside the owning stage component. Mounting two concurrent `<StageInspector>` instances for the same stage is forbidden (guarded by a dev/test assertion) so double-portaling cannot occur.
  - *Rail widths:* Default desktop rail width is `300px` at `>= 900px` and `218px` at `641px–899px`. `<StageInspector width="narrow">` applies `--studio-inspector-width: 235px` at `@media (min-width: 1040px)` (matching `12.html`'s grouped Analyze navigation breakpoint) while keeping `300px` at `900px–1039px` and `218px` at `641px–899px`. Switching the header utility panel to `Preview` (or another registered utility panel) replaces the rail content cleanly without doubling.
  - *Desktop vs phone `openInspector()` policy:* On desktop (`> 640px`), explicit inspection taps (symbol, stop, award, target bucket, flow node, candidate, vessel, Analyze range, or replay event card) call `openInspector()` so a closed rail opens to `Inspector`, whereas playback stepping (`Next →`/`Prev`, Sessions scrubber, Features Test playbar) updates the open rail in place without stealing focus or reopening a closed rail. On phones (`<= 640px`), explicit inspection taps call `openInspector()` to open `PhonePanelsSheet` directly to `"inspector"` (making `<main>` inert per `studio-navigation/4`), while playback stepping controls (`Next →`/`Prev`, scrubbers) update stage state **without** calling `openInspector()` so members can step through rounds unobstructed and open the `Panels` sheet only when inspecting details or JSON.
  - *State durability invariant:* Any state that affects the main canvas (selected bucket/range/payout/candidate/node, Export `kind`/`options`, Optimize weights/scope) stays owned by the stage component above `<StageInspector>`, never inside inspector-only child state, so closing the desktop aside, switching utility panels, or dismissing the phone modal sheet never resets stage state.
  - *Pending-edit guard:* Because per-stage portals mount inside `desktopPanelRef` / `phoneSheetBodyRef`, `StudioShell`'s existing pending-edit focus detection and dismissal lock apply automatically to portaled inspectors.
- **Header top-right draft controls contract:** Slice 1 removes `.studio-preview-toolbar` and moves draft/save controls into the header top right following approved Revision 1 ([1.html](mockups/studio-visual-fidelity/1.html), Decision 6):
  - At desktop rest (`>= 641px`): compact `Undo` and `Redo` icon buttons (preserving exact accessible names `"Undo"` and `"Redo"` with tooltips) plus a compact `Draft` / save-status menu trigger (showing dirty/conflict state) opening a Radix Dialog/Popover that houses `#studio-draft-history`, `Save draft` / `Draft name` / conflict recovery, `Saved history` (Named revisions, Fork, Share, Compare/Adopt, Run history), `Open another Lines draft`, and `PersonalLibrary`.
  - At condensed desktop (`>= 1100px`): `Undo`, `Redo`, and `Draft` condense to compact `36px` icon buttons beside utility panels and icon-only Help/Return so the ~44 px single-row header fits at `1100px` with a 40-character game name and five utility panels without horizontal overflow.
  - At phone (`<= 640px`): a single `44px` `Draft` icon trigger (with dirty/conflict dot) joins `Panels`, `Help`, and `Return` in `studio-navigation/4`'s single-row phone top bar, opening a modal sheet/popover containing `Undo`, `Redo`, `History`, `Save draft`, `Saved history`, and `PersonalLibrary` so the top bar stays single-row at `320px`.
- **Preserving richer persisted capabilities without visual bloat:** Several current views expose persisted controls that go beyond the illustrative mockups (e.g., symbol rename/tier/enable/delete/bounded fit permissions, draw source toggle, paytable default increment, generation budget form and `generation-scale/3` per-bucket saturation, full Analysis provenance metadata). Each slice places those controls in compact secondary disclosures or header triggers so the default visual matches its approved mockup closely while keeping every persisted workflow and keyboard/screen-reader flow intact.
- **Cumulative mockup mapping and precedence:** Of the 15 approved mockups at `41b4a86`, `studio-game/4.html` is a direct cumulative superset of `studio-game/3.html` and `studio-optimize/3.html` is a direct cumulative superset of `studio-optimize/2.html`. The 13 slices below map 1-to-1 to the 13 canonical approved mockups committed under `docs/plans/mockups/studio-visual-fidelity/<slice-id>.html`. Because these studies are cumulative, each slice's linked mockup is authoritative **only for the surface that slice owns** and never reverts surfaces owned by other slices (specifically: `9.html` governs Slice 9's Discovery vessels, controls, Bucket inspector, and `"Discovery history"` card; `10.html` governs Slice 10's `Discovery`/`Shortfall` sub-tabs, status banner, Pattern Weight Inspector, and updating that card heading to `"Original discovery run"`; and each Game tab slice `2.html`–`6.html` is authoritative for its own tab). In Slice 1, [studio-navigation/4](studio-navigation.md#slice-4-compact-studio-1x-header-and-phone-stage-toolbar) governs the condensed desktop header, phone top bar, retracting bottom stage toolbar, and modal Panels sheet, and Decision 4 governs header top-right draft controls.
- **Parallel integration:** After Slice 1 lands (including splitting inspector routing out of `symbol-inspector.tsx` into `lines-inspector.tsx`), Slices 2, 3, 4, 5, 6, 7, 8, 9 (also waiting on `generation-scale/3`), 11, and 13 touch disjoint component and CSS files and can run in parallel. Slice 10 follows Slice 9, and Slice 12 follows Slice 11.

## Slices

### Slice 1: Shell foundation, right-rail inspector slot, header draft controls, and Game Overview

- **Status:** merged in #238
- **Merge:** after testing
- **Depends on:** studio-navigation/4

Studio 1.x uses `Inter Variable` typography, a borderless base button hierarchy with `.studio-preview-soft` / `.studio-preview-outline` emphasis, a single right-rail `<StageInspector>` portal slot, compact header top-right Draft controls (Undo, Redo, Draft popover on desktop and modal Draft bottom sheet on phones), live Target RTP and Hit rate footer metrics, a 3-column phone Game sub-tab grid, and the interactive 5×3 Game `Overview` tab with ephemeral `Shuffle grid`.

Rules:

- Mount per-stage persistent `<StageInspector>` portal hosts inside `StudioShell`'s single right-hand `<aside>` and phone `PhonePanelsSheet` body whenever `panel === "inspector"`, keeping inactive stages hidden and inert so uncommitted `draft.pending` inspector input survives stage switches and capability rollbacks while only the active stage controls rail title, width (`300px` at `>= 900px`, `218px` at `641px–899px`, `235px` at `>= 1040px` when `width="narrow"`), and fallback visibility. Enforce one mounted `<StageInspector>` per stage and scope `LinesInspector` strictly to `game` and `targets` (with `SymbolDetails` isolated in `symbol-inspector.tsx`).
- Keep `savedHistory` mounted in a single persistent DOM container moved into the open `DraftMenu` popover/sheet (and back to a hidden inert host when closed) so background autosave, conflict reporting, and `PersonalLibrary` disclosure state survive menu open/close and desktop/phone transitions without unmounting, while surfacing revision conflicts in the workspace banner when the menu is closed.
- Read live footer metrics through the optional `StudioRegistry.footerSummary` hook (wired in `production.ts` from `buildAllocationLedger` and `mixHitRate`, omitted when absent) and keep Game `Overview` grid draws deterministic from live `strips` (or weighted enabled `symbols` for `independent` draw source) with `Shuffle grid` updating ephemeral view state only.

### Slice 2: Symbols library and slider-driven inspector

- **Status:** merged in #249
- **Merge:** on green
- **Depends on:** Slice 1

The Symbols library renders `1.3fr 1fr 1fr .68fr` grid row buttons with `15px` distribution bars, `4px` meters, and rounded `#192e36` active selection, while `SymbolDetails` provides live `Weight` and `Clustering` range sliders with `Auto`/`◆ Locked` toggle pills, a `Five matches` summary, and `Find on reels →` / `Edit awards` navigation.

Rules:

- Commit live `Weight` and `Clustering` slider drags as single undoable revisions via `draft.beginEdit` (locking the adjusted setting while keeping the `Auto`/`◆ Locked` pill toggleable) and keep slider inputs keyed by `symbol.id` rather than `revision.id` so live drags never remount mid-gesture.
- Keep symbol rename, icon/color, tier, groups, Bounded min/max fit bounds, and disable/delete/remap reference impact inside the collapsible `"Symbol settings"` disclosure below the primary actions so default visual parity stays exact while preserving all authoring flows.
- Keep `aria-label={symbol.name}` on Symbol library row buttons and `role="group" aria-label="Symbol library"` on the grid row list so screen readers and tests address rows directly without table layout constraints.

### Slice 3: Reels mixed-length bank and right-rail strip inspector

- **Status:** merged in #254
- **Merge:** on green
- **Depends on:** Slice 1

The Reels card opens directly with `Reel strips` and `One reel` / `Move together` mode toggles, renders active-column `#1a373d` tint, `#53badd` symbol-match rings, `#ffbe72` start-of-strip seams, and a full-width center-stop scrubber below `↑` / `↓`, while portaling `Reel N`, `Strip length`, `Rebuild this reel`, key-value symbol share rows, stacked `.soft`/`.outline` actions, and secondary `Draw source` / `Configure lengths` / `Weights and arrangement` disclosures into the shell's single right `<aside>` via `<StageInspector>`.

Rules:

- Portal the Reels inspector via `<StageInspector title="Inspector">` from `ReelsEditor` (including header-only and `independent` source states), keep `Draw source` in a compact secondary disclosure inside that inspector, and have `ReelInspector` yield (`null`) whenever `gameView` is `"Reels"` so `LinesInspector`'s hidden fallback never duplicates inspector accessible labels.

### Slice 4: Paytable matrix, pending banner, progression curve, and inspector

- **Status:** merged in #257
- **Merge:** on green
- **Depends on:** Slice 1

The Paytable card uses an `18px` heading with right-aligned `× base wager`, `10px` vertical cell padding with text-color-only proposed highlights, a `#162b31` pending-proposal banner, and a full-width progression curve SVG with `#354253` dashed gridlines, while portaling `PaytableStageInspector` (with `16px` numeric multiplier inputs, compact `.tiny` preset chips, full-width stacked actions including `Unlock award` / `Find on reels →` / `Fit this paytable row`, and `Default increment ×` inside a `Paytable settings` disclosure) via `<StageInspector title="Inspector">`.

Rules:

- Portal the Paytable inspector via `<StageInspector title="Inspector">` from `Paytable` and have `PaytableInspector` yield (`null`) whenever `gameView` is `"Paytable"` so `LinesInspector`'s hidden fallback never duplicates inspector accessible labels while keeping uncommitted `draft.pending` edits alive across stage switches and capability rollbacks.
- Keep `Fit this paytable row` and the `Paytable settings` disclosure (`Default increment ×`) inside the portaled Paytable inspector rather than on the primary matrix card.

### Slice 5: Paylines overlay, thumbnails, and interactive Win Rules

- **Status:** merged in #259
- **Merge:** on green
- **Depends on:** Slice 1

Paylines renders muted `#86b1c177` inactive paths underneath a bright `#78f3d6` active `.studio-path-trace` line (honoring `prefers-reduced-motion`) in `"All"` overlay mode, shows an inline `● Enabled` / `Off` header badge, formats thumbnails as zero-padded `01`–`20` without a scroll cap, highlights duplicate lines in amber `#fcba71`, displays `18px` coverage counts, and portals `PathInspector` (`Line coverage`, `Used by` / `Line wins ↗`, `Generate a set`, and bottom `Remove line N`) via `<StageInspector>`. Win Rules places the `"Test grid"` eyebrow, 5×3 test grid, borderless paint controls, clickable `.ruleset` rule cards, and `Across rules` above secondary `Configure win rules` and `Evaluation trace` disclosures while portaling interactive rule controls (`Direction`, `Minimum matches`, quick `Award ×`, `Edit N active lines →`, `Open paytable →`, and live `Test result`) inside `ScenarioInspector` via `<StageInspector>`.

Rules:

- Portal `PathInspector` from `Paylines` and `ScenarioInspector` from `LinesScenario` via `<StageInspector title="Inspector">` while having the fallback `PathInspector` and `ScenarioInspector` exports yield `null` when their respective Game sub-view is active so `LinesInspector` never duplicates inspector accessible labels.
- Keep `"Configure win rules"` (`WinRulesEditor`) and `"Evaluation trace"` (`Rule match details` / `Line match details`) collapsed below `.ruleset` and `Across rules` in the Win Rules card so advanced topology, wild/multiplier, and trace-isolation workflows remain reachable on desktop and phone without pushing the Test grid below the fold.

### Slice 6: Features SVG flow diagram, option pills, numbered Rules, and Test replay

- **Status:** merged in #253
- **Merge:** on green
- **Depends on:** Slice 1

The Features sub-view renders an SVG-connected Free Spins flow diagram with curved return loops, symbol badges, and side tokens, clickable `01`–`05` numbered Rules cards, an immediate interactive 5×3 Test replay alongside engine seeded/forced round tests, and a right-rail `<StageInspector>` with instant option pills and a `Custom values` disclosure, while keeping Grid Effects controls aligned with Studio 1.x tokens.

Rules:

- Mount Features Properties and Test scenario controls inside the single right-rail `<StageInspector>` with state owned above it in `FeatureEditor` so closing the rail or phone sheet never resets selection or replay state; commit preset option-pill edits immediately as single undoable draft revisions and auto-open `Custom values` whenever a draft holds a non-preset valid value.
- Preserve the Free Spins flow node's purple gradient on hover, honor `prefers-reduced-motion` on SVG flow dashes, and keep Test replay stepping (`← Back`, `Play`, `Step →`) free of `openInspector()` calls so phone users can step unobstructed while explicit Flow node and numbered Rules card taps call `openInspector()`.

### Slice 7: Targets flush payout mix, sub-tabs, KPI strip, and dimmed-lock inspector

- **Status:** merged in #258
- **Merge:** on green
- **Depends on:** Slice 1

Targets matches the approved `7.html` layout with `Payout mix` / `Feature contributions` sub-tabs above the 3-column KPI strip, flush `1px`-divided payout rows without vertical grid gaps, `13px` card padding (`10px` on phones), `#283747` row hover, right-aligned `Whole round` and `Undo` (`aria-label="Undo target edit"`) card-header controls, Chance-only amber edit highlights, a bottom mint/amber `.studio-mix-feedback` banner, `MaximumReturnControl` moved below the primary mix card, a stable dimmed-lock Target Inspector (`Chance | RTP share` and `16px` numeric input kept mounted at `opacity: 0.5` when locked, `◆` outline Lock styling, mint `#a6e4d7` change readouts with inline `Undo last edit`), and Studio 1.x preview tokens in [round-partition-view.css](../../apps/emotiona/studio/src/targets/round-partition-view.css).

Rules:

- Wrap `.studio-mix-labels`, bucket rows, exact payout sub-rows, and `.studio-mix-totals` inside a zero-gap `.studio-mix-table` container with explicit `.studio-preview .studio-mix .studio-mix-row[aria-expanded="true"]:not([aria-current="true"])` reset so rows sit flush with `1px` dividers without `shell.css` `[aria-expanded="true"]` bleed.
- Give the card-header undo button `aria-label="Undo target edit"` (displaying `"Undo"` visually) and keep the inspector undo button labeled `"Undo last edit"` so neither collides with strict-mode queries for the shell header's exact `"Undo"` button.
- Keep `Chance | RTP share` and the `16px` numeric allocation input mounted and dimmed (`opacity: 0.5`) when locked, and keep `Payout mix` / `Feature contributions` tab state synchronized via `targetView(draft)` (disabled while `draft.pending` is true so invalid input stays mounted).

### Slice 8: Optimize convergence chart, ranked candidates, and right-rail priorities inspector

- **Status:** merged in #261
- **Merge:** on green
- **Depends on:** Slice 1

Optimize matches the approved `8.html` layout by portaling `Priorities` (full-width 50/50 `Basic | Advanced` switch and four per-objective colored range sliders: `#68e5ca` RTP, `#77c5fa` Hit rate, `#c1a3ff` Fewer edits, `#ffc17b` Diversity), `Allowed changes`, `◆ Protected values`, and `Candidate changes` (`white → teal` diffs) into the shell's single right `<aside>` via `<StageInspector>`, rebuilding the convergence chart with multi-candidate traces, aspect-preserving circular `<circle>` markers, a `Start X%` status row, and a `4px` progress meter, removing the unintended `td:nth-child(3)` bold-teal `Hit rate` bug, making full candidate rows clickable with rounded `#193337` active highlights (`openInspector()` on explicit selection), and restoring `Compare candidates` section order and aligned priority fit score bars/legends.

Rules:

- Always mount Optimize's single `<StageInspector>` (`Search settings` by default and `Candidate <rank>` when inspecting a candidate, switching automatically when a new comparison report finishes without calling `openInspector()` passively) so `Priorities`, `Allowed changes`, `◆ Protected values`, and `Candidate changes` share the shell's single right rail on desktop and modal `Panels` sheet on phones without colliding with the `"Search scope"` `<select>` label.
- Keep `"Run comparison"` and `"Undo fit"` accessible in the main `Fit natural odds` card (with `"Compare fits"` as the full-width primary CTA inside `Search settings`) so Optimize controls remain directly reachable on phones and never duplicate accessible button names across the main column and right rail.
- Measure the convergence chart frame and set the `<svg viewBox>` to container pixel dimensions without `preserveAspectRatio="none"` so `<circle>` endpoint markers stay geometrically circular at every viewport width.

### Slice 9: Generate vessels, separated Discovery history, and right-rail Bucket inspector

- **Status:** merged in #250
- **Merge:** on green
- **Depends on:** Slice 1, generation-scale/3

Generate separates `Discovery history` into its own card below `#runbox`, routes `Bucket inspector` (with `.mini` exact-payout progress bars, per-bucket retention cap/saturation metadata, and `View target →`) into the shell's single right `<aside>` and phone `PhonePanelsSheet`, replaces verbose discovery header controls with compact `[↺] [1×] [Pause/Play/Replay]` buttons, scales vessel columns dynamically (`repeat(var(--vessel-cols), minmax(0, 1fr))` capped at 6) so up to six vessels stay single-row on phones, shows `✓ 100%` on full vessels, uses a single `1px` active vessel outline, and freezes droplets with `animation-play-state: paused` when paused while hiding them under `prefers-reduced-motion` and on full or saturated buckets.

Rules:

- Always mount exactly one `<StageInspector title="Bucket inspector">` for the Generate stage across idle, connecting, and live discovery states (calling `openInspector()` on explicit vessel taps, never on seek/playback ticks) so `Bucket inspector` portals into `StudioShell`'s single right rail on desktop and `PhonePanelsSheet` on phones.
- Keep `#runbox` dedicated to live vessels, compact `[↺] [1×] [Pause/Play/Replay]` controls, chimes, and seek/timebar, with `Discovery history` and `Pool summary` in separate sibling cards below it, and drive `.generation-buckets` column count via `--vessel-cols: Math.max(1, Math.min(visibleGroups.length, 6))`.
- Keep droplet elements mounted while paused and freeze them with `animation-play-state: paused` on `.generation-stopped`, hiding droplets only on filled/saturated vessels and under `prefers-reduced-motion: reduce`.

### Slice 10: Generate Pattern Weight Inspector and Discovery/Shortfall tabs

- **Status:** merged in #256
- **Merge:** on green
- **Depends on:** Slice 9

Generate adds `Discovery` and `Shortfall` sub-tabs with a top status banner (`Budget reached` / `Quotas filled`), renames the discovery history card to `Original discovery run`, and rebuilds the Pattern Weight Inspector with clickable `.generation-wpayout` cards (`4px` share bars and `Weighted` / `Unsaved mix` tags), `‹ All payouts` + inline payout `<select>`, a stacked `.generation-wband` color share bar, colored-dot `.generation-wslider` range sliders synced to exact rational pattern pins, `Balance` / `Reset to automatic`, primary `.studio-preview-primary` styling on `Save as new result`, and single right-rail switching between `Bucket inspector` and `Pool impact`.

Rules:

- Coordinate Generate's single `<StageInspector>` cleanly across idle, connecting, live discovery, shortfall, and pattern weights states—switching its title and body between `Bucket inspector` (Discovery/Shortfall) and `Pool impact` (Pattern Weights) without ever mounting two `<StageInspector>` instances concurrently.
- Keep Generate's `Discovery` / `Shortfall` sub-tabs as compact inline buttons at phone widths (overriding `.studio-preview-tabs`'s 3-column Game grid) and keep Pattern Weight Inspector sliders synced to exact basis-point rational pins with exact verification and `DiversityPanel` controls intact.

### Slice 11: Analyze single right-rail inspector, Overview, Distribution, and Sessions

- **Status:** merged in #251
- **Merge:** on green
- **Depends on:** Slice 1

Analyze mounts a single contextual right-rail `<StageInspector>` (`Range inspector` / `Session replay`), opens KPIs directly beneath a compact header row with an expandable `Run details` disclosure, and aligns Overview (`133px` bar pairs, unified `#ab97f8`/`#ffcb82`/`#68e5ca` series colors, mint `.call` insight box, `Natural to final` card), Distribution (`Exact payouts` expandable rows), Range Inspector (clickable `.exact` payout cards with `.mini` share bars and `All payouts →`), and Sessions (borderless trace, animated path draw, gold `r=5` replay dot, live `.call` readout, and right-rail `Session replay` inspector) with the approved mockup.

Rules:

- Always mount Analyze's single `<StageInspector>` in `AnalysisReport` (and the `!selection` fallback in `Analyze`) so `Range inspector` and `Session replay` share `StudioShell`'s single right-hand `<aside>` and phone `PhonePanelsSheet` without duplicate sidebars; explicit range and payout taps call `openInspector()`, while Sessions slider scrubbing and rank changes update lifted `SessionReplayState` in place without calling `openInspector()`.
- Keep `.analysis-plot-session` borderless with `stroke-dasharray: 1` scoped strictly to `@keyframes analysis-stroke` (omitting `vector-effect: non-scaling-stroke` on the animated `<path>`) so Chromium renders continuous trace lines after the draw animation finishes, and keep Range Inspector's compact `Natural to final` matrix non-wrapping so `218px` (`768px` tablet) rails stay single-line.

### Slice 12: Analyze grouped navigation, Convergence, Breakdowns, and Experiments visuals

- **Status:** merged in #263
- **Merge:** on green
- **Depends on:** Slice 11

Analyze adopts the `180px` grouped 9-view left rail paired with `<StageInspector width="narrow">` (`235px` at `>= 1040px`, collapsing to a 3-column horizontal nav grid below `1040px` and iconless compact cells at `<= 600px`), aligns `experiments.css` to `@media (min-width: 1040px)` so Experiments span the full content track across `1024px–1199px`, rebuilds Convergence with `CheckpointLinePlot` (shaded `#ab97f82c` confidence polygon, Y/X axis labels, dashed `#ffca81` reference line, and checkpoint dots synced to the slider and right-rail inspector), rebuilds Breakdowns (`Symbols & Lines` stacked bars, `SymbolGlyph` icons, and 5×3 payline contribution heatmap; `Features` 3-KPI summary + balanced 4-KPI feature grids + stacked bars; `Pool Diversity` 4-KPI grid + `.analysis-formula` box + concentration bars) while routing all Breakdown and recorded-event inspection through Analyze's single `<StageInspector>`, and adds `Where return changed` paired comparison bars, signed delta coloring, and an interactive sweep line chart + parameter slider to Experiments.

Rules:

- Keep Analyze's single `<StageInspector width="narrow">` as the sole right-hand inspector across all 9 Analyze views (including Breakdowns' recorded-event inspection, Convergence, Compare Runs, and Parameter Sweep) without rendering any sibling `<aside>` inside `BreakdownView`, and keep `analysis.css` and `experiments.css` aligned on `@media (min-width: 1040px)`.
- Keep `CheckpointLinePlot` (`analysis-plot-deep`) free of `preserveAspectRatio="none"` and free of `stroke-dasharray` draw animations on `<polyline>` so Convergence confidence polygons, circular checkpoint dots, and Parameter Sweep trajectories render complete and undistorted on every frame.

### Slice 13: Export single right-rail settings, Readiness split, `{ }` Package cards, and SVG Round Replay

- **Status:** merged in #252
- **Merge:** on green
- **Depends on:** Slice 1

The Export stage renders one right-hand `<StageInspector>` rail (`Export settings` on Readiness/Package and `Event inspector` + JSON payload on Round Replay), opens with a borderless run/tab top row, splits Readiness status (`Verified` / `Incomplete` / `Invalid`) from the expandable `Verification` card, lists package files as clickable purple `{ }` cards preserving `"version": 8` manifests, replays rounds on a 5×3 SVG `SymbolGlyph` grid with numbered `01`/`02` event stream buttons, and keeps `Verify and download` full-width when disabled.

Rules:

- Mount exactly one `<StageInspector>` for Export (showing a select-run prompt before a run is selected, `Export settings` on Readiness/Package, and `Event inspector` + JSON payload on Round Replay) and keep `kind`, `options`, selected file, retained round ordinal, replay state, and active event index owned above `<StageInspector>` so closing the rail or phone sheet preserves selections.
- Keep native `<input type="radio">` semantics (visually hidden via `.studio-preview-sr-only`) inside `.studio-export-choice` cards and keep `width: 100%` on `.studio-export-download` whether enabled or disabled.
- Update Round Replay event index without calling `openInspector()` from `← Back`, `Restart`, `Next →`, and the `Event position` slider so phone users can step smoothly, while calling `openInspector()` on explicit event row taps or the phone `Inspect event` button.

## Considered and set aside

- **Splitting into 15 slices (one per historical study HTML):** `studio-game/3.html` and `studio-optimize/2.html` were intermediate design studies fully superseded by `studio-game/4.html` and `studio-optimize/3.html`. Building the intermediate visuals only to rewrite them in the next PR would add churn with no member benefit.
- **Combining all Game sub-views or all Analyze views into single monolithic slices:** Game spans four distinct editors (`Symbols`, `Reels`, `Paytable`, `Paylines & Win Rules`) and Analyze spans nine views across five source files. Keeping them as focused slices with disjoint file ownership keeps each PR reviewable, unlocks parallel builds after Slice 1, and preserves crisp 1-to-1 mockup verification.
- **Lifting all stage UI state (Analyze reports, Export readiness, Fit sessions, Live generation) into `StudioDraft`:** Putting ephemeral server responses and view selections into `StudioDraft` would bloat draft state and couple unrelated stages. Per-stage persistent `<StageInspector>` portals inside `StudioShell` achieve a single right `<aside>` across desktop and phone while keeping stage state local and preserving pending edits across stage switches.

## Risks

- **Header crowding at `1100px` condensed and `320px` phone widths:** Adding compact draft controls alongside `studio-navigation/4`'s inline stage tabs and utility panels risks wrapping or horizontal overflow. Slice 1 follows approved R1 ([1.html](mockups/studio-visual-fidelity/1.html), Decision 6), collapsing Undo/Redo/Draft to 32px icon controls at `>= 1100px` condensed and using a single `Draft` sheet trigger on `<= 640px` phones, verified with explicit `1100px` (40-char name + 5 panels) and `320px` zero-overflow assertions.
- **E2E selector churn when moving `Overview` first and relocating `Save draft` / `History`:** Seventeen Studio 1.x Playwright specs invoke `Undo`, `Redo`, `Save draft`, `Saved history`, or assume `Symbols` is the initial Game tab, including `narrow-phone` journeys where controls move into the phone Draft sheet. Slice 1 keeps exact accessible button names, adds shared Playwright helpers, and updates all affected specs in the same PR so CI stays green.
- **Overlap with in-flight work (`studio-navigation/4`, `generation-scale/3`, PR #231):** Slice 1 explicitly depends on `studio-navigation/4` and Slice 9 explicitly depends on `generation-scale/3` so neither collides with running builds; Slice 1 will also rebase onto PR #231 if it merges first.
- **Loss of persisted controls that mockups omit:** Mockups are illustrative and omit advanced settings like bounded fit min/max, symbol delete/remap, draw-source selection, paytable increment, and full provenance digests. Every slice explicitly keeps those controls reachable via compact secondary disclosures rather than deleting them.
