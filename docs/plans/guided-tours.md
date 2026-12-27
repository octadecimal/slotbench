# Guided tours

**Status:** complete
**Area:** Scenaria

The owner asked for this plan on 25 December 2026 and approved a working study
of the first tour the same day. Every slice merged by 26 December 2026. Slice 7
was built in two parts, Slices 6a and 7, after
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
4. **Pages shared with a tour take everything from outside**
   ([#724](https://github.com/octadecimal/slotbench/pull/724)). A page that both
   a project and a tour's sample show takes its data, pictures and actions from
   outside, and takes its ids from `useId`.
5. **Rules shared with a tour are shared code**
   ([#724](https://github.com/octadecimal/slotbench/pull/724)). A rule that the
   worker and a sample both follow lives in `libs/scenaria`, in a module that a
   browser can load.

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
The owner can try the tours at any time after they merge.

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

- **Status:** merged in #724
- **Merge:** on green
- **Depends on:** Slice 6, concept-layers/8
- **Risk:** data
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/Workspace.tsx`, `apps/scenaria/studio/live/Live.tsx`, `apps/scenaria/studio/live/BuildProgress.tsx`, `apps/scenaria/studio/tours/**`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

The prompt form, the concept wait, concept review and the build page can now run
on a sample held in memory, up to a scene in three layers. Nothing changes for
members. The tour that uses this comes in Slice 7.

Rules:

- The journey holds no address, session token or project, and sends nothing. A
  page that a sample shows gets its data, pictures and actions from outside.
- Ids and radio group names on these pages come from `useId`, because a real
  page can be hidden under the sample.
- Real projects keep the modal confirmation. With `modal={false}`, only the
  workspace is inert, and the dialog sits below the tour's highlight, card and
  cursor.
- The scene a split build opens is made by `assembleSplitScene` in
  `libs/scenaria/splits/scene.ts`, for the worker and the sample.
- The build stages that the sample shows are one list, `stages` in
  `tours/journey.ts`. Nothing outside the journey assumes how many there are or
  their order.
- Saffron Quay is split once and the result is shared. Never write to those
  pictures.
- In `home/Editor.tsx`, `Frame` and `PromptForm` stay imported before the
  interface library. Another order changes the order of the stylesheets, and
  with it the focus ring around the canvas.

### Slice 7: Prompt to scene

- **Status:** merged in #736
- **Merge:** on green
- **Depends on:** Slice 6a, concept-layers/8
- **Touches:** `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/home/PromptForm.tsx`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/Workspace.tsx`, `apps/scenaria/studio/scene/Inspector.tsx`, `apps/scenaria/studio/scene/SceneEditor.tsx`, `apps/scenaria/tests/tours*.test.ts`, `apps/scenaria/tests/browser/**`

A sixth tour, **Prompt to scene**, goes from the first prompt to a scene in three
layers on a sample held in memory. Members see one new row in Tours, last in the
list, and **Play all** runs it last. It plays for about 74 seconds, plus the
sample's two jobs.

Rules:

- A tour names what it starts on: `stage` builds the sample and the pages that
  show it, and `ready` says when a tour without a canvas can begin.
- A `done` checks `see.page()` before it calls `see.scene()`, which exists only on
  the scene page.
- A `done` holds only while everything the next steps act on is where the tour
  leaves it, including toggles that a click would turn off again.
- A card that explains the confirmation uses no more than the confirmation says.
  `tours-prompt.spec.ts` holds its sentences.
- `blob:` requests are pictures from memory, not network requests.
- A test counts samples by the Home prompt fields that appear: each sample opens
  its own, once.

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
