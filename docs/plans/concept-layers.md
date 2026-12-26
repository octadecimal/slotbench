# Layers from the concept

**Status:** active
**Follows:** [Generation fidelity](generation-fidelity.md)

On 25 December 2026 the owner approved splitting the chosen concept into
layers instead of painting each layer from words, and this plan was written the
same day from a separate exploration. Merging it authorizes all twelve slices.
Slices 6, 7 and 10 have gates, and the splitting method stays open until
Slice 5's comparison and the owner's pick.

[Planning index](../plans.md)

Pull request numbers below 200 in this plan belong to [the old repository](https://github.com/octadecimal/scenaria).

**Goal** After an artist chooses a concept, Build Scene turns that one picture
into a slot game screen that looks as good as the concept, in three layers. The
first useful milestone is a scene built in the app from a chosen concept, where
the screen at rest matches the concept, the symbols sit behind the frame's
rails and hiding the foreground shows a complete frame and scenery.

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
- **At rest** means no layer has moved, as the concept shows the scene.
- A **hidden area** is part of a layer that the concept doesn't show, because a
  layer in front covers it. A model has to invent it.
- The **reel area** is the opening inside the frame where the symbols go.
- A **key color** is one flat color that nothing else in the picture uses, so
  a program can find every pixel painted with it.

The layers must allow the symbols to spin behind the frame, the scene to drift
or animate slightly, and someone to hide or swap a layer. Landscape and
portrait need different arrangements. Portrait is later work.

## Why

**No layer of a built scene is the concept's own art.** Build Scene paints the
background, the frame and each prop from words and cuts them out
([D15](../scenaria/design/README.md#creative-workflow)). An exploration on 25 December
2026 swapped one rebuilt layer at a time into eight concepts:

- The repainted frame and props cost the most. Their design was plainer, their
  size and light were wrong, and they didn't sit on the ground.
- The repainted background cost less on its own, but it changed the
  composition, so nothing else matched its light.
- Today's method rejected its own frame on 3 of 8 concepts, with both seeds,
  and 4 of 16 props.

[Generation fidelity](generation-fidelity.md) found the same. The owner saw no
good frame in 8 of 16 sets, and no prop painted from the concept qualified.

**Two ways of splitting the concept worked well enough to compare.** Every
trial ran on one machine: ComfyUI 0.25.0, an RTX 4070 Ti with 12 GB, FLUX.1
dev, FLUX.1 Kontext dev and BiRefNet. The concepts were 1152 × 672 px, all from
one concept recipe. Each result is one try unless noted. The agent that ran
the exploration judged the results, so they are engineering results, not
artist acceptance. Pictures, wording and scripts stay outside the repository.

*Staged removal.* Kontext, an image-editing model already installed, edits the
concept in stages. One or two edits remove the foreground objects and another
removes the frame. From the picture without the foreground, a last edit paints
the inside of the frame a key color to mark the reel area. A layer is cut where
two stages differ, so every visible pixel stays the concept's own and only
hidden areas are invented. Each edit takes about 35 s, and a scene needs three
or four.

- With edit wording written by hand, all eight concepts looked right at rest.
  The frame separated on 7 of 8. On the eighth, a stage whose frame is its
  curtains, the frame stayed in the background and the scene still played.
- On four new concepts, with wording taken automatically from the concept's
  text, one was clean and two were usable with faults: invented clutter behind
  an object, and a frame only partly separated. The fourth was unusable
  because the concept had no frame. There the key-color edit found no large
  central area, so that edit also works as a check of the concept.
- At rest, 1 to 6% of the pixels outside the symbols differed from the concept
  by more than 10 levels, in thin bands along layer edges.
- Hidden areas were sometimes wrong. One wall needed three extra tries, another
  scene kept leftover branches and a dark patch, and small scenery items moved.
  Cut edges looked rough under large movement. A frame that is part of the
  scenery couldn't be separated.

*A layer-splitting model.* Qwen-Image-Layered, under the Apache 2.0 license,
returns a background and see-through layers in one step. It needs 30.2 GB in
three files, and ComfyUI 0.25.0 runs it with built-in nodes. A split took
about 130 s on the 12 GB card, which can't hold the whole model. It ran on the
same eight concepts, with the concept's own text, three layers and one seed:

- The background was clean on all eight. Hidden areas were better than staged
  removal's: no leftover branches, and scenery items stayed put.
- Objects came off whole, with soft edges.
- It chooses what to take off and couldn't be steered. The frame became its own
  layer on 4 of 8, once exactly as wanted. On 3 it stayed in the background,
  and on 1 nothing came off.
- The layers weren't always the three wanted. The frame and objects could share
  a layer, and an object could stay in the background.
- At 1152 × 672 px it failed, taking off one small object. At 768 × 448 px it
  was consistent across three seeds on one concept, so its pixels are soft. The
  builds kept the concept's pixels and took only the model's transparency and
  hidden areas. About 1 to 2% of pixels then differed at rest.

| Need | Staged removal | Layer-splitting model |
| --- | --- | --- |
| Symbols behind the frame | Yes when the frame separates or has a panel: all 8 played | Yes, though on 4 of 8 the reel area came from the key-color edit |
| Reel area that follows the frame's inner edge | The key-color edit's mask follows it | The same, wherever the reel area came from the key-color edit |
| Frame complete where foreground objects covered it | Rough or with gaps on two of eight, the fjord and the shrine | Better on the candy scene, but it merged the shrine's frame with trees |
| Slight drift | Yes, with rough edges on large moves | Yes, with softer edges |
| Hide the foreground | Yes | Only what it took off |
| Hide or swap the frame | 7 of 8 | 4 of 8 |
| Portrait | 7 of 8 with one more edit | Not tested |

**The owner's verdict on staged removal** (25 Dec 2026). The owner judged the
eight staged-removal builds with hand-written wording in live viewers, at rest
and spinning. For each scene they said whether it looks as good as the concept
and whether the layers work.

| Scene | Looks as good as the concept | Layers work | Owner's note |
| --- | --- | --- | --- |
| Viking fjord | Close | Yes | "Lost a lot of the frame" |
| Frontier town | Yes | Yes | |
| Graveyard | Yes | Yes | |
| Candy kingdom | Yes | Mostly | "Looks good but reel frame area isn't perfect" |
| Casino lounge | Yes | Mostly | "Reel frame mask area isn't super tight" |
| Mountain shrine | Yes | Mostly | "Reel frame didn't fill in gaps that are covered by leaves. Reel mask area is off." |
| Coral reef | Yes | Yes | "Reel mask area isn't great, everything else is" |
| Circus | Yes | Yes | |

Overall the owner said: "It all works quite well, the reel area mask where
symbols get cut off was the biggest issue". This is the owner's acceptance of
those eight builds, and it stands apart from the engineering results above. It
doesn't cover automatic wording, the layer-splitting model, the mix or
portrait. The eight concepts are now seen, so they can't serve as unseen
concepts in Slice 5.

The notes were checked against the builds afterwards:

- **The reel mask.** The viewer cut the symbols with a softly faded rectangle
  around the grid. It stopped short of the frame's inner edge, so symbols
  vanished before reaching the frame. The mask from the key-color edit itself
  follows the frame. A revised viewer cut the symbols
  only by that mask and gave each reel one extra symbol above and below.
  Symbols then ran up to the frame's inner edge on the six scenes rechecked. The
  owner hasn't judged the revised viewer yet.
- **The frame behind foreground objects.** Where foreground objects covered the
  frame in the concept, the Frame layer was incomplete or rough once they
  moved. The fjord's rails were rough at the lower corners. The shrine's rails
  had gaps where leaves had covered them, and some leaves stuck to the frame.
- **The circus** kept its frame in the background and was accepted. That is one
  accepted scene, not a rule that a frame may stay in the background.

So neither method is ready to be the default. The app has no hand-written
wording, the layer-splitting model couldn't be steered, and a mix of the two is
untested. Whatever the method, the reel area must follow the frame's inner edge,
and the frame must be complete where the foreground covered it.

## Decisions

1. **Split the concept, method open** (25 Dec 2026). The owner said "yes, go
   ahead with splitting the concept. But I'm open to still exploring". It is
   recorded as [Decision 8 of generation fidelity](generation-fidelity.md#decisions).
   It approved the direction only. It chose no method or model and changed no
   generation default.
2. **Three layers, no separate props for now** (25 Dec 2026). The owner said
   "having just a separate background, reels, and foreground for a game that
   looks great would be a huge win", and that an object such as a vase "can
   just be part of a foreground". Separately movable props are outside this
   plan.
3. **Stay open about technique** (25 Dec 2026). The owner asked for creative and
   open-minded solutions, without "getting hung up on any particular
   technique".
4. **Qwen-Image-Layered may be downloaded and tested** (25 Dec 2026). This
   allows the test in Slice 5. It doesn't adopt the model as an app dependency.

The [rules for changing generation defaults](../../apps/scenaria/AGENTS.md#changing-generation-defaults)
also apply. Compare the old and new methods on the same scenes and criteria,
record the inputs, manual steps, results and trade-offs, and revise the design
decision before the default changes. Keep engineering results separate from the
owner's verdict.

## Proposed design

Merging this plan approves the proposals in this section and in the slices.
They are not decisions the owner has already made.

### How the recommendations are treated

The exploration made seven recommendations, and its evidence suggested three
more choices. The owner's verdict added two requirements: a reel area that
follows the frame's inner edge, and a frame that is complete where the
foreground covered it.

| Recommendation | Proposed | Where |
| --- | --- | --- |
| Make layers from the concept the way a chosen concept becomes a scene, replacing painted backgrounds, frames and props | Adopt. Symbols don't change: the runtime reels keep the provisional set ([D46](../scenaria/design/README.md#first-milestone)). | Slices 8 and 10 |
| Keep the method open and compare in one matched comparison first | Adopt, with today's Build Scene as the baseline on the same concepts, seeds and criteria | Slice 5 |
| Keep the concept's own pixels wherever the concept shows them, and use a model only for hidden areas | Adopt, as one shared function that every method goes through | Slice 3 |
| Check the concept before splitting: one large central reel area must be found, and a failure says so plainly | Adopt, changed. The check runs at the start of the build, on the picture with the foreground removed, as in the exploration. It returns a reel mask that follows the frame's inner edge, not a rectangle. | Slices 4 and 8 |
| When a frame can't be separated, keep it in the background and still play | Adopt as a fallback. The owner accepted it on one scene, the circus, which doesn't make it acceptable on every scene. Slice 5 shows each such scene to the owner. | Slices 2, 5 and 8 |
| Revise D15 and the D10 evidence, with rationale, before the default changes | Adopt | Slice 6 |
| Portrait and separate props from the foreground's objects are later work | Defer. They are named under [Later work](#later-work). | None |
| Cut each foreground object out separately and keep the cutouts | Defer. The concept is kept, so a later plan can cut its objects again. | None |
| Run the layer-splitting model at 768 × 448 px | Adopt for Slice 5, the only size that worked | Slice 5 |
| Word the edits automatically from the concept's text | Adopt. Artists can't write edit wording ([D48](../scenaria/design/README.md#first-milestone)), so no counted run uses hand wording. | Slice 5 |
| Cut the symbols only by the frame's inner edge | Adopt, with its own pass rule | Slices 2a, 4, 5 and 8 |
| Complete the frame where the foreground covered it | Adopt as a criterion in the comparison and the switch-over. The repairs come after the first build. | Slices 5, 8 and 9a |

Each adopted mechanism is stated in its slice with what it must achieve and how
the slice checks it.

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
Foreground. The build adds Frame and Panel inside Reels when it separates them,
as it adds each prop's artwork, glow and shadow today. Scenes saved before this
plan keep their frame beside the runtime reels, at the top of the tree, and
stay valid with their props and tools. That includes the tour sample.

### The reel area

The owner called the reel mask the biggest issue, so this plan fixes it early
and gives it its own pass rule. The **reel mask** is a picture, in concept
pixels, of where the symbols may show. It follows the frame's inner edge. The
**grid placement** is the rectangle where the symbol cells sit at rest.

Today a scene's grid holds only a rectangular opening
([`Grid`](../../libs/scenaria/contracts/geometry.ts)). The cells fill that rectangle
exactly, nothing clips them, and the editor has no spin. A rectangle can't
follow a curved or ornate frame, and a rectangle that clips the symbols
reproduces the fault the owner saw.

Proposed:

- The scene carries the reel mask as artwork by ID, like any mask. The grid
  placement stays today's opening. A scene without a reel mask uses the grid
  placement as its mask, so today's scenes look the same at rest.
- The artist sets the grid placement in concept review, as today
  ([D33](../scenaria/design/README.md#creative-workflow)). The build adds the reel mask
  and never moves the grid placement. If the grid placement doesn't fit the
  mask, the scene still opens, and the reels carry a flag that says so in plain
  words.
- Each reel draws extra symbols above and below its cells, enough to cover the
  reel mask at every point of the spin. One on each side isn't always enough:
  when the reels have moved half a cell, only half a symbol is left on one
  side. Only the reel mask cuts them. They follow the provisional set's order
  and aren't stored.
- Inside the reel mask, the layer behind the symbols shows a panel with no
  painted symbols. A method may paint that panel. Where it doesn't, the panel
  takes one plain color from the concept's pixels along the mask's edge, and
  Slice 5 judges how that looks.
- The renderer and the worker's composite can draw the reels at rest and moved
  part of a cell, as in mid-spin. The editor gains a **Spin** preview, so the
  owner and artists can judge the reels in the app.

**Pass rule.** It is checked at rest and mid-spin, with the reels moved half a
cell:

1. The symbols are cut only by the frame's inner edge, never by a straight line
   short of it. Within each reel's width, every pixel of the reel mask is
   covered by a symbol strip.
2. No symbol pixel shows outside the reel mask, so none shows outside the
   frame.
3. Where the reel mask reaches above or below a reel's cells, that reel shows a
   partial symbol there.
4. Where the frame is its own layer, its rails draw over the symbols.

Rules 1 and 2 are measured on pixels. Rule 3 is measured and also judged by
eye, and rule 4 is judged by eye. If the mask reaches a whole symbol or more
past the grid, an extra whole symbol would show, so the reels are flagged as a
grid placement that doesn't fit. Showing partial symbols at all is the owner's
call (open question 7).

### Which build method a scene uses

The worker, the API and the editor must agree on one build method for each
approval. Today the approval names no method, and
[confirmation](../../libs/scenaria/concepts/index.ts) pins today's two workflows in the
build job. Proposed: the frozen approval records the build method, and
confirmation pins that method's workflows in the job. An approval that records
no method keeps today's. The API offers the new method only when its
configuration allows it, and says so in the session, which the editor reads. The
worker builds from what the approval records. It refuses the new method in plain
words when its own configuration doesn't allow it.

### Where the new method runs

Kontext is outside the hosted app. Like Structure Control and the redrawn
outline, it shares the FLUX.1 dev non-commercial license family, and hosted use
needs a separate license review ([D41](../scenaria/design/README.md#first-milestone),
D55). Every candidate in Slice 5 takes its reel mask from Kontext's key-color
edit, so the new method runs only where Kontext may.

Today's grants don't fit either. In the local app the worker can run Structure
Control and the redrawn outline, but not Kontext. Kontext needs a grant that
only the test harnesses use, and it excludes the others. Proposed: Slice 4 adds
a separate grant for the concept-layer workflows, which the local app turns on
the way it turns on material changes. Packaged servers never turn it on.

Proposed: the local app switches in Slice 8. The hosted app keeps today's
Build Scene and says why, until a license review allows Kontext there or the
owner chooses otherwise. Slice 10 waits for that (open question 6).

### Today's behavior and what happens to it

This plan replaces something members use, so Slice 1 records today's behavior
first and Slice 8 depends on that record. These are the behaviors known now,
each marked kept, changed or dropped. Merging this plan approves each drop
named here. Slice 8 classifies every behavior in the record the same way, and
asks the owner before dropping anything this list doesn't name.

| Today | After this plan |
| --- | --- |
| Concept review proposes Left subject, Right subject, Reel frame, Runtime reels and Background, with regions at fixed proportions of the picture | Changed. It proposes Background, Reels and Foreground. The grid placement starts from today's estimate, and the artist corrects it. |
| The artist draws subject regions, names props and makes groups in Edit plan | Dropped. The split finds the objects, nothing is painted from names, and three fixed layers need no groups. Layer names stay editable. |
| The runtime reels fill the opening rectangle exactly, nothing clips them, and there is no spin | Changed in Slice 2a. Only the reel mask cuts the symbols, each reel has extra symbols above and below its cells, and the editor has a Spin preview. Today's scenes look the same at rest. |
| The exact grid preview before Build Scene ([D33](../scenaria/design/README.md#creative-workflow)) | Kept |
| Build Scene paints a background, then the frame and each prop, from words | Changed. It splits the concept with the picked method. |
| Previews appear as each layer is saved, then the first editable scene | Kept, with the split's layers as previews |
| A painted frame without a measurable opening is painted again, and three rejections in a row stop the build | Changed. If no reel area is found once the foreground is off, the build stops at once and says so, and the artist chooses another concept or edits the plan. A frame that can't be separated stays in the background, and Chat says so. |
| Flags for a missing or restored rail and a tight glow crop | Dropped. The frame and objects are the concept's own. |
| The flag for an unusually smooth background patch | Kept for hidden areas. New flags say when the frame stayed in the background or the grid placement doesn't fit the reel mask. |
| Layers list: Background, Reel frame, Runtime reels, and each prop with its Artwork, Glow and Shadow | Changed to the [three-layer scene](#the-three-layer-scene) |
| Move, resize, hide, lock, undo, Compare concept, save, reopen and History | Kept |
| Retry one flagged layer ([D31](../scenaria/design/README.md#creative-workflow)) | Dropped on three-layer scenes, and Slice 6 revises D31. The layers come from one split and must agree at rest, and Kontext's seeds barely differ. |
| Regenerate frame, and the work that fits a painted frame to its opening and restores its rails | Dropped on three-layer scenes, whose frame is the concept's own. Removed in Slice 10. |
| Regenerate entire background | Dropped on three-layer scenes, because it repaints from words. Removed in Slice 10. |
| Local fill for the background | Kept on scenes with props. From Slice 9a, offered on hidden areas of the Background, Panel and Frame. It repairs a frame with gaps, as on the fjord and the shrine. |
| Refine a prop's cutout with Keep and Remove | Kept on props. From Slice 9, offered on the Foreground, Frame and reel mask. It repairs rough edges, leaves stuck to a frame and a mask that is off. |
| A [prompted change](prompted-redesign.md), an exact color, a material change or a [drawn shape change](generation-fidelity.md#slice-4-adopt-the-accepted-shape-method) on a selected prop | Kept on scenes with props. Not offered on three-layer scenes, which have none (Decision 2). They return with separate props. |
| Linked glow and shadow for each prop ([D17](../scenaria/design/README.md#scene-and-runtime-contracts)) | Kept on scenes with props. Not part of three-layer scenes. |
| Tours run on a sample scene with props | Kept |

No user data is deleted under any proposal here. Saved artwork, variants and
history stay.

### Open questions and proposed answers

1. **Which method becomes the default.** Slice 5 compares the candidates with
   today's Build Scene, and the owner picks. Proposed: the owner's pick on the
   sheet decides, not a count, and "none" is a valid answer. Slices 6, 7, 8,
   9, 9a and 10 wait for the pick. Slices 1, 2, 2a, 3 and 4 are the same for
   every method and don't. If the owner picks none, a plan revision marks the
   waiting slices not kept or replaces them.
2. **Whether the workspace plan's artist journeys wait.**
   [workspace/22](workspace.md#slice-22-two-complete-creative-journeys) is in
   progress and owned by its build, so this plan doesn't edit it. Its artist
   runs require acceptable art, and the evidence above names today's
   per-layer painting as why builds look worse. Proposed: the two artist runs
   wait for Slice 8. Its steps also name two props: move one, hide the other,
   and prompt a selected prop. Proposed, in Slice 6's revision of D47: drift
   the foreground slightly and hide it, and refine its edge with Keep and
   Remove once Slice 9 merges. The prompted change of a prop returns with
   separate props. The workspace build adapts its own section once Slice 6
   merges, before its artist runs resume.
3. **What happens to the frame and prop repair tools.** Proposed: the
   painted-frame repairs retire in Slice 10. The prop tools stay unchanged for
   scenes with props. Keep and Remove, and Local fill, extend to three-layer
   scenes in Slices 9 and 9a. The
   [table above](#todays-behavior-and-what-happens-to-it) lists each tool.
4. **Whether Qwen-Image-Layered may become an app dependency.** It matters only
   if the pick uses it. Proposed: Slice 7's gate asks the owner then, with
   Slice 5's figures for size, time and memory. The model would be provisioned
   on the machine that runs ComfyUI, like the other models. The app never
   downloads it.
5. **Portrait.** Proposed: a later plan. D40 finishes one orientation first,
   the scene document holds only a landscape layout, and the layer-splitting
   model has no portrait result yet.
6. **What the hosted app does.** Proposed: it keeps today's Build Scene and
   says why, as [Where the new method runs](#where-the-new-method-runs)
   describes. The other choice is that the hosted app stops offering Build
   Scene until a license review, which would let Slice 10 start at once. The
   owner can choose before Slice 8 starts.
7. **Whether each reel shows partial symbols.** This is the owner's call. The
   proposed default shows a partial symbol at the top and bottom of each reel
   whenever the reel area is taller than the grid, as the revised viewer does.
   The owner hasn't judged that viewer yet. The other choice is to size the
   cells so the grid fills the reel area's height, which changes the symbols'
   shape. Merging this plan approves the default. The owner can change it
   before Slice 2a merges, and can judge it in Slice 2a's Spin preview.
8. **Merge policy.** [AGENTS.md](../../apps/scenaria/AGENTS.md#checks) requires the owner's
   explicit approval of each revision, and hands-on testing for changes to
   behavior. So every slice here waits for the owner's approval. The owner may
   let the slices that members can't see merge on green: Slices 1, 3, 4, 5 and
   7. Proposed: they wait like the rest unless the owner says so.
9. **Repairs after the first build.** Proposed: Slice 8 doesn't wait for the
   repairs in Slices 9 and 9a, so the first three-layer build isn't held up.
   Until they merge, a finished three-layer scene can't be corrected. The app
   builds a scene only once for each project, so the artist would start a new
   project. The other choice is to hold Slice 8's merge until both are ready.

## Slices

Only Slices 6, 7, 8, 9, 9a and 10 wait for the method. The others are the same
for every method. Slice 2a comes right after Slice 2, because the owner called
the reel mask the biggest issue.

| Can start together | After |
| --- | --- |
| Slices 1, 2, 2a, 3 and 4 | This plan merges |
| Slice 5 | Slices 2a, 3 and 4 |
| Slices 6 and 7 | Slice 5 and the owner's pick |
| Slice 8 | Slices 1, 2, 2a, 3, 4, 6 and 7 |
| Slices 9 and 9a | Slice 8 |
| Slice 10 | Slice 8, and its gate |

Slice 3 owns the rule that keeps the concept's pixels. Slices 5, 8, 9 and 9a
call it and never copy it. Slice 2 owns the three-layer contract, and Slice 2a
owns the reel mask and how the reels are drawn. Slices 2 and 2a change the same
contract and drawing files, so build and merge them one at a time, in either
order. Slice 8 owns how a built scene stores each layer's coverage and the
method's fills, which Slices 9 and 9a read. Slices 2, 2a, 8, 9 and 9a change
editor files that [guided tours](guided-tours.md) and its open pull request
#172 also change, so the build orders those merges. No slice deploys, and none
changes the hosted app's generation without the answer to open question 6.

Every slice merges after testing, as open question 8 explains. Slices without
a `Risk` were judged to carry none of the listed kinds. Slice 6 changes only a
document. Slices 3, 4, 5 and 7 add code that no member can reach until
Slice 8, and none of them changes stored data.

### Slice 1: Record how Build Scene works today

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Touches:** `docs/scenaria/journey-verification.md`, `apps/scenaria/tests/browser/**`, `apps/scenaria/tests/journey-*.ts`, `apps/scenaria/tests/build.test.ts`, `apps/scenaria/tests/live-*.ts`

**Outcome** A record of what members do and see from an approved concept to
the first editable scene, and of every repair the editor offers on each layer,
with the test that proves each behavior. Nothing changes for members.

The slice covers:

- Record each behavior in
  [Today's behavior](#todays-behavior-and-what-happens-to-it), and any other
  found on the way, with the control's words, the Chat messages and flags, and
  the layers list.
- Name the test that proves each one. Where none does, add a browser journey
  with the deterministic provider, or say why no test can.
- Attach screen captures of the synthetic journey to the pull request. Don't
  commit them.
- List the behaviors found that this plan doesn't name, so the owner can decide
  on them before Slice 8.

**Verify** Every listed behavior has a test or a reason. The new journeys pass
in CI against today's Build Scene.

### Slice 2: Scenes with three layers

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Risk:** data
- **Touches:** `libs/scenaria/contracts/scene.ts`, `libs/scenaria/contracts/concepts.ts`, `libs/scenaria/scene/**`, `libs/scenaria/renderer/**`, `libs/scenaria/testing/**`, `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/studio/live/Live.tsx`, `apps/scenaria/studio/renderer.ts`, `apps/scenaria/tests/contracts.test.ts`, `apps/scenaria/tests/scene-*.ts`, `apps/scenaria/tests/renderer.test.ts`, `apps/scenaria/tests/browser/**`

**Outcome** A saved scene can hold the
[three-layer scene](#the-three-layer-scene). The worker's composite, the PixiJS
renderer and the editor's Layers list draw it, and the artist can hide, move,
lock and undo each layer. Every saved scene, including the tour sample, opens
as before. Nothing changes for members yet, because no build makes a
three-layer scene until Slice 8.

The slice covers:

- Widen the approved plan and the built scene. Each still needs one background
  and one runtime reels container. A frame and props become optional, and a
  scene has at most one foreground (Decision 2).
- Accept the frame where it is today, beside the runtime reels, and also inside
  a Reels group. Accept a Panel only inside a Reels group.
- Let scene initialization accept a Frame and Panel that the build adds to the
  approved Reels group, the way it accepts each prop's three sprites today.
- Check a plan without a frame by its grid placement alone, since the frame
  check that rails fit around the opening needs a frame.
- Make Foreground and Panel pictures with a mask and no glow or shadow
  children.
- Take draw order from the tree alone, so the symbols draw above the Panel and
  below the Frame.
- Label layers in the live editor from the scene, not from a fixed list of
  background, frame and props.
- Keep prop-only tools off the new layers.
- Add a synthetic three-layer scene to `libs/scenaria/testing`, and a preview like
  Lantern garden for the owner's test.
- Add no schema version and no migration. Every stored document still parses.

`Risk` is data because a mistake in the widened schema could stop saved scenes
from opening. Expect about 700 changed lines.

**Verify** Every existing fixture, saved scene shape and the tour sample parse
and draw exactly as before. The synthetic scene composites to its known
picture in the worker and the renderer within 1 level, with the symbols between
Panel and Frame. A build that adds Frame and Panel to the approved Reels group
initializes, and any other addition is still refused. Hiding Foreground shows
the known background, a scene without a Frame still draws its symbols, and
moving Reels moves its children together. The owner opens an existing project
and the three-layer preview.

### Slice 2a: Reels cut by the frame's inner edge

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Risk:** data
- **Touches:** `libs/scenaria/contracts/geometry.ts`, `libs/scenaria/contracts/scene.ts`, `libs/scenaria/contracts/concepts.ts`, `libs/scenaria/scene/**`, `libs/scenaria/renderer/**`, `libs/scenaria/testing/**`, `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/studio/concept/Preview.tsx`, `apps/scenaria/tests/contracts.test.ts`, `apps/scenaria/tests/scene-*.ts`, `apps/scenaria/tests/renderer.test.ts`, `apps/scenaria/tests/browser/**`

**Outcome** A scene can carry a reel mask, and the symbols are drawn as
[The reel area](#the-reel-area) describes: cut only by the mask, with extra
symbols above and below each reel. Every saved scene opens as before.

**Changes for members** The editor shows a **Spin** control that scrolls the
reels in place. Today's scenes look the same at rest, because a scene without a
reel mask uses its opening as the mask.

The slice covers:

- Add the reel mask to the built scene's grid as an optional artwork ID, a
  coverage picture in concept pixels. The grid placement stays the opening
  rectangle. Scene initialization accepts a mask that the build adds.
- Draw each reel as a strip of its cells plus as many symbols above and below
  as the mask and the spin need, in the provisional set's order.
- Clip the strips by the reel mask alone, in the renderer, in the worker's
  composite and in concept review's exact grid preview.
- Let the drawing take a reel offset, so tests can draw mid-spin, and add the
  Spin preview to the editor.
- Add a pure check of the [pass rule](#the-reel-area)'s rules 1 to 3, for
  Slices 5 and 8 to call.
- Show partial symbols only as open question 7 decides. Merging this plan
  approves showing them.

`Risk` is data because the grid is stored in every scene. Expect about 600
changed lines.

**Verify** On synthetic scenes with a curved and an ornate mask, the pass rule
holds at rest, at half a cell and at every tenth of a cell. A rectangle that
stops short of the mask fails rule 1. A mask that reaches three quarters of a
symbol past the grid passes with the reels moved half a cell, and one that
reaches a whole symbol past it is flagged. Every existing scene and the tour
sample draw exactly as before at rest. The owner tries Spin on the synthetic scene and
an existing project.

### Slice 3: Layers that keep the concept's pixels

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Touches:** `libs/scenaria/concept-layers/**`, `apps/scenaria/tests/concept-layers.test.ts`

**Outcome** One shared function turns a concept, each layer's coverage and a
method's fills for hidden areas into the layers' pictures, and measures how the
result differs from the concept at rest. Coverage is how opaque a layer is at
each pixel. Every method in Slice 5 and the build in Slice 8 go through this
function, so no method paints over a pixel the concept shows. Nothing changes
for members.

The slice covers:

- The function takes the concept, the Foreground's coverage, the Frame's and
  Panel's coverage when a method separates them, the method's opaque background
  and its fills for the Frame and Panel, and the reel mask. "Inside the reel
  area" below means inside that mask.
- **Where nothing in front covers a pixel,** the layer takes the concept's
  pixel.
- **Where a layer in front covers a pixel fully,** the layer behind takes the
  method's fill.
- **Where a layer in front covers a pixel partly,** at a soft edge, the layer
  behind takes the method's fill. The front layer's color is then solved so
  that the two blend back to the concept's pixel, and clamped to the valid
  range. Hiding the front layer then shows clean fill, with no edge color baked
  into the layer behind.
- Coverage counts as full at 254 and above after scaling, because a resize can
  round 255 down to 254, as
  [generation-fidelity/4](generation-fidelity.md#slice-4-adopt-the-accepted-shape-method)
  found. Coverage and fills that come at another size, such as the
  layer-splitting model's 768 × 448 px, are scaled to the concept's size with
  the same filter for every method.
- Inside the reel area, the layer behind the symbols takes the panel that
  [The reel area](#the-reel-area) describes. The Frame stays clear there.
- At rest, the layers must reproduce the concept outside the reel area within
  1 level per channel, except where clamping at a soft edge can't. The
  exploration's builds differed in 1 to 6% of pixels along edges, and this rule
  removes those bands at rest. Slice 5 judges by eye whether soft edges halo
  when a layer drifts.
- It reports three measures for Slices 5 and 8: the share of pixels outside the
  reel area that differ from the concept by more than 10 levels, any
  transparent pixel in the background, and any Frame coverage inside the reel
  area. The first may be above zero only where clamping applies. The other two
  must be zero.

Expect about 500 changed lines.

**Verify** Synthetic concepts made from known layers, with soft edges and a
panel, reassemble within 1 level outside the reel area. Hiding the Foreground
shows the known fill, with no foreground color at its old soft edge. Moving the
Foreground shows the known fill where it was hidden and the concept's pixels
everywhere else. A fill that differs from the concept changes nothing at rest
where nothing covers it. Coverage of 254 counts as full. The same coverage at
two sizes gives the same layers.

### Slice 4: Find the reel area

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Touches:** `libs/scenaria/provider/**`, `libs/scenaria/contracts/operations.ts`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/worker/layer-provider.ts`

**Outcome** A versioned workflow asks Kontext to paint the inside of the frame
a key color, on a picture with the foreground removed, as in the exploration. A
check then finds one large central area of that color. It returns a reel mask
that follows the frame's inner edge, or refuses in plain words. It never
returns a rectangle that clips the symbols. Nothing in members' flows calls it
until Slice 8.

The slice covers:

- Add one curated workflow ([D69](../scenaria/design/README.md#project-guidance-and-runtime-direction))
  on installed models. Its wording is fixed and names nothing from the concept.
  It takes any picture, so each method supplies its own picture without the
  foreground.
- Add a grant for the concept-layer workflows, apart from the test harnesses'
  grants, as [Where the new method runs](#where-the-new-method-runs) proposes.
  Without it, the workflow is unknown to the provider, as other local-only
  workflows are.
- The area must be one connected region of the key color, near the middle of
  the picture and large enough for the grid. The slice sets these limits on
  synthetic pictures, and they are frozen before Slice 5's first counted run.
- The reel mask is that region with its holes filled and specks removed. Its
  edge stays on the frame's inner edge, softened by at most 2 px so the symbols
  don't look cut with scissors.
- A refusal says what is missing, such as "This concept has no clear reel area
  inside a frame." Slice 8 shows it.
- Slices 5 and 8 hold the result to the [pass rule](#the-reel-area) with
  Slice 2a's check. This slice measures only how closely the mask follows the
  painted edge, so it can start without Slice 2a.

**Verify** With the loopback test double, a centered key-color area with an
arched top and ornate corners gives a mask whose edge lies within 2 px of the
painted edge everywhere. An area off center, two small areas, a thin strip and
no key color are each refused. Without the grant, the workflow probes as
unknown and nothing is sent. The graph uses only ComfyUI 0.25.0 core nodes and
installed models. One trusted run on two new concepts, one with a frame and one
without, gives the expected answers. A trial script removes their foregrounds
first, because the app has no workflow for that until Slice 7. The pull request
records the run in words.

### Slice 5: Compare ways to split the concept

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 2a, Slice 3 and Slice 4
- **Touches:** `apps/scenaria/tools/trial-layers.ts`, `apps/scenaria/tests/trial-layers.test.ts`, `apps/scenaria/tests/layer-scoring.ts`, `docs/scenaria/journey-verification.md`

**Outcome** A matched comparison of three ways to split the concept and of
today's Build Scene, on the same concepts, seeds and frozen criteria, recorded
as the [rules for generation defaults](../../apps/scenaria/AGENTS.md#changing-generation-defaults)
require. A private sheet collects the owner's verdict. No default changes
(Decision 1). A plan revision records the owner's pick.

The slice covers:

- **The baseline** is today's Build Scene, run on the same concepts and seeds
  with the app's own requests, workflows, cutouts and drawing. It reuses
  [the request runner](../../apps/scenaria/tools/trial-requests.ts) for the frame and props.
  Its props count as its foreground. It has no reel mask, so its opening is the
  mask. It keeps the app's own automatic retries, which the record counts.
- **The candidates** follow Decision 3. The first is staged removal. The second
  is the layer-splitting model at 768 × 448 px with three layers (Decision 4).
  The third is a mix, untested so far: the layer-splitting model first, then one
  Kontext edit to remove a frame it left in the background, then the key-color
  edit for the reel area. Where the layer-splitting model completed the frame
  behind the foreground, the mix keeps that as the Frame's fill. All three use
  Slice 4's check and pass their layers through Slice 3's function.
- **Layers from the layer-splitting model** are assigned by one frozen rule,
  based on the exploration's. The Frame is the first of these that exists: a
  layer with a hole in it, a layer with a plain panel inside, or a frame that
  misses only its bottom rail. If none exists, the frame stays in the
  background. The other see-through layers make up the Foreground. A layer that
  holds both the frame and objects counts as the Frame and fails "The three
  layers". Nothing is split by hand. The rule never sets the reel mask, which
  always comes from Slice 4's check on the Background and Frame together.
- **Wording** comes automatically from the concept's text, as the app would
  take it. [The direction parser](../../apps/scenaria/worker/directions.ts) names the
  objects and the frame. Where it names nothing, staged removal uses fixed
  wording that asks to remove everything in front of the frame, and then the
  frame. No counted run uses hand wording, so the exploration's hand-worded
  results, which the owner accepted, are a ceiling, not a baseline. On four
  fresh concepts the exploration's automatic wording gave one clean result.
- **Concepts.** At least 12 are written in ordinary words for this test, frozen
  before the parser reads them, and not used in the exploration. Each is
  generated once with `flux-concept/v1` and the app's own instructions at
  1152 × 672 px, with a recorded seed. They include at least one frame that is
  part of the scenery, such as stage curtains, one concept with no bottom rail,
  one dark panel on a dark wall, one frame with leaves or objects over its
  rails, and one concept with no frame. The app's instructions always ask for a
  frame, so if no generated concept comes out without one, one is generated
  without that instruction and marked as such. Each method runs each concept
  with the same two seeds. The exploration's eight concepts may run as a
  separate set marked as seen, which doesn't count.
- Before the first counted run, the concept texts, seeds, wording rules, the
  layer rule, runner, Slice 4's limits and the criteria below are hashed. None
  changes afterwards.
- Markers who aren't told the method or seed mark these criteria by eye on
  shuffled pictures:
  - **Reels:** the [pass rule](#the-reel-area) holds at rest and mid-spin.
    Rules 1 and 2 also come from Slice 2a's check. The mask's edge matches the
    frame's inner edge, with no strip of panel or rail wrongly cut. No painted symbol from the
    concept shows between the runtime ones.
  - **Frame complete behind the foreground:** with the Foreground hidden, and
    with it shifted, the frame shows no gap, no rough fill and no leftover
    piece of a foreground object. This comes from the owner's notes on the
    fjord, "Lost a lot of the frame", and on the shrine, "Reel frame didn't
    fill in gaps that are covered by leaves."
  - **Foreground hidden:** the scenery is complete, with no hole, leftover piece
    of an object, invented object or moved scenery item.
  - **Reels hidden,** where the frame separated: the scenery behind it is
    complete, with no leftover rail.
  - **The three layers:** every foreground object is in the Foreground, and no
    part of the frame is.
  - **Frame kept in the background:** counted, and shown to the owner on the
    sheet. It is no fault in the engineering count, and the owner judges
    whether it is acceptable for that scene.
  - **Drift:** with the Foreground moved by 1% of the picture's width and Reels
    by 0.5%, no halo or rough edge shows at actual size.
  - **Concept check:** a candidate refuses the concept without a frame and no
    other. The baseline has no such check.
- The runner measures Slice 3's difference at rest, the time for each split,
  failures and manual steps. In a candidate, a difference that clamping at a
  soft edge doesn't explain is a runner fault to fix before scoring. The
  baseline repaints everything, so its difference is only recorded. The
  candidates get no retry, and no arm gets a manual step.
- The record sets out the trade-offs: model size, memory and time, the
  licenses, and what each method needs installed. Kontext is outside the hosted
  app today, and the layer-splitting model is under Apache 2.0.
- A private sheet shows each concept beside each method's assembled screen,
  spinning, and its view with the Foreground hidden, shuffled and unnamed. For
  each concept the owner says which they like, if any, and then picks a method
  or none. The pick decides, not a count. The verdict is recorded apart from the
  engineering results.
- The app never imports the runner. The runner's tests hold it to Slice 3's
  function, Slice 2a's drawing and Slice 4's check byte for byte on synthetic
  pictures, so the comparison measures what the app would ship.
- A new section in the journey report gives the inputs, manual steps, counts
  and trade-offs in words and numbers. Pictures, concept texts and wording stay
  private.

Expect about 1,100 changed lines, mostly the trial runner.

**Verify** The runner's tests pass in CI on synthetic pictures without
ComfyUI. The record lists every counted split and baseline build, with none
dropped. The plan revision with the owner's pick merges before
Slices 6 and 7 start.

### Slice 6: Record the design change

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 5
- **Gates:** a plan revision that records the owner's pick on Slice 5's sheet
- **Touches:** `docs/scenaria/design/README.md`

**Outcome** The design brief says how new scenes are built and why, before any
default changes. The owner approves the revised decisions.

The slice covers:

- Replace D15 with layers from the concept and the picked method, with the
  rationale from Slice 5 and Decision 1. A short note keeps what D15 was and
  why it changed. The studies stay as they are.
- Add the comparison and the owner's 25 December verdict to the D10 evidence,
  each apart from the engineering results.
- Revise D9 to the three layers (Decision 2), D17 to say three-layer scenes
  keep the concept's own shadows, D31 to say a three-layer scene offers no
  single-layer Retry, D33 to add the reel mask and Spin preview, and D41 to say a
  prompted change applies to scenes with props.
- Revise D47 as proposed in
  [the open questions](#open-questions-and-proposed-answers), so the workspace
  build can adapt its artist journeys.

**Verify** The plan and mockup checks pass, and every changed link resolves.
The owner reads and approves the revised decisions in the pull request.

### Slice 7: Workflows for the picked method

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 5
- **Gates:** the plan revision that records the owner's pick also sets this
  slice's workflows and checks, and the owner approves Qwen-Image-Layered as an
  app dependency if the pick uses it
- **Touches:** `libs/scenaria/contracts/operations.ts`, `libs/scenaria/provider/**`, `apps/scenaria/worker/layer-provider.ts`

**Outcome** Curated, versioned workflows for the picked method, run as one
provider operation for each stage, so the build can save each stage before the
next. Nothing in members' flows calls them until Slice 8.

The slice covers:

- Give each stage of the method its own operation: each Kontext edit, the
  layer-splitting model's run, and Slice 4's check. Each stage has one
  ComfyUI prompt and its own deadline. The build saves each stage's result
  before it starts the next, and resuming an interrupted stage reuses its seed,
  as for every operation today.
- Let the layer-splitting model's operation return several pictures, one for
  each layer, where today's provider reads one. Probe its loaders like any
  other model.
- Take the graphs from Slice 5's runner without changing a setting, so the app
  gives the comparison's result.
- Probe for every model the method needs. A missing model reports a missing
  dependency, as other workflows do.
- Record the workflow ID and version with each layer
  ([D69 and D70](../scenaria/design/README.md#project-guidance-and-runtime-direction)).

**Verify** On the loopback double, the graphs equal the runner's for the same
inputs. A stage that times out is marked interrupted while earlier stages stay
saved. A reply with several pictures is read whole. One trusted run on three of
Slice 5's concepts repeats their counted results.

### Slice 8: Build scenes from the concept

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 2, Slice 2a, Slice 3, Slice 4, Slice 6 and Slice 7
- **Risk:** data
- **Touches:** `apps/scenaria/worker/build.ts`, `apps/scenaria/worker/build-art.ts`, `apps/scenaria/worker/build.md`, `apps/scenaria/worker/concepts.ts`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/worker/layer-provider.ts`, `libs/scenaria/concepts/**`, `libs/scenaria/contracts/concepts.ts`, `libs/scenaria/contracts/jobs.ts`, `apps/scenaria/api/concepts.ts`, `apps/scenaria/api/http.ts`, `apps/scenaria/api/README.md`, `apps/scenaria/studio/home/http.ts`, `apps/scenaria/studio/home/Review.tsx`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/live/Live.tsx`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/hosted/links.ts`, `apps/scenaria/tests/build.test.ts`, `apps/scenaria/tests/layer-publication.test.ts`, `apps/scenaria/tests/concept-plan.test.ts`, `apps/scenaria/tests/concepts.test.ts`, `apps/scenaria/tests/hosted.test.ts`, `apps/scenaria/tests/journey-*.ts`, `apps/scenaria/tests/browser/**`, `docs/scenaria/journey-verification.md`

**Outcome** Build Scene splits the chosen concept into background, reels and
foreground with the picked method, wherever that method may run.

**Changes for members** In the local app, the plan lists Background, Reels and
Foreground, with no subject regions to draw, props to name or groups to make.
Build Scene shows the split's layers as previews and opens a scene whose
layers keep the concept's look. The symbols are cut only by the frame's inner
edge. Hiding the Foreground shows the frame and scenery. A concept with no reel
area stops the build at its start with a plain message. A frame that can't be
separated stays in the background, and Chat says so. The rail and glow flags
are gone, and a three-layer scene offers no single-layer Retry. The hosted app
keeps today's Build Scene and says why.

The slice covers:

- Record the build method in the frozen approval, as
  [Which build method a scene uses](#which-build-method-a-scene-uses) proposes.
  Hosted recovery accepts approvals of both methods.
- Propose the new breakdown in [the concept worker](../../apps/scenaria/worker/concepts.ts)
  and show it in concept review. Keep today's grid placement estimate, which
  the artist corrects.
- Run the method's stages from Slice 7 as build steps. Find the reel mask with
  Slice 4 on the method's picture without the foreground. Stop at once, with
  Slice 4's refusal, if none is found. Assemble with Slice 3, add the mask to
  the scene, publish the previews and initialize the scene. Retries keep
  today's limits of two for each step and six for each job, and vary the seed.
- Store each layer's coverage and the method's fills with the layer's
  artwork, so Slices 9 and 9a can run Slice 3's function again.
- Keep the artist's grid placement. Flag the reels when it doesn't fit the
  mask or fails the [pass rule](#the-reel-area).
- Keep an unseparated frame in the background, flag it and still initialize a
  scene that plays.
- Classify every behavior in Slice 1's record as kept, changed on purpose or
  dropped, and cite this plan for each drop. Ask the owner before dropping one
  this plan doesn't name.
- Update [the build notes](../../apps/scenaria/worker/build.md).
- Note in the pull request that this answers the gate on
  [guided-tours/7](guided-tours.md#slice-7-prompt-to-scene). That plan's
  revision is separate.

`Risk` is data because Build Scene writes new kinds of scene documents,
approvals and artwork records. Expect about 1,100 changed lines, the largest
slice. It can't be split without leaving concept review offering a plan that no
build can make.

**Verify** A synthetic build journey with the deterministic provider turns a
concept into a three-layer scene, stops at its start for one with no reel area,
and plays a scene whose frame stayed in the background. An approval made before
the slice still builds with today's method, and hosted recovery verifies both
kinds. Each behavior in Slice 1's record matches its classification. A trusted
run in the local app on at least three new concepts, one with objects over its
rails, uses only Scenaria's UI ([D48](../scenaria/design/README.md#first-milestone)).
It reports the difference at rest, the reel pass rule at rest and mid-spin,
whether the mask's edge matches the frame's inner edge by eye, and whether the frame is complete with the Foreground hidden and shifted, with
no gap, rough fill or leftover piece. The owner builds a scene from a new
prompt, compares it with the concept at rest, spins the reels, hides the
Foreground and drifts each layer.

### Slice 9: Refine a concept layer's edge

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 8
- **Touches:** `libs/scenaria/refinements/**`, `libs/scenaria/contracts/jobs.ts`, `apps/scenaria/worker/refinements.ts`, `apps/scenaria/api/refinements.ts`, `apps/scenaria/api/README.md`, `apps/scenaria/hosted/refinements.ts`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/studio/live/inspection.tsx`, `apps/scenaria/tests/refinements.test.ts`, `apps/scenaria/tests/refinement-routing.test.ts`, `apps/scenaria/tests/hosted.test.ts`, `apps/scenaria/tests/live-*.ts`, `apps/scenaria/tests/browser/**`

**Outcome** On a three-layer scene, Refine with Keep and Remove corrects the
edge of the Foreground, the Frame or the reel mask against the concept. The
result is one candidate for the whole scene, compared before the artist
applies it.

**Changes for members** **Refine** appears on Foreground, Frame and Runtime
reels in three-layer scenes. It is the repair for leaves stuck to a frame and
for a reel mask that is off.

The slice covers:

- The artist marks Keep and Remove on the concept, as on a prop today
  ([D16 and D49](../scenaria/design/README.md#creative-workflow)).
- A changed edge runs Slice 3's function again on the stored coverage and
  fills, so the layers behind take the concept's pixels wherever they now show.
  One edit can change several layers' artwork, so the candidate, its comparison,
  Apply and Undo cover all of them at once. Today's candidates cover one layer.
- A changed reel mask is checked against the [pass rule](#the-reel-area)
  before it can be applied.
- Hosted recovery verifies the new kind of candidate.
- The prop tools stay as they are for props.

Expect about 900 changed lines.

**Verify** On the synthetic scene, Remove marks shrink the Foreground and the
difference at rest stays within 1 level, because the layers behind show the
concept's pixels where the Foreground was. Keep marks restore the edge. A
corrected reel mask passes the pass rule at rest and mid-spin. Compare, Apply,
Undo and Restore Original change every affected layer together, and reopening
keeps both versions. Backup and restore verify a scene with such a candidate.

### Slice 9a: Fill a concept layer's hidden areas

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 8
- **Touches:** `libs/scenaria/refinements/**`, `libs/scenaria/contracts/jobs.ts`, `libs/scenaria/provider/**`, `apps/scenaria/worker/refinements.ts`, `apps/scenaria/api/refinements.ts`, `apps/scenaria/hosted/refinements.ts`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/studio/live/inspection.tsx`, `apps/scenaria/tests/refinements.test.ts`, `apps/scenaria/tests/hosted.test.ts`, `apps/scenaria/tests/live-*.ts`, `apps/scenaria/tests/browser/**`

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
- The candidate, its comparison, Apply and Undo work as in Slice 9, and hosted
  recovery verifies it.

Slices 9 and 9a share refinement files, so build and merge them one at a time.
Expect about 700 changed lines.

**Verify** On the synthetic scene, a fill of a frame gap changes only hidden
pixels, and the difference at rest doesn't change. With the Foreground hidden,
the filled gap shows no hole or leftover piece. Compare, Apply, Undo and
reopening work, and backup and restore verify the candidate.

### Slice 10: Retire painting layers from words

- **Status:** authorized on Dec 25, 2026
- **Merge:** after testing
- **Depends on:** Slice 8
- **Gates:** the hosted app no longer builds scenes with today's method, as
  open question 6 decides
- **Touches:** `apps/scenaria/worker/build-art.ts`, `apps/scenaria/worker/directions.ts`, `apps/scenaria/worker/refinements.ts`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/hosted/refinements.ts`, `apps/scenaria/hosted/recovery.ts`, `libs/scenaria/provider/**`, `libs/scenaria/assessment/**`, `libs/scenaria/refinements/**`, `libs/scenaria/concepts/**`, `apps/scenaria/tools/trial-requests.ts`, `apps/scenaria/tools/trial-props.ts`, `apps/scenaria/tools/trial-layers.ts`, `apps/scenaria/tests/**`

**Outcome** Code that only painting layers from words used is removed. Saved
scenes, their artwork and their history stay, and backups still verify.

**Changes for members** On scenes built before Slice 8, retrying the
background, the frame or a prop's painting, Regenerate frame and Regenerate
entire background say the method is no longer available, as any retired
workflow does ([D70](../scenaria/design/README.md#project-guidance-and-runtime-direction)).
Those scenes still open and edit, and their props keep the prompted and drawn
changes. A plan approved before Slice 8 and never built must be approved again.

The slice covers:

- Remove the graphs of the background and layer painting workflows that only
  Build Scene uses, and the word splits that only feed them. Remove
  painted-frame fitting, rail restoring, the rail gap and restored-rail flags,
  and the prop repairs that only painted props use.
- Keep each removed workflow's ID and version known as retired. Backup and
  restore verify historical jobs against it, and a retry of it gets D70's plain
  message instead of an error. Today, verification and retries fail on a
  workflow the provider doesn't know.
- Remove the trial runners and scoring code that measure painted frames and
  props, and Slice 5's baseline, once its record is merged. Git history keeps
  them.
- Keep anything another tool still imports, such as the direction parser if
  the picked method uses it. Trace each removal by its imports.

Most changed lines are deletions.

**Verify** Every suite passes. A scene built before Slice 8 opens, edits and
shows the plain message on a retired retry. Backup and restore verify a
database whose history holds jobs of every retired workflow. The tour sample is
unchanged.

## Later work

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
- **Running the layer-splitting model at the concept's full size.** It failed
  at 1152 × 672 px.
- **Checking the reel area on the concept itself, while generating it.** The
  exploration ran the key-color edit only with the foreground removed, and a
  foreground over the frame could block or clip the area. It would also make
  concept generation a job of two steps.

## Risks

- **Twelve concepts are still few,** and all come from one concept recipe. The
  comparison names its awkward cases, and the owner's verdict decides. Slice 8
  adds a trusted run on new concepts.
- **Automatic wording is weaker than hand wording.** On four fresh concepts
  only one was clean. Slice 5 measures this with fixed fallback wording, and
  the mix doesn't depend on wording to find objects.
- **The reel mask can be off.** The owner noted it on four of eight scenes, and
  on the shrine leaves crossed the frame's inner edge. The pass rule checks how
  the symbols are cut, not whether the mask matches the frame, so Slices 5 and 8
  also judge it by eye. Slice 9's Keep and Remove correct it.
- **The frame can be incomplete behind the foreground,** as on the fjord and the
  shrine. Slice 5 marks it, Slice 8's trusted run checks it, and Slice 9a's Local fill repairs
  it. The mix may complete it better, as the layer-splitting model did on the
  candy scene.
- **Hidden areas can be wrong.** One wall needed three extra tries, and trying
  again may repeat a fault because Kontext's seeds barely differ. Until
  Slices 9 and 9a merge, a finished scene can't be corrected (open question 9).
- **Edges can halo when a layer drifts.** Slice 3 solves soft-edge colors so the
  layer behind stays clean. Slice 5 judges drift at actual size.
- **The layer-splitting model doesn't fit in 12 GB.** It took about 130 s and
  may swap with the FLUX models on a busy machine. Slice 7 saves each stage, so
  a stall loses one stage, and its gate asks the owner before adopting the
  model.
