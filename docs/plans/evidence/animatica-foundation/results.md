# Animatica feasibility trial

December 26, 2026 · Strix and Desktop

The page compares four Flux-generated subjects with four original hand-drawn controls. The crossed-arm wizard demonstrates the difference between single-image bending and a two-part cut. Masked Flux removed the orb and left the crossed sleeves. Kontext exposed the torso and also changed the wider image. The generated cut rig uses a feathered Kontext patch and the original sleeve. Both the hand-drawn and generated cut rigs play in the Spine comparison.

## Inspect the evidence

- Open [site/index.html](site/index.html) through a loopback static server. The owner’s existing preview uses port 8791.
- Start with the generated [bend-only wave](evidence/generated/gen-mascot-wave-contact.png) and [cut wave](evidence/generated/gen-cut-wave-contact.png). The [hand-drawn comparison](evidence/wave-comparison.png) remains available as a control.
- In Cut, scroll through full-size 768 × 768 images and 1.5× shoulder and torso crops, on dark and light backdrops. In Spine output, select the generated wizard and scrub both renderers together.

## ComfyUI and Part 0 · Generated artwork

The SSH forward initially failed with “channel 2: open failed: administratively prohibited: open failed.” The follow-up used one-off Node commands running on Desktop against Desktop’s ComfyUI loopback. Each actual submission passed a fresh empty /queue check. When the queue was busy, the client exited before POST /prompt. GET /history was used to retrieve terminal status and /view to retrieve output. No server configuration or model files changed. Preview outputs and uploaded PNGs used ComfyUI’s temp storage. The original [inventory](evidence/object_info.json) and generated [workflows and histories](evidence/generated/) are retained locally. The histories include the exact model execution timestamps and prompt IDs.

All four subjects used flux1-dev-fp8.safetensors at 768 × 768, 20 steps, Euler sampler, simple schedule, guidance 3.5, CFG 1, and denoise 1. Each graph contains the exact original prompt and shares the painterly direction. A and B identifiers below refer to fill methods, independent of the mascot attempt number.

| Subject | Attempt / seed | Model execution | Visible result |
| --- | --- | ---: | --- |
| Fox wizard | 1 / 430131 | 28.734 s | The orb and paw appear in front of the robe. The forearm stops short of crossing the chest. [Workflow](evidence/generated/mascot-1.json) · [Image](evidence/generated/mascot-1-8-0.png) |
| Fox wizard | 2 / 430132 | 19.450 s | The magenta front sleeve clearly crosses the center of the torso. The paw overlaps the other forearm and the chest orb. Used for the rest of the trial. [Workflow](evidence/generated/mascot-2.json) · [Image](evidence/generated/mascot-2-8-0.png) |
| Scarab | 1 / 430135 | 18.293 s | A frontal gold scarab with an emerald and sharply separated wing details. [Workflow](evidence/generated/scarab.json) · [Image](evidence/generated/scarab-8-0.png) |
| Lantern | 1 / 430136 | 19.005 s | A brass and teal lantern with a plum tassel. The original chain enters at the top image boundary. [Workflow](evidence/generated/lantern.json) · [Image](evidence/generated/lantern-8-0.png) |
| Palm | 1 / 430137 | 19.398 s | Separate green fronds, a ringed trunk, and a visible floor and shadow in the source. [Workflow](evidence/generated/palm.json) · [Image](evidence/generated/palm-8-0.png) |

BiRefNet-general ran in one graph with four independent image inputs, one pass per subject, 52.900 s total. It returned each RGBA cutout and a grayscale mask. Mask blur and offset were zero and foreground-color refinement was off. The flat-color backdrop, floor and main cast shadows dropped out. The fox keeps the interior detail and its tail silhouette, with some softened outer fur. The scarab keeps its antennae and holes between the appendages, with a thin dark edge visible against the dark preview. The lantern retains the chain loop and tassel body. Its glow onto the background disappears, and some of the thinnest tassel strands fade or vanish. The palm retains the main gaps in the canopy, with the narrowest leaf tips softened. No large interior holes were apparent in the four BiRefNet cutouts. [Cutout graph](evidence/generated/cutouts.json) · [Fox](evidence/generated/cutouts-12-0-dark-review.png) · [Scarab](evidence/generated/cutouts-22-0-dark-review.png) · [Lantern](evidence/generated/cutouts-32-0-dark-review.png) · [Palm](evidence/generated/cutouts-42-0-dark-review.png)

## Part 1 · Hand-drawn bend controls

Each rig starts as a single RGBA texture. A 16 px grid retains cells that contain any nonzero alpha and splits each into two triangles. Each vertex uses normalized Gaussian weights from its distance to the bind-pose bone segments, with a 51 px falloff parameter. The [rigs](rigs/) contain the hand-placed anchors and tips, hierarchy, and keyframes. The page applies CPU-side linear blend skinning and draws the mesh with PixiJS 8.24.0 via WebGL. Roots receive translation, rotation and scale. Child bones inherit parent transforms and rotate locally. Smoothstep easing interpolates each segment. Idle runs for 3 s, win for 2.5 s, land for 1.8 s, and wave for 2.4 s.

| Fixture | Visible result |
| --- | --- |
| [Wizard](evidence/mascot-win-contact.png) | Idle has modest robe and head movement. Win and land visibly compress the body and then recover its outline. In wave, from 37.5% through 75%, the sleeve lifts but the blend also sweeps the opposite paw into the raised shape, narrows the robe, and pulls the belt and tail into a pointed smear. |
| [Scarab](evidence/scarab-win-contact.png) | Anticipation compresses the scarab, the jump stretches it, and the landing widens it. Metallic wing trim and the gem facets stretch with the shell. |
| [Lantern](evidence/lantern-idle-contact.png) | The tassel moves from one side to the other while the lantern casing moves less. The connector flexes with the swing, and the lower casing shares some of the motion near the anchor. |
| [Palm](evidence/palm-land-contact.png) | The fronds tilt as a group. Land changes the length and curve of the trunk, then settles. The loop resets to the upper drop position. |

An early capture exposed top-of-canvas cropping on tall jump poses. The final page gives the rig more framing space. All 112 final captures passed the top-edge and nonblank checks.

## Part 2 · Hand-drawn cut control

The hand-drawn polygon is an approximation of the sleeve, paw, and wand boundary. Compared with the separately authored arm at alpha ≥ 128, it covered 23,943 of 24,096 arm pixels and missed 153. It selected 3,290 extra pixels, including 2,325 where the clean body is opaque. That is 99.4% recall and 87.9% precision against this single fixture. A polygon-driven fill would therefore have to repair some unoccluded source pixels as well. The rig comparison uses the independently authored RGBA layers. [Mask measurements](evidence/control-mask-metrics.json) · [Polygon PNG](evidence/polygon-mask.png)

The two-part control uses three bones for the body mesh and two for the arm mesh. The arm is drawn above the body and rotates from the shared shoulder pivot. Through peak lift, the robe trim, belt, and hanging paw remain visible and the tail holds its outline. The raised wand overlaps the face, and the sleeve cap forms a visible shoulder edge. Across pixels where the authored arm is wholly transparent, the original composite and the clean plate have an RGB mean absolute difference of 0 on a 0–255 scale across 565,237 pixels. That follows from using the same authored body in both. There is no measured generated seam, color shift, or preservation outside a model edit mask.

## Render cost and verification

Chrome 159.0.8154.113 headless, ANGLE Vulkan SwiftShader software rendering, 384 × 384 drawing buffers, mesh overlay off. For each row, 20 warmup calls were followed by 120 samples, one per requestAnimationFrame. The timer wraps keyframe evaluation, CPU skinning, position buffer update and Pixi render submission for one scene. The timing excludes compositor presentation and asynchronous GPU completion. Layer-only rows hide and skip skinning the other layer. Values below are in milliseconds per frame. [Raw measurements](evidence/render-metrics.json)

| Mesh | Vertices | Triangles | Clip | Mean | Median | P95 |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| Wizard, single mesh | 731 | 1,276 | wave | 0.286 | 0.30 | 0.40 |
| Scarab | 493 | 872 | win | 0.261 | 0.20 | 0.40 |
| Lantern | 353 | 596 | idle | 0.225 | 0.20 | 0.30 |
| Palm | 512 | 842 | land | 0.177 | 0.20 | 0.30 |
| Cut, combined | 875 | 1,498 | wave | 0.231 | 0.20 | 0.40 |
| Cut, body only | 711 | 1,240 | wave | 0.205 | 0.20 | 0.30 |
| Cut, arm only | 164 | 258 | wave | 0.146 | 0.10 | 0.20 |

Playwright 1.66.1 verified clip selection, speed display, pause/play, overlay, moving nonblank captures, and width containment at 390 px, with no page errors or requests outside the local server. The first pause assertion read a WebGL back buffer after compositing and failed. The final check compares composited element screenshots. Final capture, timing and checks took 21.4 s. The code and assets stayed outside the repository. The tunnel PID 34932 and all four verification server PIDs 28972, 23008, 54876 and 54868 were gone at cleanup. Their ports had no listeners, and the Playwright browser was closed.

## Spine output

Part 3 used the existing hand-drawn scarab and the two-part wizard control. No image host was needed. [Page comparison](site/index.html#spine-output) · [Wizard wave at 1.2 s](evidence/spine-wave-comparison.png) · [Phone-width comparison](evidence/spine-phone.png)

### Export and playback

The newest available 4.2 release at the time of the trial was @esotericsoftware/spine-pixi-v8 **4.2.121**, with spine-core **4.2.121**. Its PixiJS peer range was ^8.16.0. The trial loaded and rendered the exported assets in **PixiJS 8.24.0**. The exporter follows the installed SkeletonJson parser for skins, weighted meshes and animation timelines, the installed TextureAtlas parser for regions, and the Pixi runtime’s asset and playback APIs. [Official Spine Pixi runtime documentation](https://esotericsoftware.com/spine-pixi)

[export-spine.mjs](export-spine.mjs) reads the trial rig and source RGBA textures. It uses the same grid and weight calculation as the browser, preserves triangle order and region-local UVs, and writes bone-local coordinates with their original weights. Each part gets one slot and one weighted mesh attachment in the default skin. Slot order draws the torso before the arm. Each atlas keeps full, unrotated 768 × 768 regions with two transparent pixels of padding per side. Both atlas pages use linear filtering and straight-alpha PNG input. Run node export-spine.mjs from the trial folder to reproduce the files.

| Rig | Bones | Slots | Exported clips | Skeleton JSON | Atlas | PNG |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| Scarab | 3 | 1 | idle, win, land | [76,083 B](site/spine/scarab.json) | [90 B](site/spine/scarab.atlas) | [67,502 B](site/spine/scarab.png) |
| Cut wizard | 5 | 2 | idle, wave | [123,144 B](site/spine/cut-wizard.json) | [138 B](site/spine/cut-wizard.atlas) | [125,126 B](site/spine/cut-wizard.png) |

**External time works.** The Pixi object is created with autoUpdate false. On a clip change, the page clears the track, restores the setup pose, and creates a non-looping track entry. For each comparison frame, it assigns the shared clock’s absolute seconds to TrackEntry.trackTime and calls Spine.update(0). The zero delta reapplies the pose and updates world transforms without advancing that clock. The page handles looping and pauses when the scrubber is moved. For each clip, jumping backward, forward, and back again produced identical PNGs at revisited times. That check covers pose sampling on clips without events, crossfades, or physics. [Runtime implementation](node_modules/@esotericsoftware/spine-pixi-v8/dist/Spine.js#L274) · [Comparison code](spine-compare.js)

### Image and frame cost measurements

Each clip was compared at the same eight equally spaced times as Parts 1–2. Both renderers drew 384 × 384 images at the same scale and offset. The exported frames were composited over #252b40. Each pixel’s error is the mean absolute difference of its R, G and B values on a 0–255 scale. The table gives the mean across all measured frames and pixels, the mean restricted to pixels with nonzero alpha in either image, and the largest individual pixel error. Rig-space vertex error compares matching positions before the display scale. Frame cost is mean and P95 in ms for one rig evaluation and render submission in the same SwiftShader environment, using 20 warmup calls and 120 samples per renderer and clip. The cost excludes pixel readback, display presentation, and asynchronous GPU completion. [Per-frame data](evidence/spine-metrics.json)

| Clip | Mean, all pixels | Mean, active pixels | Max, one pixel | Max vertex error, rig px | Animatica ms, mean / P95 | Spine ms, mean / P95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Scarab idle](evidence/spine-scarab-idle-contact.png) | 0.00009 | 0.00074 | 0.67 | 0.00007 | 0.141 / 0.200 | 0.162 / 0.200 |
| [Scarab win](evidence/spine-scarab-win-contact.png) | 0.02389 | 0.19840 | 63.33 | 0.50015 | 0.155 / 0.300 | 0.122 / 0.200 |
| [Scarab land](evidence/spine-scarab-land-contact.png) | 0.02808 | 0.24067 | 40.00 | 0.35273 | 0.118 / 0.200 | 0.119 / 0.200 |
| [Cut wizard idle](evidence/spine-cut-wizard-idle-contact.png) | 0.00022 | 0.00133 | 8.67 | 0.00009 | 0.235 / 0.300 | 0.169 / 0.300 |
| [Cut wizard wave](evidence/spine-cut-wizard-wave-contact.png) | 0.01722 | 0.10313 | 45.67 | 0.58343 | 0.197 / 0.300 | 0.128 / 0.200 |

The contact sheets place a difference image under each matched pair. The largest pixel difference occurred at pixel (126, 89) during scarab win at 25%, near the moving left wing edge. The highest individual channel error there was 78. The land climb-out moves outlines and trim by fractions of a pixel. The wave shows small shifts around the lifted wand, cuff and facial outline while the torso remains intact and the arm stays on top. A few pixels differed even at near-identical poses. There was no visible broad color shift, new seam, or missing region in the compared frames. The timings are local CPU-side measurements with 0.1 ms timer resolution, and differences of this size provide little basis for ranking renderer performance.

### Mapping limits

- All tested transform keys, position offsets, root squash/stretch, mesh topology, UVs, weights, and fixed draw order mapped. Runtime inspection confirmed 493 scarab vertices with three influences each, 711 torso vertices with three each, and 164 arm vertices with two each. No influence was truncated or pruned.
- Spine stores pixels in bone-local setup coordinates with Y up. The exporter flips Y for bind positions, offsets, and angles. The Pixi runtime’s Y-down convention returns the same display orientation. The mesh’s draw order comes from the slot array, and the renderer expects the default skin, slot attachment identifiers, atlas region metadata, and the 4.2 format marker.
- Smoothstep maps mathematically to a cubic Bézier with time controls at one third and two thirds of each segment and value controls at the segment’s endpoints. The Animatica renderer evaluates the polynomial directly. Spine 4.2 approximates the Bézier with nine precomputed control samples and linear interpolation. The short, fast translations and arm swings show the largest resulting offsets. Float precision and texture sampling can produce residual pixel differences even when the vertex positions agree.
- The export bakes the distance-to-segment skin weights. Hand-placed bone tips and the weight-generation formula remain in the Animatica source. The clip’s looping choice, display scale and offset, mesh guide, and scrubber are handled by the player. The animation duration comes from the final key on its timelines.
- The trial validates runtime loading of these JSON and atlas files. Spine Editor import, editing round trips, binary export, other Spine runtimes, and physical-device performance remain untested.

Playwright checked the five clips, nonblank frames from the four original rigs, deterministic backward seeks, play and scrub behavior, phone-width layout, and absence of external requests. The first pass found that the comparison controls could be used before both rigs finished loading. They now enable once both are ready. Pixi’s atlas loader creates local blob URLs during image decode, and the final network check recognizes their loopback origin. All three Part 3 loopback servers were stopped, with PIDs 28468, 45924 and 18876 and ports 53732, 57530 and 57793 verified clear. The Playwright browser was closed.


## Generated artwork · Bend and cut

The same mesh builder, easing and clip timing were reused. The four [generated rig files](rigs/) have new hand-placed bone anchors and tips. The generated wizard waves with the front shoulder and elbow on the opposite side from the illustrated control, so the arm-rotation signs are mirrored. Both generated wizard views use those same wave keys. The page presents generated and control art in adjacent cards. The generated evidence includes 14 contact sheets and 112 source frames.

- The generated fox’s idle keeps the brushed fur and robe shading recognizable. At maximum bend-only wave, the tail’s orange-and-white gradient fans into a bright streak across the coat. The muzzle, folds and gold trim pinch and drag with the sleeve. The control shows shape stretching too, while its simple flat shading makes the streaks less apparent. [Generated bend-only wave](evidence/generated/gen-mascot-wave-contact.png)
- The scarab’s engraving and jade sheen travel with the mesh. The win squat and jump temporarily widen and lengthen etched metal and gem facets, including the painted specular patch. [Scarab win](evidence/generated/gen-scarab-win-contact.png)
- The lantern tassel swings without changing layer order. Its dark painted strands bunch slightly at the connector, and the reflection stays attached to the glass as the metal housing moves. [Lantern idle](evidence/generated/gen-lantern-idle-contact.png)
- The palm’s frond highlights follow the deformation, and the trunk rings compress during squash. The canopy moves as a group with no new leaf overlap. [Palm land](evidence/generated/gen-palm-land-contact.png)

Generated mesh geometry and per-frame CPU skinning plus Pixi render submission were measured at 384 × 384 under Chrome SwiftShader. Each row has 120 timed frames after 20 warmups, with mesh guides off. The cost excludes synchronous pixel capture and full GPU completion. [Raw bend metrics](evidence/generated/bend-metrics.json)

| Mesh | Vertices | Triangles | Clip | Mean / P95 ms |
| --- | ---: | ---: | --- | ---: |
| Fox wizard, single mesh | 941 | 1,674 | wave | 0.340 / 0.500 |
| Scarab | 1,329 | 2,288 | win | 0.256 / 0.400 |
| Lantern | 434 | 700 | idle | 0.220 / 0.400 |
| Palm | 883 | 1,476 | land | 0.216 / 0.300 |
| Fox wizard, cut body + arm | 941 + 131 | 1,674 + 206 | wave | 0.271 / 0.400 |

### Arm mask and model fills

**SAM3 mask.** SAM3_Detect was registered. Its implementation accesses the SAM3-specific diffusion model through the MODEL input and expects SAM3 text conditioning for an open-vocabulary prompt. The installed checkpoints were the two Flux models, the installed diffusion UNETs were Kontext and Qwen-Image-Layered, and the only standalone text-encoder choice was Qwen. No SAM3 checkpoint or matching conditioning assets were available. There was no valid local model input for an execution attempt. I traced the sleeve, paw and orb by hand. The tight RGBA stencil covers 19,812 nonzero pixels. The binary repair mask dilates that trace by 8 px and marks 24,426 pixels. [Tight stencil](evidence/generated/arm-tight.png) · [Repair mask](evidence/generated/arm-mask.png) · [Mask overlay](evidence/generated/gen-mask-overlay.png)

| Method | Attempts and settings | Visible result |
| --- | --- | --- |
| A · LaMa | 0. AILab_LamaRemover was registered, but its required models/RMBG/Lama/big-lama.pt file was absent. Its load_model implementation would automatically attempt a Hugging Face download, so it was left unsubmitted. | No image. [Unsubmitted graph](evidence/generated/fill-a.json) |
| B · Flux masked inpaint | 1. flux1-dev-fp8.safetensors with the Scenaria VAEEncode/SetLatentNoiseMask shape, 20 Euler/simple steps, CFG 1, guidance 3.5, denoise .72, seed 430138, 28.994 s. | Removed the orb and pulled the chest fur down into the opening. It preserved both crossed sleeves and turned part of the front paw area brown. The torso remained occluded. [Workflow](evidence/generated/fill-b.json) · [Unaltered output](evidence/generated/fill-b-8-0.png) |
| C · Flux Kontext | 1. flux1-dev-kontext_fp8_scaled.safetensors, Flux dev checkpoint CLIP and VAE, ReferenceLatent, 20 Euler/simple steps, CFG 1, guidance 2.5, seed 430139, 33.177 s. | Revealed the chest fur and continuous dark teal and purple clothing with renewed gold trim. It also moved both arms into downward poses, redrew the lapels and belt, and changed shading across the character. Best torso material of the fills tested. [Workflow](evidence/generated/fill-c.json) · [Unaltered output](evidence/generated/fill-c-8-0.png) |
| D · Qwen-Image-Layered | 1. qwen_image_layered_fp8mixed.safetensors, qwen_2.5_vl_7b_fp8_scaled.safetensors, qwen_image_layered_vae.safetensors. Requested three layers at 768 × 768, 20 Euler/simple steps, CFG 2.5, shift 1, seed 430140, 178.291 s. | The four RGBA files were an almost opaque [composite-like image](evidence/generated/fill-d-8-0.png), an opaque [background with ground shadow](evidence/generated/fill-d-8-1.png), a mostly intact transparent [fox with the crossed arms still in place](evidence/generated/qwen-2-dark-review.png), and a transparent [overlapping partial fox with coat and leg holes](evidence/generated/qwen-3-dark-review.png). Neither transparent output isolates the arm or exposes the torso. [Workflow](evidence/generated/fill-d.json) |

For Kontext, I compared the unaltered 768 × 768 output with the original RGB outside the binary repair mask. Across 565,398 outside-mask pixels, mean absolute RGB channel difference was **7.1272 / 255**. 517,768 pixels (91.58%) changed in at least one channel, including low-amplitude background differences. The largest pixel-mean RGB difference outside the mask was 187.67. Masked Flux’s mean by the same calculation was 1.7656 / 255. These are direct pixel comparisons before cutout, blending, or palette adjustment. [Metrics](evidence/generated/pixel-metrics.json) · [Amplified Kontext difference](evidence/generated/gen-delta-c.png) · [Amplified masked Flux difference](evidence/generated/gen-delta-b.png)

The cut rig uses only the feathered Kontext chest patch over the original BiRefNet cutout, preserving the original pixels beyond the local blend area. The tight stencil extracts the original sleeve and orb as a separately skinned mesh with a shoulder pivot. When the arm rises, the chest stays stable and the foreground orb moves with the sleeve. A traced sleeve edge, residual glow at the collar, and the far crossed sleeve remain visible. The patch avoids using Kontext’s two new downward sleeves, though it also keeps the original far sleeve, whose occluded section is unavailable. See [the generated cut wave](evidence/generated/gen-cut-wave-contact.png), [the body plate](evidence/generated/gen-cut-body.png), and [the lifted arm](evidence/generated/gen-cut-arm-dark-review.png). The page shows the source, mask, B and C on the shared BiRefNet alpha, the two rig layers and all D outputs, at full size and with a 1.5× chest crop on dark and light backgrounds. Links beside B and C open the untouched outputs.

### Generated wizard · Spine output

The same exporter wrote a [154,591 B skeleton JSON](site/spine/generated-wizard.json), [144 B atlas](site/spine/generated-wizard.atlas), and [597,707 B PNG](site/spine/generated-wizard.png). The loaded Spine mesh reports 941/131 vertices and 1,674/206 triangles for the body/arm slots with 3/2 bone influences per vertex. Both clips use the page’s shared externally driven clock and reproduced identical frames after backward seeks. [Generated comparison](site/index.html#spine-output) · [Raw metrics](evidence/generated/spine-metrics.json)

| Clip | Mean / max per-pixel RGB difference | Max rig vertex difference | Animatica / Spine mean frame cost |
| --- | ---: | ---: | ---: |
| [Idle](evidence/generated/spine-generated-wizard-idle-contact.png) | 0.00027 / 5.33 | 0.00009 px | 0.248 / 0.168 ms |
| [Wave](evidence/generated/spine-generated-wizard-wave-contact.png) | 0.02270 / 33.33 | 0.43162 px | 0.254 / 0.163 ms |

Eight poses per clip were measured at 384 × 384 with the same timing method as Part 3. Motion differences concentrate near the sleeve, orb and shoulder outline. The visible seam belongs to the input rig and appears in both panels. Playwright checked all generated contact sheets, both Spine clips, shared seeking, the ten-image gallery, the 390 px layout and external-request isolation. [Final UI check](evidence/generated/site-check.json)

### Cleanup and remaining limits

The Desktop scratch folder and the 19 trial PreviewImage files and upload subfolder were removed after the final successful history retrieval. No ComfyUI, SSH forward, or background worker was left by this run. Local verification servers 48000, 25780 and 20704 and their Playwright browsers stopped. The existing port 8791 owner preview stayed running. [Desktop cleanup record](evidence/generated/desktop-cleanup.json)

The trial compares one generated overlap, one traced mask, and one model run per available fill. The two unavailable weights leave SAM3 and LaMa quality unmeasured. The results also leave repeatability across costumes and poses, production visual approval, and device frame rates open.

## Redraw route

This follow-up tested two neutral-pose seeds per character and two ways to generate bones from the chosen redraw. The fox is the original crossed-arm fox from the first trial. The parrot was newly generated with Flux dev. All Desktop model calls used ComfyUI loopback, one graph at a time after an empty queue check. Each workflow JSON records its full prompt, seed, and settings, and each history records execution timestamps, status, and output files.

### Neutral pose

| Character | Source and seed comparison | Selected redraw and visible differences |
| --- | --- | --- |
| Fox wizard | [Original and both seeds](evidence/redraw/fox-redraws.png) | **441101.** The sleeves and hands are farther apart, robe and belt proportions are close, and the boots and face markings remain recognizable. Both seeds replace the crossed magenta forearms with teal sleeves and turn the small held orb into a large floating chest light. Both retain overlap between the tail and lower coat. Seed 441102 keeps both arms closer to the sides, lengthens the belt panel, and makes the pose more rigid. |
| Pirate parrot | [Original and both seeds](evidence/redraw/parrot-redraws.png) | **441104.** The wings open farther from the body and the turquoise pendant, tricorn, gold edging, and leather vest remain recognizable. The eyes and beak rotate toward the front, the arms gain wider blue wing vanes, and belt details change. Seed 441103 has stronger wing-to-vest overlap and a broader, more symmetric head. Both preserve the tail partly behind the legs. |

### Masks, narrow fills, and rig construction

No weights were downloaded. Meta's original SAM3 and SAM3.1 repositories require a Hugging Face login and access terms. The file in ComfyUI's example workflow is identified as a third-party repack of the Meta weights. That is outside the owner’s original-publisher rule. No SAM3 job was submitted. [Meta SAM3](https://huggingface.co/facebook/sam3) · [Meta SAM3.1](https://huggingface.co/facebook/sam3.1) · [Comfy-Org repack description](https://huggingface.co/Comfy-Org/sam3.1)

BiRefNet supplied whole-character alpha. For each part, a Kontext removal produced a separate comparison against the fixed selected neutral reference. The fallback computed absolute RGB difference on a 4 px grid, thresholded at 25/255, used a simple opening and closing, and retained the largest component inside a broad anatomical search region. Raw masks are saved independently. The visible rig uses an explicit foreground partition: the difference score and region prior compete for each source cell, and small islands are reassigned through adjacent foreground. Consequently, the parts cover the character even when the raw removal mask has gaps. The table reports how often an assigned cell had no support from that part’s cleaned difference mask.

The geometric rig fits a principal axis to the assigned silhouette of each part. It places the joint at the mean of shared candidate-contact cells with the torso when those are available, otherwise at the actual partition contact, and falls back to one end of the axis for an isolated part. A second joint divides the part toward its far end. The one-pass vision rig records the model’s direct joint estimates from one view of each selected neutral picture. Those JSON coordinates were saved before part assembly or animation and were kept fixed. Both methods seed distance along each of two bone segments and use four-neighbor geodesic distance inside the part silhouette to blend between them. Each mesh sees only its own bone chain. The playback applies a shared root motion across parts.

Eight judgment calls were tracked: two character briefs, two neutral candidate choices, two one-pass vision skeletons, one shared choice to test both shoulder seams, and one decision to retry the parrot with explicit wing wording. The tail side was supplied alongside each neutral choice. Part outlines, weight assignments and geometric bone locations were then computed.

### Model runs and timings

Model times are server-reported execution durations. All submissions succeeded unless a row records an error. Busy preflight checks did not submit a graph. Art and redraws used the existing Flux dev and Kontext graphs at 768 × 768, 20 Euler/simple steps and CFG 1. Context guidance was 2.5. The joint fill uses masked flux1-dev-fp8 at 768 × 768 with 20 Euler/simple steps, guidance 3.5 and denoise 0.55. The BiRefNet passes used BiRefNet-general with default zero blur and offset.

| Run | Seed | Model time | Workflow and result |
| --- | ---: | ---: | --- |
| fox-neutral-1 | 441101 | 41.032 s | [Graph](evidence/redraw/fox-neutral-1.json) · [History](evidence/redraw/fox-neutral-1-history.json) · [Image](evidence/redraw/fox-neutral-1-8-0.png) |
| fox-neutral-2 | 441102 | 21.526 s | [Graph](evidence/redraw/fox-neutral-2.json) · [History](evidence/redraw/fox-neutral-2-history.json) · [Image](evidence/redraw/fox-neutral-2-8-0.png) |
| fox-segment | — | 33.184 s | [Graph](evidence/redraw/fox-segment.json) · [History](evidence/redraw/fox-segment-history.json) · [Image](evidence/redraw/fox-segment-8-0.png) |
| fox-remove-head | 441200 | 35.597 s | [Graph](evidence/redraw/fox-remove-head.json) · [History](evidence/redraw/fox-remove-head-history.json) · [Image](evidence/redraw/fox-remove-head-8-0.png) |
| fox-remove-torso | 441201 | 22.534 s | [Graph](evidence/redraw/fox-remove-torso.json) · [History](evidence/redraw/fox-remove-torso-history.json) · [Image](evidence/redraw/fox-remove-torso-8-0.png) |
| fox-remove-left-arm | 441202 | 20.800 s | [Graph](evidence/redraw/fox-remove-left-arm.json) · [History](evidence/redraw/fox-remove-left-arm-history.json) · [Image](evidence/redraw/fox-remove-left-arm-8-0.png) |
| fox-remove-right-arm | 441203 | 25.030 s | [Graph](evidence/redraw/fox-remove-right-arm.json) · [History](evidence/redraw/fox-remove-right-arm-history.json) · [Image](evidence/redraw/fox-remove-right-arm-8-0.png) |
| fox-remove-left-leg | 441204 | 21.181 s | [Graph](evidence/redraw/fox-remove-left-leg.json) · [History](evidence/redraw/fox-remove-left-leg-history.json) · [Image](evidence/redraw/fox-remove-left-leg-8-0.png) |
| fox-remove-right-leg | 441205 | 20.322 s | [Graph](evidence/redraw/fox-remove-right-leg.json) · [History](evidence/redraw/fox-remove-right-leg-history.json) · [Image](evidence/redraw/fox-remove-right-leg-8-0.png) |
| fox-remove-tail | 441206 | 25.067 s | [Graph](evidence/redraw/fox-remove-tail.json) · [History](evidence/redraw/fox-remove-tail-history.json) · [Image](evidence/redraw/fox-remove-tail-8-0.png) |
| fox-joint-fill | 441301 | 20.912 s | [Graph](evidence/redraw/fox-joint-fill.json) · [History](evidence/redraw/fox-joint-fill-history.json) · [Image](evidence/redraw/fox-joint-fill-8-0.png) |
| parrot | 441100 | 85.004 s | [Graph](evidence/redraw/parrot.json) · [History](evidence/redraw/parrot-history.json) · [Image](evidence/redraw/parrot-8-0.png) |
| parrot-neutral-1 | 441103 | 19.221 s | [Graph](evidence/redraw/parrot-neutral-1.json) · [History](evidence/redraw/parrot-neutral-1-history.json) · [Image](evidence/redraw/parrot-neutral-1-8-0.png) |
| parrot-neutral-2 | 441104 | 18.626 s | [Graph](evidence/redraw/parrot-neutral-2.json) · [History](evidence/redraw/parrot-neutral-2-history.json) · [Image](evidence/redraw/parrot-neutral-2-8-0.png) |
| parrot-segment | — | 2.148 s | [Graph](evidence/redraw/parrot-segment.json) · [History](evidence/redraw/parrot-segment-history.json) · [Image](evidence/redraw/parrot-segment-8-0.png) |
| parrot-remove-head | 441210 | 22.906 s | [Graph](evidence/redraw/parrot-remove-head.json) · [History](evidence/redraw/parrot-remove-head-history.json) · [Image](evidence/redraw/parrot-remove-head-8-0.png) |
| parrot-remove-torso | 441211 | 26.489 s | [Graph](evidence/redraw/parrot-remove-torso.json) · [History](evidence/redraw/parrot-remove-torso-history.json) · [Image](evidence/redraw/parrot-remove-torso-8-0.png) |
| parrot-remove-left-arm | 441212 | 22.012 s | [Graph](evidence/redraw/parrot-remove-left-arm.json) · [History](evidence/redraw/parrot-remove-left-arm-history.json) · [Image](evidence/redraw/parrot-remove-left-arm-8-0.png) |
| parrot-remove-right-arm | 441213 | 20.470 s | [Graph](evidence/redraw/parrot-remove-right-arm.json) · [History](evidence/redraw/parrot-remove-right-arm-history.json) · [Image](evidence/redraw/parrot-remove-right-arm-8-0.png) |
| parrot-remove-left-leg | 441214 | 20.443 s | [Graph](evidence/redraw/parrot-remove-left-leg.json) · [History](evidence/redraw/parrot-remove-left-leg-history.json) · [Image](evidence/redraw/parrot-remove-left-leg-8-0.png) |
| parrot-remove-right-leg | 441215 | 19.852 s | [Graph](evidence/redraw/parrot-remove-right-leg.json) · [History](evidence/redraw/parrot-remove-right-leg-history.json) · [Image](evidence/redraw/parrot-remove-right-leg-8-0.png) |
| parrot-remove-tail | 441216 | 20.470 s | [Graph](evidence/redraw/parrot-remove-tail.json) · [History](evidence/redraw/parrot-remove-tail-history.json) · [Image](evidence/redraw/parrot-remove-tail-8-0.png) |
| parrot-remove-left-wing | 441217 | 21.620 s | [Graph](evidence/redraw/parrot-remove-left-wing.json) · [History](evidence/redraw/parrot-remove-left-wing-history.json) · [Image](evidence/redraw/parrot-remove-left-wing-8-0.png) |
| parrot-remove-right-wing | 441218 | 26.187 s | [Graph](evidence/redraw/parrot-remove-right-wing.json) · [History](evidence/redraw/parrot-remove-right-wing-history.json) · [Image](evidence/redraw/parrot-remove-right-wing-8-0.png) |
| parrot-joint-fill | 441302 | 19.366 s | [Graph](evidence/redraw/parrot-joint-fill.json) · [History](evidence/redraw/parrot-joint-fill-history.json) · [Image](evidence/redraw/parrot-joint-fill-8-0.png) |

Model execution from the existing fox image through both redraw candidates and the playable rig took 287.19 s. The parrot took 344.81 s including original generation, or 259.81 s starting from its flat painting. These totals exclude file transfer, local mesh building, time between jobs, and review. The original fox generation belongs to the first trial, documented above.


### Per-part evidence

Raw difference masks count retained 4 px grid cells. Unsupported cells are final foreground assignments outside the matching raw mask. Invented pixels are the additional, model-painted torso pixels taken from the small seam repair. All other part RGB pixels come from the neutral redraw.

| Character / part | Raw cells | Unsupported cells | Part pixels | Invented pixels | Visible boundary | Evidence |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| fox / head | 2215 | 220 | 39562 | 0 | Cut includes some collar and a sliver of the orb glow. | [Mask](evidence/redraw/fox-raw-head.png) · [Part](evidence/redraw/fox-part-head.png) |
| fox / torso | 0 | 1767 | 29568 | 1296 | Raw mask empty. Partition keeps central cloth, with side panels lost to adjacent parts. | [Mask](evidence/redraw/fox-raw-torso.png) · [Part](evidence/redraw/fox-part-torso.png) |
| fox / left-arm | 751 | 193 | 15277 | 0 | Glove and most sleeve present. High shoulder stays with the torso. | [Mask](evidence/redraw/fox-raw-left-arm.png) · [Part](evidence/redraw/fox-part-left-arm.png) |
| fox / right-arm | 700 | 1173 | 30888 | 0 | Sleeve carries a strip of coat, gold edging, and orb pixels. | [Mask](evidence/redraw/fox-raw-right-arm.png) · [Part](evidence/redraw/fox-part-right-arm.png) |
| fox / left-leg | 0 | 1023 | 16771 | 0 | Raw mask empty. Boot and long coat strip are attached. | [Mask](evidence/redraw/fox-raw-left-leg.png) · [Part](evidence/redraw/fox-part-left-leg.png) |
| fox / right-leg | 258 | 1310 | 25704 | 0 | Boot and wide purple robe panel are attached. | [Mask](evidence/redraw/fox-raw-right-leg.png) · [Part](evidence/redraw/fox-part-right-leg.png) |
| fox / tail | 1416 | 215 | 27201 | 0 | Outer fur preserved. Hard crop at coat and a neighboring notch. | [Mask](evidence/redraw/fox-raw-tail.png) · [Part](evidence/redraw/fox-part-tail.png) |
| parrot / head | 3973 | 255 | 64438 | 0 | Hat and face present. Part includes a wedge of shirt or shoulder trim. | [Mask](evidence/redraw/parrot-raw-head.png) · [Part](evidence/redraw/parrot-part-head.png) |
| parrot / torso | 0 | 2652 | 43776 | 1344 | Raw mask empty. Vest and buckle are recognizable, with jagged shoulders. | [Mask](evidence/redraw/parrot-raw-torso.png) · [Part](evidence/redraw/parrot-part-torso.png) |
| parrot / left-arm | 1632 | 980 | 42813 | 0 | Blue feathers are coherent. Sleeve carries leather vest and belt pixels. | [Mask](evidence/redraw/parrot-raw-left-arm.png) · [Part](evidence/redraw/parrot-part-left-arm.png) |
| parrot / right-arm | 0 | 2903 | 46967 | 0 | Raw mask empty. Prior supplies wing and cuff, with vest pixels on the inner edge. | [Mask](evidence/redraw/parrot-raw-right-arm.png) · [Part](evidence/redraw/parrot-part-right-arm.png) |
| parrot / left-leg | 358 | 1165 | 25977 | 0 | Foot retained. Red belly and a strip of vest are assigned to the leg. | [Mask](evidence/redraw/parrot-raw-left-leg.png) · [Part](evidence/redraw/parrot-part-left-leg.png) |
| parrot / right-leg | 342 | 1423 | 23221 | 0 | Foot retained with stray vest and tail pixels at the hip. | [Mask](evidence/redraw/parrot-raw-right-leg.png) · [Part](evidence/redraw/parrot-part-right-leg.png) |
| parrot / tail | 655 | 463 | 19980 | 0 | Long feathers retained with a leather sliver at the root. | [Mask](evidence/redraw/parrot-raw-tail.png) · [Part](evidence/redraw/parrot-part-tail.png) |

### What looked wrong

- Fox removal behaved asymmetrically as a mask experiment even when reference alignment stayed fairly good. Both single-arm prompts removed both sleeves. The head removal substituted a pale head form and shifted parts of the body, so the raw face mask has holes. The torso prompt produced almost no useful torso change and the viewer-left leg yielded no clean removed region. The tail change was more localized but missed fur near the coat.
- The fox’s final head carries some collar and glow. The right sleeve includes a strip of coat and gold trim, both leg pieces include coat panels that should stay on the torso, and the tail has a hard boundary where it meets the coat. The geometric left shoulder lands below the anatomical shoulder. The geometric right arm chain follows its mixed sleeve/coat silhouette upward from a low contact point.

- Neither parrot arm prompt produced meaningful wing removal. Rewording both to name the wing explicitly gave two different failure modes: the viewer-left request replaced both blue wings with white sleeves and black gloves, while the viewer-right request retained the blue wings. Within the spatial prior, the first edit supported much of the left wing. The right wing and the torso were assembled entirely from priors and neighboring foreground. Both feet gave useful small residuals, while the leg masks omitted most of the red thigh.
- The parrot head part includes a slice of the collar. Both wing roots have extra vest and cuff pixels, the legs carry burgundy body feather clumps, and the tail root includes a patch of leather. The geometric left-wing hinge sits low at the vest contact. The one-pass vision hinge is higher and lifts the wing with more clearance, but reveals the sawtooth clothing boundary. The fox shows the same low-pivot problem on the geometry wave. The previous cut fox keeps a more coherent sleeve boundary; the redraw fox keeps the tail stable during its wave because of the part-local skinning.

The page provides the [raw masks and parts for the fox](evidence/redraw/fox-masks-and-parts.png) and [parrot](evidence/redraw/parrot-masks-and-parts.png), a [parrot exploded view](evidence/redraw/parrot-exploded.png), and [the two fox rigs beside the previous cut wave](evidence/redraw/fox-wave-with-prior.png). Each contact sheet shows the geometry and the vision rig at eight matched phases: [fox idle](evidence/redraw/fox-idle-contact.png), [fox win](evidence/redraw/fox-win-contact.png), [fox wave](evidence/redraw/fox-wave-contact.png), [parrot idle](evidence/redraw/parrot-idle-contact.png), [parrot win](evidence/redraw/parrot-win-contact.png), and [parrot wave](evidence/redraw/parrot-wave-contact.png).


### Small joint fills

Both masked Flux jobs completed. The [fox crops](evidence/redraw/fox-joint-review.png) show a quiet teal fold change at the viewer-left shoulder. On the other side, the computed contact drifted inward onto the glowing orb and repainted part of the light. The [parrot crops](evidence/redraw/parrot-joint-review.png) show brown leather and orange-gold shading carried into the overlap, with a small displaced trim mark near the inner vest. Mask area was 2,080 px for the fox and 2,160 px for the parrot. Only the parts of the masks under the arm or wing were used as a backing extension. This added 1,296 model-painted pixels to the fox torso and 1,344 to the parrot torso. The limited strip avoids the broad redesign seen in the first trial’s large repair, while the cut edges and misplaced seams remain visible. The coarser 4 px mask grid contributes stair steps at the joins.

### Verification and cleanup

Playwright checked 48 paired frames, movement across idle, win and wave, the exploded view, the controls, and the 390 px layout. Both verification browsers closed. Local server PIDs 42568 and 53120 were stopped, and port 8791 was left running. The Desktop scratch folder and its ComfyUI temp uploads were deleted, and the 27 trial preview PNGs were removed from ComfyUI temp storage after copying. A final read showed an empty Desktop queue. [Browser check](evidence/redraw/browser-check.json) · [Desktop cleanup](evidence/redraw/desktop-cleanup.json)

### What this still does not establish

- Reliable fully automatic extraction. The playable rigs depended on anatomical priors where model edits gave little or misleading difference.
- Whether a text-prompted part segmenter would improve the masks. The official SAM checkpoints were ineligible for this trial.
- Reliable seam placement or artist-ready motion across costumes. Narrow fills need correct joint masks, and a longer test would need more characters and poses.

## Generated sequence · model selection before download

The official ComfyUI Wan example uses the lightweight Wan 2.1 1.3B text-to-video model and an FP8 text encoder. It uses core nodes already exposed on Desktop. This is the lowest-risk documented route assessed for a 12 GB card. The larger Wan variants need more memory, and the other local video families were unnecessary once this documented workflow qualified. The public Apache-2.0 Comfy-Org files require no credentials. Desktop C: had 567,000,666,112 free bytes. The planned 9,828,025,775 B leaves more than 50 GB free. [Official workflow](https://comfyanonymous.github.io/ComfyUI_examples/wan/)

| Source | Bytes | Published SHA-256 | Destination |
| --- | ---: | --- | --- |
| [wan2.1_t2v_1.3B_fp16.safetensors](https://huggingface.co/Comfy-Org/Wan-2.1/resolve/main/split_files/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors) | 2838303560 | `be531024cd9018cb5b48c40cfbb6a6191645b1c792eb8bf4f8c1c6e10f924dc5` | `C:/ComfyUI/ComfyUI_windows_portable/ComfyUI/models/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors` |
| [umt5_xxl_fp8_e4m3fn_scaled.safetensors](https://huggingface.co/Comfy-Org/Wan-2.1/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors) | 6735906897 | `c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68` | `C:/ComfyUI/ComfyUI_windows_portable/ComfyUI/models/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors` |
| [wan_2.1_vae.safetensors](https://huggingface.co/Comfy-Org/Wan-2.1/resolve/main/split_files/vae/wan_2.1_vae.safetensors) | 253815318 | `2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b` | `C:/ComfyUI/ComfyUI_windows_portable/ComfyUI/models/vae/wan_2.1_vae.safetensors` |

## Live effects

The renderer-independent simulation takes recipe, integer seed and absolute seconds. Every particle derives its parameters from a stable integer ID. Drag and gravity are evaluated analytically; spin and appearance are sampled from age. Pixi draws the current sprite states. The seek test jumped backward and forward and produced byte-identical 1.12 s canvas captures. [First](evidence/effects/seek-original.png) · [Backward seek](evidence/effects/seek-backward.png) · [Forward seek](evidence/effects/seek-forward.png)

Shared simulation source is 1,740 / 830 B raw / gzip before bundling. The scarab sheen uses a live gradient clipped by the existing scarab PNG alpha; its picture cost is zero when the scarab is already loaded, or 1,340,519 / 1,302,136 B for the existing scarab PNG on a cold load. There is no sheen frame sheet. [Sheen](evidence/effects/sheen.png)

| Effect | Recipe bytes raw / gzip | Picture bytes raw / gzip | Total raw / gzip |
| --- | --- | --- | --- |
| coin | 312 / 228 | 16,184 / 16,207 | 16,496 / 16,435 |
| sparkle | 306 / 223 | 486 / 509 | 792 / 732 |
| ember | 325 / 237 | 430 / 453 | 755 / 690 |

The table lists each default recipe and its picture as independent downloads. Sprites need a shared renderer and simulation code. Other trial variants, reports, and preview recordings are outside the game payload.

Coin art used one Flux dev output (seed 452101), one BiRefNet pass, and an analytic orthographic turn with foreshortening, a gold side edge and a moving highlight. 12 and 24 frames both complete a turn in half a second. All four versions are selectable in the page. [Coin shower crops](evidence/effects/coin-shower-comparison.png)

| Sheet | Frames × px | PNG bytes raw / gzip | WebP bytes raw / gzip |
| --- | --- | --- | --- |
| Coin | 12 × 64 | 65,043 / 64,924 | 16,184 / 16,207 |
| Coin | 12 × 128 | 250,678 / 249,592 | 46,822 / 46,855 |
| Coin | 24 × 64 | 128,958 / 128,771 | 32,438 / 32,466 |
| Coin | 24 × 128 | 497,873 / 496,282 | 95,406 / 95,454 |

## Generated sequence

Wan 2.1 T2V 1.3B ran locally at 320 × 320 and generated 25 frames per attempt. The first take mostly held an upright flame and then a stylized fire icon, with little dissipation. The second take reads as a sharp radial explosion with colored spikes and ends in a gray puff. Several sparks reach or cross the frame edge. Frames 0–2 of the second take flashed white across the entire image. I kept source frames 3–24 as the usable 1.375 s segment at 16 fps, preserving all originals separately. The 16-frame sheet samples that segment uniformly. The 24-frame sheet nearest-resamples the 22 source frames and repeats two samples.

The brightness pass uses a 12/255 threshold on maximum RGB channel for coverage. It normalizes remaining RGB by pixel brightness before using additive blending. BiRefNet-general independently masks each frame and composites with ordinary alpha. Both extraction routes use the same selected time range. The background and particle previews render the sheet live; there is no baked replay of a particle simulation.

The second generation took 16.317 s. Its sampled GPU board memory peaked at 11,022 MiB of 12,282 MiB across 25 readings taken about 0.6 s apart, including other board allocations. This is a sampled board high-water mark. The first attempt lacks a comparable peak trace. [GPU samples](evidence/effects/gpu-explosion-2.jsonl)

All three predeclared model files downloaded successfully and matched the listed size and SHA-256. The files remain in Desktop's documented model directories for reuse and can be identified by those exact paths. [Verified downloads](evidence/effects/downloads.jsonl)


On dark, brightness extraction retains the narrow high-energy spokes and gives a pale translucent smoke ending. At the smoke stage it also reveals residual blue-gray background blocks and halos. On light, additive summation clips much of the burst and smoke to white, losing color and shape. BiRefNet preserves an orange core and a darker cloud on light, and removes the residual square background. It suppresses or softens thin sparks, and the smoke edge behaves like an opaque cutout that changes in discrete steps. The source itself has an abrupt bright-to-gray jump near the end. At 128 px the burst reads more like a sharp star sprite than volumetric fire; several tips touch or exceed the source crop. The 256 px variants preserve more thin color streaks. The 16-frame sequences step more obviously than the 24-frame sequences. The late block pattern is visible in the source as well as the brightness sheet. [Extraction progression against both backdrops](evidence/effects/explosion-progression.png) · [Page captures including one-shot particles](evidence/effects/explosion-comparison.png)

The trial scratch folder, uploaded inputs and 77 ComfyUI preview files were removed after copying. Desktop ComfyUI was left running, along with the owner’s existing port 8791 preview. Trial browsers and loopback test servers closed. The only retained Desktop changes are the verified model weights above. [Scratch cleanup](evidence/effects/desktop-cleanup.json) · [Per-file raw and gzip inventory](evidence/effects/file-sizes.tsv)

| Job | Seed | Time | Output | Workflow |
| --- | --- | --- | --- | --- |
| coin | 452101 | 41.765 s | 1 · success | [Graph](evidence/effects/coin.json) · [History](evidence/effects/coin-history.json) |
| coin-mask | — | 9.439 s | 1 · success | [Graph](evidence/effects/coin-mask.json) · [History](evidence/effects/coin-mask-history.json) |
| explosion | 452102 | 14.645 s | 25 · success | [Graph](evidence/effects/explosion.json) · [History](evidence/effects/explosion-history.json) |
| explosion-2 | 452103 | 16.317 s | 25 · success | [Graph](evidence/effects/explosion-2.json) · [History](evidence/effects/explosion-2-history.json) |
| explosion-mask-2 | — | 150.318 s | 25 · success | [Graph](evidence/effects/explosion-mask-2.json) · [History](evidence/effects/explosion-mask-2-history.json) |

| Sheet | Frames × px | PNG bytes raw / gzip | WebP bytes raw / gzip |
| --- | --- | --- | --- |
| brightness | 16 × 128 | 342,641 / 342,401 | 135,558 / 135,621 |
| brightness | 16 × 256 | 1,170,385 / 1,165,906 | 404,350 / 404,489 |
| brightness | 24 × 128 | 484,086 / 483,171 | 201,478 / 201,433 |
| brightness | 24 × 256 | 1,649,434 / 1,640,124 | 609,856 / 609,932 |
| birefnet | 16 × 128 | 357,107 / 356,468 | 130,750 / 130,799 |
| birefnet | 16 × 256 | 1,160,024 / 1,155,259 | 387,766 / 387,629 |
| birefnet | 24 × 128 | 487,098 / 485,673 | 187,178 / 186,989 |
| birefnet | 24 × 256 | 1,584,658 / 1,577,693 | 564,650 / 563,616 |

## Download size

Both standalone players are minified ES-module builds with PixiJS 8.24.0. The Spine player additionally uses the official 4.2.121 packages. The Pixi reference initializes a renderer and loads one picture. Raw attribution comes from esbuild’s minified-module counts; the remaining bytes are bundle scaffolding. Gzip is measured for the whole file because compressed chunks share a dictionary. Compared with the Pixi reference, the standalone Spine build adds 177,580 / 49,781 B and the Animatica build adds 9,580 / 3,302 B. Those deltas include additional engine modules each playback path pulls in. [Standalone measurements](evidence/effects/bundle-sizes.json)

| Build | Bundle raw / gzip | pixi.js attributable raw | Spine packages attributable raw | Other attributed raw |
| --- | --- | --- | --- | --- |
| pixi | 608,750 / 179,490 | 582046 | 0 | 25778 |
| spine | 786,330 / 229,271 | 582365 | 176773 | 26266 |
| own | 618,330 / 182,792 | 589644 | 0 | 27760 |

The generated fox Spine JSON is 154,591 / 49,312 B and the generated scarab Spine JSON is 200,450 / 61,168 B. The installed runtime has binary readers and does not include a binary skeleton writer. No .skel size was estimated.

Adaptive meshes recursively subdivide cells near nonzero-alpha edges and bone joints. Coarse-cell polygons reuse neighboring edge vertices, avoiding T-junctions. Geometry is measured against the dense renderer at 384 × 384, eight phases per clip. Errors are on a 0–255 RGB scale after compositing on the same dark backdrop. Max is the largest individual pixel-mean error; mean is over all sampled pixels. A high max can describe a localized edge shift. [Raw comparisons](evidence/effects/adaptive-metrics.json)

| Rig / mesh | Vertices | Triangles | JSON raw / gzip | Mean RGB error | Max pixel error | Worst sample |
| --- | --- | --- | --- | --- | --- | --- |
| fox / dense | 1072 | 1880 | 51,983 / 14,963 | — | — | — |
| fox / low | 178 | 272 | 8,335 / 2,594 | 0.0895 | 157.00 | wave 0.5 |
| fox / medium | 476 | 774 | 22,200 / 6,547 | 0.0579 | 96.67 | idle 0.75 |
| fox / high | 901 | 1538 | 42,832 / 12,504 | 0.0114 | 26.67 | idle 0.25 |
| scarab / dense | 1329 | 2288 | 67,470 / 18,361 | — | — | — |
| scarab / low | 208 | 340 | 10,467 / 2,987 | 0.2509 | 116.33 | idle 0.25 |
| scarab / medium | 586 | 976 | 28,712 / 7,971 | 0.1693 | 80.00 | idle 0.25 |
| scarab / high | 1082 | 1794 | 52,691 / 14,421 | 0.0695 | 63.00 | idle 0.25 |

fox worst samples: [low](evidence/effects/fox-low-worst.png) · [medium](evidence/effects/fox-medium-worst.png) · [high](evidence/effects/fox-high-worst.png)

scarab worst samples: [low](evidence/effects/scarab-low-worst.png) · [medium](evidence/effects/scarab-medium-worst.png) · [high](evidence/effects/scarab-high-worst.png)

| Atlas resolution | Format | Picture raw / gzip |
| --- | --- | --- |
| 1544 × 772 | PNG | 597,291 / 585,402 |
| 1544 × 772 | WEBP | 48,138 / 46,970 |
| 1544 × 772 | AVIF | 28,800 / 28,665 |
| 772 × 386 | PNG | 164,234 / 162,511 |
| 772 × 386 | WEBP | 23,938 / 23,830 |
| 772 × 386 | AVIF | 14,814 / 14,668 |

Full-size PNG carries the finest detail. Half-size WebP and AVIF soften fur tips, gold trim and the collar ridge at equal zoom. At the tested 384 px canvas, half-size AVIF and the 178-vertex fox retain a readable robe, orb and arm silhouette during idle and wave. The worst coarse-mesh change is concentrated on the glove and raised sleeve. The half-AVIF plus low-mesh build’s full-frame mean error is 0.7435 and max pixel error is 154.33. The finer medium mesh is a plausible option for a tighter crop. [Atlas crops](evidence/effects/atlas-crop.png) · [Combined delivery comparison](evidence/effects/fox-delivery-worst.png)

Cold game download below includes each runnable player bundle and the selected two-clip asset files. It excludes a generic game HTML shell, trial navigation, unrelated assets, and evidence recordings. The bundle dominates both options. Values are independent raw and gzip sums; an already-compressed texture can be sent uncompressed when gzip increases its size.

| Fox playable idle + wave | Code raw / gzip | Rig raw / gzip | Atlas map raw / gzip | Texture raw / gzip | Total raw / gzip | Largest contributor |
| --- | --- | --- | --- | --- | --- | --- |
| Animatica · low adaptive, half AVIF | 618,330 / 182,792 | 8,335 / 2,594 | — | 14,814 / 14,668 | 641,479 / 200,054 | PixiJS |
| Spine · dense, half AVIF | 786,330 / 229,271 | 154,591 / 49,312 | 142 / 125 | 14,814 / 14,668 | 955,877 / 293,376 | PixiJS |

## Part finder trial

### Downloaded files

Desktop C: had 556,283,392,000 free bytes before the download. The installed ComfyUI exposed SAM3_Detect and a SAM31 model class. The official example uses this one checkpoint for both MODEL and CLIP, so no separate encoder or VAE was requested.

| File | Bytes | Publisher SHA-256 | Desktop destination |
| --- | ---: | --- | --- |
| [sam3.1_multiplex_fp16.safetensors](https://huggingface.co/Comfy-Org/sam3.1/resolve/main/checkpoints/sam3.1_multiplex_fp16.safetensors) | 1,745,546,848 | 9ba99c92703c2e8b4f47de2d34a539bb8e18923049e238b780d70dbe6368eb03 | C:/ComfyUI/ComfyUI_windows_portable/ComfyUI/models/checkpoints/sam3.1_multiplex_fp16.safetensors |

[Official ComfyUI example workflow](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/utility_image_segment_sam3.json)

### Part masks and assembly

The selected fox and parrot neutral pictures are unchanged from the redraw trial. The third body is a tall narrow brass automaton. Its original standing pose had separated arms already, despite the crossing-arm instruction. Two Kontext candidates used seeds 463101 and 463102. The selected seed was **463102**. The second redraw retains the source’s slightly splayed feet and opens the knee gap more than the first. It keeps the weathered brass, teal shoulder caps, and exposed coil neck. Both candidates preserve a three-quarter head and a ground shadow rather than the requested front-facing head and flat backdrop. [Original and both redraws](evidence/parts/robot-redraws.png)

SAM ran at confidence 0.5, with two refinement iterations and union output. Full-resolution raw 768 × 768 masks were saved. At assembly, raw values ≥128 claim pixels inside the original BiRefNet cutout. When masks overlap, the smaller mask area wins, then declared part order breaks ties. A raw mask with at least 128 foreground pixels is marked unresolved if it retains fewer than 64 distinct seeds and fewer than 5% of its original foreground area after conflicts. This avoids creating a limb from a few scattered duplicate pixels. An eight-neighbor nearest-seed flood assigns unclaimed foreground, with diagonal and orthogonal moves each costing one. No anatomical windows or manually traced outlines were used. A 0.8 px Gaussian feather softens the visible matte. The old fox and parrot one-pass joint files were reused byte for byte; the new robot joints were fixed before viewing playback. Weights reuse the 4 px in-part geodesic grid from the prior trial. This coarser grid affects skinning weights only. The orb uses a fixed part-local anchor at its extracted centroid and no manual joint.

The same left-panel vision rig used in the redraw experiment is compared to the SAM rig at the same clip phase. The right panel uses the new masks and the saved vision positions. [Page](site/index.html#part-finder)

#### fox

96,622 of 181,743 foreground pixels were claimed directly by SAM after conflict resolution. 85,121 (46.8%) came from the nearest-seed rule. 4,057 foreground pixels had multiple raw claims. [Mask and part sheet](evidence/parts/fox-masks-and-parts.png) · [Exploded rig](evidence/parts/fox-exploded.png)

| Part | Attempt | Raw mask pixels | Owned from SAM | Nearest rule | Underlay pixels | Visible result |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| [head](evidence/parts/fox-sam-head-13-0.png) | 1 | 29114 | 29113 | 7025 | 0 | Ears, face and jaw fur. The assembled edge picks up some collar. |
| [torso](evidence/parts/fox-sam-rest-23-0.png) | 1 | 17595 | 17595 | 28723 | 0 | Central robe panel, excluding much of the surrounding coat. Nearest pixels supply side cloth. |
| [left-arm](evidence/parts/fox-sam-rest-33-0.png) | 1 | 2970 | 2970 | 8577 | 0 | Wrong side: raw mask finds the glove on the viewer right. Most sleeve pixels are proximity-assigned. |
| [right-arm](evidence/parts/fox-sam-rest-43-0.png) | 1 | 13190 | 13190 | 10739 | 0 | Wrong side: the longest sleeve mask is on the viewer left. The labels were preserved for the comparison. |
| [left-leg](evidence/parts/fox-sam-rest-53-0.png) | 1 | 4059 | 4059 | 4070 | 230 | This left-leg prompt actually found the viewer-right boot. Assigned pixels also include adjacent coat. |
| [right-leg](evidence/parts/fox-sam-rest-63-0.png) | 1 | 4060 | 0 | 0 | 0 | The prompt returned essentially the same boot as the left-leg prompt. Three distinct seeds were discarded, so there is no independent right leg. |
| [tail](evidence/parts/fox-sam-rest-73-0.png) | 1 | 24061 | 24060 | 15563 | 315 | Most of the orange fur is detected. An extra fragment and nearby right boot move with the tail. |
| [object](evidence/parts/fox-sam-rest-83-0.png) | 1 | 5635 | 5635 | 10424 | 517 | The orb is clean in the raw mask. Nearest assignment adds teal garment and collar pixels around it. |

[Idle](evidence/parts/fox-idle-contact.png) · [Win](evidence/parts/fox-win-contact.png) · [Wave](evidence/parts/fox-wave-contact.png)

#### parrot

170,169 of 263,000 foreground pixels were claimed directly by SAM after conflict resolution. 92,831 (35.3%) came from the nearest-seed rule. 4,797 foreground pixels had multiple raw claims. [Mask and part sheet](evidence/parts/parrot-masks-and-parts.png) · [Exploded rig](evidence/parts/parrot-exploded.png)

| Part | Attempt | Raw mask pixels | Owned from SAM | Nearest rule | Underlay pixels | Visible result |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| [head](evidence/parts/parrot-sam-all-13-0.png) | 1 | 27072 | 27072 | 32962 | 1920 | Face and beak detected. The tricorn is mostly supplied by the nearest rule. |
| [torso](evidence/parts/parrot-sam-all-23-0.png) | 1 | 55781 | 55781 | 35595 | 0 | Vest and blouse detected with holes around the belt and clasp. Most holes return to the central piece. |
| [left-arm](evidence/parts/parrot-sam-all-33-0.png) | 1 | 26310 | 26310 | 4009 | 646 | Feathers are recognized as a separate wing. The assembled cuff and a tiny lower island need review. |
| [right-arm](evidence/parts/parrot-sam-all-43-0.png) | 1 | 34632 | 34629 | 4623 | 690 | The opposite feathered wing is found with limited adjacent cuff in the assembly. |
| [left-leg](evidence/parts/parrot-sam-all-53-0.png) | 1 | 11753 | 6956 | 2800 | 442 | The prompt includes both feet. The competing claims leave mostly upper red thigh in this part. |
| [right-leg](evidence/parts/parrot-sam-all-63-0.png) | 1 | 4811 | 4811 | 463 | 0 | One boot is clearly detected. Its connection to the thigh remains incomplete. |
| [tail](evidence/parts/parrot-sam-all-73-0.png) | 1 | 14618 | 14610 | 12379 | 131 | Tail feathers detected along with a boot fragment. More boot and body pixels are assigned to the tail. |

[Idle](evidence/parts/parrot-idle-contact.png) · [Win](evidence/parts/parrot-win-contact.png) · [Wave](evidence/parts/parrot-wave-contact.png)

#### robot

34,168 of 63,665 foreground pixels were claimed directly by SAM after conflict resolution. 29,497 (46.3%) came from the nearest-seed rule. 14,198 foreground pixels had multiple raw claims. [Mask and part sheet](evidence/parts/robot-masks-and-parts.png) · [Exploded rig](evidence/parts/robot-exploded.png)

| Part | Attempt | Raw mask pixels | Owned from SAM | Nearest rule | Underlay pixels | Visible result |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| [head](evidence/parts/robot-sam-all-13-0.png) | 1 | 8225 | 8225 | 1025 | 0 | Brass dome and eye are detected. Nearest assignment adds part of the exposed coil neck. |
| [torso](evidence/parts/robot-sam-all-23-0.png) | 1 | 11727 | 11693 | 9248 | 0 | Central brass chest is detected. The broad nearest region takes the viewer-left shoulder and upper arm. |
| [left-arm](evidence/parts/robot-sam-all-33-0.png) | 1 | 6488 | 0 | 0 | 0 | The mask repeats the viewer-right arm. Only 21 distinct seed pixels remained, so there is no separate left arm. |
| [right-arm](evidence/parts/robot-sam-all-43-0.png) | 1 | 6466 | 6442 | 601 | 327 | The viewer-right brass linkage, shoulder cap and claw are localized. This is the only retained arm piece. |
| [left-leg](evidence/parts/robot-sam-all-53-0.png) | 1 | 7819 | 0 | 0 | 0 | The mask repeats the viewer-right leg. Only 49 distinct seed pixels remained, so there is no separate left leg. |
| [right-leg](evidence/parts/robot-sam-all-63-0.png) | 1 | 7816 | 7808 | 18623 | 0 | The viewer-right shin and foot are detected. Both feet and much of the lower body end up in this one assembled piece. |

[Idle](evidence/parts/robot-idle-contact.png) · [Win](evidence/parts/robot-win-contact.png) · [Wave](evidence/parts/robot-wave-contact.png)

**0 parts needed a second text prompt. 3 parts remained unresolved.** Only empty raw detections qualified for rewording; a visually wrong or duplicate nonempty detection was preserved as evidence. Three individual judgment steps were needed for the third character: choose its body type, select a neutral seed, and place its vision joints once. The first prompt set and overlap policy were authored once for the experiment. Neither existing character needed a new pose choice, manual joint edit, or hand mask.


### Model jobs and time

Each detection node ran once per listed text prompt. Batched graphs run separate SAM3_Detect nodes against the same loaded checkpoint. ComfyUI reports total execution time per graph, so shared loading and individual part times cannot be separated from these records. No restart, configuration change, or extra encoder was needed. [Verified download receipt](evidence/parts/downloads.jsonl)

| Job | Seed | Status | Model time | Files |
| --- | ---: | --- | ---: | --- |
| fox-fill | 463200 | success | 23.407 s | [Graph](evidence/parts/fox-fill.json) · [History](evidence/parts/fox-fill-history.json) |
| fox-sam-head | — | success | 7.936 s | [Graph](evidence/parts/fox-sam-head.json) · [History](evidence/parts/fox-sam-head-history.json) |
| fox-sam-rest | — | success | 7.473 s | [Graph](evidence/parts/fox-sam-rest.json) · [History](evidence/parts/fox-sam-rest-history.json) |
| parrot-fill | 463201 | success | 14.630 s | [Graph](evidence/parts/parrot-fill.json) · [History](evidence/parts/parrot-fill-history.json) |
| parrot-sam-all | — | success | 20.412 s | [Graph](evidence/parts/parrot-sam-all.json) · [History](evidence/parts/parrot-sam-all-history.json) |
| robot-fill | 463202 | success | 14.341 s | [Graph](evidence/parts/robot-fill.json) · [History](evidence/parts/robot-fill-history.json) |
| robot | 463100 | success | 22.689 s | [Graph](evidence/parts/robot.json) · [History](evidence/parts/robot-history.json) |
| robot-neutral-1 | 463101 | success | 30.125 s | [Graph](evidence/parts/robot-neutral-1.json) · [History](evidence/parts/robot-neutral-1-history.json) |
| robot-neutral-2 | 463102 | success | 20.582 s | [Graph](evidence/parts/robot-neutral-2.json) · [History](evidence/parts/robot-neutral-2-history.json) |
| robot-sam-all | — | success | 7.883 s | [Graph](evidence/parts/robot-sam-all.json) · [History](evidence/parts/robot-sam-all-history.json) |
| robot-segment | — | success | 5.645 s | [Graph](evidence/parts/robot-segment.json) · [History](evidence/parts/robot-segment-history.json) |

Model time by character: fox **38.82 s**, parrot **35.04 s**, automaton **101.27 s**. Fox and parrot times start at reused neutral art and alpha. The automaton time includes original generation, both redraws, and its new BiRefNet cutout. Local processing, SSH transfer and waiting for a busy queue are excluded.


### What the part finder fixes and what still needs correction

The two arm or wing prompts give useful independent silhouettes for the parrot. The prior difference run had no useful right wing or torso mask. SAM also isolates the fox’s glowing orb and gives a clear head mask. It gives a much narrower result for the fox’s left arm, and nearly identical masks for its two boots. In the assembled fox rig the missing right boot travels with the tail region or neighboring clothing, and part of the outer coat and collar belongs to the orb or head through proximity. These ownership errors need hand correction before using the rig. In the parrot, the wing flap can leave the body while preserving both wings’ feather silhouettes, but a boot fragment moves with the tail and the left thigh lacks a continuous foot. The legs, tail root and adjoining vest edge still need corrections.

Joint fills use one graph per character with the union of narrow contact strips. Each strip begins where the assembled moving-part ownership approaches the torso, and both sides must be within 12 and 18 pixels respectively of a SAM seed. The boundary band grows by three pixels inside the existing BiRefNet foreground. Only the part-side pixels from the fill are placed under the moving texture on the torso. A missing part or separated silhouette has no inferred strip. This avoids synthesizing a bridge across disconnected pieces using anatomy guessed by hand. Counts in the per-part table are the actual underlay pixels spent behind each part.

The [fox fill](evidence/parts/fox-joint-review.png) put 1,062 underlay pixels behind the orb, left-leg label and tail combined. It did not find a sufficiently supported shoulder boundary, so it did not plug the gap created by the swapped arm labels. The [parrot fill](evidence/parts/parrot-joint-review.png) put 3,829 pixels under the head, both wings, tail and left-leg label. The result tracks the collar and vest paint with small color variation. It cannot correct the tail’s ownership of a boot. The [automaton fill](evidence/parts/robot-joint-review.png) put 327 underlay pixels at the retained right arm, covering a thin brass shoulder seam. It could not supply the missing arm or leg. Segmentation and motion defects stay visible after feathering.

The side labels were the critical failure. For the fox, the viewer-left arm prompt selects the viewer-right glove, while the viewer-right prompt selects the viewer-left sleeve. Their motion is crossed when driven with the original joints. The two boot masks overlap in 4,057 of 4,062 union pixels, or 99.9% IoU. The robot also duplicated both limb pairs. Its unresolved viewer-left arm and leg are absent as independent pieces, so its wave clip keeps the waving arm near the body while the root and retained parts move. The parrot gives the clearest improvement. The matched wave shows a wing rising without the previous detached leather strip and flying fragment. Its foot and tail assignments still need correction. [Matched parrot wave](evidence/parts/parrot-wave-matched.png)

Playwright verified 72 captures, all nine clips, the same-phase comparisons, the exploded view and the 390 px layout. Both test browsers and local server PIDs 53064 and 60432 stopped. The Desktop scratch folder, uploads and 28 temporary previews were removed; a final read found no queued jobs. ComfyUI and the existing port 8791 preview stayed running. The verified SAM checkpoint remains at its documented Desktop path. [Browser check](evidence/parts/browser-check.json) · [Desktop cleanup](evidence/parts/desktop-cleanup.json) · [Reused inputs and joint file hashes](evidence/parts/source-sha256.json)

### What this still does not establish

- Reliable viewer-left versus viewer-right selection from text alone, particularly on similar paired limbs.
- Reliable semantic assignment for unclaimed pixels. Proximity can attach clothing, boots, or adjacent hardware to the wrong moving piece.
- Artist-ready disassembly, automatic correction of swapped or missing limbs, or repeatable quality on a larger character set.
