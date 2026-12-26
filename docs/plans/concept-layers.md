# Layers from the concept

**Status:** active
**Area:** Scenaria
**Follows:** [Generation fidelity](generation-fidelity.md)

On 25 December 2026 the owner approved splitting the chosen concept into layers
instead of painting each layer from words. Slices 1 to 5 are merged. On 26
December the owner compared the results, picked a default and asked for a
choice of methods (Decisions 5 to 10). This revision records that, adds Slices
7a, 7b and 8a, and authorizes every remaining slice. Slice 10 has a gate. Later
that day the owner tried Slice 8 and approved Slice 8b.

[Planning index](../plans.md)

Pull request numbers below 200 in this plan belong to
[the old repository](https://github.com/octadecimal/scenaria).

**Goal** After an artist chooses a concept, Build Scene turns that one picture
into a slot game screen that looks as good as the concept, in three layers. The
artist chooses how the picture is split, and can split it again another way
afterwards. The first useful milestone is a scene built in the app from a
chosen concept, where the screen at rest matches the concept, the symbols sit
behind the frame's rails and hiding the foreground shows a complete frame and
scenery.

The three layers are:

- **Background:** the scenery.
- **Reels:** the frame's rails, its panel if it has one, the reel area and the
  symbols, which sit behind the rails so a game can spin them there. A panel
  is the surface inside some frames that the symbols sit on.
- **Foreground:** everything in front of the frame, as one layer.

Success is the owner looking at the built screen beside the concept and liking
it. Measurements support that judgement and don't replace it.

Other words used below:

- The **concept** is the picture the artist approved for Build Scene.
- A **split** is one run of a method on a concept, and the layers it gives.
- **At rest** means no layer has moved, as the concept shows the scene.
- A **hidden area** is part of a layer that the concept doesn't show, because a
  layer in front covers it. A model has to invent it.
- The **reel area** is the opening inside the frame where the symbols go.
- A **key color** is one flat color that nothing else in the picture uses, so
  a program can find every pixel painted with it.
- **Kontext** is FLUX.1 Kontext dev, an image-editing model. The
  **layer-splitting model** is Qwen-Image-Layered.

The layers must allow the symbols to spin behind the frame, the scene to drift
or animate slightly, and someone to hide or swap a layer. Landscape and
portrait need different arrangements. Portrait is later work.

## Why

**No layer of a built scene is the concept's own art.** Build Scene paints the
background, the frame and each prop from words and cuts them out
([D15](../scenaria/design/README.md#creative-workflow)). Swapping one rebuilt
layer at a time into eight concepts showed that the repainted frame and props
cost the most: plainer, wrong in size and light, and not sitting on the ground.
[Generation fidelity](generation-fidelity.md) found the same.

**An exploration on 25 December showed that a concept can be split.** It ran on
one machine with 12 GB of graphics memory and concepts of 1152 × 672 px. Two
of its findings still set limits:

- The layer-splitting model is consistent at 768 × 448 px and failed at full
  size. So a split takes only its transparency and hidden areas, and keeps the
  concept's own pixels everywhere else.
- Kontext's seeds barely differ, so repeating an edit may repeat its fault.

**The owner liked eight early builds, and named what was wrong.** They used
staged removal with wording written by hand. Seven looked as good as the
concept and one was close. The layers worked on five and mostly on three. "It
all works quite well, the reel area mask where symbols get cut off was the
biggest issue". On the fjord: "Lost a lot of the frame". On the shrine: "Reel
frame didn't fill in gaps that are covered by leaves." One frame that stayed in
the background, the circus, was accepted on that scene.

**Slice 5 then compared three methods with today's Build Scene** on fifteen new
concepts, twice each, with wording taken from the concept's text. The
[record](../scenaria/journey-verification.md#layer-split-comparison--26-december-2026)
has everything. These are the screens with a fault, as automated markers who
weren't told the method saw them:

| | Today | Staged removal | Layer-splitting model | Mix of the two |
| --- | --- | --- | --- | --- |
| Screens, of 30 runs | 26 | 20 | 21 | 21 |
| Reels | 24 | 5 | 7 | 7 |
| Frame behind the foreground | 7 | 5 | 9 | 10 |
| Foreground hidden | 25 | 10 | 16 | 17 |
| Reels hidden, where the frame separated | 3 of 26 | 12 of 17 | 6 of 8 | 11 of 18 |
| The three layers | 8 | 12 | 14 | 15 |
| Slight drift | 26 | 19 | 8 | 14 |
| Frame kept in the background, no fault | 0 | 3 | 13 | 3 |
| Seconds for a screen, middle | 86 | 113 | 124 | 149 |

The runs without a screen stopped or were refused. At rest, every screen from
the three new methods shows the concept itself. Their faults show at the reels
or when a layer is hidden or moved, and no screen was free of them.

## Decisions

1. **Split the concept, method open** (25 Dec 2026). The owner said "yes, go
   ahead with splitting the concept. But I'm open to still exploring". It is
   recorded as
   [Decision 8 of generation fidelity](generation-fidelity.md#decisions). It
   approved the direction only. Decision 5 now settles the method.
2. **Three layers, no separate props for now** (25 Dec 2026). The owner said
   "having just a separate background, reels, and foreground for a game that
   looks great would be a huge win", and that an object such as a vase "can
   just be part of a foreground". Separately movable props are outside this
   plan.
3. **Stay open about technique** (25 Dec 2026). The owner asked for creative and
   open-minded solutions, without "getting hung up on any particular
   technique".
4. **Qwen-Image-Layered may be downloaded and tested** (25 Dec 2026). This
   allowed the test in Slice 5. Decision 6 now adopts it.
5. **The mix is the default, and the other two stay available** (26 Dec 2026).
   The owner judged all fifteen concepts under neutral names, without being
   told the methods: Harbor was the mix, Cedar the layer-splitting model alone,
   Juniper staged removal and Marble today's Build Scene. They liked 11 screens
   each from Cedar and Harbor, 8 from Juniper and none from Marble. The pick:
   "I guess Harbor then? Really all the methods seem good, and I could see us
   wanting the options, since I don't anticipate everything to work right the
   first time, but I could see Harbor being the default".
   - The builder had recommended staged removal and told the owner that it had
     the fewest scored faults, before the owner's later answers. The
     record bears that out in four of the six rows, but not for drift or for
     hidden reels. The mix had the most marked faults of the three. The owner's
     pick decides, not the count.
6. **Qwen-Image-Layered is an app dependency** (26 Dec 2026). It is 30.2 GB in
   three files, under Apache 2.0. The app never downloads it, and reports it as
   missing where it isn't installed.
7. **A choice before the build, and again after it** (26 Dec 2026, "Before and
   after"). People choose between the three new methods before Build Scene, with
   the mix preselected. After the build they can split the same picture again
   another way, compare the two and keep one. Today's method isn't a choice.
8. **The hosted app keeps today's Build Scene** (26 Dec 2026, "Keep today's
   method"). www.scenaria.app says why, until a license review allows Kontext
   there. Slice 10 keeps waiting.
9. **Partial symbols show at rest** (25 Dec 2026, "Yes"), wherever the reel area
   is taller than the grid.
10. **Every slice merges on green** (25 Dec 2026, "Merge all on green", confirmed
    for later slices that day and again on 26 Dec with "merge on green"). A
    slice merges once its reviews are clear and CI is green on its final head.
    - The plan format proposes `after testing` for risky slices and for the
      last one members see. The owner's words win over that.
    - A merge that changes a file other than a document in `apps/scenaria` or
      `libs/scenaria` deploys www.scenaria.app, which this approval covers.
    - A slice that members can see is reported to the owner when it goes live,
      with short steps to try it.
    - A database migration still needs a maintenance window with the owner
      first. No slice here plans one.

The
[rules for changing generation defaults](../../apps/scenaria/AGENTS.md#changing-generation-defaults)
also apply. Slice 5 made the matched comparison, and Slice 6 revises the design
decision before Slice 8 changes the default. Keep engineering results separate
from the owner's verdict.

## Proposed design

Merging this plan approves the proposals in this section and in the slices.
They are not decisions the owner has already made.

### The three methods

Harbor, Cedar and Juniper were names for the test only. Proposed names, ids and
descriptions, under the label **How to split the picture**:

| Name | Stored as | What the app says | Stages, one ComfyUI job each |
| --- | --- | --- | --- |
| **Combined**, preselected | `combined` | Splits the whole picture at once, then takes the frame off if it was left behind. From Slice 8b: Splits the whole picture at once, then takes off what was left behind. | Split, from Slice 8b a removal for each named object the split left behind, reel area, and a frame removal when the split left the frame in the background |
| **One pass** | `one-pass` | Splits the whole picture at once. Edges are cleanest when a layer moves, but the frame often stays in the background. | Split, reel area |
| **Step by step** | `step-by-step` | Takes off the objects one at a time, then the frame. Best at clearing objects away, but edges look rougher when a layer moves. | One or two object removals, reel area, frame removal |

The words follow the record: One pass kept the frame in the background on 13 of
21 screens and had the fewest faults in drift. Step by step had the fewest with
the foreground hidden and the most in drift. No description promises a clean
result, because no screen passed every row.

All three need the FLUX.1 dev checkpoint, which Build Scene uses today, and
Kontext. Combined and One pass also need the layer-splitting model.

### When a model is missing

Only the worker talks to ComfyUI today. The API knows whether the local app's
features are on, and never which models are installed. Proposed:

- The program that starts the local app gives the API the worker's check of a
  workflow's models, which Slice 7 extends to name the missing files. The
  packaged servers don't, so they offer no methods.
- When the choice opens, the editor asks the API, which answers for each method:
  ready, missing a named model, or not known because ComfyUI doesn't answer. The
  answer is read each time and never saved.
- **The layer-splitting model is missing:** Combined and One pass are shown but
  can't be chosen: "Needs Qwen-Image-Layered, which isn't installed on the
  computer that runs ComfyUI." Step by step is chosen, and a note says why.
- **Kontext or the checkpoint is missing:** no method can be chosen, the reason
  is shown, and the build can't be confirmed.
- **ComfyUI doesn't answer:** every method can be chosen, with a note that the
  models couldn't be checked. The build waits for ComfyUI, as today.
- **A model goes missing after confirming:** the worker checks all of the
  method's models before the first stage, and each stage's own again before it
  runs. If one is gone, the job stops, Chat names it and says to restore it or
  choose another method, and finished stages stay saved. The app never switches
  the method by itself.

### Which method a scene uses

The worker, the API and the editor must agree on one method for each approval.
Today the approval names none, and
[confirmation](../../libs/scenaria/concepts/index.ts) pins today's two workflows
in the build job. Proposed:

- The confirmation sends the method. The frozen approval records it, and
  confirmation pins that method's workflows in the job. An approval that
  records no method is today's. The API accepts a method only where its
  configuration allows it, and tells the editor so in the session. The worker
  refuses one its own configuration doesn't allow, in plain words.
- An approval saved while building was off keeps its method. Choosing another
  goes through **Edit plan**.
- Each layer's artwork record names the saved split it came from, and the split
  names its method. So the scene's current method is always the one of the
  layers it shows, and the scene document needs no new field.

### Where the methods run

Kontext is outside the hosted app. Like Structure Control and the redrawn
outline, it shares the FLUX.1 dev non-commercial license family, and hosted use
needs a separate license review
([D41](../scenaria/design/README.md#first-milestone), D55). All three methods
find their reel area with Kontext, so they run only in the local app. The grant
from Slice 4 turns them on there. The packaged worker never sets it (Decision
8).

### The three-layer scene

The editor shows the layers frontmost first, as it does today
([D11](../scenaria/design/README.md#scene-and-runtime-contracts)):

1. **Foreground:** one picture with transparency, and no separate glow or
   shadow. The concept's own shadows stay in its pixels.
2. **Reels:** a group holding, frontmost first, **Frame** (the rails, clear
   inside the reel mask), **Runtime reels** (the symbols) and **Panel** (the
   surface behind the symbols). The Frame and Panel appear only when the split
   separates them. Otherwise they stay part of the background, and the symbols
   still play in the reel area.
3. **Background:** the scenery, with no transparent pixel.

Concept review approves Background, Reels with its Runtime reels, and
Foreground. The build adds Frame and Panel inside Reels when it separates them.
Scenes saved before this plan keep their frame beside the runtime reels and
stay valid with their props and tools. That includes the tour sample.

### The reel area

The owner called the reel mask the biggest issue. The **reel mask** is a
picture, in concept pixels, of where the symbols may show. It follows the
frame's inner edge. The **grid placement** is the rectangle where the symbol
cells sit at rest.

- The scene carries the reel mask as artwork by ID. A scene without one uses
  the grid placement as its mask.
- The artist sets the grid placement in concept review, as today
  ([D33](../scenaria/design/README.md#creative-workflow)). The build adds the
  reel mask and never moves the grid placement. If they don't fit, the scene
  still opens, and the editor says so in plain words for as long as it is true.
- **Fit grid** (proposed). The app's estimate fitted the reel area on only
  about half of Slice 5's screens. The pictures the owner judged used a
  placement fitted to the mask, as a stand-in for the artist's. So the warning
  offers a fitted placement as one step, which the artist can take and undo
  (Slice 7b).
- Each reel draws extra symbols above and below its cells, enough to cover the
  reel mask at every point of the spin. Only the reel mask cuts them.
- Inside the reel mask, the layer behind the symbols shows a panel with no
  painted symbols. A method may paint that panel. Where it doesn't, the panel
  takes one plain color from the concept's pixels along the mask's edge.

**Pass rule.** It is checked at rest and mid-spin, with the reels moved half a
cell:

1. The symbols are cut only by the frame's inner edge, never by a straight line
   short of it. Within each reel's width, every pixel of the reel mask is
   covered by a symbol strip.
2. No symbol pixel shows outside the reel mask, so none shows outside the
   frame.
3. Where the reel mask reaches above or below a reel's cells, that reel shows a
   partial symbol there (Decision 9).
4. Where the frame is its own layer, its rails draw over the symbols.

Rules 1 and 2 are measured on pixels. Rule 3 is measured and also judged by
eye, and rule 4 is judged by eye. If the mask reaches a whole symbol or more
past the grid, an extra whole symbol would show, so the grid placement counts
as one that doesn't fit.

### Today's behavior and what happens to it

[Slice 1's record](../scenaria/journey-verification.md#how-build-scene-works-today)
holds every behavior. These are the ones this plan names. Merging this plan
approves each drop named here. "After this plan" is about the local app, since
the hosted app keeps today's Build Scene (Decision 8). Slice 8 classifies every
behavior in the record the same way, and asks the owner before dropping
anything this list doesn't name.

| Today | After this plan |
| --- | --- |
| Concept review proposes Left subject, Right subject, Reel frame, Runtime reels and Background, with regions at fixed proportions of the picture | Changed. It proposes Background, Reels and Foreground. The grid placement starts from today's estimate, and the artist corrects it. |
| The artist moves, resizes, names, orders and groups those five layers | Dropped, apart from the grid placement. The split finds the objects, nothing is painted from names, and three fixed layers need no groups. Layer names stay editable. |
| The confirmation says how layers are painted | Changed. It offers the three methods. |
| The runtime reels fill the opening rectangle exactly. Slice 2a added the Spin preview and the reel mask | Changed. Only the reel mask cuts the symbols. Today's scenes look the same at rest. |
| The exact grid preview before Build Scene ([D33](../scenaria/design/README.md#creative-workflow)) | Kept |
| Build Scene paints a background, then the frame and each prop, from words | Changed. It splits the concept with the chosen method. |
| Previews appear as each layer is saved, then the first editable scene | Kept, with the split's layers as previews |
| A painted frame without a measurable opening is painted again. Three rejections of one layer in a row, or a seventh in all, stop the build | Changed. If no reel area is found once the foreground is off, the build stops at once and says so, and the artist chooses another concept, another method or edits the plan. A frame that can't be separated stays in the background, and Chat says so. |
| Flags for a missing or restored rail and a tight glow crop | Dropped. The frame and objects are the concept's own. |
| The flag for an unusually smooth background patch, which only a background retry gives | Kept for hidden areas. A new flag says when the frame stayed in the background. A grid placement that doesn't fit shows a live warning instead, which goes once it fits. |
| Layers list: Background, Reel frame, Runtime reels, and each prop with its Artwork, Glow and Shadow | Changed to the [three-layer scene](#the-three-layer-scene) |
| Move, resize, hide, lock, undo, Compare concept, save, reopen and History | Kept |
| Retry one flagged layer ([D31](../scenaria/design/README.md#creative-workflow)) | Dropped on three-layer scenes, and Slice 6 revises D31. The layers come from one split and must agree at rest. From Slice 8a, **Split again** makes a new split of the whole scene. |
| Regenerate frame, and the work that fits a painted frame to its opening and restores its rails | Dropped on three-layer scenes, whose frame is the concept's own. Removed in Slice 10. |
| Regenerate entire background | Dropped on three-layer scenes, because it repaints from words. Removed in Slice 10. |
| Local fill for the background | Kept on scenes with props. From Slice 9a, offered on hidden areas of the Background, Panel and Frame. It repairs a frame with gaps, as on the fjord and the shrine. |
| Refine a prop's cutout with Keep and Remove | Kept on props. From Slice 9, offered on the Foreground, Frame and reel mask. It repairs rough edges, leaves stuck to a frame and a mask that is off. |
| A [prompted change](prompted-redesign.md), an exact color, a material change or a [drawn shape change](generation-fidelity.md#slice-4-adopt-the-accepted-shape-method) on a selected prop | Kept on scenes with props. Not offered on three-layer scenes, which have none (Decision 2). They return with separate props. |
| Linked glow and shadow for each prop ([D17](../scenaria/design/README.md#scene-and-runtime-contracts)) | Kept on scenes with props. Not part of three-layer scenes. |
| Tours run on a sample scene with props | Kept. From Slice 8, the tours that change a prop say which scenes have props. |

No user data is deleted under any proposal here. Saved artwork, variants and
history stay.

### Open questions and proposed answers

1. **Which method becomes the default.** Answered by Decision 5: the mix, with
   the other two as choices.
2. **Whether the workspace plan's artist journeys wait.**
   [workspace/22](workspace.md#slice-22-two-complete-creative-journeys) is in
   progress and owned by its build, so this plan doesn't edit it. Its artist
   runs require acceptable art. Proposed: the two artist runs wait for Slice 8.
   Its steps also name two props: move one, hide the other, and prompt a
   selected prop. Proposed, in Slice 6's revision of D47: drift the foreground
   slightly and hide it, and refine its edge with Keep and Remove once Slice 9
   merges. The prompted change of a prop returns with separate props. The
   workspace build adapts its own section once Slice 6 merges, before its artist
   runs resume.
3. **What happens to the frame and prop repair tools.** Proposed: the
   painted-frame repairs retire in Slice 10. The prop tools stay unchanged for
   scenes with props. Keep and Remove, and Local fill, extend to three-layer
   scenes in Slices 9 and 9a. The
   [table above](#todays-behavior-and-what-happens-to-it) lists each tool.
4. **Whether Qwen-Image-Layered may become an app dependency.** Answered by
   Decision 6: yes.
5. **Portrait.** Proposed: a later plan. D40 finishes one orientation first,
   the scene document holds only a landscape layout, and the layer-splitting
   model has no portrait result yet.
6. **What the hosted app does.** Answered by Decision 8: it keeps today's Build
   Scene and says why.
7. **Whether each reel shows partial symbols.** Answered by Decision 9: yes.
8. **Merge policy.** Answered by Decision 10: every slice merges on green.
9. **Repairs after the first build.** Proposed: Slice 8 doesn't wait for the
   repairs in Slices 9 and 9a. Until Slice 8a merges, a finished three-layer
   scene can't be split again, and until 9 and 9a its edges and hidden areas
   can't be corrected. The app builds a scene only once for each project, so
   until then the artist would start a new project.

## Slices

| Can start together | After |
| --- | --- |
| Slices 6, 7, 7a and 7b | Now. Slice 7a finishes after Slice 7, on its new concepts |
| Slice 8 | Slices 6, 7, 7a and 7b |
| Slices 8a and 8b | Slice 8 |
| Slices 9 and 9a, one at a time | Slice 8a |
| Slice 10 | Slice 8, and its gate |

Each shared rule has one owner. Slice 3 keeps the concept's pixels, Slice 2
owns the three-layer contract, Slice 2a the reel mask and how the reels are
drawn, Slice 7a the steps around each stage, Slice 7b the fitted grid, Slice 8
the saved split, Slice 8a the change that swaps a whole scene's layers, and
Slice 8b which objects Combined takes off after its split.
Later slices call these and never copy them. The build orders these merges with
other open work that changes the same files.

Every slice merges on green (Decision 10). Slices without a `Risk` were judged
to carry none of the listed kinds: Slice 6 changes only a document, and no
member can reach the code in Slices 7, 7a and 7b until Slice 8.

### Slice 1: Record how Build Scene works today

- **Status:** merged in #177
- **Merge:** on green

Recorded
[how Build Scene works today](../scenaria/journey-verification.md#how-build-scene-works-today),
from an approved concept to the first scene and every repair, with the test
that proves each behavior.

Rules:

- Each behavior has a short name. Slice 8 classifies each as kept, changed or
  dropped, and updates the record.
- `apps/scenaria/tests/browser/build-scene.spec.ts` holds today's journeys.
  Change it only on purpose.
- The record lists
  [behaviors the plan doesn't name](../scenaria/journey-verification.md#behaviors-the-plan-doesnt-name).
  Slice 8 brings them to the owner.

### Slice 2: Scenes with three layers

- **Status:** merged in #182
- **Merge:** on green
- **Risk:** data

Added the Foreground, Frame and Panel to the scene contract, the renderer and
the editor. Saved scenes open as before.

Rules:

- A scene has one Background and one Runtime reels, and at most one Frame,
  Panel and Foreground. The Foreground is at the top level, and the Panel
  shares a group with the reels.
- An approved plan may hold a Foreground and leave out the frame and props, and
  never holds a Panel. The build may add a Frame directly in front of the reels
  and a Panel directly behind them, when the reels are in an approved group.
  It adds nothing else.
- Each Foreground and Panel variant needs its transparency as artwork, and has
  no effects, glow or shadow.
- Only the layer tree decides the drawing order.
- Today's build still stops for a plan with a Foreground or without a frame.
  Slice 8 replaces that check, `validGeometry` in `apps/scenaria/worker/build.ts`.
- Retry and refinement refuse a Foreground or a Panel until Slices 9 and 9a.
- Tests use `layerScene`, `layerImages` and `layerPicture` from
  `libs/scenaria/testing`.

### Slice 2a: Reels cut by the frame's inner edge

- **Status:** merged in #178
- **Merge:** on green
- **Risk:** data

A scene can carry a reel mask, the symbols are cut only by it, and the editor
has a **Spin** control.

Rules:

- `grid.maskId` names a one-channel gray PNG at the concept's size, with no
  transparency: 255 where symbols may show, soft only at the edge. It is
  published with the artwork that brings it. A mask that isn't gray is refused
  only when it is read.
- Draw reels through `gridSprites` or `drawScene`, and apply each sprite's clip.
  Extra symbols don't count toward the scene's bounds.
- `checkReels` in `libs/scenaria/scene/reels.ts` measures the
  [pass rule](#the-reel-area). `passes` covers rules 1 to 3. `fits` says whether
  the grid placement fits at rest, and `empty` lists reels with only a gap past
  the grid, which don't fail.

### Slice 3: Layers that keep the concept's pixels

- **Status:** merged in #176
- **Merge:** on green

Added `splitLayers` in `libs/scenaria/concept-layers`. It turns a concept, each
layer's coverage and the fills for hidden areas into the layers' pictures, and
measures how they differ from the concept at rest. Coverage is how opaque a
layer is at each pixel.

Rules:

- Every method, build and repair goes through this function, unscaled.
- Any `fault` it reports is a bug. A `clamped` pixel is a soft edge over a fill
  too far from the concept's color, so give tight coverage or matched fills.
- The function cuts the Frame's coverage by the reel mask. Callers don't.
- Inside the reel area, only a fully covered Frame or Foreground pixel takes
  the concept's pixel. A soft Foreground edge wider than 8 px there can show a
  fringe while the reels spin.
- It ignores the transparency of a fill, so callers color added pixels first.

### Slice 4: Find the reel area

- **Status:** merged in #175
- **Merge:** on green

Added the `reelArea` operation, workflow `flux-reel-area/v1`. Kontext paints
the opening a key color, and a check returns a reel mask or refuses in plain
words.

Rules:

- Call the operation and `findReelArea`, and never write another check. Give it
  the picture with only the foreground removed.
- A refusal is `ReelAreaRefused`, and it is final. Today's worker would treat
  it as a rejected layer, run it again and lose its message. Slice 8 changes
  that.
- The limits are `reelAreaLimits` in `libs/scenaria/provider/reel-area.ts`, and
  the [provider notes](../../libs/scenaria/provider/README.md) list what the check
  can't tell, such as a frame painted where none was.
- The `localConceptLayers` grant is on in the local app and never in the
  packaged worker.

### Slice 5: Compare ways to split the concept

- **Status:** merged in #183
- **Merge:** on green
- **Depends on:** Slice 2a, Slice 3 and Slice 4

Compared three methods with today's Build Scene on fifteen new concepts, twice
each, with frozen criteria and a private sheet for the owner. The
[record](../scenaria/journey-verification.md#layer-split-comparison--26-december-2026)
has the counts and settings, and Decision 5 the pick.

Rules:

- `apps/scenaria/tools/trial-layers.ts` runs it. `paint`, `split` and `edit` use
  the graphics card, and `screens` only draws. A finished job never runs again.
  The app never imports the runner.
- Take pixels from the frame-removal edit only where the frame was. Elsewhere,
  keep the background from before it. The runner doesn't do this yet.
- Where the frame's cover grows past its fill, color the added pixels from the
  picture without the foreground. The runner doesn't do this yet.
- Before splitting, color each fill to match the concept beside a hidden edge.
- Don't compare the "foreground hidden" row with today's method without the
  note beside it in the record.
- The six rows are marked by eye like this. A frame kept in the background is
  counted apart and is no fault.
  - **Reels:** the [pass rule](#the-reel-area) holds at rest and mid-spin, the
    mask follows the frame's inner edge, and no painted symbol from the concept
    shows between the runtime ones.
  - **Frame behind the foreground:** with the Foreground hidden and shifted, the
    frame has no gap, rough fill or leftover piece of an object.
  - **Foreground hidden:** the scenery has no hole, leftover piece of an object,
    invented object or moved item.
  - **Reels hidden,** where the frame separated: the scenery behind it is
    complete, with no leftover rail.
  - **The three layers:** every foreground object is in the Foreground, and no
    part of the frame is.
  - **Drift:** with the Foreground moved by 1% of the picture's width and Reels
    by 0.5%, no halo or rough edge shows at actual size.

### Slice 6: Record the design change

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 5
- **Touches:** `docs/scenaria/design/README.md`

**Outcome** The [design brief](../scenaria/design/README.md) says how new
scenes are built and why, before any default changes. It records two kinds of
change, kept apart and dated: the owner's own [Decisions](#decisions), and the
updates named below, which were approved with this plan. Only a change beyond
these goes to the owner first.

The slice covers:

- Replace D15 with layers split from the concept: three methods, the mix as the
  default, a choice before the build and another split after it. Give the
  reasons from Slice 5 and Decision 5. A short note keeps what D15 was and why
  it changed. The studies stay as they are.
- Add the comparison and the owner's verdict to the
  [D10 evidence](../scenaria/design/README.md#d10--decomposition-evidence), each
  apart from the engineering results.
- Revise D9 to the three layers, D17 to say three-layer scenes keep the
  concept's own shadows, D31 to say they offer no single-layer Retry and are
  split again as a whole, D33 to add the reel mask and Spin, and D41 to say the
  methods run only in the local app and a prompted change needs a prop.
- Revise D47 as [open question 2](#open-questions-and-proposed-answers)
  proposes. D45 stays: a project builds one scene, and splitting again changes
  that scene.

**Verify** The plan and mockup checks pass, and every changed link resolves.
Each changed decision says whether it is the owner's own, with its number here,
or was approved with this plan.

### Slice 7: Workflows for the three methods

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 5
- **Touches:** `libs/scenaria/contracts/operations.ts`, `libs/scenaria/provider/**`, `apps/scenaria/worker/index.ts`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/worker/layer-provider.ts`, `apps/scenaria/tests/provider/**`, `apps/scenaria/tests/operations.test.ts`

**Outcome** Versioned workflows for every stage of the three methods, each run
as one provider operation, so that Slice 8 can save each stage before the next.
Slice 4's check accepts the narrow frames it wrongly refused. Nothing in
members' flows calls these until Slice 8.

The slice covers:

- Add three operations beside `reelArea`, each one ComfyUI prompt with its own
  deadline: removing the objects in front of the frame, removing the frame, and
  the layer-splitting model's run. The caller gives the seed.
- Take the graphs and settings from Slice 5's runner without changing one. The
  edit's wording is an input, and Slice 7a writes it.
- Let an operation return several pictures, where today's provider reads
  exactly one. Only the layer-splitting run does.
- Check for every model a stage needs, including the layer-splitting model's
  three files. Today's check gives one of four answers and no name. Keep those
  answers, and add a second question that names a workflow's missing files.
- Record the workflow ID and version with each result
  ([D69 and D70](../scenaria/design/README.md#project-guidance-and-runtime-direction)).
- Lower the check's smallest opening width from 35% of the picture to 30%. In
  Slice 5 it refused two good frames, one with an opening of 31% and one of 33
  to 34%. The other limits stay.

**The limit's test.** Everything is fixed before the first concept is painted:
the 30%, and 24 concept texts in a set order, written for this test. Sixteen
ask in their own words for a tall, narrow frame, four for a wide one, and four
are painted without the app's frame sentence, as Slice 5 did. Each is painted
once, with one recorded seed.

- Paint in order. Measure each opening by hand before the check sees it. Stop
  once there are three openings 30% to 35% wide, two concepts without a frame
  and two openings wider than 35%. List every painting, and drop none. Then run
  the check once on all of them.
- The new limit ships if every concept without a frame is refused, and every
  narrow and wide opening is accepted with a mask on the frame's inner edge by
  eye.
- An opening narrower than 30%, or refused for another reason than its width,
  such as a window in three parts, doesn't count either way. If that leaves too
  few, go on painting in the same order.
- If the 24 run out first, or the test fails, the limit stays at 35% and the
  result is recorded. Nothing is tuned and tried again. The rest of the slice
  still ships.
- Slice 4's and Slice 5's saved pictures are run again only to show that no
  earlier answer changed for the worse.

Then run every stage of all three methods with the runner on the concepts that
counted, with one seed, so Slice 7a can use the results.

**Verify** Against the test double for ComfyUI, the graphs equal the runner's
for the same inputs. A stage that times out is reported as interrupted. A reply
with several pictures is read whole, and one with a missing picture is refused.
A missing file of each model is named. One trusted run of each method on two of
Slice 5's concepts gives the runner's pictures for the same seeds. The provider
notes record the limit's test.

### Slice 7a: Assemble the layers cleanly

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 5
- **Touches:** `libs/scenaria/concept-layers/**`, `apps/scenaria/tools/trial-layers.ts`, `apps/scenaria/tests/concept-layers.test.ts`, `apps/scenaria/tests/concept-assembly.test.ts`, `apps/scenaria/tests/trial-layers.test.ts`, `docs/scenaria/journey-verification.md`

**Outcome** The steps between the stages live in one tested library, and the
faults that Slice 5 found in its own assembly are fixed there. The runner and
the build both use it. Nothing changes for members yet.

It can start on Slice 5's saved results without the graphics card. It finishes
on the concepts Slice 7 paints, so it can't merge before Slice 7 has them.

The slice covers:

- Move these from the runner into `libs/scenaria/concept-layers`: the removal
  wording, what an edit removed, which layer each object joins, the frame taken
  from the frame-removal edit and the plain strip beside the reel area. The app
  parses the concept's direction and passes the parts in, because a library
  can't import the app.
- **Fix the background.** Take pixels from the frame-removal edit only where
  the frame was. Elsewhere keep the background from before it, with each
  object's own fill.
- **Fix the frame's added pixels.** Where its cover grows past its fill, color
  them from the picture without the foreground.
- **Fix the halos and scraps.** Give the frame and the objects wider, cleaner
  outlines, so no old scenery or piece of the frame is left behind. Color each
  fill to match the concept beside a hidden edge before `splitLayers` runs.
- **Notice a frame that left with the objects.** On one of Slice 5's concepts,
  removing the objects also removed the frame, with both seeds. The library
  reports it when what the edit changed runs along the top, left and right of
  the middle of the picture. The share of each side is set on Slice 5's saved
  edits, where it must catch both of those runs and no other, and then holds on
  Slice 7's concepts. An object over one or two rails, however large, must not
  set it off. If no share does this, leave the rule out. The reel area check
  already refuses such a picture.
- Make the runner call the library, so there is one copy.

**The matched check.** Assemble Slice 5's results and Slice 7's new concepts
with the old and the new steps, with the same method and seed. Each screen
keeps the reel mask its run found, so neither a limit nor a changed background
can refuse one here. Slice 8's trusted run tests the two together. Shuffle the
screens, and have two markers, not told which is which, mark all of
them again on [Slice 5's six rows](#slice-5-compare-ways-to-split-the-concept).
Look at each whole screen first, then with layers hidden and moved. A fault that
either marker sees counts. The change passes if:

- no screen gains a fault in the reels, the frame or the foreground-hidden
  rows. A mark counts as noise only where the marked pixels didn't change.
- the screens have fewer halos and fewer leftover frame pieces in all.
- no frame that separated before now stays in the background, and no run that
  had a screen is now taken for a lost frame.
- at rest, `splitLayers` reports no fault on any screen.

If one fix fails, leave it out, and record why. The owner's own notes come
first: the reel cut, a whole frame, and no gaps where leaves covered it.

**Verify** Tests cover each step on small pictures, including each fixed fault,
a frame removed with the objects, and large objects over two rails that leave
the frame standing. The runner's drawing is unchanged where no fix applies. The
matched check and its counts are recorded beside Slice 5's.

### Slice 7b: Fit the grid to the frame

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 2a and Slice 5
- **Risk:** data
- **Touches:** `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/tools/trial-layers.ts`, `apps/scenaria/tests/**`

**Outcome** When a scene's grid doesn't fit its reel mask, the editor says so and
offers **Fit grid**. No member has such a scene until Slice 8.

The slice covers:

- The editor runs `checkReels` on the open scene, at rest and mid-spin, when the
  scene opens and when its grid or mask changes. It needs only the grid and the
  mask picture that the editor already loads, and takes a fraction of a second.
  The warning is never stored, so it goes when the grid fits and comes back with
  Undo.
- Move the runner's fitted placement into `libs/scenaria/scene`, and make the
  runner import it. It keeps the columns and rows.
- **Fit grid** applies the fitted placement only if `checkReels` accepts it.
  Otherwise the editor says that no placement was found and changes nothing.
- It is one new scene edit that carries the new placement. Undo, Redo and
  History handle it like any other edit, so History can restore across a
  changed grid.
- A layout or full lock on Runtime reels, or on a group that holds it, asks for
  the same confirmation as moving it.

`Risk` is data because saved scenes and their history hold a new kind of edit.
Slices 7a and 7b both edit the runner, so merge them one at a time. Expect about
350 changed lines.

**Verify** On a synthetic scene whose grid misses the mask, the warning shows,
Fit grid clears it, and Undo, Redo, History and reopening each give the right
grid and warning. A mask that no placement fits changes nothing. Each lock asks
first. A scene without a mask never shows the warning. Backup and restore
verify the edit.

### Slice 8: Build scenes from the concept

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 1, Slice 2, Slice 2a, Slice 3, Slice 4, Slice 6, Slice 7, Slice 7a and Slice 7b
- **Risk:** data
- **Touches:** `apps/scenaria/worker/**`, `libs/scenaria/splits/**`, `libs/scenaria/queue/**`, `libs/scenaria/artwork/**`, `libs/scenaria/concepts/**`, `libs/scenaria/contracts/concepts.ts`, `libs/scenaria/contracts/jobs.ts`, `libs/scenaria/jobs/**`, `libs/scenaria/refinements/**`, `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `apps/scenaria/api/**`, `apps/scenaria/studio/home/**`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/tours/**`, `apps/scenaria/hosted/links.ts`, `apps/scenaria/hosted/recovery.ts`, `apps/scenaria/tests/**`, `docs/scenaria/journey-verification.md`

**Outcome** In the local app, Build Scene splits the chosen concept into
background, reels and foreground with the method the artist picked.

**Changes for members** In the local app:

- The plan lists Background, Reels and Foreground, with no subject regions to
  draw, props to name or groups to make.
- The confirmation asks **How to split the picture**, with Combined already
  chosen. A method whose models are missing says so and can't be chosen.
- The build shows its stages, in proposed words "Splitting the picture",
  "Taking off the objects", "Finding the reel area" and "Taking off the frame",
  then the layers as previews, and opens a scene that keeps the concept's look.
  The symbols are cut only by the frame's inner edge, and hiding the Foreground
  shows the frame and scenery.
- A concept with no reel area stops the build with a plain message. A frame
  that can't be separated stays in the background, and Chat says so.
- Where the grid doesn't fit the frame's opening, the editor says so and offers
  **Fit grid**, from Slice 7b.
- The rail and glow flags are gone, and a three-layer scene offers no
  single-layer Retry.

The hosted app keeps today's Build Scene. Its confirmation says why, in proposed
words: "This build paints each layer again from words. Splitting the concept
itself works only in the local app for now, because the hosted app isn't
licensed for one of its image models yet." On every app, the tours Redesign a
prop, Draw a shape change and Fix a cutout say on their opening card: "This
works on scenes with separate props. Scenes split from a concept don't have
them."

The slice covers:

- **The method.** Carry it from the confirmation into the frozen approval and
  the job, as [proposed](#which-method-a-scene-uses), and check its models as
  [proposed](#when-a-model-is-missing). Hosted recovery accepts approvals with
  and without a method.
- **The plan.** Propose the three layers in
  [the concept worker](../../apps/scenaria/worker/concepts.ts) and show them in
  concept review. Keep today's estimate of the grid placement.
- **The stages.** Run each stage from Slice 7 as a saved build step, with
  Slice 7a's steps between them, and assemble with Slice 3. Keep today's limits
  of two retries for a step and six for a job, each with a new seed. An
  interrupted stage that resumes keeps its seed.
- **A lost frame**, where Slice 7a's rule reports one, is a rejected stage.
  Another seed barely changes a Kontext edit, so the retries may not help. The
  build then stops and suggests another method.
- **Reasons in plain words.** Today the queue passes on only a fixed reason, so
  let a stopped step carry a message to Chat. `ReelAreaRefused` stops the build
  at once with its own, and a missing model is named. Before the first stage,
  check the models of every stage, where today's worker checks one workflow.
- **The saved split.** Save each split in one form, in `libs/scenaria/splits`,
  that Slices 8a, 9 and 9a read: the method, the concept, the layers' pictures,
  and exactly what `splitLayers` was given. That includes the Frame's coverage
  before the reel mask cuts it, and the fill behind the symbols even without a
  Panel. The build's job result holds it, so Slice 8a can list it.
- **What the scene stores.** Each layer's picture is the concept's full size,
  and its artwork record names the saved split. The scene holds only the
  pictures of the split it shows, one for each layer.
- **No mixing.** On these scenes the server refuses to change one layer's
  artwork by itself, whether from the variant menu, a retry or a refinement.
- **The grid.** Never move the artist's placement. Slice 7b warns about a misfit,
  so the build stores no flag for it.
- **The frame.** When it stays in the background, flag it and still open a
  scene that plays.
- **Today's behaviors.** Classify every one in Slice 1's record as kept, changed
  or dropped, and cite this plan for each drop.
- Update [the build notes](../../apps/scenaria/worker/build.md).

**Before it starts**, the coordinator asks the owner about the
[behaviors the plan doesn't name](../scenaria/journey-verification.md#behaviors-the-plan-doesnt-name).
Other work in the slice can start meanwhile. The proposed answer is to keep
each one, except these on three-layer scenes in the local app:

- Concept review asks the artist to check only the grid's position.
- The checks that the grid sits inside the frame's region, and leaves room for
  rails, go. The plan has no frame region.
- Move up and Move down in concept review go, with the groups.
- The warning about a prop that overlaps the opening goes.
- The confirmation, and Chat's messages when a build is ready or stopped, are
  rewritten for the new build. Chat names a missing model.
- A concept with no reel area stops the build at the first refusal.
- The **Artwork variant** menu isn't offered, because it would mix the layers of
  two splits.
- The warning about the grid clears itself once the grid fits. Every other flag
  stays after a repair, as today.
- The tight-crop flag, Extract again, Compare both, Try Structure Control and Use
  latest workflow stay on scenes with props, and so do the messages about a
  failed retry. The Local fill flag does too, until Slice 9a.

`Risk` is data because Build Scene writes new kinds of scene documents,
approvals and artwork records. Expect about 1,300 changed lines. It can't be
split further without concept review offering a plan that no build can make.

**Verify** With the deterministic provider, each method turns a concept into a
three-layer scene. A concept with no reel area stops with its message and no
retry. A frame that stays in the background still gives a scene that plays.
With each model missing in turn, the choice shows what
[is proposed](#when-a-model-is-missing), a request for a missing or unavailable
method is refused, and a model lost during a build stops the job with its
finished stages saved. A build interrupted between stages resumes without
running a finished stage again. Running `splitLayers` on a saved split gives
its pictures again, with and without a Frame and a Panel. A request to change
one layer's artwork is refused. An approval made before the slice still builds
with today's method, and backup and restore verify both kinds. The hosted app
offers no methods and refuses a request for one. Each behavior in Slice 1's
record matches its classification.

A trusted run in the local app builds at least three new concepts with Combined
and one with each other method, using only Scenaria's own screens
([D48](../scenaria/design/README.md#first-milestone)). At least one has objects
over its rails. It reports the difference at rest, the pass rule at rest and
mid-spin, whether the mask follows the frame's inner edge by eye, and any gap,
rough fill or leftover piece with the Foreground hidden and shifted. When the
slice is live, the owner gets short steps to build a scene, compare it with the
concept, spin the reels, hide the Foreground and drift each layer.

### Slice 8a: Split the picture again

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 8
- **Risk:** data
- **Touches:** `libs/scenaria/contracts/jobs.ts`, `libs/scenaria/splits/**`, `libs/scenaria/jobs/**`, `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `libs/scenaria/concepts/**`, `apps/scenaria/worker/**`, `apps/scenaria/api/**`, `apps/scenaria/hosted/links.ts`, `apps/scenaria/hosted/recovery.ts`, `apps/scenaria/studio/live/**`, `apps/scenaria/studio/scene/**`, `apps/scenaria/tests/**`, `docs/scenaria/journey-verification.md`

**Outcome** After a scene is built, the artist can split the same concept again
with any of the three methods, compare the new layers with the current ones, and
keep either. This is the second half of Decision 7.

**Changes for members** In the local app, a three-layer scene has **Split again**
beside **Compare concept**. It asks **How to split the picture**, names the
method in use, and allows the same one again. Work on the scene can go on while
it runs, with the stages in Chat. When it finishes:

- **Compare splits** shows the current scene and the new one side by side, both
  with the artist's own positions. Both can be spun, and any layer can be
  hidden in both. That only changes the view, never the scene.
- **Apply** swaps every layer and the reel mask in one step. Undo and Redo take
  it back and forth in one step.
- Every finished split stays listed with its method and time, including the
  first. The artist can compare and bring back any of them, also after
  reopening the project. That brings back the split's own layers, without later
  repairs. History can restore a version from before a swap.

The slice covers:

- **The job.** A new kind of job that freezes the scene's approved concept and
  the chosen method, and runs Slice 8's stages with the same model checks and
  retry limits. It gets new seeds, and the choice says that the same method may
  give much the same result. A project runs one at a time. Pause, Resume and
  Cancel work as in a build. A refused or failed split leaves the scene as it
  was, and Chat says why.
- **The candidate.** The result is one candidate for the whole scene: all its
  layers and the reel mask. The existing candidates hold one layer, and their
  table can't hold more, so the job's saved result holds it. Slices 9 and 9a
  reuse it.
- **The swap.** One new scene edit carries everything it changes: every layer's
  picture, the reel mask, and any Frame or Panel it adds or takes away, with its
  settings. So the browser can still apply, undo and redo it without asking the
  server, and a backup check can replay it. The server accepts it only if all
  its pictures and the mask are those of one saved split of this project.
- **History.** Restoring a version that shows another split starts with this
  edit, then makes the other changes as today.
- **What stays.** Names, positions, sizes, pivots, order, hidden layers, locks
  and the grid placement. If the grid doesn't fit the new mask, Slice 7b's
  warning shows.
- **When the splits have different layers.** A Frame or Panel that only the new
  split has appears directly in front of or behind the reels, visible and
  unlocked. One that it lacks leaves the scene. When it comes back, it has its
  last name, position, size, pivot, order, visibility and lock. Undo has them in
  the edit, and the list takes them from the last saved version of the scene
  that showed it. The scene document needs no new field.
- **Locked layers.** Apply asks for the same confirmation as today if any layer
  or group has an artwork or full lock, or if a Frame or Panel that would leave
  has any lock.
- **If the scene changed.** Apply works only on the version that was compared.
  If it changed since, the comparison refreshes and the artist applies again.
- **Where it isn't offered.** Scenes built with today's method don't offer it,
  because their approval describes other layers, and the editor says that a new
  project can use the new build. The hosted app doesn't offer it, and refuses
  such a request.
- **Backup and restore.** They verify the new job, its result and scenes that
  use it.

No database migration is planned. The current schema stores jobs, results, scene
documents, scene changes and Chat entries as JSON, without a list of allowed
kinds. If the build finds that a migration is needed after all, it stops and
asks the owner for a maintenance window (Decision 10).

Expect about 1,100 changed lines with tests. If it grows, the swap with Undo,
History and recovery can merge first as a part of the slice, and the job, the
button and the comparison follow.

**Verify** With the deterministic provider, a scene split with Combined is
split again with each method, and with Combined. After Apply, every layer and
the mask come from one split, and the difference at rest stays within Slice 3's
limit. Moved, resized, hidden and locked layers keep those settings through
Apply, Undo, Redo, bringing back the first split and reopening, including when
the Frame or Panel comes and goes. An edit made while the job runs is kept.
History restores a version from each side of a swap. A refused, cancelled,
interrupted and failed split each leave the scene unchanged. Apply on a scene
that changed since the comparison is refused. A request that mixes two splits,
or uses another project's, is refused, also through Undo. Backup and restore
verify a project with several splits. A trusted run in the local app splits one
real scene with all three methods, and the owner gets short steps to try it
once it is live.

### Slice 8b: Keep copies and leftovers out of the layers

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 8
- **Risk:** data
- **Touches:** `libs/scenaria/concept-layers/**`, `libs/scenaria/splits/**`, `apps/scenaria/worker/split-build.ts`, `apps/scenaria/worker/directions.ts`, `apps/scenaria/worker/build.md`, `apps/scenaria/tools/trial-layers.ts`, `apps/scenaria/tests/**`, `docs/scenaria/journey-verification.md`, `docs/scenaria/design/README.md`

**Outcome** A Combined build puts the objects the artist named in the
Foreground, and no layer holds a scrap that belongs to another.

On 26 December 2026 the owner built a scene with Slice 8 and liked its reel mask
and Background. But the Foreground held two strips of the frame's rail and half
of one object, the second object stayed in the Background, and the Frame carried
a piece of the floor. The owner approved this slice that day. The saved
pictures show the causes:

- The layer-splitting model sometimes returns a **copy**: a piece of the picture
  as a layer, while the same thing still stands in the picture behind it. In 42
  splits from Slices 5 and 7, 5 had one. Taking a copy away leaves at least 90%
  of its place unchanged. For a real piece it was at most 66%.
- It often leaves a named object in the background. Combined has no stage that
  takes it off, although it has one for a frame that was left behind.
- The app reads "On the left, a red fox." but not "On the left, a red fox stands
  in front of the frame." The removal then asks for "everything that stands in
  front of the frame", which removed nothing.
- Removing the frame also removes the shadow it casts, and the app takes
  everything that changed for the frame.

**Changes for members** In the local app, Combined takes off a named object that
the split left behind, for about 30 more seconds each. It says so in proposed
words: "Splits the whole picture at once, then takes off what was left behind."
Every method understands objects described in a full sentence.

The slice covers:

- **Copies.** Leave a Foreground piece out when the picture without the
  foreground still shows the same there. Judge each connected piece by itself,
  by the share of it that taking it away leaves unchanged, with Slice 7a's
  comparison of two pictures. Set the limit on Slice 5's splits alone. Then it
  must hold on Slice 7's splits, the owner's scene and the trusted run.
- **Objects left behind.** After the split, when a side has a named object and
  no real Foreground piece, Combined runs Step by step's removal for that
  object, under the same stage name. What it removes joins the Foreground, which
  keeps the soft edges of the pieces it already has. A Frame that the split
  separated stays. Inside its cover, the frame behind the object comes from the
  removal, and outside it the scenery does. A gap that the split left in the
  Frame's cover behind that object can stay, for Slice 9a. A removal that
  changes nothing leaves the state as it was. One pass stays one split. Without
  a name for a side, nothing is removed there.
- **Object names.** Read an object from a full sentence that starts with its
  side and says that it stands, sits, rests or lies there. A sentence about
  something that moves, or that is behind the frame or in the distance, stays in
  the setting. A sentence that names an object today still names the same one,
  without a verb such as "sits". This also gives the hosted app's build the
  object's name, instead of leaving the sentence in its scenery.
- **The frame's shadow.** Build this last, and only if it proves safe. Under a
  shadow the surface keeps its texture and only gets darker. Such an area
  outside the rails then stays in the Background, as the concept shows it. A
  frame that separates without this part must separate with it. If the check
  below finds a frame that loses a piece, leave this part out and record why.
- **Running builds.** The stages of a Combined build now depend on what its
  split found, and there can be five. Save the planned stages and their words
  with the build, and go on from the stages it finished, not from words that are
  read again. New Combined builds also freeze and check the object removal's
  workflow. A build that Slice 8 began finishes as Slice 8 would have, without
  the new removals. No build skips a stage, repeats a finished one or fails
  because of the update. What Slice 8a calls to start a split, and the saved
  split that Slices 9 and 9a read, keep their form.
- Update the design record's words on Combined, in D15.
- A scene can have an empty Foreground when nothing stands in front. It opens
  and works as other scenes do.

It doesn't split again by itself. In Slice 5's saved splits, another seed found
the missing frame in 4 of 20 cases, for about 90 seconds each. Slice 8a's
**Split again** does it when the artist wants it.

**The check.** Assemble the saved splits of Slices 5 and 7 and the owner's scene
with the old and the new steps, with the same method and seed. Run the new
object removals on the graphics card. A removal changes the picture that the
later stages get, so run its reel area again, and its frame removal where the
split has no Frame. The runner saves these under Combined's own names. Then
compare each changed screen side by side: whole, mid-spin, with the Foreground
hidden and moved, with the reels hidden, in drift, and the Foreground and the
Frame alone. A piece that the Frame lost to the Background shows only in the
last three. The change passes if:

- no screen has a new or larger fault in any of these views;
- no copy is left in a Foreground, and no real piece is dropped, however dark or
  thin;
- more named objects are in the Foreground than before;
- the reel mask still passes its rule at rest and mid-spin wherever it was found
  again, and no screen is lost;
- at rest, `splitLayers` reports no fault on any screen.

If one part fails, leave it out, and record why.

Expect about 800 changed lines. It can merge before or after Slice 8a.

**Verify** Tests on small pictures cover a copy beside a real piece, a faint real
piece, an object left on either side and on both, with and without a separated
frame, and a removal that changes nothing. If the shadow part stays, they also
cover a shadow, and a dark rail over a similar surface that stays in the Frame.
Sentence tests cover both forms on each side, no object that is found today is
lost, and sentences about scenery and about things that move stay in the
setting. With the deterministic provider, Combined runs with no, one and two
extra removals, with and without a frame removal, and resumes after each stage.
Checkpoints that Slice 8 saved resume at every stage with all three methods,
also Step by step with a sentence that now names two objects. A scene with an
empty Foreground builds, opens and reopens. One pass still runs one split, and
Combined says when the object removal's model is missing. A trusted run in the
app builds the owner's scene and two others with Combined, and the owner gets
the pictures. The counts are recorded beside Slice 7a's.

### Slice 9: Refine a concept layer's edge

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 8a
- **Risk:** data
- **Touches:** `libs/scenaria/refinements/**`, `libs/scenaria/splits/**`, `libs/scenaria/contracts/jobs.ts`, `apps/scenaria/worker/refinements.ts`, `apps/scenaria/api/refinements.ts`, `apps/scenaria/api/README.md`, `apps/scenaria/hosted/links.ts`, `apps/scenaria/hosted/recovery.ts`, `apps/scenaria/hosted/refinements.ts`, `apps/scenaria/studio/live/**`, `apps/scenaria/studio/tours/**`, `apps/scenaria/tests/**`

**Outcome** On a three-layer scene, Refine with Keep and Remove corrects the
edge of the Foreground, the Frame or the reel mask against the concept. The
result is one candidate for the whole scene, compared before the artist
applies it.

**Changes for members** **Refine** appears on Foreground, Frame and Runtime
reels in three-layer scenes. It is the repair for leaves stuck to a frame and
for a reel mask that is off. The tour Fix a cutout drops the opening line that
Slice 8 added.

The slice covers:

- The artist marks Keep and Remove on the concept, as on a prop today
  ([D16 and D49](../scenaria/design/README.md#creative-workflow)).
- A changed edge runs Slice 3's function again on the stored coverage and
  fills, so the layers behind take the concept's pixels wherever they now show.
  One edit can change several layers, so the candidate, its comparison, Apply
  and Undo are Slice 8a's, for the whole scene.
- A repair is saved in the same form as a split and names the split it
  corrects. It is swapped in like one but isn't listed as one, and can be
  applied only while the scene uses that split. Restore Original goes back to
  the split's own layers.
- A changed reel mask is checked against the [pass rule](#the-reel-area)
  before it can be applied.
- Hosted recovery verifies the new kind of candidate.
- The prop tools stay as they are for props.

Expect about 800 changed lines.

**Verify** On the synthetic scene, Remove marks shrink the Foreground and the
difference at rest stays within 1 level, because the layers behind show the
concept's pixels where the Foreground was. Keep marks restore the edge. A
corrected reel mask passes the pass rule at rest and mid-spin. Compare, Apply,
Undo and Restore Original change every affected layer together, and reopening
keeps both versions. After another split is applied, the repair can't be
applied until its own split is back. Backup and restore verify a scene with
such a candidate.

### Slice 9a: Fill a concept layer's hidden areas

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 8a
- **Risk:** data
- **Touches:** `libs/scenaria/refinements/**`, `libs/scenaria/splits/**`, `libs/scenaria/contracts/jobs.ts`, `libs/scenaria/provider/**`, `apps/scenaria/worker/refinements.ts`, `apps/scenaria/api/refinements.ts`, `apps/scenaria/hosted/links.ts`, `apps/scenaria/hosted/recovery.ts`, `apps/scenaria/hosted/refinements.ts`, `apps/scenaria/studio/live/**`, `apps/scenaria/tests/**`

**Outcome** On a three-layer scene, Local fill repaints a marked part of a
hidden area of the Background, the Panel or the Frame, and never a pixel the
concept shows. It is the repair for a frame with gaps where the foreground
covered it, as on the fjord and the shrine.

**Changes for members** **Local fill** appears on Background, Panel and Frame
in three-layer scenes, for areas the artist marks.

The slice covers:

- The artist marks the area to fill. Today's Local fill works only as a retry
  of a background built from rectangles, so this is a new kind of request on
  the same fill workflow.
- Only hidden pixels change, and Slice 3's function runs again on the stored
  fills, so the scene at rest is unchanged.
- The candidate, its comparison, Apply, Undo and recovery work as Slice 9's do,
  and it is saved as one and belongs to the split it was made on.

Slices 9 and 9a share refinement files, so build and merge them one at a time,
in either order. Expect about 700 changed lines.

**Verify** On the synthetic scene, a fill of a frame gap changes only hidden
pixels, and the difference at rest doesn't change. With the Foreground hidden,
the filled gap shows no hole or leftover piece. Compare, Apply, Undo and
reopening work, and backup and restore verify the candidate.

### Slice 10: Retire painting layers from words

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 8
- **Gates:** the hosted app no longer builds scenes with today's method, which
  needs the license review in Decision 8
- **Risk:** data
- **Touches:** `apps/scenaria/worker/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/hosted/recovery.ts`, `apps/scenaria/hosted/refinements.ts`, `libs/scenaria/provider/**`, `libs/scenaria/assessment/**`, `libs/scenaria/refinements/**`, `libs/scenaria/concepts/**`, `apps/scenaria/tools/trial-requests.ts`, `apps/scenaria/tools/trial-props.ts`, `apps/scenaria/tools/trial-layers.ts`, `apps/scenaria/tests/**`

**Outcome** Code that only painting layers from words used is removed. Saved
scenes, their artwork and their history stay, and backups still verify.

**Changes for members** On scenes built with today's method, retrying the
background, the frame or a prop's painting, Regenerate frame and Regenerate
entire background say the method is no longer available, as any retired
workflow does
([D70](../scenaria/design/README.md#project-guidance-and-runtime-direction)).
Those scenes still open and edit, and their props keep the prompted and drawn
changes. A plan approved for today's method and never built must be approved
again.

The slice covers:

- Remove the graphs of the background and layer painting workflows that only
  Build Scene uses, and the word splits that only feed them. Remove
  painted-frame fitting, rail restoring, their flags, and the prop repairs that
  only painted props use.
- Keep each removed workflow's ID and version known as retired. Backup and
  restore verify historical jobs against it, and a retry of it gets D70's plain
  message. Today, both fail on a workflow the provider doesn't know.
- Remove the trial runners and scoring code that measure painted frames and
  props, and Slice 5's baseline. Git history keeps them.
- Keep anything another tool still imports, such as the direction parser, which
  all three methods use. Trace each removal by its imports.

Most changed lines are deletions.

**Verify** Every suite passes. A scene built with today's method opens, edits
and shows the plain message on a retired retry. Backup and restore verify a
database whose history holds jobs of every retired workflow. The tour sample is
unchanged.

## Later work

- **The new build in the hosted app.** After a license review allows Kontext
  there (Decision 8). It also needs the layer-splitting model on the computer
  that runs the hosted app's ComfyUI, or a build that offers only Step by step.
- **Portrait.** A later plan. In the exploration, one more staged-removal edit
  repainted the background tall and a fixed rule refitted the reels and
  foreground. 7 of 8 looked right, though the rule placed them roughly.
- **Separate props from the foreground.** A later plan can cut the concept's
  foreground objects again and bring back moving, hiding and redesigning a
  single prop (Decision 2).
- **A prompted change to the whole foreground or background.** Not planned.

## Considered and set aside

- **Building up**, by painting the scenery, then adding the frame, then the
  objects. It never reached the concept's look, and adding objects disturbed
  the frame in 5 of 9 edits.
- **Painting the concept so it separates more easily.** The look held in 5 of
  6, but the splits were no cleaner.
- **Using the concept unchanged as the background.** It matches at rest, but
  nothing can move or be hidden.
- **A second pass of the layer-splitting model, or asking it for four layers.**
  Neither freed the frame.
- **Checking the reel area on the concept itself, while generating it.** A
  foreground over the frame could block or clip the area, and concept
  generation would become a job of two steps.
- **Mixing layers from two splits.** The layers of a split are made to agree at
  rest, and layers from two would show gaps or doubled edges.
- **Running all three methods and choosing afterwards.** It would take about
  three times as long for every scene. Splitting again does it when wanted.
- **Fitting the grid automatically.** The build would overrule a placement the
  artist corrected. Fit grid offers it instead.

## Risks

- **No method is clean.** Every screen in Slice 5 had at least one fault, and
  the default had the most marked faults of the three. Slice 7a fixes the known
  causes, Slice 8a offers another method, and Slices 9 and 9a repair one scene
  by hand.
- **The evidence is still narrow.** All the concepts come from one recipe.
  Slices 7 and 8 add new ones, at most 24 in Slice 7.
- **The reel mask can be off.** The owner noted it on four of the eight early
  scenes. The pass rule checks how the symbols are cut, not whether the mask
  matches the frame, so Slices 7 and 8 also judge it by eye. Slice 9 corrects
  it.
- **Some good frames are refused.** The check accepts one wide opening near the
  center. A frame in three parts was refused in Slice 5 and still will be, and
  no other method avoids it, because all three use the same check.
- **The frame can be incomplete behind the foreground,** as on the fjord and
  the shrine. Slice 8's trusted run looks for it, and Slice 9a repairs it.
- **Trying again may repeat a fault,** because Kontext's seeds barely differ, and
  another seed of the layer-splitting model rarely frees a frame it left behind.
  Another method is the better second try.
- **The layer-splitting model doesn't fit in 12 GB** of graphics memory. A split
  took 93 to 104 s in Slice 5 and may swap with the FLUX models on a busy
  machine. Each stage is saved, so a stall loses one.
- **Slices 8 and 8a are large and change stored data.** Slice 7b takes one part
  out of Slice 8, and Slice 8a names a part that can merge first. Both are tested
  with backup and restore before merging.
