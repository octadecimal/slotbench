# Generation fidelity

**Status:** complete
**Area:** Scenaria

The owner asked for this plan on 24 December 2026, frames first. Artists can
now draw a prop's new shape (Slice 4). No cutout or frame request was good
enough to adopt, so builds still make frames and props as they did before.

On 25 December 2026 the owner chose another way to make a built game look like
its concept: split the concept into background, reels and foreground instead
of painting each layer from words (Decision 8). A separate plan will cover it.
Slices 6, 7 and 2 are therefore not kept.

[Planning index](../plans.md)

Pull request numbers below 200 in this plan belong to [the old repository](https://github.com/octadecimal/scenaria).

**Goal** A built frame keeps its four rails with no leftover backdrop, and a
prompt that asks for a different shape gives one.
Built props look like the approved concept. Only the shape changes were
delivered.

Both faults need the same kind of comparison and approval, so they share a new
plan. [Prompted redesign](prompted-redesign.md) is complete and covers changes
that keep a prop's shape. [workspace/22](workspace.md#slice-22-two-complete-creative-journeys)
owns the two artist journeys, which waited for the frame track. It has ended
with today's frames unchanged. They don't need
shape changes: step 3 asks for "a visible change", and material and color
redesigns already gave one in both themes.

On 25 December 2026 the owner also asked for Slice 8, which compares ways to
make built props look like the concept.

## Why

The [24 December rehearsals](../scenaria/journey-verification.md#temple-and-beach-with-separated-directions--24-december-2026)
carried both faults forward.

**Frames: many good paintings get bad cutouts.** The current code was replayed
on all 51 distinct frame paintings kept since 20 December.

| Measured | Result |
| --- | --- |
| Accepted | 32 of 51 |
| Accepted with a fault visible by eye | At least 9 of 32. Two lost part of a rail and five kept backdrop. The others have rough inner edges. |
| Rejected although four whole rails were painted on a plain backdrop | 4 of 19, including both failed "a golden frame" seeds. Most of the rest are old requests that painted scenes or people. |

- **Lost rails.** BiRefNet, the model that cuts out the frame, dropped rails
  that were in the painting. It sometimes kept backdrop instead.
- **Leftover backdrop.** [Frame registration](../../libs/scenaria/provider/frame-registration.ts)
  looks outward from the middle for the first strong color edge, which can be
  a shadow on the backdrop. Replaying Round 3 reproduces its debris exactly.
- **No warning.** The debris sits in the gap of up to 12 pixels between the
  approved opening and the rail. The opening itself is always cleared, so
  checking only that would pass every bad frame. The
  [rail gap check](../../apps/scenaria/worker/build-art.ts) counts the debris as rail,
  so the Inspector offers no retry.
- **Stopped builds.** Three rejected frames in a row stop a build. If half are
  rejected, that is about 1 build in 8, by arithmetic rather than measurement.

Two offline trials used the same paintings. The first removed all the backdrop
by color. It restored lost rails whole but kept shadows outside some frames.
The second cleared backdrop inside BiRefNet's outer edge and patched lost rails.
It fixed four of the five leftover-backdrop cases, including Round 3, and left
16 clean frames looking unchanged on contact sheets. Rough edges stayed rough,
the patched rails were streaky, and both failed golden seeds were accepted but
still damaged. Removing backdrop looks achievable. Restoring rails is the open
problem.

**Shape changes: the current method holds the old outline.** Over three rounds
of `flux-variant/v4`, a "much wider" pedestal went from 409 to 407, 279 to 273
and 249 to 252 pixels. A large leaf pointing right came out small, then thin
and pointing left, then thin and pointing right. The method starts from the
existing picture, and [earlier trials](prompted-redesign.md#why) found that
this ties shape to color. A redesign must also use the original crop. One
pedestal had no room to grow, but the other two did and still missed.

**Look: built props don't match the concept.** The app paints each layer from
words alone ([D15](../scenaria/design/README.md)), so no prop sees the concept. In an
informal trial on 25 December, FLUX Kontext, an image-editing model already
installed on Desktop, got the concept crop and was told to clear everything
around the object. The trial used two concepts and three seeds, judged by the
agent that ran it.

| Tried | Seen |
| --- | --- |
| Today's request | Generic props with a glossy 3D look. Rendering at 1024 instead of 768 didn't visibly help. |
| A full written description of each prop | Closer pose, parts and materials, but another object. All six sphinxes had animal faces. |
| Kontext | The concept's design, color and light in 12 of 12, once the wording said to keep the object exactly as it is |

Kontext also left pale backdrop under the chest's coins in 3 of 3 and a pale
halo on all six props in the dark scene. Its seeds barely differ, so a retry may
repeat a fault. The wording was tuned on these two concepts, a person's eye
supplied the object names, and the cutouts skipped the app's finishing. Frames
have the same gap, and Slice 5 compared Kontext for them.

## Decisions

1. **Scope and order** (24 Dec 2026). The owner asked for one short plan
   covering both faults, with frames first.
2. **Standing rules** ([AGENTS.md](../../apps/scenaria/AGENTS.md#changing-generation-defaults)).
   Compare methods on the same scenes and criteria, record manual steps, and
   update D15 or D41 before changing a default. The owner's verdict is separate
   from engineering results. Use only
   [models already installed](prompted-redesign.md#decisions).
3. **A fifth frame candidate** (25 Dec 2026). After the fourth candidate
   failed, the owner allowed one more attempt, the last. The limits, marks and
   scoring code stayed as frozen.
4. **One follow-up round with relaxed pass rules** (25 Dec 2026). The fifth
   candidate passed on the kept paintings and failed on the new ones. The owner
   approved one follow-up round: start from the fifth candidate, reject broken
   frames so they are painted again, allow thin shadow strips that can't be
   noticed, and test the result on new, unseen paintings. Earlier decisions
   stand: frames first, pale or busy-backdrop frames may be rejected or kept
   with a warning, only installed models, and no default change before the
   owner accepts the results.
5. **Painting first** (25 Dec 2026). The owner judged ten seen cutouts at their
   own size in real scenes, without knowing which was which. All five frames
   with thin strips were accepted as cutouts. One of today's faulty cutouts was
   "not good at all, many blotches". A frame the picture cuts off was "not
   good, cuts off detail", two "don't fit the game" and one "looks low
   quality". The owner then said: "fix how frames are painted first, then the
   cutout." Compare today's request with the concept's style added and with
   more room around the frame. The owner judges them side by side, and the
   cutout round uses the one they pick.
6. **Kontext joins the comparison** (25 Dec 2026). After an informal trial the
   owner said: "add Kontext to #165's frame comparison", the revision that
   added Slice 5. They judge every way of painting frames on one sheet, and the
   cutout round uses the winner. Props are planned separately.
7. **Props that look like the concept** (25 Dec 2026). Plainer design, a
   different look and soft detail all matter to the owner. Compare Kontext with
   today's build under frozen criteria, and change no default before the owner's
   verdict on the sheet. Slice 8 does this for props.
8. **Split the concept instead** (25 Dec 2026). The owner judged the 16 sets on
   Slice 5's sheet. They found no good frame in 8, and picked Kontext in 3,
   Style in 3, Style with room in 2 and today's request in none. Several
   comments praised a frame's outside and faulted its uncut inside. They then
   said the work was "a bit in the weeds before we're fundamentally able to
   generate a good looking game that is split into layers". After a separate
   exploration of the whole picture they decided: "yes, go ahead with splitting
   the concept. But I'm open to still exploring". The direction is approved.
   The splitting method is not chosen, and D15 and the generation defaults stay
   until the new plan changes them. No single frame request was picked.

## Slices

Slices 5, 6 and 7 follow Slice 1 and sit after it below, out of number order.
Paintings, private prompts and marks stay outside the repository.

### Slice 1: Compare frame cutouts

- **Status:** merged in #161
- **Merge:** on green

Five frame cutout methods were compared on 51 marked paintings. The fifth had
no scored fault there, but on 12 unseen paintings 6 of its 8 accepted frames
kept shadow or lost rails, and its warning caught none of them. No cutout is
adopted. The scoring code, its limits and the registration mapping remain.

Rules:

- Score frame cutouts with `apps/scenaria/tests/frame-scoring.ts`, and don't change its
  limits after a candidate has been scored.
- The 12 new paintings are now seen and scored, so they can't serve as unseen
  paintings again.

### Slice 5: Compare frame requests

- **Status:** merged in #167
- **Merge:** on green
- **Depends on:** Slice 1

Added a trial runner, `apps/scenaria/tools/trial-requests.ts`, that paints a frame or a prop
with any of four requests at a chosen size and fits and cuts it with the app's
own functions. Painted eight new concepts two times each with all four
requests, ran today's cutout on the 64 paintings, and recorded the inputs,
manual steps, counts and safe arms in the journey report. The owner judged the
private sheet of all 16 sets (Decision 8), and no request was adopted.

Rules:

- The app must not import `apps/scenaria/tools/trial-requests.ts`. Its tests hold a Today
  frame and a prop at the app's size to the app's result byte for byte, so a
  change to the app's request, graph, fitting or cutout shows there.
- The runner takes the painting size and the kind of layer as inputs. The prop
  comparison reuses it. A prop is painted from its own region with either
  workflow; a wider view is refused for props because it would squeeze them.
- The owner's pick on the sheet decides which request is adopted, not a count.
  Style, Style with room and Kontext are all safe to pick by the plan's rule.
- With today's cutout, none of Today's 16 frames was clean and half were
  rejected on these concepts. A later comparison can't lean on the "clean"
  half of the safety rule unless the cutout changes first.

### Slice 6: Adopt the picked frame request

- **Status:** not kept
- **Merge:** after testing
- **Depends on:** Slice 5
- **Gates:** a plan revision that records the owner's pick on Slice 5's sheet

Dropped on 25 December 2026. The owner found no good frame in half of the sets
and then chose to split the concept (Decision 8), which keeps the concept's own
frame. New builds keep today's frame request.

### Slice 7: Finish the frame cutout

- **Status:** not kept
- **Merge:** on green
- **Depends on:** Slice 5
- **Gates:** a plan revision, approved by the owner, that sets this slice's
  limits for the picked request, once Slice 6 is merged or not kept

Dropped on 25 December 2026 with Slice 6. It would have finished a cutout for
separately painted frames, which the new direction doesn't need (Decision 8).
Today's cutout stays, with the faults listed under Why.

### Slice 2: Adopt the better frame cutout

- **Status:** not kept
- **Merge:** after testing
- **Depends on:** Slice 7
- **Gates:** the owner accepts the cutouts on Slice 7's sheet, thin strips
  included

Dropped on 25 December 2026. It depended on Slice 7, so there is no better
cutout to adopt.

### Slice 3: Compare ways to change a prop's shape

- **Status:** merged in #160
- **Merge:** on green

The redrawn outline passed every request, 8/8 each, and kept the same prop. No
other method qualified for any request. A fresh design made a new object each
time and usually gave the pedestal the wrong number of steps. More room alone
didn't help `flux-variant/v4`. No default changed. The owner accepted the
redrawn outline, with the artist drawing the change.

Rules:

- For the redrawn outline, use the altered picture for the edges, the starting
  colors and the mask. Structure Control's normal start from noise wasn't
  tested here.
- Start from the revised pair for added parts: a drawing shaded like the prop
  and blended into it, with denoise 0.80. The flat drawing at 0.74 looked
  drawn on. Which of the two changes helped wasn't tested.
- Don't offer a fresh design as the same prop. Scaling it to the original
  height shrinks the body when a part is added on top.
- `placeShape` and `prepareShape` in `apps/scenaria/tools/trial-shapes.ts` are trial code.
  The app must not import them.

### Slice 4: Adopt the accepted shape method

- **Status:** merged in #164
- **Merge:** after testing
- **Depends on:** Slice 3

A request for a wider base, a leaf or handles opens a drawing step on the
prop, and the prop is painted again from that drawing with Structure Control.
It works in the local app on props with room around them. The hosted app, and
props without room, keep today's method and say why. The owner tested and
approved it on 25 December 2026.

Rules:

- The outline follows the drawing, so the drawing decides the shape and the
  request only names it.
- When it isn't clear that a request changes the shape, it keeps today's
  method.
- A drawn part must come out joined to the prop. Only that check may say it
  came out separate.
- Set hidden pixels fully opaque after resizing a painting. At some sizes the
  resize rounds 255 down to 254.

### Slice 8: Compare props painted from the concept

- **Status:** merged in #168
- **Merge:** on green

FLUX.1 Kontext props painted from the concept crop were compared with today's
on four concepts, with two objects and two seeds each. Kontext does not
qualify: 9 of 16 results pass where 12 are needed, with none in the village,
where two are needed. The faults are pieces of neighbouring objects left on
the prop, changed designs and ragged edges. Today's 16 props passed the scored
rows, but all differ in design from the concept's objects, because that method
never sees the concept. No default changed. The scoring code and its limits
remain.

Rules:

- Score single props with `apps/scenaria/tests/prop-scoring.ts`, and don't change its limits
  after a candidate has been scored.
- The app never imports `apps/scenaria/tools/trial-props.ts`.

## Considered and set aside

- **More `flux-variant/v4` settings.** Five strengths were already tried. They
  either kept the old look or lost the outline.
- **Kontext for shape changes.** It missed all four tries on 20 December, with
  detached leaves, a lost plinth and a clipped patch.
- **Larger renders or other style words for today's props.** Neither brought them
  closer to the concept. Dropping "game asset" kept the 3D look, and flat-painted
  wording changed the look but not the design.
- **Matching a Kontext prop's colors to the concept afterwards.** It added little
  once the wording kept the colors. It remains a backup.
- **A written description of the concept, for props or the background.** Deferred.
  It didn't give props the concept's design. It made backgrounds consistent
  across seeds, but painted an avenue instead of the concept's gateway, and one
  seed added a pyramid and people. Slice 8 shares one background between methods,
  so it can't answer this. The owner would first decide who writes it: the
  artist, or a vision model, which is a new dependency.
- **Erasing part of Structure Control's outline.** Not run. From the code, the
  erased picture gains a new edge at the cut, the blank area may be read as
  "leave this plain", and starting from noise loses the prop's color.
- **Nearly square frames or missing bottom rails in concepts.** The artist can
  fit the opening during review. New concept wording needs its own comparison.
- **A warning that reads the painting a second way.** It could flag leftover
  strips, but it needs a second rail reader, which is more than a short
  follow-up. Slice 7 would have rejected broken frames and flagged fallbacks.
- **Rejecting every frame that touches the picture's edge.** At Slice 1's size
  that was three of eight golden and bronze paintings, one of them only at its
  corner ornaments. That alone would stop about one build in 20. Small contacts
  went to the owner on the sheet instead.
- **Room by wording alone.** A frame painted smaller in the same picture is
  stretched back to size and loses detail.
- **Other known misses.** Mismatched pairs, "the statue" missing the material
  method, pale polished gold and ragged Keep and Remove edges have other causes.
