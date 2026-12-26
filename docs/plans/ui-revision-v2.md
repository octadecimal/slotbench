# UI Revision v2

**Status:** complete
**Area:** Scenaria

On Dec 21, 2026 the owner chose Workbench in the pane layout study and
directed the plan and all its slices to merge on green. This explicit
instruction replaces the usual hands-on testing and approval pause for
these PRs. Build records the slice pick after this plan merges.

[Planning index](../plans.md)

Pull request numbers below 200 in this plan belong to [the old repository](https://github.com/octadecimal/scenaria).

**Goal** An artist can find an earlier prompt in a busy project, compare
its results on a large canvas and tell which artwork is in the saved scene
before making a change.

## Why

At `dc256eb`, [Workspace](../../apps/scenaria/studio/Workspace.tsx) gives Chat the
space left under Project and Hierarchy in a 296 px column.
[LiveScene](../../apps/scenaria/studio/live/LiveScene.tsx) puts job controls, the
composer, local trial and every saved comparison above the event list.
Scrolling past the same controls to find an older prompt gets harder with
every comparison. A warning can outlive the page containing its prompt.

The synthetic study exercised 66 entries and four comparisons. Workbench
kept the scene between conversation and selection details, with 756 px
of canvas at a study width of 1,524 px. Its fixed 840 px height, simulated
saves and invented metadata limit what the study proves. Check the actual
editor at shorter heights and verify persistence separately.

## Decisions

1. **A · Workbench** (owner, Dec 21, 2026). Give Chat the full left pane,
   keep Scene in the center and put Layers above contextual controls in the
   right Inspector. Let artists collapse panes and sections to reclaim room
   and reveal advanced controls on demand.
2. **Visual fidelity** (owner, Dec 21, 2026). Give each builder the
   Workbench mockup as a reference and match it as closely as possible,
   aiming for a perfect visual match.
3. **Conversation data** ([#124](https://github.com/octadecimal/scenerra/pull/124)).
   Preserve raw Chat openings and cursors, order combined pages by sequence,
   key comparisons by receipt action ID, and attach warnings by job and issue
   ID. Use explicit project data to classify phases. Build approval closes
   Concept, and later activity for that job belongs to Build. Candidate
   responses use the frozen Original as the base and the completed result as
   artwork. Track method availability, what the artist is viewing, saved
   results, and the artwork in the scene independently. Derive the live
   marker from the target's current variant.
4. **Warning and thumbnail presentation** ([#130](https://github.com/octadecimal/scenerra/pull/130)).
   Keep one warning description target per comparison method and move its
   text to Apply during that method's review. Share thumbnails across panes
   and Find. Load visible variants, deduplicate by variant, bound active
   requests and cache retention, and cancel when the variant leaves view or
   the session ends.
5. **Review controls and focus** ([#132](https://github.com/octadecimal/scenerra/pull/132)).
   Keep review actions and their single accessible warning outside the
   scrolling Inspector, with space reserved beneath the narrow overlay.
   Show what is viewed, the saved Original, and what is in the scene
   independently. Display recorded method metadata. Keep the selected layer
   visible when its list contracts. Move keyboard focus into review on
   Compare and back to Scene on Apply while the save is pending.
6. **Cross-pane navigation and coverage** ([#133](https://github.com/octadecimal/scenerra/pull/133)).
   Navigate using saved action, layer and job IDs. Preserve active review and
   draft state, and explain unavailable targets without choosing another
   result. Keep both the Saffron Quay fixture and the independent paged-warning
   regression as Workbench integration coverage.

## Workbench visual reference

Apply Decision 2 throughout. Give each builder and reviewer the local HTML
linked from their slice. Open it offline before work and again during review.
Each copy contains the same study so later slices keep their reference
when an earlier slice retires its copy. Compare the product inside
`#stage`. Exclude the study frame, guide, annotations and notes.

- Match the single 48 px app bar, brand, project name, toolbar, save status
  and panel toggles. Start with 392 px Chat and 328 px Inspector, 46 px
  pane headers, 7 px dividers with centered grips and 44 px collapsed rails
  with vertical labels, icons and context. Use a dotted 18 px canvas grid,
  centered artwork, 16 px side insets and the compact Scene status row.
- Match the Ember palette and contrast. Use canvas `#1d1a19`, chrome
  `#2a2624`, cards `#34302d`, wells `#211e1c`, raised surfaces `#443e3a`,
  text `#fffaf5` and orange `#ff8a2b`. Keep warning yellow `#ffd95e`, blocked
  pink `#ff8fa1` and preview cyan `#7fdcf0` distinct, with text and icons.
- Follow the Inter and Segoe UI font stack, 14 px type on 21 px lines,
  15 px pane titles, 13 px semibold button text, 32 px buttons and layer
  rows, 28 px compact buttons, and 18 and 14 px rounded stroke icons.
  Match spacing, radii, weight, line wrapping, shadows, 2 px focus outlines
  and the hover, pressed, disabled, expanded and selected states.
- Reproduce the attention strip, search results with highlighted matches,
  filter pills, sticky phase labels, dashed update folds, prompt bubbles,
  status chips and pinned composer. Match the 30 px thumbnail strip, 44 px
  search previews and 58 px method thumbnails. Preserve the orange live
  marker, cyan preview border, labeled split with handle, disclosures and
  pinned review controls.

For each UI slice, capture the reference stage and corresponding real
editor surface in the same browser at the same scale, fonts, stage size,
selection and interaction state. Set the actual stage width accounting
for study padding. Compare at 1,524 × 840, 1,000 × 840 and 700 × 840.
Use the additional viewport checks below to exercise flexible heights.
Compare relevant states side by side or overlaid, measuring pane bounds,
bar, headers, dividers, rails and control sizes in CSS pixels against the
reference. Cover reset, Find and expanded pair (steps 1–2), both previews
and 2× scene (3–5), details (6), collapse and restore (7–8) and return
to latest (9) across the owning slices. Repeat the complete sequence in 5.
For the data-only slice compare fixture content and states directly.

Fix avoidable differences and recapture before delivery. Include the
compared states, measurements and any remaining differences with reasons
in each PR. Allow only the study exclusions above, invented data or
metadata, and adjustments required by live behavior, accessibility or
available space. Preserve the real scene aspect ratio and controls.

## Proposed design and integration

Decision 1 changes [D3](../scenaria/design/README.md#design-references) only in the
editable scene. Keep project identity in the header, the existing viewport,
selection, resizing, history and comparison behavior, and the expanded
plan before layers exist. Leave Home, concept review, build progress and
other workspace callers intact. Implement the expandable Chat entry part
of D24. History grouping, selective revert and branching remain separate.
The study's exploratory interactions and the thresholds below are proposed
implementation defaults. Merging this plan adopts them for these slices.
Only choices confirmed by the owner appear under Decisions.

Before implementation, fetch `master` and check the merged editor and
comparison paths against [workspace](workspace.md) slices 1, 13, 16 and 20
and [prompted redesign](prompted-redesign.md) slices 4a, 5 and 7. Check
active work and open PRs again. No competing redesign change was pending
at `dc256eb`. Let overlapping editor or test changes
land first and recheck their contracts. Leave workspace/21a and workspace/22
with their owners, including artist acceptance. Preserve the gates on
prompted-redesign/4 and prompted-redesign/6. Neither those choices nor
artist review blocks this work. Retain independent local API and worker
opt-ins and deny the trial paths on hosted systems.

Slices 1 and 2 can start together. Slice 3 uses both and establishes one
comparison presentation for Chat and Inspector. Slice 4 uses that shared
interface to place review controls and warnings. Slice 5 connects navigation
and verifies the whole journey. Keep the scene controller, project session
and Chat history as the sources of truth. Clear editor display state with the
project or account, including on access loss. No new service, persisted
preferences, schema changes, generation routes, job semantics or deployment.

Use focused failing tests before behavior changes and preserve existing
coverage through refactors. For each slice run the repository plan and
mockup checks, lint, typecheck, unit tests, build and affected browser
journeys. Check UI changes in a working synthetic preview. Use CI for full
browser and applicable packaged recovery checks. Share only synthetic data.

Use 1,524 × 840, 1,440 × 900, 1,280 × 720, 1,000 × 720 and 700 × 720 for
the layout and integrated checks. Keep the busy story reproducible from
the test fixture after the study retires. For browser coverage mount editor
components with fixture adapters under `apps/scenaria/tests/browser`, following the
`chat-issues.tsx` pattern. Keep those adapters out of the shipped editor.

Use Tab and Shift+Tab to reach controls, Enter or Space to toggle sections,
and Left/Right or Home/End to adjust focused separators by step or to
their limits. Expose the current value and range. Support `[` for Chat,
`]` for Inspector and `/` for Find. Never intercept typing, composition,
modified shortcuts or keys handled by a field or dialog. On collapse,
focus the surviving toggle if focus would be hidden. On return, restore
the invoking control, falling back to the relevant rail or Scene heading
if the original control is gone.

## Slices

### Slice 1: Make room for the scene

- **Status:** merged in #126
- **Merge:** on green
- **Depends on:** workspace/16, workspace/20

The editable scene uses Workbench, with full-height Chat on the left and
Layers above Placement and contextual controls in the right Inspector.
Both panes resize or collapse into rails. Narrow views keep one pane open
and use an overlay below 760 px.

Rules:

- Keep the editable scene's bar, pane headers, dividers, rails and art
  area aligned with Decision 2. Preserve the scene's actual aspect ratio.
- Keep pane body state mounted when hiding a pane. Restore focus and
  preferred widths on return. Leave the pre-layer plan in its workspace.
- Use the Chat and Inspector header, scroll body and footer slots.
  Keep a Scene action slot available when the Inspector closes.
- Reveal the Inspector for conflict recovery, History and artwork review.
  Retain Placement's folded state across selection and review changes.
- Let fields handle Escape. Outside fields, close the overlay first, exit
  concept or candidate review next, then move up the editable layer tree.
  Escape keeps cutout inspection and its marks active.
- Show action errors in the visible Inspector, Chat or Scene without opening
  a pane or repeating the alert.
- Before posting a comparison, let a same-revision scene refresh finish and
  recheck the target and prompt.

### Slice 2: Reconstruct a long conversation from project data

- **Status:** merged in #124
- **Merge:** on green
- **Depends on:** workspace/13, prompted-redesign/5, prompted-redesign/7

The [conversation projection](../../apps/scenaria/studio/live/conversation.ts) joins
paged Chat, saved comparisons, and the target's current artwork. The
[synthetic Workbench story](../../apps/scenaria/tests/workbench-fixture.ts) reproduces the
offline study's prompt order, four targets, and initial and reviewed method
states, with the study's layer bounds and three conversation phases.
Tests cover 66 logical entries from 70 raw rows, 50 + 20 cursor paging,
and a separate adjacent-opening boundary.

Rules:

- Keep raw Chat openings and cursors intact. Order the combined pages by
  sequence, key comparisons by receipt action ID, and attach warnings by
  job and issue ID.
- Keep method availability, viewed method, saved result, and the scene's
  live artwork independent. Derive the live marker from the target's
  current variant and classify phases only from explicit project data.
- Close Concept with the build approval. Classify later activity from the
  same job as Build. Candidate responses carry the frozen Original as
  their base and the job result as their artwork.

### Slice 3: Find and inspect prompts in Chat

- **Status:** merged in #130
- **Merge:** on green
- **Depends on:** Slice 1, Slice 2

Workbench Chat now puts attention, Find, and filters above the conversation
and keeps the selected prop's draft and eligible trial controls in the
footer. The timeline folds routine updates and expands prompts and paired
methods. The busy fixture and private synthetic API journey cover paging,
reconnect, targeting a warning, and reviewing an older prompt after reload.

**Changes for members** Find, filters and an attention strip lead directly
to earlier work. The composer stays at the bottom while messages scroll.

Rules:

- Keep one history reader for earlier pages and reconnect gaps. Project
  ordered entries from loaded rows and include all saved comparison
  receipts in Find. Preserve the reading position while entries load.
- Keep method status and recovery controls on their Chat card. Use one
  warning description per method and move it beside Apply during review.
- Share thumbnails across Chat, Find, and saved artwork. Fetch visible
  variants only, deduplicate work, limit concurrent loads, and release
  obsolete work and session data.

### Slice 4: Keep the review decision in view

- **Status:** merged in #132
- **Merge:** on green
- **Depends on:** Slice 3

The Scene labels Original and candidate artwork and names the target in
the preview status. Inspector shows the saved comparisons, each method's
state, and recorded workflow and job details. The review controls pin to
Inspector and move to Scene when Inspector is hidden.

**Changes for members** Scene labels distinguish current artwork from an
unapplied preview. Method details open on demand. Apply and Keep original
stay within reach even with the Inspector closed.

Rules:

- Derive saved, viewing, blocked and in-scene states from the shared
  comparison projection. Show workflow and job identifiers from the receipt.
- Keep one set of review controls and the active warning outside the
  Inspector scroller. Reserve space below a narrow overlay when the
  controls move to Scene.
- Preserve review settings across method switches and pane changes. Keep
  preview and Keep original read-only. Apply uses the guarded candidate
  action and a sibling requires explicit Restore Original.

### Slice 5: Connect Chat, Layers and the active review

- **Status:** merged in #133
- **Merge:** on green
- **Depends on:** Slice 4

Saved comparisons link Chat and Inspector by their recorded action, layer, and
method IDs. The Saffron Quay demo exercises the connected Workbench in the
real editor with synthetic artwork and 66 projected Chat entries.

**Changes for members** Method details opens the matching comparison in
Inspector. Show in Chat returns to the saved group or method. Both work when
only one pane fits and preserve the active preview and draft.

Rules:

- Reveal the exact destination, open its ancestors and move focus to it.
  Explain unavailable targets without redirecting to a different comparison.
- Keep navigation read-only and preserve selection during review. Compare
  requires the selected layer and Original, and Keep original leaves the
  saved artwork in place.
- Exercise the full Workbench journey across the supported viewport sizes.
  Keep the API warning reload with 50 later messages independent of the demo.

## Considered and set aside

Stage gave the widest study canvas during comparison, but a review tray
changes where artists make decisions. Threads splits the conversation
and needs subject identity absent from many events. Either direction or
another material departure requires separate owner direction. Defer
project-wide search and new metadata until supported by the data model.
