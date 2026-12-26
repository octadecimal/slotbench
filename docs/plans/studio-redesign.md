# Studio redesign

**Status:** complete
**Area:** Emotiona

Proposed on Dec 19, 2026, from the approved design study `studio-redesign@4`. All 30 slices (Slices 1–29 and 13a) merged.

[Planning index](../plans.md) · [Studio design](../emotiona/studio-design/README.md) · [Retire Studio 0.x](retire-studio-0x.md) · [Visual fidelity](studio-visual-fidelity.md) · [Guided tour](studio-tour.md)

**Goal** Every Studio screen, at 1280px and at 390px, answers the same three questions in the same place: where am I, what is selected, and what do I do next. Studio keeps its navy, mint, Inter and dark-only identity. Contributors get one token set and a committed style guide that later plans build from.

## Why

The study measured the running app at 1280×800 and 390×844 by reading computed styles. Its figures:

- **Chrome:** 201px sits above the first content on desktop (header 55, stage tabs 41, landscape band 84, then section tabs). The phone has 135px above and 64px below. The desktop header holds 13 controls in one row, and the phone header holds eight unlabeled icons.
- **Type:** Targets uses 14 text sizes and 8 weights, and no two pages share a scale. On phone Generate, 80 of 93 text elements are under 12px. Playtest has 90 of 101 under 12px at both widths, and desktop Optimize has 206 of 236.
- **Controls:** Desktop Generate shows 81 buttons, 66 of them under 40px tall. On phone Reels, 49 of 66 buttons are under 40px.
- **Colour:** Mint carries five meanings on one screen: main action, current stage, toggle on, eyebrow label and status. Analyze uses mint, amber and violet as data series, and Export shows every passed check in mint with no look for a warning or a failure.
- **Tokens:** Two token sets disagree on border, muted text, hover and warning: `--color-*` in `styles.css` and `--preview-*` in `shell.css`. A count on `e4696c9` confirms the study's figure of 712 distinct six-digit hex colours across 33,183 lines of Studio CSS.
- **Main action:** "Continue to Generate" sits at 1,360px of a 1,487px Targets page. A finished Optimize run shows two mint actions. Export › Readiness has no download button. On Home, saved games are a collapsed 44px disclosure under a 430px showcase.
- **Long pages:** A verified archive is 4,032px tall on the phone verifier, and phone Optimize is 1,782px.

The dark navy and mint identity, the flower mark, the symbol art, tabular numerals, the six-stage workflow, inspector editing, immediate edits with one undo, and Generate's filling vessels all stay.

## Decisions

The owner confirmed every decision on Dec 19, 2026. Decisions 1 to 16 approve the study's four revisions. Decisions 17, 18 and 20 to 26 were confirmed in the planning thread. Later ones were confirmed at the mockup review of the slice they name.

1. Desktop navigation moves to a 216px left rail that collapses to 56px, with stage state and nested sections. The phone gets a bottom stage bar and a scrolling section strip.
2. The landscape band leaves the stages. The art stays at the product's edges: sign-in, Home's tour card and the verifier.
3. Home leads with saved games, a still tour card and templates. The animated carousel is on sign-in only, with all five slides as animated scenes: reels spin to a win, the payout mix rebalances, a DNA helix turns over mutating genes, seeds drop into vessels, and checks draw their ticks. This is the final form after two amendments. [Desktop UX Decision 13](studio-desktop-ux.md#decisions) adds one exception (Dec 24, 2026): in a library confirmed to be empty, templates and the tour card come first.
4. Mint is removed from the data palette. The bucket ramp is `#64748a`, `#5ebef2`, `#a18aff`, `#ed91ce`, `#ffbd7d`.
5. The phone gets a 12px type floor and 44px controls.
6. Analyze and Export lock until a generation result exists, with a tooltip that names the missing step. Refined by Decision 24.
7. Playtest joins the shell as a rail tool, not a seventh stage.
8. Analyze series stop being violet, amber and mint (Rule 4a).
9. "Verify and download" moves onto Export › Readiness. Package options move to the inspector.
10. A finished Optimize run has one filled action, "Apply Champion A". After applying, the slot becomes "Continue to Generate". "Skip to Generate" is secondary.
11. Optimize tuning moves to an inspector tab once a run exists.
12. Parameter sweep carries its own action, "Adopt 1.25×". It keeps today's behaviour: one undoable draft edit through `adoptSweepPoint`, with no fork.
13. Paytable drops the glyph legend and the "edited" star. Locks and bounds show in the cell and are edited in the inspector.
14. During a tour, the card's Next is the one filled button. The target is spotlit and the rest dims.
15. The offline verifier result becomes five sections: Checks, Pool, Round replay, Playtest and Files. Once a file is loaded it has no filled action. It uses the top bar, stage header, panels and inspector without the rail.
16. Status gains a neutral fourth value, a grey dash, for "skipped" or "not run".
17. A committed style guide lives at `docs/studio-design/style-guide.md` as Markdown. It holds the rules, type roles, colour roles, component sheet and states, and names tokens by their CSS names. Token values stay in CSS as the single source. It is the first slice. Every later slice links to it and updates it when it adds a pattern. There is no rendered HTML sheet.
18. The Game › Features flow canvas keeps its current layout on the new shell and tokens. It needs its own brainstorm and plan, and this plan adds no slice for it.
19. The design language is these rules, which slices cite by rule number:
    - **Rule 1:** Three surfaces (canvas, panel, well) and one border. A fourth tone, raised, is for hover, selection and menus. Radii are 12, 8 and 4.
    - **Rule 2:** Seven type roles in whole pixels (Display 28, Title 20, Heading 15, Body 13 on desktop and 14 on the phone, Label 12, Eyebrow 11 caps, Figure 22) and three weights (400, 550, 700). **Rule 2a:** The carousel is the one place Emotiona performs.
    - **Rule 3:** Mint means forward: one filled button per screen, marks for where you are, and live progress. It is never a label, a toggle fill or data. **Rule 3a:** Status is an icon that carries the colour, and the text stays neutral.
    - **Rule 4:** Data owns its colours, and no data series is mint. **Rule 4a:** Comparison series share the range's hue: natural faded, final solid, planned dashed.
    - **Rule 5:** One place for the next step: the right end of the stage header on desktop, the dock on the phone. **Rule 5a:** Playtest's only mint is Spin.
    - **Rule 6:** Lists are rows, and one item opens in the inspector: a 320px column on desktop, a bottom sheet on the phone.
    - **Rule 7:** The workflow is the navigation.
20. The Jump to palette and the shortcut set are part of this plan.
21. The Math, Issues and Jobs panels stay reachable as further inspector tabs beside Inspector and Preview.
22. Preferences and Help are restyled in the shell slice on the drawn menu and sheet patterns, with unchanged content and no mockup of their own. That slice's pull request shows before-and-after captures of both. [Desktop UX Decision 15](studio-desktop-ux.md#decisions) replaces Help with a labelled Tour entry (Dec 24, 2026).
23. Home keeps the columns as drawn. Where the saved-games response already carries the data, the list derives the column. Where it does not, the Home slice may add a small read-only field to that response. Anything that needs a migration or new stored state goes to the owner before the pull request opens.
24. Analyze and Export show the lock mark while the game has no generation result, but they stay enterable. Only the sections that need a result are locked, so Analyze › Parameter sweep and the Export draft PAR sheet open as today. Decision 27 keeps both flows there. This refines Decision 6.
25. Generate's Bucket tab shows the latest kept seeds per bucket, with the base and feature split and "Replay seed", live during a search, as the mockup draws it.
26. Home's status column shows Draft and Generated only. The mockup's third status, Verified, is left out, because Studio keeps no lasting record of a verified export. Slice 23's pull request lists it as an approved deviation.
27. Parameter sweep stays in Analyze, and the draft PAR sheet stays in Export. With no generation result, Analyze opens on Parameter sweep and says why its other sections are locked. (Slice 17, Dec 19, 2026)
28. On Sessions, Convergence and Compare runs, the filled button is "Run sample" or "Compare" until there is something to read, and then "Review for export". Until then, "Review for export" is a secondary action. (Slice 17, Dec 19, 2026)
29. Convergence loses its checkpoint slider, because every checkpoint is a row. Sessions loses "Playtest interactively", because Playtest is always in the top bar. (Slice 17, Dec 19, 2026)
30. A sweep starts in one step. The points and the cost show as it is set up, so "Preview sweep" goes away. (Slice 17, Dec 19, 2026)
31. A finished sweep keeps the figures that Slice 16's mockup leaves out. Final RTP, volatility, feature entry and coverage go in a "More" menu on the chart, and "Reproduce" for the current value goes in the inspector's Sweep tab. (Slice 17, Dec 19, 2026)
32. The account pages keep the open game's name and save state, Jump to, Help and the account menu in the top bar. Undo, Redo and Playtest are left out, because they act on a game that is not on screen. (Slice 27, Dec 19, 2026) [Desktop UX Decision 15](studio-desktop-ux.md#decisions) replaces Help with Tour here too (Dec 24, 2026).
33. On Accounts, selecting a row opens that account's actions and recent sessions in the inspector, or in a sheet on the phone. (Slice 27, Dec 19, 2026)
34. "Add member" is the filled button on Accounts. It opens the form in the inspector or a sheet, so the list comes first. (Slice 27, Dec 19, 2026)
35. Operations gets one overall status: amber for a full limit or a locked sign-in, red for a failed job. A search that runs out of seeds or retained outcomes shows amber in the lists and leaves the overall status alone. (Slice 27, Dec 19, 2026)
36. Long Operations lists start at five rows with "Show all". Everything stays on one page, in today's order. (Slice 27, Dec 19, 2026)
37. The phone's More sheet also has "Your account", and "Accounts" for a root account, above the account row. This adds to Slice 3's mockup. (Slice 27, Dec 19, 2026)
38. When a package fails its checks, the verifier's other four sections still open and say why they are empty. Slice 24 may keep them disabled until Slice 25 lands. (Slice 25, Dec 19, 2026)
39. In the verifier's Files section, a file's contents open in a wide panel under the list, with its size and digest in the inspector. The phone shows both in one sheet. (Slice 25, Dec 19, 2026)
40. When a package has no artwork, the verifier shows each symbol by its name, once. It does not borrow Studio's icons. (Slice 25, Dec 19, 2026)
41. Space starts a spin in the verifier's Playtest, as in Studio. It still skips to the result while a spin plays. (Slice 25, Dec 19, 2026)
42. A win rule has one editor, in the inspector. Direction, minimum matches and awards apply at once. The other settings wait for "Apply win rules", which is the filled button while they wait, with Discard beside it. (Slice 10, Dec 19, 2026)
43. In a game without paylines, Paylines stays and says how the game pays. Add line and Load preset stay. (Slice 10, Dec 19, 2026)
44. Four duplicates go: Overview's Playtest button, the second link to Win rules on Paylines, "Between rules" on Win rules (the same setting as "Across rules"), and the inspector's colour list on Theme. (Slice 10, Dec 19, 2026)
45. Deleting unused artwork asks first, with the standard confirm. (Slice 10, Dec 19, 2026)
46. Slices 7, 8 and 9 keep two things their mockups leave out. The mode picker (Base game or Free Spins) stays on the phone, at the top of the page. Artwork upload, the Auto and lock controls and Symbol settings stay in the Symbols inspector. (Slice 10, Dec 19, 2026)
47. Complete-round partitions moves to Feature contributions as "Round targets" and "Round check". Payout mix keeps the panel until Slice 12 lands, although Slice 11's mockup does not draw it. (Slice 12, Dec 19, 2026)
48. A game with two features shows one "All features" row, with each feature listed under it, because Studio keeps one target for all of them. Separate targets would need their own plan. (Slice 12, Dec 19, 2026)
49. A game with no features cannot take a new feature target, and the section offers "Add a feature" instead. A target that is already set stays visible, with a warning and Clear. (Slice 12, Dec 19, 2026)
50. The Free Spins example opens from the Targets Tools menu. (Slice 12, Dec 19, 2026)
51. The base game is grey and features are indigo (`#6789fd`) on Targets › Feature contributions and Analyze › Features. Indigo is also the sixth payout range. (Slice 12, Dec 19, 2026)
52. The filled button is "Verify and download" on Package and Round replay, and "Print / Save PDF" on PAR sheet. The draft PAR sheet fills "Go to Generate". Next in Round replay is secondary. (Slice 20, Dec 19, 2026)
53. Package options keep today's names: Math report, Replay evidence and Visual kit. Slice 19's mockup shows items a package can't contain, and a size that is not known before the package is built. Slice 19 follows this decision instead. (Slice 20, Dec 19, 2026)
54. In Package, a file's contents open in a wide panel under the list, with its facts in the inspector. The phone shows both in one sheet. (Slice 20, Dec 19, 2026)
55. Round replay's round list gains a payout filter and a seed search. (Slice 20, Dec 19, 2026)
56. The long breakdown lists get views of their own: Awards beside Symbols and Paylines, and Experiences and Natural play beside Ranges. (Slice 18, Dec 19, 2026)
57. A recorded event opens in its own inspector tab. On the phone it takes over the sheet, with a way back. (Slice 18, Dec 19, 2026)
58. Figures that repeat the rows or the inspector go, such as the feature blocks under the mode table. Their event buttons move to the inspector. (Slice 18, Dec 19, 2026)
59. Breakdowns show names instead of ids, and two decimals. The exact fraction and the id stay in the tooltip. Experiences keep four decimals. (Slice 18, Dec 19, 2026)
60. Use the drawn components to resolve the study's conflicting menu and frame tones, radii and chip text. Apply the shared classes and theme in `styles.css` to Studio, sign-in and the verifier. Give check results `.ui-status` with `data-status` set to `passed`, `attention`, `failed` or `skipped`. ([#480](https://github.com/octadecimal/emotiona/pull/480), [#510](https://github.com/octadecimal/emotiona/pull/510))
61. Pass the full allocation index to `bucketColor(index)`, counting empty ranges. Zero means no win. When colours repeat, start again at blue. ([#510](https://github.com/octadecimal/emotiona/pull/510))
62. Locate the shell header by `.studio-shell-top` in browser tests because a header inside `main` has no implicit banner role. Keep status text beside submit buttons so their accessible names stay stable. Compose custom hover and focus handlers with the corresponding `preloadOnIntent` handlers. ([#520](https://github.com/octadecimal/emotiona/pull/520))
63. Portal rail tooltips to the document body and position them against the trigger's bounding rectangle to avoid clipping in scroll containers. Portaled menus, sheets and dialogs carrying `.studio-preview` need the card background and zero minimum height. ([#520](https://github.com/octadecimal/emotiona/pull/520))
64. Use `stage-kit/` for shared empty, loading, error, confirmation, toast, connection and status states. Below Layer 7 use the shared `.ui-*` classes. Controls are 32px on desktop and 44px at widths up to 640px. Set `--studio-dock-offset` for phone toasts. Mark overlays above the draft menu with `data-studio-dialog=""` and keep the confirm scrim and dialog at z-indices 180 and 181. ([#514](https://github.com/octadecimal/emotiona/pull/514))
65. Keep the connection observer across signed-in views. Show the strip on offline events, unreachable API requests and HTTP 502, 504 or 520–524. Other responses, including 503, indicate reachability. Clear the strip on a reachable API response or a manual or online health probe without polling. ([#514](https://github.com/octadecimal/emotiona/pull/514))
66. Shortcuts yield to editing, input composition, tours and open menus, sheets or dialogs. Palette commands use the stage action resolver and its pending-edit and eligibility checks. Keyboard edits can focus a visible, enabled entry in the phone inspector. Otherwise focus the active tab and return focus to the opener on close. ([#535](https://github.com/octadecimal/emotiona/pull/535), [#527](https://github.com/octadecimal/emotiona/pull/527))
67. When actions or subtitles change independently of edits, expose a stable signal per draft through `StudioEditor.actionState`. Keep stage state private. Read `actions` and `stageSubtitle` in the shared slot with its capability and pending-edit checks. ([#536](https://github.com/octadecimal/emotiona/pull/536), [#534](https://github.com/octadecimal/emotiona/pull/534))
68. Show Whole round in Payout mix while planned per-range splits are unavailable. Link to Feature contributions for totals. If per-range splits become available, name the views after the game's actual features. ([#537](https://github.com/octadecimal/emotiona/pull/537))
69. Use shared presentation colours except for symbol art, the landscape and serialized theme palettes. Measure first-load CSS separately from total output. Include lazy and stylesheet-only chunks when measuring the whole app. ([#542](https://github.com/octadecimal/emotiona/pull/542))

## Supersedes

The redesign deliberately replaces parts of completed plans. Merging this plan is the owner's answer to each conflict below. Anything else a slice finds in conflict goes to the owner, as [approved mockups](../../AGENTS.md#approved-mockups) requires.

- **[Navigation](studio-navigation.md) and [Studio shell](studio-shell.md):** The sticky header with top stage tabs, the section tab rows, the bottom status bar and the header's 13 controls give way to the rail, the stage header, the game menu and the account menu (Decision 1).
- **[Studio landscape](studio-landscape.md):** The skyline band no longer appears in the stages (Decision 2).
- **[Visual fidelity](studio-visual-fidelity.md):** Its shell and stage mockups are replaced by this plan's. Its single right-rail inspector stays and becomes 320px wide with tabs (Rule 6).
- **[Feature showcase](feature-showcase.md), [Quick tour](quick-tour.md) and [Welcome live tour](welcome-live-tour.md):** The showcase leaves Welcome, with its stacked deck, the handoff from sign-in and the "Start tour here" link. The tour card on Home stays, as a still card (Decision 3).
- **[Studio tour](studio-tour.md) and [Live tour resequence](live-tour-resequence.md):** The step order and wording stay. The card, the spotlight and the steps that point at the old header and tabs change (Decision 14).
- **[Generation demo dashboard](generation-demo-dashboard.md):** The zero-scroll cockpit, Command Strip, Telemetry Bento Deck and right-rail console are replaced. The vessels and the seed matrix stay.
- **[Genetic optimization](studio-genetic-optimization.md):** The zero-scroll Evolution Cockpit layout is replaced (Decisions 10 and 11). The algorithm and telemetry stay.
- **[Studio Playtest](studio-playtest.md):** Playtest loses its own header and uses the shell (Decision 7).
- **[Studio analysis](studio-analysis.md) and [experiments](studio-experiments.md):** Series colours change (Decision 8). The grouped section list stays and moves into the rail.
- **[Studio export](studio-export.md):** Export still opens on Readiness. The download and its options move there from Package (Decision 9).
- **[Verify player](consumer-sdk-verify-player.md):** The one-scroll result becomes five sections (Decision 15).
- **[Studio preferences](studio-preferences.md) and [release history](release-history.md):** Preferences, layout width and Help open from the game menu and the phone's More sheet (Decision 22). The version button moves from the header to the account menu. It still opens the changelog, and required-update prompts behave as today.

## Proposed design

These are the plan's choices, not owner decisions. Merging the plan approves them.

### Work in flight

[Retire Studio 0.x](retire-studio-0x.md) is being built. Its Slice 1 merged in #464, and Slices 2 to 13 are in progress. This plan edits none of it and waits for the slices it needs:

- **Slice 1** needs no code and can start when this plan merges.
- **Every other slice** waits for `retire-studio-0x/3`, which moves every Studio file once. Slices name files by the paths they will have after that move.
- **Slices that restyle a module being split** wait for its extraction, so the extraction's zero-drift proof is not disturbed: `retire-studio-0x/4` and `/12` for the shell, `/6` for Optimize, `/8` and `/9` for Generate, `/10` for the Analyze breakdowns, and `/11` for the saved-games list.
- `retire-studio-0x/13` adds a table of folder layers. A slice that lands after it registers any new folder there.

| After `retire-studio-0x/3` | Today's path |
| --- | --- |
| `studio/shell.tsx`, `studio/shell.css`, `studio/host.tsx`, `studio/gate.tsx` | `studio-preview/shell.tsx`, `shell.css`, `host.tsx`, `auth/gate.tsx` |
| `studio/saved-history.tsx`, `studio/workflow-help.tsx` | `studio-preview/` |
| `model/registry.ts`, `model/live-mix-display.ts` | `studio-preview/registry.ts`, `targets/live-mix-display.ts` |
| `stage-kit/inspector-slot.tsx`, `stage-kit/preferences-menu.tsx` | `studio-preview/`, `preferences/` |
| `editor/` (symbols, reels, paytable, paylines, win rules, theme) | `studio-preview/` |
| `optimize/fit-view.tsx` | `studio-preview/fit-view.tsx` |
| `tour/` | `tour-v1/` |
| `showcase/landscape.tsx` | `landscape.tsx` |

### Tokens and shared components

- **One set:** Tokens live in the `@theme` block of `styles.css`, the only stylesheet that Studio, sign-in and the verifier all load. Slice 1 names them by role, and Slice 2 defines them and removes the `--preview-*` set.
- **Shared classes:** Buttons, fields, panels, rows, chips, status icons and type roles are classes in the same file. `showcase/` and `verifier/` may not import Studio code, so they share the look through CSS, not through components.
- **Bucket colours:** Studio 1.x has no single bucket palette today. Targets uses `colors` in `live-mix-display.ts`, and Generate uses `vesselShades` in `generation/discovery.tsx`. They differ, and both contain a mint. Slice 2 replaces both with one ramp (Decision 4), with `#6789fd` as the sixth colour. Later ranges cycle from the second colour, as Targets does today.

### Keeping Studio coherent between slices

Every merge deploys, so each slice leaves Studio complete:

- **After Slice 2:** Old pages take the new token values. Colours, borders and radii converge everywhere at once. Layouts don't change.
- **After Slices 3 and 4:** The new shell wraps each stage's existing body. A stage not yet redesigned keeps its own layout inside the new frame, including any main action of its own.
- **Stages** then change one at a time. A stage is internally consistent at every merge, and the mix of old and new stage bodies is expected until the last one lands.
- **Ownership of shared surfaces:** Slice 2 owns the token file and the shared classes. Slice 3 owns the rail, top bar and phone bars. Slice 4 owns the action slot, dock and inspector host. Slice 5 owns state components. A stage slice changes these only through their registries and adds a pattern to the style guide when it needs a new one.

### Tours at every slice boundary

Tours find their targets by `data-tour` name. Those names are the contract:

- A slice that replaces an element moves its `data-tour` name to the replacement in the same pull request, at both widths. Slice 3 does this for `stage-*`, `game-tab-*`, `analyze-nav-*`, `export-tab-*`, `targets-feature-tab` and `draft-undo`.
- When a target has no replacement, the slice re-points the step in the tour catalog and updates `docs/studio-design/guided-tour.md` if the step's instruction changes.
- Every slice that changes a screen a tour visits runs `studio-tour.spec.ts` and plays the live tour in its preview. Slice 26 restyles the tour itself and changes no anchors.
- A step that clicks a control must still find it visible. When a slice puts a clicked control inside a menu or sheet, it adds the step that opens it.

### Stage state

The rail and the stage bar show one state per stage, derived from the draft and its runs. The study names the states but not every rule, so these are proposed:

- **Lock mark:** Analyze and Export while no generation result is selected (Decisions 6 and 24). A marked stage stays enterable.
- **Why "selected":** It is the only test Studio can make without an API change, and it is the test today's Analyze and Export already use. The run selection is account-wide and carries no game, and the generation history response has no game id, so "this game has a run" can't be computed for draft runs. A member who has saved results but none selected picks one from Generate's saved results, as today. Desktop UX slices [4](studio-desktop-ux.md#slice-4-identify-saved-game-runs-reliably), [5](studio-desktop-ux.md#slice-5-reopen-on-a-usable-result) and [27](studio-desktop-ux.md#slice-27-the-first-save-keeps-its-runs) have since added the game ID to history, a selection per open draft, and links for runs made before the first save. The locks still depend only on whether a result is selected.
- **Locked sections:** A section is locked when it reads the selected result and none is selected. On Analyze that is Overview and Distribution, which open to a "choose a result" prompt today, and Sessions, Symbols & lines, Features, Pool diversity and Convergence, which are disabled today. Parameter sweep and Compare runs stay open, as today. On Export, Readiness stays open and says what is missing, PAR sheet stays open and shows the draft sheet marked unverified, and Package and Round replay are locked, as they are disabled today. A new section declares which kind it is in the stage registry.
- **Tooltip:** A locked section, and the stage's lock mark, name the missing step: "Generate or select a result first".
- **Never locked while unknown:** The run selection restores and verifies a saved run after the page opens. Until that settles, nothing is marked, locked or redirected, so a link or a restored position waits for the answer. A tour sandbox is exempt, because the live tour opens on Export before its sandbox run exists.
- **Section links:** [Desktop UX slice 24](studio-desktop-ux.md#slice-24-section-links-and-browser-history) adds the section to a link and to browser history (Dec 24, 2026, chosen under the owner’s Dec 23 delegation). A remembered position still names only the stage.
- **Redirects:** Once the selection has settled, a saved position or a link that points at a locked section opens that stage's first open section (Parameter sweep, or Readiness) and shows the tooltip's sentence as a notice. Entering a marked stage from the rail does the same.
- **Optional:** Optimize. It shows a dash once the member has moved past it with no applied candidate that still matches the draft.
- **Done:** Only what Studio can prove about the current draft (amended Dec 24, 2026, chosen under the owner’s Dec 23 delegation). Game and Targets once the member has moved past them, or a matching result proves them, with no unapplied edit and a valid committed revision. Optimize while an applied candidate still matches the draft. Generate once a verified result that belongs to the draft matches it with no gaps. [Desktop UX slice 23](studio-desktop-ux.md#slice-23-stage-marks-backed-by-evidence) has the rules. Analyze and Export are never marked done, because Studio keeps no lasting record of a verified export.

### Standard checks

Each slice's Verify adds to these:

- `corepack pnpm check`, and the named specs with `corepack pnpm exec nx run studio:e2e -- <spec>`. CI runs the full suite.
- **Capture pairs:** For each frame in the slice's mockup, capture the implementation in the same state at 1280×800 and 390×844 and put the pairs in the pull request. Fix every difference or list it for the owner.
- **Preview:** Start Studio from the slice's worktree with demo data, share it on the tailnet, and check the changed screens on a phone.
- **Editing:** Where the slice touches an editor, check undo and redo, and save and reopen.
- **Budget:** Stay inside the JavaScript and CSS limits that `retire-studio-0x/4` adds to `verify-build.test.ts`, or raise them deliberately in the pull request.
- **Style guide:** Update `style-guide.md` when the slice adds a pattern.

Studio has no screenshot baselines. Its specs assert computed colours and sizes in places. Slice 2 owns updating every assertion that a token or bucket colour changes, and each later slice updates the assertions for the screens it changes.

## Slices

Slice 1 can start at merge. Slices 2 to 4 run in order, and Slice 5 can run beside 3 and 4. After Slice 2, Slice 22 can start, and Slice 24 once the layer table has merged. Slice 23 follows Slices 3, 5 and 22. After Slices 4 and 5, Slice 6, the stage slices (7 to 9, 11, 13 to 15, 19, 21) and Slice 26 are independent of each other and can run together. Slice 13a changes no screen and can start after `retire-studio-0x/3`. Slice 14 waits for it. Slices 10, 12, 17, 18, 20, 25 and 27 cover pages the study did not draw, so each waits for its own mockup review. Slice 28 closes the plan.

### Slice 1: Style guide

- **Status:** merged in #480
- **Merge:** on green

Added [the Studio style guide](../emotiona/studio-design/style-guide.md) with the numbered rules, colour and type roles with their token names, size and space, the component sheet, the four status values, the shared states and the measured contrast ratios. The Studio design README links it and lists what the redesign supersedes.

Rules:

- Build from `docs/studio-design/style-guide.md`, cite its rules by number, and add a new pattern to it in the same pull request.
- Define the tokens under the guide’s names. `--color-hover` becomes `--color-raised`, and `styles.css` is the single source of values.
- A locked stage stays enterable, only result-dependent sections lock, and the tooltip reads "Generate or select a result first".

### Slice 2: One token set and shared components

- **Status:** merged in #510
- **Merge:** on green
- **Depends on:** Slice 1, retire-studio-0x/3 and retire-studio-0x/8

Studio, sign-in and the verifier now share the theme and component classes in `styles.css`. The [style guide](../emotiona/studio-design/style-guide.md#components) lists the classes and their states. Targets, Generate and the weight inspector use one payout colour ramp.

Rules:

- Use the shared CSS classes at all three entry points. Keep token values in the `@theme` block of `styles.css`.
- Get payout colours from `bucketColor(index)` in `model/bucket-color.ts`. Zero is no win. Paying ranges cycle from blue through indigo.
- Use `.ui-status` with `data-status` set to `passed`, `attention`, `failed` or `skipped` for checks.

### Slice 3: Navigation shell

- **Status:** merged in #520
- **Merge:** on green
- **Depends on:** Slice 2, retire-studio-0x/4, retire-studio-0x/11, retire-studio-0x/12 and saved-game-lifecycle/4

Replaced the old sticky Studio header, stage tabs, landscape band, in-page section tab rows and bottom status bar with the 48px desktop top bar, collapsible 216px/56px left workflow rail (with nested stage sections, Playtest rail tool, and Target RTP / Hit rate footer), stage header, Game menu, Account menu, and phone top bar, scrolling section strip, 64px fixed stage bar and More sheet (including Decision 37 account rows). Added stage state derivation, result-only section locking with `"Generate or select a result first"` notices and redirects (Parameter sweep for Analyze, Readiness/PAR sheet for Export), wait-while-settling for restored generation runs, tour-sandbox exemption, and menu/sheet restyling for Preferences and Help, integrated with Slice 5's `ConnectionStrip`, `ToastHost`, and `ConfirmDialog`.

Rules:

- Declare per-stage navigation sections (`sections`) and stage subtitles (`stageSubtitle`) on `StudioEditor` / `StudioRegistry` so the desktop rail and phone section strip render them from one source while passing `shellSections` to hide duplicate in-page tab rows.
- Wait until `GenerationSelection.settled` is true before locking or redirecting Analyze/Export sections so links and restored positions on slow connections do not lock prematurely, and keep locked sections open when `sandbox` is active for guided tours.
- Persist desktop rail collapse in `localStorage` (`emotiona:studio-rail-collapsed`), force the rail expanded during tour sandboxes, compose `preloadOnIntent` with hover/focus tooltip handlers, and keep `<main>` with `--studio-preview-sticky-height` and phone `--studio-dock-offset` (`calc(64px + env(safe-area-inset-bottom, 0px))`) so `ConnectionStrip` and `ToastHost` align cleanly.
- Ignore outside interactions inside `[data-studio-dialog], [data-sharing-dialog]` on both the Game menu and Account menu, and keep `.studio-preview.ui-menu` / `.ui-sheet` / `.ui-dialog` on `--color-card` with `min-height: 0`.

### Slice 4: Action slot, dock and inspector host

- **Status:** merged in #523
- **Merge:** on green
- **Depends on:** Slice 3

Moved Continue to Targets into the desktop stage header and phone dock. The 320px inspector column and phone sheet share tabs, preserve unapplied edits when switching tabs and show the game summary when nothing is selected. On phones, Done returns focus to the opening row and More opens Inspector directly.

Rules:

- Use `StudioEditor.actions` to declare one primary and up to two secondary actions. Set `running` to leave all actions unfilled. Keep stage-owned controls in place until their slice moves them.
- Use `--studio-dock-height` for the 64px phone dock. `--studio-dock-offset` includes the stage bar and any visible dock. Add the bottom safe area once when positioning content and toasts.
- Register tabs through `StudioRegistry.panels` and render stage-specific inspector content through `StageInspector`. Keep the inspector mounted across tab switches so selections and pending edits survive.

### Slice 5: Shared states

- **Status:** merged in #514
- **Merge:** on green
- **Depends on:** Slice 2, retire-studio-0x/4, retire-studio-0x/11 and saved-game-lifecycle/4

Added shared state CSS classes in `styles.css` and `stage-kit/` components for empty states, 300ms-delayed skeletons, load errors, field errors, responsive confirmations (dialog on desktop, bottom sheet on phone), one-at-a-time toasts, the connection strip, and four-value Rule 3a status rows. Migrated saved-history dialogs (rename, archive, delete, share, make-private), exit confirmation, account dialogs, welcome empty/loading/error states, and `LazyBoundary` onto them, and mounted `ConnectionStrip` and `ToastHost` in the shell and host.

Rules:

- Build empty, skeleton, error, field error, confirm, toast, connection-strip and status-row states from `stage-kit/` components (or their `.ui-*` classes in `styles.css` below Layer 7), keeping controls at 32px desktop and 44px phone (`max-width: 640px`).
- Mark modal overlays and dialogs opened over the desktop draft menu with `data-studio-dialog=""` and keep confirm scrims/dialogs at `z-index: 180`/`181` so they stack above the draft menu and phone sheets without dismissing the draft menu.
- Set `--studio-dock-offset` on phone layouts with bottom chrome so `ToastHost` sits above the stage bar and Slice 4's dock.
- Trigger `ConnectionStrip` only on unreachable `/api/*` network rejections, proxy/edge unreachable statuses (`502`, `504`, `520`–`524`), or browser `offline` events (keeping `503` and other HTTP replies as ordinary replies), keep the observer installed at app level across signed-in surfaces, and clear it automatically on any reachable `/api/*` response or a manual/online `/api/health` probe without polling.

### Slice 6: Jump to palette and shortcuts

- **Status:** merged in #535
- **Merge:** on green
- **Depends on:** Slice 4 and Slice 5

Jump to searches stages, sections, draft symbols, and current stage actions. The shortcut set covers navigation, the rail and inspector, Playtest, help, save, undo, and redo.

Rules:

- Palette actions share the stage action resolver and its eligibility and pending-edit rules.
- Search lists locked sections with the shell's lock reason. A symbol opens in the existing inspector.
- Studio shortcuts yield to editable fields, input method composition, visible menus, sheets, and dialogs, and active guided tours.

### Slice 7: Game › Symbols

- **Status:** merged in #525
- **Merge:** on green
- **Depends on:** Slice 4 and Slice 5

Symbols has a read-only table with a share bar in the symbols' art colours and a two-line list on the phone. The shared inspector and sheet edit weight, clustering, and tier, retain artwork and fit controls, and show where the symbol is used.

Rules:

- Change symbol settings through the inspector or phone sheet. Weight and clustering edits use the draft's undo and redo history.
- Carry the selected symbol into Paytable and Reels when following its usage links. Read usage from the active game mode and keep symbols shared across modes.

### Slice 8: Game › Reels

- **Status:** merged in #526
- **Merge:** on green
- **Depends on:** Slice 4 and Slice 5

Shipped an outlined visible window, larger stop targets, and a desktop Composition panel that counts symbols on each strip. The shared inspector and phone sheet edit the selected stop and show its reel length, bounds, and locks.

Rules:

- Keep the mode picker at the top on phones (Decision 46). Stop targets are 40px high on desktop and 48px high on phones. Wider banks scroll inside the Reels panel.
- Shift each reel by the requested delta and wrap by its own length. Scrubbing and dragging leave the draft history alone.
- Stop edits respect reel lengths, symbol counts, and locks. Inserting or removing a stop shifts lock indices with the stops they protect.

### Slice 9: Game › Paytable

- **Status:** merged in #527
- **Merge:** on green
- **Depends on:** Slice 4 and Slice 5

Paytable displays award locks and bounds in place, plots each row's award shape on desktop, and lists infeasible rows with a Show action. Selecting a cell opens the shared inspector or phone sheet for award editing and row suggestions. The stage header and dock carry the forward action.

Rules:

- Show locks and bounds directly in the cell. Keep the legacy policy glyphs out of the table and legend.
- Keep the phone Game mode picker above the matrix and preserve inherited and overridden paytables.
- Keep Apply and Cancel next to buffered award, lock, bounds and step edits. Reversing an unapplied lock leaves unrelated inputs intact.
- Let keyboard commands that explicitly enter editing request a visible, enabled control when the phone inspector opens. The active tab keeps its default focus for other openings.
- Preview suggestions in the shared inspector and apply a row as one undoable edit, respecting locks, bounds, steps and tier order.

### Slice 10: Game › Overview, Paylines, Win rules and Theme

- **Status:** merged in #530
- **Merge:** on green
- **Depends on:** Slice 4 and Slice 5

Overview shows themed reels and a linked game summary. Paylines, Win rules and Theme use rows and the shared inspector, with a sheet for phone edits.

Rules:

- Keep line-set actions with the list and edits to a selected line in the inspector. Games without paylines explain how their rules pay and keep Add line and Load preset.
- Edit each win rule in one inspector. Valid direction, minimum-match and award edits apply immediately to committed rules. A buffered rule change owns Apply win rules and Discard until it is settled.
- Edit each theme color or the game logo through its inspector. Confirm permanent deletion of unused artwork.

### Slice 11: Targets › Payout mix

- **Status:** merged in #531
- **Merge:** on green
- **Depends on:** Slice 4 and Slice 5

Put planned RTP, hit rate, volatility and minimum seeds above the live payout mix. Align the chance and RTP bars, show the average pay for each range, and use the shared inspector and phone sheet for edits. Tools holds synthesis, Optimize to target, maximum return policy and Playtest.

Rules:

- Show the planned distribution for the whole round. Feature contributions holds aggregate feature targets. Decision 47 keeps Complete-round partitions on Payout mix until Slice 12 moves it.
- Derive each average from its RTP contribution and chance in units of the active wager. Use a dash for zero chance or missing return.
- Group each edit into one undoable rebalance and use the prior and current ledger values for its amber marks.

### Slice 12: Targets › Feature contributions

- **Status:** merged in #537
- **Merge:** on green
- **Depends on:** Slice 11

Feature contributions now shows planned RTP by mode, editable round targets, and seeded Round check results. The Tools menu opens the isolated Free Spins practice game.

Rules:

- Payout mix shows Whole round and links to Feature contributions for overall base and feature totals. If planned per-range splits become available, name views for the game's actual features.
- Studio stores one combined feature contribution target. List configured features together and keep a saved target visible and clearable after its features are removed.
- Use grey for base contributions and indigo for feature contributions on Targets and Analyze. Keep complete-round target and replay evidence alongside Feature contributions.

### Slice 13: Optimize

- **Status:** merged in #536
- **Merge:** on green
- **Depends on:** Slice 4, Slice 5 and retire-studio-0x/6

Optimize shows the selected result against the draft and targets, fitness playback, the population and ranked candidates. The inspector starts on Tuning and shows grouped pending edits for a candidate. Apply makes one undoable change and switches the main action to Continue to Generate.

Rules:

- Stages with asynchronous actions or subtitles expose a stable per-draft signal through `StudioEditor.actionState`. Read the current values through `actions` and `stageSubtitle`, keeping pending-edit and capability checks in the shared slot.
- Keep comparisons separate from the draft until Apply. Undo restores completed playback and the selected candidate only at the original revision, before another search or tuning change supersedes the comparison.
- Preserve the fixed generation budget during streaming and limit scrubbing to available frames. Until target has no fixed denominator. Use the final ranking to identify the applied champion.

### Slice 13a: Live kept seeds in generation progress

- **Status:** merged in #505
- **Merge:** on green
- **Depends on:** retire-studio-0x/3

Per-bucket progress lists each payout's newest kept seeds with their base and feature split, and `GET /api/generation/jobs/{id}/kept-seeds` gives the same list for a finished run. A listed seed replays while its own job runs: the request waits its turn for a run slot and plays only that round. Studio decodes both as `latestKept` on each bucket in `runs/report.ts`, and adds the splits to finished and reopened results after they load.

Rules:

- Never add fields to the `/result` document or to `Outcome`. Archives record that document's digest, and exports require a rebuilt result to match it byte for byte. Carry new evidence beside it, bound by `resultDigest`.
- `latestKept` holds at most eight seeds, newest first. Treat the list and each `split` as optional: a finished result shows its seeds before their splits arrive, and the splits can fail to load.
- Replay a listed seed through `trace/{ordinal}`. It can wait for a batch to finish, so show a pending state, and handle a 429 when eight replays already wait.

### Slice 14: Generate

- **Status:** merged in #534
- **Merge:** on green
- **Depends on:** Slice 4, Slice 5, Slice 13a, retire-studio-0x/8 and retire-studio-0x/9

Generate shows one live progress headline above the payout vessels, seed stream and retained pool. Bucket, Run and Weights share the inspector. Members can replay a kept seed during search and save a new result with a pinned conditional share.

Rules:

- Keep the live count and estimate independent of playback. Start in the header or phone dock, keep Pause and Resume secondary and enable Analyze result only for a usable result.
- Show the newest kept seeds even when splits are unavailable. Accept late splits for the matching run and cancel stale replay requests when the run, bucket or seed changes.
- Use the Targets colours for vessels and kept seeds. Stop the drops and fill transitions under reduced motion.

### Slice 15: Analyze › Overview and Distribution

- **Status:** merged in #529
- **Merge:** on green
- **Depends on:** Slice 4 and Slice 5

Analyze adds a verified run picker, Review for export in the stage header and phone dock, and a plan match chip. Overview compares the three sources with range colours and a final-minus-planned column. Distribution shows exact payouts on a log scale and in expandable rows, with retained-round evidence and replay in the inspector.

Rules:

- Register a view's primary action through `useAnalyzeViewActions` in `model/analyze-actions.ts`. The view can supply its own action, with Review for export and the run picker provided by the Analyze frame.
- Use the same metric values for a chart and its rows. Announce the series and value for each chart control, and keep unavailable values distinct from zero. A run with no natural odds at all leaves Natural out and gives the reason instead (Dec 24, 2026, [desktop UX slice 21](studio-desktop-ux.md#slice-21-analyze-evidence-and-next-steps)).
- Use the range colour for Natural, Planned and Final. Distinguish them with a faded fill, a dashed mark and a solid fill respectively.

### Slice 16: Analyze › Parameter sweep

- **Status:** merged in #540
- **Merge:** on green
- **Depends on:** Slice 15

Redesigned Parameter sweep with inline settings, a chart against the plan target, selectable result rows and a point inspector. The desktop header and phone dock carry the sweep action.

Rules:

- Adopt through `adoptSweepPoint` in one undoable draft edit. The center and stale points remain ineligible for adoption.
- Keep final RTP, volatility, feature entry, coverage and current-value reproduction available until Slice 17 moves their controls.

### Slice 17: Analyze › Sessions, Convergence and Compare runs

- **Status:** merged in #541
- **Merge:** on green
- **Depends on:** Slice 15 and Slice 16

Sessions and Convergence use charts and selectable rows with replay or checkpoint evidence and run details in the inspector. Compare runs shows return by range and gives each verified run its own provenance. Parameter sweep shows values and search cost before it starts, and Distribution opens payout and range evidence sheets on phones.

Rules:

- Keep Review for export secondary until a sample or comparison is available. Once evidence is available, make it the filled action for members who can export.
- Run again uses the seed shown in setup. New sample requests a fresh seed.
- Prepare sweep values and cost without creating jobs. Keep extra chart metrics in More, reproduce the current value from the Sweep tab, and preserve stale and current-point adoption guards.
- Keep one verified Run picker across Analyze sections. With no selected result, Analyze opens Parameter sweep and explains the sections that require a result.

### Slice 18: Analyze › Symbols & lines, Features and Pool diversity

- **Status:** merged in #539
- **Merge:** on green
- **Depends on:** Slice 15 and retire-studio-0x/10

Analyze now uses selectable rows for Symbols, Paylines, Awards, Features, Ranges and Experiences. Natural play has its own view, and the shared inspector steps through recorded events in its Event view on desktop and phone.

Rules:

- Keep symbol art and its colours in attribution views. Use grey for the base game, indigo for features, and a single range hue for natural and final comparisons.
- Use names in breakdowns and retain identifiers and exact fractions in tooltips. Use two decimal places for breakdown figures and four for experience chances.
- Open event examples from the selected row's inspector and use the selected run's recorded ledger for replay.

### Slice 19: Export › Readiness

- **Status:** merged in #528
- **Merge:** on green
- **Depends on:** Slice 4 and Slice 5

Readiness shows one frozen-run verdict, with check evidence inline on desktop and in a sheet on the phone. The stage header and dock offer Verify and download. The inspector holds the package type and optional contents, and an unsaved draft can be saved from its check row.

Rules:

- Readiness and Package share the same options and download gates. Saving the active draft does not change the selected run’s frozen evidence or provenance.
- Package integrity remains not run until the download verifies and reopens the serialized archive.
- Maximum return uses the frozen run’s return policy. A natural-limit threshold can be exceeded. Leaving Export or opening Playtest cancels in-progress verification, and returning allows a fresh attempt.
- Package options are Math report, Replay evidence and Visual kit. The contents preview lists the files selected for the archive.

### Slice 20: Export › Package, PAR sheet and Round replay

- **Status:** merged in #538
- **Merge:** on green
- **Depends on:** Slice 19

Package lists files as rows, with facts in the inspector and contents below the list on desktop or together in the phone sheet. PAR sheet uses the shared panels and offers printing from the stage action, and Round replay adds seed search and payout filters alongside its event inspector.

Rules:

- Package and Round replay use the same Verify and download gate and options as Readiness, including unsaved-draft, frozen-evidence and cancellation checks.
- A retained PAR sheet offers Print / Save PDF. A draft PAR sheet offers Go to Generate with secondary printing. Appendices, downloads and Package settings stay accessible from the inspector.
- Seed search matches the normalized numeric ordinal exactly. Search and payout filters leave the active replay in place until a result is chosen. Step through opens the round shown in the file preview and dismisses the phone sheet.
- Round replay keeps the selected event and its mode heading in view. The event inspector derives its award, line and multiplier labels from the recorded replay.

### Slice 21: Playtest in the shell

- **Status:** merged in #532
- **Merge:** on green
- **Depends on:** Slice 4 and Slice 5

Playtest now shares Studio’s navigation, inspector and phone dock. Spin is the only mint action, and selecting a recent result opens This spin. Returning to editing stops playback and keeps the settled session.

Rules:

- Keep Space available for Spin and use the shell stage buttons for return navigation.
- Open the phone Auto menu before targeting `playtest-auto-50` in the tour.
- Keep symbol names available to screen readers and give the disabled Final pool control a reason.

### Slice 22: Sign-in and the carousel

- **Status:** merged in #513
- **Merge:** on green
- **Depends on:** Slice 2

Sign-in now pairs the redesigned form (44px labelled fields, one filled mint submit button, quiet offline verifier link, and shared-token notices and errors) with `SignInCarousel` in `showcase/sign-in-carousel.tsx`, showing five CSS-animated scenes (Reels, Targets, Genetic, Generate, Export) over the landscape on desktop and below the form on phones. Sign-in no longer writes a showcase handoff, while `FeatureShowcaseHero` remains untouched for Welcome until Slice 23.

Rules:

- Keep `SignInCarousel` and its scenes inside `showcase/` with zero imports from private Studio modules, using the shared tokens and classes in `styles.css` so `sign-in.html` never bundles private Studio code.
- Base styles for every carousel scene must render its finished resting state so pausing or reduced motion (both `prefers-reduced-motion: reduce` and the Studio motion preference) leaves no half-finished scene or stray timer.
- Keep automatic carousel advances silent (`aria-live="off"`) and announce only manual tab selections (`aria-live="polite"`).

### Slice 23: Home

- **Status:** merged in #524
- **Merge:** on green
- **Depends on:** Slice 3, Slice 5, Slice 22 and retire-studio-0x/11

Home leads with saved games in a desktop table and two-line phone rows, with direct reopen and an Actions menu. A still live-tour card and templates replace the showcase, with New game as the filled action.

Rules:

- Open the saved-games list with usable names, edit dates and actions. Request the kind, target RTP and generation status in a separate bounded batch for the loaded page's drafts. Keep the detail cells neutral while the batch is pending or when it fails.
- Show Draft or Generated from the presence of a retained generation result linked to that game. Progress uses only the saved draft, its resolved target and a retained result. Decision 26 omits Verified.
- Keep search, lifecycle actions, Personal library, and the version button available from Home. The live-tour launcher retains its `welcome-live-tour` anchor.

### Slice 24: Offline verifier: frame and Checks

- **Status:** merged in #517
- **Merge:** on green
- **Depends on:** Slice 2 and retire-studio-0x/13

Redesigned the offline verifier (`/verify`) with the shared top bar, stage header, five-section navigation (`Checks`, `Pool`, `Round replay`, `Playtest`, `Files`), 320px desktop inspector (`Check` and `Scope` tabs), and phone bottom sheet and dock, plus the empty dropzone over `SkylineArt` moved to `apps/studio/src/skyline-art.tsx`. Archive checks keep their exact logic and wording, skipped/unreached checks render as neutral grey dashes, failed archives never appear verified, and loading another file replaces all previous state atomically while keeping Pool, Round replay, Playtest, and Files intact inside the new frame for Slice 25.

Rules:

- Keep `apps/studio/src/verifier/` strictly isolated from Studio code and dynamic imports; its only allowed local imports in `apps/studio/module-layers.mjs` are `brand.tsx`, `skyline-art.tsx`, and `grid-motion`.
- Announce each loaded archive's verdict once from a single root live region, reset all archive state immediately when another file starts loading or fails, and keep Playtest/Round replay stopped whenever their section is left.
- Use `.ui-status` with `data-status` set to `passed`, `attention`, `failed`, or `skipped` for verifier check rows and verdict badges, with neutral text beside the icon and no filled mint action once an archive is loaded.

### Slice 25: Offline verifier › Pool, Round replay, Playtest and Files

- **Status:** merged in #521
- **Merge:** on green
- **Depends on:** Slice 24

Pool shows the exact figures, payout bands and a link to the first round for each payout, and Round replay opens event facts and raw JSON in the inspector. Playtest puts the session in the inspector and Spin in the phone dock, while Files opens contents below the desktop list or with metadata in one phone sheet. All four sections explain the failing check on rejected packages and use the offline consumer for archive verification, replay projection, weighted sampling and file bytes.

Rules:

- Keep the desktop inspector and phone sheet in the verifier shell. A selected file displays its contents under the list on desktop and beside its metadata in the same sheet on a phone.
- Render a symbol with its archive artwork or one name. Only Spin uses the filled action style. Space starts or settles a spin when focus permits it.
- Keep all five sections available after a failed load. Use that package's failing check to explain the four empty sections, and discard the previous archive's selections, session and playback on replacement.

### Slice 26: Live tour

- **Status:** merged in #533
- **Merge:** on green
- **Depends on:** Slice 4

The live tour now shows a white spotlight, a panel with step progress and time left, and one filled Next button. On phones the panel replaces the dock and moves into an open inspector sheet. Ending the tour restores focus to the launcher and the previous scroll position.

Rules:

- Keep tour targets, step copy and timing in the catalog. Reduced motion starts paused and hides the virtual cursor.
- Reserve the measured card height above the phone stage bar. Keep controls in an open inspector reachable inside its focus trap.

### Slice 27: Accounts and Operations

- **Status:** merged in #522
- **Merge:** on green
- **Depends on:** Slice 3 and Slice 5

Moved Your account, Accounts and Operations under the Studio top bar while preserving the open game and its save state. Accounts now shows member actions, sessions and Add member in a desktop inspector or phone sheet. Operations shows server health, links to the affected telemetry, and expands long lists in place.

Rules:

- Keep the account modules below the Studio and stage-kit layers. Reuse the shared surface classes and leave root authorization with the existing account and service checks.
- Keep the game context and Help on account pages. Add Jump to to these pages when Slice 6 adds it to the shell.
- Show seed-budget and retained-outcome shortfalls as amber in Operations lists. Exclude them from the overall status.

### Slice 28: Retire the old look

- **Status:** merged in #542
- **Merge:** on green
- **Depends on:** Slice 6, Slice 7, Slice 8, Slice 9, Slice 10, Slice 11, Slice 12, Slice 13, Slice 14, Slice 16, Slice 17, Slice 18, Slice 19, Slice 20, Slice 21, Slice 22, Slice 23, Slice 25, Slice 26 and Slice 27

Removed obsolete styling, consolidated the shared tokens and added a hex-colour guard. From pre-Slice 2 through pre-cleanup main to this revision, uncompressed CSS measured 363,882 → 236,590 → 239,688 B for first load, 363,882 → 446,536 → 443,023 B with lazy Studio styles, and 392,099 → 488,859 → 486,832 B across all entries. First load meets the 240,000 B cap, and the build coordinator approved an exception for the all-entry target against pre-Slice 2.

Rules:

- Use the presentation roles in `styles.css`, including violet for ordinary retriggers, expansions and locks. Symbol and landscape artwork and serialized theme-kit palette fields keep their own colours. The Theme field's hex example remains instructional copy.
- Measure the first-load budget separately from the emitted-CSS total. Include lazy and stylesheet-only chunks in whole-Studio measurements.

### Slice 29: Use the singular for one round in the verifier

- **Status:** merged in #558
- **Merge:** on green

Added `formatRoundCount` in `apps/studio/src/verifier/format.ts` and used it in `apps/studio/src/verifier/pool.tsx` so a single round renders as `"1 round"` while zero and multi-round counts render as `"rounds"` in Pool bands, vitals, and phone entries, keeping number formatting, archive contents, and replay behavior unchanged.

Rules:

- Format verifier round counts with `formatRoundCount` so `1` uses `"round"` and `0` or larger counts use `"rounds"`.

## Considered and set aside

- **Top stage tabs with merged header rows:** It recovers about 85px, not 150, and leaves Game's eight sections as a second tab row.
- **The landscape as a 32px sliver behind the stage header:** The art is kept for the product's edges.
- **The carousel on Home:** Revision 3 drew it as a tour card beside the games list. The owner prefers Home without it.
- **Forking a draft from a sweep point:** A second draft to track for something Undo already covers.
- **Another product's look:** Emotiona keeps its own identity.
- **A rendered HTML component sheet beside the style guide:** The owner chose Markdown only.
- **A gated Features slice in this plan:** The flow canvas gets its own brainstorm and plan (Decision 18).
- **One slice for the whole shell:** Navigation, the action slot with the inspector host, and the shared states are each testable alone, and one pull request would rewrite the shell and touch every stage.

## Risks

- **Collision with the retirement build:** Every code slice waits for the retirement slices that own its files, as listed above. If that plan changes a destination path, the slice follows the merged layout.
- **Other work in flight:** `saved-game-lifecycle/4` is in progress. It adds a visibility line to `studio/saved-history/history.tsx` and two dialogs to `dialogs.tsx`, and adds nothing to Home, so Slices 3 and 5 wait for it and Slice 23 does not. [Playtest animations Slice 4](playtest-cascade-animations.md) and [Artwork Slice 8](custom-symbol-artwork-theme-kit.md) touch `playtest/`, `verifier/` and `export/`. They rebase over Slices 20, 21, 24 and 25, or those slices rebase over them.
- **A mixed look for weeks:** Old stage bodies sit in the new shell until their slices land. Slice 2 converges colours first, and the stage slices can run in parallel to shorten the period.
- **Longer phone pages:** The 12px floor and 44px controls add height. The dock and sheets keep the main action and editing in reach, and each slice checks scroll length on a phone.
- **Tours break quietly:** A renamed or removed anchor makes a step wait and time out. The `data-tour` contract and `studio-tour.spec.ts` in every affected slice catch it.
- **Unchecked platforms:** The study checked Chromium only. Slices 3 and 28 check Firefox, a physical phone and a screen reader. iOS Safari is covered only by the owner's phone test.
- **Pages without a mockup:** Seven slices are gated on a mockup review. Until each passes, its pages keep today's layout on the new shell and tokens.
- **Rust in a styling plan:** Slice 23 adds a read-only field to the saved-games list, and Slice 13a extends generation progress, results and seed replay. Each runs the Rust checks and stays inside its stated limit.
