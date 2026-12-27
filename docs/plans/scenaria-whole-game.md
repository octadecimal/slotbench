# Scenaria: a whole game from one concept

**Status:** proposed
**Area:** Scenaria
**Follows:** [Layers from the concept](concept-layers.md)
**Affects:** Animatica, Emotiona, Mechanaria

Proposed on Dec 27, 2026, after trials on three made-up games. It also builds on [the shared scene format](shared-scene-format.md), called the format plan here. Every slice is `proposed`, so nothing here may be built until the owner releases it. Merging a slice that changes Scenaria's code [deploys www.scenaria.app](../../apps/scenaria/AGENTS.md#deployment). No slice changes the database's tables, adds a hosted service, turns on picture making in the hosted app or costs money.

[Planning index](../plans.md) · [Summary](#summary-for-the-owner) · [Decisions](#decisions) · [Decided for the owner](#decided-for-the-owner-can-be-changed) · [Design](#design) · [Models](#models) · [Not proven yet](#not-proven-yet) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Later](#later) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** One approved concept picture becomes everything the engine needs to play the game in landscape and upright, and it still looks like that concept.

## Summary for the owner

### What you get

You describe a game, its grid and its symbols. Scenaria paints three concepts and you pick one. It takes the picture apart: background, frame, host, side piece. It paints what they hid, the logo, large symbols, the upright version and the bonus look. For each step it makes three tries, and you pick. You set shadows, reel windows and symbol sizes with sliders. The result goes into a game's folder for Mechanaria.

| Your list of a finished game | Where |
| --- | --- |
| 1 One source | Slices 11, 12 and 13 |
| 2 Separate pieces | Slices 12, 13, 17 and 21 |
| 3 Two layouts in one scene | Slices 3 and 19 |
| 4 A picture for every symbol | Slice 15 |
| 5 Shadows apart, set in Scenaria | Slices 2 and 18 |
| 6 Reel windows and overlay | Slices 6 and 16. The check in motion is Mechanaria's, in [Slice 6 of the format plan](shared-scene-format.md#slice-6-symbol-pictures-on-moving-reels) |
| 7 Wins | Slice 22 makes the pictures. Showing them needs a later Mechanaria plan |
| 8 Bonus look | Slice 20 |
| 9 Motion | [Animatica](animatica-studio.md), once you resume it |
| 10 It plays in Mechanaria | Slices 5 to 7 of the [format plan](shared-scene-format.md#slices), tried with a new game in Slice 24 |
| 11 Right to ship | Slices 1 and 9 choose the models. Slice 8 lists what each picture came from |

**One finding first.** Scenaria's own pictures today come from models with a non-commercial license: FLUX.1 dev in the local and the hosted app, and Kontext dev in the local one. The license lets you use the pictures. It does not let you run the models for revenue or in production. This is a reading of the text, not legal advice. Slice 1 tests replacements that allow it.

### What starts first

**Slices 1 to 8 depend on none of the questions below.** You can release them with one word, for example "release 1 to 8". Slice 1 waits until the graphics card is free. The others need no graphics card. Nothing changes on screen until Slice 11.

### What you must decide, in this order

1. **Release Slices 1 to 8.** This also approves the downloads named in [Models](#models): about 29 GB, and about 28 GB more only if the first set fails.
2. **Which shadow looks right.** You have a page with sliders for a contact shadow and a cast shadow. If you like it, that settles it and Slice 2 is only a note. If not, Slice 2 puts several ways side by side. Slice 18 waits for it.
3. **Which models.** Slice 1 ends with one page of pictures and a proposal. Slice 9 waits for your yes.
4. **The screens.** Mockup revision 2 is ready for you to look at and is not approved. Slices 10, 11, 14 to 16 and 18 to 21 each wait for their own screen.
5. **Updating the hosted worker.** One server step before Slice 11, because older copies cannot read what the new slices store.
6. **How thin the frame must be.** The plan starts with windows of at least 80% of a cell's width and 75% of its height. You can change these numbers when you have seen them in a game.

## Why

- Scenaria today turns a concept into three layers. A host or a logo cannot move by itself, the symbols are three shapes drawn by code, and there is no upright layout, no bonus look and no symbol picture.
- Today's concept request asks for a "large ornate rectangular frame" with a fixed grid of 5 by 3. It knows neither the game's real grid nor its symbols.
- The trials made all of this by hand for three made-up games, and one was played in Mechanaria's engine. The look held. The handwork and the models' licenses are what stand between that and a product.
- The [shared scene format](shared-scene-format.md) can hold a whole game after its Slices 1 to 4. It leaves making the pictures, and the edits that write them, to this plan.

## Decisions

The owner's own words, Dec 26 and 27, 2026. Slices cite them by number.

1. "I'm more worried about proving that Scenaria can generate the assets for a game. I think that's priority #1." The goal is "being able to generate a cohesive, high-quality premium slot game."
2. "I still do like the idea of generating a concept image and then extracting elements out of it."
3. "Even in games where we want some slight overlap between elements, when generating the concept we should be generating elements with no overlap."
4. "often, iGaming slots are primary played in portrait."
5. The logo is "probably made on its own". Lettering: "I'm less worried about text right now. I feel like we can tackle this later".
6. Static art is "good enough yes, but the shadows are pretty mid". Shadows are set in Scenaria: angle, blur, strength and position, case by case.
7. A painting tool "to indicate the cap is part of the statue, not part of the background".
8. The reel mask is separate and can be adjusted in Scenaria. For a game with one window for each cell: "an overlay being on top of each symbol with feathered edges, really playing into the effect", which was "a success and looks great!"
9. Asked whether the next version should have a thinner frame, so the symbols can be much bigger: "yes".
10. Bonus looks are "decent". In a dark realistic game, on tinted symbols: "Plain even looks fine". In a bright cartoon, a repainted piece "looks properly accented by the surrounding environment", while a tint looked like "an overlay over it".
11. Symbols painted large from the start: "I'd say those symbols look premium enough for this iteration. Rendering them at higher sizes seemed to help a lot."
12. Asked about rebuilding one dark, realistic game at twice the size: "Yes, rebuild" it "at twice the size. I agree, that's the safe size."
13. "Yes to all four": one small shared file for each game with its id, title and math, created first; the list of 11 points for a finished game; the order of planning; and Slices 2 to 6 of [Scenaria's shared interface](scenaria-shared-ui.md) go first, while Animatica's slices that touch the format wait.
14. "Everything is approved to be merged on green. If a question pops up, have you or it come up with the best answer, do not wait for me."

## Decided for the owner, can be changed

- **Three tries for each step, and a person picks.** Scenaria measures and says what it measured. It never picks.
- **The three-layer methods stay** for every scene that has them. A new game starts with the new way only after a fair comparison (Slice 23).
- **A frame for five columns is drawn with five columns.** Repeating a painted column worked once in the trial and is not a feature.
- **The final shadow is made by code in the app's server,** and the same code shows it live in the browser ([Shadows](#shadows)).
- **Twice the concept's size is the normal size for every game** (from Decision 12, which was about one). Symbols are painted large and only ever scaled down.
- **Both layouts get a painted margin,** 1536 × 864 around 1152 × 672, and 896 × 1536 around 672 × 1152 ([Sizes](#sizes)).
- **The names of the symbols are typed in Scenaria** until the shared game file exists.
- **A small command copies a finished scene into a game's folder.** There is no button and no hosted download yet.
- **Item 7 gets three pictures now:** a win marker, a coin and a big-win piece, without lettering or digits.
- **Design decisions that change.** [Scenaria's design brief](../scenaria/design/README.md) says some things differently today. The slice named here updates it: D12 and D63, a draw order for each orientation, give way to one shared order (Slice 3). D17 gains stored shadow settings (Slice 18). D9 and D46, three layers and stand-in symbols, get the new pieces and symbols (Slices 13 and 15). D40, one orientation first, ends (Slice 19). D15, the default way to build, changes last (Slice 23).

## Design

Merging the plan approves this section, but no slice.

### From words to a scene

1. **Plan the game.** Place and mood, title, host, side piece, frame, grid, kind of windows, whether there is a bonus look, and one line for each symbol of the math, with the id that the math uses.
2. **Concept.** Code draws a guide that holds only the grid. The request asks for pieces that stand clear of each other and limbs clear of the body (Decision 3). It leaves room for the logo, a thin frame and no text. Three tries, one pick. If the frame still comes out thick, an edit makes the bars of that same frame thinner.
3. **Take it apart.** Each standing piece is cut out whole. The frame is cut together with its symbols as one unit, and the symbols are then edited out. The background is emptied once for each piece.
4. **Paint past the edges.** The emptied background gets its margin. A concept that comes with black bands of its own has them painted out here.
5. **Open the scene.** Code puts the pieces together without symbols. That one picture is enlarged four times and halved, and the pieces are taken from it under their own enlarged outlines, so they fit as before. From here on it is an ordinary scene with undo, locks and history.
6. **Add the rest, in any order:** logo, symbols, windows, shadows, upright, bonus look, win pieces.

**What keeps the concept's own pixels looks right. What is repainted far from it looks cheap.** So a try never replaces the whole picture. Code takes only the pixels under a piece's outline and its shadow, with a soft border, and leaves the rest of the concept as it was. No model is known to leave the rest alone by itself.

### Tries and picks

- **One job is one step with three tries.** The tries are saved one by one, in the way that a split saves its stages today. An interrupted job goes on only when the user says so, and keeps the tries it has. Nothing is sent again by itself.
- **No job waits for a pick.** A job ends when its tries are ready. The queue is free, and the user can pick days later. Only a step that needs an earlier pick waits.
- **What a pick writes.** Before there is a scene, it marks the try in the job's own saved result, which `publishResult` can already update. In a scene, it is one ordinary edit with undo. The scene then says which try is in use, so there are never two answers.
- **The others stay in the project's history.** They can be picked later. **Three more tries** is a new job with new seeds, listed with the first. **Keep it as it is** is also an answer.
- **What Scenaria says about a try:** how much changed outside the piece, before that part is put back; whether hardly anything changed at all; and for a concept, how far its grid is from the guide and how open its windows are.
- **What it reuses:** `Comparison` on screen, the saved stages in `libs/scenaria/splits`, and `savedSplits` as the example for listing results. The `refinements` table holds one job with one candidate for a prop, so tries do not use it.

### New records and rollback

New kinds of job results, chat actions and scene starts are read by backup and recovery of the whole server, which refuse what they do not know. So they have the same limit for rollbacks as [new parts of a scene](shared-scene-format.md#compatibility-and-rollback).

- **All new record shapes are defined in Slices 3 to 5,** before anything stores one. A step's name is text and not a fixed list, so a later kind of step is no new shape.
- **A server setting, `wholeGame`, is off by default.** Only the local app may turn it on. While it is off, the server refuses the new edits and jobs. So Slices 3 to 10 can merge safely.
- **Slice 11 stores the first new record.** Its gate is that plan's list: the hosted app, the hosted worker and each local Scenaria with its worker run a release with Slices 3 to 5 here and Slices 1 to 4 there. One server step then covers everything after it.
- After that, a rollback must not go past that release. Slice 11's pull request names it.

### Edits

- Today's edits write the landscape layout only. **Move, resize, show and hide, and opacity get an optional layout.** Draw order, locks and pivots stay shared.
- **A picture and everything made for it change together.** The format plan refuses a new picture for a piece that has an upright picture, a look picture or its own shadow, because those would no longer match. One new edit carries the whole set: the piece, its other pictures and its shadows. A set that leaves one of them out is refused, so nothing stale stays behind.

### Reels

- **Windows** are one opening, or one for each cell, with a space between them and rounded corners. Code draws the gray mask. Painting by hand stays, as today's edge tool does it.
- **The overlay** is a dark soft edge inside each window: darkness, softness, reach.
- **How open a window is:** its width and height as a share of its cell. Below 80% of the width or 75% of the height, a warning shows in the concept pick and in the windows panel, with the size on a 390 pixel wide phone. A cell of a 5 by 3 grid is about 72 pixels wide there, so an 80% window is about 57. The numbers are a start (Decision 9).
- **Windows are measured once and then set by hand.** Measuring by darkness went wrong in the trial, where a bar was as dark as the opening. So all rows get one height and all columns one width, evenly spaced, and the user adjusts them.
- **A thin frame comes from the concept's own frame.** An edit that asked for thinner bars worked in 2 of 3 tries. A new frame painted from a drawing failed in 3 of 3.
- **Symbols** have one size for all, a size of their own where needed, and a soft shadow under each.

### Shadows

- **Two parts, unless Slice 2 decides otherwise.** A contact shadow is a soft dark patch where the piece meets the ground: strength and width. A cast shadow is the piece's own outline laid on the ground: direction, length, softness, strength, and how it fades with distance. With them goes the line of the ground, which `propContact` in the shared library already finds for a start.
- **Around them:** falls on ground, wall or nothing, and a color. All can differ in the upright layout. **Use on every piece** copies them.
- **The settings are stored with the shadow's picture,** in its artwork record, and never in the scene format.
- **The picture is made by code, in the app's server.** The worker takes one job after another, so a shadow would wait behind picture making. A picture sent by the browser would have to be trusted. The browser runs the same code at a smaller size while a slider moves, and the server makes the final one when it stops.
- A shadow is soft, so it is stored at the concept's size and placed at twice the scale. A symbol's shadow keeps the size of its symbol, as the format asks.

### Sizes

A 2560 × 1440 window and a 1290 pixel wide phone are the largest screens this plan paints for. Mechanaria draws at the screen's full pixel density. With an opening of 60% by 66% of the concept in landscape, and 92% of the width in upright, one cell is:

| Grid | 1920 × 1080 | 2560 × 1440 | Phone, 1290 wide | Largest symbol, at 90% of the cell |
| --- | --- | --- | --- | --- |
| 5 by 3 | 222 × 238 | 296 × 317 | 237 | about 270 |
| 6 by 5 | 185 × 143 | 247 × 190 | 198 | about 180 |
| 3 by 3 | 370 × 238 | 494 × 317 | 396 | about 360 |

- **The minimum for a symbol** is the size at which these screens draw it, worked out from the game's own grid. Six to a picture gives about 300 pixels, which is enough for the first two rows. A grid that needs more gets four to a picture. A 4K screen draws a 5 by 3 symbol at about 400, so it looks a little soft there.
- **Pieces** are 1152 × 672 when painted. At twice the size a 2560 × 1440 window hardly enlarges them.
- **The margins** fill the window by [the format's rule](shared-scene-format.md#layouts) from 4:3 to a long phone in landscape, and from 3:4 to a long phone in upright. The parts that must show stay inside the safe area.

### What this game still needs

A short list on the scene page. It reads the scene, `sceneWarnings` and the records of the pictures, and says which of the first eight points are met and what is missing. It also names pictures whose model does not allow commercial use. It blocks nothing.

### The mockup

Mockup revision 2 has nine screens. The owner has not approved it yet, so it is not in this repository. A slice that builds a screen has that as its gate. The approved page is then committed under `docs/plans/mockups/scenaria-whole-game/`, and the slice links it.

## Models

Licenses were read on Dec 27, 2026. This is a reading, not legal advice. Sizes are the download sizes.

| Job | Set 1, tried first | Set 2, only where set 1 fails |
| --- | --- | --- |
| Concept with a guide, and painting inside a mask | [Z-Image-Turbo](https://github.com/Tongyi-MAI/Z-Image/blob/main/LICENSE) 6.2 GB, its Fun line guide 6.7, text encoder 3.5, VAE 0.3 | [Qwen-Image 2512](https://github.com/QwenLM/Qwen-Image/blob/main/LICENSE) 13.1 with a line guide 3.5 |
| Edit by instruction | [FLUX.2 klein 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/blob/main/LICENSE.md) 7.8, text encoder 3.9, VAE 0.3 | Qwen-Image-Edit-2511 9.9 with a [4-step speed-up](https://github.com/ModelTC/Qwen-Image-Lightning/blob/main/LICENSE) 0.9, and its VAE 0.3. Its text encoder is installed |
| Cutout | [BiRefNet](https://github.com/ZhengPeng7/BiRefNet/blob/main/LICENSE), installed | the same |
| Find a piece by words | [SAM 3.1](https://github.com/facebookresearch/sam3/blob/main/LICENSE), installed | the same |
| Enlarge | [4xNomos2 realplksr](https://openmodeldb.info/models/4x-Nomos2-realplksr-dysample), under 0.1 | [4xNomos8k HAT-L](https://openmodeldb.info/models/4x-Nomos8kHAT-L-otf), 0.2, then a plain enlargement |

- Everything new is Apache 2.0, apart from the enlargers. BiRefNet is MIT, and SAM has its own license that allows commercial use. Some of BiRefNet's training pictures are non-commercial. Its author says that the model may still be used commercially, and others doubt that.
- [FireRed-Image-Edit 1.1](https://github.com/FireRedTeam/FireRed-Image-Edit/blob/main/LICENSE), 9.9 GB and Apache 2.0, is the second choice for edits in set 2.
- The compressed models of set 2 need one more extension on the image host, ComfyUI-GGUF, also Apache 2.0.
- **The trial's enlarger, 4x-UltraSharp, is [non-commercial](https://openmodeldb.info/models/4x-UltraSharp),** so it is only the baseline. The two Nomos models are CC-BY-4.0: commercial use is allowed and credit is required. Scenaria gives it in `apps/scenaria/README.md` and in the list that Slice 8 prints with a game. [Real-ESRGAN x4plus](https://github.com/xinntao/Real-ESRGAN/blob/master/LICENSE) joins only if the license of its weights is confirmed. Its code is BSD, and its author has not answered about the weights.
- The license texts are checked again before Slice 9, because they can change.

## Not proven yet

| What | Where it is settled | If it fails |
| --- | --- | --- |
| The allowed models are as good as the trial's | Slice 1 | See [Slice 1](#slice-1-test-the-models-that-may-be-used) |
| A guide holds the grid, and the frame comes out thin or can be made thinner | Slice 1 | A thicker frame with smaller symbols, and the warning |
| Three tries for a step take a time that one can wait for on a 12 GB card | Slice 1 | The lighter files of each model, or fewer tries |
| A shadow made by code looks right | Slice 2 | A second round, then a painted shadow for each piece |
| Painting a margin continues the room without a seam | Slice 1 | A darkened, soft continuation of the room's edge, made by code |
| An enlarger that may be used is good enough. None was tried on slot art, and faces need care | Slice 1 | A plain enlargement, for a face alone or for everything |
| About ten to fourteen picks for a game are not too many | Slice 24 | Fewer steps that ask, such as only those with a large change |

## What can start together

- **At once:** Slices 2 and 6, which share no file, and Slice 1 when the graphics card is free.
- **After the format plan's Slice 2:** Slice 8. **After its Slice 4 as well:** Slice 3, then 4, with Slice 5 beside them. Slices 3 and 5 share `libs/scenaria/revisions/index.ts`, and the later one rebases.
- **After the shared interface's Slices 3 and 4:** Slice 7. All screens wait for those two as well, and Slice 11 also for its Slice 5. They own `apps/scenaria/studio`, and new tests here are new files.
- **After Slice 1:** Slice 9. **Then** Slices 10, 11, 12 and 13, in this order, are the main line.
- **After Slice 13:** Slice 14, and then Slices 15 to 22. Their tools and picture steps are separate files, so two or three can run side by side. Each adds one entry to the scene page and one to the worker's list of steps, and the later one rebases.
- **Last:** Slice 23, then 24.

Every slice merges on green (Decision 14). The plan format would propose `after testing` for a slice with a risk, and the owner's words win. Each visible slice ends with a report, a preview and steps to try.

## Slices

New tests use made-up scenes, above all the format plan's `whole-game.json`. No private trial record or picture enters the repository.

### Slice 1: Test the models that may be used

- **Status:** proposed
- **Merge:** on green
- **Gates:** the graphics card is free
- **Touches:** `apps/scenaria/tools/trial-whole-game.ts`, `docs/plans/scenaria-whole-game.md`

**Outcome** The owner sees on one page whether models with a fitting license can make a whole game, and one set is proposed. **Changes for members** None. The app never imports the tool.

- Three new made-up games: a dark, realistic one with a window for each cell, a cartoon with a large grid, and one in between. Three tries for each step, with the same words and guides for each set. The trial's models run the same steps as the baseline.
- **Steps:** a concept on a grid guide, each piece found by its words and cut out, thinner bars on that concept's own frame, the background emptied behind one piece, the margin around it, the symbols out of the frame, a sheet of six symbols at about 300 pixels, a logo, one piece repainted in the bonus light, an upright background, and enlarging the pieces.
- **Measures:** change outside the mask before it is put back, the grid's distance from the guide in pixels, the open share of each window, usable tries of three, seconds, and peak memory. What counts as usable is written down before the first run.
- **Pass marks for a set,** for all three games: at least one usable try of three in each step, and over all steps no more than one usable try in ten fewer than the baseline. Every window edge within 8 pixels of the guide at 1152 wide, and windows open to at least 80% of the width and 75% of the height, by the concept or after the edit. Pieces put back over their background differ from the concept by at most 3.1 of 255 on average. Each of the six symbols right in at least one try. The logo spelled right in at least one. No run out of memory.
- Set 2 is downloaded only for the jobs that set 1 fails. The result may mix both.
- It ends with a contact sheet under neutral names for the owner, a table in this plan, and one proposed set. This follows [the rule for changing generation defaults](../../apps/scenaria/AGENTS.md#changing-generation-defaults).
- **If a step has no model that passes,** Slices 9 to 13 and what needs them wait. Slices 2 to 8 are useful anyway. The owner then chooses between a later round with newer models and today's models for games that are not sold. A paid license is not proposed.

**Verify** The tool runs with a stand-in for the image host. A run that stops half way goes on without repeating a finished try. A missing model file is named and nothing is downloaded by the tool. The measures give known answers on made-up pictures: one with no change, one moved by 8 pixels, one with a change only inside the mask.

### Slice 2: Compare ways to make a shadow

- **Status:** proposed
- **Merge:** on green
- **Touches:** `apps/scenaria/tools/trial-shadows.ts`, `docs/plans/scenaria-whole-game.md`

**Outcome** The owner picks the shadow that looks right before any slider is built (Decision 6). **Changes for members** None.

- **If the owner has said yes to the page with the two parts, this slice writes that and the good values into this plan, and is done.** No tool is built.
- Otherwise: the same standing pieces of three made-up games, side by side, each with every kind of shadow at good values set by hand. A computed oval with a line of contact, the outline laid on the ground, the outline on a wall, a shadow painted by a model if one exists already, the two parts together, and none.
- The answer and its values go into this plan. On a no, one more round follows with what the owner missed. The pictures stay outside the repository.

**Verify** For the tool, tests on made-up outlines: a piece with two feet, one that floats, one that touches the bottom edge, one with a hole, and a very wide one. The same values give the same bytes twice.

### Slice 3: Edit both layouts and looks

- **Status:** proposed
- **Merge:** on green
- **Depends on:** shared-scene-format/2, shared-scene-format/4
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `apps/scenaria/api/http.ts`, `apps/scenaria/api/revisions.ts`, `apps/scenaria/api/server.ts`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/whole-game-layouts.test.ts`

**Outcome** The server can place pieces in each layout, and add, change and remove an upright layout and a look. **Changes for members** None. The new edits are refused until `wholeGame` is on.

- The `wholeGame` setting, and the refusal while it is off. The local app accepts it. The packaged and hosted app refuses to start with it.
- An optional layout on moving, resizing, showing and opacity. Without it, an edit is stored and undone byte for byte as today.
- An edit that sets or removes the upright layout with its pictures, and one that sets or removes a look with its pictures, tints and symbols.
- Undo, redo, locks, edits made at the same time in two tabs, and restore. A move in one layout never conflicts with a move in the other. The format plan's refusal to restore a difference in these parts ends here.

**Verify** Each edit is applied, undone, redone, rebased over another and restored, on a scene with and without the part. Removing the upright layout and undoing it brings back every place and picture. A locked piece refuses in both layouts. An uneven scale of the reels in upright is stored and warned about. A look that names an unknown picture is refused. With the setting off, each new edit is refused and the scene stays as it was. An old receipt without a layout still passes recovery.

### Slice 4: Edit symbols, windows, overlay and shadows

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 3
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/scene/**`, `libs/scenaria/revisions/**`, `libs/scenaria/refinements/**`, `apps/scenaria/tests/whole-game-sets.test.ts`

**Outcome** The server can change every other new part, and a piece can get a new picture together with everything made for it. **Changes for members** None, as in Slice 3.

- Edits for the list of symbols with the grid at rest and the sizes, for windows with their overlay, and for one shadow of a piece or of all symbols.
- **The edit that changes a set together** ([Edits](#edits)). It lifts the refusals of [the format plan's Slice 4](shared-scene-format.md#slice-4-scenaria-keeps-the-new-parts) for a new picture. Today's single edits keep them.
- Restore of all these parts. A picture's `animation` entry stays, and shows that it no longer matches.
- Splitting again stays refused for such scenes.

**Verify** A new picture for a host with a shadow, an upright picture and a bonus picture changes all of them in one step, and one undo brings all back. A set that leaves one out is refused with the name of what is missing. Symbols: a removed id that the grid still shows, an id with a dot, twelve symbols on a 6 by 5 grid. Windows: a change with the overlay and one without. Two tabs that change a shadow and its piece at the same time get a conflict, and nothing is lost. Backup and recovery pass on a history with every new edit.

### Slice 5: Keep the plan, the tries and the pick

- **Status:** proposed
- **Merge:** on green
- **Depends on:** shared-scene-format/4
- **Risk:** data, shared protocol
- **Touches:** `libs/scenaria/contracts/**`, `libs/scenaria/jobs/**`, `libs/scenaria/tries/**`, `libs/scenaria/concepts/**`, `libs/scenaria/revisions/index.ts`, `apps/scenaria/worker/tries.ts`, `apps/scenaria/worker/creative.ts`, `apps/scenaria/hosted/**`, `apps/scenaria/api/tries.ts`, `apps/scenaria/tests/tries.test.ts`

**Outcome** A step with three tries can run, stop, go on, be picked and be backed up. **Changes for members** None. No screen starts such a job yet.

- The game plan (what [Plan the game](#from-words-to-a-scene) holds), the job for a step, its result with tries and measures, the pick, the chat actions, and the record that starts a scene from pieces. All shapes at once ([New records](#new-records-and-rollback)). There is no new table.
- A worker step that makes three pictures by a given workflow, saves each, and measures it. Real workflows come with Slice 9.
- Picking, three more, and the list of tries of a step. A pick checks that its step still belongs to the current concept.
- The new routes are not connected yet. Slice 11 connects them, behind `wholeGame`.
- Backup and recovery check that each try's picture exists in its own project.
- `apps/scenaria/hosted/README.md` adds these records to the list of what must be updated first.

**Verify** With a stand-in for the image host: the worker stops after one try and after two, and the user resumes, which makes only the missing ones. It is never resumed by itself. Cancel after two tries keeps both. The same pick sent twice is one pick. A pick of a try from another project, of an older concept, and of a job that failed is refused. Two groups of three show as one step. A project with all of this goes through backup and restore, also when a try's picture is missing, which is named. Today's jobs are stored as before.

### Slice 6: Draw the guide, windows and overlay by code

- **Status:** proposed
- **Merge:** on green
- **Touches:** `libs/scenaria/reel-art/**`, `apps/scenaria/tests/reel-art.test.ts`

**Outcome** One small library draws everything about the reels that needs no model, and measures them. **Changes for members** None yet.

- The line guide for a concept from the grid and the kind of windows. The mask and the overlay from the same settings, so they agree to the pixel. A soft shadow for a symbol.
- Windows measured from a frame, with even rows and columns, and starting values when a measurement makes no sense.
- The open share of each window from any mask, with its size on a 390 pixel wide phone and the warning.
- The smallest size for a game's symbols ([Sizes](#sizes)).
- It is pure code that runs in the browser and on the server.

**Verify** Grids of 3 by 3, 5 by 3 and 6 by 5, with one window and one for each cell. No space, a space so large that a window would vanish, corners larger than half a window, a frame with one bar as dark as its openings, an opening whose width does not divide by the columns, and a mask painted by hand with an uneven edge. `checkReels` accepts every mask. The sizes match the table in this plan.

### Slice 7: Make the editor ready for the new parts

- **Status:** proposed
- **Merge:** on green
- **Depends on:** shared-scene-format/3, shared-scene-format/4, scenaria-shared-ui/3, scenaria-shared-ui/4
- **Touches:** `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/tests/browser/whole-game-editor.spec.ts`

**Outcome** Today's editor opens a whole game without hiding, breaking or offering anything wrong. The format plan left these fixes to this one. **Changes for members** None on today's scenes.

- The spin preview passes the scene's symbols to `reelLength`, in `Canvas.tsx` and in the comparison of splits in `splits.tsx`.
- `Canvas.tsx` keeps every layout in the scene that it draws during a drag. Today it keeps only the landscape one, which would turn smooth drawing off while dragging.
- **A redesign is not offered for a piece that is protected.** The prompt field in Chat, drawing a new shape, the comparison, and the list of pictures in the Inspector ask the format's shared check, and say why in one sentence.
- A scene with a mask is not always a three-layer scene. Every place that takes it for one asks for the split itself: Split again, marking an edge, Fit grid.
- Undo and redo show the new parts right away.

**Verify** On the whole game: a drag keeps the drawing smooth, a spin shows all listed symbols, a click beside a small symbol selects the reels, and none of the protected pieces offers a redesign, while a plain prop does. On today's scenes, every existing browser test passes unchanged.

### Slice 8: Copy a scene into a game's folder

- **Status:** proposed
- **Merge:** on green
- **Depends on:** shared-scene-format/2
- **Touches:** `apps/scenaria/tools/export-scene.ts`, `libs/scenaria/scene/export.ts`, `apps/scenaria/tests/export-scene.test.ts`, `apps/scenaria/README.md`

**Outcome** One command writes a scene and its pictures in the form that Mechanaria reads. Scenaria has no way out today. **Changes for members** None. It is a command on the owner's machine.

- `scene/scene.json`, one file for each picture that the scene uses, and their entries in the game's `assets/manifest.json`. Sounds and other entries stay. Pictures of an earlier copy that nothing uses are listed, and removed only when asked.
- **A list of where each picture came from:** its model and workflow, and whether the license allows commercial use. It is printed, and it is not part of the game.
- It reads the database and the artwork folder and changes neither. It takes the latest version or a named one.

**Verify** Copying the whole game twice gives the same bytes. Mechanaria's scene reader and its manifest check accept the result, in a test that uses only the files. A missing or damaged picture stops the copy before the folder changes. A folder without a manifest, a path outside the game's folder, a scene without new parts, a manifest with sounds, and an entry with the same name from elsewhere each have a test.

### Slice 9: Add the chosen models to the app

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 1, Slice 5
- **Gates:** the owner accepts Slice 1's models
- **Touches:** `libs/scenaria/provider/**`, `libs/scenaria/splits/models.ts`, `apps/scenaria/worker/**`, `apps/scenaria/README.md`, `apps/scenaria/tests/provider/**`

**Outcome** The worker can run each step of Slice 1 with the accepted models. **Changes for members** None. Existing jobs keep the workflow that they were made with.

- One fixed workflow for each step, with its files, settings, size and time limit. They need the local permission that today's splits use.
- What is missing is named. The app never downloads a model.
- The enlarger halves its result on the image host, because four times the size is more than a stored picture may have. Its credit goes into the app's README.
- One table says which models allow commercial use, for the copy's list and for [What this game still needs](#what-this-game-still-needs).

**Verify** Each workflow against the stand-in host: a missing file, a wrong size, an empty picture, a host that goes away in the middle. The hosted worker refuses each of them. A retry of an old job uses its old workflow. One real run of each on the local host, with the seconds in the pull request.

### Slice 10: Pick a try

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 5, Slice 7
- **Gates:** the owner approves mockup revision 2, screen 2
- **Touches:** `apps/scenaria/studio/tries/**`, `apps/scenaria/studio/live/**`, `libs/scenaria/ui/**`, `apps/scenaria/tests/browser/tries.spec.ts`

**Outcome** The user sees the picture before and three tries, and picks one with a click or a key. **Changes for members** None until Slice 11 starts the first job.

- Before and three tries, each with what was measured. The same zoom and place for all four. Keys 1 to 3.
- **Use try**, **Three more tries**, and **Keep it as it is**. A card in Chat for each step that waits for a pick, and earlier tries in its history.
- States: one try ready and two running, a failed try, an interrupted job with **Go on**, a try that hardly changed anything.

**Verify** With made-up jobs: a pick with the keyboard, by touch and on a 390 pixel wide screen; a pick while another tab picks another; leaving and coming back days later; six tries of one step; no try at all; a signed-out user. A screen reader hears which try is chosen and what was measured.

### Slice 11: Plan the game and paint its concept

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 4, Slice 6, Slice 9, Slice 10, shared-scene-format/3, scenaria-shared-ui/5
- **Gates:** the owner approves mockup revision 2, screen 1; every reader in the format plan's list "Before anything writes a new part" runs a release with Slices 3 to 5 here, for which the hosted worker needs the owner's word
- **Risk:** data
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/plan/**`, `apps/scenaria/api/**`, `apps/scenaria/worker/concepts.ts`, `libs/scenaria/concepts/**`, `apps/scenaria/tests/plan-game.test.ts`, `apps/scenaria/tests/browser/plan-game.spec.ts`

**Outcome** A new game starts from its grid and symbols, and its concept fits them. **Changes for members** In the local app, **Plan a game** stands beside today's prompt. Today's way stays.

- The form with everything in [the first step](#from-words-to-a-scene). The unsent form is kept in this browser. Grid and symbols cannot change after the concept is chosen without a new concept.
- The guide with the math's grid, and the words for the concept: a thin frame, pieces that stand clear, limbs clear of the body, a symbol from the list in each window, no text (Decisions 3, 5 and 9).
- Three concepts with the grid's distance and the open share. A warning never stops a pick.
- After the pick, the user checks where each piece is. The areas are found by the piece's own words and can be dragged. An area that cuts a piece off is pointed out.
- It turns `wholeGame` on in the local app, and records the release that a rollback must not pass.

**Verify** Grids from 3 by 3 to 6 by 5. A symbol list with one id twice, an id that the math would refuse, none, and twenty. No side piece. A title in another script. A concept without a frame, with black bands, with pieces that touch, and with a head outside its area. The form after a reload and in a second tab. The hosted app shows no **Plan a game**. Backup and recovery run on a project with such a plan.

### Slice 12: Cut the pieces and empty what is behind them

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 11
- **Risk:** data
- **Touches:** `apps/scenaria/worker/pieces/**`, `libs/scenaria/pieces/**`, `apps/scenaria/api/pieces.ts`, `apps/scenaria/tests/pieces.test.ts`

**Outcome** One concept becomes separate pieces and a background with nothing missing, and the user picks where a model painted. **Changes for members** After the concept, Chat shows each step, and each is picked as in Slice 10.

- Each piece cut out whole. Cutouts have no tries. A cut that is flat along the edge of its area is reported.
- **Thinner bars,** offered when the windows are below the limit: an edit of the concept's own frame, before it is cut. A try that moved or zoomed the frame is pointed out. With the picked bars in it, the picture counts as the concept from then on.
- For each piece, one edit on a close-up with room around it, which names the piece and says to add nothing. For the frame, the area behind it, and the symbols out of its windows.
- Code puts a try into the concept only under the piece's outline and its shadow, with a soft border. What the concept shows around it stays.
- The landscape background's margin, and the concept's own black bands. The margin starts from the emptied background, so it waits for those picks.
- Each step on its own, in the order of the queue. A new pick makes stale only what was made from it, and says so.

**Verify** Pieces put back over the background differ from the concept by at most 3.1 of 255 on average. A piece that touches the edge of the picture, two pieces near each other, a frame with one window and with fifteen, no side piece, a piece that nothing was found for. A pick changed after the margin was made. An interruption in each step. A seam test along the margin and along each patch.

### Slice 13: Open the scene made of pieces

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 3, Slice 4, Slice 7, Slice 12
- **Gates:** the format plan's list "Before anything writes a new part" is checked again
- **Risk:** data
- **Touches:** `apps/scenaria/worker/pieces/**`, `libs/scenaria/pieces/**`, `libs/scenaria/scene/**`, `libs/scenaria/concepts/**`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/pieces-scene.test.ts`

**Outcome** The picked pieces open as one editable scene at twice the size, and it looks like the concept. **Changes for members** A new game opens with a background, frame, host and side piece that move on their own. It is the first scene that stores new parts.

- The enlarged picture without symbols, the pieces taken from it under their own outlines, and the enlarged background with its margin. The safe area is the concept, and the rest is margin.
- The windows, measured once from the picked frame, and their overlay. Today's three shapes stand in the grid until Slice 15.
- The first version is saved in one step, with the new start record. Today's rules for a first scene, such as the three stand-in symbols, stay for today's builds.
- Existing scenes keep their build, and **Split again** is not offered for the new ones.
- A worker that stops here goes on without a second version.

**Verify** At rest, the scene without symbols differs from the enlarged concept without symbols by at most 3.1 of 255. Moving each piece away shows no copy of it. A click finds each piece. Undo, a named version, restore, backup and recovery work. A second build of the same project is refused. Without the enlarger the build says so and stops, and keeps all picks. A concept whose frame covers its whole width opens.

### Slice 14: Show the whole scene

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 13
- **Gates:** the owner approves mockup revision 2, screen 3
- **Touches:** `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/live/**`, `libs/scenaria/scene/needs.ts`, `apps/scenaria/tests/browser/whole-scene.spec.ts`

**Outcome** The scene page shows layouts, looks and every kind of piece, and says what is missing. **Changes for members** Switches for landscape and upright, and for normal and bonus, once a scene has them. A list, **What this game still needs**.

- Overlay, own shadows and symbols in the Layers list. Edits go to the layout that shows.
- **[What this game still needs](#what-this-game-still-needs),** fed by the scene and `sceneWarnings`. Each line leads to the step that fills it, once that step exists.
- How much of the scene shows on a phone, a tablet and a wide screen, as an outline over the margin.

**Verify** A move in upright leaves landscape alone, also with undo after a switch. A drag that is under way while the layout switches is dropped. A scene of today shows no switch and no list. The list on an empty, a half-finished and a finished game, and on one with a picture from a non-commercial model. A 390 pixel wide screen, and the keyboard.

### Slice 15: Paint the symbols

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 14
- **Gates:** the owner approves mockup revision 2, screen 6
- **Risk:** data
- **Touches:** `apps/scenaria/studio/symbols/**`, `apps/scenaria/worker/symbols/**`, `libs/scenaria/symbols/**`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/symbols.test.ts`, `apps/scenaria/tests/browser/symbols.spec.ts`

**Outcome** Every symbol of the math has its own large picture in the game's style (Decision 11). **Changes for members** A symbol sheet with three tries for each symbol. The user picks for each symbol, not for each sheet.

- The first sheet is laid out by code from the symbols that the concept painted, so the style is its own. The model swaps them for the kinds on the list. A picked sheet is the start of the next one. Asking for another kind paints it fresh, and asking for the same kind changes little.
- Six or four to a sheet, by the game's smallest size. The page shows the painted size and the size on the largest screen.
- **Again for these** makes a sheet with only the wrong ones. A kind that resists in a full sheet can come out right alone.
- Each symbol is cut to its own edge with no color of the board. Its shadow is a layer of its own, made by code.
- All picks go into the scene as one edit.

**Verify** Eight, ten and twenty symbols. A sheet where one is missing, two touch, or one is cut by the edge. White on white and a symbol with a hole. An id with a dot. A symbol that is smaller than the minimum shows a warning. A pick changed after a bonus picture was made changes the set or says what becomes stale. Undo brings back the old set.

### Slice 16: Adjust windows and overlay

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 14
- **Gates:** the owner approves mockup revision 2, screen 5
- **Risk:** data
- **Touches:** `apps/scenaria/studio/reels/**`, `apps/scenaria/api/reels.ts`, `apps/scenaria/tests/browser/reel-windows.spec.ts`

**Outcome** Windows, soft edges and symbol size change live, with no model (Decisions 8 and 9). **Changes for members** A panel for the reels with sliders, the reading of how open the windows are, and **Fix by painting**.

- One opening or one for each cell, space, corners, and the overlay's darkness, softness and reach. The size of all symbols and of one, and the strength of their shadow.
- Moving and sizing the windows by hand, all together or one row or column. The reading and the warning, with the size on a phone.
- A slider draws in the browser. On release the server makes the final mask and overlay with Slice 6's code and saves one edit.
- Painting on a mask by hand. A slider that would replace painted work asks first.

**Verify** A quick back and forth on a slider ends as one edit and one undo. A window larger than the frame's hole is pointed out, not refused. The live picture and the saved one are at most 2 of 255 apart. Offline, a failed save and a locked reel set. The upright layout and the bonus look follow at once.

### Slice 17: Make the logo

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 14
- **Risk:** data
- **Touches:** `apps/scenaria/worker/logo/**`, `apps/scenaria/studio/live/**`, `apps/scenaria/tests/logo.test.ts`

**Outcome** The title stands in the scene as its own piece (Decision 5). **Changes for members** **Make the logo** in the list of what is missing. It uses the pick screen of Slice 10.

- The logo is painted into a close-up of the scene, so its light fits. It is lifted by the difference from the same close-up without it, and cleaned of specks.
- The user checks the spelling. Scenaria shows the title in large letters beside the tries and does not claim to read it.
- The logo becomes a prop without a glow. Its place can differ in upright.
- A new logo replaces the old one as a set.

**Verify** A title of one word, of four, with an accent and with a digit. A logo that touches the frame, one that leaves its close-up, and one with a part that was almost the background's color. Cutting it leaves nothing on the background.

### Slice 18: Set the shadows

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 2, Slice 14
- **Gates:** the owner has picked a shadow in Slice 2; the owner approves mockup revision 2, screen 4
- **Risk:** data
- **Touches:** `libs/scenaria/shadows/**`, `apps/scenaria/api/shadows.ts`, `apps/scenaria/studio/shadows/**`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/shadows.test.ts`, `apps/scenaria/tests/browser/shadows.spec.ts`

**Outcome** The user sets each shadow with sliders and sees it move (Decision 6). **Changes for members** A Shadow panel for each standing piece, with the settings of the way that the owner picked, **Use on every piece**, **Reset**, and **Same in Upright**.

- One piece of code for the live picture and the final one, and the settings in the artwork's record ([Shadows](#shadows)). The panel reads them back.
- The server makes a picture without the queue for the first time. One request at a time for each project, with a limit on size and time. If saving fails, no picture is left behind.
- The server makes the shadow again when a piece gets a new picture.
- A frame's shadow, and a shadow that falls over another piece, in their right place in the order.

**Verify** While a slider moves, a new picture shows within 50 milliseconds on the owner's machine. The live and final pictures are at most 3 of 255 apart. A shadow larger than its piece, one that leaves the scene, none, a wall behind a floating piece, a piece that was moved, scaled and turned. **Use on every piece** is one undo. Two tabs on the same shadow. A request for another account's piece, and one with values out of range.

### Slice 19: Make the upright layout

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 14
- **Gates:** the owner approves mockup revision 2, screen 7
- **Risk:** data
- **Touches:** `apps/scenaria/worker/upright/**`, `apps/scenaria/studio/upright/**`, `libs/scenaria/scene/upright.ts`, `docs/scenaria/design/README.md`, `apps/scenaria/tests/upright.test.ts`, `apps/scenaria/tests/browser/upright.spec.ts`

**Outcome** The same scene plays on a phone held upright (Decision 4). **Changes for members** **Make upright** gives a first arrangement and three backgrounds to pick from. The user then moves and scales the pieces.

- A tall background from the emptied one, with its margin past the safe area on all sides, enlarged to twice the size.
- A first arrangement by rule: the reels as wide as the safe area allows, the logo above, the host and side piece where there is room, and nothing cut by the safe area. No piece is repainted.
- The reels always scale evenly. The phone's reading of the open windows uses this layout.
- Shadows that need another shape in upright are made again from their settings.

**Verify** Grids of 3 by 3, 5 by 3 and 6 by 5. A very wide host, no side piece, no logo yet. Screens of 390 × 844, 412 × 915, 768 × 1024 and 430 × 932 show no bars, and all of the safe area. The landscape layout stays byte for byte. A new landscape picture for the host shows in upright as well. The symbols on a 390 pixel wide screen are in the report.

### Slice 20: Make the bonus look

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 15, Slice 19
- **Gates:** the owner approves mockup revision 2, screen 8
- **Risk:** data
- **Touches:** `apps/scenaria/worker/bonus/**`, `apps/scenaria/studio/bonus/**`, `libs/scenaria/scene/looks.ts`, `apps/scenaria/tests/bonus.test.ts`, `apps/scenaria/tests/browser/bonus.spec.ts`

**Outcome** The game has a second mood, with every piece in its place (Decision 10). **Changes for members** For the background, new tries in the bonus mood. For each piece and for the symbols: same picture, a tint, or another picture.

- An edit of the emptied background, in landscape and in upright.
- A tint in one flat color, first proposed by comparing the two backgrounds. For a dark, realistic game that is the start, and for a bright cartoon a repaint is.
- A repaint of one piece at a time, always cut with the piece's original outline, so nothing moves.
- `sceneWarnings` says where an upright bonus picture is missing.

**Verify** A look with only a background, only tints, and all repainted. A repaint that changes the outline is cut to the old one. A tint on a symbol that also has its own picture is not offered. Switching looks while a try runs. Removing the look removes it from the scene and keeps the pictures in history. Both layouts in both looks are in the report.

### Slice 21: Fix the cutout of one piece

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 14
- **Gates:** the owner approves mockup revision 2, screen 9
- **Risk:** data
- **Touches:** `apps/scenaria/studio/cutout/**`, `apps/scenaria/worker/pieces/**`, `libs/scenaria/pieces/**`, `apps/scenaria/tests/browser/piece-cutout.spec.ts`

**Outcome** The user paints what belongs to a piece, and the hole behind it follows (Decision 7). **Changes for members** **Fix the cutout** for each piece, with Keep and Remove.

- Today's brush, on the concept, for one piece. The piece is cut again from the enlarged concept.
- The background follows by code: under new parts of the piece it takes the emptied try that was picked, and under removed parts the concept's own pixels. If the try still shows the part, Scenaria offers three new tries for that place only.
- Everything made from the outline changes in the same edit: the shadow, the bonus cut, the upright picture if it has its own.

**Verify** Add a cap that was cut off flat, remove a piece of wall, add and remove in one go, and paint up to the picture's edge and over a neighbor. An empty result is refused. A locked piece. One undo brings back the piece, the background and the shadow. A piece that was moved is marked in its first place.

### Slice 22: Make the win pieces

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 8, Slice 15
- **Risk:** data
- **Touches:** `apps/scenaria/worker/win-pieces/**`, `libs/scenaria/pieces/**`, `apps/scenaria/studio/live/**`, `libs/scenaria/scene/export.ts`, `libs/scenaria/scene/needs.ts`, `apps/scenaria/tests/win-pieces.test.ts`

**Outcome** The game has a win marker, a coin and a big-win piece in its own style. This is the picture half of point 7. **Changes for members** Three more lines in the list of what is missing. They use the pick screen of Slice 10.

- Coin and big-win piece by a swap on the approved symbol sheet. The big-win piece has an empty field for later words. The marker has the shape of a window, with an open middle, and code cuts it.
- The format has no place for them in a scene, so they are the project's artwork, and Slice 8's copy puts them into the game's folder under fixed names.
- Showing them, and lettering and digits, are [later](#later) work.

**Verify** A marker for a square, a wide and a rounded window covers no part of a symbol. The coin at 24 pixels is still a coin. A copy without them, with one, and with all three. Backup and recovery of a project that has them.

### Slice 23: Start new games this way

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 15, Slice 16, Slice 17, Slice 18, Slice 19, Slice 21
- **Gates:** the owner has looked at the comparison and says yes
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/concept/**`, `docs/scenaria/design/README.md`, `docs/plans/scenaria-whole-game.md`, `apps/scenaria/tests/**`

**Outcome** In the local app, a new game starts with **Plan a game**. The present way is one step further away. **Changes for members** The first page changes its order. Existing projects do not change.

- A comparison before the change, as [the rule for generation defaults](../../apps/scenaria/AGENTS.md#changing-generation-defaults) asks: today's default, Combined, and the new way on the same three concepts with the same points to judge. Inputs, handwork, results and time go into this plan.
- The design brief's D15 with the new default and why.
- The tours that start a new project.

**Verify** The hosted app is as before. A project that was begun the old way can be finished. A missing model leads to a clear message and to the present way. All tours run.

### Slice 24: One new game, from nothing to a round

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 20, Slice 22, Slice 23, shared-scene-format/7
- **Gates:** the shared game file exists; Mechanaria can open a game other than Pocket Lines
- **Touches:** `libs/mechanaria/games/**`, `docs/plans/scenaria-whole-game.md`

**Outcome** A new made-up game goes through every step in the product, and a round of it is played in both layouts. The owner judges it against the list of 11 points. **Changes for members** Mechanaria has a second game.

- A new game with its own math, whose grid and symbols come first. Everything is made with Scenaria's screens. Any step by hand is a finding.
- The copy into the game's folder, both layouts, the bonus look, and a win.
- A report with each of the 11 points as met or not, the number of picks, the time, the tries that were used, and the list of models. Point 9 is reported as Animatica's.
- Faults become slices or bugs, and are not fixed here.

**Verify** A full round in landscape and upright, on a computer and on a real phone. No symbol shows outside its window at ten moments of a spin. Every picture comes from a model that may be used. The scene beside its concept is in the report.

## Later

None of these is authorized here.

- **Making pictures in the hosted app.** Slice 1 may remove the license question. It still needs the models on the computer that serves the hosted app, its own permission in the hosted settings, a limit for each account and the owner's word.
- **Moving the hosted app's present picture making off FLUX.1 dev.** The same table of models applies. It changes a default, so it needs its own comparison.
- **The shared game file.** It replaces the typed grid and symbol names (Decision 13). It has its own plan.
- **Showing the win pieces, and a Mechanaria client for any game.** Later Mechanaria plans, as the [format plan](shared-scene-format.md#later) says.
- **Lettering and digits,** which are point 7's other half (Decision 5). **States of a symbol,** buttons and popups in the game's style.
- **Changing a finished piece by words** when it has an upright picture, a bonus picture or its own shadow. Slice 4's edit can store it. Until then such a piece can be cut again (Slice 21) but not redesigned.
- **A download in the browser,** once someone other than the owner needs one.

## Considered and set aside

- **Letting Scenaria pick the best try.** The measures say what changed, not what looks good.
- **A job that waits for the user's pick.** It would hold the queue, and a restart would have to bring back a question.
- **A new table for tries.** Results of jobs can hold them, and there is no maintenance window.
- **A concept that already has the margin.** The pieces may move into it, and the engine may cut it. The trials proved the present size.
- **A model for shadows.** It cannot be adjusted with a slider. It stays the way out if code does not look right.
- **Making shadows in the worker.** It would wait behind long jobs.
- **Models that were left out:** FLUX 3 Image Klein (a revenue limit, and hosted use is unclear), FLUX.2 klein 9B, FLUX.2 dev, Qwen-Image-2.1 and RMBG 2.0 (non-commercial).

## Risks

- **The allowed models may be weaker.** Everything from Slice 9 on rests on Slice 1. The slices before it do not.
- **One in three tries is unusable,** by the trial's count. Three tries can all fail. **Three more tries** and the words that name one piece are the answer, and Slice 24 counts how often it is needed.
- **Something old reads a new record.** Then backups of the whole server stop. All shapes come first, a setting holds them back, and one gate checks every reader.
- **A changed piece leaves stale pictures behind.** The set edit names each one. Slices 15 and 18 to 21 test it.
- **Many large pictures.** A finished game may have more than forty, and tries stay in history. Slice 13 reports the size of a project and of its backup. Cleaning up is not planned, because deleting needs the owner's word.
