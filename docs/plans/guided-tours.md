# Guided tours

**Status:** active
**Area:** Scenaria

The owner asked for this plan on 25 December 2026 and approved a working study
of the first tour the same day. All seven slices are authorized. Slices 1 to 6
have merged. On 26 December 2026 the owner asked for a plan for Slice 7. It is
now built in two parts, Slices 6a and 7, which both wait for
[concept-layers/8](concept-layers.md#slice-8-build-scenes-from-the-concept).

[Planning index](../plans.md)

Pull request numbers below 200 in this plan belong to [the old repository](https://github.com/octadecimal/scenaria).

**Goal** Anyone can open Tours and watch a short tour of a current workflow in
the real editor, on a sample scene. They can take over at any moment, and come
away able to do it on their own project. The first useful milestone is the
Tours menu with **Redesign a prop**, after Slice 2.

## Why

- **No help in the app.** Scenaria has no tour or in-app help. Its workflows
  have hidden rules: words choose the method, a result waits as a candidate,
  and a shape change needs a drawing.
- **The study works.** It ran the real [LiveScene](../../apps/scenaria/studio/live/LiveScene.tsx)
  on sample data and played eight steps in 74 seconds. Taking over, **Next**,
  **Back** and **Replay** worked in Chromium at 1440 × 900 and 1100 × 720.
- **Long tours shrink.** Another of the owner's products began with a hands-on
  tour of about 10 minutes and ended with one hands-free tour of about 2, on
  isolated data, opening on the finished result.
- **Tour engines grow.** That product's controller reached about 1,950 lines,
  with state bugs around moving between steps, retries and **Back**. This plan
  keeps the player small and each tour a list of steps.

Not checked in the study: reduced motion, keyboard-only use, screen readers,
windows narrower than 1100 px, real generation, and accounts with generation
off.

## Decisions

1. **Short tours, one for each workflow** (owner, 25 Dec 2026). Each runs about
   30 to 75 seconds, with **Play all** to run them in order. Start with
   Redesign a prop.
2. **The study sets the pattern for every tour** (owner, 25 Dec 2026, "Yeah I
   like it."). A tour plays itself with a virtual cursor. A click or key in the
   editor stops it and hands over control. It always runs on a sample scene, so
   a person's projects are never touched.
3. **New scenes have three layers** (owner, 25 Dec 2026): background, reels and
   foreground, split from the concept. This is
   [Decision 8 of generation fidelity](generation-fidelity.md#decisions) and
   [Decision 2 of layers from the concept](concept-layers.md#decisions). It
   answers the question that held Slice 7. The splitting method isn't chosen.

## Proposed design

Merging this plan adopts these choices. They are proposals, not decisions the
owner has already made.

### The tours

| Tour | Line in the menu | Needs | Slice |
| --- | --- | --- | --- |
| Redesign a prop | Describe a new look, compare it and apply it | Generation | 2 |
| Arrange the scene | Move, resize, lock and undo | Nothing | 3 |
| Draw a shape change | Widen a base or add a part by drawing it | The local app | 4 |
| Fix a cutout | Repair an edge that was cut badly | Generation | 5 |
| Find earlier work | Search Chat and restore from History | Nothing | 6 |
| Prompt to scene | From your first prompt to editable layers | Generation | 7 |

The menu lists only tours that exist, in this order.

Every tour can be watched by every account, and the app says when an account
can't do the same on its own projects. The row and the opening card add one
line: "Generation is off for your account, so you can only watch this for now."
or "This runs only in the local app." These come from `generationDisabled` and
`localMaterialRouting` in the [session](../../apps/scenaria/studio/home/http.ts). The
sample itself always behaves like the local app, as in the study.

### The sample can't reach a project

Replacing `window.fetch`, as the study did, is not acceptable in the app.
`LiveScene` already receives its project through two objects, but some calls go
around them:

| Where | Goes around by |
| --- | --- |
| `LiveScene` and [Blocked](../../apps/scenaria/studio/live/Blocked.tsx) | Calling `resource(document.path, …)` for candidates, refinements and job control |
| [Thumbnail](../../apps/scenaria/studio/live/Thumbnail.tsx) | Calling `artwork(client.file(id), …)` when the pixels aren't loaded |
| [The drawing step](../../apps/scenaria/studio/live/shape.tsx) | Reading and writing `localStorage` itself |

Slice 1 moves all three behind the `DocumentSession` that
[openProject](../../apps/scenaria/studio/live/session.ts) returns. The real one uses
HTTP and `localStorage`. The sample's uses memory. `LiveScene` also asks for
only the client calls it makes: comparison readiness, compare, control, job and
history. The sample then has no URL, file path or event stream to give it.
History and scene edits need nothing new, because
[revisions](../../apps/scenaria/studio/scene/revisions.ts) and `SceneController` already
take their transport and their confirmation question as arguments.

A sample edit goes through `applyEdit`, the function the server uses. A sample
job returns a prepared result. No server or database change is needed.

### What moves out of `tests/`

[UI Revision v2](ui-revision-v2.md#proposed-design-and-integration) keeps the
test adapters out of the shipped editor. That stays true for the adapters, the
simulated failures and the 66-entry story. Two things move on purpose: the
Saffron Quay scene, from `harborScene` in the
[fixture](../../apps/scenaria/tests/workbench-fixture.ts), and its artwork sheet. A tour needs
a complete scene that is known to work, and the study was approved on this one.
The tests import both from their new place, so there is one copy.

The sheet is a 285 KB PNG of drawn, synthetic art. Keep it a PNG. The
[hosted app](../../apps/scenaria/api/private-dev.ts) serves only `.js`, `.css`, `.svg`,
`.png` and `.webmanifest` files from `/assets/`.

### Where a tour lives

- **An overlay, not a page.** The [editor](../../apps/scenaria/studio/home/Editor.tsx)
  shows the tour over whatever is open, and the address stays the same. A new
  route would need a server change, because the hosted app serves only Home and
  projects. It would also reload the page and lose unsent prompts.
- **The open project waits underneath.** It is hidden with React's `Activity`,
  which the editor already uses during a sign-out check. Its events and saving
  stop while hidden. Selection, unsent prompts, marks, open drawings and undo
  stay. A brush stroke in progress is dropped.
- **Unsaved edits are saved first.** If the scene is still saving, the menu
  says "Saving your changes…" and the tour starts when that finishes. If it
  can't save, because of a conflict or a lost connection, the tour doesn't
  start: "Your last change isn’t saved yet. Save it, then start a tour." Hiding
  the project also removes its warning about leaving with unsaved work, so a
  tour must never hide unsaved work.
- **Back to my work** and **Exit** remove the sample and show the project or
  Home again. The project reconnects and reads the latest scene, as it does
  after a sign-out check. Reloading the page also ends the tour.
- **Nothing else leaves the page.** In the sample, the Scenaria name in the bar
  isn't a link, because following it would unload the hidden project. **Tours**
  is unavailable while Home is creating a project, because the page then moves
  to that project by itself.
- **Loaded on demand.** The button, menu and list of tours are in the main
  bundle. The player, sample and artwork load when a tour starts. Like a
  project, a tour loads `pixi.js/unsafe-eval` first, because the hosted app's
  security policy blocks `eval`. Artwork loads as an image from the same site,
  which that policy allows.

### How a tour runs

- **A step is data.** It has a title, body, optional note, the control to
  highlight, what to ask the person to try, a list of actions, reading times
  and a `done` test. Actions are click, type, press a key, drag, set a slider
  and wait for something. The player holds all the behavior.
- **`done` means ready for the next step.** It reads the sample's own saved
  data and the state of marked controls, never the wording on the page.
- **One way to move.** **Back**, **Replay** and **Resume tour** rebuild the
  sample and replay the earlier steps instantly. **Next** goes straight on when
  the step is done, and performs it in place when nothing has touched the sample
  since the last step. After a takeover or a partly played step it rebuilds
  first. Nothing tries to repair a sample the person has changed.
- **Finding controls.** Steps use a small, typed list of names, written as
  `data-tour` attributes on the real controls and looked up only inside the
  sample. Changing a label can't break a step. The player scrolls any target
  into view, wherever it is.
- **Telling a person from the tour.** The browser marks real input as trusted
  (`isTrusted`) and the tour's own as not. A trusted press, click, key or text
  entry inside the sample hands over control. Scrolling, Tab and modifier keys
  don't. Screen readers and voice control often send only a click, so listening
  for presses alone would miss them.
- **Dragging.** A page can't capture a pointer that isn't real, so a simulated
  drag can fail or do nothing. A check in Chromium confirmed that cutout marks
  would ignore one. One shared helper skips capture for untrusted events. Slice
  2 uses it for the divider, and Slices 3 and 5 for the canvas and the marks.
- **Ending a drag.** The divider and the marks end a drag only when capture is
  lost, so a simulated one would stay open and block the next real one. Make
  both also end on release and on cancel, as the canvas does. The player always
  finishes with a release. If a person takes over midway, it cancels its own
  drag before their press reaches the control.
- **Confirmations.** While the tour acts, it answers the editor's question
  itself and the card says the editor asks first. When a person acts, they get
  the real dialog.
- **When a step fails.** A step that can't find its control or finish within 10
  seconds stops the tour. The card says "This step didn’t finish. Replay the
  tour, or go back to your work." Hidden browser tabs pause the tour, so waiting
  there doesn't count.
- **Following the control.** While a highlight is showing, its position is read
  once per frame. Nothing runs when no tour is open.

### Keyboard, screen readers and window size

- **Focus** starts on **Pause** in the card. If the tour's own action moves
  focus into the editor, the player puts it back. After a person takes over,
  focus is theirs.
- **F6** moves between the card and the highlighted control. The card's
  description says so.
- **Escape** depends on where focus is. In the menu it closes the menu. In the
  card it leaves the tour. In the editor it does what the editor does today,
  such as closing a review, and counts as taking over.
- **Announcements.** Each step's number, title and text are read once, politely.
  Changes of status are read separately. The cursor and highlight are hidden
  from screen readers.
- **Reduced motion.** A tour starts paused, with no traveling cursor, and text
  appears whole. **Next** performs each step.
- **Size.** Tours need a window at least 1100 px wide, the point where the
  [Workbench](../../apps/scenaria/studio/Workbench.tsx) shows both side panes. Below it,
  the rows are unavailable: "Tours need a window at least 1100 px wide. Widen
  this window to start one." A tour that becomes too narrow pauses and says the
  same.

### Keeping tours correct

- **One browser journey for each tour**, in CI, against the built app, with two
  passes. The first uses reduced motion and chooses **Next** through every step,
  checking the sample after each. The second plays the tour once in full at
  normal motion, on Playwright's simulated clock, which other suites already
  use. Aim for under 30 seconds for both. Slice 2 proves first that the
  simulated clock works with the canvas.
- **Copy matches the editor.** When a step clicks a button, the journey checks
  that the card names the button by its current label.
- **Nothing leaves the sample.** Each journey records every request from the
  moment a tour starts. Only files under `/assets/` and the editor's own
  `GET /session` check are allowed. Browser storage must be unchanged.
- **Length.** A unit test adds up each tour's pauses and typing, and fails when
  it falls outside 30 to 75 seconds or doesn't match the time in the menu.
- A change to a workflow updates its tour in the same pull request.

## Slices

Build Slice 1, Slice 2, Slice 2a, then 3, 4 and 5 one at a time in any order,
then 6. Slices 3, 4 and 5 don't need each other. Each keeps its steps and
sample in its own file, yet all three add to the list of tours and the names of
controls, and some edit the same editor files. Slices 6a and 7 come last, in
that order, after new scenes are built in three layers.

No slice deploys, bills or starts generation.

**Merging on green.** On 25 December 2026 the owner directed this plan and all
its slices to merge on green ("Merge all on green"). This replaces the approval
of each revision and the hands-on testing that
[AGENTS.md](../../apps/scenaria/AGENTS.md#checks) asks for, including for the slices with a
`Risk`. Every check under **Verify** must still pass before a slice merges.
Slices 6a and 7 still wait for concept-layers/8. The owner can try the tours at
any time after they merge.

**Known issue, fixed separately.** With 19 layers listed, **Compare candidate**
and **Apply candidate** sit at the bottom of the Inspector and can be out of
view at 1440 × 900. Don't build a workaround into a tour.

### Slice 1: Run the editor on a sample scene

- **Status:** merged in #170
- **Merge:** on green
- **Risk:** data
- **Touches:** `apps/scenaria/studio/live/**`, `apps/scenaria/studio/home/Jobs.tsx`, `apps/scenaria/studio/tours/**`, `apps/scenaria/tests/workbench-*.ts`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

The editor reaches a project only through `DocumentSession` and a narrowed
client. The sample supplies in-memory versions of both.

Rules:

- Editor code reads, sends, loads pictures and keeps drawings through
  `DocumentSession` or `SceneClient`, never by calling `fetch` or
  `localStorage` directly.
- Each tour adds a file that exports a `SampleInput`. Its `result` function
  returns RGBA, with a crop and pivot only when they differ from the original.
  Returning nothing ends the job without a result.
- A tour starts only with finished jobs. One that ended with a redesign
  supplies `made`, its request and artwork, and the sample names the result
  `<job>-result`.
- Samples share decoded pictures. Never write to those bytes.
- Whoever creates a sample closes it. `stepMs` sets how fast its jobs run.
- A sample refuses saved history until Slice 6 adds it.

### Slice 2: Tours menu and Redesign a prop

- **Status:** merged in #172
- **Merge:** on green
- **Depends on:** Slice 1
- **Risk:** data
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/Workbench.tsx`, `libs/scenaria/ui/**`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

Tours start from Home and play over it in the real editor, on a sample. The
player never repairs a sample that a person changed. It moves on, performs the
step in place, or rebuilds.

Rules:

- A tour finds controls by `data-tour` names from `tours/controls.ts`, never by
  their wording.
- Every jump goes through the player's `go`.
- A step's `done` is true only when the next step can go on from the sample as
  it is. Check the selection, the edits Undo would take back, any job still
  going and anything covering the controls.
- A step's card never covers what it asks a person to use, on the canvas as
  well as in the panes.
- The tour's own state never re-renders the editor. That would undo input React
  hasn't read yet.
- Anything that captures a pointer uses `capturePointer` and ends its drag on
  release and cancel, so a simulated drag works and ends. It also sets
  `touch-action: none`, which is how the tour tells a touch drag from a scroll.
- A new tour adds a row to `tours/list.ts`, a steps file and a script in
  `Tour.tsx`. Its steps join the length test and its journey joins
  `tours-home.spec.ts`.

### Slice 2a: Start a tour from an open project

- **Status:** merged in #174
- **Merge:** on green
- **Depends on:** Slice 2
- **Risk:** data
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/studio/scene/**`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

Tours can start from an open project or concept review. The project is saved
first, hidden, and restored as it was.

Rules:

- Check for unsaved work again after every wait, and hide the project in the
  same step as the last check.
- Leave the focused field before that check, because its value can still become
  an edit.
- Never hide a project while a pointer pressed in it is still held.
- An effect that destroys something kept in state also clears that state,
  because a hidden page keeps it.

### Slice 3: Arrange the scene and Play all

- **Status:** merged in #179
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/scene/**`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

What shipped:

- **Arrange the scene** (6 steps, about 44 s plus reading): the arranged
  result, select the urn on the canvas, drag it, resize it with its handle,
  lock it, undo and redo. The cards say where to type exact values and that a
  locked prop asks first. The card sits over Chat so the whole canvas stays in
  view.
- **Play all** runs the tours in the menu's list. Each end card names the next
  one and moves on after about four seconds. Pause, a press in the editor, a
  hidden tab or a narrow window hold it; Play continues. With reduced motion it
  waits to be asked. Cards show "Tour 1 of 2". A tour on its own offers **Next:
  …** without moving by itself.
- **New kind of player action, `pick`:** the canvas has no control for a single
  prop, so the tour presses the canvas where the sample keeps that prop.
- **Test time:** both normal-motion tour journeys now allow 60 s. They are
  slow, not stalled, without graphics hardware: at 0dfab03 they took 19–21 s
  (Arrange) and 16–22 s (Redesign) on Linux with two cores and two workers,
  mostly redrawing the canvas, and Arrange exceeded 30 s on the CI runner. The
  tours' drags are unchanged.
- **After review:** a Play all end card in a narrow window says why and holds
  Play and Next; a change to either scale counts as a resize; focus is no
  longer pulled back from a person who has stepped into the editor.
- **Canvas** changes are small: capture through `capturePointer` (real drags
  unchanged), and `data-tour` names on the board (only once there is a
  renderer), the selection box and its handle.
- **Follow-up, Escape in the first instant:** reproduced. The new editor took
  focus and only a later timer gave it back, so a key pressed in between
  reached the editor and counted as taking over. Focus is now restored at once
  as well. Test added.
- **Follow-up, paused mid-drag:** canvas drags cancel on take over, Exit, Next
  and starting another tour, with no edit. Tests added. A press is now rendered
  before anything can end it, or the canvas could stay held.

At the end of Play all, **Replay** replays the last tour, as on every end card.

Some older tests changed because the menu is taller and **Play all** is now its
first control: it takes focus when the menu opens, and one held-press test uses
a layer the menu doesn't cover.

Rules:

- A tour of the canvas uses `pick` to press an element and drags `selection` or
  `resize`. Drag distances are parts of the board's width.
- A new tour also joins `Listing['id']`. Play all and the end cards follow the
  list's order by themselves.
- A simulated press is flushed with `flushSync` before the tour releases or
  cancels it.
- Anything that captures a pointer keeps using `capturePointer`.

### Slice 4: Draw a shape change

- **Status:** merged in #180
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/live/shape.tsx`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

What shipped:

- **Draw a shape change** (8 steps, about 56 s): the widened result, a prompt
  that needs a drawing, the room around the urn, the Stretch box, its width
  with a mention of Brush, **Paint from drawing**, side by side and in the
  scene, then apply. The card sits over Chat, so the canvas and the drawing
  tools stay in view.
- **The result is the drawing.** It is made in the browser with `redraw`, from
  the same pixels the drawing step shows, so whatever a person draws after
  taking over is what they get. The card says the real one is painted again.
- **Source picture.** The sample's concept already shows the urn in bronze, so
  this tour puts the stone urn back from the sample's own layers. Each result
  also brings its own source picture, as a real one does, so it can be drawn on
  again after applying.
- **"This runs only in the local app."** appears on the menu row and the
  opening card, from `localMaterialRouting`. An account with both limits sees
  only this line.
- **New kind of player action, `slide`:** the plan lists setting a slider, and
  no earlier tour needed it.
- **Focus.** While a step's actions run, focus that moves into the editor by
  itself goes back to the card. It stays in the editor when a person takes
  over, or goes there with F6, Tab or a click. A click without a press, as a
  screen reader or voice control can send, puts focus on the control it
  activates, also after Pause. This replaces the late timer from
  guided-tours/3. A simulated click on a drawing tool no longer schedules a
  focus move. A person's own click still does.
- **Moved, not changed:** `cutoutIn`, `basePicture` and `defaultPart` went from
  `shape.tsx` to `live/cutout.ts`, so the sample and Node tests can use them.
- **Small fix in the editor:** in a narrow canvas, such as at 1100 px, the
  "Original" and "Result" titles of Side by side were cut off. They are whole
  now.

Rules:

- A step sets a slider with `slide`, as a part of its range from 0 to 1.
- `settle` marks the end of a step's actions. Until then, also while paused,
  focus that moves into the editor goes back to the card, unless a person's own
  key, press or click moves it. An editor control that takes focus as it
  appears does so in a layout effect, and one that takes it in a later frame
  ignores clicks that aren't trusted.
- A sample result that changes a prop's pixels can bring `source`, the whole
  source picture with the new prop in it. Without one, the next drawing starts
  from the old prop.
- A tour's `result` also gets the pictures the sample holds by then, including
  those of earlier results.
- A `ring` names a control that is there in every state a person can reach, or
  falls back to `scene`. Otherwise the card jumps to the middle.
- With side `chat`, the card moves above a highlighted control that it would
  cover.
- A tour that needs the local app sets `localOnly` in the list.

### Slice 5: Fix a cutout

- **Status:** merged in #184
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/live/inspection.tsx`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/studio/scene/SceneEditor.tsx`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

Fix a cutout is the fourth tour. It repairs the right lantern's tassel with one
Remove mark and one Keep mark drawn on the source.

Rules:

- A step draws on a picture with `mark`, through points in that picture's own
  pixels.
- `slide` leaves a slider that is already in place alone, so a step can set a
  view it depends on again.
- `see.marks('keep' | 'remove')` counts finished marks. A stroke still being
  drawn doesn't count.
- Anything drawn under the pointer that a cancel removes has
  `pointer-events: none`, or the press that cancels it is lost.
- A flagged element in a sample is an `issue` in its Chat. Its region sets what
  the comparison centers on.
- The menu's `.tour-list` scrolls and its note stays below it, in view. Put
  anything new in the menu inside `.tour-list`.
- `hands.ready` is true only once the canvas can draw. A rebuild runs its steps
  at once, so anything a step needs that appears later gets an `until` before
  it.
- A normal-motion test records strokes and sliders with a `MutationObserver` in
  the page, because a slow machine misses most positions between two looks.
- A test that builds a project through `withLantern` has 60 seconds.

### Slice 6: Find earlier work

- **Status:** merged in #186
- **Merge:** on green
- **Depends on:** Slice 3, Slice 4, Slice 5
- **Touches:** `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/live/ConversationChat.tsx`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/studio/scene/History.tsx`, `apps/scenaria/studio/scene/SceneEditor.tsx`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

Find earlier work is the fifth tour. Its sample holds a history that follows
the server's restore rules.

Rules:

- A rule that both the server and a sample must follow lives in
  `libs/scenaria/revisions/changes.ts`: `restorable`, `restoreScene`, `historyEntries`
  and `sameJson`.
- A tour's sample has a history. `input.history` lists the commits made before
  the tour, oldest first. Without it, History holds only the build.
- Chat's find results close when focus leaves the search, the tour's card
  included. Type and choose a match within one step.
- A comparison is closed before History opens. A step that needs History closes
  any review itself.
- A step's `done` asks the editor's own rules whether a later step can work,
  such as a dry run of `restoreScene`, instead of listing the elements or locks
  that matter. Keep the answer per scene, because `done` runs every frame.
- Choosing a prop's layer doesn't close that prop's cutout marks, which hide
  its saved results.
- Give a test that plays every tour a time limit that grows with the list.

### Slice 6a: Run the pages before a scene on a sample

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 6, concept-layers/8
- **Risk:** data
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/Workspace.tsx`, `apps/scenaria/studio/live/Live.tsx`, `apps/scenaria/studio/live/BuildProgress.tsx`, `apps/scenaria/studio/tours/**`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

This is the first part of Slice 7 and keeps its authority and merge policy. The
whole would be about 1,750 changed lines, so it is split where the risk is, as
Slice 2 was.

**Outcome** The prompt form, the concept wait, concept review and the build page
can run on a sample held in memory, up to a scene in three layers. Nothing
changes for members.

**Why it waits.** The owner chose three layers (Decision 3), which passes the
gate on Slice 7. Both parts now wait for
[concept-layers/8](concept-layers.md#slice-8-build-scenes-from-the-concept).
That one slice changes the plan in concept review, what the build confirmation
says, the build's previews and the first scene. A tour made earlier would show
layers that new scenes in the local app are about to lose.

- concept-layers/8 already waits for the owner's pick of a splitting method, so
  these slices don't repeat that. If the owner picks none, or that slice is
  replaced, revise them.
- They don't wait for concept-layers/9, 9a or 10, which repair a finished scene
  or remove old code.
- Nothing ships earlier. This part edits the same files as concept-layers/8.

Both slices are proposals. Before building, compare them with the app as
concept-layers/8 left it. Where they differ, the tour follows the app.

**Pages that take their data from outside.** Today a sample starts with a
finished scene. The parts before that send requests or load pictures
themselves. Move the sending and loading out of each:

| Part | Smallest change |
| --- | --- |
| Prompt form in [Editor.tsx](../../apps/scenaria/studio/home/Editor.tsx) | Move it to `home/PromptForm.tsx`, which gets a `create` function. Home's sends the request and opens the project |
| Concept wait page in [Review.tsx](../../apps/scenaria/studio/home/Review.tsx) | Move its markup to a component that gets the job, Chat and actions |
| Build page in [Live.tsx](../../apps/scenaria/studio/live/Live.tsx) | Move its markup to `live/BuildProgress.tsx`, which gets the job, plan and pictures |
| Pictures in [Artwork.tsx](../../apps/scenaria/studio/home/Artwork.tsx) | `Painting` and `ExactPainting` get a function that returns a picture, instead of an address |
| [Concept review](../../apps/scenaria/studio/concept/ConceptReview.tsx) | It already takes its pictures and actions from outside. Only its confirmation and ids change |

- **No fixed ids.** A real Home or concept review can stay hidden under the
  tour. Every id in the prompt form, concept review and its Inspector comes from
  `useId`, and styles use classes instead of ids. Otherwise a label could point
  to the hidden page.
- **The Scenaria name** in these pages' bars becomes the shared `Brand`, which
  isn't a link in a sample.
- **A new file, `tours/journey.ts`,** holds the prompt, the concept job, the plan
  and the build job in memory. When the build ends, it makes the scene with
  `initializeScene`, the function the server uses, from the plan as the person
  left it. It then hands over to `createSample`, which stays as it is.
- **No way out.** The journey gets no address, session token, project or
  `fetch`. The real `create`, `useProject`, `Review` and `openProject` are never
  used in a tour. So the sample can't reach a project, start generation or cost
  anything.
- **Requests without a prepared result,** such as a variation, end with the
  sample's usual message in Chat: nothing changed. The sample leaves out **Edit
  plan** on the build page.

**The confirmation in a sample.** It opens as a modal dialog, which makes
everything outside it unusable, the tour's card included. A check in Chromium
confirmed this. Real projects keep the modal dialog. In a sample it isn't
modal, and it must meet these limits:

- Only the workspace below the bar is inert. **Exit**, **Tours** and the card
  keep working.
- It looks as it does today, with the workspace dimmed behind it. It sits below
  the tour's highlight, card and cursor.
- At 1100 × 720 the tour's card fits beside it, so it moves off center where
  the window is narrow.
- Escape inside it cancels it and nothing else. A dialog that isn't modal
  doesn't do this by itself.
- Focus moves into it when it opens. After Cancel or Escape, focus goes back to
  the **Build Scene** button that opened it. The tour's own actions leave focus
  in the card.

**Pictures.** No new artwork, generation or approval is needed. Saffron Quay's
sheet already holds a full concept, the scenery without anything in front, and
the frame. A trial for this revision, run outside the app, split that concept
with [splitLayers](../../libs/scenaria/concept-layers/README.md), the function the build
will use. At rest, no pixel outside the reels differed from the concept by more
than 1 level. With the foreground hidden, the frame and scenery were complete.
It took about 0.2 seconds on Desktop, so do it once and share the result. The
trial found four things to respect:

- **Foreground.** The existing prop cutouts cut off the lanterns' glow and
  cords, which then stay in the background. Take the foreground's coverage from
  where the concept differs from the empty scenery.
- **Specks.** That rule also left specks along the frame, which show when the
  foreground moves. Limit the coverage to the area around the objects.
- **Background.** The scenery picture is 1596 × 896. Place it at (2, 2) on an
  opaque 1600 × 900 picture and fill the border from its edge. Passed in as it
  is, it is stretched, and 154 background pixels end up see-through.
- **Reel mask.** It follows the frame's inner edge. A plain rectangle cuts 184
  solid pixels off the frame's rounded corners.

This is a real split of one picture, so it can honestly show what a split is. It
can't show how well the method splits generated art, and a card says so. If the
owner later prefers generated art, the cheapest source is one concept and its
split from concept-layers/5. Those pictures are private, so the owner would have
to approve adding them.

**Verify**

- Real Home, concept review and the build page behave as before. The existing
  suites pass with no change to what they expect, and the confirmation is still
  modal there.
- A test page runs the journey by hand from a prompt to the scene, with only
  `/assets/` files and `GET /session` requested, browser storage unchanged and
  no links on any page. It does so over a hidden, real concept review, and every
  label and description belongs to the visible page.
- The confirmation meets each limit above, by mouse and keyboard.
- A variation, a canceled concept job and a canceled build each end plainly.
- An opening the person fitted is the one the built scene uses.
- A unit test splits the real sheet. The foreground isn't empty and holds the
  lanterns' glow and cords. There are no faults at rest, no see-through
  background and no frame inside the reel area. The reels pass
  [checkReels](../../libs/scenaria/scene/reels.ts) at rest and moved half a cell.

`Risk` is data because the slice moves the form that creates projects and edits
the page that approves a build. Expect about 950 changed lines, a third of them
tests.

### Slice 7: Prompt to scene

- **Status:** authorized on Dec 25, 2026
- **Merge:** on green
- **Depends on:** Slice 6a, concept-layers/8
- **Touches:** `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/home/PromptForm.tsx`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/Workspace.tsx`, `apps/scenaria/studio/scene/Inspector.tsx`, `apps/scenaria/studio/scene/SceneEditor.tsx`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

**Outcome** A sixth tour goes from the first prompt to an editable scene in
three layers: background, reels and foreground.

**Changes for members** The menu and **Play all** gain Prompt to scene. The
opening cards of tours that change a prop gain one line about which scenes have
props.

**The steps.** Eight steps take about 70 seconds, plus about 5 seconds while
the sample's two jobs run. They use the approved card and the actions the
player already has.

| Step | The tour | The card says, in substance | `done` checks |
| --- | --- | --- | --- |
| 1. From words to a scene | Shows the concept and its three layers | You'll describe a scene, check one picture and build it into layers | No `done`: there is nothing to do |
| 2. Describe your scene | Types a short prompt on Home | Name the setting, the mood and a few objects. This sample always paints the same harbor, whatever you type | Home is open and the prompt isn't empty |
| 3. Generate a concept | Chooses **Generate concept** and waits for concept review | You get one picture to judge before anything is built. A real one takes longer | Review is open, and nothing is running or approved |
| 4. Fit the reels | Shows **Exact grid**, chooses **Edit**, and types the opening's numbers | The first position is only an estimate. Fit the grid inside the frame | The grid is valid and lies inside the sample's reel area. No confirmation is open |
| 5. Build Scene asks first | Chooses **Build Scene**. The step ends with the confirmation open | What building does, and how layers can differ from the concept | As step 4, with the confirmation open |
| 6. Watch it build | Chooses **Confirm build** and waits for the scene | Each layer appears as it is saved. The scene opens by itself | The scene has its three layers and its canvas can draw. Foreground is visible and unlocked. Nothing covers the scene |
| 7. Spin the reels | Chooses **Spin**, waits, and stops | The symbols are stand-ins and move behind the frame. Spinning saves nothing | No `done`: a spin leaves no trace. **Next** rebuilds after a takeover |
| 8. Three layers to edit | Selects **Foreground**, hides it, and shows it again | Everything in front of the frame is one layer. You can move, hide or lock each layer, and undo | Foreground was changed and is visible again |

- **A step that starts a job waits for its page in the same step.** The
  sample's job goes on while a tour is paused, and the new page takes focus as
  it opens. Split over two steps, the build could end before "Watch it build",
  or take focus from the card. Steps 3 and 6 follow this.
- **Confirming early.** If a person confirms during step 5, the step isn't
  done, and **Next** rebuilds. So step 6 always finds the confirmation open.
- **The end card** says that the other tours use a scene with separate props.

**Honest wording.** The confirmation in the app is the source. The cards explain
it in plain words and never promise more. If they disagree, change the card.
From what concept-layers plans today:

- Step 5 says: what the concept shows keeps its own pixels. A model makes up
  what was hidden, such as the scenery behind a lantern, so check there.
- Step 5's note: "Splitting the concept runs only in the local app. The hosted
  app builds its layers another way."
- Step 6's note: "This sample's layers were prepared from drawn art. Real ones
  can have rough edges or gaps."

**What the player gains.** Today it expects a sample scene from the first step.
It needs to know the open page, the plan and its approval, for the `done`
checks. It also needs a "ready" test that each tour can set, because this one
starts without a canvas. Moving between steps, taking over and rebuilding stay
as they are, and so do the other tours. The pages before the scene get
`data-tour` names, with the canvas and Inspector that place the card.

**Menu and Play all**

- It stays last, as in the list above. The other tours need separate props, and
  going from a scene without them to a scene with them would confuse people.
- **Generation off.** Its row needs generation, so those accounts see the usual
  "Generation is off…" line and can still watch.
- **Hosted app.** concept-layers leaves open what the hosted app does. If it
  keeps today's Build Scene, the row isn't local only, and step 5's note covers
  the difference. If it stops offering Build Scene, the row is `localOnly` and
  the note goes.
- **Prop tours.** Redesign a prop, Draw a shape change and Fix a cutout say on
  their opening card: "This works on scenes with separate props. Scenes split
  from a concept don't have them." Skip this if concept-layers/8 already added
  it. Leave Fix a cutout out if concept-layers/9 has merged, because Refine then
  works on those scenes too. If concept-layers/9 merges later, it removes that
  line, as a change to a workflow updates its tour.
- **Play all** takes about 5 minutes 15 seconds today, without the time jobs
  run, and would take about 6½ minutes. People can stop or skip at any card.

**Verify**

- **Next** with reduced motion and only a keyboard goes through all eight steps
  at 1100 × 720. The sample is checked after each, and each `done` that a step
  has holds. Then the tour plays once in full at normal motion.
- In both, focus stays in the card as each page opens, and each card leaves
  clear what it asks a person to use, the confirmation included.
- The usual checks hold on every page: requests, browser storage, button names
  on the cards and no links. Home keeps its unsent prompt, and no project is
  created. The tour also starts from a real concept review and restores it.
- With the confirmation open, **Pause**, **Next**, **Exit** and **Tours** work.
  Escape in the confirmation cancels it and counts as taking over. Escape in the
  card leaves the tour. F6 moves between them.
- A person takes over on Home, on both job pages, in concept review, in the
  confirmation and in the scene. Each ends in "Done" or a rebuild, never in a
  stuck tour. **Back** and **Replay** work across pages.
- A test holds the confirmation's exact sentence, so a later change to it fails
  until someone rereads the cards. The pull request shows them side by side.
- The length test covers this tour, and **Play all** runs all six in order.

**Existing tests that change.** `tours-arrange.spec.ts` expects **Undo** at the
start of every tour in **Play all**, and this one starts on Home.
`tours-home.spec.ts` holds the exact opening card of Redesign a prop, which
gains a line.

**Size and test time.** Expect about 800 changed lines, more than half of them
tests. The browser suite took 18 minutes on master on 26 December, in a check
that took 22 of its 40 allowed minutes. Expect both slices to add about 3
minutes. This part was judged to carry none of the listed risks, because it
changes no request and nothing that is saved.

## Considered and set aside

- **One long overview.** People leave long tours, and one change to the editor
  would break all of it. **Play all** gives the same path from short parts.
- **Tips inside a person's own project.** They could come later. A tip can't
  show a result without generating one, and a tour must never change real work.
- **Recorded video.** It goes out of date silently and nobody can take over.
- **A page of its own, such as `/tours`.** It needs a server change and loses
  unsent prompts. Links to a tour could be added later without one.
- **Hiding tours an account can't use.** Watching shows what the local app or
  generation offers. A clear label is more useful than a missing row.
- **Finding controls by label.** It needs no attributes, but every wording
  change would break steps. The journey checks the wording instead.
- **A tour library.** Most highlight controls and show text. Playing, taking
  over and rebuilding would still be ours to write.
- **Starting a tour by itself on a first visit.** The owner asked for a menu.

## Risks

- **Tours go stale.** The editor changes often. The journeys catch broken steps
  and renamed buttons, but not advice that has become wrong. The slice that
  changes a workflow owns its tour.
- **The player grows.** New tours should add steps, not behavior. A new kind of
  action needs a reason in its pull request.
- **Rebuilding is slow.** **Back** rebuilds the sample, which starts a new
  canvas. It worked in the study, but nobody measured it on a slow computer.
  The card says "Setting up the sample scene…" meanwhile.
- **Browser zoom counts as a narrow window.** At 200% on many screens, tours are
  unavailable. The message says why, but it is a real limit for people with low
  vision.
- **Going offline** pauses the sample, because the editor watches the browser's
  connection. The step stops with the usual message.
- **The sample looks simpler than real work.** Its art is drawn, not generated.
  Notes on the cards say when a result was prepared.
- **Prompt to scene follows a workflow that isn't built yet.** Its steps and
  words are checked against the app before Slices 6a and 7 start, not only
  against this plan.
- **Prompt to scene crosses five pages.** The other tours use one. More pages
  mean more ways to take over, so Slice 7 tests one on each page. The player
  learns the open page, the plan and its approval, and when each tour is ready.
  How it moves between steps doesn't change.
