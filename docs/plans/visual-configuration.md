# Emotiona Studio visual configuration

**Status:** complete
**Area:** Emotiona

Slices 1–4 merged in #37, #42, #52, and #76. Slice 5 was retired on December 17, 2026 after executable symbol and paytable authoring shipped in [Symbol-driven generation](symbol-model.md) and [Studio game configuration](studio-game.md).

[Planning index](../plans.md) · [Studio plan](solar-ridge.md) · [Visual guide](../emotiona/solar-ridge/style-guide.md) · [Service contract](../emotiona/solar-ridge/service/README.md)

**Goal** Configure the current generator visually, see the math respond while dragging, and generate a reproducible run using the reviewed settings. Define the decisions needed to extend authoring to symbols and custom payout values.

## Why

Targets already accepts fitted or explicit retained counts. Draw odds currently come from the supplied run spec, and the service receives them as cumulative thresholds. The service maps each draw directly to one of nine fixed payout values. Symbols and match awards in the study illustrate a possible authoring surface. Making them executable would require a probability and payout model that v1 does not carry.

The proposed entry point is **Configure payouts** in Targets. It opens a wide editor over the same game draft. The Targets and Playback integration merged in `solar-ridge/3`. The first two slices use its validated Targets contract and fixture responses so the editor can be tested in isolation before workspace integration. Coordinate overlapping Workspace and Targets changes with the odds experiments, comparison and Overview slices during integration. The guided exercise follows the tour in `solar-ridge/9`. Decisions about authoring new mechanics can proceed alongside the fixed-bucket work.

## Decisions

1. Use **Payouts first** as the default direction, with a symbols-first layout explored in the study. The user delegated the choice on 2026-12-14.
2. Update the numeric field and relevant math during a mouse or touch drag. A short debounce is acceptable when updates continue during a sustained gesture. Flush the final value on release. Confirmed 2026-12-14.
3. Carry the slider interaction into the React Joyride tutorial. Confirmed 2026-12-14.
4. Adopt quieter desktop slider controls, keep the touch affordance discoverable, reduce tab stops, place the desktop popover beside the field where space allows, and clarify the scope of undo. Confirmed 2026-12-14.

## Slices

### Slice 1: Editable odds and retained quota draft

- **Status:** merged in #37
- **Depends on:** solar-ridge/15
- **Merge:** on green

The [Targets payout draft](../../apps/emotiona/studio/src/targets/payout-draft.ts) supports edits to odds and retained quotas, scoped undo and provisional projections. The [fixture tests](../../apps/emotiona/studio/src/targets/payout-draft.test.ts) cover the saved study inputs and the v1 planning and generation requests.

Rules:

- Keep the opening draft for undo. Pass deliberate odds edits as percentage text with up to six decimal places. Preserve untouched odds and show any derived 0× adjustment.
- Render provisional values from `inspectPayoutDraft` and label fitted counts by their status. Projected misses warn about the planned mix and leave export decisions to the post-run checks.
- Pass the same request object from `beginPayoutPlan` to `finishPayoutPlan` with the latest draft. The host owns game and client identity and cancellation. Require a current validated plan to start explicit quotas or generate.

### Slice 2: Visual payout editor

- **Status:** merged in #42
- **Depends on:** Slice 1
- **Merge:** on green

The [payout editor](../../apps/emotiona/studio/src/targets/payout-editor.tsx) pairs precise odds and quota fields with sliders and live projections for nine fixed payouts. The [isolated preview](../../apps/emotiona/studio/e2e/payout-editor/preview.tsx) and [browser tests](../../apps/emotiona/studio/e2e/payout-editor.spec.ts) use the reference and high-precision study fixtures.

Rules:

- Pass the current `PayoutDraft` back to the editor on every change. Update projections during `editing` and use the final draft from `settled` to flush pending work on release.
- Keep one tab stop per editable field. Support Alt + ↓ and the slider button. Escape keeps the edit and restores focus. **Undo slider changes** restores the opening odds or quotas and the associated 0× adjustment from the captured draft.
- Keep the 100×+ odds step at 0.001 percentage points around 0.030%. Show the limiting bucket alongside the draw estimate and keep the `tune-100-plus-odds` trigger available for the guided exercise.

### Slice 3: Integrate payout configuration with Targets

- **Status:** merged in #52
- **Depends on:** Slice 2, solar-ridge/3
- **Merge:** on green

[Targets](../../apps/emotiona/studio/src/targets/targets-sheet.tsx) opens **Configure payouts** for the current game or selected run. Members can review changes to odds and quotas, including automatic 0× adjustments, and generate a separate run that opens in Playback.

Rules:

- Apply stages the editor’s values in Targets. Cancel restores the opening draft. Discard restores the selected run’s submitted spec or the game’s initial spec, even after **Tighten budget**.
- Keep projections live during edits and flush validation on release. Match the game, service client, exact serialized spec and active request before accepting a plan. Cancel scheduled work and abort superseded requests on restoration, replacement or unmount.
- Generate only from the current validated spec. Preserve full-precision thresholds and earlier runs. Keep swaps and comparison defaults unchanged when configuring payouts.
- Keep the slider inside the dialog’s focus boundary. Escape closes the slider first and returns focus to its opener. A second Escape cancels the editor.

### Slice 4: Add the planned-mix slider exercise to Joyride

- **Status:** merged in #76
- **Depends on:** Slice 3, solar-ridge/9
- **Merge:** on green

At stop 2 of the Midnight Valley tour, members can [try the 100×+ odds slider](../../apps/emotiona/studio/src/tour/PlannedMixExercise.tsx) and see how the draw estimate and candidate RTP change while the retained quotas stay fixed.

Rules:

- Keep the exercise optional and inside the planned-mix stop. Use the shared slider and the `tune-100-plus-odds` trigger within Joyride’s focus boundary. Escape closes the slider first and returns focus to the trigger. A second Escape exits the tour.
- Start from the validated sample plan with auto-balance on. Raising the odds from 0.030% to 0.031% lowers the estimate from 196,667 to 190,323 draws and raises candidate RTP from 72.92% to 73.07%. Planned retained RTP stays at 96.00%.
- Cancel pending edits and abort outstanding exercise requests before leaving the stop. Discard the temporary draft and generate from the original serialized spec. Keep all three reference runs and the personal workspace intact.

### Slice 5: Author a standalone symbol design and paytable

- **Status:** superseded by [Symbol-driven generation](symbol-model.md) and [Studio game configuration](studio-game.md)
- **Depends on:** Slice 3

Retired on 2026-12-17 during the plan audit: executable symbol and paytable authoring shipped in [symbol-model.md](symbol-model.md) and [studio-game.md](studio-game.md), removing any need for an unlinked v1 paytable sketch.

**Outcome** If a standalone artifact is selected, add the symbols-first workspace for reviewing a game's symbol names, artwork and match awards. Reuse the editor entry point from Slice 3. Track the artifact separately from the executable payout draft so it can be reviewed or discarded independently.

**Changes for members** Members can assemble and review a symbolic paytable sketch associated with their game. The editor clearly identifies the sketch as unlinked to generation.

**Verify** Exercise editing symbols and awards, the selected review or sharing flow, and game isolation. Changing or invalidating a symbolic award leaves generator odds, prior runs and valid payout draft submission independent of that sketch.

## Decisions needed for executable authoring

Custom payout amounts and symbol-driven generation require separate contract work. Decide whether the next executable model should support editable payout values within the existing abstract buckets, or derive payouts from an explicitly defined symbol outcome model. The first option requires agreement on precision and range plus compatibility with fitting, planning, search, checks and replay. The second also requires probability and match rules. Define the applicable versioning and compatibility contract before planning implementation slices for either. Neither decision blocks Slices 1–4.
