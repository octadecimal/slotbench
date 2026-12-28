# Build Scene worker

Route `build` jobs to `buildHandler(db, artworkRoot, currentApproval)`.
Pass the same guard to `buildResolver` and dispatch through
`layerProvider`. Keep the original decision through settlement so staged
files publish only with a running claim for the current frozen approval.
An approval that names a way to split the concept goes to `splitHandler`
instead, in [split-build.ts](split-build.ts). One without it paints each layer
from words, as described under [Build and review](#build-and-review).
Before dispatch, a probe can block a reserved job. `reservedApproval`
checks the unexpired reservation and frozen plan before it posts a stop.

## Splitting the concept

Splitting a concept requires explicit grants on both the worker and the API.
The worker's grant is `splitConcepts` (default off; decoupled from
`localMaterialRouting`, and disabled by `localControl` for the material trial).
The API's grant is `checkModels` (local app) or `splitConcepts` (hosted
private-dev opt-in, default off). When splitting is on, builds without a
method are refused.

Confirmation freezes the method and pins its workflows in the checkpoint, a
`SplitProgress` from [the splits library](../../../libs/scenaria/splits/index.ts).
Each model stage is one saved step:

| Stage | Combined | One pass | Step by step |
| --- | --- | --- | --- |
| Splitting the picture | First | First | |
| Taking off the objects | Then, once for each named object the split left behind | | First, once or twice |
| Finding the reel area | Then | Then | Then |
| Taking off the frame | Last, if the split left the frame behind | | Last |

[stages.ts](../../../libs/scenaria/splits/stages.ts) plans the stages and works
on their pictures, for this worker and for the trial runner in
[trial-layers.ts](../tools/trial-layers.ts). The checkpoint's `planned` holds the
stages still to come, each with its words. They are saved before the first stage
runs and again after each one, because only the finished split shows which
objects and whether the frame are left. After a stage, the worker saves the
model's own pictures and every picture that the later steps need, and names them
in the checkpoint. So a build that was interrupted never runs a finished stage
again.

- **Left behind.** `filledSides` looks at the split's Foreground. A named object
  is taken off only when little of the Foreground stands on its side of the
  picture's lower half. Something else there, such as a pillar, also counts, and
  the object then stays in the background. When `hasForegroundBoard` sees that
  the split returned a reel board in Foreground (whole, shifted, disconnected
  into columns or cells, or sharing a layer with side objects), named side
  removals still run so overlapping objects keep their pixels when the board is
  cleared. The edit gets the concept itself, because the split can hold a part
  of the object already.
- **What a removal takes.** `removeLeftover` takes only what changed on the object's
  own side, and leaves a change higher up there alone. What else the edit changed
  doesn't matter for the size an object needs. The Foreground gets the part that looks
  different without the object. The strip around it that looks the same only fills the
  layers behind, where it can't cover a symbol. A large hole over the opening stays
  open in the Foreground for the same reason. Where the edit shows more of the frame's
  outer edge, the Frame gets it. Behind the frame, the colors of the scenery around it
  replace the object.
- **Copies.** `dropCopies` leaves out each piece of the Foreground that shows the
  same as the background and frame behind it. A see-through part is judged by itself,
  and a piece whose own color differs stays, however thin or faint, even when it is
  lighter in one half and darker in the other. The limits sit
  between the copies and the real pieces of the [saved splits](../../../docs/scenaria/journey-verification.md#cleaner-layers-for-combined--26-december-2026).
- **Scenery in the opening.** Once the reel area is known, `clearOpening` moves
  solid pieces of the Foreground that lie wholly inside it to the background, where
  they can't cut the symbols. When a split returns a reel board in Foreground
  (whole, shifted, disconnected into columns or cells, or asymmetric, spanning
  most of the available opening after protecting outside artwork and removed
  objects), `clearOpening` moves only the board's pixels inside the opening and
  any attached board sliver behind the reels while keeping non-board art outside
  the opening, overlapping objects continuing from outside the opening (in both
  One pass and Combined), and unblurred removed-object overlaps (including
  low-contrast overlaps, while clearing adjacent soft board illumination) in
  Foreground. Splits without such a board behave identically to before: what
  reaches over the edge stays, however little, and so does what fills a side
  where a named object stands or what a removal took off. A named object that
  stands in front of the opening in the concept is meant to cover part of a
  symbol there.
- **Older builds.** A checkpoint without `planned` began before these rules.
  It keeps the words it was read with then, runs no extra removal and keeps its
  copies, so it ends as it would have ended.
- **Models.** Before the first stage the worker checks every workflow the method
  pins, then each stage's own before it runs. A missing model stops the build
  and Chat names it.
- **Retries.** Each stage has two and the job six, each with a new seed. An
  interrupted stage keeps its seed. When none is left, Chat says that the model
  didn't return pictures that can be used.
- **No reel area.** `ReelAreaRefused` stops the build with its own reason. The
  worker never changes the method. The editor offers the choice. Only when
  Combined took an object off first does it ask once more, with the picture from
  before that, which the checkpoint keeps as `pictures.before`. The clean
  picture goes first, because an object over the opening leaves a gap in the
  reels behind it.
- **Lost pictures.** A saved picture that is missing or damaged stops the build at
  once, because another try would only read it again. So does a checkpoint
  without the method's workflows or the pictures of its finished stages.
- **Previews.** While a stage runs, `result.pictures` names what the finished ones
  made: the picture without the objects, then the reel area.
- **No separate frame.** The frame stays in the background, the build flags it,
  and the scene still plays.

The last step runs `splitLayers`, then saves the layers, the scene and the build
result together. `result.split` is a `SavedSplit`: the method, the time,
the concept, exactly what `splitLayers` was given and the pictures it returned. Each layer's
artwork record names it in `settings.split`. The background's record also holds
the pictures it was given, so backup and restore carry them. The scene's
`grid.maskId` is the reel mask. It also marks a split scene, where the server
refuses to change one layer's artwork alone.

### Splitting again

A `splitAgain` job runs the same stages with the same rules and retries on a
finished scene's concept, with new seeds. Its last step saves the layers and a
`{ kind: 'split', split }` result, and never changes the scene. Whatever needs
every finished split reads `savedSplits` in
[the jobs library](../../../libs/scenaria/jobs/index.ts), which has the build's
first.

### Correcting an edge

A `repairSplit` job changes one layer's coverage, or the reel mask, from the
artist's Keep and Remove marks. [repair.ts](../../../libs/scenaria/splits/repair.ts)
turns the saved `input` and the marks into a new one, and `splitLayers` makes
every layer again. No image model runs, so the hosted worker does it too. A mask
that would show a gap beside the reels stops the job, as in a build. So does a
reel area in parts, with a new hole, or out through the Frame, which
[reel-area.ts](../../../libs/scenaria/splits/reel-area.ts) checks. It first drops
the scraps that a stroke leaves along an uneven edge, and never undoes a mark. A
split without a Frame doesn't tell where the frame is, so only the first two are
checked there. A Frame that is closed around the reel area lets nothing past it.
Where leaves hide part of one, or a rail is under 6 px wide, a narrow way out
can pass. The limit is that of the split itself, also after other corrections. The
`{ kind: 'repair', of, layer, repaired }` result names the split it corrects, and
`repaired` has the form of a split. `savedRepairs` reads them. Each repair saves
its own reel mask file, even when the mask is the same, because `grid.maskId`
tells which layers a scene shows.

### Filling a hidden area

With `fill: true`, a `repairSplit` job paints what something in front of the
Background, the Panel or the Frame hides. A split-enabled worker does it. The
first step finds the marked pixels that the scene at rest doesn't show, with
[fill-area.ts](../../../libs/scenaria/splits/fill-area.ts), which the studio and
the API use too. It pins the workflow and the request in the checkpoint. The
second runs the model, and [fill.ts](../../../libs/scenaria/splits/fill.ts) puts
its picture into the saved `input`, only in those pixels. `splitLayers` then makes
every layer again.

- The Background and the Panel use Local fill's graph, `flux-layer-fill/v1`, on
  the layer with everything behind it.
- A Frame uses Kontext, `flux-frame-fill/v1`. Local fill paints scenery or the
  object there. Kontext sees the Frame alone on gray, without what it has at the
  marks, and completes it. Where it leaves the gray, a gap stays. A plain Frame of
  the same middle gray could lose a part that way. The request names the frame
  without what the concept's text says covers it or stands before it.

A fill changes the hidden pixels under the brush and no other. Its edge is soft only
on the inside.

The model's picture is matched to the shade around the area. Behind the
Foreground's soft edge a fill takes only colors that keep the scene at rest within
one level, so a thin line of the old edge can stay. A result that changes less
than 5% of the marked pixels stops the job and saves no candidate. When a Background
gets a [smooth patch](../../../libs/scenaria/assessment/README.md) that it didn't have,
Chat says so with the candidate. Each request
has a new seed. The result is a repair with `fill: true`, and the model's own
picture is saved as artwork `split-fill`, which the layers' records name.

## Build and review

Without a way to split, confirmation pins `flux-scenery/v1` for the clean background and
`flux-artwork/v2` for the frame and props. The private checkpoint holds
the prompt from the approved concept's immutable artwork record.
Approved regions register the layers and exact runtime grid.

The image model paints whatever a request mentions, including objects it
is told to leave out. [directions.ts](directions.ts) therefore splits the
concept prompt into a setting, a frame finish and one object per side, and
each request receives only its own part:

- The background gets the setting. Props, frame geometry and layout notes
  are removed.
- The frame gets its material and ornament, plus the opening aspect and the
  position and thickness of each of the four rails.
- A prop with an object gets that object and the art style, on a plain studio
  backdrop. It doesn't get the setting, which brings scenery back behind the
  object. A matched pair such as "two statues, one at each side" becomes one
  statue in each prop request.
- A prop with a default name and no described object asks for a concrete
  keepsake and does get the setting, as its theme. The first is a freestanding
  ornament and the others are lidded vessels. The image model can't choose a
  subject itself.

One rule decides each split. An object or frame leaves the setting only when
the words clearly name it and its place, such as "at each side", "on the left"
or "flanked by twin tigers". A full sentence works too: "On the left, a red fox
sits on a rock" names "a red fox on a rock". A counted pair such as "with two
statues" also counts. Everything else stays in the setting as written, so an unclear prompt
can put an object in the background, but it doesn't give a prop half a phrase or
drop scenery. [The corpus](../tests/directions.test.ts) records what each
kind of wording does.

A name set in **Edit plan** replaces the object that its prop paints. It
doesn't change the background, so an object mentioned without a position is
still painted there. To move it out of the background, say where it goes in
the concept prompt.

Two kinds of wording reach no layer. Notes about the layout or the game, such
as the grid size, are left out. So is a sentence that only says what to avoid,
such as "No arch and no doorway" or "No clouds", because naming an unwanted
object can make the image model paint it. When such a sentence goes on to
describe the scene, as in "No clouds, warm marble arches", all of it stays.

Known limits:

- The parser knows a fixed English vocabulary of places, object parts and
  adjectives. Other languages and unknown places stay whole in the setting.
- A side holds one object. With "a skull and a raven on the left", the raven
  becomes the prop and the skull stays in the background.
- An object in motion, such as "a lion on the left jumping through a hoop",
  stays in the background. So does one that a sentence places far away, such as "a
  castle stands in the distance". "A lamp with a mountain in the background" names the
  lamp.
- "A sphinx and a falcon" that only flank the scene stay in the background,
  because nothing says which side each is on.
- After words about what to avoid, a single word such as "fog", or a clause with
  "or", counts as one more thing to avoid.
- "A courtyard and a golden frame" and "a gold-and-lapis frame" leave the frame
  in the setting. "A courtyard with a golden frame" works.
- Few verbs are recognized for how an object rests. "A wagon wheel leans on the
  right" keeps "leans" in the prop's description.

The worker saves the opaque plate first, then the frame and props.
`buildPreview.previews` lists their image IDs in that order. The final
asset, initial revision, `build` result and progress commit together.
Registration checks protect the opening and grid and can flag potential
rail gaps or tight lighting. The worker reports findings in Chat and keeps
the concept available for a whole-scene or focused comparison.

Each operation has two retries and the job has six retries total. Retries
keep the workflow and vary the seed by retry count. Resuming an
interrupted dispatch reuses its seed. An unsupported or missing build
checkpoint blocks before sampling. A stopped build retains any saved
previews. Use Edit Plan and confirm a corrected plan for a fresh build.

Artwork records retain the final prompts, seeds, generated RGB,
registered masks and separate glow and shadow files. Keep strokes are
limited to the generated source bounds, including after Apply or a
recolor. A completed editable scene is required for an element retry.

## Artist-directed repairs

Retry a flagged layer with the saved operation or choose an applicable
method. Local fill (`flux-plate/v6`) and Regenerate entire background
(`flux-empty/v2`) use the approved concept to guide plate repairs. Local fill
uses the initialization receipt for the opening only if the project, scene,
concept, dimensions and ordered removal rectangles match. Otherwise it
uses the frozen removal mask. The worker can report a full opening fill,
smooth patches, repaired texture or uncertain seams.

Extraction and reference-guided generation remain available for flat
artwork. The frame inspector compares all four rails with the approved
reference and flags a rail gap or restored rail pixels. The artist can
compare an explicit retry candidate at the current placement and choose
whether to apply it. That preserves the current selection while the
artist inspects the result and observes the current locks at Apply.

## Synthetic verification

In `apps/scenaria`, run `npm run build:scene` and
`node --test tests/build.test.ts tests/split-build.test.ts tests/split-stops.test.ts tests/split-repair.test.ts tests/split-fill.test.ts tests/layer-publication.test.ts`
with Node 24. To save the concept, registered composition, edited
composition and review JSON, set `SCENARIA_BUILD_PROOF` to an existing
empty test directory. The fixture uses the actual layer processor and
synthetic sampling and segmentation rasters with temporary SQLite and
the private artwork store.

## Generated image assessment

These historical results are from the former extraction-first path.
Ran the slice 17 checks offline on the saved 960 × 544 Harbor and Desert
images from the [layer engineering runs](../../../libs/scenaria/provider/layer-proof.md).
The comparisons below use the recorded visual observations from those runs.
Human comparison of flags and misses remains open.

Replayed the worker's plate check on the saved outputs using the original
frame and two prop crops. Both independent plates passed. Both concepts
were blocked when copied exactly, brightened by 17 levels, darkened to
70%, or scaled to 47%, 40% or 30% with 69 added to each channel. These
controls rounded and clamped RGB to bytes and preserved alpha. Each kept
every measured strong contour in all three crops. **All six visually
poor reconstructions also passed the copy check.** With the worker crops,
only the full-denoise plates had seam flags, at the Harbor kettle and
Desert cactus. The tight Harbor repair retained 162 of 163 strong edge
pairs inside the opening and triggered an advisory there. Its scenery
illustrates why this warning cannot establish that symbols remain. The
seam counts below use the historical removal rectangles.

- With the actual frame and prop crops, both independent plates produced
  three occlusion reminders each and no other findings. Using the broad
  removal rectangles instead added a possible seam at the Desert frame,
  where the engineering notes describe continuous paving.
- Both early full-denoise plates triggered seams at all three broad
  rectangles. After interpolation, Desert had two seam warnings and
  Harbor had none despite its stretched boards. Tight repairs triggered
  only one seam at the Harbor duck. Neither faint frame outline triggered
  a residual warning. No plate had a hole.
- The four prop cutouts each returned one uncertain finding without a
  reference mask. They did not isolate the kettle fringe or cactus sky
  color. Original, guided and regenerated frames all cleared the 5 × 3
  grid check. That check missed the missing rail material outside the
  opening in both originals and the regenerated Harbor frame.
- Assembled each independent plate with both lit props, the test grid
  and first the extracted frame, then the guided frame. Each comparison
  against its concept returned 31 differences and one uncertain overflow
  region. The largest changed component shrank from 72,156 to 66,558
  pixels in Harbor and from 192,054 to 186,207 in Desert. These broad
  differences include changed scenery and cannot confirm a rail repair.
