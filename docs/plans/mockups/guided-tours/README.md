# Guided tour studies

Each study belongs to a slice of [Guided tours](../../guided-tours.md). Slice 2
has shipped, so its mockup stays in Git history under the file name shown here.
Its scene, generation and results were simulated, and nothing was saved.

## Redesign a prop

[Study 1](../../guided-tours.md#slice-2-tours-menu-and-redesign-a-prop) uses
`2.html`, named for its slice. The owner **approved** it on 25 December 2026 at
the design stage, as the pattern for every tour.

It runs the app's real scene editor on the Saffron Quay sample. The menu, card,
cursor and highlight are the study's own.

### What to try

1. Open **Tours** at the top right and choose **Redesign a prop**. Watch it
   play for about 74 seconds.
2. Click in the editor while it plays. The tour stops and the card says it is
   your turn. Do what it asks and see the card change to "Done", then choose
   **Next**.
3. Take over, skip what it asks and choose **Next**. The tour does the step for
   you. Choose **Resume tour** or **Back** to have it play again.
4. At the end, choose **Try it in this sample**, **Replay** or **Back to my
   work**.

### Approved choices

- **Tours button.** At the top right of Home and in the editor's bar.
- **Menu.** It says tours use a sample scene and your projects aren't touched.
  It has **Play all**, then a row for each tour with its name, one line and a
  time.
- **During a tour.** The bar shows a "Sample scene" chip and **Exit**. A card
  sits beside the highlighted control with a title, short text, an optional
  note, progress, **Back**, **Pause** or **Play**, and **Next**.
- **Taking over.** A click or key in the editor stops the tour. The status
  reads "Playing. Click in the editor to take over.", then "Your turn." with
  what to try, then "✓ Done. Choose Next when you’re ready." **Resume tour**
  continues.
- **Moving.** **Next** performs a step you skipped. **Back** rebuilds the
  sample and replays the earlier steps instantly.
- **Eight steps.** The outcome with before and after pictures, select, describe,
  words choose the method, generate, compare, apply or keep, undo and redo. The
  fourth types a request for a wider base to show the drawing route, then
  returns to bronze.
- **End card.** **Try it in this sample**, the next tour, **Replay** and **Back
  to my work**.

The names and lines of the other five tours were shown in the menu. Their steps
have not been designed or approved. The plan's answers on reduced motion,
keyboard use, Escape, narrow windows and accounts without generation are
proposals, not part of this approval.

### Prototype limits

These are shortcuts, not design:

- The study replaces `window.fetch` to imitate the API.
- It finds controls by their visible text and follows them with timers.
- Every request on the urn returns the same saved result.
- **Play all** starts only this tour. The other rows, and "Next: Arrange the
  scene" on the end card, are unavailable.

It was played from start to finish in Chromium at 1440 × 900 and 1100 × 720.
Reduced motion, keyboard-only use, screen readers, narrower windows, real
generation and accounts with generation off were not checked.
