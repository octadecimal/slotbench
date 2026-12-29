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
   plan. [A whole game from one concept](scenaria-whole-game.md) now follows
   this decision with separate pieces for new games. Scenes with three layers
   stay as they are.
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
8. **The hosted app keeps today's Build Scene until switched on** (26 Dec
   2026, "Keep today's method"). www.scenaria.app says why, until a license
   review allows Kontext there. Slice 10 keeps waiting. On 27 Dec 2026 the
   owner called the look of a scene that the hosted app built "absolutely not
   acceptable".
   [Slice 1 of a whole game from one concept](scenaria-whole-game.md#slice-1-keep-the-concept-on-the-live-site)
   adds separate hosted API and worker opt-in settings (default off) so the
   live site can switch to splitting after owner approval. This decision holds
   until the owner agrees to that switch.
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

Kontext is outside the hosted app by default. Like Structure Control and the
redrawn outline, it shares the FLUX.1 dev non-commercial license family, and
hosted use needs a separate license review or personal-testing approval
([D41](../scenaria/design/README.md#first-milestone), D55). All three methods
find their reel area with Kontext, so they run in the local app and only in
hosted dev when its separate split settings (`SCENARIA_DEV_SPLIT_CONCEPTS` and
`SCENARIA_SPLIT_CONCEPTS`, both off by default) are enabled (Decision 8).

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

- **Status:** merged in #691
- **Merge:** on green
- **Depends on:** Slice 5

The [design brief](../scenaria/design/README.md) now says that new scenes are split from the approved concept, with Combined as the default method and two others to choose from. It records why, and that the local app switched with Slice 8.

Rules:

- D15 is the decision for how new scenes are built. Plate-first production still describes the hosted app and saved scenes with props.
- The brief calls the two kinds of scene **three-layer scenes** and **scenes with props**. A decision that holds for only one kind says so.

### Slice 7: Workflows for the three methods

- **Status:** merged in #693
- **Merge:** on green
- **Depends on:** Slice 5

Adds versioned provider operations for two whole-picture removals and a four-image layered split. The dependency check reports missing model filenames, and the reel opening check uses 35% after the 30% candidate failed the frozen visual test.

Rules:

- Freeze each stage’s workflow ID, version, seed and inputs. Save the result before starting the next stage.
- Require the local concept-layer grant and check the stage’s dependencies before submitting it.
- Preserve all four outputs of `qwen-image-layered/v1` in order. The composite is followed by the three layers back to front.

Independent review: one review, 4 findings, 4 accepted.

### Slice 7a: Assemble the layers cleanly

- **Status:** merged in #692
- **Merge:** on green
- **Depends on:** Slice 5

The steps between the stages live in `libs/scenaria/concept-layers/assembly.ts`, and the trial runner uses them. Assembly keeps each object's own fill in the background, colors the frame's added strip from behind the foreground, and follows faint connected edges when it cuts objects and the frame. The lost-frame rule was left out because it also reported frames that still stood. The reel area check refuses such a picture.

The blind matched check failed as written: 42 unmatched marks on 19 of 80 screens, and halos stayed at 55 screens. Side by side, each old picture showed the same fault or a larger one. The owner chose to keep the fixes on 26 December 2026. With the reels hidden, pieces of the frame or a frame-shaped fill can still show.

Rules:

- Parse art direction in the app and pass the parts to the assembly library.
- Use the edit's fill only where the connected frame was removed. Keep earlier fills elsewhere.
- Follow faint edges only where they connect to the outline, with a threshold that scales with the edit's noise.
- Color added frame coverage from the picture without the foreground. The shared compositor cuts the frame with the reel mask.
- Use the reel area check to refuse an unusable frame.

Independent review: one review and a recheck, 7 findings, 7 accepted.

### Slice 7b: Fit the grid to the frame

- **Status:** merged in #695
- **Merge:** on green
- **Depends on:** Slice 2a and Slice 5
- **Risk:** data

The scene editor warns when the symbol grid does not fit the frame’s opening. Fit grid offers the same placement used by the split comparison, and the adjustment is available in Undo, Redo and History. The new build exposes it to members in Slice 8.

Rules:

- Reuse the fitter in `libs/scenaria/scene/fit-grid.ts`. It preserves the grid’s rows, columns, symbols and mask.
- Derive the warning from the loaded mask and current grid. Check at rest and half-spin in a Web Worker, and apply only a placement that passes.
- Save the opening through `SetGridOpening` on Runtime reels. It must have at least one pixel per column and row. Layout and full locks on the reels or an enclosing group prompt for confirmation.

Independent review: two reviews, 5 findings, 4 accepted, 1 rejected.

The rejected finding concerned the approval’s opening in Local fill. Current builds produce no scene with both a reel mask and a painted background. Slice 8 refuses single-layer retries on scenes with a reel mask.

### Slice 8: Build scenes from the concept

- **Status:** merged in #712
- **Merge:** on green
- **Depends on:** Slice 1, Slice 2, Slice 2a, Slice 3, Slice 4, Slice 6, Slice 7, Slice 7a and Slice 7b
- **Risk:** data

Build Scene in the local app now builds a three-layer scene from the concept. Each model step is saved, so an interrupted build continues where it stopped, and the finished scene keeps everything needed to split it again. While it works, the artist can look at the picture without the objects and at the reel area.

Rules:

- A scene is split when `scene.grid.maskId` is set. Its layers come from one split, so the server refuses to retry a single layer or swap its artwork.
- The splitting stages are in the library. The worker and `apps/scenaria/tools/trial-layers.ts` share them. Add a stage there, not in either caller.
- The inputs of a finished split are in the background's artwork record, under `settings.split`. Slices 8a, 9 and 9a read them there. A `SavedSplit` has its time in `createdAt`.
- `ReelAreaRefused` is final: no retry, and its message reaches the artist unchanged. A lost or damaged saved picture also stops the build without a retry.
- A confirmation is answered only for the way to split that it names. Another one than the approval's gets 409, and Edit plan is the way to change it.
- A split build needs the worker's `splitConcepts` grant (decoupled from `localMaterialRouting` in `scenaria-whole-game/1`) and the API's `checkModels` or `splitConcepts`. The API then reports `splitMethods: true` for the session. Without them, the app keeps today's method.
- The local material trial (`apps/scenaria/tools/trial-redesign.mjs` with a trial option) keeps separate props, because it tests redesigning them.
- [What a split scene keeps](../scenaria/journey-verification.md#what-a-split-scene-keeps) classifies every behavior in Slice 1's record. Later slices update it.

Independent review: two reviews and a recheck, 12 findings, 10 accepted, 2 rejected.

### Slice 8a: Split the picture again

- **Status:** merged in #720
- **Merge:** on green
- **Depends on:** Slice 8
- **Risk:** data

A `splitAgain` job runs Slice 8's stages on the scene's approved concept and saves one result with every layer and the mask. A new scene edit, `SwapSplit`, shows a finished split, so the browser can apply, undo and redo it, and backup can replay it.

Rules:

- A job's `{ kind: 'split', split }` result is one candidate for the whole scene. Publishing it never changes the scene. Slices 9 and 9a can use the same result.
- Only `SwapSplit` changes the layers and the mask of a split scene. The server accepts it only if they are exactly those of one saved split of the project, also through Undo and in recovery.
- `savedSplits` in `libs/scenaria/jobs` lists every finished split, the first build's included. A result that should be offered under Compare splits has to be in it.
- Build the edit with `swapTo` in `libs/scenaria/scene/swap.ts`. It brings a Frame or Panel back as the scene last showed it. Often a split has a Frame and no Panel, so don't assume both.
- Undo compares edits through `undoGuard`. An edit with fields that don't identify it needs a case there.
- A flag belongs to the split that raised it, and shows only while the scene shows that split.
- A dialog opened from the toolbar goes in `SceneEditor`'s `dialog`. On a narrow screen the Tools menu hides what is inside the toolbar.

Independent review: two reviews and a recheck, 10 findings, 10 accepted.

### Slice 8b: Keep copies and leftovers out of the layers

- **Status:** merged in #725
- **Merge:** on green
- **Depends on:** Slice 8
- **Risk:** data

Combined puts the objects the artist named in the Foreground, and leaves out pieces that the background or frame still shows. The planned stages are saved with the build, so one that began before this change ends as it would have. Split again gets the same fixes.

Rules:

- `SplitProgress.planned` holds the stages still to do, with their words. A checkpoint without it began before this change. It keeps the old reading, takes nothing extra off and keeps its copies.
- `planStages` plans every stage a method can need. `stagesLeft` drops the ones the split made needless.
- A removal in Combined gets the concept itself, because the split can hold part of the object already.
- A removal takes only what changed on the object's own side, and only the part that looks different goes to the Foreground. The strip around it fills the layers behind, so it can't cover a symbol. A large hole over the opening stays open for the same reason. The size an object needs doesn't depend on what else the edit changed. An outer edge of the frame that the object covered joins the Frame.
- A Foreground piece is a copy only if its place looks the same and its own color does too, so thin and faint pieces stay. Differences are added without their signs too, so a wire that is half lighter and half darker isn't taken for a copy. A see-through part is judged by itself.
- Once the reel area is known, solid Foreground pieces wholly inside it go to the background, where they can't cut the symbols. Builds begun before keep them there. A piece that fills a named side or came from a removal, even in part, never does. A named object that stands in front of the opening in the concept is meant to cover part of a symbol there, as the owner decided on 26 December 2026.
- `SplitProgress` refuses a planned stage without a workflow. The saved reel area names the picture it was asked with.
- After a removal, the reel area is asked of the clean picture first. A refusal is followed by one more try with the picture from before the removals (`pictures.before`). Asking that one first would leave gaps in the reels behind an object.
- `Handler.refused` lets a job go on after a refused reel area. Without it the job stops, as before.

The frame's shadow still moves with the frame. No rule that was tried kept every frame whole, so that part is left out, as the plan allows.

Known faults:

Found on the 45 saved splits. The owner saw pictures of these and accepted them on 26 December 2026:

- **The storm scene's frame.** It can come off in pieces: part of the left rail stays in the background, and the Frame takes some of the floor. It shows in the Frame and the Background, and when the frame is hidden or moves. At rest, faint thin lines show along the pieces, on 0.95% of the picture. In the scene's other split, a piece of the rail stays at the lower left of the Background.
- **A light band** stays behind the upper rail on one screen. It shows in the Background, and when the frame is hidden or moves.
- **A dark strip of ground** joins the frame on one screen. It shows in the Frame, and when the frame moves.
- **A piece of the frame goes with an object** on two screens: a carved ornament, and the lit wood behind a glowing object. It shows in the Foreground, and when the object moves.
- **A smooth patch without detail** lies behind the frame's edge where an object covered it, on three screens. It shows in the Background, and when the frame is hidden or moves.

Two more were not in the pictures that the owner accepted:

- **A small part of an object** can stay in the background, as on each of the three scenes. It shows when the Foreground is hidden or moves.
- **A light line along the frame's edge** where an object was taken off. It shows when the Foreground is hidden or moves. The first fix for it left an outline of the frame in the Background, so it was taken back.

Three more limits are as they were before this change, and were not in those pictures:

- **An object stays in the background** on two screens, because a pillar or steam at its side counts as the object. It shows when the Foreground is hidden or moves.
- **An object is there twice** on one screen, because the split redrew half of it. It shows when the Foreground is hidden or moves.
- **The frame's shadow** still moves with the frame.

Independent review: two reviews and three rechecks, 26 findings, 23 accepted.

### Slice 9: Refine a concept layer's edge

- **Status:** merged in #737
- **Merge:** on green
- **Depends on:** Slice 8a
- **Risk:** data

Marks change one layer's saved coverage, or the reel mask, and `splitLayers` makes every layer again from what the split already saved. It needs no image model and takes about 4 seconds.

Rules:

- A `{ kind: 'repair', of, layer, repaired }` result names the split it corrects, and `repaired` has the form of a split. `savedRepairs` lists them. `savedSplits` doesn't, so Compare splits never shows one.
- The server accepts a repair only while the scene shows its split or another repair of it. Undo, Redo and History can bring back one the scene has shown.
- `grid.maskId` tells which layers a scene shows, so each repair saves its own mask file, even when the mask is the same. Use `shownLayers` to find the split a scene belongs to.
- `readSplit` returns `{ input, pictures }`.
- Where a mark leaves a soft edge, the layers behind take the concept's color. Behind a Foreground the marks left alone they keep their fill, because the concept shows the Foreground there.
- `reelAreaFault` in `splits/reel-area.ts` refuses a corrected reel area in parts, with a hole the split didn't have, or out through the Frame. It measures from the split itself, so one correction after another can't move the limit. Where the split's Frame is closed around the reel area, nothing may go past what it encloses, except the soft edge of a mark. Where leaves hide part of the Frame, a column or row counts once nothing of the rail is left in it.
- `tidyReels` first drops the scraps that a stroke leaves along an uneven edge, thin ones or under 1% of the opening. It gets the painted Keep and Remove masks and never undoes a mark. What can't be both tidy and as marked is refused.
- What a smaller opening gives up joins the Frame, also without a Panel. Frame marks inside the opening count for nothing, and "The marks don't change this edge" is decided on what shows.
- A repeated request is the same one only on the same split and layers. Moving a layer in between doesn't matter.
- The renderer now clips any layer that has a `clip`, so the marking view of Runtime reels shows the opening bright and the rest shaded.
- `applyReviewed` resolves once the controller shows the new scene.

Independent review: two reviews and two rechecks, 15 findings, 14 accepted.

### Slice 9a: Fill a concept layer's hidden areas

- **Status:** merged in #759
- **Merge:** on green
- **Depends on:** Slice 8a
- **Risk:** data

Marks and an image model change only the split's saved fills, and `splitLayers` makes every layer again. It is a repair as in Slice 9, with `fill: true` and one step for the model.

Rules:

- A fill changes every hidden pixel under the brush and no other, and its edge is soft only on the inside. `brushed` in `splits/repair.ts` gives the brush's exact pixels, and `fillArea` says what is hidden. Marks only on visible parts are refused.
- It starts from the layers that the scene uses now. Marks made on other layers are refused first, with a conflict. The split and every earlier repair stay unchanged.
- **The Frame doesn't use the same fill workflow as the other layers, as this plan first said.** On real scenes that workflow painted snow, fur or water over the missing rail. Kontext (`flux-frame-fill/v1`) completes the Frame alone on gray, with the marked part cleared. Wherever it leaves the gray, the gap stays. The request leaves out what the concept's text says covers the frame. The split's own words don't change.
- The Background and the Panel use today's Local fill at 0.48, with the model's own picture kept and its shade matched to what is around the marks.
- A Background that gets a new `smooth-patch` finding is still offered, and Chat says so.
- A fill needs the same split permission as the split's Kontext steps. A hosted server and a hosted worker refuse it unless their split settings are on.
- A result that changes less than 5% of the marked pixels saves no candidate. A second try uses another seed.
- The model's picture is saved as artwork `split-fill`. Only `settings.fill` on the layers' records names it, and recovery checks that link.

Known limits: a fill can end before it meets the other rail. A large hidden area of a Background can come out soft or with an invented shape, and the smooth-patch check misses most of those. A plain middle gray frame can lose a part. The Panel is tested only on synthetic scenes.

Independent review: two reviews and three rechecks, 9 findings, 8 accepted.

### Slice 10: Retire painting layers from words

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 8
- **Gates:** the hosted app no longer builds scenes with today's method, which
  is proposed in [Slice 1 of a whole game from one concept](scenaria-whole-game.md#slice-1-keep-the-concept-on-the-live-site)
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

- **The new build in the hosted app.** Now
  [Slice 1 of a whole game from one concept](scenaria-whole-game.md#slice-1-keep-the-concept-on-the-live-site).
  It needs the layer-splitting model on the computer
  that runs the hosted app's ComfyUI, or a build that offers only Step by step.
- **Portrait.** Now
  [Slice 25 of a whole game from one concept](scenaria-whole-game.md#slice-25-make-the-portrait-layout).
  In the exploration, one more staged-removal edit
  repainted the background tall and a fixed rule refitted the reels and
  foreground. 7 of 8 looked right, though the rule placed them roughly.
- **Separate props from the foreground.** Now
  [Slices 15 to 17 of a whole game from one concept](scenaria-whole-game.md#slice-15-find-and-cut-the-pieces),
  for new games. They cut the concept's host and side piece again, so that each
  can be moved and hidden by itself (Decision 2).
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
