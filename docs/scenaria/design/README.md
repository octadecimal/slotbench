# Scenaria design brief

**19–20 December 2026 · Brainstorming and feasibility**

Scenaria turns a prompt into a scene that an artist can direct in conversation
and edit on a canvas. Slot games are the first use case. Emotiona owns game
math. Scenaria owns visual composition. The game engine supplies live behavior.
Dated decisions and studies below keep the earlier name, Scenerra.

See the [planning index](../../plans.md) for proposed work. The owner chose the
product direction below in the 19–20 December brainstorm and workspace
reviews. The first milestone is
narrower than the full product. The studies authorize design exploration only.
Formal planning, implementation and publication remain separate decisions.

**A change on 25 and 26 December 2026.** New scenes will be split from the
approved concept instead of painted layer by layer (D15). This changed D9,
D15, D17, D31, D33, D41 and D47. Each names the owner's own decisions by their
number in the [layers plan](../../plans/concept-layers.md#decisions), and
marks separately what the owner approved by merging
[that plan](https://github.com/octadecimal/slotbench/pull/690). D1, D22, D32
and D68 now say which scenes they describe, as the same plan sets out.

- A **three-layer scene** is split from its concept.
- A **scene with props** has separate foreground objects, each painted from
  words. The hosted app keeps building these until its split settings are
  switched on, and saved ones stay valid.

The design is adopted before the app changes. The local app also builds scenes
with props until
[Slice 8 of the layers plan](../../plans/concept-layers.md#slice-8-build-scenes-from-the-concept)
merges.

## Scene lighting demo

Scene lighting is optional in the local lighting demo. Add a lamp or sun from
the Layers panel, then choose which pieces take their shadows from it. A prop
can carry the lamp, and the user can tie or untie a lamp and prop at any time
using **Moves with**, **Untie**, **Tie them together** (when the flame lies
on a visible prop), or **Tie the lamp to it**. A tied lamp keeps its canvas
mark and moves together with its prop on pointer drag, touch drag, or arrow
keys, while a standalone lamp moves on its own and the sun turns with the
Direction dial. Select Background to adjust the ground line and flatness. Each
drag or tie/untie makes one undoable edit. When a lamp is selected, a ground
ring with a dashed line shows where it lights the ground; dragging the ring
or pressing **Put it on the ground** sets **Height above the ground** (clamped
to at least 3% of the layout height), while dragging a hanging or standalone
lamp keeps its ground spot lit in one atomic edit. At phone widths (`390px`),
a picture strip stays visible above the Inspector for dragging the ring. In
**Night**, one **Day to night** slider darkens and cools the scene while the
lamp restores painted colors on the ground and nearby pieces, leaving the sky
dark above the ground. **Keep the reels bright** (default 50%), **Color of the
night**, **Soft shadows from the lamp**, and **Back to day** appear above Day.
What Night cannot do: a sun painted in the picture becomes a pale disc and stays
there, painted daylight shadows stay, a logo gets darker with the rest, and
anything painted in the background above the ground line (such as the upper part
of a lamppost) counts as far; a real night picture is the bonus look.

After building Scenaria, run `node --import tsx tests/whole-game-preview.ts 4326 --scene-lighting`
from `apps/scenaria` to open a temporary demo. See the
[lighting measurement instructions](../../../apps/scenaria/hosted/README.md#whole-game-scene-format-rollout)
for the separate phone performance check.

## First milestone

**D8 · Complete one creative loop.** Start from a prompt, generate a real
concept, approve it, assemble editable elements on a PixiJS canvas, change an
element, save and reopen. This tests whether the artwork survives the whole
workflow. A convincing static preview alone cannot answer that question.

**D9 · Start with a known structure.** Build a new scene in three layers: the
background, the reels, and one foreground for everything in front of the
frame. Separate props are left for later. This is the owner's
[Decision 2](../../plans/concept-layers.md#decisions), 25 December 2026.

*Approved with the plan, 26 December 2026.* The reels are a group. It holds,
frontmost first, the frame, the named runtime reel container and the panel
behind the symbols. The frame and panel are layers only when the split
separates them. Otherwise they stay part of the background. For the Temple of
the Sun example, move the foreground slightly, hide it and inspect the frame
and scenery behind it. Split the concept again (D15) without losing placement.
Reopen the scene and check the same edits, artwork references and draw order.

The first test had five elements: a background, a reel frame, the runtime reels
and two independent foreground objects, one brazier to move and one to hide.
On scenes with props, the editor should also be able to accept a
hierarchy proposed by the art director or corrected by a person. Treat the
eleven elements shown in the concept mockup as sample data.

**First batch scope.** Use the creative loop in D8 and D9 to judge what
belongs in the first batch. It includes splitting the concept into layers (D15)
and guided correction (D16). The broader design decisions guide future work.
Defer dynamic text, including runtime text bindings, to a later batch (D39).

**D40 · One orientation first.** Complete the first creative loop in one
orientation. Keep shared artwork separate from layout-specific placement
in the scene document so a second layout can reuse the same assets.
Creating, switching and editing both orientations comes later (D4).

**D41 · Targeted refinement.** In the first milestone, move, resize and
hide elements, correct an extraction and switch variants. Select one prop
and give a follow-up prompt such as “Make this brazier more ornate.”
Generate a new variant, preserve the original and keep the prop's placement
and the rest of the scene intact. After reopening, verify that both variants
remain available. Multi-element prompts, conversation branches and repeated
autonomous refinement can follow later.

Based on the [matched redesign comparison](#matched-prompted-redesign-evidence)
and owner verdicts (21–22 and 25 December 2026), targeted prop refinement
distinguishes five cases:

- **Precise whole-prop color.** Route exact whole-prop color requests to the
  offline direct color adjustment, which preserves silhouette coverage without
  invoking a model. Retain direct color for whole props only; it cannot
  isolate a garment inside a figure.
- **Approved local surface changes (material).** Material changes on a
  registered masked prop are approved for local **Structure Control**
  (`flux-control/v1`, Union Pro 2.0 on FLUX.1 dev FP8), backed by two
  owner-accepted matched results (Temple statue and held-out bird statue) and
  one clean end-to-end courtyard trial. Show which method will run, keep
  original and candidate artwork separate, and preserve both across reopen.
- **Approved drawn shape changes.** A wider base, pedestal or plinth, steps
  on one, and added leaves or handles use the **redrawn outline**
  (`flux-outline/v1`), from a drawing the artist makes on the prop. The
  [shape comparison and sketch test](#matched-prompted-redesign-evidence)
  passed every run, and the owner accepted the method on 25 December 2026
  with the artist drawing the change. The altered picture supplies the edges,
  the starting colors and the mask. Denoise is 0.80 when the drawing has a
  brush stroke and 0.74 otherwise. The whole prop is painted again, so the
  editor says so before and after. The redesign crop grows inside the prop's
  source picture to give the drawing room: up to a quarter of the prop's
  width each side, a tenth of its height above and a twentieth below, stopping
  at the picture edge, the reel opening and a neighbouring prop. That keeps
  the room near the crops Slice 3 tested. A prop without room, and the
  hosted app, keep `flux-variant/v4` and say why.
- **Unpromoted surface and structural requests.** Rigid surface patterns
  (Kontext passed 2/2 engineering checks on one prop, with artist acceptance
  only on an earlier trial image), broad color changes (Structure Control
  passed 2/2 with flatter shading on one prop), and other structural changes
  remain outside the default routes and continue on the existing
  `flux-variant/v4` path until further held-out evidence and artist verdicts
  warrant promotion. That includes rotation, a taller prop, widening a whole
  prop, and a request that mixes a shape change with any other change.
- **Exclusions.** Garment-only recoloring on figures is unsupported in the
  first milestone because no tested method preserved pose and changed cloth
  color together (0/2 across all three methods). Hosted use of Structure
  Control, the redrawn outline and Kontext remains disabled under D55 because
  they share the FLUX.1 dev non-commercial license family; any hosted
  enablement requires separate license review and authorization.

*Approved with the plan, 26 December 2026.* All five cases need a selected
prop. A three-layer scene has none, so it offers no prompted change, exact
color, material change or drawn shape. They return with separate props. All
three ways to split a concept (D15) use Kontext. The hosted app keeps the
plate-first build under [Decision 8](../../plans/concept-layers.md#decisions)
until the owner approves switching on its split settings.

**D42 · Save and reopen before export.** The first batch ends when the
artist can reopen the project in Scenerra and continue editing with the
same artwork, variants, hierarchy and placements. Keep scene data and
asset references independent of the editor interface so a later batch
can package the artwork with a versioned JSON scene definition.

**D43 · Background generation.** Closing the browser or restarting only
the API leaves Build Scene running on the worker. When the API is available
and the artist reopens the project, reconnect to the existing job and show
its progress or completed scene. Automatic recovery after the worker itself
stops comes later.

**D44 · Desktop editor first.** Keep generation progress and results in
the desktop editor for the first batch. Revisit the phone companion in a
later iteration, starting with read-only access to the same jobs and artwork.

**D45 · One editable scene per project.** Artists can create and reopen
multiple projects from Home. Each has one editable scene in the first batch.
Keep the project and its scene distinct so that adding a second scene
later preserves the original scene and its artwork.

**D46 · Provisional reel symbols.** The first batch uses the same predefined
symbol set in concept review and on the editable canvas. Keep the exact reel
geometry from D33. Defer symbol generation and dedicated editing tools.

*Slice 21a (29 December 2026).* In the local app (`wholeGame`), scenes split
from a concept can paint six symbols on sheets in the scene's style, inspect
three sets on the reels, swap individual symbols or reassign pieces, and apply
them to the scene with one undoable `SetSymbols` edit. The hosted app keeps
the provisional stand-ins until Slice 30.

**D47 · Validate two independent themes.** Run the complete creative loop
with a familiar reference theme, then repeat it with a fresh prompt the
owner chooses during testing. Allow guided corrections in both runs.

*Approved with the plan, 26 December 2026.* Use the three-layer structure (D9).
For each theme, approve a concept, build the scene, move the foreground
slightly and hide it. Refine its edge with Keep and Remove once
[Slice 9](../../plans/concept-layers.md#slice-9-refine-a-concept-layers-edge)
merges. Save and reopen to check placement, visibility, draw order and access
to both the original and the refined version. Both runs wait for Slice 8, so
that they test the new build. The earlier steps moved one prop, hid the other
and refined a selected prop by prompt. The prompted change returns with
separate props.

**D48 · Complete both runs through Scenerra.** From the first prompt
through reopening the saved project, the artist uses only Scenerra's UI.
Guided corrections, retries and manual placement are valid. Scenerra can
call ComfyUI and other services behind the scenes. If either run requires
the artist to operate ComfyUI, repair files externally or run a script,
record the missing capability and repeat that run after addressing it.

## Design references

| Reference | What to carry forward |
| --- | --- |
| [Editor, Home and phone review](../../plans/mockups/workspace/README.md#workspace) | The owner chose brighter Ember after the first palette felt too brown. Some editor controls remain proposals. |
| [Concept review, revision 2](../../plans/mockups/workspace/README.md#approved-concept-review) | Approved. Start with one concept, try Explore variations and Compare, then edit the build plan before confirming. |
| [Aurora Palace, study 3, revision 1](../../plans/mockups/workspace/README.md#aurora-palace) | Approved. Refine a cutout on the canvas, compare a replacement in place and recover the original from Variants. |
| [Study notes and pinned Emotiona references](../../plans/mockups/workspace/README.md) | Visual rules, prototype limits and decisions still open. |

**D7 · One suite.** Follow Emotiona Studio for type, density, surfaces, controls
and interaction states. In Scenerra, warm charcoal and orange `#ff8a2b` take
the place of Studio's cooler palette and mint accent. Keep warnings distinct.
The designs assume a future shared component library. It does not exist yet.

**D3 · Workspace and history.** Use document tabs for scenes, symbol sets and
assets. Remember each document's viewport, selection and context. For the
editable scene, the owner chose Workbench on Dec 21, 2026. Chat fills the left
pane, the canvas stays in the center, and Layers sit above contextual controls
in the right Inspector. Keep project identity in the app bar. Use resizable,
collapsible sidebars with sensible defaults so artists can start immediately.
Other workspace screens keep Project and Hierarchy above Chat on the left.

- Before layers exist, show project references and the proposed build plan.
  Keep the plan visible and expanded initially. Toggle sections through their
  headings, with text hints on hover or focus and no permanent disclosure icon.
- Use the draggable comparison divider for concepts, asset variants, edits
  and snapshots. Keep the split when switching concepts. Studies 2 and 3
  demonstrate concept and variant comparisons.
- Keep artwork variants independent of placement. Support undo and redo,
  prompt restore points, autosave and named snapshots. Editing an earlier
  state preserves the previous direction on a branch. Each scene's conversation
  follows its branch and can reference the wider project.

**D23 · Undo during production.** Ctrl+Z undoes the artist's last manual
edit even if the art director has since updated another element. For example,
undoing a reel frame move leaves a new brazier refinement intact. Artists
can revert automatic changes separately through Chat or History.

**D61 · Session-only undo and redo.** Reopening a project starts with
empty manual undo and redo stacks. The artist can still access saved
scene revisions, prompt history, restore points and artwork variants.
For example, after reopening, Ctrl+Z cannot undo yesterday's prop move,
but the artist can still switch back to an earlier version of the prop.

**D62 · Group manual edits in History.** Autosave while the artist works.
After a pause in editing, create one restore point for the group of
manual changes. For example, moving and resizing a prop several times
can produce one History entry. Keep individual edits available to Undo
during the session (D61). Preserve automatic prompt restore points and
manually named snapshots as distinct entries.

**D24 · Selective revert.** Show one expandable entry per prompt in Chat
and History. Artists can revert the whole prompt or inspect and revert
individual changes. For example, “Keep everything except the cracks” restores
the previous reel frame while keeping the darker sky and purple flames,
provided the frame has no later edits.

**D25 · Overlapping artwork edits.** If restoring a variant would undo later
edits to the same artwork, explain which changes it would affect. Offer an
exact restore or generate a new variant that tries to preserve those edits.
For example, the original frame has neither cracks nor gemstones. A new
variant can attempt to remove the cracks while keeping the gemstones.
Let the artist compare either result with the current artwork before
applying it. Keep all existing variants.

## Creative workflow

**D1 · Concept, production and refinement.** Start on a prompt-first home
screen with recent projects. Create the project automatically. Ask only when
ambiguity materially affects the concept. Generate one direction by default
and explore alternatives on demand. The approved concept guides composition,
color and placement. Preview proposed improvements before applying them.

Approve with **Build Scene** or in Chat. Show an adjustable breakdown. Isolate
elements that need independent editing, reuse or movement. Keep incidental
details together and allow later splits or grouping. Use the source-specific
build and repair workflows in D15.

The adjustable breakdown describes scenes with props. A three-layer build has
fixed layers. The artist can rename them and place the reel grid (D33).

**D33 · Reel geometry at concept review.** When the reel dimensions are
known, let the artist toggle between the original concept and a preview
with the exact grid and provisional symbols before choosing **Build Scene**.
Use the specified dimensions even if the painted reels show a different
arrangement. Preserve the original concept for comparison.

*Approved with the plan, 26 December 2026.* The grid says where the symbol cells
sit at rest. A **reel mask** says where symbols may show, and follows the
frame's inner edge. The build adds the mask, and only the mask cuts the
symbols, at rest and while they spin. On eight early builds the owner had
called "the reel area mask where symbols get cut off" the biggest issue. The
build never moves the grid that the artist placed. If the two don't fit, the
scene still opens, and the editor says so and offers **Fit grid**.

**Spin** scrolls the symbols in the editor, so the artist can check how they are
cut. It saves nothing. Spin and the drawing of a mask came first. The warning
and Fit grid come with
[Slice 7b](../../plans/concept-layers.md#slice-7b-fit-the-grid-to-the-frame), and
the first builds that add a mask with Slice 8.

*The owner's [Decision 9](../../plans/concept-layers.md#decisions), 25 December
2026.* Where the reel area is taller than the grid, partial symbols show at
rest.

**D15 · Split the concept into layers for new scenes.** Build Scene splits the
approved concept into a background, reels and a foreground (D9). Whatever the
concept shows keeps the concept's own pixels. Image models find the layers and
paint only the areas that a layer in front hides. This is adopted, and the local
app switches to it when
[Slice 8](../../plans/concept-layers.md#slice-8-build-scenes-from-the-concept)
merges.

*The owner's [decisions](../../plans/concept-layers.md#decisions):*

- **Split the concept** instead of painting each layer from words (Decision 1,
  25 December 2026).
- **Three methods, with the mix as the default** (Decision 5, 26 December 2026).
  The mix is Combined below. The other two stay available.
- **A choice before the build and again after it** (Decision 7, 26 December
  2026). The artist picks a method before Build Scene. Afterwards they can split
  the same picture another way, compare the two and keep one. Plate-first
  production, described below, isn't a choice.
- **Qwen-Image-Layered is an app dependency** (Decision 6, 26 December 2026).
  The app never downloads it, and says when it is missing.
- **The hosted app keeps plate-first production until switched on**
  (Decision 8, 26 December 2026). Separate hosted API and worker settings
  (`SCENARIA_DEV_SPLIT_CONCEPTS` and `SCENARIA_SPLIT_CONCEPTS`, both off by
  default) enable splitting for the private development account without widening
  redesign or comparison access. Where splitting is on, no new build paints
  from words (only the material trial's setting still builds separate props).

*Approved with the plan, 26 December 2026:*

| Method | How it splits | In the comparison |
| --- | --- | --- |
| **Combined**, the default | Splits the whole picture at once with Qwen-Image-Layered. Kontext edits then take off what it left in the background: first the objects the concept's text names at the sides, then the frame. | Mix, which took off only the frame |
| **One pass** | Splits the whole picture at once with Qwen-Image-Layered. The frame often stays in the background. | Model |
| **Step by step** | Takes off the objects, then the frame, with Kontext edits. | Staged |

- In the local app, a concept of `flux-concept/v5` starts with **Step by step**
  in place of Combined, and One pass warns that it may leave a side piece
  behind. In the [trial on three games](../../plans/scenaria-whole-game.md#slice-2c-compare-the-guide-with-todays-way-and-make-it-the-default),
  Step by step and Combined worked on all three at the first try, and One pass
  on none. Other concepts and the hosted app still start with Combined.
- All three find the reel area with a Kontext edit. If there is none, the build
  stops at once and says so.
- In Combined and One pass, a piece of the Foreground that shows the same as what
  is behind it is left out, so hiding or moving the Foreground shows no second
  copy. A Foreground can be empty.
- A frame that can't be separated stays in the background. The scene still
  opens and plays, and Chat says so.
- The app never switches the method by itself. A method whose models are
  missing can't be chosen.
- A project keeps its one scene (D45). Splitting again changes that scene.
  This arrives with
  [Slice 8a](../../plans/concept-layers.md#slice-8a-split-the-picture-again),
  after the new build.

**Why.** Painting from words never gave the concept's own art. In the
[comparison](#layer-split-comparison-evidence), every split screen matched its
concept at rest, apart from at most 1.0% of its pixels, while the repainted
scenes were new pictures. Splits have faults too. They show at the reels, or
when a layer is hidden or moved, and no screen was free of them. Combined had
the most marked faults of the three. It is the default because the owner picked
it, and the choice exists because they expect that not everything will work the
first time. The cost is that foreground objects no longer move separately.

**What D15 was.** From 20 to 26 December 2026 it was plate-first production.
Build Scene painted an empty background, then the frame and each prop
independently, from the concept's written style and the layer names. No layer
used the concept's pixels. Moonlit Cove (D10, Study 3) had shown that props
could then move without anyone inventing the scenery behind them, while Study 2
had measured how far a repair of a flat picture drifts in hidden areas. That
drift is still a risk of splitting. D15 changed because the repainted frame and
props looked plainer than the concept, and the owner chose to split it instead.
D15 had asked for a matched comparison before any reversal, and D10 now holds
it. Its baseline was Build Scene as it ran, with no manual step.

Plate-first production still describes saved scenes with props and, until its
split settings are switched on, the hosted app. These rules stay for them:

- Give each layer only the part of the written direction that it should paint.
  In a [matched comparison](../journey-verification.md#layer-direction-comparison--24-december-2026)
  on 24 December 2026, sending the whole prompt to every layer put copies of
  the props into backgrounds, and pairs, frames or whole scenes into props.
  Splitting it gave a usable cutout in all 12 prop runs that described their
  objects, against 4 of 12 before.
- Keep shadows and glow separate from each object's artwork.
- Use extraction, local fill and reference-guided regeneration as explicit
  artist-directed repairs when working from flat artwork. Keep each repair
  candidate available for comparison and respect manual edits and locks.

**D16 · Guided correction.** In the first milestone, let the artist mark
areas to keep or remove from an extraction. The art director uses those
marks to refine the mask. Preserve the mask for a later workflow where
artists can paint or erase it directly at pixel level.

**D49 · Refine on the canvas.** Selecting **Refine** temporarily reveals
**Keep** and **Remove** brushes on the existing canvas. Mark the source
image to guide the extraction, then toggle between the isolated cutout and
its placement in the scene. The artist can inspect fine edges and check
the result against the surrounding artwork without opening another editor.

**D22 · Progressive refinement.** Keep the approved concept on the canvas
until the first usable composition is ready. Let artists preview individual
assets as they become available. Switch to the editable scene as soon as
that first composition is ready and show further refinements live. Artists
can work on the reel frame while the art director refines the braziers of a
scene with props. A split shows its layers as previews.
Manual edits take priority throughout.

**D21 · Review in the editor.** When Build Scene finishes, leave the scene
open for editing. The art director summarizes build findings in Chat. Let
the artist compare the whole scene with the approved concept or select a
finding to focus the canvas and open the comparison slider over that region.

**D32 · Retry priorities.** Retry issues that block assembly immediately,
within the configured limits. For example, a reel frame that cannot fit
the required grid takes priority over a halo around a flame. Finish a
first pass of the whole composition before retrying cosmetic flaws.
That example describes scenes with props. A split doesn't retry a concept with
no reel area (D15), and a grid that doesn't fit gets a warning (D33).

**D73 · Targeted visual review.** For the first milestone, compare the
first usable composition with the approved concept. Inspect individual
elements only where the comparison reveals a problem. For example, if
a flame looks clipped, examine that brazier against the corresponding
part of the concept. Keep the canvas editable during review (D22).
Assembly blockers still get immediate attention (D32). Use the worker's
retry limits and flag any remaining issues for the artist (D31, D68).

**D31 · Imperfect results.** When a visible flaw remains after automatic
retries, keep the best editable result on the canvas. Flag the element
in the Hierarchy and explain the issue in the art director's completion
summary. Offer **Refine** for guided correction and **Retry** for another
attempt. The artist can continue working elsewhere in the scene.

*Approved with the plan, 26 December 2026.* A three-layer scene offers no Retry
for a single layer. Its layers come from one split and must agree at rest. The
artist splits the whole scene again instead, once Slice 8a merges (D15).
**Refine** corrects the edge of the foreground, the frame or the reel mask once
Slice 9 merges. **Local fill** paints a marked hidden area of the background, the
panel or the frame once Slice 9a merges. Scenes with props keep both actions as
described above.

**D2 · The artist has priority.** The art director can evaluate, retry and
place artwork autonomously. Show concise progress with expandable detail.
Support pause, resume, stop, immediate steering and queued follow-ups.
Questions should leave production running. Preserve manual changes and locks.
Keep superseded output as a variant instead of applying it over newer work.

Selections become removable context chips. Support pasted or attached images
and named references. Distinguish the edit target from its references. Infer
each reference's role and influence with user overrides. Preserve manual
prompts verbatim and offer reviewable enhancement. Keep provider, model,
prompt, references, output and available settings with each variant. Expose
seed and advanced controls only when the provider supports them.

## Scene and runtime contracts

**D11 · The hierarchy controls rendering.** Groups are transform containers.
Children inherit transforms, visibility and opacity. Allow optional anchors,
alignment constraints, clipping and masks. Nesting and sibling order drive
draw order. The proposed panel shows the frontmost sibling first and reverses
that list for PixiJS. Keep a single ordering mechanism.

**D17 · Linked, editable effects.** Moving or hiding a prop carries its
shadows and glow with it. Artists can adjust each effect's position, scale,
opacity and color independently. For example, group a brazier's artwork,
contact shadow and glow under one parent. Keep the effects separate so a
future lighting pass can adapt them to the surrounding surfaces after a move.

*Approved with the plan, 26 December 2026.* This describes scenes with props.
Three-layer scenes keep the concept's own shadows and glow in each layer's
pixels, with no separate effects to adjust.

**D18 · Canvas selection.** Click a grouped prop to select the whole group.
Double-click to go one level deeper. Escape moves up one level. Ctrl-click
selects a nested element directly, so an artist can adjust a brazier's glow
without first navigating the Hierarchy panel.

**D12 · One shared draw order.** Landscape and Portrait share parentage and
sibling draw order ([Whole game, Slice 4](../../plans/scenaria-whole-game.md#slice-4-edit-both-layouts-and-looks)).
Order, locks and pivots stay shared across layouts.

**D63 · Shared order across layouts.** Superseded by D12: Landscape and
Portrait use the same sibling order rather than per-orientation draw order
overrides. Hiding a layer in one layout (D27) preserves its shared ordering
for when it becomes visible again.

**D4 · Two layouts, one scene.** Either orientation can come first. Generate
the other on request. Share artwork unless a layout pins a different variant.
Position, scale, rotation and visibility belong to each layout. The safe
area is the region guaranteed to remain visible. Dim the surrounding bleed
and allow editing beyond it. Accept layout constraints through prompts and
direct manipulation.

**D26 · Additions across layouts.** When both layouts exist and the artist
adds an element to one, the art director prepares a suggested placement for
the other in the background. Keep that composition unchanged until the
artist accepts the suggestion. A subtle indicator on the orientation toggle
can signal a pending suggestion. If the artist explicitly requests both
layouts, apply the addition to both without a separate review.

**D28 · Preserve the composition first.** When placing a new element in an
existing layout, first try moving or resizing that element alone. If the
result feels cramped or obscures important content, offer a separate
composition that rearranges unlocked elements. Let the artist compare it
with the current layout before applying it. Respect locks in both attempts.

**D29 · Artwork and layout locks.** A single lock in the Hierarchy protects
the whole element. In the Inspector, **Lock artwork** preserves the image
while allowing repositioning. **Lock layout** preserves placement while
allowing artwork refinement. **Lock all** protects both. Leave room for
per-property locks, such as position, scale or rotation, in a later release.

**D30 · One-time manual override.** Locks block accidental manual edits
and always apply to the art director. An artist can explicitly override
a lock for one adjustment, such as nudging the reel frame. The lock stays
active at the new position. A modifier key during a drag is one possible
way to invoke the override.

**D27 · Configurable Delete behavior.** When an element appears in both
layouts, Delete defaults to **Ask each time**. Offer **Hide in Portrait**
(or **Hide in Landscape**) to preserve the element in the other layout,
and **Delete from scene** to remove it from both. Users can set either
action as their personal default in Preferences. A proposed context menu
keeps both actions available for one-off exceptions.

**D13 · Responsive positioning.** Position elements and groups relative to
the safe area by default. Allow individual elements or groups to follow
viewport anchors with configurable offsets and constraints. For example,
keep the reel assembly centered in the safe area while a decorative brazier
follows the visible right edge. Moving a group this way preserves the
arrangement of its children.

**D14 · Visual constraints.** Drag the viewport edge to preview different
aspect ratios without resizing the artwork. Set movement limits on the
canvas and fine-tune them in the Inspector. Chat can set the same visible,
editable rules. For example, a brazier can follow the screen edge until it
reaches a chosen distance from the reel frame. Save and export the rules
so the runtime follows the same constraints as the preview.

**D5 · Reuse artwork deliberately.** Share linked assets within a project,
with independent instance transforms and the option to detach. Promote chosen
assets into a shared library. Across projects, keep the chosen version until
an update is reviewed and accepted. Show thumbnails in the project tree and
offer a searchable library. Keep prior generations inside variant history.

**D34 · Link selected groups across scenes.** Artists can choose which
groups share layout changes across related scenes. Unlinked groups keep
their own layouts. Leave room for a future option where a scene inherits
the full base layout except for explicit overrides.

**D36 · Project components.** A shared group belongs to the project and
survives deletion of the scene where it originated. Ordinary edits stay
local in every scene, including Base Game. Choose **Edit shared group**
from any instance to change the component's defaults. Each instance
receives the changes except where it has a local override.

**D37 · Suggested links in the build plan.** When creating a scene from
another, the art director proposes which groups to share in the existing
build plan. Artists can adjust those choices before choosing **Build Scene**.
For example, Free Spins might reuse the reel assembly, override the logo's
placement and introduce a new background. No separate approval is needed.

**D38 · Reusable overlays.** Design a celebration such as Big Win once as
a project component and preview it over Base Game or Free Spins. The game
engine controls when it appears, how it animates and which live values it
displays. Leave room for elaborate overlays to have their own scene
documents, hierarchies and Landscape and Portrait layouts later.

**D39 · Dynamic text after the first batch.** Start with styled text
elements that preview sample values and bind to named fields such as
`winAmount`. The game engine supplies the live value. Artists can adjust
font, size, alignment, gradients, strokes, shadows and automatic fitting.
Later, support bitmap fonts for illustrated characters and numerals,
potentially generated by the art director.

**D35 · Local overrides on linked groups.** Moving the linked reel assembly
in Free Spins to make room for a multiplier overrides only its position
there. Other shared properties stay in sync. Resetting the position uses
the current shared value and resumes following future position changes.

**D19 · Edit the selection by default.** When an artist edits the artwork
of one linked instance, create a variant of the shared asset and use it
only on that instance. Keep the asset link intact. Let the artist apply
the variant to all linked instances in the project from the editor or Chat.

**D20 · Editable pivots.** The art director identifies a meaningful pivot
for each artwork variant. Artists can inspect and adjust it. When switching
variants, keep that point in place in each layout. A brazier with taller
flames stays planted at its base. A reel frame with different ornamentation
stays aligned to the center of its opening.

## Project guidance and runtime direction

The art director maintains an editable project guide from explicit direction
and recurring choices. Confirm significant inferred changes. A single darker
character should not change the entire game's palette.

Named runtime containers preview live content. Reel previews support
manual placement, shuffle, locked cells and saved arrangements.
The first export format is described in D42. Keep a path to a reusable
PixiJS renderer separate from editing controls.

**D6 · Runtime direction.** Start self-hosted with centralized project storage
and background jobs. Use a desktop editor and a phone companion for review,
Chat and approvals. Make notifications configurable. Keep routine retries
quiet. Separate the primary art director, optional specialist agents and
image providers. ComfyUI is the first image provider. Allow explicit provider
preferences and spending limits.

**D52 · Separate API and generation worker.** Start the first batch with
two independently running TypeScript processes. The API handles projects,
Chat, job submission and progress updates. One worker claims queued jobs,
coordinates generation and image processing, checks for cancellation and
records progress and results. ComfyUI runs separately on the Desktop
behind an image provider adapter.

Use a persistent queue in the application database (D58) so the worker
can continue during an API restart (D43). The details of how the worker
claims jobs remain open.

**D53 · NestJS API and TypeScript worker.** Use NestJS to organize the
API. Run the generation worker as a lightweight TypeScript process.
Keep shared job and scene logic independent of the HTTP framework.

**D68 · Worker-led Build Scene.** For the first milestone, the worker
controls the sequence of production steps and enforces retry limits,
cancellation and progress reporting. At defined points, the art director
chooses whether to extract or regenerate an element, judges the result
against the approved concept and can request a correction or retry
(D15, D16, D31–32). For example, if a brazier cutout loses its flame,
the art director can recommend a new extraction. The worker checks the
retry limit and runs the next step. Scene edits follow D66.

Extracting or regenerating one element describes scenes with props. When a
build splits the concept, the artist's chosen method sets the steps (D15).

**D69 · Curated ComfyUI workflows.** Start with one tested, version-controlled
workflow for each operation the ComfyUI adapter supports, such as concept
generation, extraction, inpainting and asset regeneration. The adapter maps
prompts, reference images, masks, seeds and other supported settings to
workflow inputs and returns the results to Scenerra. Keep ComfyUI graph
details inside the adapter so artists can work entirely in Scenerra (D48).
Record the workflow ID and version with each resulting variant (D2).

**D70 · Preserve the original workflow on regeneration.** When rerunning
the same operation on an existing variant, use its recorded workflow
version by default. Let the artist explicitly choose the latest version.
If the original can no longer run, warn the artist before switching.
Keep the original artwork and record the version actually used on the
new variant. The first milestone only needs to track versions and check
availability. It does not require archiving every model or dependency.

**D64 · HTTP commands and Server-Sent Events.** Send commands such as
starting or cancelling generation over HTTP. Stream generation progress,
Chat responses and art director updates from the NestJS API to the editor
using Server-Sent Events (SSE). When the editor reconnects, retrieve the
existing job's saved status and results and resume live updates (D43).
Reconnecting must never submit the generation request again.

**D65 · Shared Zod schemas.** Define Scenerra's contracts in a shared
TypeScript library for the editor, NestJS API and worker. Infer types
from Zod schemas and use the same schemas to validate data at runtime.
Cover HTTP requests and responses, streamed events, generation jobs,
versioned scene documents and structured output from the art director.
Keep these contracts independent of NestJS and the editor UI.

**D66 · Typed scene commands.** The editor and art director use the same
commands, such as `MoveElement`, `ReplaceArtwork`, `SetVisibility` and
`ReorderElement`. Validate each command against its schema and the
current scene, including locks and the artist's override rules (D29–30).
Track who made each change so manual undo and prompt revert stay
separate (D23–24). Save the resulting scene as versioned JSON (D60).

If the artist moves a brazier during generation, replacing its artwork
must preserve the new position. If the artist has already chosen different
artwork, retain the late result as a variant (D2).

**D67 · Brief connection interruptions.** Limit the first milestone to
the open tab and artwork already loaded. If the editor loses contact
with the VPS, let the artist continue moving, resizing and hiding elements.
Keep pending commands in memory, show that changes are unsaved and warn
before closing or reloading. New generation requests need the VPS (D56).

Reuse the normal save path on reconnect. Retry pending commands without
applying an edit twice. If the saved scene has changed and an edit cannot
be applied safely, keep the local work visible and flag the conflict.
Defer automatic conflict resolution and recovery across reloads.

**D55 · VPS hosting with private access to Desktop ComfyUI.** Follow
Emotiona's VPS deployment model from the first hosted development build.
Host the editor, NestJS API, TypeScript worker, database, persistent queue
and artwork on the VPS. Use Emotiona's CI release, systemd services and
promotion from development to production as the deployment reference.

Join the VPS to the tailnet so its worker can reach ComfyUI on the Desktop
through the image provider adapter. Limit that access to the ComfyUI
service. The browser communicates with Scenerra on the VPS. Users can
open, edit and save existing projects while the Desktop is offline.
When both hosted split settings (`SCENARIA_DEV_SPLIT_CONCEPTS` and
`SCENARIA_SPLIT_CONCEPTS`) are enabled after owner approval, the hosted worker
runs concept splits over the same private tailnet route while keeping redesign
and comparison routes off.

**D56 · Queue requests while ComfyUI is offline.** If the VPS worker
cannot reach Desktop ComfyUI, keep new generation requests in the
persistent queue. Show “Waiting for ComfyUI” and let the artist cancel
while waiting. Start queued work automatically when ComfyUI is available,
even if the artist has closed the browser. Recovery of jobs interrupted
mid-generation remains a separate decision (D43).

**D57 · Private projects per account.** Each project starts with one
owner. Only that account can view or edit the project, access its artwork
or manage its generation jobs. Keep project identity separate from owner
identity so a project can retain its scene, assets and history if ownership
changes later.

**D71 · Independent accounts first.** Scenerra manages its own accounts
and sign-in for the first milestone. Keep project ownership tied to a
stable Scenerra account ID (D57) so a future shared sign-in can link to
the same account. Moving both products into the Nx workspace (D50) does
not require changing how users sign in.

**D72 · Create accounts from the CLI.** For the first milestone, an
operator creates Scenerra accounts through a server command. Artists
sign in through Scenerra. Leave self-service registration and account
administration screens out of the first batch.

**D58 · SQLite on the VPS.** Start with SQLite for project data, artwork
metadata and the persistent job queue. The NestJS API and the single
TypeScript worker share the database. Keep database access behind
repositories so scene and generation logic stay independent of SQLite.
Use Emotiona's Litestream backups to Cloudflare R2 as a reference for
database recovery. Back up the image files separately (D59).

**D59 · Artwork on the VPS with private R2 backups.** Store artwork on
the VPS filesystem and back it up to private Cloudflare R2 storage.
Use a storage adapter from the start. Scenes and snapshots reference
specific artwork variants by stable ID. The adapter resolves those IDs
to files so moving artwork never requires rewriting a scene.

When testing a restore, check that the recovered database and artwork
together can reopen a project and display both current and earlier
variants. Include artwork referenced only by saved history.

**D60 · Versioned JSON scene documents.** Store each saved scene revision
as a JSON document in SQLite. Include a schema version, stable element IDs,
the hierarchy and sibling order, layout-specific transforms and visibility,
and references to artwork variants by ID. Keep shared structure separate
from layout overrides so a second orientation can reuse it (D4, D12, D40).

Keep project metadata, artwork records and generation jobs in separate
tables. A revision captures the selected variants without copying image
files. Share the TypeScript scene schema between the editor and backend.
Keep it independent of editor UI state for future runtime use (D42).

## D10 · Decomposition evidence

For prompted changes to already registered props, see the
[comparison evidence and replay criteria](../../plans/prompted-redesign.md#evidence-for-the-next-experiment).
That record separates material, pattern, broad color, and garment results
and links the measured runs and artist verdicts.

### Matched prompted redesign evidence

**Matched comparison (20–21 December 2026, Slice 3).** Thirty matched runs
compared `flux-variant/v4`, `flux-control/v1` (Structure Control, Union Pro
2.0) and `flux-kontext/v1` through Scenerra on five subjects using the same
registered crops, masks, pivots, linked effects, 768-pixel long side,
BiRefNet matting and seeds, with no hand fitting. Twelve original held-out
slots were invalidated for appearance by a scratch instruction-mapping error
and preserved; twelve corrective runs with verified instructions and identical
guide bytes completed the 30-run matched set (18 original + 12 corrective;
all 42 jobs published on their first attempt). Isolated scene copies restored
archived placement and enabled one hidden target per scene; the figure used
study RGB and its archived matte.

| Change class | `flux-variant/v4` | `flux-control/v1` | `flux-kontext/v1` | Artist verdict |
| --- | ---: | ---: | ---: | --- |
| Material (2 statues) | 0/4 | 2/4 | 0/4 | Owner accepted both passing Control results (21 Dec 2026), noting room for refinement |
| Rigid surface pattern (Beach prop) | 0/2 | 0/2 | 2/2 | Pending on matched runs (earlier Beach trial image accepted) |
| Broad color (held-out leaf) | 0/2 | 2/2 | 0/2 | Pending |
| Garment color (Aurora figure) | 0/2 | 0/2 | 0/2 | None (0/2 joint engineering passes) |
| **Total** | **0/10** | **4/10** | **2/10** | |

- **Isolation and geometry.** Every matched candidate held its world anchor,
  visible contact anchor, linked effects and layouts, with zero changed pixels
  outside the combined prop-and-effects footprint. Prop geometry required
  registered IoU ≥ 0.90 and contact within ±2 px at alpha 128; the figure
  required normalized IoU ≥ 0.855.
- **Limits and trade-offs.** Structure Control produced the two accepted
  material changes (Temple statue IoU 0.945, contact −2 px; bird statue IoU
  0.964, contact −2 px), but also shifted plinth color on the Temple statue,
  missed body detail on its second Temple seed, lost pedestal coverage on its
  second bird seed (IoU 0.735), flattened shading on the leaf and suppressed
  patterns. Kontext preserved fine detail and produced distinct bands on the
  Beach prop (IoU 0.984 and 0.985), but lost plinths during matting on the
  Temple statue, left a pedestal gap on the bird statue, redrew leaf lobes and
  failed the pose gate when recoloring the figure's gown. Fresh matting can
  still lose bases visible in raw RGB; prior-mask diagnostics recovered them
  with edge defects and were excluded from pass counts.

**End-to-end courtyard trial (21 December 2026, Slice 7, [#121](https://github.com/octadecimal/scenerra/pull/121)).**
One separate material trial built a new plate-first scene from empty Home
(`flux-concept/v1`, `flux-scenery/v1`, `flux-artwork/v2`) and ran one
`flux-control/v1` weathered bronze redesign on a stone urn without repair,
hand fitting, replacement seed or retry. The first resource check paused until
an idle provider released its model cache. The Control job passed engineering
inspection in one attempt (84.2 s): bronze highlights and green patina
appeared on the body and foot (the square plinth also darkened from pale stone
to dark brown), registered mask IoU was 0.99224 (0 restored pixels), crop and
rendered bottom deltas were 0 px, zero of 53,408 changed pixels fell outside
the combined prop-and-effects footprints, and Keep, Apply, Undo, Restore
Original and restarts preserved both versions. Owner verdict remains pending.
This trial is tracked with a separate denominator from Slice 3.

**Shape comparison (25 December 2026, generation-fidelity/3).** Seventy-six
local renders compared three ways to change a prop's shape. Props, wording,
crops, altered pictures, settings, seeds and numeric limits were fixed before
the first render. How pedestal steps are counted was not, as explained below.
All methods shared one crop with room for the change. The runs
used the app's own preparation, cutout and placement, through
[trial code](../../../apps/scenaria/tools/trial-shapes.ts) with [these limits](../../../apps/scenaria/tests/shape-scoring.ts).
Markers who weren't told the method or seed measured the shuffled cutouts. The
six failed redesigns that prompted the comparison failed the same limits.

| Request | `flux-variant/v4`, more room | Fresh design, `flux-artwork/v2` | Redrawn outline |
| --- | ---: | ---: | ---: |
| Statue: a much wider pedestal with two steps | 0/4 | 2/8 | 8/8 |
| Fruit: a large leaf pointing right | 0/4 | 5/8 | 8/8 |
| Urn: two large curved handles | 0/4 | 1/4, then 1/4 with revised wording | 8/8 |
| Same prop, by eye | Always | Never | Always, repainted |

- **More room didn't help today's method.** Pedestals stayed one block at
  1.00–1.07 times the original width ratio, leaves were small or pointed left,
  and no urn gained an open handle. The best leaf reached 7.8% of the fruit's
  area against a limit of 8%.
- **A fresh design changes the shape but not to order.** It is a new object
  every time. All eight pedestals were wide enough, but five had three steps,
  one had a single step under a moulded foot, and two had the two requested.
  Two leaves pointed left and a third measured 0.497 of the fruit's width
  against 0.5, so the leaf request fell one pass short of the six needed. That
  miss is within the markers' repeatability, and still counts as a miss.
  Stronger wording didn't make the handles wider.
- **How steps were counted.** A step is a low, broad level. A taller block
  under the statue is the pedestal's body. Independent review prompted this
  count after all runs were finished. Whoever ran the trial also did the
  recount, by eye, knowing which method made each picture. It replaced a looser rule, any two or
  more set-back levels, chosen after the first four seeds were scored. That
  rule would give the fresh design 7/8, but the plan asks for two steps. On
  the stricter count the fresh design passed one of its first four
  seeds and would have stopped there. The outline's 8/8 counts the slab the
  statue sits on as the upper step, as drawn before the first render. If that
  slab never counted, the fresh design would have 3/8 and the outline 0/8.
- **The redrawn outline follows the drawing.** Every run kept the pose and
  outline and repainted the surface, including the statue's face and the
  stone's color. The new pedestals had no smeared texture but were plainer
  than the original stone.
- **Revised drawing and settings.** The first leaf and handles passed the
  limits but looked drawn on. The method's one revision shaded them like the
  prop, faded the handles into the body and raised denoise from 0.74 to 0.80.
  The results looked painted and passed 8/8 again, though most handles still
  ended in a square cut on the body. The drawing and denoise changed together,
  so this doesn't show how much the shading alone helped.
- **Manual effort.** Someone must draw the change. The pedestal took two
  stretched strips of its own stone, two side extensions and highlights, the
  leaf one outline with light and dark halves, and the handles two curves.
  These were drawn in code, in under two minutes for the set and about a
  minute for the revision. No person was timed. The mask came from the
  drawing. Nothing was fitted or repaired after a render.
- **Isolation and contact.** No pixel changed outside the old and new prop,
  shadow and glow. Contact was scored vertically only. Every base landed within
  1.1 scene pixels of the contact point, except one fresh design that touched
  the crop's edge and landed 17 pixels off. Before placement moved it back, the
  contact point had shifted sideways in the crop by at most 1.4 pixels with the
  redrawn outline and 8 with `flux-variant/v4`. A fresh design has no shared
  position to compare.
- **Tolerances the plan didn't name.** Specks up to 0.5% of the prop were
  allowed, and a handle's hole had to be at least 0.3% of it. Both were fixed
  before the first render, and no verdict depends on them. No cutout had a
  detached speck, and the smallest hole in a passing run was 4.9%.
- **Marking repeatability.** Eight pictures were marked twice at another scale
  in the five later sets, covering seeds 5–8 and both revisions. They agreed
  within 0.005 in every ratio. The three sets with the first four seeds of the
  first version repeated identical files, so they have no valid repeat.
- **Limits.** This is one prop for each request. The redrawn outline ran at
  a median of 18–24 seconds, against about 15 for the other two.

**Sketch test and verdict (25 December 2026, generation-fidelity/4).** The
comparison's drawings were exact, shaded shapes made in code. A second test
repeated its three requests on seeds 1 to 4 with a few flat strokes and
stretches, as a drawing tool would make them. The strokes were scripted with
a simulated hand wobble, so no person had drawn one. Crops, wording and
limits were unchanged. Every render met the numeric limits on blind marks.
By eye, the leaf passed 4 of 4 with plain strokes. The handles passed 0 of 4
with plain strokes and 4 of 4 once the tool smoothed each stroke: it keeps
the points that leave a straight run by more than 3 source pixels and curves
through them. The base failed twice with brushed faces, 0 of 4 each, and
passed 4 of 4 with stretches only, once the tool gave each stretched part a
lit top edge. The edge covers 22% of the part's height, 3 to 8 source
pixels, in the mean color of the prop's pixels between the 85th and 95th
percentile of brightness. The [study notes](../../plans/mockups/generation-fidelity/README.md#what-the-sketch-test-showed)
have the table.

The owner accepted the redrawn outline on the comparison's sheets, with the
artist drawing the change, and approved the drawing tool's mockup. D41 now
routes a wider base, steps, leaves and handles to it. Other shape requests
stay on `flux-variant/v4`. A drawing that mixes stretches and brush strokes
and a drawing made by a person were first checked when the tool was built.

**Study 1, Temple of the Sun.** One fixed 1152 × 672 FLUX.1 dev FP8 render
on a 12 GB RTX 4070 Ti, seed 78219031, took about 172 seconds. Guided
extraction produced movable props. Fully automatic recovery remains unproven.

| Observation | Design implication |
| --- | --- |
| Whole-image segmentation found the reel panel and missed both braziers. Cropping each side and correcting edges produced usable masks. | Preserve masks and provide a way to correct the region of interest. |
| Four fill trials changed architecture or paving. Combining two fills and correcting a column by hand produced a plausible continuous background. | Check the clean background by itself and expose changes to the artist. The true hidden pixels were unknown. |
| Moving both braziers 248 pixels inward revealed no holes or duplicate flames. Glows and contact shadows were approximated. Nearby surfaces did not relight convincingly. | Evaluate lighting separately from the object's silhouette. |
| The model drew 5 × 2 despite a 5 × 3 request. A separate preview put three rows inside a measured opening. | Define grid geometry explicitly. Keep the decorative frame separate from runtime content. |
| Six saved assets reproduced byte for byte. Eight composites matched an independent assembly within two channel values out of 255. | Layer storage and placement were reproducible for this example. |

The last comparison tests assembly correctness. Against the *original painting*,
59.06% of pixels matched exactly and 16.96% differed by more than 16 in at
least one RGB channel. The reel inset matched exactly. The main visible drift
was in the paving, column bases and firelight. These figures describe one
image and do not measure recovery of hidden content.

**Study 2, known background.** In one controlled synthetic scene, manually
selected crops yielded 94.3% and 92.4% overlap with the known silhouettes.
Both fills changed over 64% of the pixels hidden by opaque objects by more
than 16 levels in at least one RGB channel. The wider fill narrowed the frame
and added steps behind the bowls. The saved background restored those areas
exactly.

After moving both braziers, the best flat-image recovery had a mean absolute
RGB error of 5.73 on a 0–255 scale across the whole image. Using the saved
background reduced it to 2.19. Correcting foreground colors against that
background reduced it further to 0.27. Fine flame edges still showed errors
on light backgrounds. This tests the value of keeping a clean background.
Generating a faithful one from a flat concept remains an open challenge.

**Study 3, Moonlit Cove.** Eight independent FLUX.1 dev FP8 generations
shared written art direction. The layer generations used no concept pixels.
The first concept omitted the board and a retry showed 5 × 5. A separately
assembled preview used six symbol designs in an exact 5 × 3 grid. All 15
cells cleared the frame. Moving, resizing and hiding props revealed intact
scenery. All 12 saved views reconstructed independently within three RGB
levels out of 255, with no holes.

Generation took 189.55 seconds and matting took 38.47 seconds, excluding
human work. The artist chose a gold frame, measured its opening, reframed
the ship and moon, flipped the chest and added procedural lighting and
shadows. The result differed from the concept. These checks establish
layering accuracy for one guided example. Automatic style matching and
dynamic relighting remain unproven.

This study established the plate-first baseline that D15 used until 26 December
2026. The [later comparison](#layer-split-comparison-evidence) led to splitting
the concept instead.

### Studies 4–6 · Aurora Palace

These studies used one winter scene with manual assistance and one seed
per subject. The 19 local ComfyUI workflows took 305 seconds of cumulative
request time. Repeatability across other concepts remains open.

**Study 4, concept fidelity.** With prompts and seeds held constant, using
reference images at 0.42 denoise increased normalized silhouette overlap
from 65.1% to 85.5% for the sorceress and from 62.2% to 87.7% for the owl.
The scores measure outlines. Faces, trim and lighting still varied. The
closest assembly reused visible frame pixels, mirrored a hidden rail and
needed a hand-corrected staff mask.

**Study 5, shared artwork.** A center crop lost both figures and clipped
the outer reels. Repositioning the same assets and adjusting the background
crop kept all 15 cells clear in Landscape and Portrait without regenerating
artwork. This supports the separation of artwork and layout in D40.

**Study 6, targeted refinement.** Replacing the owl with a fox worked after
softening the edge of the snow. Two attempts to regenerate a different
gown color changed other details of the sorceress and left much of the gown
blue. A targeted recolor preserved the silhouette. Across 18 edit pairs,
no pixels changed outside the edited group's old and new footprints,
including shadows. Independent assembly of 28 renders matched within one
level per RGB channel.

For D41, assess isolation and artistic fidelity separately. A change can
stay inside the selected group and still miss the request. Consider a
direct color adjustment for precise recoloring and an in-place comparison
with the preserved original for generated replacements.

### Layer split comparison evidence

Three ways to split a concept were compared with Build Scene on 26 December
2026, for D15. The
[full record](../journey-verification.md#layer-split-comparison--26-december-2026)
has the settings, every run and the limits.

**Engineering results.** Fifteen new concepts ran twice with each method, with no
manual step and with criteria frozen first. Two automated markers who weren't
told the method judged each screen, and a fault that either saw counts. The
numbers are screens with that fault.

| | Build Scene | Step by step | One pass | Combined |
| --- | ---: | ---: | ---: | ---: |
| Screens, of 30 runs | 26 | 20 | 21 | 21 |
| Reels | 24 | 5 | 7 | 7 |
| Frame behind the foreground | 7 | 5 | 9 | 10 |
| Foreground hidden | 25 | 10 | 16 | 17 |
| Reels hidden, where the frame separated | 3 of 26 | 12 of 17 | 6 of 8 | 11 of 18 |
| The three layers | 8 | 12 | 14 | 15 |
| Slight movement | 26 | 19 | 8 | 14 |
| **Marked faults in all** | **93** | **63** | **60** | **74** |
| Frame kept in the background, not a fault | 0 | 3 | 13 | 3 |
| Seconds for a screen, middle | 86 | 113 | 124 | 149 |

- **No method was clean.** Every screen had at least one fault. Combined had the
  most of the three new methods. Step by step had the fewest in four of the six
  rows. One pass has the lowest total partly because it kept the frame in the
  background on 13 of 21 screens, which skips the row for hidden reels.
- **At rest,** at most 1.0% of a split screen's pixels were more than 10 levels
  off the concept. On Build Scene's screens it was 82.9 to 99.1%, because it
  paints a new picture. That also makes its row for a hidden foreground hard to
  pass, so don't compare that row with the others.
- **Refusals.** All three refused the concept without a frame, as they should.
  They also refused 7 or 8 of the 28 runs on concepts with a frame.
- **What they need.** All three need Kontext, 11.9 GB, under the FLUX.1 dev
  non-commercial license family. Combined and One pass also need
  Qwen-Image-Layered, 30.2 GB, under Apache 2.0.
- **Limits.** The concepts come from one image model, on one machine. The trial's
  own assembly had two faults, which the counts include.

**The owner's verdict, 26 December 2026.** The owner judged all fifteen concepts
under neutral names, without being told the methods. They liked 11 screens each
from Combined and One pass, 8 from Step by step and none from Build Scene. They
picked Combined as the default and kept the others as options: "I don't
anticipate everything to work right the first time". The builder had
recommended Step by step. The owner's pick decides, not the count of faults
([Decision 5](../../plans/concept-layers.md#decisions)).

## Shared UI investigation · 20 December 2026

At [Emotiona revision a15f96b0](https://github.com/octadecimal/emotiona/tree/a15f96b0dd06623d6a5576daa568781f103e0eb6),
the [Studio design tokens](https://github.com/octadecimal/emotiona/blob/a15f96b0/apps/studio/src/styles.css)
still match the foundation used for the workspace studies. The
[style guide](https://github.com/octadecimal/emotiona/blob/a15f96b0/docs/studio-design/style-guide.md)
and Scenerra mockups agree on 13 px desktop body text, 32 px controls
and 40 px rows. Studio has reusable controls and feedback states inside
its application. Its inspector and header actions depend on Studio's own
stage and draft models. There is no standalone suite UI package yet.

**D50 · Shared Nx workspace.** Keep Scenerra in its current repository
until the active Emotiona Studio redesign and related work in the batch
finish. After that, bring both products into one Nx monorepo with room for
future products. Share the UI and design tokens as workspace libraries.
Keep the Ember and Emotiona themes distinct. Batch completion determines
when the move can begin. The expected date is an estimate.

**D51 · Evolve Emotiona's repository.** Once the batch in D50 is complete,
rename Emotiona's existing repository for the product family. Retain its
Nx and pnpm setup, Git history and working CI and deployment configuration.
Bring Scenerra into that workspace with its history intact. The umbrella
name remains open.

**Transition recommendation.** Use a single local UI import path for
Scenerra while the repositories are separate. Avoid introducing a temporary
package release process. Keep app state, navigation and editor behavior
with their respective products. Start sharing tokens, controls, dialogs
and feedback states as both apps need them. Test shared changes against
both products and keep deployments independent.

Emotiona already uses [Nx and pnpm](https://github.com/octadecimal/emotiona/blob/a15f96b0/package.json).
Its [workspace configuration](https://github.com/octadecimal/emotiona/blob/a15f96b0/pnpm-workspace.yaml)
currently matches `apps/*` and `packages/*`. A nested product layout such
as `apps/scenerra/studio` and `libs/shared/ui` would need corresponding
workspace discovery checks during migration.

## Where to resume

1. Use the two-theme test (D47–48) to check the first batch's scope
   before formal planning. Keep the evaluation modes beyond D73 for later.
   The client direction is strict TypeScript, React,
   Tailwind, shadcn/Radix, Hookstate, TanStack Router and PixiJS.
2. Define the minimum scene document, asset identity and layout rules.
3. When formal planning is requested, establish repository guidance, a pinned
   Upshot launcher, plan index and CI. If work lands in Scenerra's current
   repository, its protected `master` requires PRs. Require the stable CI
   check after its first successful run and before the first merge. For
   work in the shared workspace, verify the existing branch rules and
   required checks there. Decide licensing before distributing software or
   artwork.

## Later iterations

**Persistent undo and redo (D61).** Let artists choose how many recent
manual edits to retain across sessions. Preserve the distinction between
manual undo and reverting art director changes (D23).

**Shared sign-in and account administration (D71–72).** Use one account
to sign in to Emotiona and Scenerra, with separate access permissions
for each product. Preserve project ownership and privacy when linking
Scenerra accounts to the shared identity. Add a shared admin interface
to create, manage and disable accounts across the suite.

**Access outside Tailscale (D55).** Authorized users must eventually be
able to open Scenerra without joining the tailnet. Use Emotiona's
Cloudflare Tunnel setup as a reference for browser access. Preserve
project privacy (D57) and keep the VPS worker's connection to Desktop
ComfyUI private throughout.

**Collaboration and team ownership (D57).** Later, let owners invite
collaborators to specific projects. Also support team-owned projects
where membership and roles govern access. Defer invitations, team
management and permissions UI beyond the first milestone.

**D54 · Optional Rust services.** Keep NestJS and the TypeScript worker
for the first batch. Later, the backend could call a specialized Rust
service for work such as mask refinement or image comparison. Measure
local processing separately from provider wait time. A service is worth
considering when a workload needs dedicated hardware, independent scaling
or failure isolation. For a CPU bottleneck alone, first compare a local
native library with the cost of transferring artwork to a service.

**PostgreSQL migration (D58).** Revisit PostgreSQL if concurrent edits or
additional workers cause persistent write contention. Preserve project and
asset IDs, scene history and queued jobs through any migration.

**R2 as primary artwork storage (D59).** If VPS disk capacity becomes
a constraint, move primary storage to R2 through the storage adapter.
Keep an independent recovery path for the artwork after the move.

**OpenAPI (D65).** When external clients or services in other languages
need the HTTP API, generate an OpenAPI description from the shared
schemas and route definitions. Keep Zod as the source of truth and
check the generated description against the actual API.

**Persistent offline edits (D67).** Later, store unsent commands in
IndexedDB so artists can recover work after a reload or browser restart.
Reconcile that work with the saved scene before applying it.

**WebSockets (D64).** Keep event payloads independent of SSE so future
features such as live collaborative editing can use WebSockets for
frequent two-way updates without changing how jobs are stored or run.

**Workflow presets and imports (D69).** Later, let the artist or art
director choose among tested presets for style, speed or quality. Also
allow power users to import custom ComfyUI workflows and map their
inputs and outputs to the same operations. Keep a default for each
operation so artists can continue without choosing a workflow.

**Configurable visual review (D73).** Later, offer Fast, Balanced and
Thorough modes with different limits on visual checks and retries.
Keep the initial targeted review as the baseline for comparing those
modes on quality, generation time and cost.

**Greater art director autonomy (D68).** Keep individual production
operations reusable so the art director can later choose which tool
to call next as it evaluates the scene. Keep the worker responsible for
enforcing limits, cancellation and the artist's locks.

**Worker recovery and scaling (D43, D52).** Revisit recovery of interrupted
jobs after a worker crash. Consider multiple worker pools and distributed
scheduling if generation demand warrants them.

**Themed symbol generation (D46).** Generate a small set that matches the
scene. Start with a concept sheet, then create individual transparent
assets. Check style consistency, visual hierarchy, distinctive silhouettes
and legibility at actual reel size. A dedicated symbol editor can follow.

**Multiple scenes per project (D45).** Let an artist add Free Spins
alongside Base Game, switch between them and reopen each with its own
layout and edits. Start with independent scenes. Shared components and
local overrides (D34–D37) can follow separately.

**Phone companion follow-up (D44).** Revisit **Phone review** in the
[workspace mockup](../../plans/mockups/workspace/README.md#workspace). Design the first
read-only flow around checking a running generation, leaving the phone
and returning to preview the finished artwork. Reuse the project and job
state from D43. Flesh out how the view handles interrupted connections
and failed jobs. Revisit Chat, approvals and notifications separately
after read-only review works.

**Deferred.** Evaluate personal subscription-backed Chat through supported
agent interfaces separately from hosted inference, credentials and billing.
No integration was selected. Later work may include Emotiona imports, a
runtime package, lightweight animation and Spine assets. Preserve pivots and
hierarchy for that future use. Full animation authoring is outside the first
milestone.
