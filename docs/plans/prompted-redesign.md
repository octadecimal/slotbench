# Prompted redesign

**Status:** complete
**Area:** Scenaria

The matched comparison, paired editor trial and courtyard smoke are complete.
The owner authorized Slice 4 (recording the supported redesign choices in
D10 and D41 while keeping `flux-variant/v4` as the default) and Slice 6
(routing approved local material changes to Structure Control by default)
with merge on green (Decision 10). Hosted access and deployment remain
separate decisions.

[Planning index](../plans.md)

Pull request numbers below 200 in this plan belong to [the old repository](https://github.com/octadecimal/scenaria).

**Goal** An artist can select one prop, prompt a visible change to its
surface and compare the result in place. The prop keeps its shape and
placement, the rest of the scene stays intact and both versions survive
reopening ([D41](../scenaria/design/README.md#first-milestone)).

## Why

The [live material and pattern checks](../scenaria/journey-verification.md#supplemental-material-and-pattern-redesigns--20-december-2026)
kept the anchor and changed zero pixels outside the two footprints. Both
missed the requested look, even in the generated RGB. The assisted
[Aurora Palace studies](../scenaria/design/README.md#studies-46--aurora-palace)
needed manual fitting. In Study 6 much of the gown stayed blue at two
denoise settings. Direct recoloring worked.

For a masked prop, [flux-variant/v4](../../libs/scenaria/provider/workflows.ts) puts
the registered cutout on flat gray and resizes it to 768 pixels on the long
side. Image-to-image sampling uses guidance 4, denoise 0.74 and 20 steps.
One latent carries both shape and color. Across five denoise settings in
three scenes, 0.55–0.90 held too much of the old look. At 1.00 the text
took effect but registered overlap fell to 0.762 and 0.758 on the two
props. A [fresh BiRefNet matte and support recovery](../../libs/scenaria/provider/layers.ts)
can still lose a base visible in the RGB.

**Local feasibility, 20–21 December 2026.** These were scripted trials
outside the worker and editor. Engineering judged appearance by eye before
matting. Prop geometry required silhouette intersection over union of at
least 0.90 against the prior mask in the same crop, without fitting, and
contact within two pixels. For the figure, the trial used the study matte
and Study 4's centered and scaled overlap of at least 85.5% instead.

| Subject and change | Structure control | Kontext |
| --- | --- | --- |
| Temple of the Sun statue, material | 0.945, contact −2, pass with a changed plinth color. 0.964, missed surface detail. | Partial change. Matte lost the plinth, 0.710 and 0.529. |
| Owner-supplied Beach theme, pattern | 0.943 and 0.959. Pattern too weak both times. Lost a small detail and contact moved +3 once. | 0.986 and 0.985, contact unchanged. Both passed, second pattern softer. |
| Aurora Palace figure, garment color | 95.3% with partial change, then 80.1% and both checks failed. | Blue share fell from 68.7% to 4.7% on the first run. Pose changed, 71.5% and 76.6%. |
| Held-out bird statue, material | 0.964, pass. Right look again but matte lost the pedestal, 0.735. | 0.982 and 0.981, contact unchanged. Both missed the material. |
| Held-out leaf, color | 0.978 and 0.973, contact unchanged. Both passed with a flatter style. | Right colors, larger outline, 0.490 and 0.647. |

Structure control passed both checks on 4 of 10 runs (14–33 seconds each).
Reusing the bird mask would bring that to 5. Kontext passed 2 of 10
(38–66 seconds each). Between them four subjects had a passing example.
Only the first Beach Kontext result has artist acceptance.

Each subject had two runs per method. For Temple and Aurora, Kontext
changed wording on the same seed. The control trial used one untuned set
of edge thresholds, strength and duration. Its summary reports 9 of 10 raw
overlaps at or above 0.94. The table mixes registered prop scores with
normalized figure scores, so use the individual results for comparison.

**Proposed treatment of the findings**

- **R1 and R2. Adopt for comparison.** Start with structure control for
  material and broad color changes. It held outlines across subject types
  but redrew interiors and suppressed new patterns. Include Kontext for
  patterns on rigid props, where it preserved detail. It redrew the leaf
  and figure.
- **R3. Defer automatic mask reuse.** Test it on the same RGB. The prior
  mask recovered two kinds of lost support but also kept edge defects and
  would clip the enlarged leaf. Low matte overlap can itself be the symptom
  of lost support. A copied mask always scores perfect overlap with itself.
  Require independent evidence of matching RGB boundaries before proposing
  a reuse rule. Keep fresh matting for changed or uncertain shapes.
- **R4. Adopt multiple candidates provisionally.** The two methods missed
  different details. Let the artist compare and choose, subject to the
  cost and routing decision below.
- **R5. Adopt [direct color](../../libs/scenaria/refinements/color.ts)** for precise
  whole-prop changes. It preserves coverage and works offline. It cannot
  isolate a garment inside a figure.
- **R6. Adopt a matched comparison first.** The scripts did not exercise
  saved registration, dispatch or application. The first milestone is the
  comparison and separate owner verdict in Slice 3.
- **R7. Defer structural changes.** Neither method established reliable
  additions or reorientation. Leave those requests on the existing design
  path and outside the claims for surface changes.

## Evidence for the next experiment

**Why one method.** The [matched runs and verdicts](#slice-3-same-scene-comparison-and-artist-verdict)
measure changes to already registered artwork. The two accepted material
results make Structure Control a useful way to test the missing handoff
from a fresh Build Scene. They establish neither general reliability nor
a rule for choosing a method from text. The [paired editor](#slice-5-choose-a-redesign-in-place)
starts from a seeded scene in its launcher. Once any pair exists, the
[editor](../../apps/scenaria/studio/live/LiveScene.tsx) hides Compare both for
that prop. Its recovery action reuses the old prompt after a terminal
problem. Leave that limitation and the paired trial alone.

**How to read the evidence.** Start with the [earlier scripted studies](#why)
and [plate-first baseline](workspace.md#slice-18-build-scene-orchestration).
Study 3 in [D10](../scenaria/design/README.md#d10--decomposition-evidence) preserved
the scenery revealed by moving props but needed manual assembly and
differed from the concept. Guided extraction and fill are repairs. They
do not establish what was behind the prop. Original is the active registered
prop at submission, including any applied repair. Use the concept for assembly review.

- [Plan #103](https://github.com/octadecimal/scenerra/pull/103),
  [graphs #105](https://github.com/octadecimal/scenerra/pull/105),
  [baseline #106](https://github.com/octadecimal/scenerra/pull/106) and
  [binding #107](https://github.com/octadecimal/scenerra/pull/107)
  define the comparison. See [workflows](../../libs/scenaria/provider/workflows.ts)
  for FLUX.1 dev FP8, Union Pro 2.0, the separate Kontext FP8 UNET and
  BiRefNet. The respective Variant, Control and Kontext processing versions
  are `design-v2`, `design-control-v1` and `design-kontext-v1`, with
  `silhouette-v1` lighting. Slice 3 lists the workflow versions, graph
  settings, guide sizes, registered crop, seeds, timing and individual scores.
- [Comparison #108](https://github.com/octadecimal/scenerra/pull/108)
  used the same registration without fitting. Of 30 original jobs, 12
  held-out instructions were misassigned. Preserve those as invalid for
  appearance. Compare 18 valid originals plus the 12 corrective runs with
  independently checked instructions, identical guide bytes and the same
  seeds. All 42 published. Publication alone says nothing about appearance.
  [Decisions #109](https://github.com/octadecimal/scenerra/pull/109)
  and [owner review #117](https://github.com/octadecimal/scenerra/pull/117)
  keep engineering and artist judgments separate.
- [Pair plan #110](https://github.com/octadecimal/scenerra/pull/110),
  [approved UI #112](https://github.com/octadecimal/scenerra/pull/112),
  [paired submission #114](https://github.com/octadecimal/scenerra/pull/114),
  [editor #115](https://github.com/octadecimal/scenerra/pull/115) and
  [isolation #116](https://github.com/octadecimal/scenerra/pull/116)
  established saved jobs, explicit comparison and private testing.
  These results cover comparison on an existing prop.

**What to revisit.** Counts below are joint engineering passes per method
in the matched set. Keep private wording in the replay archive.

| Request class | What worked and what failed | If reopened |
| --- | --- | --- |
| Material, veined stone and weathered bronze | Control 2/4, one accepted per statue. The other runs missed body detail or lost pedestal coverage. Variant and Kontext each 0/4. | Check body and base separately in raw RGB and cutout. Review changed plinth color and edge gaps even when geometry passes. |
| Rigid surface pattern | Kontext 2/2. Control and Variant each 0/2, with weak pattern or lost leaf. Only an earlier Beach trial image has artist acceptance. | Hold guide sizing constant or compare the earlier scale node explicitly. Check band strength and fine detail on a second prop and seek artist review. |
| Broad color | Control 2/2 with flatter shading. Kontext redrew the lobes. Variant kept green. Both scored 0/2. | Test a second held-out prop and review style. For exact whole-prop color retain the offline adjustment. |
| Garment color | All three 0/2. Color and pose did not pass together. Whole-prop color cannot isolate cloth. | Seek a separate figure decision and test garment coverage and normalized pose together. Additions and reorientation remain unproven. |

For a new technique, freeze the same subjects, class instructions, inputs,
settings, seeds and acceptance checks before dispatch. Compare against
the same baseline and report every attempt, correction and intervention.
Inspect appearance before matting, then [score finished geometry](../../apps/scenaria/tests/redesign-scoring.ts)
and check placement, contact, isolation and artist verdict separately.
If support disappears, compare fresh and recovered mattes on the same
RGB. A copied mask scores perfect self-overlap even when it clips new
edges or reveals backdrop. Inspect independent RGB boundaries. Keep
prior-mask composites diagnostic and exclude them from pass counts.

Keep a private replay index beside the archives, outside version control.
Map each study, subject, method, seed and evidence block to the original
instructions, inputs, graph and dependency versions, output stages,
measurements and review record. Preserve invalid rows and link corrections.
Record gaps explicitly. Do not copy private art, prompt text, paths or
identifiers into tracked records. Append the new smoke summary here,
keeping its denominator separate from Slice 3.

**New courtyard trial (21 December 2026, [#121](https://github.com/octadecimal/scenerra/pull/121)).**
The private Desktop run used implementation commit
`70733d877003437b6d4e6fe3b91290fd457d6d53`. This is one new material action,
separate from the matched set. The first resource check paused before
submission. After an idle provider released its model cache, all queues
were idle and the dedicated offline provider passed the four workflow
checks. The trial used ComfyUI 0.25.0, PyTorch 2.12.0+cu130 and RMBG 3.0.0,
with low VRAM mode, pinned memory disabled and no intermediate node cache.

**Build completed without repair.** The trial started at empty Home. After
generating one concept and inspecting the exact grid, the tester named
the background, frame and two props in the breakdown. The approved regions and grid stayed at their defaults.
The independent plate, frame, urn and sapling each finished on the first
attempt. The plate included background plants and the composition differed
from the concept. Both props drew tight lighting warnings. The urn and its
square plinth were intact in the generated mask. Moving and hiding the urn
revealed the saved scenery and moved or hid the linked effects. Undo restored
placement before submission. No hand fitting, replacement seed or retry.

| Stage | Workflow | Model render → registered size (px) | Seed |
| --- | --- | --- | ---: |
| Concept | `flux-concept/v1` | 1152 × 672 | 1209165687 |
| Clean plate | `flux-scenery/v1` | 1152 × 672 | 1362295117 |
| Frame | `flux-artwork/v2` | 768 × 496 → 830 × 538 | 3100246233 |
| Stone urn | `flux-artwork/v2` | 432 × 768 → 231 × 404 | 2077139276 |
| Sapling | `flux-artwork/v2` | 432 × 768 → 231 × 404 | 410962661 |
| Weathered bronze | `flux-control/v1` | 432 × 768 → 231 × 404 | 3767550282 |

All six graphs used FLUX.1 dev FP8, 20 Euler steps, simple scheduler,
CFG 1 and denoise 1. Guidance was 3.5 for concept and build, 4 for Control.
The latter used `design-control-v1`, Union Pro 2.0, Canny 0.1/0.3,
strength 0.7 over 0–80%, reference saturation 1 and backdrop 64.
The frame, props and redesign used BiRefNet-general at 1024. Prop lighting used
`silhouette-v1`.

- **Appearance passed engineering inspection.** Raw RGB showed bronze
  highlights and green patina on the body and round foot. The square
  plinth also changed from pale stone to dark brown.
- **Geometry and isolation passed.** The first and only Control job finished
  in one attempt (84.2 seconds of provider execution). Registered mask IoU at alpha 128 was 0.99224 before and
  after support recovery (zero restored pixels). Crop and rendered bottom
  deltas were both 0 px. The world contact stayed at (111.1, 644), layouts
  were unchanged and both linked effects followed the artwork. The result
  retained a tight crop warning. Of 53,408 changed scene pixels, zero fell
  outside the combined artwork and effects footprints.
- **Persistence passed.** Arrival and Keep original left the scene unchanged.
  After a full restart the saved comparison could be applied. Another
  restart reopened the applied result. Restore Original and reapplying
  the same candidate worked without a new job.
- **Owner verdict pending.** The private findings index links the Slice 7
  manifest, approved inputs, six graphs, original outputs, masks, renders,
  measurements and post-reopen snapshot. This result changes no default
  and closes neither workspace journey.

## Decisions

1. **Direction** (20 Dec 2026). The owner requested a plan for structure
   control on materials and a second candidate from Kontext for patterns
   on rigid props. The production default remains undecided.
2. **Artist acceptance** (20 Dec 2026). The owner accepted the first Beach
   pattern result from Kontext by eye. This covers that image alone.
3. **Installation** (20 Dec 2026). The owner authorized one trial install
   on Desktop. Shakker-Labs FLUX.1-dev ControlNet Union Pro 2.0 is installed.
   It is ungated and in the FLUX.1 dev non-commercial license family.
   No other installation is authorized.
4. **Repository rules** ([AGENTS.md](../../apps/scenaria/AGENTS.md), standing on 20 Dec 2026).
   Compare methods on the same scenes with the same criteria, record inputs,
   manual steps, results and trade-offs here and separate engineering checks
   from artist acceptance. Update the design decision and rationale before
   changing a default. Avoid compatibility shims, use synthetic CI fixtures
   and keep private art and prompts out of tracked files.
5. **Kontext comparison configuration** ([#105](https://github.com/octadecimal/scenerra/pull/105)).
   Use the trial checkpoint's CLIP and VAE outputs with the separate Kontext
   UNET and the registered 768-pixel long side. Record the omission of
   `FluxKontextImageScale` when comparing results with the earlier trial.
6. **Trial dispatch** ([#107](https://github.com/octadecimal/scenerra/pull/107)).
   Require separate trusted local opt-in in the API and worker. Provider
   availability and restored jobs do not grant dispatch permission. Block
   unauthorized work before readiness probes or uploads.
7. **Local comparison** (21 Dec 2026). The owner asked for one prompt
   to run Structure Control and Kontext together so the artist can compare
   them in the editor and choose what to keep. This settles the pair for
   the experiment. It grants no image verdict or default change.
8. **Desktop trial isolation** ([#115](https://github.com/octadecimal/scenerra/pull/115)).
   Run real-model trials through a dedicated loopback-only provider with
   isolated working directories. Use synthetic fixtures and an HTTP provider
   double for shared demos and CI.
9. **First complete local redesign** (21 Dec 2026). The owner prioritized
   building a new scene, changing one prop's material with Structure
   Control, comparing in place and reopening both versions. Document
   what other methods showed for later iterations. This supersedes work
   toward a material default. It leaves Decisions 6–8 and the production
   gates in force.
10. **Authorized scope and merge-on-green for Slices 4 and 6** (22 Dec 2026).
    The owner authorized proceeding with `prompted-redesign/4` and
    `prompted-redesign/6` and explicitly instructed **merge on green**
    (replacing the usual hands-on testing / approval pause for these PRs).
    Slice 4 updates D10 and D41 to record the matched results, approve local
    Structure Control for the owner-accepted **material** class on registered
    masked props, keep pattern, broad color and structural changes outside
    the new default pending further evidence, document the figure/garment
    limitation while retaining offline direct color for whole props only,
    and keep `flux-variant/v4` as the default until Slice 6 lands. Slice 6
    implements that local default routing while keeping hosted use disabled
    under D55 and the FLUX.1 dev non-commercial license family.

## Slices

**Proposed sequence.** Slices 1–3, 4a, 5 and 7 are merged. Slice 4 records
the approved redesign choices in D10 and D41 while keeping `flux-variant/v4`
as the default, and Slice 6 then enables local default routing for the
approved material class. Both slices are authorized to merge on green
(Decision 10). Keep D15 intact.

### Slice 1: Two versioned provider workflows

- **Status:** merged in #105
- **Merge:** on green

Added `flux-control/v1` and `flux-kontext/v1` for explicit local provider
tests. Both use the registered v4 guide, prompt suffix, BiRefNet matte,
support recovery and linked effects. Desktop discovery and synthetic
checks verified the dependencies and graph contracts.

Rules:

- Keep `flux-variant/v4` as the default. Enable the two new families only
  in trusted local tests and keep upgrades within the recorded family.
- For the matched comparison, keep the trial checkpoint's CLIP and VAE
  outputs with the separate Kontext UNET and use the registered 768-pixel
  long side without `FluxKontextImageScale`. Report this sizing difference
  when interpreting trial results.
- Check each method's menus and files at both probes. Missing dependencies
  block before upload, transient outages wait and uncertain submissions
  stay interrupted.

### Slice 2: A repeatable baseline through Scenerra

- **Status:** merged in #106
- **Merge:** on green

A [synthetic baseline](../../apps/scenaria/tests/redesign-preview.ts) exercises v4 through
Scenerra and keeps the same worker seed on retries. The [browser checks](../../apps/scenaria/tests/browser/redesign.spec.ts)
cover generated appearance, segmentation, placement, lighting, isolated
changes and persisted variants.

Rules:

- Bind each comparison job's seed in the trusted worker harness. Confirm it
  in the dispatched operation and saved layer evidence.
- Score the finished mask at alpha 128 in the registered crop. Require raw
  IoU of at least 0.90 and contact within two pixels for props. For the
  figure, use centered, uniformly scaled overlap of at least 85.5%.
  Treat pre-recovery coverage and prior-mask composites as diagnostics
  alongside the same generated RGB.
- Check the world anchor, visible contact, shadow, glow and appearance
  independently. Require zero changes outside both variants' combined
  prop-and-effects footprints.

### Slice 2a: Bind and validate the candidate methods

- **Status:** merged in #107
- **Merge:** on green
- **Depends on:** Slice 1, Slice 2

The [synthetic harness](../../apps/scenaria/tests/redesign-preview.ts) runs all three
design families on the registered prop, including prompts that normally
select direct color. The worker and recovery checks validate the saved
inputs and the returned evidence.

Rules:

- Require separate trusted local opt-in in the API and worker for trial
  designs. Provider availability and restored jobs never grant permission.
  Reject unauthorized work before readiness probes or uploads.
- Bind each test job's workflow, model, processing, seed and reference at
  submission. Keep the seed on dispatch retries. Repeat the original mask
  and workflow unless explicitly upgrading within the same family.
- Reject inconsistent model, render, settings, processing, seed or mask
  evidence before publication. Only `flux-variant` can fall back to v2
  for unmasked references.

### Slice 3: Same-scene comparison and artist verdict

- **Status:** merged in #108
- **Merge:** on green
- **Depends on:** Slice 2a

The private Desktop comparison ran 30 original and 12 corrective jobs through Scenerra. The matched engineering set kept 18 original rows and used the separately verified 12-run block for the two held-out props.

**Artist review (2026-12-21).** The owner accepted both passing Structure
Control material results as improvements over the originals, with room for
refinement.

Rules:

- Count an engineering pass only when the requested appearance is visible in the generated RGB, the finished cutout passes geometry and the rendered placement and isolation checks pass.
- Review each candidate with the original in place and isolated. Keep the accepted earlier Beach image separate from the verdict on these candidates.
- Keep the current routing. Material has a joint engineering pass and an
  owner-accepted example on each tested prop. Pattern and broad colour still
  need artist verdicts and a matched second held-out prop. The figure had
  no joint pass.

**Protocol.** The four props came from isolated copies of the built scenes. The copies restored the archived placement and enabled one hidden target per scene for inspection. The figure used study RGB and its archived matte in a separate test scene with a fixed placement. Each subject kept its registered crop, mask, pivot and linked effects across methods. Scenerra submitted, finished, published and applied candidates through the trusted local path. No hand fitting was used.

**Denominators.** The original schedule remains 30 slots. A scratch instruction-mapping error invalidated all 12 original held-out slots for appearance comparison. Those jobs ran and their records were preserved. The separate corrective schedule reused the subjects, registered inputs, settings and seeds, with only the exact archived instructions corrected. The worker inputs were checked against the independent archive before dispatch. All 12 corrective guides matched the original input bytes. The matched results below use 18 original and 12 corrective slots. 30 original and 12 corrective engine attempts were recorded. All 42 jobs published on their first attempt.

| Subject | Change class | Registered crop (px) | Model render (px) | Seeds | Evidence block |
| --- | --- | --- | --- | --- | --- |
| Temple statue | Material | 296 × 224 | 768 × 576 | 2330076993, 2330076994 | Original |
| Held-out bird statue | Material | 198 × 308 | 496 × 768 | 2026122201, 2026122202 | Corrective |
| Beach prop | Pattern | 185 × 220 | 640 × 768 | 3604809424, 3604809425 | Original |
| Held-out leaf | Broad colour | 268 × 255 | 768 × 736 | 2026122201, 2026122202 | Corrective |
| Aurora figure | Garment colour | 512 × 768 | 512 × 768 | 513203, 513204 | Original |

All graphs used 20 steps, CFG 1, Euler with the simple scheduler, a 768-pixel long side and the product BiRefNet matte and support recovery. The historical figure control trial used a different step count, guidance and matte.

| Workflow | Guidance | Denoise | Conditioning |
| --- | ---: | ---: | --- |
| `flux-variant/v4` | 4 | 0.74 | Registered colour guide |
| `flux-control/v1` | 4 | 1.00 | Canny 0.1/0.3, strength 0.7, steps 0–80% |
| `flux-kontext/v1` | 2.5 | 1.00 | Separate Kontext UNET with trial checkpoint CLIP and VAE. No graph resize node |

**Combined engineering gates.** A rigid prop or leaf needed registered IoU ≥ 0.90 and contact within ±2 px at alpha 128. The figure needed normalized IoU ≥ 0.855. Raw RGB appearance was assessed separately before using the finished coverage to inspect lost detail. The world anchor, visible contact anchor, linked effects and layouts held for every matched candidate. There were zero changed pixels outside the combined prop-and-effects footprint in each rendered comparison. Rendered artwork bounds shifted 0 to +1 px at the bottom edge as silhouettes changed within that footprint.

| Change class | Variant | Control | Kontext |
| --- | ---: | ---: | ---: |
| Material | 0/4 | 2/4 | 0/4 |
| Pattern | 0/2 | 0/2 | 2/2 |
| Broad colour | 0/2 | 2/2 | 0/2 |
| Garment colour | 0/2 | 0/2 | 0/2 |
| **Total** | 0/10 | 4/10 | 2/10 |

**Per-run results.** Crop Δ and render Δ are signed bottom-edge changes in registered and scene pixels, respectively. Normalized IoU applies only to the figure. Time is elapsed seconds for the local generation and publication turn. The Artist column records the two accepted results and the remaining pending verdicts.

| Subject | Method | Seed | RGB appearance | Crop IoU | Normalized IoU | Crop Δ | Render Δ | Geometry | Attempts | Seconds | Artist |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| Temple statue | Variant | 2330076993 | Miss | 0.963 | — | 0 | 0 | Pass | 1 | 15.8 | Pending |
| Temple statue | Variant | 2330076994 | Miss | 0.975 | — | -1 | 0 | Pass | 1 | 13.9 | Pending |
| Temple statue | Control | 2330076993 | Pass | 0.945 | — | -2 | 0 | Pass | 1 | 22.8 | Accepted (2026-12-21) |
| Temple statue | Control | 2330076994 | Miss | 0.964 | — | -1 | 0 | Pass | 1 | 20.3 | Pending |
| Temple statue | Kontext | 2330076993 | Miss | 0.526 | — | -38 | 0 | Fail | 1 | 18.2 | Pending |
| Temple statue | Kontext | 2330076994 | Miss | 0.527 | — | -38 | 0 | Fail | 1 | 17.1 | Pending |
| Held-out bird statue | Variant | 2026122201 | Miss | 0.807 | — | +5 | 0 | Fail | 1 | 21.9 | Pending |
| Held-out bird statue | Variant | 2026122202 | Miss | 0.964 | — | 0 | 0 | Pass | 1 | 14.9 | Pending |
| Held-out bird statue | Control | 2026122201 | Pass | 0.964 | — | -2 | 0 | Pass | 1 | 28.8 | Accepted (2026-12-21) |
| Held-out bird statue | Control | 2026122202 | Pass | 0.735 | — | -1 | 0 | Fail | 1 | 19.1 | Pending |
| Held-out bird statue | Kontext | 2026122201 | Miss | 0.926 | — | 0 | +1 | Pass | 1 | 25.1 | Pending |
| Held-out bird statue | Kontext | 2026122202 | Miss | 0.951 | — | -1 | 0 | Pass | 1 | 16.3 | Pending |
| Beach prop | Variant | 3604809424 | Miss | 0.918 | — | -3 | 0 | Fail | 1 | 48.3 | Pending |
| Beach prop | Variant | 3604809425 | Miss | 0.955 | — | 0 | 0 | Pass | 1 | 18.6 | Pending |
| Beach prop | Control | 3604809424 | Miss | 0.943 | — | +3 | 0 | Fail | 1 | 51.7 | Pending |
| Beach prop | Control | 3604809425 | Miss | 0.959 | — | 0 | 0 | Pass | 1 | 26.6 | Pending |
| Beach prop | Kontext | 3604809424 | Pass | 0.984 | — | -1 | 0 | Pass | 1 | 29.5 | Pending |
| Beach prop | Kontext | 3604809425 | Pass | 0.985 | — | -1 | 0 | Pass | 1 | 19.8 | Pending |
| Held-out leaf | Variant | 2026122201 | Miss | 0.894 | — | +15 | 0 | Fail | 1 | 20.1 | Pending |
| Held-out leaf | Variant | 2026122202 | Miss | 0.895 | — | +8 | 0 | Fail | 1 | 23.7 | Pending |
| Held-out leaf | Control | 2026122201 | Pass | 0.978 | — | 0 | 0 | Pass | 1 | 27.7 | Pending |
| Held-out leaf | Control | 2026122202 | Pass | 0.973 | — | 0 | 0 | Pass | 1 | 23.1 | Pending |
| Held-out leaf | Kontext | 2026122201 | Pass | 0.720 | — | -3 | 0 | Fail | 1 | 23.2 | Pending |
| Held-out leaf | Kontext | 2026122202 | Pass | 0.673 | — | +1 | 0 | Fail | 1 | 26.2 | Pending |
| Aurora figure | Variant | 513203 | Miss | 0.810 | 0.718 | +3 | 0 | Fail | 1 | 22.1 | Pending |
| Aurora figure | Variant | 513204 | Miss | 0.781 | 0.626 | -15 | 0 | Fail | 1 | 13.0 | Pending |
| Aurora figure | Control | 513203 | Miss | 0.961 | 0.946 | +1 | 0 | Pass | 1 | 23.7 | Pending |
| Aurora figure | Control | 513204 | Miss | 0.900 | 0.780 | +4 | 0 | Fail | 1 | 18.9 | Pending |
| Aurora figure | Kontext | 513203 | Miss | 0.976 | 0.963 | 0 | 0 | Pass | 1 | 18.4 | Pending |
| Aurora figure | Kontext | 513204 | Pass | 0.557 | 0.747 | -12 | 0 | Fail | 1 | 15.9 | Pending |

**Trade-offs.**

- **Temple statue.** Variant kept the dark surface. Control produced ivory with visible grey lines on the first seed and made the plinth paler. The second seed put the veining mainly on the plinth. Kontext produced ivory with little distinct body veining and lost both plinths during matting.
- **Held-out bird statue.** Control produced dark oxidized bronze with green patina on both seeds. The second fresh matte broke up the sandstone pedestal. Variant gave a cool sheen and weak patina. Kontext spread green over the body and left a gap in the pedestal on its first seed despite passing the numerical geometry gate.
- **Beach prop.** Variant kept the red skin and Control produced a blush. Both lost the small leaf in the RGB. Reusing the mask cut a leaf shape from the backdrop. Kontext retained the leaf and produced distinct red stripes on gold on both seeds.
- **Held-out leaf.** Control produced red-orange colour and yellow veins on both seeds, with flatter shading than the original. Variant stayed green. Kontext produced the requested colours but redrew the lobes.
- **Aurora figure.** Control retained blue in the outer cloth. Kontext held the outline on its first seed and retained blue. Its second seed turned the cloth violet but lost the shape gate.

- **Beach reproduction.** Fixed-size Kontext reproduced the gold-and-red banded appearance and retained the stem and leaf. Its first seed used wider, more solid red bands than the accepted trial. The second seed had narrower, softer bands. The earlier graph scaled a larger guide before generating a 640 × 768 image. The new graph used the registered 640 × 768 guide directly and generated at that size.
- **Same-RGB diagnostics.** The Temple plinth was visible in raw RGB. Variant support recovery restored it on both seeds. Kontext lost it on both seeds. The prior mask restored those plinths and the bird pedestal with some edge defects. It clipped lobes and exposed backdrop on the redrawn leaf. Diagnostic masks were excluded from the pass count.
- **Figure colour.** The earlier colour-share diagnostic measured 68.7% blue pixels in the study cutout and 11.4% in the second Kontext result. That run missed the normalized geometry threshold.

### Slice 4: Record the supported redesign choices

- **Status:** merged in #135
- **Merge:** on green
- **Depends on:** Slice 3

Updated [D10](../scenaria/design/README.md#d10--decomposition-evidence) and
[D41](../scenaria/design/README.md#first-milestone) with the matched Slice 3 results,
manual interventions, limits, courtyard trial summary, approved local
material scope, figure/garment exclusion and hosted exclusion. Kept
`flux-variant/v4` as the production default until Slice 6 lands and left
D15 intact.

Rules:

- Trace each routing choice and exclusion to the matched comparison results
  and owner verdicts, keeping engineering checks separate from artist
  acceptance.
- Keep `flux-variant/v4` as the default in Slice 4; do not change production
  routing until Slice 6.
- Keep D15 intact and keep hosted use of Structure Control and Kontext
  disabled under D55.

### Slice 4a: Submit a redesign as one action

- **Status:** merged in #114
- **Merge:** on green
- **Depends on:** Slice 3

The [comparison API](../../apps/scenaria/api/README.md#guided-correction-and-prompted-variants)
submits one local appearance prompt as two independent jobs in one
transaction. Reopening recovers both jobs and any usable candidates.

Rules:

- Enable comparisons separately in the loopback API and worker. Keep
  single-family tests separate and ordinary v4 and direct color unchanged.
- Reuse the project-scoped action ID for identical replay. Validate the
  selected masked prop on a new action. Figures and structural edits
  remain unsupported.
- Keep Structure Control then Kontext in receipt order, regardless of
  finish order. Both jobs use the original registration and one paired
  seed. Check both backlinks and frozen evidence before dispatch,
  publication and recovery.
- Retain one opening Chat event per job. Group prompts by action ID
  across pages. Preserve per-job controls, but never retry an issue or
  upgrade a member. Only a fresh action creates another pair.

### Slice 5: Choose a redesign in place

- **Status:** merged in #115
- **Merge:** on green
- **Depends on:** Slice 4a

The local editor runs Structure Control and Kontext from one appearance prompt.
Artists can compare either ready result against Original, apply a choice with undo,
and find all available artwork after reopening. The
[Desktop launcher](../../apps/scenaria/studio/live/README.md#desktop-redesign-trial)
opens an isolated persistent workspace seeded with a registered masked prop.

Rules:

- Show one prompt per saved pair and retain independent controls and results.
  After a terminal problem, a fresh comparison uses the saved prompt and a new
  paired seed. A result arriving never selects or applies artwork.
- Compare against the pair's Original and preserve view, zoom and divider when
  switching methods. Recheck revision, selection and locks at Apply. Restore
  Original explicitly before applying a sibling.
- Enable the API and worker independently for private loopback trials. Use a
  dedicated loopback provider with isolated working directories for GPU runs.
  Shared demos and CI use synthetic fixtures and the HTTP double.

### Slice 6: Route approved surface changes by default

- **Status:** merged in #137
- **Merge:** on green
- **Depends on:** Slice 4, Slice 5

The local [Desktop launcher](../../apps/scenaria/studio/live/README.md#desktop-redesign-trial)
now sends a material-only prompt on a registered masked prop to Structure Control
(`flux-control/v1`) with a fresh saved seed. The composer says which method will
run, and a saved candidate shows its method. [Routing](../../libs/scenaria/refinements/routing.ts)
matches the whole instruction, so added parts, other colors, lighting, patterns,
figures and unrecognized wording keep their earlier path. Checks use synthetic
scenes and a provider double. No new real-model run or artist verdict was recorded.

Rules:

- Route only when every word of the prompt is recognized material wording.
  Widen the vocabulary deliberately, with a case for what it newly admits.
- Require the routing opt-in in both the API and the worker, on a loopback
  stack. The local redesign and Desktop journey previews set it. Packaged and
  hosted servers never do.
- Grant dispatch only to jobs saved as routed, including their retries and
  upgrades. A restored job of the same family gains no grant from it.
- A missing Control dependency blocks only that material job. Original stays
  and other routes keep working.

### Slice 7: Redesign one prop in a new local scene

- **Status:** merged in #121
- **Merge:** on green
- **Depends on:** Slice 2a, Slice 5, workspace/18, workspace/19, workspace/20

The [empty Desktop trial](../../apps/scenaria/studio/live/README.md#new-scene-material-trial)
builds a new scene and runs one explicit Structure Control material change
on a saved prop. The [courtyard run](#evidence-for-the-next-experiment)
completed without repair and passed engineering checks. Artist review remains pending.

Rules:

- Keep the workspace separate from seeded trials. Enable material actions
  independently in the loopback API and worker. Ordinary prompts keep
  their existing routes.
- Freeze one registered Original and seed per action. Replays reuse the
  receipt. After settlement a new prompt keeps previous candidates.
- Compare with both effects, require the current revision and Original
  for Apply, and respect locks. Keep, undo and reopen preserve choices.
- Keep real artwork private and share only the synthetic demo.

## Considered and set aside

- Further plain image-to-image denoise or guidance sweeps leave shape and
  color tied together. The five settings exposed both failure modes.
- More Kontext seeds for structural changes lack supporting evidence.
  Regional edits produced a hard clipped patch.
- Lower thresholds would hide drift. Paid and hosted image APIs fall
  outside this local provider comparison.

## Risks

**Open choices and proposed defaults**

- **Production routing.** Before 6 settle how to identify supported
  classes, which methods and seeds to use, and what wait and recovery
  choices to show. Keep the explicit trial independent of those answers.
- **Duplicate or misbound work.** A lost receipt can duplicate work. In 4a
  distinguish replay from an explicit fresh pair and check both members.
  A late preview can target the wrong artwork. Bind Apply to the displayed
  job and compared revision in 5.
- **Interior changes.** The accepted Temple result includes a paler plinth.
  Flatter style and lost detail in the remaining results still await artist
  review. Rejection excludes that use from promotion.
  Pattern and broad color still need matched second held-out props.
- **Figure.** Before 4, decide with the owner whether to document the
  limitation or commission further tuning. Prefer documenting it and
  retaining direct color for whole props only.
- **Hosted use.** D55 connects the hosted worker to the same Desktop
  provider. Model availability grants no permission. The control and edit
  models share the base model's non-commercial license family. Keep hosted
  use disabled throughout. A future change requires separate license
  review and authorization.
- **Other findings.** In 2 and 3, block a route for unexplained movement
  against the documented pivot rules. Record expected differences for
  artist review. Defer a same-image matting comparison to follow-up if
  losses persist in 3. A flip command stays outside this plan.
