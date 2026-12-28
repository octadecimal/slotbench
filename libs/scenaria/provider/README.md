# Concept generation in the worker

Configure `createComfyProvider(origin)` with one trusted, private ComfyUI
origin in the worker. Keep that origin and the graph out of API inputs.
There is no alternate provider. The ComfyUI connection, upload, single-submission
execution, WebSocket progress observation, and BiRefNet background-removal
workflow live in [`libs/shared/image-host`](../../shared/image-host/README.md);
this package pins Scenaria's workflows, local pixel processing, and limits
(up to 4 PNG pictures, 8 MiB per file, the `scenaria_` prefix, and its timeouts).
The adapter supports the shared
[`ImageOperations`](../contracts/operations.ts) interface.

1. Use `selectConceptWorkflow()` for new work. For a rerun pass the saved
   workflow. Call `await provider.probe(workflow, signal)` before dispatch.
   Dispatch only when `ready`. Wait on `offline`. For `unknown_workflow`
   or `missing_dependency`, retain the artwork and warn the artist.
   The compatibility method `available` returns true only for `ready`.
   Only after an explicit upgrade choice call
   `selectConceptWorkflow(recorded, 'latest')` and probe again.
2. Call `runOperation(provider, input, signal)` once. The worker validates
   the returned concept against the request. Store `result.png` privately
   with `result.provenance`. Direct callers of `provider.runWithProvenance`
   still receive `{ result, png, provenance }` from one submission.
   PNG metadata may contain the graph and prompt. Use `result.rgba` for
   pixel work. The record keeps verbatim text, optional composition
   instructions, actual seed, dimensions, model, settings and workflow.
3. Handle `ProviderError.kind` in the worker. An unavailable workflow
   was never dispatched. A failed operation was rejected, reported an
   execution failure, refused the output download or returned invalid
   pixels. A lost reply, timeout or transient download error (HTTP 408,
   429 or 5xx) interrupts the attempt. Generation may still be running
   or already complete. Never automatically resubmit it.
   Cancellation stops polling and discards late output. It leaves the
   shared ComfyUI queue alone.

## Curated workflows

[`flux-concept/v1`](workflows.ts) uses ComfyUI 0.25.0 core nodes and
the single-file FLUX.1 dev FP8 checkpoint `flux1-dev-fp8.safetensors`
in the configured checkpoints directory. Provision it separately on the
trusted host. No custom nodes, external inference or downloads are needed
by the adapter. The workflow uses Euler with the simple schedule, 20 steps,
guidance 3.5, CFG 1 and full denoise. It is the default concept workflow of
the hosted app, and of the local app when `SCENARIA_GUIDED_CONCEPTS=0`.
A new graph or settings change needs a new version and a trusted run.

[`flux-concept/v5`](workflows.ts) is what the local app gives a new concept. It
has the model and settings of v2, a guide with five reel strips and no rows, and
words that ask for an ornate surround. v3 and v4 were compared with it and are
not chosen by any setting.

[`flux-concept/v2`](workflows.ts) is the guided concept workflow that the hosted
switch chooses.
It uses the same FLUX.1 dev FP8 checkpoint together with
`flux1-dev-controlnet-union-pro-2.0.safetensors` in `controlnet`, Canny
edge detection (`0.1`/`0.3`), guidance 4, ControlNet strength `0.45` from
step `0` to `0.5`, and no cutout. It uploads the immutable `1152 × 672`
flat-gray 5×3 grid guide (`frame` `560 × 360` at `296, 150`; `opening`
`528 × 328` at `312, 166`) and requires no redesign or split permission.

This text-only workflow rejects nonempty references. Each text field is
limited to 8,192 UTF-16 code units. Each side must be a multiple of 16
from 16 through 2,048, with at most 1,572,864 pixels. JSON replies are
limited to 512 KiB and the single PNG to 8 MiB. The default deadline is
five minutes, with a five-second probe and a bounded native decode.

## Verification

In `apps/scenaria`, run `npm run build:libs` and
`node --test tests/provider/concept.test.ts`.
The tests use only a loopback HTTP double and synthetic pixels.

On an authorized machine outside CI, set `SCENARIA_COMFY_ORIGIN` in the
process environment, run `npm run build:libs`, and run
`node ../../libs/scenaria/provider/smoke.ts` once. It checks
for an idle queue, submits an original tea-garden prompt, verifies the
record and prints the temporary PNG location. Inspect the blue teapot,
ornate frame and copper ornament. ComfyUI retains its normal output and
history. Keep both copies outside Git and never publish the service or
its history. The smoke run does not start or stop any service.

## Layers and revisions

Use a worker-scoped `createComfyProvider(origin, { resolve })`. The trusted
async resolver receives the parsed operation and cancellation signal. Check
project ownership, file identity and decoded dimensions in the worker, then
return the full, opaque RGBA `source` for `sourceId`. Never accept a path,
graph, URL or model from a job. Supply these extra fields as applicable.

- For a frame, return `opening` in source coordinates. It must fit the crop.
  The final opening stays transparent even after Keep strokes.
- For refinement, return `prior: { sourceId, maskId, region, alpha }` with
  matching IDs, original source rectangle and one coverage byte per pixel
  in that rectangle. Keep the full unmasked source for later expansion.
  Brush coordinates are continuous source pixels. Later strokes win.
- For prop redesign with `flux-variant/v4`, supply the same `prior` structure
  from the frozen design input. Its region must equal the requested crop.
  Missing, empty or mismatched coverage fails before upload.

Throw `ProviderError('failed', ...)` for a deterministic resolver rejection
such as an invalid source ID. Unexpected resolver failures, including
database contention, are treated as unavailable before upload. Missing
resolver configuration and mismatched operation and workflow IDs fail
validation. Unknown recorded versions remain blocked by the worker probe.

Use `selectLayerWorkflow(kind, recorded?, 'latest'?)` with an operation kind,
or `'reconstruct'` to select localized inpainting. Omit the last argument
unless the artist explicitly chooses an upgrade. Probe the saved version.
A plate-first build explicitly records `flux-scenery/v1` for `inpaint` and
`flux-artwork/v2` for `regenerate`. Pass each recorded workflow to the
selector. Without a recorded workflow the selector keeps the reference-guided
defaults, including Local fill under `reconstruct`. A rerun retains its
recorded strategy and version.

Dispatch once with the worker's `runOperation`. Its validated `result.layer`
contains the original provider PNG, operation, processing versions, any
sampler settings and actual seed, plus the registered variant when present.
The provider's direct `runLayer` also exposes these through separate
provenance, PNG and variant fields. Never submit both. If the pre-upload
recheck finds a missing dependency, the adapter throws a `ProviderError`
with kind `missing_dependency`. Block the job before dispatch and retain
completed previews. Temporary outages return `unavailable` and definite
upload rejections fail. Never automatically resubmit an interrupted prompt.

| Kind | Workflow | Processing |
| --- | --- | --- |
| extract | biref-cut/v4 | BiRefNet-general on the source crop, with recovery for interrupted ornament and molded frames |
| refine | guided-mask/v2 | Sample Keep and Remove strokes at pixel centers over prior coverage |
| reconstruct | flux-plate/v6 | Masked sampling with supported lines and smooth lighting across open gaps, denoise 0.48 |
| inpaint (split layer) | flux-layer-fill/v1 | The same sampling and smooth guide with the caller's words, denoise 0.48. Returns the model's own picture |
| inpaint (split Frame) | flux-frame-fill/v1 | Kontext edit of the source as it is, guidance 2.5. Returns the model's own picture and needs the `localConceptLayers` grant |
| inpaint | flux-empty/v2 | Full reference-guided generation, denoise 0.78, can change exterior scenery |
| regenerate (repair) | flux-variant/v1 | Full-color reference at 512 long side, guidance 3.5 and denoise 0.68 |
| regenerate (unmasked reference) | flux-variant/v2 | Desaturated reference at 512 long side, guidance 4 and denoise 0.74 |
| regenerate | flux-variant/v4 | Isolated prop at 768 long side, guidance 4, denoise 0.74, then BiRefNet-general and support recovery |
| regenerate (loopback opt-in) | flux-control/v1 | Canny edges at 0.1/0.3, guidance 4, full denoise, control strength 0.7 through 80% of sampling |
| regenerate (local test) | flux-kontext/v1 | Reference latent at the planned render size, guidance 2.5 and full denoise |
| inpaint (explicit) | flux-scenery/v1 | Empty latent at scene dimensions, opaque output from written scenery direction |
| regenerate (explicit) | flux-artwork/v2 | Empty latent at 768 long side, segmentation, registered frame cleanup and a prop silhouette check |

The workflow version pins local processing as well as the ComfyUI graph. The
registry accepts the versions listed above. Retired versions fail the workflow probe.

Only a trusted local test can opt into the two redesign experiments with
`createComfyProvider(origin, { resolve, localRedesign: true })` and an explicit
workflow. Normal selection stays on v4. Both share its registered guide,
prompt suffix, 768-pixel long side rounded to multiples of 16, segmentation,
support recovery and linked effects. Both sample an empty latent.

Desktop discovery confirmed the trial's `flux1-dev-fp8.safetensors` checkpoint.
Control pairs it with `flux1-dev-controlnet-union-pro-2.0.safetensors`.
Kontext uses the checkpoint's CLIP and VAE outputs and samples with
`flux1-dev-kontext_fp8_scaled.safetensors` through `UNETLoader` at default
precision. Desktop has no standalone text encoder or matching standalone VAE.
Unlike the trial, v1 omits `FluxKontextImageScale` so the reference and
generated RGB share the planned dimensions. No regional mask is applied.

Both probes check the selected method's loader menus and file inventories.
Missing dependencies, including discovery HTTP 404s, block before upload.
Transient discovery outages wait. Run `npm run build:libs` and
`node --test tests/provider/redesign.test.ts` for the synthetic HTTP
and queue checks. These checks do not assess image quality.

Both plate-first workflows still require resolver validation of the approved
source. They send the worker's final prompt verbatim and use full denoise
with an empty latent. The worker's frame and prop prompts describe a single
isolated subject against a plain background. The provider uploads no raster.
Scenery preserves the approved removal regions in the operation record and
returns the whole generated plate without compositing or repair.

Artwork segments the generated image and resizes its RGB and coverage
separately. The output matches the approved source-space crop and retains
unmasked generated RGB for later Keep strokes. The pre-release implementation
uses revised local processing under the existing `flux-artwork/v2` and
`guided-mask/v2` workflow IDs. Recovery of a missing prop support requires
sustained side edges, top and bottom contours, contact with the existing matte,
and surface color distinct from a darkening of the backdrop. Existing coverage
on both flanks or below the gap protects openings. The provider can continue a
short interruption in the contour when the intervening RGB agrees with the
adjoining surfaces. A neighboring cast shadow can also expose an earlier
material edge along the bottom contour. Recovery follows the visible surface
from the existing matte, including over projecting feet. It leaves backdrop
openings, darkened backdrop, and detached pieces clear. A neutral darkening
of 8–48 green-channel levels counts as backdrop when the other channels
closely match the same dimming. Slight dimming requires a closer color match
to preserve pale highlights. Dark grooves and inlays can still be material
when connected. Very dark neutral shadows can be ambiguous. The provider
records how many pixels it restores during artwork registration. In a bounded source, the
centerline of a Keep mark can select the missing support. The mask graph
subtracts overlapping Remove marks from the result.

Frames measure the generated silhouette and the four inner rail contours.
Both RGB and matte use the same
piecewise fit to the approved crop and opening. The matte clears the measured
backing between the rails before the final opening punch. Neighboring traces
filter isolated contour changes. Clearance for continuous ornament can move
the straight rails by up to one twentieth of the shorter opening side,
rounded and bounded to 2–12 output pixels. The opening clips any remaining
protrusions. Frames with unmeasurable geometry or rails that would stretch
more than four times their whole-frame scale return a failed artwork result
so the worker can request a fresh seed.

Artwork v2 can clear connected backing around the opening when nearby
scanlines agree on an adjacent change from panel to rail material. Strong
brightness changes and the available rail depth limit the search so a
neutral bevel remains visible. When coverage changes, v2 measures the rails
again and fits RGB and matte together using the revised opening. The cleanup
preserves unmasked RGB and the approved opening. For props, v2 checks the
main half-opaque connected component at render size. It requires a visible span of at least one
quarter of the longer canvas edge and rejects competing components or a
nearly filled canvas. A failed check is a definite artwork failure eligible
for a fresh seed.

Props receive separate shadow and glow masks. The original
PNG, actual sampling dimensions, model, segmenter, seed and settings are
available in layer evidence for artwork. Both workflows use existing installed
nodes and weights.

Local fill v6 (`plate-v8`) can retain scenery visible through the approved
reel opening. The worker supplies the opening separately. Inset all four
sides by one seventh of the shorter side, rounded up, with an eight-pixel
minimum. Always mask every prop. Reject a remaining area smaller than
16 × 16 or less than half visible. A strong contour spanning six rows
can indicate a painted symbol. If the only obstruction is a small
contour touching an edge, trim one eighth of the inset's shorter side
from that edge and check the smaller area once more. If both left and
right edges have small intrusions, bound their vertical spans separately
by the same margin. Trim both sides once and repeat every check on the
remaining center. Allow two broad
horizontal transitions, such as a horizon and a shoreline, if separated
by more than 16 rows and more than one eighth of the inset height.
Closely spaced or repeated bands suggest rails. When these checks fail,
fill the whole opening and flag it for inspection. The checks can miss
faint symbols or mistake complex scenery for artwork.

Record `approvedOpening` and `preservedInterior` in processing settings
when the worker supplied the opening. A null interior indicates fallback.
Split only the temporary mask. The request and both inspection lists
keep the original frame and prop ordering. Use the retained span's mean
lighting by row to carry horizons across open gaps, and borrow only
bounded fine detail from the clear part of that row. Flat scenery gets
no artificial grain.

A fallback rectangle can span a fully masked row or column or reaches a corner of the canvas.
A single remaining donor can otherwise stretch a cut edge across the
whole gap. Keep the earlier seam treatment on runs with retained strips
under eight pixels wide. On the other runs, solve the light
field across the union of affected gaps, keeping exterior pixels fixed.
Anchor adjacent rows or columns where a brightness step of at least
16 levels has the same sign in every donor strip at the ends of the
actual masked run. Two-sided gaps need at least eight pixels per side.
One-sided gaps need the full strip length. Mark the remaining
diffused areas uncertain and exclude their unsupported projections from
the sampler check.

For each removal rectangle, compare adjacent rows and columns in the nearest 8 to 20
retained pixels on each side. At a canvas edge, require a continuous
run a quarter as long as the gap, rounded up and bounded to 16–96
pixels. Divide it into consecutive strips at least eight pixels wide.
Trim the outer fifth of each channel's differences at each end of the
sorted samples. Look for brightness steps of at least 16 levels on
one strip. Reject strong channel changes that reverse or fade below
eight levels on any other strip.

Continue lines only with matching steps at least four pixels apart and
at least two matches per conflict on that axis. An unsupported axis
can contribute gentle lighting changes only. Subtract the local
profiles, smooth the remaining light within the rectangle at several
scales, then restore the lines. Use this same evidence when evaluating
sampler bands. Where an adjacent removal or narrow strip blocks the
comparison, or neither axis qualifies, keep the initial directional guide for that gap.

The graph replaces
the worker's stock exclusion phrase with a positive instruction to continue
the surrounding surfaces, lighting, horizon and texture. It retains the
scene description. The operation records the original text for replay.

Each gap uses only contiguous strips outside the approved removal union.
Interpolate colors across rows and columns, favoring agreement between
opposite sides. At the join, continue the local gradient or a short,
low-amplitude repeating texture. This avoids mirroring entire objects.
Compare directional bands with the two projections separately. Keep
supported structure and suppress unsupported stripes. Estimate the local
color shift in an 11 × 11 window restricted to the mask. Retain small
lighting changes and bounded fine detail, attenuating both when the
sample disagrees with the guide. Fade these contributions in over twelve
pixels using the shortest horizontal and vertical path to retained pixels
across the whole mask. Smooth competing projections along inside corners
while keeping the first masked pixel fixed. When one strip has fewer than
eight pixels and its opposite has at least eight, use the longer one for
the interior color. If neither reaches eight pixels, use that axis only
within the twelve-pixel seam. Defer its contribution until after filling
the interior from the other direction or from supported neighboring runs.
Use neutral gray where neither supplies evidence. Keep the original
exterior byte-for-byte and preserve sampler holes for rejection. With
no exterior use the sampler and flag every region.

Both inspection lists use zero-based removal indices. `uncertainRegions`
flags unsupported bands, pixels without a direct row or column anchor,
a lone strip of fewer than eight pixels, opposing strips differing by
at least 24 levels when one is under eight pixels,
or local mean drift of at least 48 levels in any channel. It also flags
blocked continuations, repeated local conflicts and distant edges lacking
local support. Conflicts and distant edges must span at least four pixels
to trigger inspection. Distant edges never supply color.
`repairedRegions` flags rectangles where more than 5% of pixels changed
by at least 24 levels in a channel from the decoded sample. Compare
perspective lines, lighting, texture and the revealed prop sites in Solo.
See the [comparisons and limits](layer-proof.md#local-fill-v6).

Frame extraction (`cutout-v6`) recovers connected rail material before
checking molded contours. A saliency mask can
leave only a corner, or select the artwork inside the opening. When
more than half of a measured frame is missing, it can use the original
concept to recover coverage. Each of the four sides needs at least
three separated parallel color transitions spanning most of the opening.
The first step must be near the opening. A long gap ends the search.
A continuous gradient counts once, even when rounding pushes some
pixels below the edge threshold. A new step needs a low-contrast
interval or a reversal in the same color channel. Each change must be stronger
than its continuation beyond either end of the crop. At least one
pair of opposite rails must show two distinct steps that continue
in the same direction of contrast into both corners of each rail.
Each side keeps its own measured depth. Only coverage below half opacity
is raised. RGB and crop registration stay fixed, the opening is cleared
last and the total restored pixel count still prompts inspection.

Compare the isolated layer with the concept. Rectangular contours can
include scenery around sculpted corners or mistake wall trim for a rail.
Inspect the sill in particular. A nearby two-pixel stripe across the
frame can look like a molded lip and bring in part of the floor.
Curved, faint, cropped or widely spaced details may have too little
evidence. A step can form a shallow sill. Regenerated artwork has a
different silhouette and remains outside this source-based recovery.

Rail recovery also accepts a shade repeated in two
adjacent twelve-pixel spans at two neighboring depths. Each span needs
at least nine paired opaque pixels. Where the connected area exceeds
twelve times its observed coverage, only seeded cross-sections with
a distinct inside edge can grow, up to twelve pixels deep.
This can recover carved rails with no solid run. Recovery needs connected material
along the approved opening and changes only coverage. A missing sill
cannot be reconstructed from the crop bounds. Similar-colored scenery
can fool this check. Compare all four sides after any automatic recovery.

### Reference-guided generation

Frame extraction samples scenery outside the crop to distinguish adjacent
background from the frame material. Settings record `restoredRailPixels`.
Prop masks, manual corrections and regenerated frames bypass rail recovery.

- Full background regeneration (`plate-v4`) mirrors texture from both sides of each missing span,
  then fills fully hidden rows vertically. When horizontal context is
  eight pixels or less, the longer available axis takes priority. A completely
  hidden canvas still has only a neutral guide. For smooth generated
  regions, v2 checks the exposed perimeter of each connected group.
  A sustained step against detailed surroundings triggers a repair from
  generated scenery. All suspect regions are excluded as donors.
  Settings list zero-based indices into the operation's removal regions
  in `repairedRegions`, with an empty array when no repair was made.
  Check for repeated detail and changed perspective.
- Automatic Build Scene repairs and retries that switch to Regenerate
  default to v1 (`cutout-v1`) to keep full reference color, guidance 3.5
  and denoise 0.68. Frames and repairs without registered coverage
  can use v2
  (`cutout-v4`), which reduces reference saturation to 0.25. Both v1 and
  v2 sample the full crop at 512 long side with the verbatim prompt.
- Prop redesign (`design-v2`) composites the selected coverage onto
  neutral gray before resizing. Coverage-weighted luminance below 128
  selects gray 192, otherwise 64. The subject keeps its original position
  and scale in the crop. The masked reference retains full saturation
  (`referenceSaturation: 1`). Sampler settings match v2. The
  single graph samples approximately 2.25 times as many pixels at the
  same aspect ratio. This can increase runtime and memory use.
  The artist prompt comes first, followed by instructions about visible
  details, orientation and base contact. Settings record the full
  `positivePrompt`, `referenceMaskId`, `backdrop` and `referenceSaturation`.
  The returned artwork gets its own segmentation and contact point.
  Check details, angle, contact, colors and materials before applying.
  This workflow can restore bright,
  continuously attached support below the generated cutout when the new side
  edges are distinct against the backdrop and the prior mask overlaps the
  support. The provider raster before resizing supplies color and continuous
  body coverage at thin contacts and creases. Recovery measures attachment
  across the source pixels contributing to each output pixel, so a
  partially covered edge can still connect. Weak runs need support from
  surrounding material or a short color ramp. Recovery traces attachment
  down from the body through each provider row. A backdrop slit can split
  a surface even when most of each output row appears connected, and faint
  matte coverage alone cannot bridge a sustained gap.
  Shoulders above contact need visible side edges on both
  sides, and sustained, centered contours can taper into a rounded foot.
  If bright-support recovery finds nothing, the measured prop contour can
  recover a darker support when the prior mask covers most of the visible
  support and reaches its lower face and both sides. The native raster can reveal
  a complete backdrop gap that resizing would hide. This recovery keeps the
  new RGB, treats prior alpha below 128 as excluded, and uses the original
  prior alpha for the restored pixels.
  Keep is available for a shoulder whose opposite edge is ambiguous.
  Settings record `restoredSupportPixels`, including zero when the evidence
  is weak. Keep still edits the generated source.

Prop redesign has synthetic test coverage. Live quality and
artist acceptance are pending.

All FLUX graphs use the concept checkpoint. Use ComfyUI 0.25.0 with the existing ComfyUI-RMBG
`BiRefNetRMBG` node and pre-provisioned BiRefNet-general weights and support
files. The adapter checks the node menu and local file inventory. Do not
enable downloads on the worker. The trusted host retains randomly named
input PNGs, history and output. Keep these private. LoadImage metadata
has its own 16 MiB limit because it lists the input directory. During
authorized private host maintenance, after stopping writers and reconciling
queued, running and interrupted jobs, archive or expire only confirmed
Scenaria uploads (scenaria_ plus UUID and .png) no longer referenced by any
job. Files with the old `scenerra_` prefix created before the switch stay
private and are not deleted. The adapter never deletes shared inputs or sends
queue control calls.

Each source may have up to 1,572,864 pixels and 2,048 per side. Plates
need multiples of 16 and at most 64 removal rectangles. Use tight regions
including cast shadows. Large spans may smear. Compare both strategies
and inspect previously hidden content. Brush work is bounded to 16,384
points and 32 million candidate pixels per request.

Persist `result.rgba` at `result.dimensions` as the processed asset, alongside
`provenance`. The original provider `png` can be a matte or an intermediate
image at sampling size. For non-plates, `variant` contains the source-to-output
`crop`, unmasked crop RGBA, one-byte `alpha` and, for props, registered
white RGBA `effects.shadow` and `effects.glow` with soft alpha for tinting.
Use separate immutable files for these. For a regenerated variant retain
its new unmasked RGB as the source of future corrections, replacing the
corresponding region in a private copy of the full source. Keep its parent
reference. The lighting sprites approximate the lower silhouette and outer
halo. Artists can adjust them independently. Leave at least eight blur
radii of clear space around a prop (one radius is the shorter crop side
divided by 40, rounded to at least one pixel). A tight crop can truncate
the effects. Surface `result.layer.lightingClearance === 'tight'` as a
review warning. Only the warning ignores coverage below 8/255 (about 3%)
to avoid flagging faint mask noise. The provider preserves every alpha
value, the approved crop and placement. Prop results require both lighting
version and clearance. Frames carry neither field.
Prompt edits can change ornament and silhouette while
preserving unwanted colors. Compare candidates before applying them.

Run `npm run build:libs` and
`node --test ../../libs/scenaria/provider/tests/*.test.ts` offline. See the
[engineering runs](layer-proof.md) for safe prompts and limitations.

## Concept layer stages

The local worker's `localConceptLayers` grant enables four versioned stages.
Pass the concept or the previous stage's opaque picture as `source`, and save
the result before calling the next stage. Each request submits one ComfyUI job.

| Operation | Workflow | Output | Default deadline |
| --- | --- | --- | --- |
| `removeForeground` | `flux-remove-foreground/v1` | Whole-picture Kontext edit | 5 min |
| `removeFrame` | `flux-remove-frame/v1` | Whole-picture Kontext edit | 5 min |
| `reelArea` | `flux-reel-area/v1` | Reel mask and original key-color painting | 5 min |
| `splitImage` | `qwen-image-layered/v1` | Composite and three layers at 768 × 448 | 10 min |

Provide the seed and wording for the two removals and the split. The removal
and split graphs and settings match the counted comparison. A split returns
the composite in `rgba` and `layer.original`, then the three layers back to
front in `layer.additionalPictures`. Every result pins its workflow and
version and keeps its seed and settings. Each saved image is checked against
the submitted job, expected raster size, and total number of pictures.

`probe(workflow)` still returns the four readiness states. Use
`dependencies(workflow)` to also list missing model files. The three Kontext
stages need the checkpoint and the Kontext UNET. The split needs
`qwen_image_layered_fp8mixed.safetensors` in diffusion models,
`qwen_2.5_vl_7b_fp8_scaled.safetensors` in text encoders and
`qwen_image_layered_vae.safetensors` in VAE. Discovery and execution use the
same grant and the provider never downloads model files.

## Reel area of a concept

`flux-reel-area/v1` asks FLUX.1 Kontext to paint the inside of a frame one flat
key color, then finds that area. Its input is the `reelArea` operation: a
picture with the foreground removed, whose sides are multiples of 16. The
resolver returns it as `source`. The result's `rgba` is the reel mask as gray:
255 where symbols may show, 0 where they may not, and one pixel of softening on
each side of the edge. The layer evidence keeps the painted picture, the seed,
the key color and the wording.

The workflow has its own grant, `localConceptLayers`. Without it the workflow
probes as `unknown_workflow` and nothing is sent. The test harnesses' grants
don't turn it on. In the worker it follows `splitConcepts`, which defaults to
off on the packaged worker until enabled. It uses core
ComfyUI 0.25.0 nodes, `flux1-dev-fp8.safetensors` in checkpoints and
`flux1-dev-kontext_fp8_scaled.safetensors` in diffusion models. Kontext shares
the FLUX.1 dev non-commercial license.

The wording is fixed and names nothing from the concept. The key color is the
one of bright green, magenta, blue and yellow that the picture uses least.

### The check

[`findReelArea`](reel-area.ts) is pure: the picture, the painted result and the
key color in, a mask or a refusal out. It works in three steps.

1. **What was painted.** A pixel counts when it changed, its hue matches the key
   color and the color is strong, so a tint that keeps the scene's light counts.
   A pixel that didn't change counts when it has that hue and already looks like
   the paint.
2. **The area.** The largest joined area is kept and its holes are filled. Joins
   up to 2 px wide are bleeds and close no hole. Leaks and specks are cut off,
   but a thin part that narrows to a point is an ornament and stays. Most of the
   area must really have been painted, and only painted pixels make a second area.
3. **The frame.** It must have been in the picture already. The top, left and
   right of the area must each follow an edge the picture had. The bottom may be
   open. And the top, left and right may not all have changed nearly everywhere
   at one distance outside the area, because that is a frame the painting added.

A refusal begins "This concept has no clear reel area inside a frame." and says
why. The provider throws it as `ReelAreaRefused`, with the painted pixels.

The limits are in `reelAreaLimits`. They are frozen before the comparison's
first counted run. Sizes are shares of the picture.

| Limit | Value |
| --- | --- |
| Hue either side of the key color | 30 degrees |
| Strongest less weakest channel | at least 64 of 255 |
| Change from the picture, in one channel | at least 40 of 255 |
| Leaks and specks cut off | up to 4 px wide |
| Joins that close no hole | up to 2 px wide |
| Thin part kept as an ornament | its far half is at most 70% of its near half |
| Share of the area that was really painted | at least 50% |
| Area | at least 12% |
| Width and height | at least 35% and 30% |
| Center from the picture's center | within 12% across and 18% down |
| Share of its bounding box | at least 65% |
| A second area beside the largest | under 10% of the largest |
| Distance to every picture edge | at least 10 px, as far as the rings reach |
| Top, left and right that follow an edge in the picture | at least 60% of each |
| What counts as an edge | a change of 12 of 255 across two pixels, within 4 px |
| Least changed of the top, left and right, in any ring 5 to 10 px outside | up to 75% |

### Narrow-opening trial

Slice 7 froze the 30% candidate, 24 ordered concept texts and one seed per
painting before generation. The test required three openings between 30% and
35%, two wide openings and two frameless concepts. Each qualifying opening
needed a mask that followed its inner edge, and each frameless concept needed
a refusal.

The run stopped after 20 paintings, with one check per painting:

| Openings | Result |
| --- | --- |
| From 30% to 35% | 1 of 3 masks followed the inner edge |
| Wider than 35% | 4 of 5 masks followed the inner edge, and 3 more openings were refused for reasons other than width |
| Narrower than 30% | 5 paintings, excluded by the frozen rule |
| Without a frame | All 4 were refused |

Two narrow masks cut along scenery visible through the frame and fell short of
its inner edge. The 30% candidate failed, so the workflow uses 35%.

Replaying the 84 saved paintings from Slices 4 and 5 at 30% changed ten
previous refusals. Seven returned masks and three still refused for a
different reason. Every previously accepted mask was byte-identical.

### Original check evidence

[The tests](../../../apps/scenaria/tests/provider/reel-area.test.ts) hold the limits on synthetic pictures. The
limits on the frame and on the painted share were then set by replaying the
check over real paintings: 12 from the exploration and 12 from trusted runs. All
24 count as already seen. The frame limits sit in the gap between the two groups:

| Measured | Real frames | Added frames | Limit |
| --- | --- | --- | --- |
| Least of the top, left and right on an edge | 86% or more | 28% or less | 60% |
| Least changed of the three, in the most changed ring | 67% or less | 85% or more | 75% |

At an edge step of 20 the first gap narrows to 51% against 25%, so the step is
12. That also accepts a dark frame that is close to its surroundings. The rings
start at 5 px because the soft edge of the paint changes up to 98% of the rings
nearer a real frame. At least 99% of the area was painted in every real frame. A
painted outline alone covers a few percent, so half is asked for. The nearest
that a real frame's opening came to a picture edge was 32 px. The far half of a
drawn spire was at most 67% of its near half, and that of a leak at least 75%
once it was 12 px long.

One last trusted run used four new concepts, and all four answers were right. Two
wide frames gave masks along their inner edges, one of them with no bottom rail.
Two concepts had no frame. In a quiet one, Kontext added a frame about 6 px thick,
which was refused as added. In a busy one it painted the sky, which was refused as
off-center. The limits were frozen for that run. Afterwards the ornament, bleed,
second area, picture edge and ring rules changed to fix faults that a review
found on synthetic pictures. On replay, all 24 paintings kept their answers, so
the changed rules have been tried on no new painting yet.

### What the check can't tell

- **A thin added frame.** The rings miss one under 5 px thick, and only the sides
  can refuse it. Over a wall full of edges it can pass.
- **A partly added frame.** One that changes less than 75% of the top, the left
  or the right is not seen as added. Again only the sides can refuse it.
- **A busy scene.** Scenery has edges too. In the last trusted run's busy scene
  the left and right followed edges for over 90% of their length with no frame
  there. Only the top, at 41%, fell short.
- **A key-colored thing on the frame.** If it touches the opening, it joins the
  mask. By its pixels it can't be told from one inside the opening.
- **Something unpainted at the edge.** An object inside the opening that touches
  the frame, or comes within 2 px of it, leaves a notch in the mask. Such a gap
  looks like paint that bled across the foot of a keystone. The last trusted run
  had one such notch, 9 px across.
- **Leaks that join up.** Two leaks 3 or 4 px wide that meet a thin smudge
  outside close a loop, and the piece of frame between them is filled.
- **A short leak with a broad foot.** One up to about 8 px long whose foot is two
  or more times as wide as the rest can look like an ornament and stay.
- **A small or edge-to-edge opening.** A real frame is refused when its opening is
  under the size limits or within 10 px of a picture edge.
