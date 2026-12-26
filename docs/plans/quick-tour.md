# Studio 1.x Quick Tour and Welcome Tour Prominence

**Status:** complete
**Area:** Emotiona

Proposed on Dec 17, 2026 following the Quick Tour and Welcome Screen brainstorm. Builds directly on the completed [Studio 1.x interactive guided tour](studio-tour.md) engine and [Studio Generation live demo dashboard](generation-demo-dashboard.md). Slice 1 merged in `#284`.

[Planning index](../plans.md) · [Studio 1.x interactive guided tour](studio-tour.md) · [Studio Generation live demo dashboard](generation-demo-dashboard.md)

**Goal** Give time-constrained visitors (such as recruiters and hiring managers) a polished **~50-second Guided Quick Tour** across all six Studio 1.x stages—including one signature live Generate click and both Export Readiness and Round Replay—while elevating **Quick Tour** (`Guided · ~50s`) and **Full Tour** (`Interactive · ~10m`) as the balanced hero calls to action on the Welcome screen across desktop and mobile widths.

## Why

The existing Studio 1.x guided tour ([studio-tour.md](studio-tour.md)) covers 51 interactive leaf steps across 6 stages plus transition bridges (~8–12 minutes end-to-end). That hands-on walkthrough is ideal for learning every control, but too long for a first-time visitor or recruiter who wants a 30–60 second overview of what Emotiona Studio can do.

Meanwhile, the Welcome screen in [host.tsx](../../apps/emotiona/studio/src/studio/host.tsx) places **Take the tour** as a plain secondary button next to **Quick start** with no time expectation, making it hard to tell whether the tour takes 30 seconds or 10 minutes.

## Decisions

1. **Positioning split — Guided Quick Tour (~50s) vs. Interactive Full Tour (~10m):**
   - **Quick Tour** (`launchId: "quick"`) is a Next-driven **Guided** highlight reel across all six stages (`Game → Targets → Optimize → Generate → Analyze → Export`) targeting ~50 seconds total. Each step displays explicit progress and estimated time remaining (`Quick tour · Step X of 8 · ~Ys left`).
   - **Full Tour** (`launchId: "full"`) remains the hands-on **Interactive** walkthrough (~10 minutes).
   - Both tours run inside the existing isolated `surface: "tour"` Orchard Free Spins sandbox with ephemeral server jobs and zero impact on personal drafts, storage, or Run history. (Dec 17, 2026)
2. **Two crisp interactive beats (Generate + Analyze) and a two-step Export finale:**
   - Steps 1–3 (`Game › Overview`, `Targets`, `Optimize`) are zero-friction `explain` steps (`allowTargetInteraction: true` so curious visitors can still click around).
   - Step 4 (`Generate · Start search`) is an `action` step (`autoAdvance: true`, with a quiet `Skip step` fallback): clicking **Start search** unlocks Web Audio, runs the live ephemeral 512-seed Rust search, and advances straight into Step 5 (`Generate · Live discovery cockpit`), which triggers `generate:replay` so payout vessels saturate with harmonic chimes and the 48-cell seed matrix streams live.
   - Step 6 (`Analyze › Distribution`) is a 1-click `action` step (`autoAdvance: false`, targeting `[data-tour="analyze-metric-switch"]`) letting visitors switch to **Chance** or **Variance** to watch exact payout bands re-scale immediately.
   - Step 7 spotlights `Export › Readiness` (cryptographic & math verification checks), and Step 8 spotlights `Export › Round replay` (replaying a recorded Free Spins round from the frozen package).
   - The Quick Tour wrap-up card offers **Take Full Interactive Tour (~10m)** (`onLaunchChange("full")`), **Explore demo sandbox**, **Return to my game** (when applicable), and **Back to welcome**. (Dec 17, 2026)
3. **Approved Option A Welcome Screen hero & `?` Help popover:**
   - Promote a dedicated two-button tour row at the top of the Welcome hero ([1.html](mockups/quick-tour/1.html)): **Quick Tour** (`Guided · ~50s` pill) as the primary mint-teal hero button with a subtle periodic diagonal sheen sweep and ambient glow (disabled under `prefers-reduced-motion: reduce`), paired beside **Full Tour** (`Interactive · ~10m` pill) in elevated dark glass.
   - Place **Quick start** and **Reopen draft** cleanly in a quiet secondary workspace row underneath a hairline divider, keeping all three actions (`Quick Tour`, `Full Tour`, and `Quick start`) comfortably inside the viewport on `320×640` phones with zero horizontal overflow.
   - Surface **Quick Tour** (`Guided · ~50s`) and **Full Tour** (`Interactive · ~10m`) at the top of the `?` Help popover ([workflow-help.tsx](../../apps/emotiona/studio/src/studio/workflow-help.tsx)) in both idle and active tour states. (Dec 17, 2026)
4. **Generate chimes default on with two-tier quota & saturation cues:** Default Generate discovery chimes to **on** (`localStorage.getItem("emotiona:generation-chimes") !== "off"`, superseding [generation-demo-dashboard.md](generation-demo-dashboard.md) Decision 3's off-by-default setting), unlock Web Audio on **Start search** and **Play / Replay** user gestures, play a softer crisp chime (`gain: 0.042, duration: 0.26s`, no playback pause) as vessels clear their minimum quota line, and reserve the brighter full harmonic chime + 460ms milestone hold for bucket saturation. (Dec 17, 2026)
5. **Genetic Algorithms explored separately:** Adding a live Genetic Algorithm mode/visualization to Studio 1.x is tracked in its own brainstorming thread; Step 3 (`Optimize`) is authored cleanly so a future GA beat can plug in without restructuring the Quick Tour engine. (Dec 17, 2026)

## Proposed architecture and shared contracts

- **`apps/studio/src/tour-v1/signals.ts`:** Extend `TourLaunchId` to `"quick" | "full" | Stage | TourLeafId`.
- **`apps/studio/src/tour-v1/quick-tour.ts`:** Define the 8 ordered Quick Tour steps (with per-step estimated seconds remaining, `allowTargetInteraction: true` on explain steps, live Generate `Start search` action step + `generate:replay` cockpit step, and shared helper hooks reused from `generate-tour.ts` / `export-tours.ts`).
- **`apps/studio/src/tour-v1/catalog.ts`:** Handle `"quick"` in `isTourLaunchAvailable` and `compileTour`, formatting breadcrumbs as `Quick tour · Step N of 8 · ~Xs left` and appending the Quick Tour wrap-up card (`id: "tour-quick-complete-wrapup"`).
- **`apps/studio/src/tour-v1/controller.tsx`:** Support Quick Tour wrap-up choices (including **Take Full Interactive Tour (~10m)** via `onLaunchChange("full")`) alongside the existing Full Tour wrap-up choices.
- **`apps/studio/src/studio-preview/host.tsx` & `shell.css`:** Render the approved Option A hero layout (`.studio-welcome-tours`, `.studio-welcome-tour-quick` with sheen/glow gated on `prefers-reduced-motion: no-preference`, `.studio-welcome-tour-full`, `.studio-tour-pill`, and `.studio-welcome-builder`) with desktop and `<= 760px` / `320×640` responsive tuning.
- **`apps/studio/src/studio-preview/workflow-help.tsx` & `workflow-help.css`:** Render **Quick Tour** (`Guided · ~50s`) and **Full Tour** (`Interactive · ~10m`) actions at the top of the `?` Guided tours popover.

## Slices

### Slice 1: Quick Tour (~50s), Option A Welcome hero prominence, and Help menu integration

- **Status:** merged in #284
- **Merge:** after testing
- **Depends on:** studio-tour/5, generation-demo-dashboard/4

Shipped the 8-step Guided Quick Tour (`launchId: "quick"`, `Quick tour · Step N of 8 · ~Xs left`) across all six Studio 1.x stages—pairing zero-friction `Next` highlights (`Game › Overview`, `Targets`, `Optimize`) with a live Generate **Start search** click into the choreographed vessel/matrix simulation (reusing the run immediately via `sandbox-run.ts`), a 1-click **Chance / Variance** metric switch in `Analyze › Distribution`, a two-step Export Readiness + Round Replay finale, and a wrap-up CTA into the Full Interactive Tour; elevated **Quick Tour (`Guided · ~50s`)** with a reduced-motion-safe sheen sweep beside **Full Tour (`Interactive · ~10m`)** on the Welcome hero and at the top of the `?` Help popover (keeping `Quick Tour`, `Full Tour`, and `Quick start` inside `320×640` mobile viewports with zero horizontal overflow); and defaulted Generate discovery chimes to on with Web Audio unlock on **Start search** / **Play** plus two-tier softer quota-met and brighter saturation chimes.

Rules:

- Keep `Quick Tour`, `Full Tour`, and `Quick start` visible in viewport with zero horizontal overflow at `320×640` phone widths, and gate the Quick Tour sheen/glow keyframes strictly behind `@media (prefers-reduced-motion: no-preference)`.
- Keep `playBucketChime(frequency, offsetSeconds = 0, options?)` backward-compatible for callers omitting `options`, and default Generate chimes to on (`localStorage.getItem("emotiona:generation-chimes") !== "off"`) with gesture unlock on Start search and Play/Replay.
