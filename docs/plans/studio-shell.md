# Studio workspace and integration

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Connect the six stages in one responsive workspace and prove the first complete journey.

## Why

The approved studies share selection and a utility panel. Integration needs one owner for navigation, state and the transition from existing games.

## Decisions

1. Use one freely navigable guided workspace. Optimization is optional. (2026-12-15)
2. Prove a small editable reel game through Targets, Generate, Analyze and Export early in 1.x. (2026-12-15)
3. Preserve original saves and public access during migration. (2026-12-15)
4. Offer an opt-in preview as each editor becomes usable, before the whole journey is complete. (2026-12-15)
5. The first playable milestone uses editable 5×3 Lines and both range and exact payout targets. Keep scatter and Free Spins for later 1.x slices. (2026-12-15)
6. Keep selection, game mode, and panel layout out of draft revision history. Apply each complete editing gesture as one revision, including its dependent changes. (2026-12-15, [#169](https://github.com/octadecimal/emotiona/pull/169))
7. Round playback renders recorded events, including credited awards and accepted positions when present. It never recomputes wins or fills gaps in a trace. Keep forced scenario grids explicitly labeled and separate from generated rounds. (2026-12-15, [#177](https://github.com/octadecimal/emotiona/pull/177))
8. Keep default entry reversible independently of stored data. Authenticate legacy conversion again at commit time and write each confirmed conversion as a new private draft. (2026-12-16, [#215](https://github.com/octadecimal/emotiona/pull/215))

## Preview contract

Each editor slice owns its preview registration and tests. Enable the editor as soon as it works against a real validated draft with its required capabilities. Do not wait for Slice 3. Keep the existing Studio as default until migration checks pass. Show a clearly labeled opt-in entry when the first editor is ready and a way back. Opt-in is local to the viewer and never travels in a public link. Keep unfinished tools unavailable even by direct URL. Fixtures and simulated checks remain test-only. Never accept a client flag as authorization.

Until revision storage is available, label changes as session-only and warn before discarding them. Never write preview data into a legacy save. Test opt-in and return, one available editor beside an unfinished neighbor, direct links, narrow screens and rollback of a capability with unsaved input. A preview cannot offer real downloads until the server gate passes.

## Slices

### Slice 1: Workspace and history

- **Status:** merged in #169
- **Depends on:** studio-foundation/1
- **Merge:** on green

Added the [Studio preview shell](../../apps/emotiona/studio/src/studio/shell.tsx) with capability-aware navigation, five utility panels, shared selection and grouped draft history. An isolated test registry exercises the #165 Lines vectors. The existing Studio remains the default while the production registry awaits a validated editor.

Rules:

- Register each editor with its required capabilities and a validated starting draft. For an unavailable stage in a direct link, try the remembered stage, then the starting source’s default, then the first ready stage. Preserve any open draft across capability changes and browser Back and Forward within the tab. [Desktop UX slice 24](studio-desktop-ux.md#slice-24-section-links-and-browser-history) sets what each history entry restores.
- Open Quick start in Targets and custom creation or templates in Game when those stages are ready. Remember only the starting source and last stage in the viewer's tab. Warn before discarding session-only edits.
- Keep selection, game mode and panel layout out of draft revision history. Apply each complete editing gesture as one revision, including its dependent changes.
- Associate estimates with the revision they describe. Keep snapshot and job identities in the services and editors that own them. Keep the test registry outside release entry points.

### Slice 2: Round player

- **Status:** merged in #177
- **Depends on:** Slice 1, studio-foundation/3
- **Merge:** on green

Added the [round player](../../apps/emotiona/studio/src/round-player/player.tsx) with keyboard seeking, step and speed controls, pause, restart and reduced-motion support. The isolated Studio preview replays a selected golden trace offline and shows the intermediate credits and final total.

Rules:

- Render recorded events, including credited awards and accepted positions when present. Reject gaps in the event sequence and inconsistent totals. Never recompute wins.
- Keep natural, selected, weighted, scenario and automatic sources typed. Mark forced scenario grids explicitly and keep them separate from generated rounds.
- Keep fixtures outside production registration and leave source selection to the owning editor or service.

For seeded playback, producers that capture accepted cells can pass the optional
\`recordedAwards\` object alongside \`round\` to \`readPlayback\`. Key each entry by the
unique \`award-applied\` payload ID from that same round. For example,
\`{ "base-pay": { gridSequence: 7, positions: [[2, 1], [4, 0]] } }\` records two
cells on reveal 7. Use the most recent \`grid-revealed\` sequence preceding the
credit and supply distinct, zero-based \`[reel, row]\` pairs within its grid. Omit an
entry when the producer captured no accepted cells for that credit. The player
highlights the supplied cells while displaying the matching credit. The overlay
is a Studio playback input outside the seeded round envelope.

### Slice 3: First complete journey

- **Status:** merged in #210
- **Depends on:** studio-game/3, studio-game/5, studio-generation/4, studio-analysis/1, studio-export/3, studio-experiments/1
- **Merge:** on green

The opt-in preview offers [Pocket Lines](../../apps/emotiona/studio/src/model/pocket-lines.ts), a small editable 5×3 game with range and exact targets. Members can save a draft, generate from its frozen game and targets, open the selected result in Analyze, and download and replay a Verified package. The [browser journey](../../apps/emotiona/studio/e2e/studio-lines-journey.spec.ts) reopens the download with the Rust consumer and checks the original public reader on desktop and at 320px.

Rules:

- Keep the direct path from Targets to Generate available with optimization optional.
- Keep a run bound to its frozen definition and exact allocation through Analyze, Export and replay. Show how the frozen game and payout plan compare with the current draft, including when comparison is unavailable. Draft edits leave the frozen evidence intact.
- The server refuses Verified export when coverage is incomplete or the retained artifacts are missing, corrupt or no longer match the selected digests. The consumer independently reopens the released archive, checks its totals and replays its serialized rounds.

### Slice 4: Migration and default entry

- **Status:** merged in #215
- **Depends on:** Slice 3, studio-foundation/4, studio-experiments/2, studio-game/7
- **Merge:** on green

Studio opens the Lines workspace by default, with explicit entries at `/studio/0` and `/studio/1`. Existing game links open with their original readers, tour and help. Compatible 5×3 Lines configurations offer a [conversion preview](../../apps/emotiona/studio/src/legacy-conversion/conversion-dialog.tsx) with exact converted awards and gaps before making a private copy. The [browser journeys](../../apps/emotiona/studio/e2e/studio-migration.spec.ts) cover original results, unreadable drafts, public access and revocation, independent copies, and routing rollback at desktop and 320px widths.

Rules:

- Confirm the conversion from stakes per payline to total wager. Preserve supported rules, relative cell weights and cyclic stop order and origin. Review starter payout targets before generating.
- Recheck the account, source access and reviewed revision in the same transaction that creates the private draft. Keep original configurations and results readable through their stored versions.
- Roll back the default by building with `VITE_STUDIO_DEFAULT=0`. Keep the same API and storage, and keep both explicit entries and saved links available.

### Slice 5: Guidance and full workflow

- **Status:** merged in #219
- **Depends on:** Slice 4, studio-optimize/4, studio-analysis/3, studio-experiments/3, studio-export/4, studio-features/4
- **Merge:** on green

Added stage-specific [help](../../apps/emotiona/studio/src/studio/workflow-help.tsx), workflow commands and the synthetic Pocket Free Spins starter. The [full browser journey](../../apps/emotiona/studio/e2e/studio-full-workflow.spec.ts) fits and undoes a candidate, resumes a saved search, inspects a recorded feature entry, adopts an award on a saved fork, and reopens the original Verified archive with the Rust consumer. The [feature export journey](../../apps/emotiona/studio/e2e/studio-feature-export.spec.ts) checks ordered grid actions, credited awards and parity with the retained trace. The [future guided tour](../emotiona/studio-design/guided-tour.md) has its own design.

Rules:

- Keep examples separate from saved games and contextual help separate from the future guided tour. Studio 0.x keeps its original links, tour and help.
- Open a saved link at its requested available stage. Show draft save status, estimate freshness and the selected retained run independently. Retain the direct Targets-to-Generate path.
- Require explicit payout-only consent when complete-round targets are applied. Bind a sweep and point adoption to the reviewed draft revision. Analyze and Export carry the authenticated run selection and its frozen evidence across draft changes and refresh.
