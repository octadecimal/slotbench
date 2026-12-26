# Hands-on guided tour for 0.x

**Status:** superseded
**Area:** Emotiona

Slice 1 merged in #154. Slices 2–5 were paused on December 15, 2026 and retired on December 17, 2026 after being superseded for Studio 1.x by [Studio 1.x interactive guided tour](studio-tour.md).

[Planning index](../plans.md) · [Existing guided tour](guided-tour.md) · [Studio navigation](studio-navigation.md)

**Goal** A first-time visitor can answer “Can I fill the same pool faster without changing what it pays?” by running experiments in Midnight Valley. A returning visitor can practise just one part of Studio.

## Why

The [sample](../../apps/emotiona/studio/src/tour/Sample.tsx) currently generates runs, starts the search, seeks playback and selects results as cards open. A visitor can finish without doing any of that work. The [guide](../../apps/emotiona/studio/src/tour/Guide.tsx) groups everything after the introduction under Midnight Valley, making an individual lesson hard to find again.

Keep one story across three experiments. Better odds fill the fixed pool. A better Symbols forecast leaves the observed count unchanged. A better Reel Strips forecast takes longer in the test. Together they show why a prediction needs a run.

## Decisions

1. Make meaningful actions on sample controls the default. Advance on success, explain what changed and reserve Next for introductions and reading results. Offer Skip this exercise throughout (December 15, 2026).
2. Show six numbered sections. The workspace Guided tour button offers the full tour or any one section. Welcome still launches the full tour directly (December 15, 2026).
3. Allow independent starts with the necessary examples prepared. Keep Back within a standalone section and offer Finish or Continue to next section at its end (December 15, 2026).
4. Put section navigation and the first hands-on Fixed Payouts experiment in the first delivery (December 15, 2026).
5. The original requirement to finish the 0.x tour before 1.0.0 was withdrawn by the owner (December 15, 2026).
6. Pause the remaining tour work. The Studio redesign can proceed independently (December 15, 2026).

## Release order

The [first Studio implementation](studio-foundation.md#slice-1-first-versioned-fixture) starts 1.0.0 regardless of tour completion. Preserve the existing tour where available. Reconsider onboarding for 1.x separately. Reassess the need for the remaining exercises with the owner before resuming this plan.

## Tour contract

### Starting and finishing

Use one ordered catalog for the menu, progress, scene selection and section boundaries. Store a stable section ID on each entry and a stable identity for each prompt within a card. Display numbers from the ordered catalog. The launch choice is full or a single section ID. Keep the invoking button and scroll position separately from the choice.

| Section | Entry state on a fresh launch |
| --- | --- |
| 1. What is Emotiona? | First illustration, no runs |
| 2. How it works | Seed 42 illustration, no runs |
| 3. Fixed Payouts | Original 100,000-result plan and 110,000-draw budget |
| 4. Symbols | Recorded Lines study, Cherry weight 10 |
| 5. Reel Strips | Original alternating first strip |
| 6. Check, keep and share | Short run selected in Checks with the improved run available |

- The workspace icon opens a menu with **Take the full tour**, a divider and the six numbered titles. Follow the adjacent account menu's keyboard conventions. Escape dismisses the menu and returns focus to the icon. Opening the menu alone leaves Studio active.
- A launch from Welcome or the menu starts a fresh visit. Continue changes the section and Back boundary within that visit. Preserve its sample runs across section changes. Display “Section 6 of 6 · Check, keep and share” and a separate local prompt count and progress bar, for example “3 of 6”. Count actual prompts, including individual details. A single-section visit keeps its original number. Wrap long titles at phone widths.
- On entering section 6, reuse the visit's short run and its improved variant, including their identities and source link, even after sections 4 and 5. For each missing run only, generate the corresponding tight or variant-g32 [example specification](../../apps/emotiona/studio/src/tour/keeping/files.ts) through the current service, short first. Validate each result and link the variant's sourceRunId to the short run so the [workspace](../../apps/emotiona/studio/src/workspace.tsx) can distinguish two 110,000-draw runs. Keep a successful short run on retry. Never replay earlier UI steps, start a search or generate the 500,000-draw reference for this shortcut.
- Full mode crosses boundaries in both directions and ends on the improved sample's Checks with Return to studio, Help and Explore Solar Ridge guidance. Standalone Finish returns directly to the launcher. Continue starts the next section in standalone mode, with a new Back boundary. Section 6 offers Finish only. No exit from an early section should create a run just to show Checks.

### Exercises and history

- Put the action beside the prompt inside Joyride's focus trap. Reuse Studio's controls or share their handlers and state through the existing control portals. Spotlight the corresponding sample area. Keep the rest of the page inert. No background click-through, duplicate scoring logic or new backend endpoints.
- Separate preparing a view from doing its exercise. Enable the control once its target and data are ready. A scene reports the observed outcome with the current prompt and attempt identity. Accept it once, after a learner action. Initial rendering, focus, timers and stale responses cannot complete an exercise.
- Move focus to the task control, announce the outcome politely and keep the evidence in the next prompt. Use one instruction at a time and keep related controls mounted between actions. Do not require a second confirmation click or wait for an animation. Reading prompts use Next or the relevant finish action.
- **Skip this exercise** prepares the specified example outcome, labels it as an example and advances without credit. Preserve prerequisites for subsequent prompts. Use a single attempt for compound exercises such as Swap and Undo. Skipping midway discards the practice copy. Never simulate a successful verification, account action or download.
- **Back** discards unfinished changes. Restore a completed or skipped prompt with its recorded outcome, Next and Try again. Try again starts from that prompt's original inputs, invalidates dependent later answers and reuses matching immutable runs and searches. Local edits and swap history reset independently of those runs. A fresh launch clears visit history.
- Cancel pending work on navigation, retry or exit, including between details of one card. Ignore late completions. If a skipped action requires a run, reuse it or prepare it once under the new attempt. Failed required setup offers Retry and Skip tour. Optional actions can also be skipped without claiming success.
- **Skip tour** returns immediately. Escape closes an open slider or chooser first, then exits. Restore the prior route, game, draft, selected run, paused draw, scroll and focus to the persistent launcher. Use only temporary sample state and synthetic owner and reader examples. No account writes, autosave, publication or automatic downloads.

## Slices

Slice 1 owns the launch and exercise contract and supplies the first working experiment. Slices 2–5 can then start together. They each wire their own scene and tests into that contract. Keep existing reading prompts usable until their exercises land. Slice 2 owns the reference and swap portion of Fixed Payouts, slices 3 and 4 own their recorded studies, and slice 5 owns the opening, Checks and keeping examples. The last integration runs the entire journey with all five changes.

### Slice 1: Choose a section and improve the first pool

- **Status:** merged in #154
- **Merge:** on green

Visitors can start the full tour from Welcome or choose any of six sections from the workspace. In Fixed Payouts they adjust the practice odds, control playback, investigate the shortfall and compare two runs with the same budget.

Rules:

- Pass the current attempt’s abort signal to scene work. Record an outcome only while that attempt is active.
- Keep recorded answers separate from reusable runs and searches. Retrying a prompt clears dependent answers and preserves matching results for the visit.
- Use the ordered section catalog and count every prompt. Continue starts a new standalone Back boundary without clearing the sample.
- Prepare missing Checks examples in order. Keep the short run’s ID and link the improved run to it with `sourceRunId`.

### Slice 2: Find, replay and swap a rare result

- **Status:** superseded by [Studio 1.x interactive guided tour](studio-tour.md)
- **Depends on:** Slice 1

Retired on 2026-12-17. Picked on 2026-12-15, paused the same day, and never shipped.

**Outcome** Extend section 3 using the exercise history and run selection introduced in slice 1 (Decisions 1 and 3).

**Changes for members** Trace a retained result back to its original draw, replace it on a practice copy and undo the replacement.

1. Choose the separate 500,000-draw reference in Run. Prepare it on demand. Show the 100×+ bucket with 140 results paying 150× and 59 kept.
2. Select Discarded and then Retained. Confirm each filtered list. Find seed 50430 and require its matching retained row. A lookup that resets the filter to All cannot satisfy this prompt.
3. Replay that row. Confirm seed 50,430, draw 2,140, 150× and the original retained disposition.
4. Use the preselected eligible pair on a temporary copy. Swap and confirm history shows 50,430 → 256,902 with 59 still kept. Keep the result visible until Undo restores the original selection and empty history.

**Verify** Test an invalid seed, filter mismatch, replay from the wrong run, failed swap, Skip during a pending swap, Back after Undo and re-entry. Check that the reference and both 110,000-draw runs remain unchanged.

### Slice 3: Compare symbol rules and weights

- **Status:** superseded by [Studio 1.x interactive guided tour](studio-tour.md)
- **Depends on:** Slice 1

Retired on 2026-12-17. Picked on 2026-12-15, paused the same day, and never shipped.

**Outcome** Use slice 1's standalone start and guide controls to run section 4 without a personal game or earlier runs (Decisions 1–3).

**Changes for members** Try two scoring rules on the same grid, inspect a kept seed and test a different Cherry weight.

1. Introduce the recorded 20-result, 100-draw study. Switch seed 48,362 from Lines to Any Pays. Show three line lemons versus four anywhere. The same 20 credits return 10× on a two-credit stake and 20× on one credit.
2. Restore Lines. Show the 334-draw estimate. Generate the recorded sample and confirm 17 kept. Open kept seed 48,362 and reveal the winning cells, threshold and award.
3. Raise Cherry from 10 to 11. Confirm the estimate falls to 265 with unchanged quotas. Generate the recorded variant and show both tests kept 17.
4. Switch the baseline to the same study's Fixed Payouts run. Confirm it kept all 20. Keep this comparison separate from the larger section 3 pool.

**Verify** Restrict controls to recorded inputs. Check grid identity, stakes, award cells, quotas, baseline selection, skip and reset in the full guide. Reproduce results in the [Symbols service journey](../../apps/emotiona/studio/e2e/tour-symbols-service.spec.ts).

### Slice 4: Move a reel stop and test the prediction

- **Status:** superseded by [Studio 1.x interactive guided tour](studio-tour.md)
- **Depends on:** Slice 1

Retired on 2026-12-17. Picked on 2026-12-15, paused the same day, and never shipped.

**Outcome** Use slice 1's standalone start and guide controls to test the recorded section 5 arrangements (Decisions 1–3).

**Changes for members** Move a real stop, inspect a wrapping window and see a better forecast lose on an actual run.

1. Select the third stop on Reel 1 (index 2) and use Move up. Apply the editor move. Require Cherry, Cherry, Lemon, Lemon with the other reels unchanged. Read the forecast decline from 68.75% to 65.625% despite identical symbol counts.
2. Open seed 48,365 from the grouped source run. Confirm a 1× win and Reel 2 wrapping from stop 3 to stop 0.
3. Optimize strip order. Show the recorded estimate improving from seven draws to six for four planned wins. Generate the recorded variant. Compare its actual fill at draw ten with the source at six. Read why the forecast needed a test.

**Verify** Limit the guided move to the supported arrangement, with no drag requirement. Test reset, skipped reorder, Back from Compare and correct source identity. Reproduce the forecasts, detail, search and comparison in the [Reel Strips service journey](../../apps/emotiona/studio/e2e/tour-reels-service.spec.ts).

### Slice 5: Practise the concepts and verify a finished pool

- **Status:** superseded by [Studio 1.x interactive guided tour](studio-tour.md)
- **Depends on:** Slice 1

Retired on 2026-12-17. Picked on 2026-12-15, paused the same day, and never shipped.

**Outcome** Use slice 1's concept hosts, independent Checks setup and completion behavior to finish sections 1, 2 and 6 (Decisions 1–3).

**Changes for members** Try a seed and a full bucket early. Finish by checking a pool, verifying a file and exploring safe examples of private and public games.

- Section 1 has three short reading prompts covering payout frequency, the pool and Plan → Draw → Check.
- Section 2 starts with two illustrative actions. Replay seed 42 to see 3× again. Draw a third 3× into the full example bucket and see it discarded at 2/2. Read how odds affect time to fill and how genetic search mixes and varies odds while preserving counts.
- In section 6, read the short run's failed Checks. Switch to Better odds and confirm all five pass. Contrast a pool with a diagnostic. Open replay and choose Verify pool. Advance on successful verification of the synthetic file. Opening the chooser alone makes no request. Keep downloads separate and explicit.
- Choose Open game and the example owner's private game. Confirm the restored draft and show how to revisit runs. Open Game Settings in the sharing example, reveal its audience and explain the illustrated reader's independent copy. Recap only results covered in this visit, distinguishing skipped examples from completed actions.

**Verify** Test isolated starts, section 2 → 3 and 5 → 6 transitions, failed or expired verification, retry, skip and leaving during a request. Check that a direct section 6 visit never claims the learner ran earlier experiments. Assert zero account mutations or downloads from ordinary navigation.

## Acceptance across slices

Extend the [Studio tour journey](../../apps/emotiona/studio/e2e/tour.spec.ts) as each slice lands. Run the affected desktop and phone journeys and the repository checks for each implementation. At final integration walk all six sections in order, launch each independently, skip every exercise and repeat a mixed path with Back and Try again. Confirm matching subsequent sample states and no false completion messages.

Verify keyboard-only and touch use at 320 × 640, including reduced motion, a visible focus indicator, 44 px action targets, accessible status announcements and reachable Back and Skip controls. Keep the highlighted evidence readable with the card. Suppress automatic motion and retain explicit playback controls. Check exit and restoration from Welcome, a paused personal workspace and a public reader. Measure the full journey against a six-to-eight-minute pacing target without imposing a timer.
