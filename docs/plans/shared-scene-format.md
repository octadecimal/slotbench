# The shared scene format for a whole game

**Status:** active
**Area:** Shared
**Affects:** Animatica, Mechanaria, Scenaria

Proposed on Dec 27, 2026, after a trial on three made-up games and a trial of one game in Mechanaria's engine. Slices 1 to 4 merged on Dec 27, 2026 and are live on www.scenaria.app. Nothing stores a scene in the new form yet. Slices 5, 5a, 6, 7 and 8, with which Mechanaria plays such a scene, were released on Dec 28, 2026 (Decision 13). Slice 10 is proposed until Slices 5 and 7 are merged. Slice 9, a light in the scene, was released on Dec 27, 2026 (Decision 10). Slice 9b, daylight, was released on Dec 28, 2026 (Decision 12). Slice 9a, shading for a piece or a symbol, is proposed. So are Slices 11 and 11a, with which a scene says how it is drawn. Slices 12 and 12a, rows of their own height in portrait, are authorized (Jan 1, 2027). No slice authorizes a server setting, a database migration, a change to a stored scene, or paid inference.

[Planning index](../plans.md) · [Decisions](#decisions) · [Decided for the owner](#decided-for-the-owner-can-be-changed) · [Design](#design) · [Compatibility and rollback](#compatibility-and-rollback) · [What the engine trial lacked](#what-the-engine-trial-lacked-and-who-owns-it) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Later](#later) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** One scene holds everything that a finished slot game shows: two layouts, separate pieces with their own shadows, a picture for every symbol, reel windows with an overlay, a second look for the bonus, and its animations. Scenaria makes it, Animatica makes it move and Mechanaria plays it. The format changes once for all of it.

## Why

A scene in the shared format (`@slotbench/scene`, in `libs/shared/scene`) holds one landscape layout and one set of pictures. Its symbols are three shapes that code draws. A real game needs more, and three products wait for it.

The first trial made pictures for three made-up games from one concept picture each. Each game needed a portrait version with its background repainted tall, symbols painted large and drawn small, and a second mood of the same place for the bonus. One needed a dark soft edge over each cell. And today a shadow must have the size and place of its prop's picture, so it cannot fall far to one side or lie across the frame.

A second trial put one of those games into Mechanaria's engine by hand, in landscape and portrait. It played, and [the list of what it lacked](#what-the-engine-trial-lacked-and-who-owns-it) is below. It also confirmed what works today and needs no change: a mask with several separate windows, and separate props with their own shadows.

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
8. Scenaria's shared interface Slices 2 to 6 may go ahead. The Animatica slices that touch the format stayed held (Dec 27, 2026) until the owner resumed Animatica on Dec 28, 2026.
9. *"Everything is approved to be merged on green. If a question pops up, have you or it come up with the best answer, do not wait for me."* (Dec 26 to 27, 2026).
10. A light in the scene casts the shadows of the pieces around it. After trying a small demo with a lantern that can be dragged: *"Well damn then. Let's make that a feature in Scenaria then!"* Before that: *"I just want to caution against us forgetting about the ultimate task at hand here."* (Dec 27, 2026). So it is small, and nothing waits for it.
11. The light gives soft, moving shadows, and the pictures stay as they are painted. On a demo that also shaded every piece like a solid body: *"Looks cool, but ends up looking like some 3d demo and we lose that premium slot game feel. I'm really looking for just the dynamic, soft shadows, and a cool tech demo doesn't hurt. That said, it does have its place for some elements or scenes, for example the graveyard symbols look pretty cool. It'd be nice to adjust these"* (Dec 27, 2026). So such shading is a separate small slice, off at the start and set for each piece or symbol.
12. A light is a choice for each scene: not everyone wants one and not every game needs one. It can also be the sun by day, because *"soft, subtle shadows that match the light source sell a picture"*. Shadows have an amount of their own, from 0 to 1 (Dec 28, 2026).
13. Slices 5, 5a, 6, 7 and 8 are released. Asked whether Mechanaria may learn to play these games for real, with symbols as pictures with shadows that spin past properly, in portrait on a phone and turned in the middle of a round, and with another look in a bonus round: *"Absolutely!"* (Dec 28, 2026). The games stay local, and no live site changes.

## Decided for the owner, can be changed

Under Decision 9 these were chosen without asking. Each can still be changed. After the first scene with new parts is stored, changing one costs more.

- **Every new part is optional,** and nothing writes one until every reader has it.
- **A shadow in the format is a finished picture.** Its angle, blur and strength are Scenaria's own record. An unproven method (Decision 4) then cannot change the format. The one exception is a piece that takes its shadow from [the scene's light](#a-light-in-the-scene) (Decision 10), because such a shadow has to move.
- **The bonus is a second look of the same scene,** not a second scene.
- **A tint is one flat color.** Anything richer is another picture.
- **In the portrait layout, the right shape wins over the right mood.** When a bonus look has no portrait picture of its own, the normal portrait one shows, with a warning ([Which picture shows](#which-picture-shows)).
- **Symbol ids are the math's own,** including ids with a dot.
- **Pictures are drawn smoothly in scenes with the new parts,** so that large symbols do not look jagged when they are drawn small.
- **On a screen of another shape, the background fills the window** instead of leaving black bars, for a scene with a portrait layout. A scene with one layout keeps today's look.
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
    portrait?: Layout & { pictures?: Pictures; rowScale?: number };   // rowScale: Slice 12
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

- The portrait layout has its own size, safe area and one placement for every element. The tree and the depth order are shared (Decision 1).
- **The grid and the reel mask stay in landscape pixels.** The reels element's own coordinates are landscape pixels, minus the landscape safe area's corner, in both layouts. So the placement of the reels moves and scales the opening, the mask and the symbols together. The overlay is an element of its own with its own placement in each layout. Only the group around both moves all of them together. The mask's file keeps the landscape size.
- **Both layouts share one grid,** so its cells keep their proportions. The reels must therefore be scaled by the same amount in both directions in the portrait layout. An uneven scale stretches cells and symbols. It gives a [warning](#which-picture-shows) and no error, because half-finished work must be storable.
- **Portrait can have rows of another height** ([Slice 12](#slice-12-rows-of-their-own-height-in-portrait)). `layouts.portrait.rowScale` says how many times as high a row is there, from 0.5 to 2. Without it, or with 1, a row is as high as in landscape and nothing changes. In the portrait layout the opening is then `grid.opening` with its height multiplied by this number. Its left edge, its top edge and its width stay, and so do the numbers of columns and rows. The reels' placement then moves and scales it as before. The height is exact and may have a fraction. **With any number but 1, a mask picture for the reels is not used in portrait,** because it is made for the landscape rows. The opening alone cuts the symbols there. It may reach below the landscape picture. Symbols keep their proportions: each is fitted into the new cell by the [same rule](#symbols), so one that was held small by a low cell can grow a little. One number is enough, because the placement already sets the place and the width. And it is a factor, so an edit of the landscape opening still moves both layouts.
- Today's edits change the landscape placements only.
- **The safe area is what must always be seen. The rest is background for screens of another shape.** That is what it was [designed to mean](mockups/workspace/README.md): the part outside it is artwork for wider or taller screens. The format has it already, so filling the window needs no new field. In code today, though, it only moves the point from which places are measured. Scenaria sets it to the whole picture, and only the shared fixture, which Pocket Lines uses, has a margin around it.
- **So Mechanaria gets a new way to fit a scene that has a portrait layout.** The scene grows until it fills the window, or until its safe area touches an edge. Then each direction is placed by itself. Where the scene is larger than the window, the safe area is centered, and moved only as far as needed so that no gap opens. Where the scene is smaller, the whole scene is centered and nothing of it is cut. A scene with one layout is fitted as today, so existing games do not change. A trial of this rule on 200,000 random sizes never cut the safe area, and never drew a scene smaller than today.
- A background without a margin still leaves bars. Painting it larger than the safe area is a job of Scenaria's whole-game plan. As an example, a portrait scene of 1080 × 2400 with a safe area of 1080 × 1920 fills both a long phone and a 9:16 screen.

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
| Portrait | the look's `portraitPictures`, then the layout's `pictures`, then the look's `pictures`, then the element's own |

- The normal look is not listed. A scene without `looks` has only that one.
- Keys can be any element with a `variantId`, including a shadow with its own picture. So a shadow can be painted for each layout and look.
- **The portrait order leaves one gap on purpose.** A bonus look may repaint the background in landscape only, while the normal portrait background is a tall picture. The portrait bonus then shows the normal background, which a tint can bring closer to the mood. It fills the screen. The other order would show a landscape picture in a portrait place, with empty bands.
- That gap is a warning and never an error, because an artist fills in a look one picture at a time and every step is stored. `sceneWarnings(scene)` lists each element that has a look picture and a portrait picture but no portrait picture for that look. It also names reels with an uneven scale in the portrait layout. Mechanaria's game check shows the list, and Scenaria's whole-game plan can.
- **Tints** multiply the picture's color. A key is a prop, whose artwork alone is colored, or a background, frame, foreground, panel, overlay or the reels. Any other key is refused.
- **A tint colors a picture only when that picture does not come from the look itself.** A picture painted for the bonus already has its mood. So a look can repaint the landscape background and tint only the normal portrait one. For a symbol, its own entry's tint wins over the tint of the reels, and an entry has a picture or a tint, not both.
- **Known limit:** a plain shadow or glow keeps its color in every look. One that must change needs its own picture.
- A symbol has no separate portrait picture. A look does not move or hide anything.

### Animations

This is the scene's side. The motion document, and why it is a file of its own, are in the [foundation plan](animatica-foundation.md#how-a-scene-carries-its-animations).

- The scene's schema checks only the form of `animation`. A target, look, picture or document that is missing never stops a scene from opening. `problems` in `libs/shared/motion` reports it.
- **`fitted` has one entry for each picture that an animation was made for.** Without `look` it is for the normal look, and without `layout` for landscape. When another look or layout shows the same picture as an existing entry, it needs no entry of its own.
- `kept` names a newer picture that the owner looked at and declined.
- **An event that belongs to no result needs no field,** such as a light that floats past and a figure that looks at it. It is a clip of the scene's motion document like every other. When it plays is the game's matter: [Mechanaria's file says so](mechanaria-full-screen-demo.md#a-world-that-lives).

### A light in the scene

A lantern, a fire or the moon can light the pieces around it (Decision 10, Slice 9). Each piece takes its shadow from its picture, as today, or from this light, and never from both. **It is a choice** (Decision 12). A scene has no light until a person adds one, and nothing in Scenaria adds or suggests one by itself. This is Slice 9. [Daylight](#daylight), below, is what Slice 9b adds to it.

```ts
// All optional, and each one comes after the fields that its object has today:
type Light  = { kind: "light"; id; name; lock?; tint: Color; reach: number; height: number };
type Prop   = { /* ... */ lit?: true };
type Look   = { /* ... */ light?: { strength?: number; tint?: Color } };
type Layout = { /* ... */ ground?: { top: number; depth: number } };
```

- **The light is an element without a picture.** Its placement says where the flame is in each layout. Its opacity is its strength, and hiding it turns it off. So it moves, locks and is undone like any other element. `reach` is the distance at which it has lost half its strength, and `height` is how far the flame is above the ground. Both are above 0, in the light's own units, and grow with the mean of its two scales. A scene has at most one light. The form leaves room for more later.
- **It may be a child of a prop,** at most one, as a shadow or a glow may. Then it moves with the lantern. It may also stand anywhere else in the tree, such as for a moon in the background.
- **`lit` is the piece's choice.** It says only where the shadow comes from, and never changes the picture. With it, and with a light that is on, the piece's own shadow is not drawn. That is its child, or the one that names it with `castBy`. It stays in the scene, so switching back brings it back unchanged. Without a light that is on, a piece with `lit` shows its own shadow. The prop that carries the light cannot be `lit`. Its own glow and every other glow stay as they are.
- **Only props can be `lit`,** and with Slice 9b a frame. The reels, a panel and the background keep what is painted.
- **`ground` says how the floor is seen in a layout.** `top` is where it ends, such as the horizon, in pixels of the whole layout, from 0 to its height. `depth` is how flat it looks, from 0.1 to 1, where 1 is seen from straight above. Without `ground`, `depth` is 0.3 and `top` is a third of the way down. In the portrait layout the field comes after `pictures`.
- **A look can change the strength and the color,** such as a weak lantern by day and a strong one in the bonus. Its strength, from 0 to 1, takes the place of the light's own opacity. Its parents' opacity still counts. A strength of 0 is off. The entry names at least one of the two and is refused in a scene without a light. An edit that removes the light removes these entries too, and its undo brings them back.

How it is drawn:

- **A piece stands at its pivot,** which for a prop is already the point where it meets the ground. The light's own point on the ground is `height` straight below the flame in the scene, also when its lantern swings. A light is above the horizon when that point is, such as for a moon. Then the point is moved down to `top`. A tall lantern whose flame alone is above the horizon stays as it is.
- **The shadow is the piece's outline laid on the ground,** away from the light. It is the outline as the scene shows it, already turned and scaled, tilted around the piece's foot. It gets longer, softer and fainter with distance from the light. It never reaches past `top`, but gets shorter there. Where that would make it thinner than the smallest thickness, it fades out instead. A piece whose foot is at or above `top` gets none.
- **A shadow never jumps.** As the light comes closer to the foot than its own `height`, the shadow shrinks and fades to nothing. When the light is about as deep in the scene as the piece, the shadow would become a line. There, two shadows of a smallest thickness are drawn, one a little towards the back and one a little towards the front. One fades out while the other fades in. No picture is ever drawn with a thickness of zero, which both drawings refuse.
- **A small soft patch where the piece stands is always there,** so a piece far from the light does not float.
- **A piece's picture stays as it is painted** (Decision 11). No side of it gets lighter or darker. The light has a soft halo and a pool of light on the ground, and only the halo lies over a piece that is close, as an even, weak warmth. The pool reaches full strength once its ground point is half the pool's depth (`0.5 * reach * depth`) below `top` and fades out from there to `top`, with none above the horizon; the halo is never wider than two thirds of `reach` (`min(2/3 * reach, 4 * height)`).
- **The order:** the pool, then the shadows straight after the background, so everything else in the scene stands in front of them. The halo comes last.
- **They have a sprite kind of their own, `lightEffect`.** A click never lands on one. It does not count for the bounds of a selected piece or for the place of an animation, and a piece that is shown alone is shown without them.
- **All of this is ordinary pictures,** made by shared code and kept in memory, never stored. Every program makes the same bytes. For each `lit` piece: its outline in four steps of softness, each with an empty border as wide as its softness. For everything: one soft round spot, which serves as patch, pool and halo. Color and opacity do the rest. The light's strength scales all of them except the patch.
- **Between two steps of softness both are drawn,** at opacity 1 − (1 − α)^(1 − t) and 1 − (1 − α)^t. Together they always give α, so a shadow never pulses. α is at most 0.92, as in the demo, because at 1 the next step would appear at once.
- **Halo and pool add light, and that is the only new way to draw.** A sprite may say `blend: "screen"`. Both of Scenaria's drawings, and later Mechanaria's, learn it. Drawn the normal way, they would lie on the scene like orange fog. Everything else needs no blur, no mask and no new method while the light moves.
- **The numbers of the demo are the start.** The shadow's length is the piece's height times 0.45 plus the distance over 6 times `height`, at most 2.6 times, before it shrinks near the foot. The strength is 1 / (1 + (distance / `reach`)²). They are constants in the shared code and not in the format, so they can be tuned until the first light is stored.

**Known limits.** A piece is a flat picture, and the light of its concept is painted on it. So a shadow can fall to the side that is painted bright, and with a strong light from there it looks wrong. Its outline is seen from the front, so a long shadow to the side is only roughly right. Shadows fall on the ground only, and not on a wall, on the board or on another piece. Nothing blocks the light.

### Daylight

Slice 9 has a lamp. A lamp that is moved far away is no sun: its halo and its pool would cover the scene, and its shadows would be hard. So Slice 9b adds a second form of light, and it changes `lit`. It can still do that, because no light is stored before Slice 6a of Scenaria's plan.

```ts
type Sun  = { kind: "light"; id; name; lock?; sun: { direction: number; rise: number } };
type Prop = { /* ... */ lit?: { amount: number } };                  // in place of `lit?: true`
type Frame = { /* ... */ lit?: { amount: number; feet: Record<Id, Point> } };   // by variant, like `pivots`
type Look = { /* ... */ sun?: { strength: number } };
```

- **The sun has a direction and no place.** `direction` is where the shadows fall, in degrees on the ground, from 0 to below 360: 0 is to the right, 90 is towards the viewer. `rise` is how high it stands, from 15 to 80 degrees. Its placement only says where the editor shows its mark. Its opacity is its strength, as for the lamp. It has no halo, no pool and no color, and it is never the child of a prop.
- **All its shadows fall the same way,** at the same strength near and far. A shadow is as long as the piece's height divided by the tangent of `rise`, at most 2.6 times. The outline, the foot, the horizon, the smallest thickness and the fade when it points almost to the side are as for the lamp.
- **Its shadows are always equally soft.** A piece uses the softest of its four outlines, about 8% of its shorter side. A frame has one outline of its own, soft by 14% of its shorter side. It is made at a quarter of the size, so that it is quick. Nothing has to be mixed while the sun turns. These numbers and the ones below are the whole reference for the look of daylight. There is no demo of it.
- **They color the paint and do not cover it,** so the ground keeps its texture. A sprite may also say `blend: "multiply"`, which gives ground × (1 − a × (1 − tint)), with a as the sprite's coverage. Both of Scenaria's drawings do exactly this, as graphics cards do. At full strength the tint is 0.48, 0.61 and 0.77, which is a cool, light shadow. The tint carries the strength and the amount, and the sprite's opacity stays at 1: for a share s of the full shadow, each color of the tint is M = 1 − s × (1 − its full value). Where two shadows fade into each other, one gets M to the power of its weight and the other M to the power of the rest. So together they give exactly M wherever both cover the ground fully, also at full strength. At a soft edge where both lie, the ground can be about 6 of 255 darker for a moment, and at most 7 with rounding. That is accepted, because it cannot be seen.
- **The soft patch under a piece is drawn the same way,** and scales with the sun's strength and the amount. A frame has no patch, because it would close the gap between its legs.
- **A scene has at most one lamp and one sun,** for a day look and a night look. If both are on, the sun casts the shadows, and the lamp keeps its halo and its pool. So a piece never has two. A look's `light` belongs to the lamp and its `sun` to the sun. Each is refused without its own kind and goes away with it.
- **`amount` is how strong a piece's shadow from the light is,** from 0 to 1, for both forms of light. It scales the shadow and the patch. 0 is no shadow while a light is on. When none is on, the piece shows its own shadow, whatever the amount.
- **A frame may take the light too,** from the sun and from the lamp, and its own shadow is hidden as a prop's is. It counts as solid: every hole that its outline encloses is filled, or light would shine through the reels. What is open to the outside, such as the gap between its legs, stays open. Its pivot is not where it stands, so its foot is stored with the choice, for each picture that it shows, in pixels of that picture. Scenaria finds the foot with the same code as for a prop. A picture without a foot casts nothing, and the frame keeps its own shadow there. A frame that hangs in the air should stay on **From the picture**.

**Known limits.** Where two shadows from the sun lie over each other, the ground gets darker, and in nature it does not. A frame that is open at a side lets light through there. The sun that is painted in the concept can stand elsewhere, so the user sets the direction to match it.

### Night

One value turns a scene dark and lets its lamp carry the picture. [Slice 6d of Scenaria's plan](scenaria-whole-game.md#slice-6d-turn-a-scene-to-night) builds it.

```ts
type BuiltScene = { /* ... */ night?: { amount: number; tint: Color; reels: number } };   // the last field
```

`amount` is above 0 and at most 1. `reels` is from 0 to 1. A scene by day has no `night`, and then nothing here is drawn. Every number below is a start and stands in one place in the shared code. f(t) = t²(3 − 2t), with t held within 0 and 1.

- **It is two soft sheets, both drawn with `multiply`.** `drawScene` returns them as sprites of the kind `lightEffect`, so a click never lands on them, and the shared code makes their pixels like those of the other effects.
  - **The front sheet** lies over the finished scene, before the lamp's halo. It holds the light for everything that stands in front.
  - **The back sheet** lies over the background, after the shadows and the pool on the ground and before the first piece. At each point it is the background's light divided by the light for a piece, which is never more than 1, and 1 where that light is 0. So a piece near the lamp is lit and the sky behind it is not, with no mask and no new kind of drawing. It comes right after the background and its shadows, also when no piece shows. When the background is hidden or the scene has no lamp, there is no back sheet.
- **Each sheet is a small picture,** at an eighth of the layout's size, rounded, and at least one pixel each way. When `0.03 × reach` is below the coarse cell width, only the lamp's affected footprint (covering the lamp circle `1.3 × reach + 8` and, as a separate band when disjoint, the displaced ground pool `1.3 × reach × depth + 8`) uses a localized patch across `nightBack`, `nightFront`, and `shadowFloor` with a 1-texel interior gutter clipped to `bounds`: where `0.03 × reach < 1`, the patch snaps to integer layout-pixel edges at exact `1 px` centers so `nightBack` ratios do not interpolate across steep gradients while reel brightness evaluates the global coarse field directly at pixel centers; where `0.03 × reach ≥ 1` and below the coarse cell width, the patch snaps to global eighth-scale cell edges using odd subdivisions (`subdiv` in `{3, 5, 7}`) so every global sample center stays aligned and moving the lamp never shifts reel edges. The pixel (i, j) holds the light at the point (originX + ((i + 0.5) ÷ columns) × width, originY + ((j + 0.5) ÷ rows) × height) of the layout. Both drawings stretch it smoothly over its region. It is never stored. It changes only when the night, the lamp, the ground or the reels do. The browser frees the old one when it draws a new one.
- **Without a lamp each color of the light is** b = 1 − `amount` × (1 − `tint`). The tint starts at `#263666`.
- **The lamp gives back** (1 − b) × share × `strength` × w, and the sum is at most 1, which is the color as painted. w is 0.1 + 0.9 × the lamp's own color. There are three shares, for a point (x, y) of the layout:
  - **On a piece:** 1 − f(distance from the lamp ÷ (1.3 × `reach`)).
  - **The small glow:** 0.55 × (1 − f(distance from the lamp ÷ (0.22 × `reach`))).
  - **On the ground,** for y below `ground.top`: f((y − top) ÷ a tenth of the layout's height) × (1 − f(d ÷ 1.3)), times the same fade as the pool, so a moon lights no ground. With the lamp's spot at (x₀, y₀), d is the length of ((x − x₀) ÷ `reach`, (y − y₀) ÷ r). r is `reach` × `depth` towards the viewer. Away from the viewer it is the same, but at most y₀ − top.
- **The background gets** the larger of the ground's share and the small glow. **A piece gets** the largest of all three.
- **The reels stay brighter:** inside the opening each value v of the front sheet becomes v + (1 − v) × `reels` × f((i + 6) ÷ 16). i is how far the point lies inside the edge of the opening, in pixels of a layout whose shorter side is 672. The opening is where the reels stand in the layout that is drawn, also when they are moved or scaled. Hidden reels have none. The back sheet leaves this step out.
- **The lamp's shadows take away only the lamp's light at full night.** They are drawn with `multiply`, by the rule for steps of [Daylight](#daylight). For each color, T is `amount` × b ÷ the background's light at the piece's foot, where the quotient is at most 1, and 1 where that light is 0. A shadow with the share s, after its fade at the horizon, is M = 1 − s × (1 − T). Each of its drawn parts gets M to the power of its weight, so a change of softness or direction never makes it darker. Because a shadow cast from a lit foot can reach into darker ground outside the lamp's reach—or overlap another piece's shadow—applying a single foot-based M across the whole silhouette would otherwise darken pixels below the ambient night floor. Both drawings therefore clamp the combined night lamp shadow factor at every point (x, y) to at least T(x, y) = min(1, `amount` × b ÷ the background's light at (x, y)) using a small `shadowFloor` sheet (`lighten` / max), so at full night no projected or overlapping shadow is ever darker than the night around it and it is gone where the lamp does not reach. Towards day T goes to 0, which is the black of [Slice 9](#a-light-in-the-scene). The small dark patch at a foot stays as in Slice 9.
- **The sun's shadows fade out,** with its patch at each foot, because its strength is multiplied by 1 − `amount`. At full night neither is drawn. A sun that is on still keeps each `lit` piece's own shadow away at full night, so no painted shadow comes back. In a scene with both lights, both cast shadows while it is neither day nor full night. The share of the lamp's shadows and of its patch at a foot is multiplied by `amount` to the power of 0.7. So by day only the sun casts them, as in [Daylight](#daylight), and at full night only the lamp does. Neither is drawn twice at full strength: in between, the two weights add up to 1.13 at most.
- **The lamp's own effects:** its additive pool fades with 1 − `amount`, because the sheets have their own. The halo's strength goes from 0.8 to 0.8 − 0.25 × `amount`, and the limit of its width, two thirds of the reach, is multiplied by 1 − 0.6 × `amount`, so that it does not light the sky.
- **`{ lighting: false }` leaves the night out too.** A piece that is shown alone, a measurement and a movement are by day. `drawScene` takes a night as an option for a drag, like the ground. It checks that value alone and not the whole scene again. The option can also say that it is day, for a scene that has a night stored. With a night in the option the scene is drawn smoothly, as with a stored one.
- **A scene with a night is drawn [smoothly](#drawing),** also in the worker, whose other way of drawing knows no `multiply`. Where the background is hidden or does not reach, both drawings must show the same.

**Known limits.** The front sheet does not know how far in front a piece stands. So every piece is lit by its distance in the picture, as an area and not as a body. A thing that is painted in the background gets the background's light, such as a pole. A sun or a shadow that is painted in the picture stays. Everything in the scene gets darker, also a logo.

### How a scene is drawn, in words

A small picture that is made later, such as a coin or a splash, has to look as if it belonged to the scene. Scenaria already describes in words how a game's symbols are painted. So the scene can carry those words, and nobody has to write them again.

```ts
type BuiltScene = {
  // ...after every field of today
  art?: { style: string; line?: string; form?: string; material?: string; light?: string; colors?: string };
};
```

- **The first five parts are those of Scenaria's symbols,** with the same names. `line` says whether things have an outline and which. `light` also holds the contrast. `colors` is the one of Scenaria's game plan. Each of the six is a text of 1 to 240 characters without spaces at its ends.
- **Only `style` is required,** because an older game may have only one short phrase such as "Soft felt applique". A part that nobody described is left out and never guessed.
- **Parts and not one text,** because a reader may have to leave one out. A burst whose transparency comes from its brightness cannot have a dark outline.
- **It is a description and not a rule.** Nothing is drawn from it, so a scene with and without it looks the same. A reader that makes no pictures ignores it.
- **It names no artist, studio, game or film.** It goes into a game's folder with the scene, where players can read it.
- **A sample picture needs no field.** The scene already holds its pictures.

### Drawing

- `drawScene(scene, offset, { layout, look })` draws any combination. Without the last argument it gives today's result. A portrait layout or a look that the scene does not have is an error that names it.
- **What a sprite says about symbols.** A sprite of kind `reels` is a symbol, and `stored` marks one with a stored picture. A symbol's shadow has the new kind `symbolShadow`. It carries the reels' id and the same mask, so it is cut, hidden and shown alone with them. It is not a cell, and a click never lands on it.
- `drawScene` also returns the cells of the grid. Today Mechanaria and the motion library find the cells by looking at the symbols' sprites, and that stops working when a symbol is smaller than its cell.
- **Smooth drawing.** Both of Scenaria's drawings pick the nearest pixel today. A symbol painted at 300 pixels and shown at 120 would look jagged. In a scene with a portrait layout, symbols, looks, a [night](#night) or a light, also one that is off, pictures are drawn smoothly. A scene with none of these is drawn exactly as before.
- **Smooth means the same steps everywhere,** the ones that Mechanaria's graphics already take. Colors are first multiplied by their transparency, so that edges do not turn dark. A picture that shrinks is halved as often as needed, and the two nearest sizes are mixed. In a trial with a hard-edged picture, two drawings that took these steps were at most 1 of 255 apart. A plain average of the pixels was up to 95 apart, so it cannot stand in.
- **The limit for two drawings of one smooth scene:** no color is more than 8 of 255 apart, and the average is at most 1. It is measured on the whole game of Slice 1, whose pieces have a clear border, because graphics cards draw the outer edge of a picture in their own way. One kind of pixel is left out of the first number: a pixel whose center lies within 1/16 of a pixel of the outer edge of a picture that is drawn there. A graphics card rounds the corners of a picture to about that step, so it may count such a pixel in or out. The average includes every pixel.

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

- **A rollback is free until the first scene with new parts is stored.** After that it must not go past the first release with Slices 1 to 4, which reads, draws and keeps every part. Slice 3 merged last, so that release is commit `979f37798fb9fef458d0a2215a5e005f8d426eb7` (#792). A revert of Slices 1 to 4 on `main` is a rollback too.
- **Before anything writes a new part,** each of these runs that release or a later one: the hosted app, the hosted worker, which [runs from its own copy](../../apps/scenaria/AGENTS.md#deployment) that no deployment replaces, and each local Scenaria with its worker. The first slice that writes one, in Scenaria's whole-game plan or in Animatica's [Slice 18](animatica-studio.md#slice-18-let-scenaria-save-animations), has this list as its gate. Updating the hosted worker is a server step that needs the owner's word.
- **A light has the same rule with a later release.** Once a scene with a light, `lit` or `ground` is stored, a rollback must not go past the release that has Slice 9, Slice 9b and [Slice 6a of Scenaria's plan](scenaria-whole-game.md#slice-6a-a-light-that-casts-the-shadows). Slice 6a stores new kinds of edits, and an older release cannot read them in a backup. Everything in the list above needs that release first. A scene with a [night](#night) needs the release with Slice 6d of that plan in the same way, and the edits of Slices 6b and 6c need theirs. No lasting project holds a light or a night before Slice 6e there turns them on.
- **The words on how a scene is drawn have the same rule.** Once a scene or an edit with `art` is stored, a rollback must not go past the release with [Slice 11](#slice-11-every-app-keeps-how-a-scene-is-drawn). Everything in the list above needs that release first.
- **Rows of their own height have the same rule.** Once a scene or an edit with `rowScale` is stored in a project, a rollback must not go past the release with [Slice 12](#slice-12-rows-of-their-own-height-in-portrait). Everything in the list above needs that release first. An older reader refuses such a scene as a whole and never draws it with the wrong rows. Until a later slice gives Scenaria a control for it, only game folders outside Scenaria's projects hold one.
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

- **Slices 1 to 4** are merged. Animatica's [Slice 7a](animatica-foundation.md#slice-7a-check-animations-against-their-scene) no longer waits for this plan, and the owner ended its hold on Dec 28, 2026.
- **Released (Decision 13):** Slices 5, 5a, 6 and 7, one after the other, because each changes Mechanaria's stage. Slice 8 follows Slice 6. **So that the first real game is played soon,** [its plan](mechanaria-play-a-game.md#what-can-start-together) goes in between: its Slice 3 beside or after Slice 5a, its Slices 2, 3a and 4 after Slice 6, and then Slices 7 and 8 here.
- **Slice 9 is released.** It starts after Slice 6 of Scenaria's whole-game plan, because both change how edits are kept. Slice 9b follows it, then Slice 6a there. Only those and Slices 9a and 10 here wait for it. Slice 10 does not wait for Slice 9a.
- **Slices 11 and 11a** wait for the full screen work of January, and nothing waits for them.
- **Slice 12** starts at once, and Slice 12a right after it. Slice 12a builds on [reels that open](mechanaria-play-a-game.md#reels-that-open) with their clips, which are merged (#980, #987, #992). It can begin on top of Slice 12 before that one is merged. It changes Mechanaria's stage, so whatever else changes the stage at that time rebases.
- **Scenaria's whole-game plan** can be written now. Its picture making needs only Slice 1. Its first stored scene needs Slices 3 and 4 and the list above.
- **[Scenaria's shared interface](scenaria-shared-ui.md) Slices 2 to 6** own `apps/scenaria/studio`, `libs/scenaria/ui` and the existing files in `apps/scenaria/tests`. No slice here edits those. New tests are new files. Three things in the studio are left for Scenaria's whole-game plan. The spin preview passes no symbol list to `reelLength`. A redesign is still offered for pieces that Slice 4 protects. And `Canvas.tsx` drops the portrait layout from the scene that it draws during a drag, which would switch smooth drawing off. Until that plan stores a scene with new parts, none of them can show.

Every slice merges on green (Decision 9). The plan format would propose `after testing` for a slice with a risk, and the owner's words win. A slice with something new to see still gives the owner a preview or captures.

## Slices

### Slice 1: The format

- **Status:** merged in #772
- **Merge:** on green
- **Risk:** data, shared protocol
- **Touches:** `libs/shared/scene/**`, `libs/scenaria/refinements/index.ts`

A scene can hold every part in [The format](#the-format), and every scene of today reads and is written byte for byte as before. The made-up whole game, `fixtures/whole-game.json`, has all of the new parts.

Rules:

- A new field comes after all existing fields of its object, so that a scene without it is stored as before.
- A shadow or glow with its own picture is a separate shape, with `assetId` and `variantId` together. `castBy` is allowed only outside a prop. It names a prop, background, frame, foreground or panel, and drawing ignores it.
- `libs/shared/scene/test-support/frozen-schema.ts` is a frozen copy of the schema from before this slice. Only tests use it, to show what an older release refuses. It never ships and never changes.
- `pocket-table.json` and its reference picture do not change.

### Slice 2: One drawing for layouts, looks and symbols

- **Status:** merged in #781
- **Merge:** on green
- **Depends on:** Slice 1
- **Risk:** shared protocol
- **Touches:** `libs/shared/scene/**`, `libs/shared/motion/src/place-layout.ts`, `libs/shared/motion/src/place.test.ts`, `libs/mechanaria/engine/frontend/src/scene/**`

`drawScene` says where every picture goes, for each layout and look, and Scenaria, Animatica and Mechanaria take it from there. `sceneWarnings` lists what a look or a portrait layout still lacks.

Rules:

- `drawScene` returns `{ nodes, sprites, cells, smooth }`. Read the grid's cells from `cells`, never from the symbols' sprites. They are in scene coordinates.
- `smooth` is true when the scene has a portrait layout, symbols or looks. Code that passes on only the sprites must pass on `smooth` too.
- A sprite of kind `reels` is a symbol, and `stored: true` marks one with a stored picture. All `symbolShadow` sprites come before all symbols, with the reels' id and mask.
- In both layouts the reels' coordinates are landscape pixels, minus the corner of the landscape safe area, and the mask keeps the landscape size.
- A tint colors a picture only when that picture does not come from the look itself. A symbol's own tint in a look wins over the tint of the reels.

### Slice 3: Scenaria draws the new parts

- **Status:** merged in #792
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `libs/scenaria/scene/composite.ts`, `libs/scenaria/scene/drawing.ts`, `libs/scenaria/scene/reels.ts`, `libs/scenaria/renderer/**`, `apps/scenaria/worker/build-art.ts`, `libs/shared/scene/fixtures/**`, `libs/shared/scene/README.md`, `apps/scenaria/tests/whole-game-drawing.test.ts`, `apps/scenaria/tests/browser/whole-game.spec.ts`, `apps/scenaria/tests/browser/whole-game-page.ts`, `scripts/ci/scenaria-browser-times.json`

Scenaria's two drawings, the browser's and the worker's, show a whole game in each layout and look, and agree with each other within the [limit](#drawing). Four reference pictures of the whole game record the result.

Rules:

- `composite`, `renderBuild` and `sceneView` take the layout and the look, or `smooth`, as optional last arguments. Without them they give today's result.
- A scene without new parts takes the released code in drawing and in picking, so every byte and every click stays the same. Only a smooth scene uses `cells` for a click.
- The mask's own edge is never smoothed. Symbols and their shadows are drawn together first, and the mask cuts the result once.
- `checkReels` checks only how the mask cuts the cells. It uses a built-in shape for each listed symbol and needs no picture. Sprites that are passed to it must be built-in shapes.
- `libs/shared/scene/fixtures/whole-game-{landscape,landscape-bonus,portrait,portrait-bonus}.png` are the reference pictures. The worker's drawing made them, and the [library's README](../../libs/shared/scene/README.md) says how to make them again.

### Slice 4: Scenaria keeps the new parts

- **Status:** merged in #782
- **Merge:** on green
- **Depends on:** Slice 1
- **Risk:** data
- **Touches:** `libs/scenaria/scene/commands.ts`, `libs/scenaria/scene/swap.ts`, `libs/scenaria/revisions/**`, `libs/scenaria/refinements/**`, `libs/scenaria/concepts/index.ts`, `apps/scenaria/hosted/README.md`, `apps/scenaria/tests/whole-game-storage.test.ts`, `apps/scenaria/tests/whole-game-edits.test.ts`

No edit, undo, saved version, restore, split, job, backup or recovery loses or breaks a new part. What cannot be done safely is refused before anything is stored or queued.

Rules:

- Every edit command of today works on a scene with new parts, in landscape. An order that puts the overlay behind the reels is refused.
- `canChangePicture` in `libs/scenaria/scene/commands.ts` is the only check for whether one piece can get another picture. It refuses an overlay, shadow or glow, a piece with another picture for the portrait layout or a look, and a piece that owns a shadow or glow with its own picture, as its child or through `castBy`. Redesigns, comparisons, choosing a variant and restores all ask it.
- **Split again**, **Compare splits** and split corrections keep the scene's symbols, with their pictures, and its animation. They are refused when the scene has a portrait layout, a look, an overlay, or a shadow or glow with its own picture. A new job is refused before it is queued.
- A restore applies the differences that an edit command can make exactly: place, size, visibility, order, pivot, tint and opacity, also on an overlay, shadow or glow. It refuses any other difference in a new part, except in `animation`. A restore keeps the current `animation`.
- A test lists every field of the format. It fails when compare and restore do not know a new one.
- Before anything writes a new part, everything in [Compatibility and rollback](#compatibility-and-rollback) is updated. The [hosting guide](../../apps/scenaria/hosted/README.md) has the list too.

### Slice 5: Mechanaria plays in portrait

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 3
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/studio/preview/**`, `apps/mechanaria/client/**`

Picked for a build by the user on Dec 28, 2026.

**Outcome** A game with a portrait layout opens in it on a portrait screen, plays there, and fills the window.

**Changes for members** None yet. Pocket Lines gets a portrait layout in Slice 6.

The slice covers:

- The reader reads both layouts. When a game opens, the stage takes the portrait one if its area is taller than wide and the scene has one. Until Slice 5a it keeps that layout, also when the window changes.
- The stage draws overlays, shadows with their own picture, and the picture that each layout names.
- **The background fills the window** by the rule in [Layouts](#layouts), in both orientations. The part of the scene outside the safe area may be cut, and the safe area never is. A press still finds the right element.
- The pictures of both layouts are loaded at the start.

**Verify** Outside the reel windows, which Slice 6 fills, the stage at rest matches the reference pictures of both layouts from Slice 3 within the [limit](#drawing), in the normal look. A round is played in the portrait layout. Tests of the fit use a window of the same shape, a wider, a taller and a square one, with a safe area in the middle, one at each edge and one that is the whole scene. Where bars remain, nothing of the scene is cut in that direction. Pocket Lines, which has one layout, is drawn exactly as before in each of them. Every existing Mechanaria test passes. The pull request has captures of the whole game at a desktop and a phone size, portrait and landscape.

### Slice 5a: Turn in the middle of a round

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 5
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/label/**`, `libs/mechanaria/modules/counter/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/studio/preview/**`, `apps/mechanaria/client/**`

Picked for a build by the user on Dec 28, 2026.

**Outcome** A game turns with the phone at any moment, and the round goes on.

**Changes for members** None yet, as in Slice 5.

The slice covers:

- **Turning never changes the round.** Nothing is asked again, no trigger runs twice, and sounds go on. How far a part has moved from rest is kept, and rest is now in the new layout. Reels keep spinning, because their own coordinates are the same in both layouts.
- **The stage remembers who hid a piece.** Today a part starts with the visibility of its layout and then forgets where that came from. After a turn, a piece that the game showed or hid stays as the game left it. Every other piece takes the visibility of the new layout.
- The stage tells modules when boxes have changed. Label, counter and win highlight keep a box from their start, so they place their drawing again. The stage's stand-in for tests does the same.
- Presses land on the element that is under the finger after the turn.

**Verify** A browser test turns the page at rest, in a spin, while a reel lands, during a win count and while the answer of the server is on its way, and finds the same round, model and sounds as without a turn. Two turns within one frame end in the right layout. A piece that is visible in one layout only is turned untouched, after the game hid it and after the game showed it, and a snap then agrees with the model. At rest after a turn, the stage equals one that opened in that layout. The pull request has a short clip of a turn in a spin.

### Slice 6: Symbol pictures on moving reels

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 5a, animatica-foundation/11a
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/reel-set/**`, `libs/mechanaria/games/pocket-lines/**`, `libs/mechanaria/studio/**`, `apps/mechanaria/client/**`

Picked for a build by the user on Dec 28, 2026.

**Outcome** Pocket Lines shows its symbols as pictures with shadows, spins them, and plays in both layouts.

**Changes for members** The demo's cherry and lemon are pictures instead of shapes with a name on them. Before the first spin, the reels show symbols and not empty cells. On a portrait phone the demo fills the screen. In a landscape window of another shape than 16:9, its background fills more of the window and the game is drawn up to 11% larger.

The slice covers:

- A stage part can show a symbol of the scene, with its shadow, at the size that the format gives it. Copies of one symbol share one texture.
- **Before the first round the reels show the scene's grid at rest,** until the first result takes its place. Today they show empty cells. A round that is taken up again shows its own grid.
- The Symbols module uses pictures when the scene lists the symbol, and its simple shape with a name otherwise. The game check no longer reports the shapes as drawn by code when every symbol of the math has a picture. It warns about each one that has none.
- The shadows of all reels are behind the symbols of all reels, also while the reels move at different speeds. The mask cuts both. The overlay stays still in front of them.
- **Pocket Lines' own scene,** which it has from [animatica-foundation Slice 11a](animatica-foundation.md#slice-11a-give-pocket-lines-a-scene-of-its-own), gets two symbol pictures, their shadows, and a portrait layout. The shared fixture does not change. The grid at rest names the game's own symbols.

Foundation [Slice 13](animatica-foundation.md#slice-13-animated-symbols-on-the-reels) adds the clips later.

**Verify** A new player sees the grid at rest, and Pocket Lines' own holds no win. A player who comes back in the middle of a round sees that round. Tests cover a symbol with and without a picture in one grid, a symbol that is not in the grid at rest, a dot in an id, the same symbol in five cells, a picture that is not square, and a cell without a symbol. A browser test spins the whole game with nine windows and finds no symbol pixel outside them at ten moments, and the overlay unchanged. At rest the whole game matches its reference pictures within the [limit](#drawing), now with its symbols. The pull request has captures and a short clip of a spin and a win, landscape and portrait, and a local preview for the owner.

### Slice 7: Switch to the bonus look

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 6, mechanaria-play-a-game/3a
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/studio/**`, `apps/mechanaria/client/**`, `libs/mechanaria/games/sample-six/**`

Picked for a build by the user on Dec 28, 2026.

**Outcome** An orchestration, which is a game's list of what happens when, can put a scene into another look and back.

**Changes for members** None. Pocket Lines has one mode and no bonus.

The slice covers:

- A stage trigger that names a scene and a look, or no look for the normal one, and an event that says it is done. It switches at once. A clip or an effect in front of it can hide the moment.
- Pictures, tints and symbols change in place. Layout, places, running motions, spins and sounds go on.
- A snap treats the look as it treats the list of scenes on stage, so both agree with each other.
- The game check refuses a look that the scene does not have, and shows the list from `sceneWarnings`.
- The pictures of every look are loaded at the start.
- **The special moment of a [game from finished pictures](mechanaria-play-a-game.md) changes the look,** and goes back at the end of the round. Its command wires this into `game.json`, and Sample Six is made again. The announcement stays. If [the first real game](mechanaria-play-a-game.md#slice-4-play-one-of-the-trials-games) is already made, it is made again outside the repository, and its preview starts again.
- **The list of pictures can name a second picture for the frame and for each piece,** beside the second background it can name today. Lists without them stay valid. A second frame must have the same size and the same hole as the first, or the command stops and names the place. A piece with a second picture keeps its place. What has no second picture stays as it is, or takes the tint when the list names no second picture at all.

**Verify** Sample Six's `feature` changes to the second look and back in the browser, in both layouts, also when the page is loaded again in the middle of the round. A line win never changes the look. Sample Six's second look has another background, frame and one piece, and the other piece stays. A second frame with another hole is refused. The same list gives the same folder, byte for byte. Tests switch at rest, during a spin, while a prop moves, twice in a row, and right before a turn of the screen. The whole game at rest matches all four reference pictures within the [limit](#drawing). A symbol with its own bonus picture is not tinted, and its neighbors are. An unknown look is an error in the check, and in a running game the trigger finishes at once with a report, so that a round never hangs. The pull request has captures of both looks in both layouts.

### Slice 8: Reels show every symbol as they spin

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/reel-set/**`, `apps/mechanaria/client/**`

Picked for a build by the user on Dec 28, 2026.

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

### Slice 9: A light in the scene

- **Status:** merged in #837
- **Merge:** on green
- **Depends on:** Slice 3, Slice 4, scenaria-whole-game/6
- **Risk:** shared protocol, data
- **Touches:** `libs/shared/scene/**`, `libs/shared/motion/**`, `libs/scenaria/contracts/scene.ts`, `libs/scenaria/scene/**`, `libs/scenaria/renderer/**`, `libs/scenaria/revisions/**`, `libs/scenaria/refinements/**`, `libs/scenaria/splits/repair-request.ts`, `apps/scenaria/worker/build-art.ts`, `apps/scenaria/tools/**`, `apps/scenaria/hosted/README.md`, `libs/mechanaria/engine/frontend/src/scene/**`, `apps/scenaria/tests/whole-game-storage.test.ts`, `apps/scenaria/tests/scene-light.test.ts`, `apps/scenaria/tests/browser/scene-light.spec.ts`, `scripts/ci/scenaria-browser-times.json`

**Outcome** A scene can hold [a light](#a-light-in-the-scene), and Scenaria's two drawings show it the same way. **Changes for members** None. Nothing writes a light until [Slice 6a of Scenaria's plan](scenaria-whole-game.md#slice-6a-a-light-that-casts-the-shadows), and only the local app has that.

- The format, the calculation and the soft outlines made from a piece, all in the shared library. The calculation is a function of places alone. So a drag or a game can run it for every frame, without checking the whole scene again.
- The browser's drawing and the worker's, both through `drawScene`. The browser keeps the pictures it made for as long as the piece's own picture stays loaded.
- Every edit, saved version, restore, backup and recovery of today keeps a light. **Split again** and split corrections are refused by name for a scene with one, as for a look. A tint or a picture for a light in a look is refused. While `wholeGame` is off, a scene with a light, `lit` or `ground` counts as one with new parts: every edit of its light and every restore of it is refused. Until Slice 6a brings the edits for them, a restore that would change `reach`, `height`, `lit`, `ground` or a look's `light` is refused by name, whether `wholeGame` is on or off.
- Mechanaria's reader refuses a scene with a light by name until Slice 10, so that no game shows it half.
- A made-up scene of its own, `fixtures/scene-light.json`, with a carried light, four props and both layouts. The whole game and its four reference pictures do not change.

- **A page for measuring,** started by a command and never part of the app: a background of 2304 × 1344, six `lit` pieces of 500 × 800 and a light that moves by itself. It shows the time for each frame with and without the light, and for making the pictures. Its pictures are made up, so it can be opened on a phone.

**Verify** All reference pictures of today stay the same, byte for byte, and so does the stored form of every scene without a light. New reference pictures show the light left, right, in front of and behind a piece, near, far, off, in the second look and in portrait. The browser and the worker agree on each within the [limit](#drawing). A light that moves in small steps past a piece at its own depth, over its foot and through every step of softness never makes a shadow jump or pulse: no pixel changes by more than a stated amount from one step to the next. A light exactly on a foot. A prop that is turned, scaled unevenly, or inside such a group. A foot, a flame and a light's ground point above the horizon, and a shadow that would pass it. A piece without a shadow of its own, and one with its shadow outside and `castBy`. A light that goes off brings each piece's own shadow back, and the scene stays smooth. Values out of range, two lights, a light on a `lit` prop and a look's light without a light are refused by name. An older release refuses such a scene, shown with the frozen schema. The measuring page runs in the automatic browser test, which reports its times and has no limit. The limits for the owner's phone are checked in [Slice 10](#slice-10-mechanaria-shows-the-light), before a player sees a light: a frame of the moving light takes at most 16 milliseconds, of which the light takes at most 4, and making the pictures takes at most 500, once.

### Slice 9b: Daylight, and how strong a shadow is

- **Status:** merged in #839
- **Merge:** on green
- **Depends on:** Slice 9
- **Risk:** shared protocol
- **Touches:** `libs/shared/scene/**`, `libs/shared/motion/**`, `libs/scenaria/contracts/scene.ts`, `libs/scenaria/scene/**`, `libs/scenaria/renderer/**`, `libs/scenaria/revisions/**`, `libs/scenaria/concepts/**`, `libs/scenaria/splits/repair-request.ts`, `apps/scenaria/worker/build-art.ts`, `apps/scenaria/tools/**`, `apps/scenaria/hosted/README.md`, `libs/mechanaria/engine/frontend/src/scene/**`, `apps/scenaria/tests/whole-game-storage.test.ts`, `apps/scenaria/tests/scene-light.test.ts`, `apps/scenaria/tests/browser/scene-light.spec.ts`, `scripts/ci/scenaria-browser-times.json`

**Outcome** A scene can hold [a sun](#daylight) with soft, light shadows, and each piece's shadow has an amount. **Changes for members** None. Nothing writes a light before Slice 6a of Scenaria's plan.

- The sun, `lit` with its amount, the frame's shadow, a look's strength for the sun, and `multiply` in both of Scenaria's drawings.
- The form of Slice 9's `lit` goes away. Its made-up scene is changed with it. There is no reader for the old form, because no scene has it.
- What Slice 9 refuses and keeps for a lamp holds for a sun as well: edits, restores, splits, Mechanaria's reader and `wholeGame`. **Every check now asks which kind of light it is, and looks at all lights of the scene and not at the first one.** A sun's strength can be edited and restored as a lamp's can, and a color for it is refused.
- The shared calculation also takes a direction and a rise that are not stored yet, as it takes a place for the lamp, so that turning the sun does not check the whole scene again.

**Verify** The lamp's reference pictures of Slice 9 stay the same with every amount at 1. New ones show the sun from four sides, low and high, in both layouts, at amounts 0, 0.5 and 1, with a frame, and with the lamp on. The browser and the worker agree within the [limit](#drawing). A direction that turns in small steps through a full circle, and an amount that goes from 0 to 1, never make a shadow jump. No light passes through a frame's opening, and the gap between a frame's legs stays open. The paint under a shadow keeps its texture: a striped ground still shows its stripes. A look with the sun off and the lamp on, and the other way round. At full strength, two shadows that fade into each other are as dark as one where both cover the ground fully, and at most 7 of 255 darker at a soft edge. A picture of the frame without a foot, in portrait and in a look. With no light on, a piece with an amount of 0 shows its own shadow. A second sun, a sun inside a prop, a color for a sun, a foot outside its picture, a look's sun without a sun, and values out of range are refused by name. The measuring page can show the sun, with six pieces and a frame. The limits of Slice 9 are for it too, and Slice 10 checks them.

### Slice 9a: Shading for a piece or a symbol

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 9, scenaria-whole-game/6a
- **Risk:** shared protocol, data
- **Touches:** `libs/shared/scene/**`, `libs/scenaria/contracts/scene.ts`, `libs/scenaria/scene/**`, `libs/scenaria/renderer/**`, `libs/scenaria/revisions/**`, `apps/scenaria/worker/build-art.ts`, `apps/scenaria/studio/scene/**`, `apps/scenaria/hosted/README.md`, `libs/mechanaria/engine/frontend/src/scene/**`, `apps/scenaria/tests/**`

**Outcome** The user can give one piece or one symbol a rounded look that follows the light (Decision 11). **Changes for members** None on the live site.

- **An optional amount from 0 to 1,** on a prop and on a listed symbol. Without it, nothing is shaded, so it is 0 at the start. Scenaria shows it as a slider, **Shading**, beside **Shadow**, and for a symbol in the list of symbols. It never turns on by itself, and there is no button for all pieces.
- **The way it is drawn is chosen first,** by a small trial in the shared library. The demo works out a rounded surface from a picture's outline. The trial shows it at three amounts on a piece and on dark symbols, and says what it costs for each frame, also on reels that spin. If it needs a new way to draw, both of Scenaria's drawings get it, within the [limit](#drawing).
- It is a new part of the format, so [the rule for a rollback](#compatibility-and-rollback) holds for it with its own release.

**Verify** An amount of 0 and no amount give the same picture, byte for byte. A piece and a symbol at three amounts, with the light on each side, in both drawings. A symbol keeps its shading while the reel spins, and it does not flicker. Undo, restore, backup and recovery keep the amount. The measuring page can show a shaded piece, so that it can be checked against the limits of Slice 9 on the owner's phone before a game shows shading.

### Slice 10: Mechanaria shows the light

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 5, Slice 7, Slice 9, Slice 9b
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/studio/preview/**`, `apps/mechanaria/client/**`

**Outcome** A game shows its scene's light as Scenaria does, also while the light or a piece moves. **Changes for members** None yet. No game has a light.

- The stage draws what the shared library gives it, with the pictures that it makes. That includes the [night](#night), if Slice 6d of Scenaria's plan is merged by then. It lies under the boxes and the counting of a win, and under the buttons. A light or a piece that a module moves brings its shadows along in the same frame. A change of look changes the light too.
- **It merges only after the check on the owner's phone.** The measuring page of Slices 9 and 9b keeps the limits of Slice 9 there, once with a lamp and once with a sun: at most 16 milliseconds for a frame, of which the light takes at most 4, and at most 500 once for making the pictures. If it does not, the pull request says what was measured, and no game shows a light. Until then only Scenaria's local app on a computer draws one ([Decision 34 there](scenaria-whole-game.md#decisions)).
- This opens the way for a lantern that swings in a bonus round. The clip for that is Animatica's.

**Verify** The scenes of Slices 9 and 9b match their reference pictures within the [limit](#drawing). A piece and a light move at once, and a snap lands in the same picture as the way there. A turn of the screen and a change of look in the middle of it. In the game itself, the time for each frame on the owner's phone keeps the same limits, with a lamp and with a sun, and also at night if Slice 6d of Scenaria's plan is merged. Then the night's reference pictures count too. The pull request has a short clip.

### Slice 11: Every app keeps how a scene is drawn

- **Status:** proposed
- **Merge:** on green
- **Depends on:** mechanaria-full-screen-demo/4
- **Risk:** data
- **Touches:** `libs/shared/scene/**`, `libs/scenaria/**`, `apps/scenaria/**`, `apps/animatica/**`, `docs/plans/shared-scene-format.md`

**Outcome** A scene can hold [the words on how it is drawn](#how-a-scene-is-drawn-in-words), and no app loses or refuses them. **Changes for members** None. Nothing writes them yet.

- **The shared format gets the field,** last in its object. Mechanaria needs no other change.
- **Scenaria's edit that brings symbols into a scene can carry the words.** Without them in the edit, the scene keeps what it has, so a new size or grid of the symbols changes no words. The edit can also take them away, which undo needs.
- **Undo, comparing and restoring versions treat them like the symbols they came with.** Backup, recovery, the copy into a game's folder and a new split keep them.
- Scenaria's hosted guide names this release as the oldest one that a rollback may reach after the first such scene.

**Verify** A scene without the field is stored byte for byte as before, and every product opens it. One with only `style` and one with all parts go through Scenaria, a game's folder, Animatica and Mechanaria without a loss, and the picture of the scene is the same with and without. An empty part, one that is too long and an unknown one are refused by name. Each look that Scenaria allows for symbols is a valid `art`, held by a test. An edit with the words, one without, one that takes them away, undo, redo and an older version restored each leave the right words. A backup with such a scene and such edits is restored.

### Slice 11a: Animatica starts with the scene's own words

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 11, scenaria-whole-game/21a, animatica-studio/11
- **Gates:** each reader in [the list](#compatibility-and-rollback) runs a release with Slice 11
- **Risk:** data
- **Touches:** `libs/scenaria/**`, `apps/scenaria/**`, `libs/animatica/**`, `apps/animatica/**`, `docs/plans/shared-scene-format.md`

**Outcome** Small pictures that Animatica makes for a scene start with the way that scene is drawn, without asking the person to describe it. **Changes for members** None on the live site while Scenaria's new symbols are only in the local app.

- **Scenaria writes the words** when a person brings painted symbols into a scene, from the look that those symbols were painted with. The page knows it and sends it with the edit. If the chosen symbols were painted with different looks, the newest of these looks counts. If only symbols of today's scene are kept, its words stay. Undo takes the words back with the symbols. Stored scenes are not changed for it.
- **A scene that is built from a game plan** gets `style` and `colors` from it. [Slice 17 of Scenaria's plan](scenaria-whole-game.md#slice-17-open-the-scene-made-of-pieces) builds the first one, so whichever of the two slices merges second adds this. A text of the plan that is longer than 240 characters is left out, because a plan allows more. Without a style, the scene gets no words.
- **Animatica fills its box with the scene's words,** the parts joined into one text. For a burst, `line` is not among them. If the person changes the text, theirs is used from then on for this scene in this browser, and the scene stays as it is.
- **Pictures that exist are never made again by themselves,** whichever words change. If the scene's words change after the person wrote their own, Animatica says so and keeps the person's. A scene without words asks the person, as before.

**Verify** Bringing symbols in, bringing others in, a mix of two looks, only kept ones, a new size alone, undo and redo each leave the right words in the scene. In Animatica: the box with the scene's words, with the person's own, after a reload, and after the scene changed. The box for a burst has no outline in it. One coin and one burst are made on Desktop for two scenes that are drawn in different ways, and laid beside them for the owner to see.

### Slice 12: Rows of their own height in portrait

- **Status:** authorized on Jan 1, 2027
- **Merge:** on green
- **Risk:** data
- **Touches:** `libs/shared/scene/**`, `libs/scenaria/**`, `apps/scenaria/tests/**`, `apps/scenaria/hosted/README.md`, `apps/animatica/**`, `libs/mechanaria/engine/frontend/src/scene/**`, `docs/plans/shared-scene-format.md`

**Outcome** A scene can say that its rows stand further apart, or closer, in portrait than in landscape. Scenaria and Animatica show it and never lose it. **Changes for members** None. Nothing in an app writes it yet. The merge deploys Scenaria, and nothing looks different there.

- **The format gets one number, `layouts.portrait.rowScale`,** with the meaning and the limits in [Layouts](#layouts). It is optional and comes last in its object. Nothing else joins: no number for the columns, no gaps, no size of a symbol for one layout.
- **One function in the shared library gives the grid of a layout.** `drawScene` uses it for the cells, the symbols, what cuts them, the light and the night. So do the other places that read `grid.opening` for a portrait picture, such as `reelGridSpan` in Scenaria's layout standard and the fallback for a missing mask in Animatica's live picture. Without the number it gives the scene's own grid, unchanged.
- **The height that comes out is exact and not rounded.** Only the stored opening is in whole pixels, so the functions that draw the cells take a height with a fraction.
- **Scenaria keeps the number through everything:** each edit of today, undo and redo, backup, recovery and the copy into a game's folder. Comparing two versions sees it, and restoring one brings back the number that it had, or none. There is no control for it.
- **Mechanaria refuses a scene with the number by name,** as it does a light, until [Slice 12a](#slice-12a-mechanaria-plays-rows-of-their-own-height). So it never shows half of it.

**Verify** Scenes without the number, among them every scene file in the repository: the same bytes after opening and saving in Scenaria and in Animatica, and the same picture in every pixel, in both layouts. A test holds a copy of the portrait layout's schema from before this slice: it takes a scene without the number and refuses the same one with it. 0.5, 1 and 2 are taken. Less, more, zero and text are refused by name. With 1, the picture equals the one without it, also in a scene with a mask picture. With 1.25, in an opening whose new height is not a whole number, with a symbol that the height of its cell held small, with and without a mask picture, and with a portrait safe area that does not start at 0: every cell stands where the rule puts it, symbols keep their proportions, landscape is the same as without the number, and Scenaria and Animatica match the reference picture within the [limit](#drawing), also with a light and with a night. Through Scenaria: each kind of edit, undo and redo, a version restored that differs in the number alone, one without it and one with a mask picture, a backup restored, and the copy into a game's folder. Mechanaria's refusal names the number.

### Slice 12a: Mechanaria plays rows of their own height

- **Status:** authorized on Jan 1, 2027
- **Merge:** on green
- **Depends on:** Slice 12
- **Touches:** `libs/mechanaria/**`, `apps/mechanaria/**`, `docs/plans/shared-scene-format.md`

**Outcome** A game whose scene has the number plays in portrait with its own row height, and rotates at any moment. **Changes for members** None. No game in the repository has the number.

- **Everything on the reels uses the grid of the layout that is shown.** Today most of it is measured once, in landscape: the rectangle that cuts the reels, the cells and the middles of the symbols in them, the dark sheet, the lit symbols and the boxes of a win, the tall pictures of open reels and their clips, the clips on symbols, and the height of a row that turns the reels' travel into pixels. The stage's stand-in for tests and the check of what the graphics card holds do the same.
- **Both layouts share the pictures.** Each layout has its own sizes and places for symbols, their glow and their smeared copies, so a symbol that is larger in portrait does not shrink as it starts to blur. A strip gets as many more symbols above and below as the layout that needs more of them. Nothing new is made in a round or at a rotation.
- **A rotation changes all of it at once,** before anything is drawn and before clips are placed again. How far a reel has traveled is already counted in rows. So each symbol stands between the same two places as before, and the reel stops at the same moment on the same symbols. The moments of a wave that has begun stay as they were.
- **A tall picture needs the shape of its layout,** one cell wide and all rows high. So a game with the number gives its tall pictures a portrait picture of their own, as it can today. Without one, the landscape picture is fitted in as today and leaves a gap. Mechanaria's instructions say so.
- **Two cases are still refused by name:** the number in a scene with a mask picture for the reels, and in one with symbols that have no picture. No game needs them today.
- **If this slice is not merged by the end of January 5, 2027,** the first game with reels that open keeps the spacing of today, and the slice goes on without a date. The shared interface over a game and the keys after a click go first.

**Verify** With a copy of the sample game with reels that open, without its mask picture and with 1.25, and once more with 0.8 and a portrait safe area that does not start at 0. At rest in both layouts it matches the picture that the shared library draws, within the [limit](#drawing). In portrait: a spin with its blur, a win in both styles, a small return, and one and three open reels with and without clips. Each of these is rotated in its middle, from either layout, and then equals one that opened in the other layout and came to the same moment: the cells, what cuts them, the dark sheet, the lit symbols and the open reels. A wave that is rotated in its middle goes on without a jump and ends in the right cells. A press, a reload and lost graphics in portrait. Counted: no texture is made and none uploaded in the first portrait spin, the first portrait win and a rotation in a round. The two refusals. Every game in the repository plays and looks as before. The speed check and the [layer budget](mechanaria-full-screen-demo.md#what-a-picture-may-cost) hold for the copy. The pull request has pictures of it in both layouts, with and without the number, and a clip of a rotation in the middle of a spin.

## Later

None of these is authorized here.

- **A control for the height of the rows in portrait** in Scenaria, and a mask picture for them.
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
- **A shadow recipe in the format.** Every reader would need the same blur, and the method is not settled (Decision 4). A light (Slice 9) is no recipe: a piece only says whether it takes its shadow from it, and shared code makes the soft pictures once, so no reader blurs anything.
- **A list of lights.** Two lights that both cast give two shadows for each piece and double the work for each frame. So there is one lamp and one sun, and only one of them casts at a time.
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
