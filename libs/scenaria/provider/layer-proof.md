# Layer engineering runs, 20 December 2026

These are automated engineering runs and full-size visual observations.
No human judgments were collected. Neither run counts toward artist
acceptance. Only original test prompts went to a trusted ComfyUI 0.25.0
host outside CI. ComfyUI-RMBG exposed BiRefNet-general with its support
files. The node API did not report a package revision. See the
[registry and dependencies](README.md#layers-and-revisions).

## Reproducing the checks

In `apps/scenaria`, run `npm run build:libs` and
`node ../../libs/scenaria/provider/layer-smoke.ts --dry-run` to validate
the study prompts, crops and masks on the current workflows with synthetic
pixels. This does not contact ComfyUI. The broad and tight rectangles use
Local fill (`flux-plate/v6`), and the empty comparison uses Regenerate
entire background (`flux-empty/v2`). The observations below record historical
engineering runs. Those versions are no longer available for execution unless
listed in the current registry.

Run `npm run build:libs` and
`node --test ../../libs/scenaria/provider/tests/registered.test.ts` for local fill and
frame extraction checks. The glasshouse fixture spans entire rows with
overlapping removals. The tests cover exterior identity, seam coverage,
tinted panels, streaks, visible detail and connected frame recovery. Synthetic
samples cannot establish artistic quality.

For a deliberate live run on an authorized machine outside CI, provision
the [listed dependencies](README.md#layers-and-revisions) separately. Set
`SCENARIA_COMFY_ORIGIN` to the trusted loopback origin, run `npm run build:libs`,
and run `node ../../libs/scenaria/provider/layer-smoke.ts --live`. The runner checks for an idle
queue before every submission and stops on failure.

The live runner saves each `<id>-request.json` before preflight and writes
`<id>.json` with the outcome or error. A request alone means the outcome
is unknown. Check the queue and history before trying again. Successful
runs save the exact provider bytes in `<id>-original.png` alongside
the processed `<id>.png` and any unmasked crop and lighting sprites.

Keep the printed temporary directory, input files, history and outputs
private. Compare the saved PNGs at full size for paving continuity, frame
clearance, brush polarity, clipped edges, lighting and prompt adherence.
Record human judgments separately.

## Inputs

Use `flux-concept/v1` at 960 × 544, no references and these common
instructions appended on a new line.

> Front view, large empty white rectangular picture frame standing upright in the middle between the objects, landscape visible through it. Wide composition, no lettering.

For rectangles the order is x, y, width, height in source pixels.
Use the same removal union and plate prompt for both strategies.

### Harbor

Concept seed 718203, one attempt.

> Flat screen print in turquoise and navy of an arctic harbor, distant snowy mountains across a calm sea, sunlit pale boardwalk planks across the foreground. One bright red kettle on the far left and one yellow rubber duck on the far right standing on the boards.

Plate seed 718205. Remove (0,349,312,134), (303,108,359,360) and
(651,385,145,96).

> An empty pale wooden boardwalk, straight weathered floorboards receding in perspective, calm turquoise sea, distant snowy mountains, cyan sky, bright sunlight, minimalist screen print landscape, completely empty deck.

Extract (112,340,198,143), (675,378,125,110) and (300,101,370,371)
with opening (335,143,292,285) on the frame. Regenerate the first
crop with seed 718207.

> One ornate golden enamel kettle with a curved spout, red floral pattern, side view on simple teal backdrop.

### Desert

Concept seed 718204, one attempt.

> Photorealistic cinematic desert mesa at sunset, sandstone cliffs in the distance, smooth ochre tiled plaza in the foreground. One turquoise ceramic vase at far left and one dark green cactus in a blue pot at far right on the tiles.

Plate seed 718206. Remove (0,284,218,163), (330,105,309,340) and
(640,180,282,285).

> Empty smooth sandstone tiled patio at sunset, straight grout lines, distant red mesas and sunlit desert, photorealistic warm cinematic landscape, completely empty plaza.

Extract (59,273,171,170), (786,170,136,293) and (326,101,317,332)
with opening (366,142,232,248) on the frame. Regenerate the first
crop with seed 718208.

> A single rounded cobalt blue porcelain vase with delicate gold leaf inlay, sunset light, terracotta ground.

## Plate comparison

Both initial concepts included the two subjects and an open frame.
The harbor has more rounded highlights than a flat print. Two preflight
checks initially returned unavailable. Fresh probes succeeded before
submission. No failed submission was retried.

- The initial masked experiment used VAEEncodeForInpaint and full denoise
  once per theme. It cut a new pier across the harbor horizon. The desert
  acquired a sun, walls and misaligned paving inside sharp rectangular seams.
- The replacement `flux-plate/v1` ran once per theme using the same seeds.
  It preserved pixels outside the union and removed both props and frame.
  Horizontal interpolation and lower denoise reduced scene changes but
  stretched the harbor planks and smeared desert scrub and tiles. Reject
  these reconstructions for the supplied large rectangles.
- `flux-empty/v1` ran once per theme. Both are usable engineering candidates
  with no visible prop or frame ghosts. Planks recede continuously under
  both placements in the bright harbor, with changed mountains and clouds.
  The desert retains a continuous warmly lit tile grid and mesa silhouette
  but adds low walls and a central sun. Inspect these differences in context
  before choosing an alternative.

## Registered cutouts

At full size against dark violet, one `biref-cut/v1` run per crop
preserved the kettle handle hole, duck bill, vase lip and fine cactus
spines. A small pale fringe remains on the kettle and some sky color
around the cactus. Both frames lost material, along the lower rail
in the harbor and at the lower right in the desert.

Use `guided-mask/v1` once per first prop. Relative to its crop origin,
Keep from (2,10) to (6,10) with radius 2 and Remove at (95,76) with
radius 3. Both produced the intended isolated patch and small hole.
These deliberately visible marks test polarity. Neither mask operation
uses randomness.

One additional guided pass on each original frame restored continuous
rails with zero nontransparent pixels in either specified opening.
The harbor still has a small step in the lower bevel and the desert
has a rounded lower right corner. Keep strokes in source coordinates
were as follows.

| Frame | Radius | From | To |
| --- | ---: | --- | --- |
| Harbor | 11 | 356,443 | 611,443 |
| Harbor | 3 | 364,432 | 610,432 |
| Desert | 10 | 614,246 | 614,403 |
| Desert | 10 | 478,402 | 614,402 |
| Desert | 3 | 601,242 | 601,400 |
| Desert | 3 | 478,393 | 614,393 |

Each `flux-variant/v1` ran once. The kettle gained gold floral decoration
but remained red. The vase became rounder with a gold motif but stayed
turquoise instead of cobalt. Both held their crop and retained unmasked
RGB. The two new shadows followed the lower contours, with soft exterior
halos visible separately. These samples demonstrate revision and partial
prompt adherence. They do not establish a reliable color change.

## Additional checks after review

Both frames ran through `flux-variant/v1` once on their original crops,
with seed 718209 for harbor and 718210 for desert.

> One complete rectangular brass picture frame with intricate engraved ornament, straight sides, front view with empty open center.

Both variants had zero nontransparent pixels in the specified opening.
The desert frame acquired ornate corners and kept four complete rails.
The harbor variant's pale wood gained small decorative details, but the
mask dropped part of the lower rail. A single `guided-mask/v1` correction
on the regenerated unmasked RGB with the harbor strokes above restored
that rail and left zero blocked pixels. Neither matched brass closely.
Color and material changes need visual review. No human judgment or waiver
has been recorded.

A final `flux-plate/v1` run per theme used the same plate prompts and seeds,
the narrower linear seam blend (`plate-v2`), and the rectangles below.
This kept more of each horizon than the earlier broad interpolations
(`plate-v1`), but both skies still show a faint frame outline and the deck
and tiles have discontinuities. These historical v1 findings favored the
reference-guided whole-background candidate. Later builds used registered
Local fill. New builds generate their clean plate independently from written
art direction (`flux-scenery/v1`). Local fill and reference-guided background
generation remain explicit repair methods.

- Harbor (127,354,180,116), (0,457,240,21), (309,111,348,34),
  (308,140,30,295), (623,140,35,295), (306,425,354,39),
  (692,389,88,82), (660,457,111,16).
- Desert (75,291,136,138), (0,414,168,29), (339,114,290,32),
  (338,141,32,253), (594,140,34,257), (337,386,294,42),
  (804,188,100,255), (691,433,193,22).

## Local fill v6

Run `npm run build:libs` and
`node --test ../../libs/scenaria/provider/tests/streaks.test.ts` with
`SCENARIA_PLATE_PROOF` pointing to an existing scratch directory for
synthetic inputs, guides, samples, plates and CPU background renders.
The frame and two corner masks overlap across the full width of a
1152 × 672 landscape. The same clean synthetic sample drives both fills.
Compare RGB values 60 pixels apart vertically in the two side strips.
A pair counts as repeated when the mean absolute channel difference is
at most three levels.

The synthetic source repeats 1.10% and 1.57% of pairs. The clean sample
repeats 3.62% and 3.63%. The v5 guide repeats 100% on both sides before
sampling, then the plate repeats 72.39% and 69.06%. The corresponding
v6 guide repeats 2.86% and 3.03%, the plate 4.58% and 4.33%. The longest
run of identical 15-pixel strips falls from 320 to 10 rows in the guide
and from 309 to 8 in the plate. The isolated CPU render matches the
plate byte for byte.

The horizon stays visible on both sides of the opening even with a
solid white sampler result. The central 512 × 268 pixels match the
concept exactly. Separate controls exclude props, painted symbols and
intrusive rails. They keep horizontal trim beside a 12-pixel donor
and a sustained vertical molding while rejecting a short stub.

The shoreline control adds a second horizontal transition 59 rows below
the horizon. With a leaf tip entering at the top right, the guide masks
the tip and retains both transitions. A central obstruction or third
strong band still triggers a full fill. With the proof directory set,
compare `coast.png` with `retained.png` for the solid-white sample.

In `both-edges.png`, a coastline also reaches the left of the inset.
Trimming 36 pixels on each side retains a 482 × 288 center starting
at (335, 192). The guide and the result with a white sample both match
the source there byte for byte. A narrow rail spanning half of just
that smaller center still triggers a full fill.

These checks isolate stretching. A smooth guide can still mute texture,
change colors or soften a cut object where no opposite edge is visible.
Inspect the marked areas. This test uses no live generation or artist data.

## Local fill v5

Run `npm run build:libs` and
`node --test ../../libs/scenaria/provider/tests/lighting-plate.test.ts ../../libs/scenaria/provider/tests/boundary.test.ts`.
Set `SCENARIA_PLATE_PROOF` to an existing scratch directory to save the
synthetic wall, occluded input and both echo results alongside the older
comparison sheets. The wall has a lighting gradient, a baseboard and a
floor step. A frame and two props hide parts of all three, with the left
prop reaching the edge. Even an echo of the v4 guide breaks the baseboard.
Mean contrast at the left crop falls to 5.88 levels against a target of 18.
With v5 it reaches 17.99. The largest vertical step error across the three
repairs in the measured band falls within two levels.

Using the seam measure below, courtyard echo error falls from 3.47 to
2.66 and greenhouse from 3.30 to 2.65. The checks also compare the adverse
sample and intact reference. The sloping estuary retains byte-identical
v4 results in all three cases. A separate test holds back a two-pixel
strip on the lit wall to verify the narrow-donor fallback.

A 1152-pixel wall puts 60-level shelf bands on its left half. The first
v5 prototype raised a plain-wall pixel inside a right-hand removal from
100 to 119. The local check keeps that gap byte-identical to v4 and flags
the disagreement even when the sampler echoes the guide. A gap crossing
the shelves retains their contrast. The tests also cover conflicting
ends, vertical slats, and a separate two-pixel strip. At the canvas edge,
supported four-pixel slats survive without a repair or warning.

Two adjacent samples can both come from the same ornament. Against a
145-pixel edge gap, the earlier prototype extended 14- and 28-pixel
ornaments into the plain wall. At x=4, y=132 their guide values were
120 and 131. Requiring 37 contiguous pixels now keeps the v4 guide
(106 at that point) and flags the gap. This fallback can still carry
some of the ornament's color. The checks also cover a doubled gap and
ornament, an interrupted right-side run, and a rejected molding crossing
supported perpendicular slats. A single stray row or a consistent
three-pixel molding alone no longer triggers the conflict warning.

### Offline engineering comparison

Visible discontinuities already appeared in the isolated background and
retry views of both engineering scenes. The provider receives rectangular
frame and prop removals, including the opening. Neither the composited
cutouts nor their lighting sprites are needed to reproduce the break.
The original sampler outputs and exact masks were unavailable for this
comparison. The screenshots alone cannot establish the sampler's share
of the error.

Locally resample the engineering concept views to 1152 × 672 and estimate
the removal union conservatively. Expand the rectangles by 8, 12 and 20
pixels to hide additional visible scenery. Echo each guide through the
normal finishing pass. Score the RGB gradient normal to each expanded
edge within the withheld strip, including the join, only where both
pixels lie outside the estimated original union. Lower is better.

| Scene | 8 pixels, v4 → v5 | 12 pixels, v4 → v5 | 20 pixels, v4 → v5 |
| --- | ---: | ---: | ---: |
| Temple | 4.12 → 4.12 | 4.11 → 4.11 | 4.54 → 4.54 |
| Arctic | 2.32 → 2.17 | 2.30 → 2.23 | 2.32 → 2.32 |

The stricter check retains the v4 results in all three Temple comparisons
and the widest Arctic strip. The Temple seams remain a known limitation.
Mean seam error can hide individual defects. At eight pixels on Arctic,
peak step error rose from 42 to 44 even as mean channel error fell from
5.51 to 4.82.
Exterior shadows remain fixed. The guide can still misread perspective
and smooth texture. These measurements cover only the visible strips.
The scenery behind the subjects is unknown. No new live generation or artist
acceptance was performed. Inspect the background in Solo before applying.

## Frame extraction v4

Run `npm run build:libs` and
`node --test ../../libs/scenaria/provider/tests/contours.test.ts` offline. The
synthetic molding has a shallow sill, unequal side widths, and a
98 × 130 opening. A simulated mask kept only a corner or left no
foreground after clearing the opening. V3 retained 130 and zero pixels
respectively. V4 recovered all 13,383 rail pixels in both cases. The
source RGB stayed registered and all 15 cells were clear. Removing the
sill, disconnecting the bars, or substituting tiles or a plain panel
left the empty matte unchanged. A detached floor line spanning the
frame previously extended the 13-pixel sill to 25 pixels. The sill
now stops at 13, including with a stripe across the entire crop.
The tests also cover a line continuing past just one end, distant
stripes in place of a sill, seven-pixel gradients on an inset and
in place of a sill, and disconnected bars on textured corners.

At 11.6 levels per pixel, rounding a single gradient produced alternating
changes of 11 and 12. Treating each dip below 12 as a gap previously
added 5,314 pixels on the inset and 13,383 with a missing sill. Both
now retain zero coverage. The same test includes rising and falling
fractional slopes and a positive control with real steps.

A nearby broad stripe remains ambiguous. A two-pixel line spanning the
frame at rows 202–203 looks like another lip and extends the sill from
13 to 20 pixels, including the intervening floor. Compare against the
concept after automatic restoration.

An offline check also used two engineering screenshots with estimated
crops and openings. The original segmenter outputs were unavailable.
With simulated corner-only and empty masks, v3 reported four rail gaps
and an unavailable frame respectively. V4 produced four visible sides
in each case with no blocked cells, including when the openings were
inset or expanded by three pixels. Repeating the check after tightening
the gap and corner rules kept the four visible sides. One sill consisted
of shallow steps and measured 17 pixels at the estimated opening.
The other screenshot had a grid overlay inside the opening. These
checks isolate coverage recovery. They cannot establish what the live
segmenter selected, the reason a generated retry failed, or artistic
acceptance.

## Local fill v4

Run `npm run build:libs` and
`node --test ../../libs/scenaria/provider/tests/boundary.test.ts` offline. Set
`SCENARIA_PLATE_PROOF` to an existing scratch directory to print the
metrics and write comparison PNGs. Each sheet starts with the intact
reference and the occluded source, then the v4 guide and adverse sample.
The remaining three rows show v3 on the left and v4 on the right.

The tests withhold a large central rectangle and two prop rectangles
from each 384 × 240 painting. One ochre vessel remains outside the
rectangles. The courtyard and greenhouse were used during development.
The estuary adds a separate check with sloping banks. The echo returns
each upload's RGB unchanged to expose artifacts in the guide itself.
The adverse sample gives both versions identical prop color shifts,
a pale textured panel and a copy of the vessel. Neither case supplies
the hidden artwork. These are synthetic decoder outputs. No live
inference or artist review was performed for v4.

Each pair below gives v3 → v4. Seam error is the mean absolute error
in the RGB gradient normal to each edge over the first twelve pixels,
including the join. Color error is mean absolute channel error across
the removal union. Copies count pixels inside that union with the
vessel's distinctive red excess. This measures color leakage in these
fixtures only. It cannot detect a duplicated object of arbitrary color.
Every exterior pixel matched exactly.

| Painting and sample | All seams | Prop seams | Color error | Vessel pixels |
| --- | ---: | ---: | ---: | ---: |
| Courtyard echo | 4.17 → 3.47 | 4.45 → 3.25 | 13.89 → 5.08 | 2116 → 0 |
| Courtyard adverse | 6.41 → 3.49 | 5.26 → 3.29 | 39.90 → 5.16 | 549 → 0 |
| Greenhouse echo | 4.58 → 3.30 | 4.41 → 3.10 | 15.71 → 8.67 | 2544 → 0 |
| Greenhouse adverse | 7.21 → 3.31 | 5.84 → 3.11 | 49.24 → 8.70 | 565 → 0 |
| Estuary echo | 4.87 → 2.47 | 5.82 → 2.96 | 19.55 → 13.81 | 2122 → 0 |
| Estuary adverse | 7.36 → 2.55 | 7.47 → 2.99 | 50.67 → 13.87 | 549 → 0 |

The last row of each sheet tests a perfect decoder by supplying the
intact painting **after** guide creation. Color error changed from
1.08 to 1.05 in the courtyard, 1.96 to 3.68 in the greenhouse and
5.07 to 10.26 in the estuary. The guide can override a correct sample.
The courtyard's seam error also rose from 2.38 to 2.51 in this control.
Visual inspection showed softer paving, fading vertical glazing bars
and flattened hills. In the estuary, a faint panel and a stepped bank
remain visible. Check these details in Background Solo with both props
hidden. Compare independent regeneration if the local structure fails.

The corner regression overlaps the frame and left prop. On a uniform
100-level source with a 113-level sample, the inside corner moved from
110 to 101 next to 100. When echoing the guide with a lighter exterior
quadrant, the largest step across the two joins fell from 36 to 6 levels
on a flat surface and from 38 to 7 with added texture. The two-pixel
180-level strip between separate removals stays intact. Twenty pixels
into either removal the guide reads 101 against a 100-level surface.
Both rectangles prompt inspection. This limits color spread but can
leave a visible transition close to the retained strip.

Extending the prop removal to the left edge leaves only that strip on
the horizontal axis. At y = 150, the guide and its decoded echo now
read 100 at x = 76 and x = 20. Before the seam limit they read 112 and
109 with the 114-pixel-high prop removal, or 147 and 139 when it also
reached the bottom edge. In both cases the strip remains at 180 and
both rectangles prompt inspection. A separate low-contrast check
isolates the warning for a lone short vertical strip.
