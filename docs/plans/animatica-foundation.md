# Animatica foundation

**Status:** active
**Area:** Animatica
**Affects:** Mechanaria, Scenaria, Shared

Proposed on Dec 26, 2026 from a design discussion with the owner and a feasibility trial. Merging this plan authorizes its slices, with the merge policies below. The editor has [its own plan](animatica-studio.md), which builds on this one. No slice authorizes a server or repository setting, a model download that the owner has not approved, or paid or external inference. Slices 6, 7 and 8 change code that Scenaria ships, so [merging them deploys www.scenaria.app](../../apps/scenaria/AGENTS.md#deployment). Each waits for the owner's test.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [Not proven yet](#not-proven-yet) · [For the owner to settle](#for-the-owner-to-settle) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Later](#later) · [Set aside](#considered-and-set-aside) · [Risks](#risks) · [Evidence](#evidence)

**If something referenced here cannot be opened, stop.** This is the owner's standing rule: *"The thread should halt if it can't find referenced materials in all cases, now and forever"* (Dec 26, 2026). It covers every mockup, evidence file, record, linked plan and path that this plan or a brief for it names, on either machine, for planners, coordinators, builders and reviewers. A file whose checksum does not match counts as not found. Report the exact path, the machine and what it was needed for, then wait. Never continue from memory, from a slice's text alone, from a similar file or from an older revision. [Referenced material](../../AGENTS.md#referenced-material) has the rule for the whole repository. The [list with checksums](#evidence) is at the end.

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

| What it adds to the download, gzip | Size |
| --- | --- |
| Our player and particle code, on top of PixiJS | 3,302 B |
| Spine's runtime, on top of PixiJS | 49,781 B |
| A character's mesh, bones and two clips, with 178 points | 2,594 B |
| The same character's cut parts as one half-size AVIF | 14,668 B |
| The same parts as a full-size PNG | 585,402 B |
| A coin shower's recipe | 228 B |
| A coin's 12 turning frames at 64 px, WebP | 16,207 B |
| A 16-frame explosion at 128 px, WebP | about 131,000 B |

Only the first two rows compare like with like. The Spine character in the trial used a denser mesh.

## Decisions

All were made by the owner on Dec 26, 2026. The editor's plan calls them "foundation Decision 7" and so on.

1. Animatica makes animations itself, and its own document is the source of truth. Importing from Spine is only a possible later path. *"I still anticipate Animatica being the source of truth, so if spine compatiblity ends up itnroducing too much complexity, I'd rather throw it out."* *"I don't want to shape my workflow around spine. I want us to shape our workflow around what makes most sense for us."*
2. Four kinds of subject are first-class: reel symbols, characters and props, celebrations and effects, and background life. *"All of the above. All are equally important, and I want to shape our workflow, foundation, and tooling around those."*
3. Direct and adjust, with chat. The user describes or picks a motion, reviews generated versions, then adjusts one with a few controls (timing, strength, easing, loop points) or by chat. Both change the same stored keyframes. The first version has no timeline of bones and keyframes. *"1 but with chat/prompt support"*
4. Animations are named clips on scene elements, in the shared scene format. Mechanaria decides when they play. Animatica previews simulated moments and binds nothing to game events.
5. Bend first, and cut when needed. An element is one picture on a mesh with a few bones. A part is cut out only when a motion needs it to cross another.
6. Scenaria may change to suit Animatica. *"Scenaria is also in early development, so we can make adjustments to it if it makes our workflow easier in Animatica. Both are flexible and fluid, we want the best overall workflow"*
7. File size is a top priority, and everything plays live. *"Filesize is very important (loading times)."* *"we'd want animatica and mechanaria to do a realtime simple simulation for particles, NOT a image sequence of individual sprite sheets"* *"The same concept applies to spine animations. We'd be playing them at runtime, not baking image sequences"*
8. Short frame sequences are still a building block, usually as an ingredient of something live. *"there are cases where we will want to generate image sequence (a spinning coin for a coin shower particular, an explosion, a sheen, etc)"*
9. The editor is organized around the scene. It opens on the whole scene playing live, and isolating one element is a mode. *"1 sounds good. I can see, similar to Scenaria, we might want to isolate something too"*
10. Details are in a panel on the right, and time strips are under the scene. *"1, on the side."*
11. The theme is "rose calm": the brand's rose, used sparingly, on neutral charcoal. Lime was *"a bit rough"*.
12. An animation with no artwork of its own lives on the scene itself and names the place where it appears.
13. The scene owns all pictures, including a redrawn neutral pose and its cut parts. Animatica asks for them. Making pictures becomes one capability that Scenaria and Animatica share. *"1. Going to trust your recommendation"*
14. When artwork changes, its animations refit by themselves. What needs a look is flagged, and the previous version is kept until the new one is accepted. A clip moves named bones, not pixels. *"I trust your judgment and recommendation for that"*
15. Mechanaria plays rigs, effects and sequences with one small player of our own, on Mechanaria's clock. Animatica uses the same player. Spine is an optional export. This knowingly reverses the first request, which put heavy emphasis on Spine's PixiJS plugin. *"And let's go with 1"*
16. Two flows must be easy to find without being told: correcting parts, and reaching the comparison of before and after. *"Carry it into the plan. Both cases, I wasn't at all sure how to do that."*
17. The owner has a Spine license, accepted Meta's terms for SAM 3.1, and approved the model files that the trial downloaded to Desktop's image host. They stay there.

The owner then approved the mockup study's fourth revision and the open recommendations together: *"All are approved. Make sure the planner thread has access to all our decisions, mockups, etc"*. That covers these:

18. Revision 4 of the study `animatica-main-screen` is the visual specification, including what it added. The [editor's plan](animatica-studio.md#the-approved-mockup) says how it is followed.
19. "Keep previous" after an artwork change is a real, temporary state. Both products show it, and it never silently undoes an edit made in Scenaria.
20. A redrawn pose replaces the element's picture only once its cut parts have been checked too. It is one step with two looks.
21. Undoing a replacement in Animatica is refused, with a reason, when the picture has changed in Scenaria since.
22. The area painted in behind a cut is a picture, and the scene owns it.

The owner added this at the end of the discussion:

23. The local video model and the part finder are part of the app, and their files stay on Desktop. *"I assume we'll continue to use the video model and part finder as part of the app, so of course keep those."*

The answer *"All are approved"* is read here as also covering five more recommendations. This reading is an inference, and the owner can correct it before approving the plan:

- Four kinds of place: the whole screen, an element, a fixed reel position, or a reel position that the game supplies as it plays.
- A sheen is a live effect, not a picture sequence.
- Generated frame sequences are allowed and priced. Generated video of a full scene is parked.
- Correction tools stay light: brush a region onto the right part, swap two names, ask for a missing part, move a joint. There is no weight painting, bone creation or mesh editing.
- The owner gets a hands-on look at each screen before it is built.

## Design

Everything from here to the slices is proposed. Merging the plan approves it.

### Where things live

| Folder | Holds | Uses |
| --- | --- | --- |
| `libs/shared/scene` | The scene format, with one small new field for animation, and symbol pictures | zod only, as today |
| `libs/shared/motion` | The motion format, its checks, and the calculation of any moment | `libs/shared/scene`, zod |
| `libs/shared/motion/src/pixi`, imported as `@slotbench/motion/pixi` | Drawing a moment with PixiJS | PixiJS 8.24.0, as a peer dependency |
| `libs/shared/image-host` | Talking to the image host, and removing a background. Scenaria uses it, so a change to it deploys Scenaria | Node only |
| `libs/shared/pictures` | The picture jobs that animations need. Scenaria does not use it, so a change to it deploys nothing | `libs/shared/image-host`, Node only |
| `apps/animatica`, `libs/animatica` | The editor. See its plan | The five above and the shared interface library |

`libs/shared/scene` never imports `libs/shared/motion`. Scenaria keeps working when the motion format changes, and such a change does not deploy it. In Mechanaria, only `engine/frontend` may import `@slotbench/motion/pixi`, the same rule as for `pixi.js`. In Animatica, one module may import it, and every view shows its live pictures through that module.

### How a scene carries its animations

A built scene gets one optional field:

```ts
animation?: {
  motion: Sha256;      // the motion document, by its checksum
  pictures: Id[];      // every stored picture that the animations use
  fitted: {            // which picture each animation was made for
    elements: Record<Id, { variant: Id; kept?: Id }>;
    symbols: Record<Id, { variant: Id; kept?: Id }>;  // from Slice 7
  };
}
```

- **The motion document is stored beside the scene, and the scene names it by its checksum.** A reader that finds no document, or one with another checksum, says so and plays nothing. So the two can never disagree. The checksum is over the compact JSON, so formatting and line endings do not matter. A game's folder holds it as `scene/motion-<first 8 characters>.json`. Scenaria holds it compressed in its database, from [animatica-studio Slice 18](animatica-studio.md#slice-18-let-scenaria-save-animations).
- **Why it is not inside the scene.** Scenaria stores the whole scene again for every edit, and its editor checks the whole scene for every frame of a drag. A 200 KB document inside it would add about 100 MB of history in 500 edits.
- **`pictures`** lets whatever stores the scene keep, copy and ship the right files without understanding the rest.
- **`fitted`** names the picture that each animation was made for. Elements and symbols have separate lists, because an element and a symbol may have the same id. When it differs from the element's own `variantId`, the artwork changed. `kept` names a newer picture that the owner looked at and declined. Scenaria can show Decision 19's state from these ids alone.
- **The document is checked by `readMotion` in `libs/shared/motion`,** never by the scene schema. So Scenaria never refuses to open or edit a scene because of its animation. That includes a picture in `pictures` that is missing: it is checked when animations are saved, and reported when a scene is opened.
- **Two places name the picture that an animation was made for:** `fitted`, which Scenaria can read, and the rig's own record. One save writes both. The rig's record is the one that counts, and `problems` reports a difference.
- A missing element, an unknown symbol or a changed picture is never a schema error. `problems(scene, motion)` lists them, and the player leaves out what it cannot play.
- `schemaVersion` stays 1, because a scene without the field is unchanged. A release of Scenaria from before the field refuses a scene that has it. So the field ships and settles in Scenaria before anything writes it to a stored scene, and a rollback past that release needs the owner once animated scenes exist.

### The motion document

- **The document** starts with its format version.
- **A rig** belongs to an element or a symbol. It holds its parts from back to front, its bones, and nothing about when it plays. A part has a picture, a mesh and the weight of up to four bones for each point. A bone has an id, a name such as `right arm`, a parent and a joint. An uncut element is a rig with one part. **The rig keeps its own full record of the picture it was made for:** a copy of the scene's variant with its crop, pivot, shadow and glow, and the file of each cut part with its place in that picture. It does not look the variant up in the scene, because Scenaria drops a variant that no element uses any more. So a game can go on showing the picture that the rig was made for.
- **A clip** has a stable id, a name that is unique for its subject, a length, and one of four kinds.

| Kind | Holds | Played by |
| --- | --- | --- |
| Movement | Keyframes for the whole and for bones by id. Also strength, hold, easing and loop points | Bending the rig |
| Live effect | A recipe: particles, sheen or glow. Its place | Simulation from the time and a seed |
| Frames | A sheet of small pictures, a count and a speed. Its place | Choosing a frame from the time |
| Sequence | Other clips with a start, a length and a place. Named markers | Playing the others |

- **Strength, hold and length are stored beside the keyframes, and applied when a moment is calculated.** Setting strength to zero and back loses nothing. The controls and the chat change this one record, so they can never disagree (Decision 3).
- **A sequence cannot contain a sequence.** That rules out loops and keeps its strip readable.
- **Places** are the whole screen, an element, a reel position, or "where the game picks". A clip of the last kind cannot be played without a position. Animatica gives an example, and Mechanaria the real one.

### Scenes made of layers

Scenaria's local app now builds a scene from its concept as [three layers](concept-layers.md#decisions): Background, Reels and Foreground. Those layers belong together. [Splitting the picture again](concept-layers.md#slice-8a-split-the-picture-again) swaps all of them and the reel mask in one step, and Scenaria refuses to change one by itself. Two rules follow for a background, frame, panel or foreground:

- **The scene's own picture is always shown.** When a layer no longer matches its `fitted` picture, its movements rest until they are refitted or accepted. A game never shows an old layer beside a new one. Keeping the previous picture (Decision 19) is for props and symbols. For layers, Scenaria's own **Compare splits** brings an earlier split back.
- **A layer can bend and carry effects, but it cannot be cut or redrawn here.** Both would change one layer's artwork.

A character painted into a layer is therefore not an element of its own. [For the owner to settle](#for-the-owner-to-settle) has the question that this raises.

### Playing any moment

`momentAt(motion, clip, time, options)` is a pure function. It has no memory of earlier frames, so scrubbing backward, repeating a round and a slow phone all give the same picture. The options are the seed, the position for "where the game picks", and up to three earlier clips with their start times, to blend from. Whoever plays the clips keeps those start times. If a fourth would be needed, the oldest is dropped.

**Jumping differs between the two products.** Animatica has a strip with times, so it can jump into the middle of a blend. Mechanaria has no times to jump to: a jump goes to a step of the round, and the stage snaps. So there a jump ends every clip that was started, and idle clips go on from the clock.

- **Particles** are calculated from their birth, as in the trial's [source](evidence/animatica-foundation/trial-source.md). A particle has no collisions and does not affect others. An effect may have no end, such as embers. Then only the particles alive at that time are calculated, from whole-number indexes, so it has no seam and stays exact after a day.
- **The seed** defaults to a number made from the clip's id, its place, and the position that the game supplied. So a repeated round looks the same, and three sparkles on three wins look different. It never depends on the math's result.
- **Blending:** when a movement starts while another plays on the same rig, the bones go from the old clip to the new one, by default in 120 ms. Both clips keep advancing meanwhile. Angles are blended as the stored numbers, without looking for a shorter way round. It is calculated from the clips and their start times alone. A third clip that starts during a blend starts from the blended result, and a clip whose blend has finished no longer counts.
- **Shadow and glow follow the picture.** Scenaria gives every prop a shadow and a glow that match its picture's rectangle. The player bends both with the same mesh and bones. For a rig with cut parts, each part's shadow and glow are cut with the same outline. Otherwise a waving character would keep a still shadow. The shadows of all parts are drawn together where the scene draws the shadow, normally first. The glows follow in the same way, and then the parts. So no part's shadow falls on another part. Each keeps the offset, opacity, tint and visibility that the scene gives it. At rest, the result equals the scene's own drawing.
- **Depth stays with the scene.** A rig is drawn where its element is. Clips that belong to the scene are drawn in front of it, or in front of the element or reel position they name.

### Making pictures, once

Scenaria's provider already has careful rules for Desktop's image host: one trusted address, a job is submitted once, and an interrupted job is never submitted again by itself. Slice 8 moves that connection to `libs/shared/image-host`. Scenaria's jobs stay exactly as they are, and what is fixed for them today, such as four PNG pictures at most, becomes a setting of each job. The workflows that only Scenaria uses stay where they are. Slice 9 puts the jobs for animations in `libs/shared/pictures`, on top of the connection. They are apart so that a change to an animation job does not deploy Scenaria. If Scenaria later needs one of those jobs, it can use the library, which then joins the list of paths that deploy it.

A scene stores PNG or WebP, as Scenaria accepts today. AVIF is only a form for delivery: it is made when a picture is written to a game's assets, and the stored original stays.

The image host has no login, and it listens only to its own machine. So the part of Animatica that makes pictures runs on Desktop, beside it. On another machine Animatica opens, plays and adjusts, and says that the picture maker is offline. There is no port forwarding. FLUX.1 Kontext and its relatives have a non-commercial license, and [Scenaria's plan](concept-layers.md) already says that hosted use needs its own review. Animatica has no hosted version in these plans.

### What the image host must have

Animatica's picture jobs need these files in Desktop's ComfyUI. Every one was there, with this size, on Dec 26, 2026. Checksums and sources for the last four rows are in the [trial's record](evidence/animatica-foundation/results.md#generated-sequence--model-selection-before-download). The library reports a missing file by name and never downloads one.

| Job | Model file, under `models` | Bytes | Limit found in the trial |
| --- | --- | ---: | --- |
| Neutral pose | `checkpoints/flux1-dev-fp8.safetensors`, `diffusion_models/flux1-dev-kontext_fp8_scaled.safetensors` | 17,246,524,772 and 11,904,640,136 | The picture drifts, so a person compares it |
| Painting in behind a cut | `checkpoints/flux1-dev-fp8.safetensors` | as above | Good for narrow strips. It cannot repair a wrong part |
| Removing a background | `RMBG/BiRefNet/BiRefNet-general.safetensors` | 884,878,856 | Softens thin sparks and smoke |
| Finding parts | `checkpoints/sam3.1_multiplex_fp16.safetensors` | 1,745,546,848 | **Not reliable enough to run without a person's check** |
| Making frames | `diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors` | 2,838,303,560 | Used 11,022 of 12,282 MiB of graphics memory. **Its results are the heaviest thing a game can load:** about 131 KB for one 16-frame burst |
| The same | `text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors` | 6,735,906,897 | |
| The same | `vae/wan_2.1_vae.safetensors` | 253,815,318 | |

Slice 9 keeps this list, with the exact nodes, in the library's README, as Scenaria's provider does for its own.

The model that writes motion is not in this list, because none has been chosen. ComfyUI does not run such a model by itself, so [Slice 10](#slice-10-prove-motion-from-words) also chooses the program that serves it, and settles how the two take turns on one graphics card.

### Words to motion

No trial has done this. Every clip in the trial was written by hand, and its joints were placed by the trial's agent. So the product needs abilities that have no model yet: writing a motion for given bones, finding joints in a picture, and saying in words how two pictures differ. All must come from a model that runs on the owner's machine, beside image models that already fill most of a 12 GB graphics card.

[Slice 10](#slice-10-prove-motion-from-words) compares two ways to make a motion:

- **Written directly:** the model writes the keyframes.
- **Built from known moves:** the model picks from about 25 moves, such as sway, hop, squash, tremble, nod and wave, and says for which bones, how strong and when. Code turns that into keyframes. This is likely to be more reliable and less varied.

Both write the same stored clip, so the rest of the product does not care which one wins. It is an early slice because the editor's Make and chat slices wait for its result.

## Not proven yet

Each has a slice that measures it. None is assumed.

| Open point | Where it is settled |
| --- | --- |
| Making a motion from words. This is the largest gap | [Slice 10](#slice-10-prove-motion-from-words) |
| Saying in words what a redraw changed, which the mockup shows as a list | [Slice 10](#slice-10-prove-motion-from-words). If it fails, the list is left out and the two pictures stand alone |
| Finding parts without help | [Slice 11](#slice-11-prove-parts-and-joints). The editor always asks for a check, whatever it finds |
| The same named joints on two versions of one character | [Slice 11](#slice-11-prove-parts-and-joints), before the editor refits by itself |
| Speed on real phones. The trial measured only software drawing on a PC | [Slice 14](#slice-14-measure-on-real-phones) |
| Blending between clips, which Spine's runtime gave for free | [Slice 1](#slice-1-rigs-and-movements), drawn in Slice 4 |
| What else Spine's runtime gave: inverse kinematics, constraints, mesh keyframes, events and skins | Left out. Sequence markers replace events. The rest returns only if a real clip needs it |
| Spine export beyond its runtime: opening in Spine's editor, its binary form, and the license | [Later](#later). Nothing here depends on it |
| Download size with real art | [Slice 14](#slice-14-measure-on-real-phones), on a whole game |

## For the owner to settle

None blocks merging this plan. The owner answered questions 3 and 4 on Dec 26, 2026. Questions 1 and 2 are open, with their proposed defaults.

1. **Who makes a game's symbol pictures?** Reel symbols are first-class here (Decision 2), but Scenaria's format has no symbol pictures, and Mechanaria draws its symbols with code. Slice 7 gives the scene a place for them, and Slice 13 shows them. Making them in Scenaria needs a plan of its own. Until then, the demo's symbols are made by hand with the image host. *Proposed: go ahead this way, and plan Scenaria's part next.*
2. **What if no local model can write good motion?** Slice 10 then stops and asks. The choices would be a library of ready moves that the user picks from, or the suite's existing chat worker, which uses an outside provider and so needs a new decision.
3. **How does a character in one of Scenaria's new scenes become something that can be animated alone?** Characters and props are first-class here (Decision 2). But Scenaria now builds a scene as three layers with [no separate props for now](concept-layers.md#decisions), so a character is part of a layer. It can bend a little with its layer. It cannot be cut, redrawn or kept at its previous picture ([Scenes made of layers](#scenes-made-of-layers)). *Proposed: go ahead with this plan, which works fully for symbols, effects and scenes with props such as Pocket Lines. Plan next, in Scenaria, how to lift one character out of a layer into a prop of its own.* **Answered: yes, go ahead.** *"Yes. Scenaria is very much WIP too."* Lifting a character out of a layer is the next plan and not part of this one.
4. **Is it fine that the clips are stored in a file of their own?** Decision 4 puts animations in the scene's format, and a loose package beside the scene was set aside because the two could disagree. The review of this plan showed that keeping the whole document inside the scene would make Scenaria slow and its history very large. *Proposed: the scene names the file by its checksum, so they cannot disagree. Merging the plan approves this.* **Answered: yes.**

## What can start together

- **At once:** Slice 1, Slice 6, Slice 11a, and the first design slice of the editor plan, [animatica-studio Slice 1](animatica-studio.md#slice-1-make-the-hidden-checks-easy-to-find).
- **After Slice 1:** Slices 2, 3, 3a and 4, side by side.
- **Slice 8** starts when Scenaria's open work on building from the concept is merged, because both change the provider.
- **Slices 10 and 11** are measurements. They run on Desktop, one at a time, because they share its graphics card.
- **Slices 11a, 12 and 13** change Mechanaria. The last two follow the player and Slice 7a.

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
- Sheen and glow as numbers for a shader. They need no picture.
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

- Particles that share one draw call for each picture, frames, and the sheen and glow shaders limited to a picture's own outline.
- Sequences, with the depth rules in [Playing any moment](#playing-any-moment).
- `playMotion(scene, motion)`, which gives every element its rig and plays clips by name. Each playing clip has a number of its own, so two copies of one clip can be stopped apart. Both products use it.

**Verify** A browser test shows a big win made of two movements, a coin shower, a sheen and a frames clip. Seeking to six moments in any order gives the same six pictures. The whole player stays under 10 KB gzip on top of PixiJS.

### Slice 6: Scenes that carry animations

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Risk:** data, shared protocol
- **Touches:** `libs/shared/scene/**`, `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `libs/scenaria/artwork/**`, `apps/scenaria/tests/**`

**Outcome** A scene can hold the optional field in [How a scene carries its animations](#how-a-scene-carries-its-animations), and Scenaria keeps it through every edit.

**Changes for members** None that they can see. This merge deploys Scenaria.

The slice covers:

- The field in the scene format, without the motion document. Nothing writes it yet.
- Every edit, undo, named version and restore in Scenaria keeps the current animations. A restore brings back pictures and layout but not older animations, and `fitted` then shows what no longer matches. Restoring animations comes with the connection, in [animatica-studio Slice 18](animatica-studio.md#slice-18-let-scenaria-save-animations).
- A missing picture or motion document never stops a scene from opening. A backup already holds every stored picture, whether or not a scene still uses it.
- No database migration. The field is small and is in the stored scene. The motion document's own storage comes in animatica-studio Slice 18.

**Verify** Tests run every kind of edit and a restore on a scene with an animation, and find it unchanged. After a prop's artwork changes, its old pictures are still backed up and restored. A scene that names a missing picture opens. A scene without the field is stored byte for byte as before. Removing an animated element is accepted. A test with the last released schema records that it refuses the new field, so that the rollback limit is known. The owner opens and edits an existing scene in a local preview. Before the merge, the pull request states the release that a rollback must not pass.

### Slice 7: Symbol pictures in a scene

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 6
- **Risk:** data, shared protocol
- **Touches:** `libs/shared/scene/**`, `libs/scenaria/**`, `libs/mechanaria/engine/frontend/**`, `apps/scenaria/tests/**`, `apps/scenaria/studio/**`

**Outcome** A scene can hold a picture for each reel symbol, so that symbols can be animated like everything else (Decision 2).

**Changes for members** None on scenes without symbol pictures. This merge deploys Scenaria.

The slice covers:

- An optional list on the scene: symbol id, name and picture variant. The ids are the ones that the game's math uses. The list may name a symbol that is not in the grid at rest, such as a scatter.
- The rule that every variant belongs to an element now also accepts a listed symbol.
- `drawScene` uses a symbol's picture when there is one, and the code-drawn shape otherwise. The grid may name any listed or built-in symbol. The strip above and below a reel repeats the listed symbols in their order, or the built-in ones when there is no list. A picture may have any size.
- The same in both of Scenaria's own drawings, the browser's and the compositor's. Both always draw the 32-pixel shapes today.
- `fitted.symbols`.
- Mechanaria's reader of the scene, if the drawn reel cells change their form. Slice 13 shows the pictures there.

Making symbol pictures inside Scenaria is not part of it. See [For the owner to settle](#for-the-owner-to-settle).

**Verify** Tests cover a scene with no symbol pictures, with some, with all, with a symbol that is not in the grid, a grid id that is neither listed nor built in, and a picture that is not square. Existing scenes draw pixel for pixel as before in the browser and in the worker. The owner checks an existing scene.

### Slice 7a: Check animations against their scene

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 3, Slice 7
- **Touches:** `libs/shared/motion/**`

**Outcome** One function says everything that does not fit between a scene and its animations. Both products and the editor use it.

The slice adds to `problems(scene, motion)`:

- A picture that is no longer the one an animation was made for, from `fitted`, with "not looked at" and "previous kept" told apart.
- A difference between `fitted` and the rig's own record, a missing document, and a wrong checksum.
- A rig or clip for a symbol that the scene does not have.
- A layer that left the scene when its picture was split again.

**Verify** Tests cover each problem alone, all of them together, and a scene without any. An element and a symbol with the same id are never mixed up.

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
- **Gates:** the owner approves the list of local models to download, with their sizes and licenses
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

| Question | Passes when |
| --- | --- |
| Is the answer a valid clip? | At least 95%, after at most one automatic repair |
| Is one of the four versions worth keeping after a small adjustment? The owner judges | At least 18 of 24 cases |
| Do the four differ visibly? | At least 18 of 24 cases |
| Does a change request do what it says, and nothing else? | At least 27 of 30, and none changes another clip |
| How long do four versions take, with the model loaded? | 60 seconds or less |
| And straight after an image job, when the model must load first? | 150 seconds or less |

For joints, the best model is chosen if it beats the shapes-only method of Slice 3a. Otherwise that method is used and the user moves the joints. So the editor always has a way to place joints, whatever happens to motion.

The words about a redraw are used if they name at least 80% of the listed changes and no more than one false change for each pair. Otherwise the editor shows the two pictures without a list.

If nothing passes for motion, the slice still merges with its result. The editor's Slices 7, 8 and 9 then stay blocked, and so does its last slice. The owner chooses as in [For the owner to settle](#for-the-owner-to-settle). Every other slice goes on.

**Verify** The evidence has the fixed set, each model's file and hash, every score including failures, and how the image host behaved while the model was loaded. The owner judges the page and approves the choice in the pull request.

### Slice 11: Prove parts and joints

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 3a, Slice 9, Slice 10
- **Touches:** `apps/animatica/trials/parts/**`, `docs/plans/evidence/animatica-foundation/**`

**Outcome** The owner knows how much hand correction a cut needs, and when a changed picture can refit by itself. This slice ships no product code.

The slice covers:

- Twelve characters in four styles, nine of them new, each with two redraws. Parts and joints are first marked by hand.
- Joints by the method that Slice 10 chose, and parts from Slice 9 with those joints as points.
- For each: parts missed, left and right swapped, pixels on the wrong part, how many corrections it took, and how far each joint is from the hand-marked one, as a share of the character's height.
- The same joints on two versions of one character, by name.

The results set two rules. A picture refits by itself only within a limit at which no bad refit occurred in this set. If no such limit exists, every artwork change needs a look. The editor always asks for a check of a cut, even with perfect results.

**Verify** The evidence has every character's marks, results and corrections, and the proposed limit with the cases on both sides of it. The owner approves the limit.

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

### Slice 12: Mechanaria plays animations

- **Status:** authorized on Dec 26, 2026
- **Merge:** on green
- **Depends on:** Slice 5, Slice 7a, Slice 11a
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/games/pocket-lines/**`, `libs/mechanaria/studio/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/client/**`, `pnpm-lock.yaml`

**Outcome** An orchestration can play a clip by name, on an element or at a place, on Mechanaria's clock (Decisions 4 and 15).

The slice covers:

- Stage triggers to play a clip on an element, to play one of the scene's own clips with an optional reel position, and to stop one. Each playing has a number. Finishing, a marker and a stop all name the clip, the subject, the position and that number, so three sparkles at once can be told apart. A repeating clip finishes when it is stopped.
- An event for each sequence marker, so that an orchestration can start a sound on it.
- A snap ends every running clip and shows what the model says. A jump to a step of a round is a snap too.
- Idle clips. The stage has a setting that names the clip each element plays while nothing else does. Without the setting, that is the element's clip called `idle`. It starts with the scene, goes on after a snap, and is blended back to when another clip ends.
- The motion document is loaded with the scene, and the files in `animation.pictures` are loaded with the scene's own. The stage draws an animated element's rig in place of its picture, shadow and glow.
- An animated prop shows the picture its animation was fitted to, so a game never shows a half-changed character (Decision 14). A layer always shows the scene's picture, and rests when it does not match ([Scenes made of layers](#scenes-made-of-layers)).
- A clip that is missing is a warning in the game's checks. In a running game it finishes at once, so that a round never hangs.
- The stage's stand-in for tests does the same without drawing.
- Pocket Lines' scene with one bent element, one live effect and one sequence, written by hand.
- A command that measures the client's production build and writes the size to a small file with its commit. The editor's Download meter reads it later.

**Verify** Contract tests cover playing, repeating, stopping, blending, a snap in the middle, a missing clip, two copies of one clip stopped apart, and a marker at a low frame rate. A jump backward in a round leaves only idle clips running. A browser test gives a prop a new picture and swaps three layers: the prop shows its old picture and moves, and the layers show the new ones and rest. Every existing Mechanaria test passes. The size file shows what the player adds.

### Slice 13: Animated symbols on the reels

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 7, Slice 12
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/groups/reel-set/**`, `libs/mechanaria/games/pocket-lines/**`, `apps/mechanaria/client/**`

**Outcome** Pocket Lines shows its symbols as pictures, and they move when they land and win.

**Changes for members** The demo's cherry and lemon are pictures instead of simple shapes with a name on them.

The slice covers:

- A stage part can show a symbol of the scene and play its clips. Copies of one symbol share its pictures and mesh.
- The Symbols module uses pictures when the scene has them, and its simple shapes otherwise. It gets triggers to play a clip on given positions. The Symbols module is inside the sealed `reel-set` group, so the group passes these triggers and their events on.
- Reels that spin show still symbols, so a fast reel costs no bending. The group connects the Symbols module to the Reels module's own `isSpinning`. A reel's place alone does not tell, because it is still at rest until its first frame.
- A symbol that plays a clip is lifted out of the reel area's mask, so that it can grow past its cell. It stays behind whatever the scene draws in front of the reels, such as the frame.
- Two symbol pictures for Pocket Lines, made with the image host and committed with the scene's art. The scene's grid then names the game's own symbols, cherry and lemon, in place of the built-in ones.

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

**Verify** At least 55 frames a second on average, and 95% of frames within 20 ms, on each phone. First spin is at most 150 ms later than without animations on the same connection. The evidence has the numbers for each phone. The owner looks at the round on their own phone.

## Later

None of these is authorized.

- **Spine export.** Our rigs map onto Spine's format, and its runtime played them in the trial. Opening them in Spine's editor, its binary form, and what its license asks of an exporter are untested.
- **Importing Spine animations** (Decision 1).
- **Smaller pictures by quality level.** Mechanaria's asset format already reserves a place, and its publish step has no plan yet.
- **Making symbol pictures in Scenaria, and lifting a character out of a layer.** Each needs a plan in Scenaria's area.
- **A hosted Animatica,** with accounts and a license review for the image models.

## Considered and set aside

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
- **A scene with animations meets an older Scenaria.** It would refuse the scene. The field ships long before anything writes it, and Slice 6 records the release that a rollback must not pass.
- **Merging deploys Scenaria.** Slices 6 to 8 wait for the owner's test, need no database change and are separate, so each can be reverted alone until an animated scene is stored.
- **Two owners of one picture.** Scenaria changes the picture while Animatica holds an older fit. `fitted` records it, the rig keeps its own picture, and the game keeps showing a matching pair.
- **Scenaria's database needs a new table for motion documents.** The editor plan's Slice 18 adds it, in a maintenance window with the owner. Nothing in this plan changes the database.
- **The graphics card is shared.** Image models, the motion model and Scenaria's worker compete for 12 GB. Slices 10 and 11 record what happens. Slice 10 settles how they take turns. Jobs go through the host's queue one at a time.
- **Shadow and glow triple the bending work.** Slice 14 measures it, and a quality level can hold them still.

## Evidence

These are the materials that this plan refers to. [The stop rule](#animatica-foundation) at the top applies to all of them.

| Material | Where | SHA-256 |
| --- | --- | --- |
| The trial's record | [results.md](evidence/animatica-foundation/results.md), and `C:\code\animatica-trial\results.md` on both machines | `1a2699c3890b8a43c85ff2f072e46fc620fec97483ad0896b5e1367c8fe264d6` |
| The pictures and source cited here | [The evidence folder](evidence/animatica-foundation/README.md) | Kept by Git |
| Everything else from the trial, 1,163 files with the record | `C:\code\animatica-trial\` on both machines, not in the repository | [How to check a folder](evidence/animatica-foundation/README.md#the-whole-trial) |
| The editor's mockup | [Its list](animatica-studio.md#the-approved-mockup) | There |

- **The machines are the laptop (Strix) and Desktop.** Both held identical files on Dec 26, 2026. Every path above was opened on both.
- **The copies are a snapshot.** Nothing synchronizes them. A slice that adds evidence commits it here. If some of it is too large, the slice's owner copies it to the same path on the other machine and records its checksum here, in the same pull request.
- **The trial folder is read-only.** Corrections to the record go in this plan, or the checksums stop matching.
