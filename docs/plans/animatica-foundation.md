# Animatica foundation

**Status:** active
**Area:** Animatica
**Affects:** Mechanaria, Scenaria, Shared

Proposed on Dec 26, 2026 from a design discussion with the owner and a feasibility trial. Merging this plan authorizes its slices, with the merge policies below. The editor has [its own plan](animatica-studio.md), which builds on this one. No slice authorizes a server or repository setting, a model download that the owner has not approved, or paid or external inference. Slice 8 changes code that Scenaria ships, so [merging it deploys www.scenaria.app](../../apps/scenaria/AGENTS.md#deployment). It waits for the owner's test.

On Dec 27, 2026, everything that a scene itself holds moved to [the shared scene format](shared-scene-format.md), which changes the format once for all three products. Slices 6 and 7 are replaced by it. The slices here that build on the format waited until the owner resumed Animatica, on Dec 28, 2026. Asked "May Animatica start again?", they answered "Yes".

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [Not proven yet](#not-proven-yet) · [For the owner to settle](#for-the-owner-to-settle) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Later](#later) · [Set aside](#considered-and-set-aside) · [Risks](#risks) · [Evidence](#evidence)

**If something referenced here cannot be opened, stop.** This is the owner's standing rule: _"The thread should halt if it can't find referenced materials in all cases, now and forever"_ (Dec 26, 2026). It covers every mockup, evidence file, record, linked plan and path that this plan or a brief for it names, on either machine, for planners, coordinators, builders and reviewers. A file whose checksum does not match counts as not found. Report the exact path, the machine and what it was needed for, then wait. Never continue from memory, from a slice's text alone, from a similar file or from an older revision. [Referenced material](../../AGENTS.md#referenced-material) has the rule for the whole repository. The [list with checksums](#evidence) is at the end.

**Goal** A Slotbench scene can hold its own animations, and a Mechanaria game plays them live with a small shared player. Pictures bend and move, effects are simulated as they play, and the whole of it adds very little to the download. The parts that nobody has proven yet, above all making a motion from words, are measured before the editor depends on them.

## Why

Scenaria draws a scene and Mechanaria plays a game on it. Nothing in between makes the scene move. Mechanaria's stage can only move, fade, show and hide an element, and Scenaria's scenes hold still pictures.

A trial on Dec 26, 2026 answered most of the technical questions. Its [record](evidence/animatica-foundation/results.md) and the pictures cited here are in the repository.

- **One generated picture can bend well.** A scarab idles, lands and celebrates with one picture and a few bones ([frames](evidence/animatica-foundation/bend-generated-scarab.webp)).
- **Bending fails when a limb crosses the body.** The robe is dragged along ([bent beside cut](evidence/animatica-foundation/bend-fails-across-body.webp)). A cut part fixes it, and the motion holds on generated art ([frames](evidence/animatica-foundation/cut-generated-wizard.webp)).
- **Redrawing a character in a neutral pose works, but the picture drifts.** Three characters, two seeds each, about 20 to 40 seconds a picture. The fox gained a large floating orb that nobody asked for ([original and two redraws](evidence/animatica-foundation/neutral-pose-redraws-fox.webp)).
- **Finding parts automatically is not good enough to trust.** Left and right were swapped, paired limbs came out twice, and 3 of 21 parts were missing. Between 35% and 47% of each character's pixels belonged to no part ([fox](evidence/animatica-foundation/parts-found-fox.webp), [robot](evidence/animatica-foundation/parts-found-robot.webp)).
- **Particles need no recording.** Each particle's place is a formula of the recipe, a seed and the time. Jumping backward and forward gave identical pictures ([one seed, four coin sheets](evidence/animatica-foundation/particles-same-seed.webp)).
- **A small player of our own is enough.** It matched Spine's runtime to within 0.6 pixels ([side by side](evidence/animatica-foundation/own-player-beside-spine.webp)).

| What it adds to the download, gzip                       | Size            |
| -------------------------------------------------------- | --------------- |
| Our player and particle code, on top of PixiJS           | 3,302 B         |
| Spine's runtime, on top of PixiJS                        | 49,781 B        |
| A character's mesh, bones and two clips, with 178 points | 2,594 B         |
| The same character's cut parts as one half-size AVIF     | 14,668 B        |
| The same parts as a full-size PNG                        | 585,402 B       |
| A coin shower's recipe                                   | 228 B           |
| A coin's 12 turning frames at 64 px, WebP                | 16,207 B        |
| A 16-frame explosion at 128 px, WebP                     | about 131,000 B |

Only the first two rows compare like with like. The Spine character in the trial used a denser mesh.

## Decisions

All but the last were made by the owner on Dec 26, 2026. The editor's plan calls them "foundation Decision 7" and so on.

1. Animatica makes animations itself, and its own document is the source of truth. Importing from Spine is only a possible later path. _"I still anticipate Animatica being the source of truth, so if spine compatiblity ends up itnroducing too much complexity, I'd rather throw it out."_ _"I don't want to shape my workflow around spine. I want us to shape our workflow around what makes most sense for us."_
2. Four kinds of subject are first-class: reel symbols, characters and props, celebrations and effects, and background life. _"All of the above. All are equally important, and I want to shape our workflow, foundation, and tooling around those."_
3. Direct and adjust, with chat. The user describes or picks a motion, reviews generated versions, then adjusts one with a few controls (timing, strength, easing, loop points) or by chat. Both change the same stored keyframes. The first version has no timeline of bones and keyframes. _"1 but with chat/prompt support"_
4. Animations are named clips on scene elements, in the shared scene format. Mechanaria decides when they play. Animatica previews simulated moments and binds nothing to game events.
5. Bend first, and cut when needed. An element is one picture on a mesh with a few bones. A part is cut out only when a motion needs it to cross another.
6. Scenaria may change to suit Animatica. _"Scenaria is also in early development, so we can make adjustments to it if it makes our workflow easier in Animatica. Both are flexible and fluid, we want the best overall workflow"_
7. File size is a top priority, and everything plays live. _"Filesize is very important (loading times)."_ _"we'd want animatica and mechanaria to do a realtime simple simulation for particles, NOT a image sequence of individual sprite sheets"_ _"The same concept applies to spine animations. We'd be playing them at runtime, not baking image sequences"_
8. Short frame sequences are still a building block, usually as an ingredient of something live. _"there are cases where we will want to generate image sequence (a spinning coin for a coin shower particular, an explosion, a sheen, etc)"_
9. The editor is organized around the scene. It opens on the whole scene playing live, and isolating one element is a mode. _"1 sounds good. I can see, similar to Scenaria, we might want to isolate something too"_
10. Details are in a panel on the right, and time strips are under the scene. _"1, on the side."_
11. The theme is "rose calm": the brand's rose, used sparingly, on neutral charcoal. Lime was _"a bit rough"_.
12. An animation with no artwork of its own lives on the scene itself and names the place where it appears.
13. The scene owns all pictures, including a redrawn neutral pose and its cut parts. Animatica asks for them. Making pictures becomes one capability that Scenaria and Animatica share. _"1. Going to trust your recommendation"_
14. When artwork changes, its animations refit by themselves. What needs a look is flagged, and the previous version is kept until the new one is accepted. A clip moves named bones, not pixels. _"I trust your judgment and recommendation for that"_ Since [Slice 11](#slice-11-prove-parts-and-joints) a person looks at every changed picture before its refit counts. Nothing is accepted on its own.
15. Mechanaria plays rigs, effects and sequences with one small player of our own, on Mechanaria's clock. Animatica uses the same player. Spine is an optional export. This knowingly reverses the first request, which put heavy emphasis on Spine's PixiJS plugin. _"And let's go with 1"_
16. Two flows must be easy to find without being told: correcting parts, and reaching the comparison of before and after. _"Carry it into the plan. Both cases, I wasn't at all sure how to do that."_
17. The owner has a Spine license, accepted Meta's terms for SAM 3.1, and approved the model files that the trial downloaded to Desktop's image host. They stay there.

The owner then approved the mockup study's fourth revision and the open recommendations together: _"All are approved. Make sure the planner thread has access to all our decisions, mockups, etc"_. That covers these:

18. Revision 4 of the study `animatica-main-screen` is the visual specification, including what it added. The [editor's plan](animatica-studio.md#the-approved-mockup) says how it is followed.
19. "Keep previous" after an artwork change is a real, temporary state. Both products show it, and it never silently undoes an edit made in Scenaria.
20. A redrawn pose replaces the element's picture only once its cut parts have been checked too. It is one step with two looks.
21. Undoing a replacement in Animatica is refused, with a reason, when the picture has changed in Scenaria since.
22. The area painted in behind a cut is a picture, and the scene owns it.

The owner added this at the end of the discussion:

23. The local video model and the part finder are part of the app, and their files stay on Desktop. _"I assume we'll continue to use the video model and part finder as part of the app, so of course keep those."_

The owner added this on Dec 28, 2026:

24. Characters are taken apart, and what was hidden is painted in behind. _"Do you think it's time to start exploring more complex symbol and character animation? Especially for the latter, extracting body parts and painting behind, just like we do with backgrounds. And then start looking at more complex animations?"_ This is read as adding to Decision 5 and not replacing it: a symbol or prop still bends as one picture until a motion needs more.

The answer _"All are approved"_ is read here as also covering five more recommendations. This reading is an inference, and the owner can correct it before approving the plan:

- Four kinds of place: the whole screen, an element, a fixed reel position, or a reel position that the game supplies as it plays.
- A sheen is a live effect, not a picture sequence.
- Generated frame sequences are allowed and priced. Generated video of a full scene is parked.
- Correction tools stay light: brush a region onto the right part, swap two names, ask for a missing part, move a joint. There is no weight painting, bone creation or mesh editing.
- The owner gets a hands-on look at each screen before it is built.

## Design

Everything from here to the slices is proposed. Merging the plan approves it.

### Where things live

| Folder                                                              | Holds                                                                                                      | Uses                                            |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `libs/shared/scene`                                                 | The [scene format](shared-scene-format.md), with a small field for animation                               | zod only, as today                              |
| `libs/shared/motion`                                                | The motion format, its checks, and the calculation of any moment                                           | `libs/shared/scene`, zod                        |
| `libs/shared/motion/src/pixi`, imported as `@slotbench/motion/pixi` | Drawing a moment with PixiJS                                                                               | PixiJS 8.24.0, as a peer dependency             |
| `libs/shared/image-host`                                            | Talking to the image host, and removing a background. Scenaria uses it, so a change to it deploys Scenaria | Node only                                       |
| `libs/shared/pictures`                                              | The picture jobs that animations need. Scenaria does not use it, so a change to it deploys nothing         | `libs/shared/image-host`, Node only             |
| `apps/animatica`, `libs/animatica`                                  | The editor. See its plan                                                                                   | The five above and the shared interface library |

`libs/shared/scene` never imports `libs/shared/motion`. Scenaria keeps working when the motion format changes, and such a change does not deploy it. In Mechanaria, only `engine/frontend` may import `@slotbench/motion/pixi`, the same rule as for `pixi.js`. In Animatica, one module may import it, and every view shows its live pictures through that module.

### How a scene carries its animations

A scene has one small optional field, `animation`. It names the motion document, the pictures that the animations use, and the picture that each animation was made for. [The shared scene format](shared-scene-format.md#animations) has its exact form and rules. The rest of this section is about the motion document.

- **The motion document is stored beside the scene, and the scene names it by its checksum.** A reader that finds no document, or one with another checksum, says so and plays nothing. So the two can never disagree. The checksum is over the compact JSON, so formatting and line endings do not matter. A game's folder holds it as `scene/motion-<first 8 characters>.json`. Scenaria holds it compressed in its database, from [animatica-studio Slice 18](animatica-studio.md#slice-18-let-scenaria-save-animations).
- **Why it is not inside the scene.** Scenaria stores the whole scene again for every edit, and its editor checks the whole scene for every frame of a drag. A 200 KB document inside it would add about 100 MB of history in 500 edits.
- **`fitted` shows when artwork changed.** Its picture then differs from the one that the scene shows. Scenaria can show Decision 19's state from these ids alone.
- **One subject can have several rigs, one for each picture.** A character may have another picture in the portrait layout or in the bonus look. The player picks the rig that was made for the picture on screen. When there is none, the scene's own picture is shown and rests.
- **The document is checked by `readMotion` in `libs/shared/motion`,** never by the scene schema. So Scenaria never refuses to open or edit a scene because of its animation. That includes a picture in `pictures` that is missing: it is checked when animations are saved, and reported when a scene is opened.
- **Two places name the picture that an animation was made for:** `fitted`, which Scenaria can read, and the rig's own record. One save writes both. The rig's record is the one that counts, and `problems` reports a difference.
- A missing element, an unknown symbol or a changed picture is never a schema error. `problems(scene, motion)` lists them, and the player leaves out what it cannot play.

### The motion document

- **The document** starts with its format version.
- **A rig** belongs to an element or a symbol, and to one picture of it. Rigs of one subject use the same bone ids, so that one clip can move each of them. A bone that a rig does not have is left out. It holds its parts from back to front, its bones, and nothing about when it plays. A part has a picture, a mesh and the weight of up to four bones for each point. A bone has an id, a name such as `right arm`, a parent and a joint. An uncut element is a rig with one part. **The rig keeps its own full record of the picture it was made for:** a copy of the scene's variant with its crop, pivot, shadow and glow, and the file of each cut part with its place in that picture. It does not look the variant up in the scene, because Scenaria drops a variant that no element uses any more. So a game can go on showing the picture that the rig was made for.
- **A clip** has a stable id, a name that is unique for its subject, a length, and one of four kinds.

| Kind        | Holds                                                                                    | Played by                           |
| ----------- | ---------------------------------------------------------------------------------------- | ----------------------------------- |
| Movement    | Keyframes for the whole and for bones by id. Also strength, hold, easing and loop points | Bending the rig                     |
| Live effect | A recipe: particles, sheen or glow. Its place                                            | Simulation from the time and a seed |
| Frames      | A sheet of small pictures, a count and a speed. Its place                                | Choosing a frame from the time      |
| Sequence    | Other clips with a start, a length and a place. Named markers                            | Playing the others                  |

- **Strength, hold and length are stored beside the keyframes, and applied when a moment is calculated.** Setting strength to zero and back loses nothing. The controls and the chat change this one record, so they can never disagree (Decision 3).
- **A sequence cannot contain a sequence.** That rules out loops and keeps its strip readable.
- **Places** are the whole screen, an element, a reel position, or "where the game picks". A clip of the last kind cannot be played without a position. Animatica gives an example, and Mechanaria the real one.

### Scenes made of layers

Scenaria's local app now builds a scene from its concept as [three layers](concept-layers.md#decisions): Background, Reels and Foreground. Its next kind of scene has separate pieces ([the shared scene format](shared-scene-format.md)), and both kinds go on side by side. The three layers belong together. [Splitting the picture again](concept-layers.md#slice-8a-split-the-picture-again) swaps all of them and the reel mask in one step, and Scenaria refuses to change one by itself. Two rules follow for a background, frame, panel or foreground:

- **The scene's own picture is always shown.** When a layer no longer matches its `fitted` picture, its movements rest until they are refitted or accepted. A game never shows an old layer beside a new one. Keeping the previous picture (Decision 19) is for props and symbols. For layers, Scenaria's own **Compare splits** brings an earlier split back.
- **A layer can bend and carry effects, but it cannot be cut or redrawn here.** Both would change one layer's artwork.

A character painted into a layer is therefore not an element of its own. [For the owner to settle](#for-the-owner-to-settle) has the question that this raises.

### Characters in parts

_Added on Dec 28, 2026._ The owner asked for it (Decision 24), and a second trial that day showed a way that works on two characters of three. Its [frozen record](#evidence) has every step.

The older trial cut a finished picture, and asked the part finder for each limb by name. That failed: limbs were missing, doubled or swapped. The new way starts one step earlier:

1. **A picture made for cutting.** One edit changes only the pose: standing straight, the arms held away from the body.
2. **The arms by shape.** They are what sticks out of the outline, to the left and to the right. Nothing is named, so nothing can be swapped. The joint is the middle of where the arm meets the body. Only the head is found by name.
3. **What was hidden is painted.** One edit removes the head and paints the empty collar. A number shows without a person's help whether that edit left the body in place. Another edit keeps only the head and paints its chin and neck. It draws the head in another size and place, so a rule puts it back. No number checks that edit.
4. **The arm reaches a little into the body.** Its inner end is copied from the picture, only as tall as the sleeve where it joins. The body needs no extra piece there, because the joint is soft.

[The frog in parts](evidence/animatica-foundation/character-frog-parts.webp), its [first movements](evidence/animatica-foundation/character-frog-moving.webp), and [both characters turned](evidence/animatica-foundation/character-soft-joint.webp), each with a hard joint above and a soft one below. It took two and a half to four minutes on the graphics card for each. [The parrot failed](evidence/animatica-foundation/character-parrot-fails.webp): its wings are as wide as its body where they join, and an edit moved the body.

The motion library needs three things for this:

- **A soft joint.** The inner end of an arm stays with the body, and goes over to the arm's own bone along the sleeve. The body itself does not bend. With a hard joint, a stub stands out at the shoulder.
- **A stance.** The pictures show the arms held out, but at rest the character lets them hang. So a rig can hold the turn of each bone at rest. Clips are counted from there. Parts, joints and meshes stay in the pixels of the picture made for cutting, and an offset and a scale place that picture on the element's own. It may be wider than the element's picture. The parts are still bent from the picture they were cut from, which keeps the bends small.
- **Another picture of the same part,** for what a turn cannot show, such as closed eyes. A lid drawn over the eyes looked wrong on both characters. A second picture of the head looked right.

At rest, a rig still equals the scene's own drawing. For a rig with a stance, that works the other way round: the element's picture is drawn from the parts at rest and stored in the scene. So a reader that knows nothing about animation shows the same character. Its shadow and glow have [pictures of their own](shared-scene-format.md#pieces-shadows-and-glows), and follow the movement of the whole piece.

These fields are optional. No game has a motion document yet, so the format's version stays 1.

What this way does not do yet: showing the other side of a limb when it twists ([Later](#later)), legs and hands that move alone, a tail as its own part, a prop in a hand, and birds. Asking in words for arms halfway down gave level arms again. The light of the picture made for cutting stays on a part when it turns. In a painted scene the parts also need the color of the scene's own character, or they look pasted in. [Slice 11](#slice-11-prove-parts-and-joints) measures how often it works. [Slice 11b](#slice-11b-joints-that-bend-and-a-stance) and [Slice 11c](#slice-11c-show-another-picture-of-a-part) add the three things.

### Playing any moment

`momentAt(motion, clip, time, options)` is a pure function. It has no memory of earlier frames, so scrubbing backward, repeating a round and a slow phone all give the same picture. The options are the seed, the position for "where the game picks", and up to three earlier clips with their start times, to blend from. Whoever plays the clips keeps those start times. If a fourth would be needed, the oldest is dropped.

**Jumping differs between the two products.** Animatica has a strip with times, so it can jump into the middle of a blend. Mechanaria has no times to jump to: a jump goes to a step of the round, and the stage snaps. So there a jump ends every clip that was started, and idle clips go on from the clock.

- **Particles** are calculated from their birth, as in the trial's [source](evidence/animatica-foundation/trial-source.md). A particle has no collisions and does not affect others. An effect may have no end, such as embers. Then only the particles alive at that time are calculated, from whole-number indexes, so it has no seam and stays exact after a day.
- **The seed** defaults to a number made from the clip's id, its place, and the position that the game supplied. So a repeated round looks the same, and three sparkles on three wins look different. It never depends on the math's result.
- **Blending:** when a movement starts while another plays on the same rig, the bones go from the old clip to the new one, by default in 120 ms. Both clips keep advancing meanwhile. Angles are blended as the stored numbers, without looking for a shorter way round. It is calculated from the clips and their start times alone. A third clip that starts during a blend starts from the blended result, and a clip whose blend has finished no longer counts.
- **Shadow and glow follow the picture.** Scenaria gives every prop a shadow and a glow that match its picture's rectangle. The player bends both with the same mesh and bones. For a rig with cut parts, each part's shadow and glow are cut with the same outline. Otherwise a waving character would keep a still shadow. A shadow or glow [with a picture of its own](shared-scene-format.md#pieces-shadows-and-glows) follows the movement of the whole piece and is not bent. The shadows of all parts are drawn together where the scene draws the shadow, normally first. The glows follow in the same way, and then the parts. So no part's shadow falls on another part. Each keeps the offset, opacity, tint and visibility that the scene gives it. At rest, the result equals the scene's own drawing.
- **Depth stays with the scene.** A rig is drawn where its element is. Clips that belong to the scene are drawn in front of it, or in front of the element or reel position they name.

### Making pictures, once

Scenaria's provider already has careful rules for Desktop's image host: one trusted address, a job is submitted once, and an interrupted job is never submitted again by itself. Slice 8 moves that connection to `libs/shared/image-host`. Scenaria's jobs stay exactly as they are, and what is fixed for them today, such as four PNG pictures at most, becomes a setting of each job. The workflows that only Scenaria uses stay where they are. Slice 9 puts the jobs for animations in `libs/shared/pictures`, on top of the connection. They are apart so that a change to an animation job does not deploy Scenaria. If Scenaria later needs one of those jobs, it can use the library, which then joins the list of paths that deploy it.

A scene stores PNG or WebP, as Scenaria accepts today. AVIF is only a form for delivery: it is made when a picture is written to a game's assets, and the stored original stays.

The image host has no login, and it listens only to its own machine. So the part of Animatica that makes pictures runs on Desktop, beside it. On another machine Animatica opens, plays and adjusts, and says that the picture maker is offline. There is no port forwarding. FLUX.1 Kontext and its relatives have a non-commercial license, and [Scenaria's plan](concept-layers.md) already says that hosted use needs its own review. Animatica has no hosted version in these plans.

### What the image host must have

Animatica's picture jobs need these files in Desktop's ComfyUI. Every one was there, with this size, on Dec 26, 2026. Checksums and sources for the last four rows are in the [trial's record](evidence/animatica-foundation/results.md#generated-sequence--model-selection-before-download). The library reports a missing file by name and never downloads one.

| Job                      | Model file, under `models`                                                                           |                             Bytes | Limit found in the trial                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------- | --------------------------------: | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Neutral pose             | `checkpoints/flux1-dev-fp8.safetensors`, `diffusion_models/flux1-dev-kontext_fp8_scaled.safetensors` | 17,246,524,772 and 11,904,640,136 | The picture drifts, so a person compares it                                                                                               |
| Painting in behind a cut | `checkpoints/flux1-dev-fp8.safetensors`                                                              |                          as above | Good for narrow strips. It cannot repair a wrong part                                                                                     |
| Removing a background    | `RMBG/BiRefNet/BiRefNet-general.safetensors`                                                         |                       884,878,856 | Softens thin sparks and smoke                                                                                                             |
| Finding parts            | `checkpoints/sam3.1_multiplex_fp16.safetensors`                                                      |                     1,745,546,848 | **Not reliable enough to run without a person's check**                                                                                   |
| Making frames            | `diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors`                                                  |                     2,838,303,560 | Used 11,022 of 12,282 MiB of graphics memory. **Its results are the heaviest thing a game can load:** about 131 KB for one 16-frame burst |
| The same                 | `text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors`                                               |                     6,735,906,897 |                                                                                                                                           |
| The same                 | `vae/wan_2.1_vae.safetensors`                                                                        |                       253,815,318 |                                                                                                                                           |

Slice 9 keeps this list, with the exact nodes, in the library's README, as Scenaria's provider does for its own.

The model that writes motion is not in this list, because none has been chosen. ComfyUI does not run such a model by itself, so [Slice 10](#slice-10-prove-motion-from-words) also chooses the program that serves it, and settles how the two take turns on one graphics card.

### Words to motion

No trial has done this. Every clip in the trial was written by hand, and its joints were placed by the trial's agent. So the product needs abilities that have no model yet: writing a motion for given bones, finding joints in a picture, and saying in words how two pictures differ. All must come from a model that runs on the owner's machine, beside image models that already fill most of a 12 GB graphics card.

[Slice 10](#slice-10-prove-motion-from-words) compares two ways to make a motion:

- **Written directly:** the model writes the keyframes.
- **Built from known moves:** the model picks from about 25 moves, such as sway, hop, squash, tremble, nod and wave, and says for which bones, how strong and when. Code turns that into keyframes. This is likely to be more reliable and less varied.

Both write the same stored clip, so the rest of the product does not care which one wins. It is an early slice because the editor's Make and chat slices wait for its result.

**Result, Dec 28, 2026.** [Slice 10](#slice-10-prove-motion-from-words) measured three models. Qwen4-35B-A3B with known moves passed every question. The owner found a version worth keeping for 22 of 24 requests ([results](evidence/animatica-foundation/motion-trial/RESULTS.md)). It is the best choice so far and not a final one. _"Yes, build motion from the ready-made moves. Let's just make sure we don't jump to any conclusions too soon, we're still in experimental phase, we may make some new discoveries along the way!"_ Two requests had nothing worth keeping: the scarab's heavy landing on the reel, and the fox wizard's wave. These would make us look again: a better model that runs on the owner's machine, a request that no known move fits, or a finding from the game trials. What is stored is always plain keyframes. So new moves, or a second way to make a motion, never change saved work. Nothing extra is built for that now.

## Not proven yet

Each has a slice that measures it. None is assumed.

| Open point                                                                                                                                         | Where it is settled                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Making a motion from words. Known moves work well enough to build on. Writing keyframes directly failed in this trial                              | [Slice 10](#slice-10-prove-motion-from-words). [Words to motion](#words-to-motion) says what would make us look again                                                                                              |
| Saying in words what a redraw changed, which the mockup shows as a list. No model was good enough in [Slice 10](#slice-10-prove-motion-from-words) | The list is left out, and the two pictures stand alone                                                                                                                                                             |
| Finding parts without help                                                                                                                         | It did not work in [Slice 11](#slice-11-prove-parts-and-joints): none of 24 pictures passed. The editor always asks for a check. Another way of making the picture for cutting has worked for one character so far |
| Showing the other side of a limb when it twists, such as the palm of a raised hand                                                                 | [Later](#later), after Slice 13. A trial with one character comes first                                                                                                                                            |
| The same named joints on two versions of one character                                                                                             | Settled in [Slice 11](#slice-11-prove-parts-and-joints): the editor proposes a refit, and a person looks at every one                                                                                              |
| Speed on real phones. The trial measured only software drawing on a PC                                                                             | [Slice 14](#slice-14-measure-on-real-phones)                                                                                                                                                                       |
| Blending between clips, which Spine's runtime gave for free                                                                                        | [Slice 1](#slice-1-rigs-and-movements), drawn in Slice 4                                                                                                                                                           |
| What else Spine's runtime gave: inverse kinematics, constraints, mesh keyframes, events and skins                                                  | Left out. Sequence markers replace events. The rest returns only if a real clip needs it                                                                                                                           |
| Spine export beyond its runtime: opening in Spine's editor, its binary form, and the license                                                       | [Later](#later). Nothing here depends on it                                                                                                                                                                        |
| Download size with real art                                                                                                                        | [Slice 14](#slice-14-measure-on-real-phones), on a whole game                                                                                                                                                      |

## For the owner to settle

None blocks merging this plan. The owner answered questions 3 and 4 on Dec 26, 2026, and question 1 on Dec 27, 2026. Question 2 is open, with its proposed default.

1. **Who makes a game's symbol pictures?** Reel symbols are first-class here (Decision 2), but Scenaria's format has no symbol pictures yet. **Answered: Scenaria makes them.** A finished game has one picture for every symbol that the math names, and Scenaria's plan for a whole game from one concept comes next ([Decisions 5 and 6 there](shared-scene-format.md#decisions)). [The shared scene format](shared-scene-format.md) gives the scene a place for them. Pocket Lines gets two drawn by hand.
2. **What if no local model can write good motion?** Slice 10 then stops and asks. The choices would be a library of ready moves that the user picks from, or the suite's existing chat worker, which uses an outside provider and so needs a new decision.
3. **How does a character in one of Scenaria's new scenes become something that can be animated alone?** Characters and props are first-class here (Decision 2). But Scenaria now builds a scene as three layers with [no separate props for now](concept-layers.md#decisions), so a character is part of a layer. It can bend a little with its layer. It cannot be cut, redrawn or kept at its previous picture ([Scenes made of layers](#scenes-made-of-layers)). _Proposed: go ahead with this plan, which works fully for symbols, effects and scenes with props such as Pocket Lines. Plan next, in Scenaria, how to lift one character out of a layer into a prop of its own._ **Answered: yes, go ahead.** _"Yes. Scenaria is very much WIP too."_ Since Dec 27, 2026, new scenes are planned with each character as a separate piece from the start, so nothing has to be lifted out. A scene of three layers stays as it is.
4. **Is it fine that the clips are stored in a file of their own?** Decision 4 puts animations in the scene's format, and a loose package beside the scene was set aside because the two could disagree. The review of this plan showed that keeping the whole document inside the scene would make Scenaria slow and its history very large. _Proposed: the scene names the file by its checksum, so they cannot disagree. Merging the plan approves this._ **Answered: yes.**

## What can start together

- **At once:** Slice 1, Slice 11a, and the first design slice of the editor plan, [animatica-studio Slice 1](animatica-studio.md#slice-1-make-the-hidden-checks-easy-to-find).
- **After Slice 1:** Slices 2, 3, 3a and 4, side by side.
- **Slice 8** starts when Scenaria's open work on building from the concept is merged, because both change the provider.
- **Slices 10 and 11** are measurements. They run on Desktop, one at a time, because they share its graphics card.
- **Slice 7a** needs the first two slices of [the shared scene format](shared-scene-format.md).
- **Slices 11b and 11c** follow Slice 7a, one after the other, because all three change the motion library. They do not wait for Slice 11's measurements.
- **Slices 11a, 12 and 13** change Mechanaria. The last two follow the player and Slice 7a. They also follow the Mechanaria slices of the shared scene format, which change the same stage.

## Slices

### Slice 1: Rigs and movements

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Touches:** `libs/shared/motion/**`, `pnpm-lock.yaml`

**Outcome** A rig and its movements can be written down, checked and calculated at any time, with no drawing and no browser.

The slice covers:

- The library `@slotbench/motion`, tagged `product:shared`, set up like `libs/shared/scene`.
- The document's outer form with its version, rigs for elements and symbols, and movement clips, with zod schemas. Its checksum. The other three kinds of clip arrive with Slices 2 and 3 as further members of one union.
- `readMotion`, which refuses an unknown version and says so.
- `momentAt` for movements: each part's points, with strength, hold, easing, loops and blending exactly as in [Playing any moment](#playing-any-moment).
- `problems` for what one document can get wrong by itself: a bone without a parent, weights that do not add up, a clip for a bone that is gone.

**Verify** Tests calculate a bend, a cut part, a loop across its seam, a blend started at three moments, a third clip that starts during a blend, and an angle beyond a full turn. Calculating times in a shuffled order gives the same numbers as in order. Strength at zero gives the rest pose, and back at one gives the first result. A made-up rig with 178 points and two clips stays under 3 KB gzip. The compiled library runs in a browser and in Node.

### Slice 2: Live effects and frames

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `libs/shared/motion/**`

**Outcome** Particles, sheens, glows and short picture sequences are small recipes that can be calculated at any time (Decisions 7 and 8).

The slice covers:

- Particles that burst or keep coming, with life, speed, angle, drag, gravity, spin, size, color and opacity. A particle shows one picture, a built-in shape or a frame of a turning sheet.
- Sheen as numbers for a shader, and glow as a soft picture made once from the picture's own shape.
- Frames clips: sheet, count, speed, and whether they repeat.
- Effects without an end, as in [Playing any moment](#playing-any-moment).
- An upper limit of 400 live particles for one effect, checked when a recipe is read. Slice 14 may change it.

**Verify** Tests cover jumps backward and forward with equal results, one seed twice, two different seeds, an endless effect after 24 hours with no more work than after one minute, and a recipe over the limit. A coin shower's recipe is under 400 B gzip.

### Slice 3: Sequences and places

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `libs/shared/motion/**`

**Outcome** Several clips can be arranged in time, and a clip can appear at any of the four places.

The slice covers:

- Sequences with blocks and named markers. `markersBetween(sequence, from, to)` names each marker once, whatever the frame rate.
- The four places, turned into boxes from a scene's layout and grid. A clip for "where the game picks" without a position is refused with a reason.
- The default seed, with the position in it.
- `problems(scene, motion)`: a missing element, and a block whose clip is gone. Slice 7a adds what needs the scene's new fields.

It shares the clip union with Slice 2. Whichever merges second adds its member to the other's.

**Verify** Tests cover blocks that overlap, a marker on a frame's edge, a large step over two markers, every kind of place on a scene with a scaled group, and each problem.

### Slice 3a: Build a rig from a picture

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `libs/shared/motion/**`

**Outcome** Code turns a transparent picture, its parts and its joints into a rig, the same way every time. No model is involved.

The slice covers, as the entry `@slotbench/motion/build`, which works on plain pixel arrays:

- A mesh that follows the outline, with more points near edges and joints, and at most 220 of them.
- Weights by distance along the inside of the picture, as in the trial's [source](evidence/animatica-foundation/trial-source.md), so that a hand beside a hip does not follow it.
- One mesh for each cut part, and one packed picture for all of them.
- The rig's own record of the picture, as in [The motion document](#the-motion-document).
- Joints placed from the shapes alone, for when nothing better is known.
- Refitting a rig to a new picture with new joints. The bones keep their ids, so clips still apply (Decision 14).

**Verify** Tests use the trial's fox and scarab. The mesh covers every visible pixel, weights add up to one, and equal input gives equal output. A bent moment differs from a dense mesh by no more than the trial's 178-point one did. A rig that was refitted to the same picture is unchanged.

### Slice 4: Draw rigs

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `libs/shared/motion/**`, `libs/shared/lint/**`, `libs/mechanaria/tools/**`, `pnpm-lock.yaml`

**Outcome** PixiJS draws a rig at any moment.

The slice covers:

- `@slotbench/motion/pixi`, which takes a PixiJS container, loaded pictures and a rig, and draws a calculated moment. It starts no ticker of its own.
- Picture, shadow and glow with one mesh, in the order and with the scene's values as in [Playing any moment](#playing-any-moment).
- Releasing everything it made.
- A lint rule that lets only `engine/frontend` import this entry in Mechanaria, and only one named module in Animatica.
- A small demo page in the library with made-up art, for this slice and Slice 5.

**Verify** A browser test compares eight moments of one bent rig and one cut rig with stored pictures. At rest, a prop with a shadow and a glow, moved and tinted by the scene, equals the scene's own drawing. Drawing and releasing 40 times leaves no graphics memory behind. The entry adds at most 6 KB gzip to a page that already has PixiJS, and a check fails above that. A test import that breaks the lint rule fails.

### Slice 5: Draw effects and sequences

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 2, Slice 3, Slice 4
- **Touches:** `libs/shared/motion/**`

**Outcome** The same entry draws all four kinds of clip.

The slice covers:

- Particles that share one draw call for each picture, frames, the sheen shader limited to a picture's own outline, and glow as a soft picture made once behind its artwork.
- Sequences, with the depth rules in [Playing any moment](#playing-any-moment).
- `playMotion(scene, motion)`, which gives every element its rig and plays clips by name. Each playing clip has a number of its own, so two copies of one clip can be stopped apart. Both products use it.

**Verify** A browser test shows a big win made of two movements, a coin shower, a sheen and a frames clip. Seeking to six moments in any order gives the same six pictures. The whole player stays at most 13,700 bytes gzip on top of PixiJS (raised from 12,500 B on Dec 29, 2026; measured 13,498 B without the coin, for the glow that shines around its picture without a filter and about 200 bytes for Studio 10's live coin).

### Slice 6: Scenes that carry animations

- **Status:** superseded by [the shared scene format, Slices 1 and 4](shared-scene-format.md#slice-1-the-format)

Nothing was built from it. The field for animations is part of the one change to the format, and Slice 4 there keeps it through every edit in Scenaria.

### Slice 7: Symbol pictures in a scene

- **Status:** superseded by [the shared scene format, Slices 1 to 4](shared-scene-format.md#slices)

Nothing was built from it. Symbol pictures are part of the same change. Slices 2 and 3 there draw them, and Slice 6 shows them on Mechanaria's reels.

### Slice 7a: Check animations against their scene

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 3, Slice 5, shared-scene-format/2
- **Touches:** `libs/shared/motion/**`

**Outcome** One function says everything that does not fit between a scene and its animations, in every layout and look. Both products and the editor use it.

The slice adds to `problems(scene, motion)`:

- A picture that is no longer the one an animation was made for, from `fitted`, with "not looked at" and "previous kept" told apart, for each layout and look that shows another picture.
- A difference between `fitted` and the rig's own record, a missing document, and a wrong checksum.
- A rig or clip for a symbol that the scene does not have.
- A layer that left the scene when its picture was split again.

It also brings the motion library up to [the shared scene format](shared-scene-format.md):

- One rig for each picture of a subject, in place of one for each subject. The player picks the rig by the picture on screen.
- The symbol that a rig or clip belongs to can have any id that the math allows.
- Places in both layouts. A place on the reels still names a reel and a row, never a symbol.
- A moment also gives the movement of the whole piece, for a shadow with its own picture.

**Verify** Tests cover each problem alone, all of them together, and a scene without any. They cover a character with one picture in both layouts, with two, and with a second picture that has no rig, two rigs for one picture, a clip for a bone that only one rig has, a place on a cell in the portrait layout, and a symbol with a dot in its id. An element and a symbol with the same id are never mixed up.

### Slice 8: One connection to the image host

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** concept-layers/8
- **Risk:** security
- **Touches:** `libs/shared/image-host/**`, `libs/scenaria/provider/**`, `libs/scenaria/contracts/**`, `libs/scenaria/package.json`, `libs/scenaria/project.json`, `apps/scenaria/**`, `scripts/ci/**`, `.github/workflows/ci.yml`, `AGENTS.md`, `pnpm-lock.yaml`

**Outcome** Scenaria and Animatica can both use the image host through one library, with the same rules (Decision 13).

**Changes for members** None. This merge deploys Scenaria.

The slice covers:

- Moving the connection out of `libs/scenaria/provider`: the trusted address, upload, one submission, waiting, progress and kinds of error. Also the background-removal workflow. The library has its own types, because it may not import Scenaria's.
- **What each job brings with it:** its graph and output node, the nodes and model files that it needs, how many pictures to expect, their format, size and largest file, and its file prefix. Today these are fixed for Scenaria. The library sets an upper limit for each, up to 64 pictures and 32 MB, so that Slice 9 needs no change here.
- Scenaria's own workflows and their list stay, and use the moved connection with today's values.
- The new library in both of Scenaria's package files, its build, its tests and its release. The release job today carries only the compiled app and `libs/shared/scene`, so it must carry this library too.
- The library in the list of paths that deploy Scenaria (`scenariaReleasePaths` in `scripts/ci/route-table.mjs`), and in the instructions that name those paths.

Concept-layers 9a and 10 also change the provider. Whichever merges second takes the other's change.

**Verify** Scenaria's provider tests pass with no changed expectation. The submitted workflows are byte for byte the same for one recorded job of each kind. A made-up job with 16 pictures and one with a large sheet run within their own limits, and one over the library's limit is refused. Tests prove that an interrupted job is not submitted again, that only the one configured address is called, and that a redirect is refused. A CI routing test shows that a change in the new library deploys Scenaria. The packed release starts with only its own files. The owner builds one scene and refines one prop in a local preview.

### Slice 9: Pictures for animation

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 8
- **Touches:** `libs/shared/pictures/**`, `pnpm-lock.yaml`

**Outcome** One library makes every picture that an animation needs. Scenaria does not use it, so this merge deploys nothing.

The slice covers four jobs, each a workflow with a version. Their models are listed in [What the image host must have](#what-the-image-host-must-have):

- **Redraw in a neutral pose** with Kontext, from a picture and a list of what should move, with two seeds.
- **Find parts** with SAM 3.1, from names and, where known, points on the picture. Points are what the trial lacked when it confused left and right. The result keeps what is unclear as unclear: pixels that no part claims, two parts with the same area, and parts it did not find.
- **Paint in behind a cut**, limited to a narrow strip or the hidden area, and changing nothing outside it.
- **Make frames** with the video model for a burst, or by turning one generated picture for a coin, with transparent backgrounds, trimmed and packed into a sheet.

Also included are packing cut parts into one picture, delivery files in WebP and AVIF, and cutting a prop's shadow and glow with the same outlines.

**Verify** Tests check each workflow against recorded answers, including each missing model by name, a failed job and a picture of the wrong size. On Desktop, one real run of each job for the trial's fox is added to the evidence, with times and memory. A painted strip leaves every pixel outside it unchanged. A CI routing test shows that a change here does not deploy Scenaria.

### Slice 10: Prove motion from words

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 3a, Slice 5
- **Touches:** `apps/animatica/trials/motion/**`, `docs/plans/evidence/animatica-foundation/**`

**Outcome** The owner knows whether a local model can write a motion worth keeping, which of the [two ways](#words-to-motion) to build, and which model and serving program to use. This slice ships no product code.

The slice covers:

- A list of up to three openly licensed models that read pictures and text and run on Desktop within 12 GB beside the image host, or in main memory. The list names the program that serves each model, with its license. Nothing is downloaded or installed before the owner approves the list.
- How the model and ComfyUI take turns, including while Scenaria uses ComfyUI: who frees the graphics memory, and what happens to a job that is waiting.
- A fixed set, written down before the first run: eight subjects (two symbols, three characters, two props, one background element), of which four are new, with three requests each. That makes 24 cases, each with four versions, for both ways.
- Thirty fixed change requests for existing clips, such as "slow the wings down" or "hold it longer", with the change expected. Six are for effect recipes.
- The joints of the eight subjects, placed by each model and compared with hand-marked ones. This result stands alone: a model can be good at one task and not at the other.
- What changed between two pictures, in words. The trial's six redraws and six made-up pairs have a list of changes that a person wrote first. This result stands alone too.
- A page that plays the versions without saying where each came from, with the trial's hand-written clips mixed in.

It passes for a way and a model when all of these hold:

| Question                                                                             | Passes when                                      |
| ------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Is the answer a valid clip?                                                          | At least 95%, after at most one automatic repair |
| Is one of the four versions worth keeping after a small adjustment? The owner judges | At least 18 of 24 cases                          |
| Do the four differ visibly?                                                          | At least 18 of 24 cases                          |
| Does a change request do what it says, and nothing else?                             | At least 27 of 30, and none changes another clip |
| How long do four versions take, with the model loaded?                               | 60 seconds or less                               |
| And straight after an image job, when the model must load first?                     | 150 seconds or less                              |

For joints, the best model is chosen if it beats the shapes-only method of Slice 3a. Otherwise that method is used and the user moves the joints. So the editor always has a way to place joints, whatever happens to motion.

The words about a redraw are used if they name at least 80% of the listed changes and no more than one false change for each pair. Otherwise the editor shows the two pictures without a list.

If nothing passes for motion, the slice still merges with its result. The editor's Slices 7, 8 and 9 then stay blocked, and so does its last slice. The owner chooses as in [For the owner to settle](#for-the-owner-to-settle). Every other slice goes on.

**Verify** The evidence has the fixed set, each model's file and hash, every score including failures, and how the image host behaved while the model was loaded. The owner judges the page and approves the choice in the pull request.

### Slice 11: Prove parts and joints

- **Status:** merged in #871
- **Merge:** after testing
- **Depends on:** Slice 3a, Slice 9, Slice 10
- **Touches:** `apps/animatica/trials/parts/**`, `docs/plans/evidence/animatica-foundation/**`

**Outcome** The owner knows which kinds of character can be put into parts without a person's help, how much correction the others need, and when a changed picture can refit by itself. This slice ships no product code.

**Result, Dec 29, 2026** ([record](evidence/animatica-foundation/parts-trial/RESULTS.md)):

- **No picture can be put into parts without help,** 0 of 24. By eye, 10 need a hand, 4 of them very little, and 14 do not work.
- **A person looks at every changed picture,** also below the measured limit of 2.67% of the outline. The highest good refit below it, 2.61%, and the lowest bad one above it, 2.73%, are too close to let a number decide. The number is information only, and nothing is accepted on its own. The owner looked at the page: "I think it's fine but I'm on my phone."
- **What the number does not see:** a gap that joints placed by hand leave too is not counted, even if the refit makes it somewhat larger.

The rules below are those that the trial was measured by. In the products, this result takes the place of the rule for a picture that refits by itself.

**First step:** open the folder `C:\code\animatica-character-parts` and compare its checksum with the one in [Evidence](#evidence). It holds the method, its scripts, both successes and the failure. If it is missing or does not match, stop and report the path and the machine.

The slice covers:

- The method in [Characters in parts](#characters-in-parts), written down as fixed rules before the first measured picture. The frog, the raccoon and the parrot were used to find the rules, so they do not count. Two rules were found after the folder was frozen and belong to the method: the arm's inner end is never taller than the sleeve where it joins, and half-clear edge pixels take the color of the nearest solid pixel of the same part.
- Twelve other characters in four styles: the trial's three and nine new ones. Eight stand upright and have arms, two are birds and two go on four legs. At least two hold a prop in one hand, and at least three have a tail.
- The parts that must be found: head, body and both arms, or both wings. A prop in a hand moves with that arm. A tail may stay with the body. A tail or a leg as its own part is measured and reported, and does not decide whether a picture passes.
- Two pictures made for cutting for each character, with the prompt of the second trial (`scripts/rigrun.mjs`) and not the one of Slice 9. Their seeds are fixed in advance, and nobody picks the better one.
- Parts and joints marked by hand on each picture before the method runs on it, and the joints on each changed artwork.
- Slice 9's way of finding parts on the same pictures, by name and with the joints of Slice 10's method as points. The better of the two is chosen for each kind of character. Both are drawn with the trial's soft joint, `play-parts/soft-joint.mjs`, whether or not Slice 11b is merged.
- For each picture: the measurements below, how many corrections it took, how far each joint is from the marked one as a share of the character's height, and the time on the graphics card. The joints of Slice 10's method are measured beside them.
- The same joints on the two pictures of one character, by name.
- Changed artwork, as Scenaria makes it: for each character's finished picture, from before the pose was changed for cutting, one edit that changes a color or a detail, and one that changes the pose or the shape.

A picture passes when all of these hold with nothing corrected. A pixel is visible when its alpha is above 24 of 255. Two pixels differ when a color multiplied by its alpha, or the alpha, is more than 24 of 255 apart. Shares are of the character's visible pixels, not of the whole picture.

| Question                                                    | Passes when                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do the parts, put together, look like the picture?          | Less than 2% differ                                                                                                                                                                                                                                                                                                         |
| Does every pixel belong to a part?                          | Less than 2% belong to none                                                                                                                                                                                                                                                                                                 |
| Are the parts right?                                        | None of the parts that must be found is missing or swapped. No pixel of a neighbor moves with the wrong part, and nothing painted is out of place, where a person can see it                                                                                                                                                |
| Did the edit that removes the head leave the body in place? | The mean difference on the inside of the body, away from the head and the outline, is less than 5 of 255, after a shift of at most 6 pixels. `rigbuild.mjs` has the rule                                                                                                                                                    |
| Is there a gap at a joint?                                  | No hole that the character surrounds, of more than 4 pixels, in steps of 5 degrees: arms and wings from 75 degrees down to 60 up, counted from the picture made for cutting, and the head up to 20 both ways. Arms hang at 62 to 72 degrees down in the trial. An open notch at the edge is counted apart and judged by eye |

The results set three rules:

- **A kind of character is put into parts by itself** when at least three quarters of its pictures pass. For upright characters that is 12 of 16. Two characters are too few for a rule, so birds and animals on four legs only get a finding: what works, what fails, and what to try next.
- **A picture refits by itself** only below a limit. The limit is on one number that needs no person: of the pixels visible in the old or the new picture, the share that is visible in only one. A refit is bad when a joint is further from its mark than 5% of the character's height, when left and right are swapped, or when a hole appears in the table's last test. Two ways to place the new joints are measured: the old ones moved with the outline's rectangle, and new ones by Slice 10's method. The limit lies below the lowest number of any bad refit among the 24 pairs of changed artwork and the 12 pairs of pictures made for cutting. If that leaves no good refit, every artwork change needs a look.
- **The editor always asks for a check of a cut,** even with perfect results.

The work on the graphics card is about two hours: 24 pictures at up to 4 minutes each, and 24 short edits. It takes turns with Scenaria's work there.

**Verify** The evidence has every character's marks, pictures, results and corrections, including the failures, and the proposed limit with the cases on both sides of it. A page shows each character turning at its joints. The owner looks at it and approves the limit.

### Slice 11a: Give Pocket Lines a scene of its own

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Touches:** `libs/mechanaria/games/pocket-lines/**`, `libs/mechanaria/engine/core/**`, `libs/mechanaria/studio/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`

**Outcome** Pocket Lines reads its scene from its own folder, so that it can be animated without changing a file that Scenaria tests against.

Today the game uses `libs/shared/scene/fixtures/pocket-table.json`. Scenaria and Mechanaria both draw that file in CI and compare it with one stored picture. Any animation or symbol picture in it would change that test, and would deploy Scenaria.

The slice covers:

- A copy of the scene as `scene/scene.json` in the game's folder. The client, the studio and their tests read it.
- The shared fixture and both products' comparison with `reference.png` stay. The page behind Mechanaria's comparison loads the fixture itself, not the game's scene.
- A check that every picture in the game's scene is in its `assets/manifest.json`.
- The game's README, which now says that the scene lives in the shared library.

**Verify** Every existing Mechanaria test passes, with no picture changed. A test edits the game's scene and shows that the fixture test does not notice. A CI routing test shows that a change to the game's scene does not deploy Scenaria.

### Slice 11b: Joints that bend, and a stance

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 3a, Slice 7a
- **Touches:** `libs/shared/motion/**`

**Outcome** A character in parts turns its arms and head without a seam, and stands naturally although its pictures were made with the arms held out.

**First step:** open the folder `C:\code\animatica-character-parts` and compare its checksum with the one in [Evidence](#evidence). The slice needs `rig/frog-soft`, `rig/raccoon-soft`, `soft-joint` and `play-parts/soft-joint.mjs`. If it is missing or does not match, stop and report the path and the machine.

The slice covers:

- **A soft joint as a choice for each cut part** in `@slotbench/motion/build`. Only the part that turns changes: along its bone, its weight goes gradually from the parent's bone to its own, so its inner end stays with the parent. The parent part keeps its weights. Otherwise a moving arm would drag the robe. How far the change reaches comes from the width of the part at the joint and not from a number of pixels. `play-parts/soft-joint.mjs` has the trial's rule.
- The rig records the choice, so that a refit makes the same joint again and does not mistake the part for one with two bones. Without the choice, everything is built as today.
- **A stance in the rig,** as in [Characters in parts](#characters-in-parts): the turn of each bone at rest, and the offset and scale that place the picture made for cutting on the element's picture. In such a rig the regions, joints and mesh are in the pixels of the picture made for cutting. A region must fit into that picture, and may lie outside the element's rectangle. The movement of the whole still turns around the element's pivot. A rig without a stance stays exactly as it is.
- The stance comes before the clip and is part of no clip. A clip with no movement, a strength of zero and a blend to rest all end in the stance.
- A function that draws a rig at rest to plain pixels, so that whoever stores the character's picture gets it from the parts.
- Refitting to another picture made for cutting keeps the turns by bone, and takes a new offset and scale. Refitting to a picture that already stands at rest drops the stance, or the arms would turn twice. The caller says which of the two it is.
- `problems(scene, motion)` names a stance for a bone that the rig does not have, and a rig with a stance whose shadow or glow would have to be cut.

**Verify** Tests use the frog and the raccoon at a reduced size, and the trial's fox. In steps of 5 degrees, counted from the picture made for cutting, no hole that the character surrounds appears at an arm between 75 degrees down and 60 degrees up, or at the head up to 20 degrees. The parent part does not move when only the arm or the head turns. A round trip through a refit gives the same rig, with a soft joint and with a stance. A stance is dropped when the new picture stands at rest. The player's drawing at rest and the picture from the new function agree within the [limit for two drawings](shared-scene-format.md#drawing). Pixels within one pixel of a part's edge are left out of its first number. Every existing test passes, and rigs that do not ask for a soft joint keep the same weights. The pull request has pictures of both characters, hard joint beside soft joint, at rest and at the ends of each turn.

### Slice 11c: Show another picture of a part

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 11b
- **Touches:** `libs/shared/motion/**`

**Outcome** A movement can show another picture of a part for a moment, such as a head with its eyes closed. That gives a blink, and later an open mouth.

**First step:** as in Slice 11b. The slice needs `parts-head-closed.png` in `rig/frog-soft` and `rig/raccoon-soft`.

The slice covers:

- Named pictures of a part in the rig, beside its own. Each has the size and place of the part, and uses its mesh, weights and joints. The mesh covers the visible pixels of all of them.
- In a movement, the times at which a part shows one of them and goes back. Like keyframes, they are shares of the clip's length, so they stay in place when the length changes. They follow the clip's loop and not its easing. The change is immediate and is not a fade.
- The result depends on the time alone, like everything else in `momentAt`. A clip that is held at its end keeps the picture that it shows there, as it keeps its pose. Once the clip is no longer active, and at a strength of zero, the part shows its own picture. During a blend, the clip that is being blended to decides, also when that is an older one that goes on.
- A clip that names a picture that this rig does not have leaves it out and still moves. `problems(scene, motion)` reports it.
- The player draws it, for packed and separate pictures. A plain shadow or glow of the part keeps its own shape and place while the picture changes.
- All pictures of a rig are packed and loaded together, so a blink never waits for a download.

**Verify** Tests jump forward and backward across a change, repeat it in a loop, change the clip's length, hold it at its end, blend out of it to a newer clip and back to an older one, and play it in a sequence and with a strength of zero. A rig without that picture still moves. Browser tests of the player compare the drawn part with the right picture before, during and after a change, packed and separate, and a plain shadow and glow stay as they were. The pull request has the frog blinking while its head turns, as pictures in order, and the size that the second head adds in WebP and AVIF.

### Slice 12: Mechanaria plays animations

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 5, Slice 7a, Slice 11a, shared-scene-format/7
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/games/pocket-lines/**`, `libs/mechanaria/studio/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/client/**`, `pnpm-lock.yaml`

**Outcome** An orchestration can play a clip by name, on an element or at a place, on Mechanaria's clock (Decisions 4 and 15).

The slice covers:

- Stage triggers to play a clip on an element, to play one of the scene's own clips with an optional reel position, and to stop one. Each playing has a number. Finishing, a marker and a stop all name the clip, the subject, the position and that number, so three sparkles at once can be told apart. A repeating clip finishes when it is stopped.
- An event for each sequence marker, so that an orchestration can start a sound on it.
- A snap ends every running clip and shows what the model says. A jump to a step of a round is a snap too.
- Idle clips. The stage has a setting that names the clip each element plays while nothing else does. Without the setting, that is the element's clip called `idle`. It starts with the scene, goes on after a snap, and is blended back to when another clip ends.
- The motion document is loaded with the scene, and the files in `animation.pictures` are loaded with the scene's own. The stage draws an animated element's rig in place of its picture, and of a shadow and glow that share its rectangle. A shadow or glow with its own picture stays where the scene has it and follows the whole movement.
- A turn of the screen and a switch of the look go on with the clip at the same time, on the rig of the picture that now shows.
- An animated prop shows the picture its animation was fitted to, so a game never shows a half-changed character (Decision 14). A layer always shows the scene's picture, and rests when it does not match ([Scenes made of layers](#scenes-made-of-layers)).
- A clip that is missing is a warning in the game's checks. In a running game it finishes at once, so that a round never hangs.
- The stage's stand-in for tests does the same without drawing.
- Pocket Lines' scene with one bent element, one live effect and one sequence, written by hand.
- A command that measures the client's production build and writes the size to a small file with its commit. The editor's Download meter reads it later.

**Verify** Contract tests cover playing, repeating, stopping, blending, a snap in the middle, a missing clip, two copies of one clip stopped apart, and a marker at a low frame rate. A jump backward in a round leaves only idle clips running. A turn and a switch of the look in the middle of a clip go on without a jump in time, also when the new picture has no rig and rests. A browser test gives a prop a new picture and swaps three layers: the prop shows its old picture and moves, and the layers show the new ones and rest. Every existing Mechanaria test passes. The size file shows what the player adds.

### Slice 13: Animated symbols on the reels

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 12, shared-scene-format/8
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/groups/reel-set/**`, `libs/mechanaria/games/pocket-lines/**`, `apps/mechanaria/client/**`

**Outcome** Pocket Lines' symbols move when they land and win. They are pictures since [Slice 6 of the shared scene format](shared-scene-format.md#slice-6-symbol-pictures-on-moving-reels).

**Changes for members** The demo's cherry and lemon move when they land and win.

The slice covers:

- The stage part that shows a symbol can play its clips. Copies of one symbol share its mesh.
- The Symbols module gets triggers to play a clip on given positions. The Symbols module is inside the sealed `reel-set` group, so the group passes these triggers and their events on.
- Reels that spin show still symbols, so a fast reel costs no bending. The group connects the Symbols module to the Reels module's own `isSpinning`. A reel's place alone does not tell, because it is still at rest until its first frame.
- A symbol that plays a clip is lifted out of the reel area's mask, so that it can grow past its cell. It stays behind whatever the scene draws in front of the reels, such as the overlay and the frame. Its shadow stays with the other symbol shadows, inside the mask.
- A landing and a winning clip for Pocket Lines' two symbols.

**Verify** Tests cover a symbol without a picture, one without the clip, the same symbol in five cells, a snap during a win, a symbol that grows past its cell, and a clip asked for on a reel that still moves. The owner plays rounds in a local preview at desktop and phone widths, and sees symbols land and win.

### Slice 14: Measure on real phones

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 13
- **Gates:** the owner says which phones to test besides the Pixel 7 Pro
- **Touches:** `libs/shared/motion/**`, `libs/mechanaria/engine/**`, `apps/mechanaria/client/**`, `docs/plans/evidence/animatica-foundation/**`

**Outcome** The player is fast enough on real phones, or its limits are lowered until it is.

The slice covers:

- A test round with five bent characters, fifteen symbols, two effects with 300 particles each and a big win sequence, repeated for one minute.
- Frame times, memory, heat over ten minutes, and time to first spin with and without the animations.
- If it is too slow, in this order: fewer particles, smaller meshes, shadow and glow that stay still. Each is a quality level and not a change to a clip.

**Verify** At least 60 frames a second in every second, and 99% of frames within 20 ms, on each phone, counted as in the [speed check](mechanaria-full-screen-demo.md#speed). A phone that is set to save power is not counted. First spin is at most 150 ms later than without animations on the same connection. The evidence has the numbers for each phone. The owner looks at the round on their own phone.

## Later

None of these is authorized.

- **An arm that twists.** The owner about a character in parts, on Dec 28, 2026: _"The problem is, when raising arms, it's natural to have palms facing the camera, where as at rest palms face away from the camera; the arms twist. Right now, it's always palms facing away from the camera"_. Turning a flat limb never shows its other side. This holds for every character in parts, and comes after [Slice 13](#slice-13-animated-symbols-on-the-reels).
  - The motion format has or gets what it needs. A bone can already get narrower for a moment, and [Slice 11c](#slice-11c-show-another-picture-of-a-part) changes a part's picture at a set time.
  - Narrowing is even across the limb at any angle when the limb lies straight in the picture made for cutting and the bone that gets narrower has no turn of its own in the stance. A forearm with a joint at the elbow is such a bone. An arm with only a shoulder joint is not, because the stance turns it.
  - Open are the joint at the elbow, and the second drawing with the palm forward and the arm in the same place. Nobody has made either for a cut character yet.
  - A trial with one character comes first. The design follows its result.
- **Making a character's parts as a picture job,** and ready moves for a character, such as breathe, blink, look around, gather and cheer. Slice 11 decides first which steps are good enough. Storing such a character also needs Scenaria to replace the picture of a prop whose shadow or glow has its own picture, which it refuses today. Planned after Slice 11, together with what [animatica-studio Slices 15 and 16](animatica-studio.md#slice-15-propose-a-cut) then need to change.

- **Spine export.** Our rigs map onto Spine's format, and its runtime played them in the trial. Opening them in Spine's editor, its binary form, and what its license asks of an exporter are untested.
- **Importing Spine animations** (Decision 1).
- **Smaller pictures by quality level.** Mechanaria's asset format already reserves a place, and its publish step has no plan yet.
- **Making symbol pictures and separate pieces in Scenaria.** Its plan for a whole game from one concept comes after [the shared scene format](shared-scene-format.md).
- **A hosted Animatica,** with accounts and a license review for the image models.

## Considered and set aside

- **Turning the parts' picture coordinates into the rest pose instead of a stance.** Then the player would need no new step. But in the trial's cheer an arm turns 100 degrees from its rest, and at most 62 from the picture made for cutting. The further a soft joint turns, the more it narrows.
- **A blink as a drawn lid.** It had the wrong color on one character and covered the ears of the other.
- **A tool that imports and binds Spine's exports.** Decision 1. Spine would shape the workflow.
- **A full editor for bones and keyframes, or words only.** Decision 3. The first is slow to learn, and the second gives no precise control.
- **A loose animation package beside the scene.** Decision 4. Two files could disagree about one element. The scene therefore names its motion document by checksum.
- **The motion document inside the scene.** Scenaria would store it again for every edit and check it for every frame of a drag.
- **Clips tied to game events in Animatica.** Decision 4. Mechanaria's orchestrations already do this.
- **Cutting every subject up front, drawing subjects in parts from the start, or bending only.** Decision 5. The first two add work and size to subjects that bend well. The last fails when a limb crosses the body.
- **Recording rigs or particles as pictures by default.** Decision 7. A 16-frame burst is about 131 KB, and a coin shower's recipe is 228 B.
- **Invisible marker elements, or a separate list of celebrations.** Decision 12. Both add things to the scene that are not artwork.
- **Animatica keeping its own pictures.** Decision 13. Scenaria would not know that they exist.
- **Locking animated artwork, or remaking clips from their description after each change.** Decision 14. The first stops Scenaria's work, and the second loses adjustments.
- **Spine's runtime as the player, or starting with it and replacing it later.** Decision 15. It adds 49,781 B for what our own does in 3,302 B, and a later change would touch every clip.
- **One library for the image host and the animation jobs.** Every change to an animation job would deploy Scenaria.
- **Animating the shared `pocket-table` fixture.** Both products' drawing test depends on it.
- **The whole motion format inside the scene schema.** Every change to it would deploy Scenaria, and Scenaria could refuse an edit because of an animation.

## Risks

- **No local model writes good motion.** Slice 10 finds out before the editor's Make screen is built. Everything else is useful with clips from ready moves.
- **A scene with animations meets an older Scenaria.** It would refuse the scene. The field ships long before anything writes it. [Compatibility and rollback](shared-scene-format.md#compatibility-and-rollback) has the limit and what must be updated first.
- **Merging deploys Scenaria.** Slice 8 waits for the owner's test and needs no database change, so it can be reverted alone.
- **Two owners of one picture.** Scenaria changes the picture while Animatica holds an older fit. `fitted` records it, the rig keeps its own picture, and the game keeps showing a matching pair.
- **Scenaria's database needs a new table for motion documents.** The editor plan's Slice 18 adds it, in a maintenance window with the owner. Nothing in this plan changes the database.
- **The graphics card is shared.** Image models, the motion model and Scenaria's worker compete for 12 GB. Slices 10 and 11 record what happens. Slice 10 settles how they take turns. Jobs go through the host's queue one at a time.
- **Shadow and glow triple the bending work.** Slice 14 measures it, and a quality level can hold them still.

## Evidence

These are the materials that this plan refers to. [The stop rule](#animatica-foundation) at the top applies to all of them.

| Material                                                                                                                                                | Where                                                                                                                                                                | SHA-256                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The trial's record                                                                                                                                      | [results.md](evidence/animatica-foundation/results.md), and `C:\code\animatica-trial\results.md` on both machines                                                    | `1a2699c3890b8a43c85ff2f072e46fc620fec97483ad0896b5e1367c8fe264d6`                                                                                      |
| The pictures and source cited here                                                                                                                      | [The evidence folder](evidence/animatica-foundation/README.md)                                                                                                       | Kept by Git                                                                                                                                             |
| Everything else from the trial, 1,163 files with the record                                                                                             | `C:\code\animatica-trial\` on both machines, not in the repository                                                                                                   | [How to check a folder](evidence/animatica-foundation/README.md#the-whole-trial)                                                                        |
| The second trial: characters in parts. The method, its scripts, three characters with every step, and the tool that plays and measures parts. 273 files | `C:\code\animatica-character-parts\` on both machines, not in the repository. Pictures from it are in [the evidence folder](evidence/animatica-foundation/README.md) | `07d8001e6811b4fe84b038d5433fa4bfc78de7c59e082394393069485bf0260a`, for [the whole folder](evidence/animatica-foundation/README.md#characters-in-parts) |
| The editor's mockup                                                                                                                                     | [Its list](animatica-studio.md#the-approved-mockup)                                                                                                                  | There                                                                                                                                                   |

- **The machines are the laptop (Strix) and Desktop.** Both held identical files on Dec 26, 2026, and those of the second trial on Dec 28, 2026. Every path above was opened on both.
- **The copies are a snapshot.** Nothing synchronizes them. A slice that adds evidence commits it here. If some of it is too large, the slice's owner copies it to the same path on the other machine and records its checksum here, in the same pull request.
- **Both trials' folders are read-only.** Corrections to the record go in this plan, or the checksums stop matching.
