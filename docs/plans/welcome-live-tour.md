# Consolidated Live Tour on Welcome and Help

**Status:** complete
**Area:** Emotiona

Proposed and completed on Dec 18, 2026 in #311 (`d09cbc9`, with autoplay test follow-up in #322) to update the Studio Welcome screen hero, Feature Showcase stage link, and `?` Help popover for the consolidated hands-free Live Tour. Supersedes the dual Quick/Full tour presentation in [quick-tour.md](quick-tour.md) while keeping `tour-v1/catalog.ts` and `tour-v1/controller.tsx` untouched for zero merge conflicts with the parallel tour auto-advance work. The `~3m` duration badges and desktop stage trail were subsequently updated to `~2m` and the Playtest-first sequence in [Impact-first Studio 1.x Live Tour (~2m)](live-tour-resequence.md) (#377).

[Planning index](../plans.md) · [Studio 1.x Quick Tour and Welcome Tour Prominence](quick-tour.md) · [Feature showcase on Welcome and Sign-in](feature-showcase.md) · [Impact-first Studio 1.x Live Tour (~2m)](live-tour-resequence.md)

**Goal** Replace the dual `Quick Tour (~50s)` and `Full Tour (~10m)` buttons on Welcome and in the `?` Help popover with the approved **Option B Hands-free Tour card** (`Start live tour`, `Live in Studio · ~3m`) and consolidated `?` Help menu (`Start live tour` / `Restart live tour` above the 6 stage jumpers), and align the Feature Showcase card link copy to `Start tour here →`.

## Why

The hands-free auto-advancing tour is being consolidated into a single ~3-minute live walkthrough across all six stages (`Game → Targets → Optimize → Generate → Analyze → Export`). Keeping separate **Quick Tour (`Guided · ~50s`)** and **Full Tour (`Interactive · ~10m`)** buttons on Welcome and in `?` Help splits attention, shows outdated timing, and uses "Watch"-adjacent framing rather than signaling a live, interactive in-app walkthrough.

## Decisions

1. **Approved Option B Welcome Tour Card (approved `docs/plans/mockups/welcome-live-tour/1.html`, removed after merge):**
   - Render a dedicated frosted-glass `.studio-welcome-tour-card` inside `.welcome-copy` featuring the `Hands-free Tour` eyebrow (with glowing mint live dot), `Live in Studio · ~3m` pill badge, concise body copy (*"Drives a real game across all 6 stages inside Studio. Pause, step back, or take over anytime."*), desktop 6-stage trail (`Game › Targets › Optimize › Generate › Analyze › Export`, hidden at phone widths), and full-width mint sheen primary button with a virtual-cursor icon: **Start live tour →** (`data-tour="welcome-live-tour"`, launching `"quick"`).
   - Keep **Quick start** and conditional **Reopen draft** cleanly in `.studio-welcome-builder` underneath a hairline divider, keeping both **Start live tour** and **Quick start** 100% inside the `320×640` mobile viewport with zero horizontal overflow. (Dec 18, 2026)
2. **Aligned secondary tour entry points:**
   - Update Feature Showcase's Welcome-only card CTA in [feature-showcase.tsx](../../apps/emotiona/studio/src/showcase/feature-showcase.tsx) from `Tour this stage →` to `Start tour here →` while keeping the `apps/studio/src/showcase/` public-bundle isolation boundary intact.
   - Consolidate [workflow-help.tsx](../../apps/emotiona/studio/src/studio/workflow-help.tsx) to a single top primary CTA (`Start live tour` / `Restart live tour` with virtual-cursor icon and `Hands-free · ~3m` pill) plus a brief subnote and `Jump to a stage` heading above the 6 collapsible stage jumpers. (Dec 18, 2026)
3. **Zero runtime dependency on `tour-v1` auto-advance branch:**
   - Wire both **Start live tour** triggers directly to `startTour("quick")`, leaving `tour-v1/catalog.ts`, `tour-v1/controller.tsx`, and `tour-v1/quick-tour.ts` untouched so this PR merges cleanly in either order with the hands-free auto-advance tour branch. (Dec 18, 2026)

## Proposed architecture and shared contracts

- **`apps/studio/src/studio-preview/host.tsx` & `shell.css`:** Replace `.studio-welcome-tours` (`Quick Tour` + `Full Tour`) with `.studio-welcome-tour-card` and its responsive desktop/`<= 760px`/`<= 375px` rules while preserving reduced-motion gating on the sheen/glow keyframes.
- **`apps/studio/src/showcase/feature-showcase.tsx`:** Change the Welcome card stage-tour button text to `Start tour here →`.
- **`apps/studio/src/studio-preview/workflow-help.tsx` & `workflow-help.css`:** Replace the dual Quick/Full top buttons with the single `Start live tour` / `Restart live tour` CTA (`Hands-free · ~3m`), concise subnote, and `Jump to a stage` label above the existing `tourCatalog` stage list.

## Slices

### Slice 1: Option B Welcome Live Tour card, Showcase copy alignment, and consolidated Help popover

- **Status:** merged in #311
- **Merge:** on green

Replaced the dual Quick/Full tour buttons on Welcome (`apps/studio/src/studio-preview/host.tsx`, `shell.css`, `icons.tsx`) and in `?` Help (`workflow-help.tsx`, `workflow-help.css`) with the approved Option B `.studio-welcome-tour-card` (`Start live tour`, `data-tour="welcome-live-tour"`, reduced-motion-gated glow/sheen keyframes, zero horizontal overflow and full `320×640` fit for both `Start live tour` and `Quick start`) and consolidated `Live tour` Help popover (`Start live tour` / `Restart live tour`, subnote, and `Jump to a stage` above `tourCatalog`), updated Feature Showcase's Welcome CTA (`apps/studio/src/showcase/feature-showcase.tsx`) to `Start tour here →` while preserving `apps/studio/src/showcase/` bundle isolation, updated unit and Playwright suites (`workflow-help.test.tsx`, `feature-showcase.test.tsx`, `studio-welcome.spec.ts`, `studio-tour.spec.ts`, plus autoplay test alignment in #322), and removed the shipped mockup `docs/plans/mockups/welcome-live-tour/1.html`. Duration badges (`~3m` → `~2m`) and the desktop stage trail were subsequently evolved in [live-tour-resequence.md](live-tour-resequence.md) (#377).

Rules:

- Keep both `Start live tour` and `Quick start` 100% inside the `320×640` phone viewport with zero horizontal overflow, and gate the primary sheen/glow keyframes strictly behind `@media (prefers-reduced-motion: no-preference)`.
- Keep all Welcome, Showcase, and Help UI copy free of em dashes, and keep `apps/studio/src/showcase/` isolated from Studio/tour modules.
