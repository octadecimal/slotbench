# Animatica studio

**Status:** active
**Area:** Animatica
**Follows:** [Animatica foundation](animatica-foundation.md)
**Affects:** Mechanaria, Scenaria

Proposed on Dec 26, 2026 from a design discussion with the owner and an approved mockup study. Merging this plan authorizes its slices, with the merge policies below. Slices 14 to 17 and 19 also wait for the owner to approve a revised mockup, which Slice 1 makes, and Slice 18a waits for one that Slice 17a makes. Slice 18 also changes Scenaria's database, so it waits for a maintenance window that the owner agrees to. Slices 18 and 19 change Scenaria, so [merging them deploys www.scenaria.app](../../apps/scenaria/AGENTS.md#deployment). Nothing here deploys Animatica, which runs only on the owner's machines.

[Planning index](../plans.md) · [Decisions](#decisions) · [The approved mockup](#the-approved-mockup) · [Design](#design) · [For the owner to settle](#for-the-owner-to-settle) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Waiting](#waiting-until-after-january-12-2027) · [Building from this plan](#building-from-this-plan) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**If something referenced here cannot be opened, stop.** This is the owner's standing rule: *"The thread should halt if it can't find referenced materials in all cases, now and forever"* (Dec 26, 2026). It covers every mockup, evidence file, record, linked plan and path that this plan or a brief for it names, on either machine, for planners, coordinators, builders and reviewers. A file whose checksum does not match counts as not found. Report the exact path, the machine and what it was needed for, then wait. Never continue from memory, from a slice's text alone, from a similar file or from an older revision. [Referenced material](../../AGENTS.md#referenced-material) has the rule for the whole repository. The [list with checksums](#the-approved-mockup) is below.

**Goal** The owner opens a game's scene in Animatica and sees all of it playing. They describe how something should move, pick a version, and adjust it by hand or by chat. They add effects and build a big win. When a picture has to be cut or has changed in Scenaria, Animatica shows what to check. Mechanaria then plays the result, and the download shows what each clip costs.

## Why

The [foundation plan](animatica-foundation.md) makes a scene able to hold animations and a game able to play them. Until there is an editor, someone has to write them by hand as JSON. The owner reviewed four revisions of a mockup study for that editor and approved the last one.

Two things in the study did not work for its first user. The owner could not find how to correct a cut's parts, and could not find how to compare a character before and after its artwork changed: *"Both cases, I wasn't at all sure how to do that."* In the study, "Check the parts…" is a small secondary button under a large "Approve the cut", and a flagged character says "Needs a look" without saying that it can be clicked.

## Decisions

The foundation plan's 24 decisions hold here. This plan calls them "foundation Decision 7" and so on.

1. The planner and every builder must have the approved mockups, know about them, and know that they follow them. *"Just want to make sure it's imperative that the planner and future builder have access to our mockups. And know abotu them and that they know they should follow them. We've had issues with this in the past."* (user, Dec 26, 2026)
2. A large mockup file does not have to be in the repository, but it must be on the machine where the work happens, and be named by its path. *"I don't mind if it doesn't get committed to the plan if it's very high in filesize, but I want to make sure they are available and referenced locally when planning + building"* (user, Dec 26, 2026)
3. If referenced material cannot be found, the work stops, in all cases. *"So they'll be available to both machines? The thread should halt if it can't find referenced materials in all cases, now and forever"* (user, Dec 26, 2026)
4. The two flows that were hard to find are fixed in the mockup first. The owner approves that exact revision before anything is built from it (user, Dec 26, 2026. This applies foundation Decision 16).

## The approved mockup

The owner approved **revision 4** of the study `animatica-main-screen` on Dec 26, 2026. It is the visual specification for this plan.

| Material | Where | SHA-256 |
| --- | --- | --- |
| The page itself, complete in one file. One identical copy for each slice that follows it | In the repository: [`docs/plans/mockups/animatica-studio/<slice>.html`](mockups/animatica-studio/1.html) | `7995f632ab6a52041858155de8ffc2e9dc60fd54b84d3afd6e5a26782acff216` |
| Why it looks as it does, its color values, and how to check a folder | In the repository: [`docs/plans/mockups/animatica-studio/NOTES.md`](mockups/animatica-studio/NOTES.md) | Kept by Git |
| The kept original page | `C:\code\animatica-mockups\main-screen-r4-approved\index.html` on both machines, **not in the repository** | `7995f632ab6a52041858155de8ffc2e9dc60fd54b84d3afd6e5a26782acff216` |
| Its notes | `C:\code\animatica-mockups\main-screen-r4-approved\NOTES.md` on both machines, **not in the repository** | `d7423d433f56af1866cbc206700094aa74c01a4ffefcac0e3561f70abec68fb4` |
| 61 captures of its states | `C:\code\animatica-mockups\main-screen-r4-approved\shots\r4-*.png` on both machines, **not in the repository** because of their size. At 390 wide they cover only the scene, the cut and changed artwork (A, E and I). The builder captures the other states from the page | [Folder check](mockups/animatica-studio/NOTES.md#check-the-files) |
| The trial | [The foundation plan's list](animatica-foundation.md#evidence) | There |

The machines are the laptop (Strix) and Desktop. On Dec 26, 2026 every path above was opened on both, the files were identical, and every state of the committed page opened without an error or a missing file.

**The copies outside the repository are a snapshot.** Nothing synchronizes them. Whoever adds or changes one copies it to the other machine at the same path and records its checksum here, in the same pull request. For revision 5 that is the owner of Slice 1, and for `18a.html` the owner of Slice 17a.

**The rule, for every slice that shows something:**

1. As the first step, open the slice's mockup file and compare its checksum. If it is missing, does not open or does not match, stop and report it. Never continue from memory, from the slice's text alone or from another revision.
2. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values. Only its sample data and math are illustrative.
3. Capture the implementation and the mockup at the same widths and states, and put the pairs in the pull request, with a list of every visible deviation.
4. The owner approves any deviation before the merge. What the mockup does not show is asked, not invented.

This restates [Approved mockups](../../AGENTS.md#approved-mockups) in the contributor instructions. Each slice repeats it, because a builder reads the slice first.

**What to ignore.** Everything above the dashed line, the `SIM` chips and the sentences that say something is simulated belong to the mockup. Revisions 1 to 3, the working folder `main-screen` and the [trial's demo](evidence/animatica-foundation/README.md) are history. Never build from them.

| Slice | File | States to match |
| --- | --- | --- |
| [3](#slice-3-the-app-and-its-frame) | `3.html` | `#A`: the frame around the scene |
| [4](#slice-4-the-whole-scene-playing) | `4.html` | `#A`: the scene, the list and the play controls |
| [5](#slice-5-one-element-and-what-everything-costs) | `5.html` | `#B`, and `#A` after a click on Download |
| [6](#slice-6-adjust-a-movement-by-hand) | `6.html` | `#D-before` |
| [8](#slice-8-make-a-clip-from-words) | `8.html` | `#C-prompt`, `#C-wait`, `#C-done` |
| [9](#slice-9-change-a-clip-by-chat) | `9.html` | `#D-before` for the prepared message, `#D-after` |
| [10](#slice-10-live-effects) | `10.html` | `#F-coins`, `#F-sparkle` |
| [11](#slice-11-frames-clips) | `11.html` | `#A`, then The scene, then "honey splash" |
| [12](#slice-12-sequences) | `12.html` | `#G` |
| [13](#slice-13-preview-a-moment) | `13.html` | `#H-win`, `#H-big%20win`, `#H-spin` |
| [14](#slice-14-check-and-correct-parts) | `14.html`, **not made yet** | `#E-parts`, `#E-fixed`, `#E-bones` of revision 5 |
| [15](#slice-15-propose-a-cut) | `15.html`, **not made yet** | `#E-ask`, `#E-approved` of revision 5 |
| [16](#slice-16-replace-a-picture-with-a-redraw) | `16.html`, **not made yet** | `#E-neutral` of revision 5 |
| [17](#slice-17-when-artwork-changes) | `17.html`, **not made yet** | `#I-list`, `#I-look`, `#I-done` of revision 5 |
| [18a](#slice-18a-work-on-scenarias-own-scenes) | `18a.html`, **not made yet** | The states that Slice 17a adds |
| [19](#slice-19-show-a-waiting-picture-in-scenaria) | `19.html`, **not made yet** | Scenaria's notice in revision 5 |

The missing files are missing on purpose, and the `Gates` of their slices say so. Revision 4 shows those screens in a form that this plan changes, so a copy of it under those names would lead a builder to the wrong screen. The slices are blocked until Slice 1 adds the approved revision 5. `18a.html` is new work, by Slice 17a.

## Design

Everything from here to the slices is proposed. Merging the plan approves it.

### Where the code goes

- `apps/animatica` is the app. `src` has the page, with one folder for each view in `src/views`. `server` is part of the local development server and in no build. `e2e` has the browser tests.
- `libs/animatica/document` has the open scene and its motion document, the commands, undo, the sizes and the problems. It uses no React and no browser API.
- `libs/animatica/writer` turns words into clips and changes, places joints, and says how two pictures differ, with the local model. It runs in the server.
- One module, `src/live-picture`, draws with `@slotbench/motion/pixi`. Every view that plays something uses it, and a lint rule refuses the import anywhere else.
- `src/theme` has "rose calm", with exactly the names in `@slotbench/ui/color-names`, a test for that, and the mockup's seven colors of its own: `scenaria`, `scenaria-soft`, `mechanaria`, `mechanaria-soft`, `cream`, `part` and `mark`.
- A view reads the document and sends commands. It never imports another view.
- Buttons, fields, menus, tabs and dialogs come from `@slotbench/ui`. Where a shared part differs from the mockup, the builder asks the owner before changing either.

### Opening and saving a scene

The document talks to a `SceneStore` with few operations: read the scene and its pictures, save animations, add pictures, and replace an element's picture. Each write names the revision it was made from, and a replacement also names the picture it expects. A write that does not match is refused with a reason and changes nothing.

There are two stores:

- **A game's folder**, such as Pocket Lines'. Animatica reads and writes the scene and its motion document in `scene`, the stored pictures in `scene/art`, and their delivery files with the manifest in `assets`. It changes nothing else there. It comes first, needs no account, and is what Mechanaria reads. It follows [Mechanaria studio's local server](../../apps/mechanaria/studio/AGENTS.md#opening-a-game): the folder is fixed when the server starts, `dev` opens a fresh copy on port 5293, and `edit` opens the real folder on port 5294. Only `dev` may be shared on the tailnet.
- **Scenaria**, in Slice 18. It adds the owner's own scenes.

Changes save as they are made, as the mockup's "Saved" chip says. Undo works on the whole document, one step for one gesture.

### What each clip costs

The Download meter adds up real bytes, never estimates: the scene's pictures, the pictures in `animation.pictures`, the gzip size of the motion document, and the size of Mechanaria's client from the file that [animatica-foundation Slice 12](animatica-foundation.md#slice-12-mechanaria-plays-animations) keeps. Adding a clip shows the difference that it makes. Pictures that a redraw or a cut adds count as artwork, because the scene owns them (foundation Decision 22). Sounds are not counted, and the panel says so.

### When something is not available

The image host and the motion model run on Desktop. Elsewhere, or when one is busy or stopped, everything that is already made still opens, plays and can be adjusted by hand. A button that needs one of them is disabled with the reason beside it. A job that was interrupted is shown as interrupted and is never sent again by itself. How this looks is not in the mockup, so the first slice that needs it, Slice 8, asks the owner.

## For the owner to settle

1. **The budget for a game's download.** The mockup's 4.00 MB is an invented number. *Proposed: keep 4.00 MB as the default, and let each game change it.* It may later move to Mechanaria's publish step.
2. **Who tries the two flows?** Slice 1 needs one person who has not seen Animatica, for about ten minutes, and so do the built screens. *Proposed: the owner asks someone and passes on what happened. One visit can cover Slices 14 to 17 if they are ready together.*

## What can start together

- **At once:** Slice 1, which is design work, and Slice 3.
- **Slice 2** needs the scene's new fields and the motion format.
- **After Slice 4:** Slices 5, 10, 12 and 13, side by side. Slices 6 and 11 follow.
- **After the proof of motion from words,** [animatica-foundation Slice 10](animatica-foundation.md#slice-10-prove-motion-from-words): Slice 7a, then 7, 8 and 9. Slice 7a starts whether or not motion from words worked.
- **After Slice 1's approval:** Slice 14, then 15 and 17, then 16. They do not wait for Slices 7 to 9.
- **Slices 17a and 18** wait for nothing in this plan. Slice 18a joins them with Slices 16 and 17.

## Slices

### Slice 1: Make the hidden checks easy to find

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Touches:** `docs/plans/mockups/animatica-studio/**`, `docs/plans/animatica-studio.md`, `apps/animatica/AGENTS.md`

Mockup: [revision 4, the starting point](mockups/animatica-studio/1.html). States `#E-ask`, `#E-parts`, `#E-fixed`, `#E-neutral`, `#E-approved`, `#E-bones`, `#I-list`, `#I-look` and `#I-done`. Widths: 1440 × 900 and 390 × 844.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Outcome** The owner has approved revision 5 of the mockup, in which someone who has never seen Animatica finds both checks without help (foundation Decision 16). Slices 14 to 17 and 19 can then be built from it.

This is design work for the planner's model, not for a routine builder. It changes no product code. The page is edited from `1.html`, which contains all of its source. Everything that this list does not name stays as in revision 4:

- **A proposed cut leads to its check.** In `#E-ask`, checking the parts is the main button and the next step. Approving comes after the check.
- **A flag says what to do.** In `#I-list`, the flag tells the user to compare the old and new Bruno. A click on the flag, on his row or on his picture in the scene opens `#I-look`.
- **A redraw without a list of changes.** No model may turn out to be good at describing what changed. So `#E-neutral` is also drawn with the two pictures alone.
- **A redraw is one step with two looks** (foundation Decision 20). In `#E-neutral` the user looks at the picture, then at its cut parts, and only then can replace it.
- **"Keep previous" is a visible state** (foundation Decision 19), in Animatica and in Scenaria's editor. Scenaria's notice is drawn in Scenaria's own theme, says that the game still shows the previous picture, and leads to the comparison.
- **A refused undo** says that the picture has changed in Scenaria since (foundation Decision 21).
- **A plain cut also changes the scene.** Its panel says that the painted-in area becomes part of the scene's pictures, and the meter counts it as artwork (foundation Decision 22).
- **The parts of an element that has no clip from words.** `#E-bones` works for any element, also before anything was made for it.
- **Swapping two names** says before the swap, not after it, that every clip follows the names.

Revision 5 is a visible deviation from an approved mockup, so it needs the owner's approval before it is merged. After the approval, the same pull request does all of this:

- Commits the approved page as `14.html`, `15.html`, `16.html`, `17.html` and `19.html`, and updates `NOTES.md`.
- Writes revision 5's hash and states into [The approved mockup](#the-approved-mockup) and into each of those slices, and updates `apps/animatica/AGENTS.md`.
- Keeps the page, its notes and its captures in a new folder, `C:\code\animatica-mockups\main-screen-r5-approved\`, on the laptop and on Desktop. The owner of this slice makes both copies, compares them, and records the checksums in this plan.

**Verify** One person who has not seen Animatica gets two tasks: "the arm took some of the dungarees with it, fix that", and "Bruno's picture changed, decide whether the game should use the new one". They finish both without a hint. If they do not, the page is changed and tried with someone else. The pull request says what they did, without naming them. Every state opens from its link at 1440 and 390 wide with no error, no missing file and no network request. Captures show revision 4 beside revision 5 for every changed state. The owner approves the exact revision by its hash.

### Slice 2: Open, change and save a scene

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** animatica-foundation/7a, animatica-foundation/11a
- **Touches:** `libs/animatica/document/**`, `apps/animatica/server/**`, `apps/animatica/package.json`, `apps/animatica/project.json`, `pnpm-lock.yaml`

**Outcome** A game's scene can be opened, changed by commands, undone and saved safely. There is nothing to see yet.

The slice covers:

- The `SceneStore` interface and the store for a game's folder, with `dev` and `edit` as in [Opening and saving a scene](#opening-and-saving-a-scene).
- Commands to add, rename, change and remove a clip, and undo and redo with one step for each gesture.
- Adding pictures, and replacing an element's picture with the picture it expects. A new picture is stored, its delivery file is made, and the manifest names it, all in one save.
- A save writes the new motion document under its own name, then swaps in the scene that names it, then removes the old one. A save that stops anywhere leaves a pair that matches. A folder that changed on disk since it was read is refused, and nothing is lost on either side.
- The sizes and problems that the views show.

**Verify** Tests cover a hundred random commands undone to the start, a save while the file changes, a stopped server in the middle of a save, a path outside the folder, a request from another origin, and a replacement whose expected picture has changed. Opening and saving Pocket Lines without a change leaves every file as it was. After a picture is added, Mechanaria's check of the game finds it.

### Slice 3: The app and its frame

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Touches:** `apps/animatica/**`, `scripts/ci/**`, `.github/workflows/ci.yml`, `pnpm-lock.yaml`

Mockup: [`docs/plans/mockups/animatica-studio/3.html`](mockups/animatica-studio/3.html), revision 4. States: `#A`. Widths: 1440 × 900 and 390 × 844. Also capture 1024 × 768, where the columns are narrower. It shows the top bar, the three columns, the bar under the scene, and their arrangement on a phone. The areas are empty.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-A-scene-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** Animatica opens in the browser in its own colors, with every area in its place at every width.

The slice covers:

- The app with Vite and React, like Mechanaria's studio, `data-theme="animatica"`, and the theme with its test.
- The frame, the registry of views, and Animatica's mark from [the brand library](../../apps/site/brand/animatica).
- A CI job for Animatica with its browser tests, and the test that keeps the job list right.
- `apps/animatica/AGENTS.md` gets the commands and ports.

**Not in the mockup:** a page with no scene, and one whose scene cannot be read. Show the owner a sketch in the mockup's style before building either.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Computed colors, sizes and spacing equal the mockup's for each part of the frame. Everything can be reached with the keyboard. The CI job runs for a change in `libs/shared/motion` and not for a document.

### Slice 4: The whole scene, playing

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 2, Slice 3, animatica-foundation/5, shared-scene-format/2
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: [`docs/plans/mockups/animatica-studio/4.html`](mockups/animatica-studio/4.html), revision 4. States: `#A`. Widths: 1440 × 900 and 390 × 844. It shows the scene, the list on the left with All and Still, the marks for animated and still, "What moves" in the panel, and play and pause.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-A-scene-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** Opening a game shows the whole scene moving, and what moves and what does not is clear at a glance (foundation Decision 9).

The slice covers:

- The scene drawn by the shared player, with idle clips playing. Pause, and a start in pause when the system asks for less motion.
- The list in Scenaria's order, front to back, with symbols under the reels. Selecting in the list or in the scene.
- The panel when nothing is selected, without the download part, which Slice 5 adds.
- A sample scene for `dev` and the tests, with made-up art and clips of all four kinds.

**Not in the mockup:** a scene with no animation at all, and an element whose clip cannot be played. Ask the owner how each should look before building it.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. A browser test selects each kind of element both ways and compares the list with the document. The owner opens Pocket Lines and the sample in a local preview, on a desktop and on a phone.

### Slice 5: One element, and what everything costs

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 4, animatica-foundation/12
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: [`docs/plans/mockups/animatica-studio/5.html`](mockups/animatica-studio/5.html), revision 4. States: `#B`, and `#A` after a click on Download at the top. Widths: 1440 × 900 and 390 × 844. It shows the element's panel, Solo, the Download meter and its breakdown.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-B-element-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** Selecting something shows its clips and what each adds to the download, and it can be looked at alone (foundation Decisions 7 and 9).

The slice covers:

- An element's clips with kind, length and size, and playing one of them. Rename and remove.
- Solo and Whole scene.
- The meter and its breakdown as in [What each clip costs](#what-each-clip-costs), with the largest parts.
- "New clip", "Make" and "Check parts and bones" lead to later slices. Until those are merged they are not shown, and the deviation list says so.

**Not in the mockup:** where a clip is renamed and removed, a game over its budget, and the question before a clip that a sequence uses is removed. Ask the owner before building any of them.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. A test compares the meter with the real files, before and after adding a clip and with a picture that two clips share. A browser test isolates an element and returns.

### Slice 6: Adjust a movement by hand

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 5
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: [`docs/plans/mockups/animatica-studio/6.html`](mockups/animatica-studio/6.html), revision 4. States: `#D-before`. Widths: 1440 × 900 and 390 × 844. It shows the controls in the panel and the time strip under the scene, without the chat, which Slice 9 adds.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-D1-as-picked-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** A movement's timing, strength, feel and loop can be changed while it plays, with no timeline of keyframes (foundation Decision 3).

The slice covers:

- The controls that the mockup shows. They change the stored clip as [the motion document](animatica-foundation.md#the-motion-document) describes.
- The strip with the motion line and draggable loop ends. The arrow keys do the same.
- One undo step for one drag.

**Not in the mockup:** a strength of zero. The slider runs from 20% to 180% as the mockup shows, although a stored clip may hold zero. Ask before adding a control that the mockup does not show.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests move each control to its ends and back and find the first clip again. A browser test drags a loop end with the mouse, by touch and with the keyboard. The owner adjusts a clip in a local preview and says whether the controls are enough.

### Slice 7a: Place joints

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 2, animatica-foundation/10
- **Touches:** `libs/animatica/writer/**`, `apps/animatica/server/**`, `pnpm-lock.yaml`

**Outcome** Any element or symbol can get bones from its picture alone. There is nothing to see yet.

The slice covers:

- Joints with the model that the proof chose, or from the shapes alone if none was better. The second needs no model and works on every machine.
- A rig from those joints with animatica-foundation Slice 3a, saved as one undo step.
- Joints for a new picture of the same subject, matched by name to the old ones.
- The model's address, fixed when the server starts. Local only. Cancelling, a time limit, one job at a time, and taking turns with the image host in the way that the proof settled.
- What is sent: one picture and the names of its parts. Nothing else from the project.

It comes before Slice 7, and it does not depend on whether motion from words worked. Checking parts and changed artwork need only this.

**Verify** Tests cover a picture with no usable shape, a joint outside the picture, two joints with one name, a cancelled job and a model that is not there. The proof's eight subjects run on Desktop and score no lower than in the proof.

### Slice 7: The motion writer

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 7a
- **Gates:** animatica-foundation/10 ended with a way and a model that the owner chose
- **Touches:** `libs/animatica/writer/**`, `apps/animatica/server/**`, `pnpm-lock.yaml`

**Outcome** The local server turns a description into four clips, and a change request into an exact change. There is nothing to see yet.

The slice covers:

- The way and the model that the proof chose, over Slice 7a's connection to it. Starting the model after an image job is part of the wait, and the answer says so.
- A description becomes the kind of clip that fits it, with four versions. Each is checked with `readMotion`, repaired at most once, and otherwise reported as failed with a reason that a person can read.
- A change request for one clip becomes a list of changes to named values. It is applied only if every value is known. Anything else is answered in words and changes nothing.
- Bones for an element that has none, from Slice 7a.
- What is sent: one element's picture, its bones, the clip and the words. Nothing else from the project.
- Cancelling, a time limit, and one job at a time beside the image host.

**Verify** Recorded answers test every kind of failure: no JSON, an unknown bone, a value out of range, an answer that tries to change another clip, and a model that stops in the middle. The proof's thirty change requests run on Desktop and score no lower than in the proof.

### Slice 8: Make a clip from words

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 5, Slice 7
- **Touches:** `apps/animatica/**`

Mockup: [`docs/plans/mockups/animatica-studio/8.html`](mockups/animatica-studio/8.html), revision 4. States: `#C-prompt`, `#C-wait`, `#C-done`. Widths: 1440 × 900 and 390 × 844. It shows the whole panel, the versions playing in the scene, and one that failed.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-C1-prompt-`, `r4-C2-waiting-` and `r4-C3-results-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** The user describes a motion, sees four versions play on the real picture, and keeps one.

The slice covers:

- "New clip" on every element and symbol, and "Make" on a suggestion.
- The name, the description, waiting with a way to stop, four versions with length and size, trying a failed one again, and using one as one undo step.
- The suggestions for still elements.

**Not in the mockup:** what is shown when the model or the image host is not available, and a description that needs a cut. Ask the owner about both before building them. Until Slice 15 is merged, a motion that needs a cut is offered as a bend, and the panel says so.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Browser tests with recorded answers cover each state, stopping, a failed version and leaving in the middle. The owner makes clips for a symbol, a character and a background element on Desktop.

### Slice 9: Change a clip by chat

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 6, Slice 7
- **Touches:** `apps/animatica/**`

Mockup: [`docs/plans/mockups/animatica-studio/9.html`](mockups/animatica-studio/9.html), revision 4. States: `#D-before` with its prepared message, and `#D-after`. Widths: 1440 × 900 and 390 × 844. It shows the conversation, the values that changed, and undo.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-D1-as-picked-` and `r4-D2-after-chat-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** "Slow the wings down and hold the last pose longer" changes the same values as the controls, and shows which ones (foundation Decision 3).

The slice covers:

- The conversation of one clip, with every change listed by its old and new value, by chat and by hand.
- The controls that changed are highlighted, as in the mockup. One undo takes back one message.
- The suggested phrases.

**Not in the mockup:** a request that cannot be done, and a model that is not available. Use what the owner approved in Slice 8, and ask about the first.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Browser tests with recorded answers cover a change of two values, a refusal, an undo by hand and by chat, and a message sent while another is waiting.

### Slice 10: Live effects

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 4
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: [`docs/plans/mockups/animatica-studio/10.html`](mockups/animatica-studio/10.html), revision 4. States: `#F-coins`, `#F-sparkle`, and the click on "Move" in `#F-sparkle`. Widths: 1440 × 900 and 390 × 844. It shows the place, the recipe, and the example for a place that the game picks.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-F1-coin-shower-`, `r4-F2-game-picks-` and `r4-F3-move-example-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** Coin showers, sparkles, embers, sheens and glows are adjusted while they play, and appear where they should (foundation Decisions 7 and 12).

The slice covers:

- The recipe's controls, and choosing the place with the list or in the scene.
- "Where the game picks", with its example, which is saved for the editor only and never used by a game.
- Ready recipes to start from: coins, sparkle, embers, sheen and glow.

**Not in the mockup:** the controls of a sheen and a glow, and the list of ready recipes. Show the owner a sketch before building them. The chat at the bottom of the panel comes with Slice 9's parts, and the deviation list says so if Slice 9 is not merged yet.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. A browser test picks each kind of place both ways and moves the example. A test shows that no saved clip holds the example as its place.

### Slice 11: Frames clips

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 5, Slice 10, animatica-foundation/9
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: [`docs/plans/mockups/animatica-studio/11.html`](mockups/animatica-studio/11.html), revision 4. States: `#A`, then a click on "The scene" in the list, then on "honey splash" in the panel. Widths: 1440 × 900 and 390 × 844. No capture shows this panel. The builder makes one from the page and keeps it with the pairs. It shows the panel of a frames clip: its pictures, count, speed, size and what uses it.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-A-scene-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** A coin turn, a burst or a splash can be made as a few small pictures, with its price in view (foundation Decision 8).
Making a burst as pictures is switched off since December 30, 2026: none of five tries on Desktop was usable. It comes back when four of four tries pass the page's own checks and look good. The live effect "Burst" takes its place.

The slice covers:

- Making one from a description with the workflow of animatica-foundation Slice 9, with the size shown before it is kept.
- Count, speed and size of the pictures. Fewer pictures reduce the download at once.
- Using a turning sheet as the picture of a particle.

**Not in the mockup:** a control for the size of the pictures, making a frames clip, and choosing it for a particle. The chat box in the panel comes with Slice 9. The Make panel in `11.html#C-prompt` is the nearest pattern. Show the owner a sketch based on it before building.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests cover changing the count and back without a loss, a sheet used by two clips, and removing one of them. One coin and one burst are made on Desktop, and their sizes are in the pull request.

### Slice 12: Sequences

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 4
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: [`docs/plans/mockups/animatica-studio/12.html`](mockups/animatica-studio/12.html), revision 4. States: `#G`. Widths: 1440 × 900 and 390 × 844. It shows the strip with its rows, blocks and markers, and the panel of the selected block.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-G-sequence-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** Clips of several elements are arranged into one celebration, with markers that Mechanaria's sounds can follow.

The slice covers:

- Adding, moving, resizing and removing blocks, and adding and moving markers, by mouse, touch and keyboard. Blocks snap to markers.
- Opening a block's own clip and coming back.
- What happens to a block when its clip is renamed or removed.

**Not in the mockup:** how a block shows that it can be resized, choosing which clip to add, renaming a marker, and an empty sequence. Ask the owner before building each. The chat box in the panel comes with Slice 9, and the deviation list says so if that slice is not merged yet.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests cover two blocks for one element that overlap, a marker at the end, and undo of a drag. The owner builds a big win in a local preview.

### Slice 13: Preview a moment

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 4
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: [`docs/plans/mockups/animatica-studio/13.html`](mockups/animatica-studio/13.html), revision 4. States: `#H-win`, `#H-big%20win`, `#H-spin`. Widths: 1440 × 900 and 390 × 844. It shows the moments under the scene, the list of what plays, and what has no clip yet.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative. Captures to compare with are `C:\code\animatica-mockups\main-screen-r4-approved\shots\`, the files that start with `r4-H1-win-`, `r4-H2-big-win-` and `r4-H3-spin-`. They are on the laptop and on Desktop, and not in the repository. The first step covers them too.

**Outcome** The user sees what a spin, a landing, a win and a big win would look like, and which elements would stay still (foundation Decision 4).

The slice covers:

- The five moments that the mockup shows, with sample timing and places. They match clips by their usual names, such as `idle`, `land` and `win`.
- The list with times, copies and places, and "Make this clip" for what is missing.
- The words that say timing belongs to Mechanaria. A moment is never saved and changes nothing in a game.

**Not in the mockup:** the panels for Idle and Land. They follow the pattern of Win. Show them to the owner with the pairs.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests cover a scene with none of the usual clips and one with all. A test shows that playing moments leaves the document unchanged.

### Slice 14: Check and correct parts

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 5, Slice 7a, animatica-foundation/9, animatica-foundation/11
- **Gates:** the owner has approved revision 5 of the mockup, and `14.html` holds it
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: `docs/plans/mockups/animatica-studio/14.html`, revision 5, which **does not exist yet**. Slice 1 makes it and adds its hash and its link here. States: `#E-parts`, `#E-fixed`, `#E-bones`. Widths: 1440 × 900 and 390 × 844. Do not build this slice from revision 4.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative.

**Outcome** A wrong part, name or joint can be fixed in a few strokes, without any rigging knowledge.

The slice covers:

- The named, tinted parts. Brushing a region onto a part, swapping two names, finding a missing part by name, and moving a joint. There are no other tools.
- Marks are applied together. Meshes, weights and the painted-in strip are made again for the parts that changed.
- Before and after side by side, in step, and each one large.
- "Check parts and bones" on every element that has a rig, and a rig for an element that has none yet, without needing the motion writer.

**Not in the mockup:** brushing with only the keyboard, which revision 4 also leaves open, and a correction that makes a clip worse. Ask the owner about both.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests apply each correction to the trial's fox, where left and right are swapped and a boot is on the wrong part, and compare the result with hand-marked parts. Undo takes back a whole Apply. Someone who has not seen the screen finds it and fixes the fox's arm without a hint.

### Slice 15: Propose a cut

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 6, Slice 14
- **Gates:** the owner has approved revision 5 of the mockup, and `15.html` holds it
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: `docs/plans/mockups/animatica-studio/15.html`, revision 5, which **does not exist yet**. Slice 1 makes it and adds its hash and its link here. States: `#E-ask`, `#E-approved`. Widths: 1440 × 900 and 390 × 844. Do not build this slice from revision 4.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative.

**Outcome** When bending is not enough, Animatica says why, shows both ways, and leads the user through the check to the approval (foundation Decisions 5 and 16).

The slice covers:

- Noticing that a motion takes a part across another, from the calculated clip. It works for any movement, made by hand or from words. The user can also ask for a cut or refuse one.
- Bending only beside the cut, playing in step, with what the cut adds.
- The check of the parts as the next step, then the approval. Nothing is stored in the scene before the approval.
- On approval, the cut parts and the painted-in area become the scene's pictures (foundation Decision 22) in one step that can be undone.

**Not in the mockup:** a cut that finds no usable parts, and an element that is a layer of a Scenaria scene. Ask the owner about the first. Slice 17a draws the second, and until then a cut is not offered on a layer.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests cover a refusal, leaving in the middle, an approval with an undo, and a scene that changed while the user was looking. Someone who has not seen the screen gets from a proposed cut to a corrected one without a hint.

### Slice 16: Replace a picture with a redraw

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 15
- **Gates:** the owner has approved revision 5 of the mockup, and `16.html` holds it
- **Risk:** data
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`, `libs/animatica/writer/**`

Mockup: `docs/plans/mockups/animatica-studio/16.html`, revision 5, which **does not exist yet**. Slice 1 makes it and adds its hash and its link here. States: `#E-neutral`. Widths: 1440 × 900 and 390 × 844. Do not build this slice from revision 4.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative.

**Outcome** A prop or symbol, such as a character, that cannot be cut well gets a new picture in a neutral pose, and only after both the picture and its parts were checked (foundation Decision 20).

The slice covers:

- Two redraws beside the current picture. A list of what changed that nobody asked for, if animatica-foundation Slice 10 found a model that is good enough at it, and otherwise the form of the screen without the list. The words are a help, and the pictures are what the user judges.
- Only props and symbols. A layer's artwork cannot be changed by itself.
- The second look at the cut parts, with Slice 14's tools.
- One write that replaces the picture, its shadow and glow, its parts and its rig together, or none of them.
- Bringing back the old picture. The undo is refused with a reason when the picture has changed since (foundation Decision 21).

**Not in the mockup:** two redraws that are both unusable. Ask the owner before building it.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests stop the write at every step and find either the old state or the new one. A replacement and an undo after a change from outside are both refused, and the change from outside is kept. Clips made before the redraw still play.

### Slice 17: When artwork changes

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 7a, Slice 14, animatica-foundation/11
- **Gates:** the owner has approved revision 5 of the mockup, and `17.html` holds it
- **Risk:** data
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: `docs/plans/mockups/animatica-studio/17.html`, revision 5, which **does not exist yet**. Slice 1 makes it and adds its hash and its link here. States: `#I-list`, `#I-look`, `#I-done`. Widths: 1440 × 900 and 390 × 844. Do not build this slice from revision 4.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative.

**Outcome** A picture that changed in Scenaria keeps its animations. Every change is refitted as a proposal, which a person compares and accepts, or not (foundation Decisions 14, 16 and 19).

The slice covers:

- Noticing the change from `fitted`, which has an entry for each picture that an animation was made for. So the normal picture, the one of the portrait layout and the one of a bonus look are each compared and accepted alone. The refit is made at once and flagged as a proposal, also for a small change, because [animatica-foundation Slice 11](animatica-foundation.md#slice-11-prove-parts-and-joints) found no safe limit. How much of the outline changed is shown as information and decides nothing. The note says that a gap at a joint may be older than the change. If revision 5 of the mockup shows a change that is accepted by itself, that state is changed before the owner looks at it.
- A flag that says what to do, with the same path from the flag, the row and the picture.
- Every clip on the previous and the new picture, in step, with those that differ most first.
- Accepting, or keeping the previous one. Keeping is recorded in `kept`, is shown until it is decided, never changes Scenaria's picture, and asks again when the picture changes once more. Both can be undone.
- Until then a game shows the previous picture with its clips.
- A layer of a Scenaria scene is compared and accepted in the same way, but cannot be kept at its previous picture. Until it is accepted, its movements rest ([Scenes made of layers](animatica-foundation.md#scenes-made-of-layers)).

**Not in the mockup:** an element that was removed or whose picture has no usable bones. Ask the owner before building it.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests cover a small and a large change, neither of which is accepted without a person, two changes in a row, keeping and then a new change, a removed element, a symbol, and three layers that changed together. Someone who has not seen the screen gets from the flag to a decision without a hint. The owner changes a picture and decides in a local preview.

### Slice 17a: Draw how a Scenaria scene is opened

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Touches:** `docs/plans/mockups/animatica-studio/**`, `docs/plans/animatica-studio.md`, `apps/animatica/AGENTS.md`

Mockup: [revision 4, the starting point](mockups/animatica-studio/1.html), for its style, or the committed `14.html` once Slice 1 is merged. It has no screen for this. Widths: 1440 × 900 and 390 × 844.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Outcome** The owner has approved the screens that Slice 18a builds.

This is design work for the planner's model, not for a routine builder. It changes no product code. The page shows:

- Choosing between a game's folder and a Scenaria scene, and signing in.
- An expired session, Scenaria not running, and a scene that somebody changed meanwhile.
- A scene made of layers: what can be done with a layer, and why it cannot be cut, redrawn or kept at its previous picture.

After the approval, the same pull request commits the page as `18a.html`, writes its hash and states into this plan and Slice 18a, and updates `NOTES.md` and `apps/animatica/AGENTS.md`. The owner of this slice keeps the page and its captures in a new folder, `C:\code\animatica-mockups\scenaria-scenes-approved\`, on the laptop and on Desktop, and records the checksums.

**Verify** Every state opens from its link at both widths with no error, no missing file and no network request. The owner approves the exact page by its hash.

### Slice 18: Let Scenaria save animations

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** animatica-foundation/7a, concept-layers/8a, shared-scene-format/4
- **Gates:** the owner agrees on a maintenance window for the new table, and everything that reads stored scenes runs the [release that the scene format names](shared-scene-format.md#compatibility-and-rollback)
- **Risk:** security, data, shared protocol
- **Touches:** `apps/scenaria/api/**`, `apps/scenaria/studio/**`, `libs/scenaria/migrations/**`, `apps/scenaria/hosted/**`, `apps/scenaria/tests/**`, `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `libs/scenaria/artwork/**`, `libs/scenaria/contracts/**`

**Outcome** A local Scenaria can store a scene's animations and the pictures that they need. Nothing uses it yet.

**Changes for members** History can list a save of animations. This merge deploys Scenaria, where the new writes stay closed. It changes the database, so it needs [a maintenance window](../../apps/scenaria/hosted/release/README.md#changing-the-database-contract).

The slice covers:

- **One command for the whole scene** that sets its animations, with its own route. The edits that Scenaria has today change one element, carry at most 16 KB and belong to the layout, so this is not one of them. The new route takes up to 512 KB. Scenaria checks the size, the checksum, the pictures and the subjects, and does not read the motion document.
- **A table for motion documents,** compressed, one row for each project and checksum. A scene, a saved command and an undo hold only the checksum. So a layout edit costs nothing extra, and 500 saves of a scene with ten characters add about 15 MB.
- **History.** Each save is one entry of a new kind, with an undo. A layout edit in between does not block a save or its undo. A change to an animated picture does. Restoring a version now brings back its animations too. Layers that are locked can still get animations, because their artwork does not change.
- **Pictures that belong to no element,** such as a packed sheet of cut parts, the area painted in behind a cut, or a frames sheet. They are stored as PNG or WebP with a record of where they came from. Backup and recovery check them, and check that every motion document matches its checksum.
- **Files with a kind.** The stored record, the table and the route say what kind of file each one is, and today the only kind is a picture. How a character moves is still being explored, so a later way may need another kind, such as a video or a 3D figure. Adding a kind then needs a check and a size limit of its own, and no new table. This slice accepts pictures only, and a test shows that any other kind is refused. *"I don't want to confidently finalize any "foundations" when we've only explored one character"* (the owner, Dec 28, 2026).
- **Replacing a prop's or symbol's picture,** with the picture it expects. Scenaria makes the shadow, the glow and the records, as it does for its own. A layer's picture is refused. So is a piece whose other pictures or own shadow would no longer match, for which [the shared scene format](shared-scene-format.md#slice-4-scenaria-keeps-the-new-parts) has the rule.
- **Closed in the hosted app.** Each new write is left off its list of allowed writes, and a test proves that it is refused there.

**Not in a mockup:** the words for the new entry in Scenaria's History. Show them to the owner in the local preview. Nothing else in the editor changes.

**Verify** Tests cover another account's scene, a forged origin, a lost answer that is sent again, two editors on one scene, a save over the limit, a picture of another project, an undo across layout edits, a split that swaps every layer, and a restore to before and after an animation. Backup and restore verify such a project. One scene with ten made-up characters gets 500 layout edits and 500 saves of its animations, and the motion documents add less than 20 MB to the database. The owner opens and edits an existing scene in a local preview. The upgrade is rehearsed on a copy made from test data. The pull request states which release a rollback must not pass. An older release cannot read the new history entries, so there is a second limit beside the one in [the shared scene format](shared-scene-format.md#compatibility-and-rollback).

### Slice 18a: Work on Scenaria's own scenes

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 16, Slice 17, Slice 17a, Slice 18
- **Gates:** the owner has approved the screens, and `18a.html` holds them
- **Risk:** security, data
- **Touches:** `apps/animatica/**`, `libs/animatica/document/**`

Mockup: `docs/plans/mockups/animatica-studio/18a.html`, which **does not exist yet**. Slice 17a makes it and adds its hash, its states and its link here. Widths: 1440 × 900 and 390 × 844.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative.

**Outcome** Animatica opens a scene in the owner's local Scenaria and saves to it, with no copy in between.

The slice covers:

- The second `SceneStore`, through Animatica's server. The server holds the session, and the page never sees it.
- One Scenaria address, fixed when the server starts. It must be this machine or the owner's tailnet. www.scenaria.app and every redirect are refused.
- Saving in groups: a pause after the last change, so that dragging a control does not fill the history.
- Layers as in [Scenes made of layers](animatica-foundation.md#scenes-made-of-layers). They bend and carry effects. Cut, Redraw and "Keep previous" say why they are not offered.

**Not in the mockup:** what `18a.html` leaves open. Ask the owner.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests cover an expired session, a Scenaria that stops in the middle, a refused address and redirect, a scene that changed meanwhile, and a swap of all layers. The owner animates a scene with props and one made of layers, edits both in Scenaria and returns, in a local preview of both products.

### Slice 19: Show a waiting picture in Scenaria

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 18a
- **Gates:** the owner has approved revision 5 of the mockup, and `19.html` holds it
- **Touches:** `apps/scenaria/studio/**`, `apps/scenaria/api/**`, `apps/scenaria/tests/**`, `apps/animatica/**`

Mockup: `docs/plans/mockups/animatica-studio/19.html`, revision 5, which **does not exist yet**. Slice 1 makes it and adds its hash and its link here. States: Scenaria's notice, by the link that Slice 1 gives it. Widths: 1440 × 900 and 390 × 844. Do not build this slice from revision 4.

**First step:** open this file and compare its SHA-256 with the one in [The approved mockup](#the-approved-mockup). If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Follow the mockup.** It is the visual specification. Match its layout, spacing, sizes, colors, typography, icons, copy and interaction states. Copy its CSS values and do not reinterpret them. Only its sample data and math are illustrative.

**Outcome** Scenaria says when the game still shows an element's previous picture (foundation Decision 19).

**Changes for members** An animated element whose new picture has not been accepted gets a notice in the scene editor. This merge deploys Scenaria.

The slice covers:

- The notice on the element, from the ids in `fitted` alone. It names the layout or look when only that picture waits. It is different for "not looked at yet" and "previous one kept".
- A link to the comparison in Animatica. It appears only when a local Scenaria was started with Animatica's address. The link names the scene and the element, and Animatica opens the comparison from it.

**Not in the mockup:** nothing known. The rest of Scenaria's editor stays as it is.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. Tests cover a scene without animations, one that waits, one that was kept, one that was accepted, and a layer, which has no previous picture in the game. A Scenaria without the address, such as the hosted one, shows the notice without a link. A link to a scene that is gone says so.

### Slice 20: A finished game

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 9, Slice 10, Slice 11, Slice 12, Slice 13, Slice 15, Slice 16, Slice 17, animatica-foundation/13, animatica-foundation/14
- **Touches:** `libs/mechanaria/games/pocket-lines/**`, `libs/mechanaria/engine/core/schemas/samples/**`, `apps/mechanaria/studio/sample/**`, `apps/animatica/**`, `apps/animatica/README.md`

Mockup: the kept originals of revisions 4 and 5, `C:\code\animatica-mockups\main-screen-r4-approved\index.html` and `C:\code\animatica-mockups\main-screen-r5-approved\index.html`, on the laptop and on Desktop, and not in the repository. By now the earlier slices have deleted their copies. States: every one in the table of [The approved mockup](#the-approved-mockup). Widths: 1440 × 900 and 390 × 844. The two files are the visual specification for any repair to a screen.

**First step:** open both files and compare their SHA-256 with the recorded ones. If it is missing, does not open or does not match, stop and report the path and the machine. Never continue from memory, from this text alone or from another revision.

**Outcome** Pocket Lines is animated with Animatica alone, and the four kinds of subject have been through the whole path (foundation Decision 2). It includes making a clip from words, so it waits for Slices 7 to 9. If no local model is good enough, the owner's choice changes this slice too.

**Changes for members** The demo's symbols, background and wins move.

The slice covers:

- Clips for both symbols, one character or prop, a background element, a coin shower, a sparkle where a win lands, and a big win, all made in the editor. The orchestrations that play them are written in the game's document.
- What was awkward on the way, fixed when it is small and listed when it is not.
- A short guide to starting the editor on each machine.

**Verify** The pull request has pairs of captures, the mockup beside the implementation, for every state and width named above. It lists every visible deviation: none, or each with its reason and the owner's approval, given before the merge. Without the pairs and the list, the slice is not finished. This is the last look at all the screens together. The finished game stays within its budget, and the phones of animatica-foundation Slice 14 are measured again. The owner tests the whole path in a local preview:

1. Open Pocket Lines. The scene moves, and Still lists what does not.
2. Make a clip for a symbol from a description. Pick one of the four, and change it by hand and by chat.
3. Move the sparkle's example. Preview a win, then a big win.
4. Ask for a wave that needs a cut, check its parts, correct one, and approve it.
5. Change that character's picture. Follow the flag, compare, and keep the previous one. Then accept the new one.
6. Play a round in the demo at desktop and phone widths. What moved in Animatica moves there.

## Waiting until after January 12, 2027

On Dec 31, 2026 the movements of a whole game, Bloom Turtle, were put together in Animatica as it was then. These gaps showed up, smallest first. Except for part of item 6, none is authorized or a slice yet. After January 12 each one is planned with the owner first. The times are estimates up to the merge, with review and CI.

1. **Times in a sequence move in steps of 0.05 s.** The approved study touches the pad at 0.18 s and starts the opening at 0.53 s, so a script set six values after saving. Mechanaria already reads such times, so only Animatica changes. About 1 to 2 hours.
2. **A sequence ends after 15 s at the latest.** It can't stay on its last picture until it is told to stop, and it can't contain another sequence. So "tap and bud" had to be put together by hand from the parts of "tap". About 3 to 4 hours.
3. **A person can't bring in their own drawings,** and an effect can't use just any picture. The ripple's ring and the water under the flowers were added by a script. About 4 to 6 hours.
4. **No soft change between two drawings, and no color blend.** In-between pictures, a warming color and a slow fade-in had to be made beforehand. The change-over between two clips always takes 0.12 s. About a day. It changes the shared player, so Mechanaria has to agree first.
5. **Joints, poses and new movements can't be made in the app.** Slices [7a](#slice-7a-place-joints) to [9](#slice-9-change-a-clip-by-chat) and [14](#slice-14-check-and-correct-parts) to [16](#slice-16-replace-a-picture-with-a-redraw) cover part of it. Putting a figure together from separate pieces is not planned. Several days.
6. **Both layouts share one grid of reels.** In Portrait the rows stand closer together than they are painted. [Shared scene format](shared-scene-format.md) Slices 12 and 12a, authorized on Jan 1, 2027, give Portrait its own row height. Merging Slice 12 deploys www.scenaria.app. Changing it in Scenaria's own controls still waits.
7. **No effects drawn by the graphics card.** A scene has pictures with transparency and opacity, in normal blending. The approved Bloom Turtle game adds a soft shadow under each symbol and the painting's paper grain over the reels, both drawn live. Neither can be painted into a picture: a shadow in a symbol's picture would grow and dim with the symbol. The reeds' shadows are one painted picture instead. No estimate yet. It changes the shared scene format and the player, so Mechanaria has to agree first.

One more stays as it is for now: the preview of a big win makes up its own winning line and dims the rest, so it doesn't show the stop that is in the scene. Changing it may differ from the approved mockup.

## Building from this plan

Every handoff and every brief to a builder or a reviewer says all of this:

- **The mockup.** Its path in the repository, `docs/plans/mockups/animatica-studio/<slice>.html`, the states from the slice, and that following it is required. The originals and captures are at `C:\code\animatica-mockups\main-screen-r4-approved\` on the laptop and on Desktop, and are not in the repository.
- **The stop rule.** Before starting, open every path that the slice and the brief name, and compare the recorded checksums. If one cannot be opened or does not match, stop, name the path, the machine and what it was needed for, and wait. Never continue without it.
- **The reviewer** checks the implementation against the mockup and not only against the slice's text. A review fails when the capture pairs or the deviation list is missing. A slice that was built without its referenced material fails too, however it looks.
- **Which machine.** Slices that use the image host or a model run on Desktop: foundation Slices 9, 10, 11 and 13, and Slices 7, 7a, 8, 11, 14, 15, 16 and 20 here.
- **When a mockup is revised or evidence is added,** the owner of that slice keeps it in a new folder at the same path on both machines, compares them, and records the checksums in this plan in the same pull request. The build coordinator checks that this was done before it launches a slice that needs it.
- **The trial folder and the kept mockup folders are read-only.**

## Considered and set aside

- **A tray under the scene for the details.** Foundation Decision 10. At 1280 × 720 it left the scene 180 by 101 pixels.
- **Lime, sky, orchid, sage and chalk as the theme.** Foundation Decision 11. Lime was *"a bit rough"*.
- **Starting with Scenaria's own scenes.** It needs accounts, a new command and a deployment before anything can be seen. A folder needs none of them, and Mechanaria already reads one.
- **Building the two hidden flows from revision 4, and fixing them later.** Decision 4. The owner did not find them.
- **Copies of revision 4 for Slices 14 to 17.** A builder could take them for the thing to build.
- **One slice for all of the cutting.** It would span the parts, the proposal and the scene's pictures, and could not be reverted in pieces.

## Risks

- **A builder does not follow the mockup.** It has happened before. The file, the states and the rule are in each slice and in `apps/animatica/AGENTS.md`. The pairs are a condition for being done, and the reviewer fails a slice without them.
- **Motion from words is not good enough.** Slices 7, 8, 9 and 20 stay blocked, and the owner chooses another way. No other slice needs it.
- **Slice 1's approval takes time.** Only Slices 14 to 17 and 19 wait for it.
- **The mockup was looked at mostly at 1440 wide.** At 390, only its scene, cut and artwork states were checked by eye. When another state looks wrong there, the builder reports it before building it.
- **The mockup's character is a simple drawing.** Generated art is harder to cut and to judge. Slices 14 to 17 are tested with the trial's characters too.
- **A Scenaria scene made of layers has no separate characters.** Cutting and redrawing work on props and symbols only. New scenes are planned with separate pieces ([the shared scene format](shared-scene-format.md)), and a scene of layers stays as it is.
- **Two programs write one scene.** Every write names what it was made from, and a write that does not match is refused.
