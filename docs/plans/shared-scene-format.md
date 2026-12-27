# The shared scene format for a whole game

**Status:** active
**Area:** Shared
**Affects:** Animatica, Mechanaria, Scenaria

Proposed on Dec 27, 2026, after a trial on three made-up games and a trial of one game in Mechanaria's engine. Merging this plan authorizes Slices 1 to 4. They rest on technical choices that the owner left to us, no open question touches them, and nothing stores a scene in the new form before all four have shipped. Slices 5 to 8 are proposed. Slices 1 to 4 change code that Scenaria ships, so [merging each of them deploys www.scenaria.app](../../apps/scenaria/AGENTS.md#deployment). No slice authorizes a server setting, a database migration, a change to a stored scene, or paid inference.

[Planning index](../plans.md) · [Decisions](#decisions) · [Decided for the owner](#decided-for-the-owner-can-be-changed) · [Design](#design) · [Compatibility and rollback](#compatibility-and-rollback) · [What the engine trial lacked](#what-the-engine-trial-lacked-and-who-owns-it) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Later](#later) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** One scene holds everything that a finished slot game shows: two layouts, separate pieces with their own shadows, a picture for every symbol, reel windows with an overlay, a second look for the bonus, and its animations. Scenaria makes it, Animatica makes it move and Mechanaria plays it. The format changes once for all of it.

## Why

A scene in the shared format (`@slotbench/scene`, in `libs/shared/scene`) holds one landscape layout and one set of pictures. Its symbols are three shapes that code draws. A real game needs more, and three products wait for it.

The first trial made pictures for three made-up games from one concept picture each. Each game needed an upright version with its background repainted tall, symbols painted large and drawn small, and a second mood of the same place for the bonus. One needed a dark soft edge over each cell. And today a shadow must have the size and place of its prop's picture, so it cannot fall far to one side or lie across the frame.

A second trial put one of those games into Mechanaria's engine by hand, in landscape and upright. It played, and [the list of what it lacked](#what-the-engine-trial-lacked-and-who-owns-it) is below. It also confirmed what works today and needs no change: a mask with several separate windows, and separate props with their own shadows.

Animatica's [foundation plan](animatica-foundation.md) already planned two changes to the format, one for animations and one for symbols. Doing those first and the rest later would change the format, and set a new limit for rollbacks, again and again.

## Decisions

The owner made these. Slices cite them by number.

1. "A scene has one tree and several layouts, one for each screen shape. References hold across layouts. Depth order is shared by all layouts of a scene" (Dec 25, 2026, [Mechanaria engine](mechanaria-engine.md#decisions) Decision 28).
2. The direction of this plan is approved: one format change that covers a whole game (Dec 27, 2026).
3. Dark cell shadows above the symbols belong in a game whose reels are nine separate windows: *"a success and looks great!"* (Dec 26 to 27, 2026).
4. The shadows made so far are *"pretty mid"* (Dec 26 to 27, 2026). So how a shadow is made is still open.
5. What makes a finished game is a list of 11 points (Dec 27, 2026). These concern the format: separate pieces; two layouts in one scene with nothing cropped; one picture for every symbol that the math names; each standing piece and each symbol with its own shadow; a reel mask with one or several windows, and an overlay where the frame calls for it; a bonus look; clips that are made once; and a round that plays in both layouts.
6. The order of planning: this format first, then Scenaria's plan for a whole game from one concept, then the shared game file, then Animatica resumes (Dec 27, 2026).
7. Each game gets one small shared file, created first, with its id, title and math, that every product opens (Dec 27, 2026). It has its own later plan. Nothing here defines it.
8. Scenaria's shared interface Slices 2 to 6 may go ahead. The Animatica slices that touch the format stay held (Dec 27, 2026).
9. *"Everything is approved to be merged on green. If a question pops up, have you or it come up with the best answer, do not wait for me."* (Dec 26 to 27, 2026).

## Decided for the owner, can be changed

Under Decision 9 these were chosen without asking. Each can still be changed. After the first scene with new parts is stored, changing one costs more.

- **Every new part is optional,** and nothing writes one until every reader has it.
- **A shadow in the format is a finished picture.** Its angle, blur and strength are Scenaria's own record. An unproven method (Decision 4) then cannot change the format.
- **The bonus is a second look of the same scene,** not a second scene.
- **A tint is one flat color.** Anything richer is another picture.
- **In the upright layout, the right shape wins over the right mood.** When a bonus look has no upright picture of its own, the normal upright one shows, with a warning ([Which picture shows](#which-picture-shows)).
- **Symbol ids are the math's own,** including ids with a dot.
- **Pictures are drawn smoothly in scenes with the new parts,** so that large symbols do not look jagged when they are drawn small.
- **On a screen of another shape, the background fills the window** instead of leaving black bars, for a scene with an upright layout. A scene with one layout keeps today's look.
- **A spinning reel shows all symbols in a fixed order** that never depends on the result.
- **Pocket Lines' two symbol pictures are drawn as SVG,** like the rest of its placeholder art. No image model is needed.

## Design

Merging the plan approves this section.

### The format

`schemaVersion` stays 1. This shows only what is new. Names in it are the contract, and Slice 1 may refine how the schema is written.

```ts
type SymbolId = string;   // letters, digits, "_", "." and "-", 1 to 64: the math's rule
type Pictures = Record<Id, Id>;   // element -> a variant of that element's own asset

type BuiltScene = {
  // ...every field of today, in today's order
  layouts: {
    landscape: Layout;
    portrait?: Layout & { pictures?: Pictures };
  };
  grid: Grid & { symbolScale?: number };   // its symbols may now be any SymbolId
  symbols?: {
    id: SymbolId; name: string;
    assetId: Id; variantId: Id;
    shadow?: { assetId: Id; variantId: Id };
    scale?: number;
  }[];
  looks?: {
    id: Id; name: string;
    pictures?: Pictures;
    portraitPictures?: Pictures;
    tints?: Record<Id, Color>;   // element -> color. The reels' id colors every symbol
    symbols?: { id: SymbolId; variantId?: Id; shadowVariantId?: Id; tint?: Color }[];
  }[];
  animation?: {
    motion: Sha256;        // the motion document, by its checksum
    pictures: Id[];        // every stored picture that the animations use
    fitted: {              // which picture each animation was made for
      target: { kind: "element"; id: Id } | { kind: "symbol"; id: SymbolId };
      look?: Id; layout?: "portrait";
      variant: Id; kept?: Id;
    }[];
  };
};

// New among the elements of the tree:
type Overlay   = { kind: "overlay"; id; name; lock?; assetId; variantId; pivots? };
type OwnShadow = { kind: "shadow" | "glow"; id; name; lock?; tint; assetId; variantId; pivots?; castBy? };
```

### Layouts

- The upright layout has its own size, safe area and one placement for every element. The tree and the depth order are shared (Decision 1).
- **The grid and the reel mask stay in landscape pixels.** The reels element's own coordinates are landscape pixels, minus the landscape safe area's corner, in both layouts. So the placement of the reels, or of the group around them, moves and scales the opening, the mask, the overlay and the symbols together. The mask's file keeps the landscape size.
- **Both layouts share one grid,** so its cells keep their proportions. The reels must therefore be scaled by the same amount in both directions in the upright layout. An uneven scale stretches cells and symbols. It gives a [warning](#which-picture-shows) and no error, because half-finished work must be storable. Cells of its own for the upright layout could come later as an optional field.
- Today's edits change the landscape placements only.
- **The safe area is what must always be seen. The rest is background for screens of another shape.** That is what it was [designed to mean](mockups/workspace/README.md): the part outside it is artwork for wider or taller screens. The format has it already, so filling the window needs no new field. In code today, though, it only moves the point from which places are measured. Scenaria sets it to the whole picture, and only the shared fixture, which Pocket Lines uses, has a margin around it.
- **So Mechanaria gets a new way to fit a scene that has an upright layout.** The scene grows until it fills the window, or until its safe area touches an edge. Then each direction is placed by itself. Where the scene is larger than the window, the safe area is centered, and moved only as far as needed so that no gap opens. Where the scene is smaller, the whole scene is centered and nothing of it is cut. A scene with one layout is fitted as today, so existing games do not change. A trial of this rule on 200,000 random sizes never cut the safe area, and never drew a scene smaller than today.
- A background without a margin still leaves bars. Painting it larger than the safe area is a job of Scenaria's whole-game plan. As an example, an upright scene of 1080 × 2400 with a safe area of 1080 × 1920 fills both a long phone and a 9:16 screen.

### Pieces, shadows and glows

- **A host, a side piece and a logo are props.** A prop owns exactly one artwork, at most one shadow and at most one glow. Today it must own all three.
- **A shadow or glow is one of two shapes.** The plain one uses its prop's `effects`, as today. The other has `assetId` and `variantId`, and with them its own picture, rectangle, pivot and record. The two fields come together or not at all.
- **`effects` stays a pair of a shadow and a glow.** So the plain shapes also come as a pair, and only a prop with that pair needs `effects`. A prop with only one of them, or with one of each shape, uses pictures of their own.
- **A shadow with its own picture may stand anywhere in the tree,** such as beside the frame in the reels' group. It then moves with that group, and not with the frame alone. `tint` still colors it, and `#ffffff` leaves it as painted. `castBy` names the piece that casts it when it stands outside that piece. Drawing ignores it. Edits and animations use it to keep the two together.
- In an animation such a shadow follows the movement of the whole piece. Bones do not bend it.
- **No `role` on a prop.** Mechanaria and Animatica refer to elements by id, and Scenaria's build has its own records. Nothing would read it.

### Reels, windows and overlay

- **Several windows need no new field.** The mask is already a gray picture, and it can show as many separate areas as it likes. The engine trial spun behind 15 windows with today's mask. Tests here keep it so with nine.
- **The overlay** is a picture with transparency, such as dark soft cell edges (Decision 3). There is at most one. It shares a group with the reels and comes before them in that group, which puts it in front. Everything else about it is ordinary: tree order decides what covers it.

### Symbols

- **Ids are the math's.** Emotiona allows letters, digits, `_`, `.` and `-`, up to 64 characters. The scene's own `Id` refuses a dot, and a `_` or `-` at the start. So symbols get their own id rule, equal to the math's, in the list, the grid, the looks and `fitted`. An id that breaks it cannot come from a valid math package, and the scene refuses it. Nobody has to rename a symbol, which would change the math's identity.
- **Size.** A picture is scaled evenly to fit inside its cell, then by `grid.symbolScale`, then by the symbol's own `scale`. Both default to 1. The trial needed about 0.62 for nine windows and 0.86 to 0.9 for the others. The picture's pivot sits at the cell's center. A result larger than the cell is allowed, and the mask cuts it.
- **The list may name symbols that are not in the grid at rest,** such as a scatter. When there is a list, each id in the grid must be listed or be one of the three built-in shapes. A listed symbol wins over a built-in one with the same id. Built-in shapes fill their cell as today.
- **The strip above and below a reel** repeats the listed symbols in order, or the built-in ones when there is no list. So its length depends on the list.
- **A symbol's shadow has the same scale as its symbol's picture,** counted in scene units for each pixel. Its own pivot lies on the point of the symbol's pivot. It is never shrunk to fit the cell, so a shadow that is painted larger or to one side stays so.
- **All symbol shadows are drawn behind all symbols,** inside the mask, so no shadow falls on a neighbor.
- Every variant in the scene must belong to an element, a listed symbol or a listed symbol's shadow.

### Which picture shows

| Layout | The first one that names the element |
| --- | --- |
| Landscape | the look's `pictures`, then the element's own |
| Upright | the look's `portraitPictures`, then the layout's `pictures`, then the look's `pictures`, then the element's own |

- The normal look is not listed. A scene without `looks` has only that one.
- Keys can be any element with a `variantId`, including a shadow with its own picture. So a shadow can be painted for each layout and look.
- **The upright order leaves one gap on purpose.** A bonus look may repaint the background in landscape only, while the normal upright background is a tall picture. The upright bonus then shows the normal background, which a tint can bring closer to the mood. It fills the screen. The other order would show a landscape picture in an upright place, with empty bands.
- That gap is a warning and never an error, because an artist fills in a look one picture at a time and every step is stored. `sceneWarnings(scene)` lists each element that has a look picture and an upright picture but no upright picture for that look. It also names reels with an uneven scale in the upright layout. Mechanaria's game check shows the list, and Scenaria's whole-game plan can.
- **Tints** multiply the picture's color. A key is a prop, whose artwork alone is colored, or a background, frame, foreground, panel, overlay or the reels. Any other key is refused.
- **A tint colors a picture only when that picture does not come from the look itself.** A picture painted for the bonus already has its mood. So a look can repaint the landscape background and tint only the normal upright one. For a symbol, its own entry's tint wins over the tint of the reels, and an entry has a picture or a tint, not both.
- **Known limit:** a plain shadow or glow keeps its color in every look. One that must change needs its own picture.
- A symbol has no separate upright picture. A look does not move or hide anything.

### Animations

This is the scene's side. The motion document, and why it is a file of its own, are in the [foundation plan](animatica-foundation.md#how-a-scene-carries-its-animations).

- The scene's schema checks only the form of `animation`. A target, look, picture or document that is missing never stops a scene from opening. `problems` in `libs/shared/motion` reports it.
- **`fitted` has one entry for each picture that an animation was made for.** Without `look` it is for the normal look, and without `layout` for landscape. When another look or layout shows the same picture as an existing entry, it needs no entry of its own.
- `kept` names a newer picture that the owner looked at and declined.

### Drawing

- `drawScene(scene, offset, { layout, look })` draws any combination. Without the last argument it gives today's result. An upright layout or a look that the scene does not have is an error that names it.
- **What a sprite says about symbols.** A sprite of kind `reels` is a symbol, and `stored` marks one with a stored picture. A symbol's shadow has the new kind `symbolShadow`. It carries the reels' id and the same mask, so it is cut, hidden and shown alone with them. It is not a cell, and a click never lands on it.
- `drawScene` also returns the cells of the grid. Today Mechanaria and the motion library find the cells by looking at the symbols' sprites, and that stops working when a symbol is smaller than its cell.
- **Smooth drawing.** Both of Scenaria's drawings pick the nearest pixel today. A symbol painted at 300 pixels and shown at 120 would look jagged. In a scene with an upright layout, symbols or looks, pictures are drawn smoothly. A scene with none of these is drawn exactly as before.
- **Smooth means the same steps everywhere,** the ones that Mechanaria's graphics already take. Colors are first multiplied by their transparency, so that edges do not turn dark. A picture that shrinks is halved as often as needed, and the two nearest sizes are mixed. In a trial with a hard-edged picture, two drawings that took these steps were at most 1 of 255 apart. A plain average of the pixels was up to 95 apart, so it cannot stand in.
- **The limit for two drawings of one smooth scene:** no color is more than 8 of 255 apart, and the average is at most 1. It is measured on the whole game of Slice 1, whose pieces have a clear border, because graphics cards draw the outer edge of a picture in their own way. If a real comparison in Slice 3 needs another limit, its pull request says why.

## Compatibility and rollback

**Stored scenes do not change.** Scenaria writes a scene's fields in the order of the schema. So a scene without new parts is stored byte for byte as before only if each new field comes after all existing fields of its object. That is a rule for Slice 1. There is no migration.

**What an older Scenaria can read.** Its schema is strict. It refuses a scene with any new part, including a prop without a shadow and a glow, which adds no field at all.

| After the first scene with new parts is stored | In a release from before Slice 1 |
| --- | --- |
| Other projects | Open and save as before |
| That project | Does not open |
| Its earlier versions | Can be read one by one, but the project page needs the newest |
| **Backup and recovery of the whole server** | **Fail.** They read every saved version of every project. Removing the new parts from the newest version does not help |
| The worker | Refuses jobs for that project |
| An open browser tab with the old page | Shows an error until it is reloaded |

- **A rollback is free until the first scene with new parts is stored.** After that it must not go past the first release with Slices 1 to 4, which reads, draws and keeps every part. Whichever of Slices 3 and 4 merges last records that release. A revert of Slices 1 to 4 on `main` is a rollback too.
- **Before anything writes a new part,** each of these runs that release or a later one: the hosted app, the hosted worker, which [runs from its own copy](../../apps/scenaria/AGENTS.md#deployment) that no deployment replaces, and each local Scenaria with its worker. The first slice that writes one, in Scenaria's whole-game plan or in Animatica's [Slice 18](animatica-studio.md#slice-18-let-scenaria-save-animations), has this list as its gate. Updating the hosted worker is a server step that needs the owner's word.
- **Mechanaria stores nothing.** Its scenes are files in Git, so a revert takes the scene and the code back together.

## What the engine trial lacked, and who owns it

One game of the first trial was played in Mechanaria's engine by hand, with workarounds. This is everything that it had to work around.

| # | What was missing | Who owns it |
| --- | --- | --- |
| 1 | Symbol pictures. The Symbols module draws shapes, and a module cannot put a picture on a reel | Here: Slices 1 to 3 in the format and Scenaria, Slice 6 in Mechanaria |
| 2 | The grid takes only the three built-in symbols. The format stores another id, but drawing it fails | Here: Slices 1 and 2 |
| 3 | A shadow for a symbol | Here: Slices 1 to 3 and 6 |
| 4 | A second layout, and turning without a reload | Here: Slices 1 to 3 for the format, Slices 5 and 5a in Mechanaria |
| 5 | An overlay above the symbols. The trial borrowed the foreground, which needs a mask and exists once | Here: Slices 1 to 3. Slice 6 checks it over moving reels |
| 6 | A shadow for a frame or a foreground | Here: Slices 1 and 2, as a shadow with its own picture beside it |
| 7 | A prop's shadow that is larger than its picture, and a shadow without an empty glow | Here: Slices 1 and 2 |
| 8 | A spinning reel repeats only its own three result symbols | Here for how it looks: Slice 8. The math's own reel strips are for a later Mechanaria plan |
| 9 | Nothing ties the concept's grid and symbols to the math's | The shared game file's plan |
| 10 | A win marker with artwork, in the shape of the window. Today it is a line around the cell | Later. Mechanaria shows it, Scenaria draws it |
| 11 | A background that reaches past the scene, in place of black bars | Here: Slice 5, with the [safe area](#layouts) that the format has. Scenaria's whole-game plan paints the margin |
| 12 | A client that is not built for one game. Its scenes, pictures and symbols are named in its files | A later Mechanaria plan, with the shared game file |

## What can start together

- **Slice 1** starts at once. It is short, and it lets every other plan write against real types.
- **After Slice 1:** Slices 2 and 4, side by side. They share no file.
- **After Slice 2:** Slice 3. Also Animatica's [Slice 7a](animatica-foundation.md#slice-7a-check-animations-against-their-scene), once its own list is done and its hold is lifted (Decision 8).
- **After Slice 3:** Slices 5, 5a, 6 and 7, one after the other, because each changes Mechanaria's stage. Slice 8 follows Slice 6 and can run beside Slice 7. Both change the Symbols module, and the later one rebases.
- **Scenaria's whole-game plan** can be written now. Its picture making needs only Slice 1. Its first stored scene needs Slices 3 and 4 and the list above.
- **[Scenaria's shared interface](scenaria-shared-ui.md) Slices 2 to 6** own `apps/scenaria/studio`, `libs/scenaria/ui` and the existing files in `apps/scenaria/tests`. No slice here edits those. New tests are new files. Three things in the studio are left for Scenaria's whole-game plan. The spin preview passes no symbol list to `reelLength`. A redesign is still offered for pieces that Slice 4 protects. And `Canvas.tsx` drops the upright layout from the scene that it draws during a drag, which would switch smooth drawing off. Until that plan stores a scene with new parts, none of them can show.

Every slice merges on green (Decision 9). The plan format would propose `after testing` for a slice with a risk, and the owner's words win. A slice with something new to see still gives the owner a preview or captures.

## Slices

### Slice 1: The format

- **Status:** authorized on Dec 27, 2026
- **Merge:** on green
- **Risk:** data, shared protocol
- **Touches:** `libs/shared/scene/**`, `libs/scenaria/refinements/index.ts`

**Outcome** A scene can hold every part in [The format](#the-format), and every scene of today reads and is written exactly as before.

**Changes for members** None. This merge deploys Scenaria.

The slice covers:

- All new parts, with the rules in [Design](#design), and `SymbolId` as an export.
- New fields come last in their object ([Compatibility](#compatibility-and-rollback)).
- **A shadow with its own picture as a separate shape,** not as two optional fields. With optional fields, code in the studio and in existing tests stops compiling. With a separate shape only `libs/scenaria/refinements/index.ts` does, and it must refuse a redesign of an overlay, shadow or glow.
- **`Element` becomes `z.union([today's union by kind, the new shape])`.** The installed Zod 4.6.7 throws when two members of a `discriminatedUnion` have the same kind, and also when one member is a plain union. The form here was run against that version: keys keep their order, half a pair is refused, and TypeScript still narrows by `kind` and by `variantId`.
- **A made-up whole game,** `fixtures/whole-game.json`, with small pictures that a script draws. Each piece has a clear border. The game has two layouts with a margin around each safe area, nine windows with an overlay, a host whose shadow differs in each layout, a logo with no shadow and no glow, one prop of today's form, a shadow for the frame, four symbols (one not in the grid, one not square, one with a dot in its id), a bonus look, and an animation.
- Drawing a scene with parts that `drawScene` does not know yet fails with a clear message. Slice 2 replaces that.
- The library's README describes the new parts. `pocket-table.json` and its reference picture do not change.

**Verify** Tests parse and write `pocket-table.json` and each of Scenaria's made-up scenes, and compare the bytes with what the last release wrote. A frozen copy of that release's schema, which is never shipped, accepts those scenes and refuses one scene for each new part alone, including a prop without a shadow and a glow. Each rule has a scene that breaks only that rule: a picture of another asset, a missing upright placement, an overlay behind the reels, two overlays, a shadow with only half of its two fields, a plain pair without `effects`, a plain shadow without a plain glow, two symbols with one id, a grid id that is neither listed nor built in, a tint for each kind of element that cannot have one, and a symbol's entry with both a picture and a tint. An `animation` that names a missing look, element and picture is accepted. No edit command of today can add a new part.

### Slice 2: One drawing for layouts, looks and symbols

- **Status:** authorized on Dec 27, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Risk:** shared protocol
- **Touches:** `libs/shared/scene/**`, `libs/shared/motion/src/place-layout.ts`, `libs/shared/motion/src/place.test.ts`, `libs/mechanaria/engine/frontend/src/scene/**`

**Outcome** `drawScene` says where every picture goes, for each layout and look. All three products take it from there.

**Changes for members** None. This merge deploys Scenaria.

The slice covers:

- The two layouts, [which picture shows](#which-picture-shows), tints, shadows with their own picture, the overlay, and symbols with their shadows.
- Sprites that say what they are, as in [Drawing](#drawing): `stored`, `symbolShadow`, and whether to draw smoothly. An element may be called `sun` too, so the id alone does not tell.
- The grid's cells in the result. Mechanaria's reader and the motion library's places use them instead of the symbols' sprites.
- `reelLength` takes the symbol list, and existing calls keep working. `sceneWarnings`.

**Verify** For every scene that exists today, the sprites are equal to the ones before, at rest and between two cells. Tests on the whole game cover both layouts with both looks, a moved and scaled reels' group in the upright layout, where every cell, the mask and the overlay stay together, and nine windows at three offsets. They also cover each step of the picture order, each warning that `sceneWarnings` gives, a tint on a picture that the look replaced in one layout only, a listed symbol called `sun`, a tall and a wide symbol, a symbol larger than its cell, a shadow larger than its symbol and with another pivot, and a strip of ten symbols over its seam. Mechanaria and the motion library find the same cells with small symbols as with none. An unknown look and a missing upright layout name themselves in the error.

### Slice 3: Scenaria draws the new parts

- **Status:** authorized on Dec 27, 2026
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `libs/scenaria/scene/composite.ts`, `libs/scenaria/scene/drawing.ts`, `libs/scenaria/scene/reels.ts`, `libs/scenaria/renderer/**`, `apps/scenaria/worker/build-art.ts`, `libs/shared/scene/fixtures/**`, `libs/shared/scene/README.md`, `apps/scenaria/tests/whole-game-drawing.test.ts`, `apps/scenaria/tests/browser/whole-game.spec.ts`, `apps/scenaria/tests/browser/whole-game-page.ts`, `scripts/ci/scenaria-browser-times.json`

**Outcome** Scenaria's two drawings, the browser's and the worker's, show a whole game in each layout and look, and agree with each other.

**Changes for members** None on existing scenes. This merge deploys Scenaria.

The slice covers:

- Stored symbol pictures and their shadows beside the code-drawn shapes, tints on them, and [smooth drawing](#drawing) in both drawings. The browser's has no smaller copies of a picture today, and the worker's needs the same steps in code.
- `renderBuild` in the worker loads these pictures too. Today it loads only the mask for the reels. It also takes a layout and a look.
- **`checkReels` accepts any symbol id.** It checks only how the mask cuts the cells, but it draws them with `gridSprites`, which fails on an id that it does not know. The editor runs it for every scene with a mask, and the worker after a repair of the reel area. It uses a built-in shape in place of each listed symbol and needs no picture.
- `sceneView` takes the layout and the look, with today's result by default. The view has the size of its layout.
- A click anywhere in a cell still selects the reels, also beside a small symbol. Showing one element alone still works.
- Four reference pictures of the whole game: both layouts, each in both looks. The README says how to make them again. Mechanaria compares itself with them from Slice 5 on.

**Verify** Every existing drawing test passes with no expected value changed. The browser and the worker differ by no more than rounding where pictures are not smoothed. Where they are, they stay within the [limit](#drawing). `checkReels` gives the same answer for a grid of listed symbols, one with a dot in its id, as for the same grid of built-in ones, and today's answer for every scene of today. Tests look at the soft edge of a mask that the upright layout scales, a shadow that leaves its host's rectangle, a symbol of 300 pixels in a small cell, with no dark edge on a light ground, and a spin at three offsets in the upright layout. The pull request shows the four pictures, for the owner to look at, and the time of one frame of a drag in the whole game and in a scene of today.

### Slice 4: Scenaria keeps the new parts

- **Status:** authorized on Dec 27, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Risk:** data
- **Touches:** `libs/scenaria/scene/commands.ts`, `libs/scenaria/scene/swap.ts`, `libs/scenaria/revisions/**`, `libs/scenaria/refinements/**`, `libs/scenaria/concepts/index.ts`, `apps/scenaria/hosted/README.md`, `apps/scenaria/tests/whole-game-storage.test.ts`, `apps/scenaria/tests/whole-game-edits.test.ts`

**Outcome** No edit, undo, saved version, restore, split, job, backup or recovery loses or breaks a new part. What cannot be done safely is refused.

**Changes for members** None on existing scenes. This merge deploys Scenaria.

What happens to a scene with new parts:

| Action | Result |
| --- | --- |
| Move, resize, hide, reorder, lock, change an effect, change a pivot, move the grid | Works as today, in landscape. Every new part stays. An order that puts the overlay behind the reels is refused |
| Another picture for one piece, by **Redesign**, by choosing a variant or by undoing one | Refused when the piece has another picture for the upright layout or a look, or owns a shadow or glow with its own picture as its child or through `castBy`. Those would no longer match. Always refused for an overlay, shadow or glow. Works as today otherwise |
| **Split again** and **Compare splits** | The scene keeps its symbols, with their pictures, and its animation. Refused when it has an upright layout, a look, an overlay, or a shadow or glow with its own picture, because all of those were made for the layers on screen. A scene with a prop is refused today, and stays so |
| Compare and restore a version | A difference in any new part except `animation` cannot be restored, and Scenaria says so with today's message. It is never skipped in silence. A restore keeps the current `animation`, and `fitted` then shows what no longer matches |
| Backup, recovery, the worker's jobs | Work, and leave every part as it was |

- **One shared check says whether a piece can get another picture.** It lives in `libs/scenaria/scene/commands.ts` and includes today's rule for the layers of a split. Three places ask it. `applyEdit` in the same file would otherwise accept a new picture for an overlay or shadow in a scene without a mask. `changesBetween` in `libs/scenaria/revisions/changes.ts` would call a version restorable and then fail to restore it. `eligible` in `libs/scenaria/refinements/comparisons.ts` would offer a comparison for a prop that has another picture for the upright layout or a look.
- **The restore rule covers two more traps.** `changesBetween` looks only at the fields it knows, and it skips an element when only one of the two versions gives it a picture.
- **The split rule covers two others.** `showSplit` replaces the scene's list of pictures with the four of the split, which would drop every symbol. And `splitAgain` in `libs/scenaria/concepts/index.ts` never looks at the scene on screen, so it would queue a long job whose result cannot be used. It refuses before it queues.
- Checks of stored pictures need no change: symbols, shadows, the overlay and alternates are ordinary stored pictures with records. A picture in `animation.pictures` that is missing does not stop a scene from opening.
- `apps/scenaria/hosted/README.md` gets the [list of what must be updated](#compatibility-and-rollback) before the first write.

Commands that write new parts, and lift these refusals by changing a set together, belong to Scenaria's whole-game plan.

**Verify** Tests store the whole game through the test database, then run every kind of edit, its undo and redo, a rebase over another edit, a named version and a restore, and compare every new part before and after. Each row of the table has a test for what it keeps and for what it refuses, and a refused action leaves the stored scene unchanged and queues no job. No version is called restorable that a restore then refuses, and no comparison is offered that a redesign would refuse. A test lists every field of the format and fails when compare and restore do not know one. Two splits swap back and forth on a scene with four symbols and an animation. Backup and recovery run on a project whose newest and older versions have new parts, and on one that names a missing animation picture. A job of the worker runs on such a scene. The frozen schema from Slice 1 shows what an older release refuses. Existing scenes are stored byte for byte as before after each edit.

### Slice 5: Mechanaria plays upright

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 3
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/studio/preview/**`, `apps/mechanaria/client/**`

**Outcome** A game with an upright layout opens in it on an upright screen, plays there, and fills the window.

**Changes for members** None yet. Pocket Lines gets an upright layout in Slice 6.

The slice covers:

- The reader reads both layouts. When a game opens, the stage takes the upright one if its area is taller than wide and the scene has one. Until Slice 5a it keeps that layout, also when the window changes.
- The stage draws overlays, shadows with their own picture, and the picture that each layout names.
- **The background fills the window** by the rule in [Layouts](#layouts), in both orientations. The part of the scene outside the safe area may be cut, and the safe area never is. A press still finds the right element.
- The pictures of both layouts are loaded at the start.

**Verify** Outside the reel windows, which Slice 6 fills, the stage at rest matches the reference pictures of both layouts from Slice 3 within the [limit](#drawing), in the normal look. A round is played in the upright layout. Tests of the fit use a window of the same shape, a wider, a taller and a square one, with a safe area in the middle, one at each edge and one that is the whole scene. Where bars remain, nothing of the scene is cut in that direction. Pocket Lines, which has one layout, is drawn exactly as before in each of them. Every existing Mechanaria test passes. The pull request has captures of the whole game at a desktop and a phone size, upright and landscape.

### Slice 5a: Turn in the middle of a round

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 5
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/label/**`, `libs/mechanaria/modules/counter/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/studio/preview/**`, `apps/mechanaria/client/**`

**Outcome** A game turns with the phone at any moment, and the round goes on.

**Changes for members** None yet, as in Slice 5.

The slice covers:

- **Turning never changes the round.** Nothing is asked again, no trigger runs twice, and sounds go on. How far a part has moved from rest is kept, and rest is now in the new layout. Reels keep spinning, because their own coordinates are the same in both layouts.
- **The stage remembers who hid a piece.** Today a part starts with the visibility of its layout and then forgets where that came from. After a turn, a piece that the game showed or hid stays as the game left it. Every other piece takes the visibility of the new layout.
- The stage tells modules when boxes have changed. Label, counter and win highlight keep a box from their start, so they place their drawing again. The stage's stand-in for tests does the same.
- Presses land on the element that is under the finger after the turn.

**Verify** A browser test turns the page at rest, in a spin, while a reel lands, during a win count and while the answer of the server is on its way, and finds the same round, model and sounds as without a turn. Two turns within one frame end in the right layout. A piece that is visible in one layout only is turned untouched, after the game hid it and after the game showed it, and a snap then agrees with the model. At rest after a turn, the stage equals one that opened in that layout. The pull request has a short clip of a turn in a spin.

### Slice 6: Symbol pictures on moving reels

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 5a, animatica-foundation/11a
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/reel-set/**`, `libs/mechanaria/games/pocket-lines/**`, `libs/mechanaria/studio/**`, `apps/mechanaria/client/**`

**Outcome** Pocket Lines shows its symbols as pictures with shadows, spins them, and plays in both layouts.

**Changes for members** The demo's cherry and lemon are pictures instead of shapes with a name on them. On an upright phone the demo fills the screen. In a landscape window of another shape than 16:9, its background fills more of the window and the game is drawn up to 11% larger.

The slice covers:

- A stage part can show a symbol of the scene, with its shadow, at the size that the format gives it. Copies of one symbol share one texture.
- The Symbols module uses pictures when the scene lists the symbol, and its simple shape with a name otherwise. The game check no longer reports the shapes as drawn by code when every symbol of the math has a picture. It warns about each one that has none.
- The shadows of all reels are behind the symbols of all reels, also while the reels move at different speeds. The mask cuts both. The overlay stays still in front of them.
- **Pocket Lines' own scene,** which it has from [animatica-foundation Slice 11a](animatica-foundation.md#slice-11a-give-pocket-lines-a-scene-of-its-own), gets two symbol pictures, their shadows, and an upright layout. The shared fixture does not change. The grid at rest names the game's own symbols.

Foundation [Slice 13](animatica-foundation.md#slice-13-animated-symbols-on-the-reels) adds the clips later.

**Verify** Tests cover a symbol with and without a picture in one grid, a symbol that is not in the grid at rest, a dot in an id, the same symbol in five cells, a picture that is not square, and a cell without a symbol. A browser test spins the whole game with nine windows and finds no symbol pixel outside them at ten moments, and the overlay unchanged. At rest the whole game matches its reference pictures within the [limit](#drawing), now with its symbols. The pull request has captures and a short clip of a spin and a win, landscape and upright, and a local preview for the owner.

### Slice 7: Switch to the bonus look

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/studio/**`, `apps/mechanaria/client/**`

**Outcome** An orchestration, which is a game's list of what happens when, can put a scene into another look and back.

**Changes for members** None. Pocket Lines has one mode and no bonus.

The slice covers:

- A stage trigger that names a scene and a look, or no look for the normal one, and an event that says it is done. It switches at once. A clip or an effect in front of it can hide the moment.
- Pictures, tints and symbols change in place. Layout, places, running motions, spins and sounds go on.
- A snap treats the look as it treats the list of scenes on stage, so both agree with each other.
- The game check refuses a look that the scene does not have, and shows the list from `sceneWarnings`.
- The pictures of every look are loaded at the start.

**Verify** Tests switch at rest, during a spin, while a prop moves, twice in a row, and right before a turn of the screen. The whole game at rest matches all four reference pictures within the [limit](#drawing). A symbol with its own bonus picture is not tinted, and its neighbors are. An unknown look is an error in the check, and in a running game the trigger finishes at once with a report, so that a round never hangs. The pull request has captures of both looks in both layouts.

### Slice 8: Reels show every symbol as they spin

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/reel-set/**`, `apps/mechanaria/client/**`

**Outcome** A spinning reel shows the game's symbols going by, and not the same three again and again.

**Changes for members** In the demo, cherry and lemon take turns while a reel spins.

The format already gives what this needs, the list of symbols. The Reels module moves a reel by a length of three cells and starts over, so the change is in how a reel repeats. That is why it is not part of Slice 6.

The slice covers:

- While a reel spins, the cells that go by show the listed symbols in the order of the list. Each reel starts at another one. A scene without a list spins as today.
- **What goes by never says anything about the result.** The order comes from the scene alone. It is the same before and after the server's answer, and it does not change for a win or a near miss.
- The result comes into view only as the reel lands. From then on the reel shows exactly the grid that the model holds.
- How long a reel spins and takes to stop does not change. The list's length must not change it either.
- These are not the math's reels, and nothing in the game says that they are. A real strip, with each symbol as often as in the math, is [later](#later) work.

**Verify** Tests run two rounds with the same start and different results, and find the same symbols going by up to the landing. They cover a list of one, two and twelve symbols, a reel that stops as soon as it is at full speed, a stop at once, a snap in the middle, a bounce, and a scene without a list. The times of every stop equal those before. The pull request has a short clip for the owner.

## Later

None of these is authorized here.

- **Scenaria: a whole game from one concept.** Making the pictures, the controls, and the commands that write and change new parts, including shadows with sliders. It is the next plan (Decision 6).
- **The shared game file** (Decision 7). Symbol ids here are already the math's, so the file has nothing to translate. The engine trial suggests that it fixes the grid and the list of symbols before the concept is drawn. There, the concept had three reels and the math had five, and the frame had to be rebuilt by hand.
- **A Mechanaria client for any game,** which opens a game by its shared file instead of naming one game's files.
- **The math's own reel strips,** so that a spinning reel shows each symbol as often as the math has it. Also motion blur.
- **A win marker with artwork,** in the shape of the window. It may be a clip or a picture, and which one is not decided.
- **Loading only what the screen needs first,** such as one layout and one look. Mechanaria's load plan has a place for it.
- **More screen shapes, or a look that moves pieces.** The format can take a further optional layout in the same way.
- **A text element,** win pieces, digits and symbol states.

## Considered and set aside

- **A second scene for the bonus.** It would copy every piece, reference and clip, and the two would drift apart.
- **A scene for each orientation.** Decision 1.
- **A shadow recipe in the format.** Every reader would need the same blur, and the method is not settled (Decision 4).
- **A list of windows beside the mask.** Two answers to one question. The gray picture already holds soft edges and any shape.
- **A `role` for host, side piece and logo.** Nothing would read it.
- **Matching symbols by a second id.** A table between the math's ids and the scene's could go wrong in silence.
- **Schema version 2.** Every stored scene would need a migration or a second reader. Optional parts need neither.

## Risks

- **Symbols that go by look like a promise.** A player could read a near miss into them. Slice 8 ties them to the scene's list only and tests that.
- **A new part is stored while something old still reads.** The worst case is that backups of the whole server stop. The first slice that writes has the list as its gate, and Slice 4 puts it in the hosting guide.
- **Three products draw one scene.** They share `drawScene`, and Scenaria and Mechanaria are compared with the same four pictures.
- **Smooth drawing differs between graphics cards.** Only scenes with new parts use it, and tests hold it to one [limit](#drawing). The exact rule for the edge of the mask stays.
- **A larger scene is checked for every frame of a drag.** Slice 3 measures it.
- **More pictures make a game slower to start.** Slices 5 and 7 load everything, and their pull requests say how much that is. Loading less first is later work.
