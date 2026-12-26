# Studio desktop UX

**Status:** complete
**Area:** Emotiona

Proposed Dec 20, 2026 from the [desktop critique](evidence/studio-desktop-ux/desktop-ux-critique.md). The owner approved Draft 1 for slices 1, 2, 3, 3a and 4 as written on Dec 20, 2026. Slices 27–32 were proposed Dec 23, 2026 from a [hand-off walk](#hand-off-walk) through generating, saving, reopening and sharing a game. Slice status records implementation authorization separately.

On Dec 24, 2026 the owner said “Build them all merge on green”. Every slice not merged by then (8, 12–26, 24a, 28a, 29 and 31) merges on green, and the owner’s hands-on testing is waived for them. Their remaining gates still apply.

[Planning index](../plans.md) · [Decisions](#decisions) · [Choices and scope](#choices-and-scope) · [Delivery order](#delivery-order) · [Checks](#checks) · [Slices](#slices)

**Goal** A designer can tell what is clickable, what changed and what to do next, from choosing a starter through reopening a finished result and handing it to someone else. A result made before the first save stays with the game, and no control contradicts its status. Keep useful figures close together, common edits in view and evidence within reach.

## Why

The critique followed Orchard Free Spins on `e71ebbd2`, saved, optimized with Quick, generated with Standard, analyzed and exported. It found an unexpected game behind New game, apparent failures on untouched starters and completed searches, and a hidden result on reopen. Uneven controls, repeated figures and stretched layouts compound those problems.

Each slice cites finding IDs and filenames from the [screenshots](evidence/studio-desktop-ux/shots/) without the `.png` suffix. These are observations at 1440×900, with extra 1280×720 and 1920×1080 captures for selected views. Preserve Readiness’s verdict and action, Analyze’s chart/table agreement, the paired payout bars, nested rail and Preferences selection treatment.

### Hand-off walk

A walk on Dec 22 and 23, 2026 followed Quick start, search, Analyze, Export, the first save, a reopen in a clean browser and a shared link. It used test accounts at 1440×900 on `2ac3b7a3`, and the live tour on `7f58271a`. No captures are committed. Slices 27–32 state what was observed and mark what was only read in the code.

The walk lost results made before the first save, met controls that contradict their status, got stuck on one unapplied award, and ended sharing in a link that says little to its recipient. The tour’s card promises reels first, but Game comes last. Keep what worked: a run made after saving reopens correctly, and the tour’s sandbox, Pause, Back, focus handling and docked phone card.

## Decisions

The linked Draft 1 files preserve the exact review copies, including their original pending labels. These desktop decisions record the owner’s approval.

1. **Actions and status** (Dec 20, 2026). Give standalone actions a border. Keep icon-led toolbar actions and Run again beside Skip to Generate quiet, along with running Stop and End tour. Require both verified scope and verified eligibility for the positive Verified Run chip.
2. **Single choices** (Dec 20, 2026). Raise the selected option within one well and give it a 2px mint bottom edge, including multiline options. Use radios for values and tabs for switching panels.
3. **Inspector sub-tabs** (Dec 20, 2026). Use flat, equal-width tabs on a continuous hairline with a 2px mint edge under the active label. Keep shell utility tabs raised and hidden panels mounted and inert.
4. **Preview and dismissal** (Dec 20, 2026). Reset Preview to Inspector on a stage change unless a jump or tour explicitly targets a panel. Require Apply or Discard before dismissing Inspector with pending Win rules edits, removing the shell’s recovery exception for dismissal only.
5. **Saved-game history** (Dec 20, 2026). Only the stored game link can establish association. Conflicting revision evidence invalidates that association. Keep revision-only runs available for manual review under existing checks.
6. **First save keeps its runs** (Dec 23, 2026). The first save links the runs made from that draft to the new game. The stored link stays the only proof of association, so Decision 5 stands. This amends slice 5’s rule, under which a first save left earlier runs unassigned. Requiring a save before the first search was rejected because every Quick start experiment would become a saved game.
7. **Paytable keeps Apply** (Dec 23, 2026). Show Apply and Discard in the pending-edit notice and the header, as Win rules already does in its heading. Immediate edits were rejected because moving the award slider also locks the award.
8. **Links share the design only** (Dec 23, 2026). Share links never carry results. Export explains how to send the archive with the `/verify` link.
9. **Live tour naming** (Dec 23, 2026). This plan fixes the live tour’s names and wording. The tour keeps its order, with the Game steps last, as [Decision 2 of the live tour plan](live-tour-resequence.md#decisions) says, so Home’s promise changes to match it. This amends the redesign’s rule that tour wording stays. Moving the Game steps ahead of Targets was rejected.
10. **Wording needs no mockup** (Dec 23, 2026). Wording-only fixes skip the mockup gate. Layout changes keep it, including the Export verdict and sharing.
11. **Pre-save runs follow their game** (Dec 23, 2026). Deleting a game also deletes the runs its first save linked. This replaces the delete dialog’s promise that they stay.
12. **Leaving before the first save** (Dec 23, 2026). Leaving for Home before the first save ends the draft’s claim to its runs. They stay selectable as account runs until they expire.
13. **Home for an empty library** (Dec 24, 2026, chosen under the owner’s Dec 23 delegation). When the saved-games list has loaded and holds no active or archived games, templates and the tour come first. Every other state, including loading and failure, keeps saved games first. This amends redesign Decision 3 for confirmed empty libraries only. Leading with templates for everyone was rejected because returning designers come to reopen a game, and leading with an empty list was rejected because it offers nothing to open.
14. **Overview stays, with one Game summary** (Dec 24, 2026, chosen under the owner’s Dec 23 delegation). Overview keeps its landing and themed grid, and one shared summary replaces its section list. Removing Overview was rejected because the landing, the tours and saved links depend on it. The rail footer is the one persistent place for the target RTP and hit rate, open or collapsed, so the rail’s Targets percentage and the summary’s two cards go. The symbol bar is labelled as a share of weight, which is what it draws. Actual reel stops appear beside it in words.
15. **Tour instead of Help** (Dec 24, 2026, chosen under the owner’s Dec 23 delegation). The “?” button becomes a labelled Tour button, because everything behind it starts a tour. It offers the live tour and the tour for the current section, and keeps the full list closed under All tours. This amends redesign Decisions 22 and 32. Keeping Help and writing guidance for each section was rejected: that is new content nobody asked for, and tours would still need their own entry.
16. **Full width adds columns** (Dec 24, 2026, chosen under the owner’s Dec 23 delegation). From 1600px, Full width puts related panels side by side and stops tables of rows at 1100px. Centered always stacks them in its narrower column. The preference and its Full width default stay, as [Preferences Decision 2](studio-preferences.md#decisions) says. One cap on the whole workspace was rejected because Full width would then look like Centered. Capping only the space between columns was rejected because it leaves the rest of a wide window empty.

## Choices and scope

Choices in gated slices remain open for review. Decision references without the desktop qualifier refer to the [Studio redesign](studio-redesign.md#decisions). Keep the [style guide](../emotiona/studio-design/style-guide.md), [game editing model](../emotiona/studio-design/game.md), [math and export rules](../emotiona/studio-design/math.md) and [revision guarantees](../emotiona/studio-design/revisions.md) unless the owner explicitly resolves a conflict. Amend affected guidance with the approved change.

- Prefer shared controls with adoption at the named sites. A global restyle would also change sign-in and the verifier. Screen-by-screen variants would perpetuate the current inconsistencies. Keep tokens and public classes in `styles.css`, shared Studio controls in `stage-kit`, data in the owning model or client and assembly in `studio`. Respect [module layers](../../apps/emotiona/studio/module-layers.mjs), including CSS-only reuse below the shared controls.
- Slices 1–26 cover desktop Studio. Phone, keyboard-only use, live tour playback, Accounts, the offline verifier and the four showcase starters were outside the critique. Check affected paths for regressions. No general redesign of these surfaces, new gameplay, symbol creation, flow canvas redesign, payout changes, search algorithm changes or archive changes. Any required expansion returns for a separate decision.
- Slices 27–32 add saving, sharing and the live tour, and cover their 390px states too. They stay in this plan because they change rules that slices 4, 5, 8 and 22 own. They add no save-first step, no results in links and no tour steps.
- Text marked **Proposed** in slices 27–32 is a choice the owner has not made separately. In an ungated slice, merging this plan approves it. In a gated slice, the mockup review settles it.
- A gate means the owner reviews the named choice and, for visual work, an interactive mockup of that slice’s states and widths before building. Record confirmed choices with dates and resolve conflicts in a reviewed plan change. Commit each approved mockup at `docs/plans/mockups/studio-desktop-ux/<slice-id>.html`, link it from its slice and remove only satisfied gates. Record implementation authorization separately. The slice PR retires its mockup with its summary.

## Delivery order

| Work | Start and integration |
| --- | --- |
| Shared language | Start 1–3 and 3a together with the history contract in 4 once their respective gates clear. Integrate controls before polishing their consumers. |
| P1 journeys | Start 6–9 alongside the shared work. Start 5 after 4 supplies reliable saved-game identity. Join 5 and 6 in Generate and exercise reopening after a fresh search. |
| Stage work | Prefer 10 next, then 12–21 by surface. These and 22–25 can use existing fixtures independently. Start 11 after 4 for the shared metadata reader. Join history labels, recovery, rail and links in one saved-game walkthrough. |
| Layout | Test 26 against current panels independently. Integrate after their content changes and repeat the width checks. |
| Hand-off | Start 27, 28, 30 and 32 in parallel. 27 is the first milestone: a run made before the first save belongs to the game. Integrate 28 after 27 in Generate, then 28a. Merge 28a before 8, which moves its expiry and Keep line into the new history dialog. Merge 29 before 31, since both change Export and 31’s mockup shows 29’s verdict as context. |

Only `Depends on` expresses a required prior merge. Each slice owns its named behavior, tests and affected tour targets. Coordinate edits to shared files including `studio/production.ts`, `studio/host.tsx`, styles and tour fixtures in integration.

**One owner per change** A mockup specifies only its slice’s work. Show shared elements as context using the current or already approved design and identify which slice owns them. Integrate shared controls first where both are ready. Before developing or integrating an overlapping view, reconcile it with the latest approved revisions. Bring any conflict or change to an approved state back to the owner for a revised mockup and reviewed plan update.

| Shared surface | Ownership |
| --- | --- |
| Actions and status | 1 owns the shared treatment and its listed call sites. 8 owns Refresh, 12 owns the Open cue, 16 owns Features actions and 17 owns feasibility status. |
| Choice controls | 2 owns the common selection treatment and its listed sites. 6 owns Generate budget cards, 10 owns Optimize tuning choices and 20 owns the mode picker. Use the guide’s existing classes until the common control is available. 3 owns sub-tabs, 3a the shell reset. |
| History | 4 owns the response, reader, shared types and data adapter. 8 owns the history surface, 5 selection and Generate rows, 11 display names. Recheck all against the same contract fixtures. 27 owns linking and which game each run is said to belong to. 28 owns the match status and actions in Generate but not the rail’s tick, and 28a the expiry and Keep line on its rows and in Saved history. 8 moves the results of 27 and that line unchanged. |
| Rail | 13 owns the Targets percentage in `stageMetas` and figure placement. 23 owns completion evidence and marks in `stage-state.ts`. 24 owns navigation history. |
| Export | 29 owns the Readiness verdict, the save row, the download action and where a mismatch appears. 31 owns the Send this result panel and the identity names. 22 owns the PAR sheet, replay and remaining notes. |
| Pending edits | 30 owns the notice, header and phone actions for every pending edit. 14 and 15 own the fields inside each inspector. |
| Sharing | 31 owns the share action, link and recipient view. 8 owns where the rest of saved history goes and leaves sharing where 31 puts it. |
| Tour and Home | 32 owns tour names and wording. 24a owns the launcher and 12 the Home layout. Both use 32’s names. |

[PR #545](https://github.com/octadecimal/emotiona/pull/545) merged at `83bb5df1`. Slice 1 preserves its Apply warnings and shortfall recovery. Reconcile the mockups for 5, 6, 10, 17, 18 and 24a against the merged feasibility, shortfall, Optimize, Targets synthesis and tour changes before approval. Preserve the fixes and `targets-volatility-synthesis` coverage without duplicating them.

## Checks

Each **Verify** adds to these checks. Browser names below abbreviate [Studio specs](../../apps/emotiona/studio/e2e/) as `studio-<name>.spec.ts` unless written in full.

- Reproduce behavior in focused tests before changing it. Run `corepack pnpm check` and affected `corepack pnpm exec nx run studio:e2e -- <spec>` journeys, including `tour` for moved targets. Check undo, redo, save and reopen for edits. Keep draft, pending, permission, error, tour sandbox and reduced-motion behavior intact.
- Compare approved frames at matching widths and states. Check 1280×720, 1440×900 and 1920×1080 for clipping and alignment, both rail widths, and 390px for regressions. Check focus, keyboard operation, labels, contrast and non-colour cues. Use Rules 1–7, shared controls, spacing and type roles. Document new patterns in the guide.
- Follow [repository verification and preview instructions](../../AGENTS.md#verification). Include paired captures and account for every difference before PR review. Keep isolated local and tailnet previews available through CI. Require current-head checks, owner testing and explicit merge approval, including any visible deviation. For slices marked `Merge: on green`, current-head checks replace owner testing and merge approval, but a visible deviation still needs the owner’s approval.

## Slices

Jump to a journey or surface.

| Area | Proposals |
| --- | --- |
| Shared controls | [Actions and status](#slice-1-recognizable-actions-and-honest-status) · [Choices](#slice-2-one-treatment-for-single-choices) · [Inspector tabs](#slice-3-inspector-tabs-that-follow-the-task) · [Preview reset](#slice-3a-return-to-inspector-on-stage-change) |
| Start or return | [New game](#slice-7-choose-and-name-a-new-game) · [Home](#slice-12-home-for-new-and-returning-designers) · [History](#slice-8-saved-history-outside-the-menu) · [Run names](#slice-11-recognizable-run-names) |
| Game | [Starters](#slice-9-clean-starter-paytables) · [Overview and Symbols](#slice-13-game-overview-summaries-and-symbols) · [Reels and Paytable](#slice-14-reels-and-paytable-inspectors) · [Paylines and Win rules](#slice-15-paylines-and-win-rules) · [Features](#slice-16-features-and-wager-controls) · [Theme](#slice-19-theme-controls-and-preview) · [Mode](#slice-20-labelled-game-mode) |
| Targets to Generate | [Feasibility](#slice-17-feasibility-beside-continue) · [Mix](#slice-18-read-and-lock-the-payout-mix) · [Optimize](#slice-10-optimize-before-and-after-a-run) · [Search](#slice-6-separate-search-completion-from-replay) · [Run identity](#slice-4-identify-saved-game-runs-reliably) · [Reopen](#slice-5-reopen-on-a-usable-result) · [Match status](#slice-28-generate-says-whether-its-result-is-current) · [Expiry](#slice-28a-see-and-stop-a-result-expiring) |
| Save and hand off | [First save](#slice-27-the-first-save-keeps-its-runs) · [Pending edits](#slice-30-a-way-out-of-every-pending-edit) · [Export verdict](#slice-29-an-export-verdict-that-agrees-with-its-button) · [Sharing](#slice-31-share-a-game-and-send-its-evidence) |
| Results | [Analyze](#slice-21-analyze-evidence-and-next-steps) · [Export](#slice-22-export-details-and-first-visible-replay) · [Playtest](#slice-25-playtest-space-shortcut) |
| Shell | [Stage marks](#slice-23-stage-marks-backed-by-evidence) · [Links](#slice-24-section-links-and-browser-history) · [Tours](#slice-24a-tour-entry-without-a-second-rail) · [Live tour](#slice-32-one-name-and-an-honest-promise-for-the-live-tour) · [Wide layouts](#slice-26-use-wide-desktops-without-stretching-rows) |

### Slice 1: Recognizable actions and honest status

- **Status:** merged in #549
- **Merge:** on green

Gave standalone Studio actions a border, added the repeat icon beside Skip to Generate, and made the Generate hit and target figures neutral. The PAR sheet and its Inspector distinguish verified, draft, development and ineligible evidence.

Rules:

- Use the shared bordered secondary treatment for standalone actions. Keep icon-led toolbar controls, Run again beside Skip to Generate, running Stop and End tour quiet. Keep the existing shell action slots. Tour Next and Playtest Spin own mint fill on their respective surfaces.
- Require both verified scope and verified eligibility before showing the positive Verified Run chip. Use neutral styling for ordinary hit and target figures.
- Keep the Planned payouts at risk advisory in Optimize and Match game to targets. Cancel leaves the draft unchanged and Apply anyway confirms. Keep the Generate coverage counts, failure context and recovery order.

### Slice 2: One treatment for single choices

- **Status:** merged in #551
- **Merge:** on green

Preferences, linked reel movement, Paylines views, Features presets and timing,
Theme frame, badge and fit, and the Targets quantity picker share the raised
selection treatment. Features Flow, Rules and Test use linked panel tabs.

Rules:

- Use radios with `aria-checked` for a single value and tabs with `aria-selected` and linked panels for panel switches. Arrows wrap and skip disabled choices.
- Give the selected segment a raised surface and a 2px mint bottom edge, including multiline choices.
- Keep view and preference changes outside draft undo history. Draft choices keep their existing edit, undo, redo and persistence behavior.

### Slice 3: Inspector tabs that follow the task

- **Status:** merged in #553
- **Merge:** on green

Generate, Optimize, Analyze, Export and Win rules share linked flat Inspector sub-tabs. Recoverable Win rules edits and the selected view survive switching between the phone sheet and desktop column.

Rules:

- Use equal-width Inspector sub-tabs with a continuous hairline and a 2px mint active edge. Keep 44px touch targets in the phone sheet. Keep raised shell utility tabs and segmented choices as distinct controls.
- Left and Right wrap across enabled tabs. Home and End move to the first or last enabled tab. Selecting a tab moves focus to it and hides its inactive panels with inert content.
- Keep the pending Win rules editor mounted through tab switches and rotation. Keep opened Generate weight editors mounted within the selected run and preserve pending saves on tab switches. Done returns focus to the opener.

### Slice 3a: Return to Inspector on stage change

- **Status:** merged in #553
- **Merge:** on green

Changing stage returns an open Preview to Inspector. Pending Win rules edits keep the Inspector open until Apply or Discard. The resolution actions appear below the desktop heading and inside the phone sheet.

Rules:

- Reset Preview on an actual stage transition, including Back and Forward. Preserve same-stage utility choices and closed inspectors. Ordinary navigation focuses the stage heading and leaves the phone sheet closed. Explicit panel entry keeps its own focus.
- Keep the pending Win rules editor mounted when switching utility tabs or rotating. Block Close, Done, Escape and backdrop dismissal until the edit is resolved. Block Back and Forward while the phone sheet holds the edit.
- Put recovery below the heading on desktop and after Priority inside the phone sheet when the field is visible. Keep recovery reachable inside the sheet while other tabs hide the field, or in the phone dock when the edit starts outside the sheet.

### Slice 4: Identify saved-game runs reliably

- **Status:** merged in #550
- **Merge:** on green

Authenticated generation history returns the stored nullable game ID on live and expired runs. Studio uses one validated reader for load, refresh and the pre-selection reread.

Rules:

- Trust only the stored game link for association. A missing, null or conflicting link yields no associated game.
- Keep revision provenance for the existing history filter, account-run label and manual selection. The server still uses its existing revision fallback for continuation, PAR titles, visual kits and purge.
- Keep history account-wide and owner-only. Preserve ordering, expiry, availability, digest suppression, quotas and retention.

### Slice 5: Reopen on a usable result

- **Status:** merged in #557
- **Merge:** on green

Reopening a saved game automatically recovers its newest verified, linked matching result while keeping active selection scoped to the open draft. Saved results render as rows in Generate's main column with status badges and expandable details.

Rules:

- Clear prior draft selections immediately on switching drafts; start unsaved drafts without an inherited selection and preserve explicit picks across first save.
- Require owner verification, matching input/result digests, stored game association, and matching frozen math and payout plan for automatic recovery; let deliberate selections take precedence and fail closed with Retry on errors.
- Show Analyze result primary and Search again secondary when a usable result is selected.

### Slice 6: Separate search completion from replay

- **Status:** merged in #557
- **Merge:** on green

Generate separates live/final search completion from discovery replay, filling the completion bar on verified success with the actual searched count and early-completion reason while preserving shortfall and recovery paths.

Rules:

- Keep search progress independent of playback scrubbing; only claim all buckets filled when evidence proves it.
- Label replaying vessels, place Skip beside playback, use named SVG line icons for transport and chimes, use 12px KPI labels, apply raised mint-edged two-line budget cards with exact values accessible, and display Seeds, Grids, Patterns, and Experiences as separate rows.

### Slice 7: Choose and name a new game

- **Status:** merged in #567
- **Merge:** on green

New game opens a chooser of every registered template plus a Minimal game, with a name field, and nothing is created until Create draft. The user asked on Dec 23, 2026 for the open choices to be decided on their behalf.

Rules:

- Template cards and Quick start stay one click and do not ask for a name.
- The chooser opens with 5×3 Lines selected and its name highlighted. The name follows the choice until it is typed over.
- Only a blank name is invalid, with an 80-character limit. Duplicates are allowed. Rename keeps its own limit. Reopen draft keeps the chosen name for the session.
- The Minimal game is 5×3 with all six symbols, the 5×3 Lines reels and paytable, one payline and no features. It is offered only in the chooser.
- It has its own payout targets: 96% RTP and 65% hit rate (volatility σ 0.87×), with no win 35%, 0.1× and 0.2× 2% each, 0.5× 4%, 1× 20.6% and 2× 36.4%. Everything from 5× up has a locked zero share, and the cap stays 5,000×. The build coordinator chose this because the starter targets could not complete on one line: only one reel-stop combination in 100,000 pays 25×. These targets completed 5 of 5 Standard searches with a verified export.

### Slice 8: Saved history outside the menu

- **Status:** merged in #579
- **Merge:** on green

Saved history is one dialog with Draft steps, Revisions and Runs, and Personal library has its own. The game menu keeps only the rows that open them and manage the game. No server change; every action keeps its disabled conditions and ownership checks.

Rules:

- The history dialog keeps one height, scrolls only its panel and reopens on the last tab used while the game stays open. On phones both are sheets over More.
- Escape and Close leave the menu open beneath and return focus to the opening control, or to the Saved history row. A running request locks the dialog.
- The dialog’s contents load on demand, to keep Studio’s first load within budget.
- Name revision shows the first reason that applies, and each revision is a row that opens one at a time.
- Each run row reads its draft match beside its seeds. Storage details compares reserved bytes with the limit, because the server enforces that figure.
- “Open another Lines draft” and the “Draft name” field are gone: Studio home and Rename cover them.

### Slice 9: Clean starter paytables

- **Status:** merged in #563
- **Merge:** on green

Unmodified templates and Quick starts open without paytable progression warnings. Orchard Free Spins' Star and Cascade Temple's Relic Orb use the Medium tier, with awards and math identity unchanged.

Rules:

- Fix starter conflicts in starter metadata; keep validation so a genuinely impossible row still warns until corrected.
- Keep the stored tier in saved games without migration.

### Slice 10: Optimize before and after a run

- **Status:** merged in #571
- **Merge:** on green

Optimize shows one "Before you run" panel until a run starts, then run progress, figures, charts, candidates and adjusted values. The heading carries the run state, and the candidate hero leads the inspector with the canonical hash under Details.

Rules:

- The header action is the only primary button. Playback, priority and verification stay with the panels they describe.
- Use Evolve (genetic), Step search, Run optimization, Adjusted values, Search budget, Base weights and Free Spins weights. Keep precise terms on hover and focus.
- Group candidate edits by their own field, never by display labels.

### Slice 11: Recognizable run names

- **Status:** merged in #557
- **Merge:** on green

Generate, Analyze, Compare, Export, Run history, and Targets share `runs/run-label` to display recognizable run names from local creation time, proven seed budget, and actual retained rounds.

Rules:

- Never infer a preset name from seed count alone or substitute a retention cap for actual retained rounds.
- Disambiguate colliding labels with the short run ID, fall back cleanly when metadata is partial, and keep full IDs as keys and in expandable details.

### Slice 12: Home for new and returning designers

- **Status:** merged in #600
- **Merge:** on green

A confirmed empty library leads Home with templates and the tour. Every other state shows saved games first at full width, with load errors in the list's place. The [style guide](../emotiona/studio-design/style-guide.md#rows) describes the result.

Rules:

- A library is confirmed empty only when the saved-games list has loaded without an error and reports no active and no archived games, as [Decision 13](#decisions) says. It stays so through later and failed refreshes until a response reports a game.
- Page order matches visual order at every width. Do not reorder with CSS `order`.
- An error never appears beside an empty message.

### Slice 13: Game overview, summaries and symbols

- **Status:** merged in #590
- **Merge:** on green

Overview shows one shared Game summary in place of the section links, with paytable attention, facts for the active mode and the next step, and phones add the unrounded targets to it. The symbol library labels its bar as share of weight, lists each share in a legend and compares weight with the reel stops or cell chance. “Disable or delete” replaces “Reference impact” and names what blocks removal, with a button to the section that fixes it. The rail footer alone keeps the target RTP and hit rate, rounded, with the full figures in its tooltip.

### Slice 14: Reels and Paytable inspectors

- **Status:** merged in #583
- **Merge:** on green

Reels fields sit label-left, a “Selected symbol” heading starts the symbol part, and its three figures share one row. Paytable keeps common edits in view and moves optimizer control, preferences, the cell increment and the tie into an Advanced disclosure that starts closed, shows the current values and marks unapplied ones. Apply to row says why it is disabled. Composition names only missing symbols, and the repeated grid summary under Reels, Paytable and Features is gone.

### Slice 15: Paylines and Win rules

- **Status:** merged in #583
- **Merge:** on green

Desktop payline rows carry an enable switch beside the row button, an exception to inspector-only editing that the style guide records. A selected row uses the raised background and mint edge. Remove is styled as destructive and line coverage starts below a hairline. Win rules “More settings” is now “Advanced”, closed at every width, with a “Not applied” or “Check Priority” chip, and test-grid results align with the fields around them.

### Slice 16: Features and wager controls

- **Status:** merged in #583
- **Merge:** on green

Enable and disable buttons for features sit in one row in the first panel, with disabling styled as destructive. Ante Bet and Buy Bonus use switches. “Scoped state” and the math hash are in a closed Details disclosure. Features writes “Wager modes” and “Grid effects”.

### Slice 17: Feasibility beside Continue

- **Status:** merged in #591
- **Merge:** on green

The Targets header shows one feasibility chip beside Continue, or in place of the subtitle at 1080px or less. The Feasibility panel sits above Planned payout mix with a one-line answer and three rows under Details for payout support, allocation and seed coverage. Checks stay manual, with a 15-second limit. A result, a running check and a failure last until the request body changes, so undo to the checked input shows the result again, and leaving Targets drops a running check. This amends [Targets Slice 3](studio-targets.md#slice-3-feasibility-and-handoff).

### Slice 18: Read and lock the payout mix

- **Status:** merged in #591
- **Merge:** on green

Volatility presets keep their hit rate unit, locked rows show a lock icon under a “Lock” column, and ranges at 0% are muted and left out of the bars. Lock chance is a switch with a line saying what it holds. In Feature contributions an unset share shows “—” instead of 0, a line says what the base game takes, and the inspector marks calculated points as a preview until they are applied.

### Slice 19: Theme controls and preview

- **Status:** merged in #581
- **Merge:** on green

Made the Theme color samples read as colors rather than checkboxes, enlarged the desktop preview reels with the logo and badges beside them, and put each option beside its label.

Rules:

- Rule 4 exception, for Theme only: color list samples are 24×14px at every width with a 1px `--color-muted` outline. The 48px inspector sample takes the same outline. Other swatches are unchanged.
- The larger preview and label-column rows apply above 640px only. A game with more than five reels still previews five, and the game palette stays inside previews.

### Slice 20: Labelled Game mode

- **Status:** merged in #581
- **Merge:** on green

Labelled the desktop Game mode picker and showed short mode lists as segments.

Rules:

- Desktop shows no picker for one mode. Phones keep the plain select, disabled for one mode.
- Segments need two or three modes, labels of 14 characters or fewer and a stage header at least 720px or 840px wide. Otherwise a labelled 96–160px select shows.
- Pending edits disable the picker, and removing the selected mode still falls back to the first.

### Slice 21: Analyze evidence and next steps

- **Status:** merged in #594
- **Merge:** on green

Analyze leaves Natural out of charts, legends, columns, inspectors and announcements when the run has no natural odds, and gives the reason once in the panel footer. Real zeros and single missing figures stay. Compare runs says what it is waiting for beside the disabled action, offers Open Generate where that is the next step, and names the run that lacks natural odds. Breakdown notes sit in their panel footers, exact fractions and IDs open from an info button, and the sample seed field fits a 64-character seed.

### Slice 22: Export details and first visible replay

- **Status:** merged in #594
- **Merge:** on green

A newly opened round selects its first revealed grid. An event without a grid says when the next one comes and keeps the board’s size, and a chosen event holds while the round stays open. The PAR sheet puts its verdict in the Distribution metrics header and its missing-evidence notes in panel footers, with strip and weight facts heading their tables. The inspector groups Markdown, CSV and HTML under Download, keeps Copy Markdown apart, and its status messages no longer say “verified”.

### Slice 23: Stage marks backed by evidence

- **Status:** merged in #597
- **Merge:** on green

A stage tick now says what Studio can prove about the current draft, and a visit alone never earns one. When there is no tick, the open rail shows a short note, and the tooltip and description give the full reason. A passed Optimize without a candidate shows a dash. Phones draw the tick or dash as a 14px badge on the stage icon and carry the reason in the description.

Rules:

- Untouched defaults count once a later stage has been opened, and a matching result counts as passing Game, Targets and Optimize. A passed stage stays passed until the draft closes.
- Game and Targets register their own `evidence` in the stage registry. A stage without it never ticks. Issue counts, Paytable suggestions and feasibility do not affect a mark.
- An unapplied edit marks only the stage that owns it, passed or not.
- Optimize ticks while an Apply is in the active history and the game, mix, wager and feature targets equal a draft that an Apply produced in this session.
- Generate ticks for a verified result that belongs to this game, matches it and has no gaps. It says “Checking the result” until the result, its link and the comparison are all known.
- The open stage shows its number and no note, except “optional” and a lock’s reason. Analyze and Export never tick.

### Slice 24: Section links and browser history

- **Status:** merged in #592 and #601
- **Merge:** on green

#592 stopped Back, Forward and Home from losing work. An older entry of the open game shows its stage in place, another game’s entry shows Home with the draft still open behind it, choosing the open game returns to its edits, and any other choice asks before it discards them.

#601 gives each section its own link and history entry. `studio-section` names a section that isn’t its stage’s first, by its registry ID in lowercase with hyphens. One action adds one entry, even when it changes the stage and the section. Automatic changes, such as a locked or unknown section, replace the entry. Back and Forward restore the section, stay put with a toast when they would leave an unapplied edit behind, and end a tour on the entry it covered. A link to a section that needs a result shows loading rows until the result check ends. Export opens on Readiness except from a link, Jump to, Back or Forward.

Rules for later slices:

- [The host](../../apps/emotiona/studio/src/studio/host.tsx) alone writes stage and section entries, through [`studio/route.ts`](../../apps/emotiona/studio/src/studio/route.ts). Change sections with their registry’s `select`. A new section needs only a stable ID.
- Send a section change nobody asked for through [`changeSectionAutomatically`](../../apps/emotiona/studio/src/model/automatic-section.ts), so it replaces the entry.
- Loading or creating a game for a choice on Home takes the turn’s signal and stops with it. See [`untilTurnEnds`](../../apps/emotiona/studio/src/model/opening-turn.ts).

Known limits: entries of a draft that was closed without saving show Home, and so do an unsaved draft’s older entries after a reload. Document titles do not change.

### Slice 24a: Tour entry without a second rail

- **Status:** merged in #593
- **Merge:** on green

A button labelled Tour replaces the “?” Help icon. It opens one popover, or a sheet on phones, with the live tour, the tour for the section on screen and a closed All tours list. Account pages offer it too, and every launch the old launcher had stays reachable.

Rules:

- Keep the order: heading and running state, the live tour, End tour, the unapplied-edit notice, “This section” or “This stage”, then All tours, closed on each opening. Name every tour with `tourName`, ending in “tour”. No launcher is mint.
- `sectionTour` in `tour/menu.ts` maps each registry section to the tour it offers, falling back to the stage. A page with no stage offers none and marks nothing Current.
- Keep the popover 312px wide, 12px from the window’s right edge and 8px under the button, or under the lowest visible button in `.studio-shell-actions`, `.studio-pending-rule-actions` or `.studio-preview-notice` that it would cover. Opening All tours changes only its height.
- An unapplied edit disables every launcher, also on account pages, which stay open. When the control that started a tour is gone at its end, focus goes to Tour, More or “Your games”.
- Below 1100px the top bar button is a 32px icon button, and Jump to drops its “Ctrl K” key once it no longer fits.
- The popover stays in the window at least 120px tall, even over a button, and ignores buttons another layer hides.

### Slice 25: Playtest Space shortcut

- **Status:** merged in #581
- **Merge:** on green

Every entry to Playtest now focuses the cabinet, so Space spins on arrival.

Rules:

- Leave focus alone inside an open dialog, menu or tour card.
- Another focused control keeps its native Space. Studio ignores Shift+Space and input composition.
- Spin's key is a visual hint that hides, without resizing Spin, whenever Space would not reach it. The hiding rule in `playtest.css` and the handler share one control list.
- The offline verifier is unchanged.

### Slice 26: Use wide desktops without stretching rows

- **Status:** merged in #599
- **Merge:** on green

At Full width from 1600px, Payout mix puts Volatility, RTP and Feasibility in a left column of at least 308px beside Planned payout mix, the Symbols library puts its header and notes beside its table, and Overview puts Payout ranges beside the planned-to-final table. Tables of rows stop at 1100px while charts, totals and toolbars keep the full width, and a paytable with many award columns grows past 1100px before its matrix scrolls. The rule is CSS, reads the window rather than the content, and changes nothing below 1600px or in Centered. The [style guide](../emotiona/studio-design/style-guide.md) records it.

### Slice 27: The first save keeps its runs

- **Status:** merged in #570
- **Merge:** after testing

A run made before the first save belongs to the saved game, in every browser (Decision 6). After the first save, Home shows the game as Generated, a clean browser opens on its result, and Export can include the visual kit. Deleting the game also deletes those runs, their bookmarks and their packages (Decision 11), and the delete dialog says so.

Rules:

- Studio lists the open draft’s run IDs above the stages. An ID joins when the draft submits a search or sweep point without a game, including between a failed first save and its retry, or when a run is derived from a listed one. Tour runs, runs only picked from Saved results and a live search resumed from another draft stay out. Matching math never creates a link.
- The owner-only `linkRuns` action is the only way an existing run gains a link. It takes up to 64 IDs and one active game, and reports each as linked, refused or not found. It accepts only the caller’s own Lines generation runs that live run history lists and that have no saved revision and no other game. Repeating it is safe, and no run moves between games.
- Saving is unchanged. Studio links after the first draft write succeeds, sending every outstanding ID each time. It drops linked and refused IDs, and keeps one that is not found only until its submission settles. A submission that ends in an error settles after 30 seconds.
- Failures retry while the game is open, after 2 seconds, then 4, up to a minute. The third shows “Saved, but some results are not attached to this game yet. Studio will keep trying.” Outstanding IDs stay in this browser with the game, so opening it here again resumes. An archived game stops attempts until it is restored and then saved or reopened. A deleted game clears the list and ends it, so an earlier sweep’s later points stay account runs. Saving the draft as a new game ends it too.
- A resent request that names no game returns its run even if it has since been linked. Naming a different game is a conflict.
- Linking changes no quota, reservation, expiry or bookmark. Runs stay owner-only, including when the game is public.
- The list ends if the draft closes before its first save (Decision 12). Those runs stay account runs until they expire. Reopen draft keeps only the chosen name. Older runs are not backfilled.
- Duplicates, forks, copies of a shared revision and “save as new game” start with no runs and claim none.
- Saved history uses the stored link: “This game” for linked runs and “Account run” for unlinked ones, including runs that only name one of this game’s revisions. It leaves out runs of other games. This amends slice 4’s rule for the filter and label. Linking refreshes history and Export readiness in place and keeps the selection. When a reopened game had no result to select, a late link looks again and selects the newest match, unless the member picked a result or started a sweep.

### Slice 28: Generate says whether its result is current

- **Status:** merged in #573
- **Merge:** after testing

After an edit that changes the math or payout plan, Generate marks its result as earlier and makes Search again the main action. Undoing the edit restores the match.

Rules:

- The badge and header compare the run Generate shows with every committed edit, using the run draft notice’s rule: matches, changed, or unconfirmed when either payout plan is unknown. That run is the finished search on screen, or else the selected run.
- A run linked to this game reads “Matching result”, “Earlier version” when changed, or otherwise “This game”. Other runs keep “Other game”, “Account run” or no badge.
- Changed or unconfirmed puts Search again first and Analyze result second, and phones show only the first. A matching result keeps slice 5’s order or the shortfall recovery actions.
- With complete-round targets, “Review payout-only launch” is primary instead, at every width.
- Saved results refresh when a search finishes, fails, pauses or stops.
- Buckets read “Filling” only while a search or its replay runs, then “Full”, “Minimum met” or “Below minimum”.
- The rail’s Generate tick keeps its looser comparison until slice 23.

### Slice 28a: See and stop a result expiring

- **Status:** merged in #578
- **Merge:** on green

Generate and Saved history show when each result expires, with Keep and Release. Deadlines are judged by the server's time, and a release that would delete the result at once asks first. Retention and quota are unchanged.

Rules:

- Available runs with a result have the line. Running, paused, expired and tour runs do not, nor do results held in memory.
- Releasing asks when the deadline has passed or is under a minute away, and always when the server's time is unknown.
- A row becomes Expired only when the server says so. Kept runs never schedule a refresh.
- Slice 8 moves the line and its confirmation into its history dialog. That dialog must leave Escape to an open confirmation, marked `data-run-release`.

### Slice 29: An Export verdict that agrees with its button

- **Status:** merged in #575
- **Merge:** on green

One Readiness verdict card holds the run's checks, any mismatch with the draft and what the draft still needs, and its main action says the same.

Rules:

- The heading adds “for an earlier plan” or “for an earlier version” with the attention mark. A match reads “Matches your draft.”, and an unconfirmed or pending match keeps the checks' heading and adds a neutral row. A mismatch never blocks downloading the earlier result.
- The main action is the first that applies: Review save conflict (Open game menu for an archived or deleted game), Review edit, Go to Generate when checks block the package, Save and download for an unsaved draft, otherwise Verify and download. Its short reason sits beside it, or above it in the phone dock.
- Save and download fixes the run, package type and options when pressed and downloads only after the save succeeds. A failed save or check reports in the save row, the latter offering Retry download. A verification failure still [blocks the package](../emotiona/studio-design/math.md#required-checks-before-download). Any edit clears the report.
- The shell passes Export a typed blocker with a callback. Only an action marked `whilePending` stays enabled during a pending edit.
- Package, PAR sheet and Round replay show the mismatch row at the top, and the Package status panel repeats the save row without a second primary action.

### Slice 30: A way out of every pending edit

- **Status:** merged in #572
- **Merge:** after testing

Every unapplied edit in Studio can be applied or discarded from its own stage header, phone sheet or dock, and from the pending-edit notice on other stages.

Rules:

- Register each pending edit's typed input, Apply and Discard actions, and reveal handler on the draft so the shell calls them without duplicating validation or relying on a mounted form.
- Show the policy or form Apply label with Discard for Paytable awards, default increment, reel frequencies, independent weights, symbol settings and Win rules, and Discard only for invalid Targets mix values.
- Keep pending edits alive across stage switches, rotation, resize and panel changes by checking recovery on the edit's own stage; require Apply or Discard before dismissing the Inspector.
- Apply in one undo step while staying on the current stage; on rejection, return to the edit's stage, section, Inspector or phone sheet and open any closed disclosure to focus the invalid field with its error. Discard restores the last applied value without an undo step.
- Name the pending edit and its actions in the notice, accessible group label, help text and tour-blocked message.

### Slice 31: Share a game and send its evidence

- **Status:** merged in #576
- **Merge:** on green

Share is one action beside Playtest, or in the phone More sheet, that ends with a copied link. The recipient sees which game it is and whose, and Export explains how to send a result that can be checked.

Rules:

- The Share dialog owns sharing. Saved history keeps naming, comparing and forking. The dialog says who can open the link and what it discloses before it writes anything, and canceling there changes nothing.
- A share saves, names, makes public and shares as separate requests. A failure keeps the finished steps, and Try again or reopening the dialog resumes with the same operation and revision. While the game is public the dialog says so and offers Make private.
- `gameTitle` and `ownerUsername` leave the server only while the revision is shared with `showOwner`. Each `setRevisionSharing` request replaces that choice, so omitting it hides both names. See [who sees a shared revision](../emotiona/studio-design/revisions.md).
- The choice lives in a companion table, cleared by a trigger when the share changes, so the share table and schema version stay as the [previous release](../../deploy/vps/README.md) expects.
- Earlier shares keep showing the revision name alone until the owner picks “Show names”, which shares the same link again.
- A “Shared with you” card on Studio home replaces the banner. A revision that is not shared looks the same as one that does not exist. A copy takes the game’s name and keeps the revision name as its origin.
- Export and the verifier call the identities Math, Payout plan and Run hash. Labels keep the raw field name in their tooltip, and archive files keep their keys.

### Slice 32: One name and an honest promise for the live tour

- **Status:** merged in #569
- **Merge:** after testing

Home’s tour card now says “Watch a finished game play, then see how it was made”, matching a tour that opens on Playtest and ends with Game (Decision 9). Steps, order, timing and targets are unchanged.

Rules:

- Call the hands-free walk “Live tour”, the longer walk “Full tour” and a section tour by its section. Internal IDs are unchanged.
- Call the place “Studio home” and keep “Your games” as its page heading.
- Describe what the viewer sees in the live tour’s steps and closing card, without verification jargon.
