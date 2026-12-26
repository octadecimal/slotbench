# Generation fidelity studies

Each study belongs to a slice of [Generation fidelity](../../generation-fidelity.md).
Slice 4 has shipped, so its mockup stays in Git history under the file name
shown here. Its artwork, generation and results were simulated, and nothing was
saved.

## Draw a shape change

[Study 1](../../generation-fidelity.md#slice-4-adopt-the-accepted-shape-method)
uses `4.html`, named for its slice. The owner **approved** it on 25 December
2026 at the design stage, with the choices listed below.

Earlier that day the owner accepted the redrawn outline, with the artist
drawing the change. The study shows the smallest tool for that drawing. It
follows the Mark source pattern: the canvas zooms to the prop, and the
Inspector holds the tools.

### What to try

The strip above the editor belongs to the study. Its controls pick an example
request, switch between the local and hosted app, and choose how the next
result comes out.

1. Select **Left statue** and type "Make the base much wider with two steps".
   The composer names Structure Control and says a drawing comes first. Choose
   **Draw the change**.
2. **Stretch** is already chosen, with a box on the base. Shrink the box to
   the upper half with Shift and the arrow keys, or drag a new one, and raise
   **Width**. Move the box to the lower half and widen it more. Each stretched
   part gets a lit top edge, so the two read as steps. The dashed line is the
   room, and the labels count what is left on each side. The slider stops where
   the room ends.
3. Choose **Fruit** from the examples and draw a leaf with **Brush**. The prop
   has no green, so use **Other**. Drag past the dashed line to see a stroke
   stop there. Try **Erase**, **Undo**, **Reset** and **Show it on the canvas**.
4. Choose **Paint from drawing**. Compare the result side by side and in the
   scene. Small details differ from the original on purpose. Try **Try
   again**, **Edit the drawing**, **Apply candidate** and **Discard**. After
   applying, both versions stay under Variants.
5. Edge states. **Paint from drawing** is unavailable until something is
   drawn. **Edge vase** has no room, and the **Hosted** app has no Structure
   Control. Both fall back to today's method and say why. Set **Next result**
   to see a rejected or failed result. "Make it weathered bronze" and "Turn it
   to face left" route as they do today.

Everything except a freehand stroke works by keyboard. The layout holds from
1280 px wide.

### What the sketch test showed

Slice 3's drawings were exact, shaded shapes made in code. A rough-sketch test
on 25 December repeated its three requests on seeds 1 to 4 with a few flat
strokes and stretches. They were scripted too, with a simulated hand wobble, so
no person has drawn one yet. Crops, wording and limits were Slice 3's. Denoise
was 0.74 for the base and 0.80 for the leaf and handles. It is a feasibility
reading, not a qualification. The pictures stay outside the repository.

Every render met Slice 3's numeric limits on blind marks. The differences
were by eye: the same prop, painted and not drawn on, no smear, and the new
part joined to the body.

| Request | Sketch | By eye |
| --- | --- | --- |
| Large leaf | Plain flat strokes | 4 of 4 |
| Large leaf | Same strokes, smoothed by the tool | 4 of 4 |
| Two handles | Plain flat strokes | 0 of 4, wobbly |
| Two handles | Same strokes, smoothed by the tool | 4 of 4 |
| Wider base, two steps | Stretches, plus brushed faces | 0 of 4, lumps |
| Wider base, two steps | The same, smoothed by the tool | 0 of 4, rails |
| Wider base, two steps | Stretches only, with a lit top edge added by the tool | 4 of 4 |

- Flat strokes in one color were painted with light and material in every
  run. The artist doesn't need to shade, and a small unfilled gap was painted
  over.
- The result follows the outline almost stroke for stroke, so the tool
  smooths each stroke.
- The base took three tries. Brushing flat faces onto a stretched base failed
  twice. Two stretched strips with no edge between them mostly read as one
  block. On the third try the tool gave each stretched part a lit top edge in
  the prop's own light tone, and nothing was brushed. All four came out as two
  clean steps.

### Approved choices

- **Tools.** Stretch for a wider part and Brush for an added part, with Erase,
  Undo and Reset. Brush colors come from the prop, with one free color for
  parts the prop lacks. Stretch adds its lit top edge without being asked.
- **Stretch widens only.** A taller or narrower prop wasn't tested.
- **Room.** Drawing stops at the dashed line. A prop with no room keeps
  today's method, with a reason.
- **Result.** Side by side with the original, then in the scene. The whole
  prop is repainted, and the tool says so before and after.
- **Method name.** The composer shows "Structure Control, from your drawing".
- **Save for later.** Closes the drawing step and keeps the drawing. **Continue
  saved drawing** opens it again.

One alternative was considered: no drawing at all, with preset moves such as
"widen the base" and "add a part here" that place stock shapes. It needs less
skill, but covers only shapes someone prepared in advance.

### Prototype limits

The study's word list for shape requests is a stand-in. The slice's routing
rule decides which requests open the drawing step, and which tool.

The result is a filter over the drawing, not a painting. Rejections are
staged. Stretch moves pixels without the checks a real crop needs. Chat
search, filters and the top bar are illustrative.
