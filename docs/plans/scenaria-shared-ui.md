# Scenaria on the shared interface library

**Status:** active
**Area:** Scenaria
**Follows:** [Slotbench shared interface library](slotbench-shared-ui.md)

The owner approved the look on Dec 26, 2026. Merging this plan authorizes its six slices, with the merge policies below. No slice changes the server, the database or a repository setting. Merging a slice deploys Scenaria, as [its deployment rule](../../apps/scenaria/AGENTS.md#deployment) says.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [Proposals](#proposals-the-owner-has-not-confirmed) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Set aside](#considered-and-set-aside) · [Risks](#risks)

**Goal** Scenaria's interface uses the shared parts, styles and typeface in its own warm colors, and its duplicate styles are gone. Nothing in how Scenaria works changes, apart from the visible changes the owner approved.

## Why

The shared library left [Scenaria's theme and its use of the library](slotbench-shared-ui.md#left-for-later) for later. Emotiona and Mechanaria's studio use it now. Scenaria still has its own copy of the same ideas.

Measured on Dec 26, 2026:

- Scenaria's screens have about 1,750 lines of CSS in 12 files. About 53 of those lines restyle one button class, `ember-button`, for one screen or another.
- There are 156 buttons behind one small `Button` part, 17 messages behind one `FieldError` part, and about 18 text fields and lists with no shared part.
- Two of its colors are hard to see. A field's outline has a contrast of 2.38 to 1 on a card and 2.73 on a side panel, where 3 is the usual minimum. Orange text on a hovered button has 3.69, where 4.5 is the minimum. The approved colors raise them to 3.31, 3.79 and 5.12.

## Decisions

1. Scenaria takes the shared look as drawn in the mockup's first set of screens: Project home, Open scene, Comparison, Dialog and States (owner, Dec 26, 2026).
2. Text is 13px, option A in the mockup (owner, Dec 26, 2026).
3. On a phone the open scene's top bar is one row, and Sign out is in the Tools menu (owner, Dec 26, 2026).
4. The drawn phone top bar, Sign-in, Build page, Production review and Guided tour card are approved, with two known limits. The phone bar still takes two rows at 320px. It also takes two rows at 360px while a failed save shows **Retry**, and at 390px if that happens during a tour (owner, Dec 26, 2026).
5. Shared parts take a product's colors through a `data-theme` attribute (owner, Dec 25, 2026).
6. A change to Scenaria must not run Emotiona's tests (owner, Dec 24, 2026).

Every screen in the mockup is now approved. Under the [mockup rule](../../AGENTS.md#approved-mockups) it is the specification for these slices.

## Design

Everything from here to the slices is proposed. Merging the plan approves it.

### What members will see

All of this is in the approved mockup.

- The typeface is Inter on every computer. The page is slightly darker.
- Field corners go from 6px to 8px. Field outlines and orange labels are easier to see.
- The chat's filters become one joined bar, 32px high.
- An error is light text with a small red cross, without its pink box. A field with an error gets a red outline.
- The dialog is 424px wide. On a phone it slides up from the bottom.
- On a phone, controls are 44px high.
- A disabled button fades to 42%. It no longer shows its hint when the pointer is over it, with one exception in [Proposal 4](#proposals-the-owner-has-not-confirmed).
- A link on a card is cream instead of orange.

The pictures in the mockup are the specification. One of its notes calls the sign-in error red text, but the picture shows light text, as everywhere else. One detail in the pictures is also wrong. The Dialog screen labels two background buttons "Hide left panel" and "Hide Inspector". The real labels are **Left panel** and **Inspector**, and they stay.

### Colors and typeface

- **Scenaria owns its theme,** in `libs/scenaria/ui/scenaria.css`, under `[data-theme="scenaria"]`. It sets the library's 27 color names to the mockup's values. A test compares it with `@slotbench/ui/color-names`. A color change then never touches the library (Decision 6).
- **Eight colors belong only to Scenaria,** in `product-colors.css` beside the theme: the orange label on a raised button, four for a preview, and one each for keep, remove and done.
- **`data-theme` goes on `<html>`** in `index.html` and `scene.html`, and in the test pages that show the interface. `renderer.html` shows only the scene and needs none.
- **The order of the styles is fixed:** Inter, `base.css`, `styles.css`, the theme, Scenaria's colors, then Scenaria's own files. One file in `libs/scenaria/ui` imports the shared ones in that order, and `ui/index.tsx` imports it first. Scenaria's own rule then wins over a shared rule of the same weight.
- **The old color names stay as links to the new ones until Slice 6.** For example, `--panel` becomes `var(--color-card)`. Screens that have not moved then already have the right colors, and work in other branches keeps working.

### Parts

Scenaria's `Button` and `FieldError` stay and draw the shared parts inside. `Button` keeps its props and gains the library's `size`, `wrap` and `icon`, all optional. Its 156 buttons then change in one place.

| Today | Becomes |
| --- | --- |
| `Button` with no tone, `quiet` or `primary` | Shared `Button`, `secondary`, `quiet` or `primary`. Scenaria's part keeps `type="button"` as the default, because the shared one has none and would submit a form |
| `FieldError` | Shared `FieldError` |
| Text fields and lists | `Field`, `TextAreaField` and `SelectField`, or `fieldClassName` where the label is elsewhere |
| The chat's filters and the two-way switch in a comparison | The same pressed buttons with `segmentedClassName`. The shared `Segmented` part is a choice list with arrow keys, which would change how the keyboard works |
| Labels such as a state or a method | `Chip` |
| Cards on Home and in concept review | `Panel` |
| "Your first project will appear here." and similar | `EmptyState`, aligned left |
| Two messages with a button to try again | `ErrorState` |
| The concept dialog | The browser's own `<dialog>` with the library's class names. The shared `Dialog` part would bring in code this page does not need |
| The Tools menu | The browser's own `<details>`, as now, with `menuKeyClassName` for the key hints |

**The library needs no change.** It has no pressed button, busy state, checkbox, radio, slider, progress bar or hint. A few short rules in Scenaria's own files cover them, and the mockup has those rules. A part moves to the library only when a second product needs it.

### What the shared reset changes

`base.css` clears the browser's own margins, borders and heading styles. This was checked against Scenaria's screens:

- **Borders** that Scenaria sets stay. A progress bar loses the browser's own border, so one rule gives it back.
- **Bold text** changes in two places. Headings lose their weight, so one rule sets 700. Bold inside bold text would reach 900 with Inter, so one rule sets 700 there too.
- **The dialog** loses the margin that centers it, so its rule gives it back until Slice 5. In Slice 5, the library's `display: flex` would show the dialog while it is closed. One rule hides it.
- **Checkboxes and radio buttons** lose their small margin. Slice 1 checks their spacing.
- **Every button** gets a color fade of 120 milliseconds. Scenaria turns it off for people who ask for reduced motion.

### The phone top bar

The bar is one row at 640px and below, the library's own phone width. The code asks the browser the same question as the CSS, because the Workbench measures itself 2px narrower than the window. The Tools menu keeps its present rule and shows below 1100px.

- **Sign out, the account name and "Generation is disabled"** move to the bottom of the Tools menu at 640px and below. Tours stays in the bar. Sign out keeps its question about unsaved changes.
- **The Scenaria mark** hides during a tour, or when a failed save shows Retry.
- **The other pages keep Sign out in their bar.** So does the page that says the account changed, which has no Tools menu.
- **In code,** the account controls and Tours are one block today, passed down through five files. They become two, so the bar and the menu can each show their own.

### Tests, CI and deployment

- **Packages.** `@slotbench/ui` and Inter are development packages of the app, because the build puts them into the page. The release then does not carry them. The server's build must also leave out `libs/scenaria/ui`, which it compiles today.
- **The private development server** answers `.woff2` files with "not found" today. It needs the file type and the long cache time that scripts and styles have. Its security header already allows fonts from the same site.
- **Unit tests** run in Node itself, which picks up only `.test.ts` and `.test.mjs` files and cannot load CSS. A test of a part therefore imports `controls.tsx`, not `ui/index.tsx`, and compares the HTML it draws.
- **Which checks run.** Nx already runs Scenaria's checks for a library change once the packages are linked. Its own check also needs the library's files in its list of inputs. Emotiona's tests do not run for a Scenaria change.
- **The time cost is small.** Nx builds the library before Scenaria's checks, which means its Storybook. That took under 5 seconds in recent runs of Mechanaria's job. Two of Scenaria's jobs would pay it. One takes about 4 minutes and the other about 40 seconds. The browser jobs do not use Nx and pay nothing. No change is needed.
- **Which pushes deploy.** A release today depends on `apps/scenaria`, `libs/scenaria` and `libs/shared/scene`. Slice 1 adds `libs/shared/ui/src/` and the library's `package.json`. Its Storybook settings do not deploy. Its stories and tests are inside `src`, so a change to only those deploys too. That release is the same app again, and `libs/shared/scene` already works this way.

### Rules for every slice

- **A person can do the same things in the same way.** Labels, keys, focus, addresses and messages stay, except where this plan says otherwise.
- **Tours find controls by name and by class.** `data-tour`, `data-first`, `.tour-card`, `.tour-bar`, `.tour-button`, `.workbench-scene`, `.workbench-collapse`, `.workspace-inspector` and the pressed state on filters and layers all stay.
- **Pictures.** Each slice opens its mockup file first, as the [rule for referenced material](../../AGENTS.md#referenced-material) says, and compares the app with the mockup at 1440, 768 and 390px. The mockup has no 360px view, so there the rule is that nothing is cut off and the page does not scroll sideways. The open scene's bar must also fit in one row, apart from the limits in Decision 4.
- **Keyboard and motion.** Each slice walks its screens with the keyboard, checks that the focus ring shows, and checks them with reduced motion.
- **Old rules go with the screen that used them.** Each slice names what it removes.

## Proposals the owner has not confirmed

1. **The browser's own bar takes the new page color,** `#1d1a19` in place of `#242120`. This is the color a phone shows around the page, and the installed app's start color. The mockup does not show it.
2. **If the window crosses 640px while Sign out has focus,** focus follows it: to Sign out in the bar when the window grows, and to Tools when it shrinks. On a phone, choosing Cancel in the question about unsaved changes puts focus back on Tools.
3. **Between slices the live site is mixed.** After Slice 2 every screen has the new colors, typeface and buttons, but fields and cards change later, one screen at a time. The other choice is to hold all slices and merge them together, which would clash with other work for longer.
4. **The play button on the sign-in page keeps its hint while it is disabled.** With reduced motion, that hint is the only visible reason why the button does not work. It takes one short rule, which also keeps the button from lighting up under the pointer.

## What can start together

Slice 1 comes first, then Slice 2. Slices 3, 4 and 5 can then run side by side. Slice 6 is last.

- **Shared files between 3, 4 and 5.** Slices 3 and 4 both edit `LiveScene.tsx`, in different places: Slice 3 the account controls and the bar, Slice 4 the comparison. Slices 3 and 5 both edit `home/Editor.tsx`, `home/Review.tsx`, `live/Live.tsx` and `workspace.css`. Slices 4 and 5 both edit `live.css`, where the build page has a few rules. The later one rebases.
- **[Layers from the concept](concept-layers.md)** Slices 8a, 9, 9a and 10 change `live`, `scene` and `tours`. Expect conflicts with Slices 3 to 6. Slice 8b edits nothing in `studio`.
- **[Guided tours](guided-tours.md)** Slices 6a and 7 change `home`, `concept`, `live`, `tours`, `Inspector.tsx` and `SceneEditor.tsx`, and add new files for the prompt form and the build progress. Expect conflicts with Slices 3, 5 and 6. Slice 5 restyles those two parts wherever they are when it starts.
- **Animatica** changes Scenaria later. [Foundation](animatica-foundation.md) Slice 8 also edits the deploy list, the routing tests and the root `AGENTS.md`, as Slice 1 here does. [Studio](animatica-studio.md) Slices 18 and 19 change `studio`. The later one rebases.
- **[The shared scene format](shared-scene-format.md)** Slices 1 to 4 change Scenaria's libraries, but no file in `studio` or `libs/scenaria/ui`. They add new files in `apps/scenaria/tests`.
- **None of that work is a dependency.** A new screen that uses Scenaria's `Button` and the old color names gets the new look by itself until Slice 6. If those slices are about to merge, it is cheaper to let them go first.

| Slice | Waits for | About how many changed lines |
| --- | --- | --- |
| 1. Colors, typeface and CI | Nothing | 450 |
| 2. Buttons and error messages | 1 | 750 |
| 3. Open scene | 2 | 800 |
| 4. Chat and comparison | 2 | 650 |
| 5. Home, sign-in, concept review and build page | 2 | 750 |
| 6. Tours, production review and the last old styles | 3, 4, 5 | 350 |

**Merge policies.** All six wait for testing. Slice 1 has a named risk. Slice 2 changes every button on the live site at once, and the browser tests do not notice a button that is clipped or badly laid out. Slices 3 to 6 are each the last change members see on their screens. Slices 2 to 6 have no named risk. Slice 3 moves Sign out and does not change what it does.

## Slices

### Slice 1: Colors, typeface and CI

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Risk:** shared protocol
- **Touches:** `libs/scenaria/ui/**`, `libs/scenaria/package.json`, `apps/scenaria/studio/*.html`, `apps/scenaria/studio/public/**`, `apps/scenaria/package.json`, `apps/scenaria/project.json`, `apps/scenaria/tsconfig.build.json`, `apps/scenaria/api/private-dev.ts`, `apps/scenaria/studio/**/*.css`, `apps/scenaria/studio/live/shape.tsx`, `apps/scenaria/tests/**`, `apps/scenaria/**/*.md`, `scripts/ci/**`, `AGENTS.md`, `pnpm-lock.yaml`

Scenaria gets its theme and Inter, and CI learns that Scenaria uses the library. The risk is the rule for which pushes deploy a release.

Mockup: [Scenaria on the shared library](mockups/scenaria-shared-ui/1.html). Only the colors and the typeface, in entries Project home, Open scene, Comparison, Dialog, States, Sign-in, Build page, Production review and Guided tour. The parts keep their present shape until their own slice.

**Outcome** Every screen has the approved colors and typeface. A change to the library's code runs Scenaria's checks and deploys it.

**Changes for members** The text is in Inter, the page is slightly darker, and field outlines are easier to see.

The slice covers:

- The theme, Scenaria's eight own colors, the file that imports the shared styles in order, and the test for the color names.
- `data-theme` on the two pages and in the test pages: `workbench-preview.ts` and those built in `workbench-chat.spec.ts`, `tours.spec.ts` and `production-callbacks.spec.ts`. The last one joins every built file that is not a script as CSS. It must take only `.css` files and put the font inside them, as the other two do. `workbench-chat.tsx` must import the parts before the chat's own styles.
- The rules that undo parts of the reset, [listed above](#what-the-shared-reset-changes).
- The old color names as links to the new ones, `--workbench-quiet`, `--workbench-preview` and `--workbench-warning` included. **Removed:** the Workbench's own values for `--canvas`, `--well` and `--muted`, which equal the theme's, and `ember.css`'s color values, font and focus ring.
- The colors and the typeface that the shape drawing sets in code, in `shape.tsx`.
- The page color in the two pages, `renderer.html`, the app manifest and the sign-in page (Proposal 1).
- Fonts in the private development server, the packages, the server build and the inputs of Scenaria's check.
- The deploy list in `route-table.mjs`. In the routing tests, the case for a library change now expects Scenaria's jobs. The case that adds a link from Scenaria to the library needs another target, because that link now exists. `route.test.mjs` checks that the library's code deploys and its Storybook settings do not.
- The three places that say what deploys Scenaria: the root `AGENTS.md`, the app's `AGENTS.md` and the release guide.

**Verify** The theme test and the routing tests. `private-dev.test.ts` and `private-dev.spec.ts` with a font file. `icons.spec.ts` with the new page color, and the exact colors in `workbench-chat.spec.ts`. The release package has no `@slotbench/ui` in it, and the server build has no `libs/scenaria/ui`. `sign-in.spec.ts` and `tours-project.spec.ts` still fit, because Inter is wider than Segoe UI in places. Pictures of every screen before and after, to find anything that moved. Text and outline contrast on the changed pairs.

### Slice 2: Buttons and error messages

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 1
- **Touches:** `libs/scenaria/ui/**`, `apps/scenaria/studio/**`, `apps/scenaria/tests/**`

Scenaria's `Button` and `FieldError` draw the shared parts, and the old button and error styles go.

Mockup: [Scenaria on the shared library](mockups/scenaria-shared-ui/2.html). The buttons and error messages in entries Project home, Open scene, Comparison, Dialog, Sign-in, Build page, Production review and Guided tour, except the phone width of Open scene's top bar. Also all of States apart from its fields, empty state and skeleton.

**Outcome** Every button and error message on every screen has the shared look, with no change to what it does.

**Changes for members** Buttons fade when disabled and keep one shape everywhere. Errors lose their pink box. On a phone, buttons are 44px high, except in the open scene's top bar, which follows in Slice 3.

The slice covers:

- The two parts, with [the three new props](#parts). A shared button has a fixed height and keeps its content on one line, so a button whose label wraps today asks for `wrap`.
- Buttons that hold more than one line keep their layout: project rows, the concept tray's pictures, History's snapshots and the comparison's choices. So do the handles that move and resize a region in concept review. The mockup does not draw those handles and leaves out part of their rule.
- `PanelToggle` writes **Left panel** with its capital letter itself. The style that does it today has no effect on a shared button.
- The pressed look: an orange line inside the bottom edge, which wins over the shared hover style.
- The one plain button that uses the old class, **Earlier messages** in `Jobs.tsx`. The other 11 plain buttons are tiles, tabs, handles and rows and keep their own look, apart from the filters in Slice 4.
- The Workbench bar and the panel headings stay at 28px on every width until Slice 3. Taller buttons would otherwise push the phone bar to more rows.
- The hint on the sign-in page's disabled play button (Proposal 4). No other disabled button gives its reason only in a hint.
- **Removed:** `.ember-button` and its tones, `.ember-error`, and every screen's own rules for disabled buttons, the tour card's included. One stays: a choice in the comparison looks bright while disabled, unless it first needs the original back. The mockup's CSS leaves out that exception, and today's behavior wins. The rules that place or size a button on one screen stay under a new class name until that screen's slice.

**Verify** A unit test that `Button` still has `type="button"` and passes on its attributes, and that an empty `FieldError` draws nothing. All of Scenaria's browser tests, since every screen changes. `sign-in.spec.ts` keeps its exact positions. `tours-project.spec.ts` keeps the bar on one row at 1100px. `reels.spec.ts` keeps the Spin button's width. Pictures of the listed entries at the three widths, and before and after pictures of the buttons the mockup does not draw. Focus ring, pressed, hover, disabled and busy, each with the keyboard and the pointer.

### Slice 3: Open scene

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 2
- **Touches:** `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/Workbench.tsx`, `apps/scenaria/studio/workspace.css`, `apps/scenaria/studio/home/Editor.tsx`, `apps/scenaria/studio/home/Review.tsx`, `apps/scenaria/studio/live/Live.tsx`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/studio/tours/tour.css`, `apps/scenaria/tests/**`

The open scene's frame, top bar, Layers, Inspector and History take the shared look, and the phone bar becomes one row.

Mockup: [Scenaria on the shared library](mockups/scenaria-shared-ui/3.html). Entry Open scene in both states, Menu closed and Tools menu open: everything except the Chat panel. Also the fields in entry States.

**Outcome** The open scene matches the mockup at every width, and on a phone its bar is one row.

**Changes for members** On a phone, the scene gets more room, and Sign out is in the Tools menu. Fields in the Inspector have the shared look.

The slice covers:

- [The phone bar](#the-phone-top-bar): Tours and the account controls passed separately, the account at the bottom of the Tools menu, and the mark that hides. The scene demo's **Switch demo account** counts as an account control. The account is a new optional value beside `status`, so a tour's sample scene, which has none, needs no change.
- The focus rule in Proposal 2. Escape still closes the menu and returns to Tools, and there are still no arrow keys in it.
- The Inspector's number fields, lists and checkboxes, the Layers rows and the History list. The color field keeps a box of its own when the general field rule goes.
- The label above the scene, such as **Current scene**, as a `Chip` with its dot.
- The six buttons in the bar's tools and the Tools menu use the `quiet` tone, as drawn.
- A tour's **Sample scene** label gets small corners and hides on a phone.
- The 28px height for the bar and the panel headings, now only above 640px.
- **Removed from `scene.css`:** the field rule, the bar's own button and Tools sizes, the rules below 520px, which hide the mark, the scene label's box, the key hint rule and the 14px text. From `workspace.css`: the panel heading's button sizes.

**Verify** `tours-project.spec.ts` checks the bar at widths from 1440 to 320, and expects Sign out in it. In an open scene at 640px and below it now looks in the Tools menu, with a long account name, generation disabled and a failed save. Home and concept review keep the present check. A new test covers one row at 390 and 360px, the two-row limits, the change between 640 and 641px, Sign out from the menu with and without unsaved changes, and the focus rule in both directions. `scene.spec.ts`, `reels.spec.ts` and the Sign out steps in `live.spec.ts` still pass. Pictures at the three widths, with the menu closed and open.

### Slice 4: Chat and comparison

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 2
- **Touches:** `apps/scenaria/studio/live/**`, `libs/scenaria/ui/**`, `apps/scenaria/tests/**`

The Chat panel, the shape drawing and the comparison take the shared look.

Mockup: [Scenaria on the shared library](mockups/scenaria-shared-ui/4.html). The Chat panel in entry Open scene, and entry Comparison.

**Outcome** Chat and the comparison match the mockup, and filters, search and tours work as before.

**Changes for members** The chat's filters are one joined bar.

The slice covers:

- The filters and the comparison's two-way switch with the shared segmented style. They keep their buttons, their pressed state and their keys.
- Chips, the find field, the prompt field, the list for a retry method and the sliders.
- The other plain error lines in `live`, with the shared error text.
- The comparison's divider and labels, in the theme's colors.
- **Removed from `conversation.css` and `live.css`:** the prompt field, chip, filter, find label, key hint and two-way switch rules.

**Verify** `workbench-chat.spec.ts`, with its exact colors and its dashed border. `live.spec.ts`, `redesign.spec.ts` and the tours that filter the chat or open a comparison: `tours-arrange.spec.ts` keeps the card clear of the ring and the board. A keyboard walk through filters, find, a candidate and the comparison's divider. Pictures at the three widths, with a search that finds nothing.

### Slice 5: Home, sign-in, concept review and build page

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 2
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/live/Live.tsx`, `apps/scenaria/studio/live/live.css`, `apps/scenaria/studio/EmberApp.tsx`, `apps/scenaria/studio/workspace.css`, `apps/scenaria/tests/**`

The pages before a scene take the shared look, along with the concept dialog.

Mockup: [Scenaria on the shared library](mockups/scenaria-shared-ui/5.html). Entries Project home, Dialog, Sign-in in all three states and Build page in both states, and the empty state and skeleton in entry States.

**Outcome** Every page before the editor matches the mockup.

**Changes for members** Cards, fields and the sign-in form have the shared look. The dialog slides up on a phone. Gray rows show where projects will be while the list loads. Two messages with a way to try again show the button under the text.

The slice covers:

- Home: the prompt card as a panel, its fields, the project rows, the empty state and the loading rows. A screen reader still hears the same loading message. The loading rows have no icon, as drawn. The copy of Home in `EmberApp.tsx`, a development page, changes with it.
- Sign-in: the shared fields and error, with the form's controls at 44px. The carousel changes only its colors.
- Concept review: its fields and the dialog, with the library's class names on the browser's own element. Escape, the focus it opens with and the radio choices stay.
- "Could not load new messages." in `Jobs.tsx`, which the Chat panel also shows, and "Scene unavailable." on the build page, as `ErrorState` with the same words and buttons.
- The build page: its message, buttons and progress. At 760px and below its tools move under the panel buttons, as concept review's do today.
- **Removed:** the prompt card's frame and text field in `home.css` and `workspace.css`, the concept field rule and the dialog's frame in `concept.css`, and the field, error and submit rules in `sign-in.css`. `sign-in.css` also loses its own page background and its text size variable.

**Verify** `sign-in.spec.ts`: exact positions at 1440 and below, no tab cut off at 320px, and no fade with reduced motion. `home.spec.ts`, `concept.spec.ts`, `journeys.spec.ts`, `tours-home.spec.ts` and `build-scene.spec.ts` for the build page. The closed dialog does not show and takes no space. The dialog opened, cancelled and confirmed with the keyboard at 1440 and 390px. Pictures at the three widths for each entry and state.

### Slice 6: Tours, production review and the last old styles

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 3, Slice 4, Slice 5
- **Touches:** `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/production/**`, `apps/scenaria/studio/**/*.css`, `libs/scenaria/ui/**`, `libs/scenaria/AGENTS.md`, `apps/scenaria/tests/**`

The tour card, the Tours menu and production review take the shared look. Nothing uses the old names after that, so they go.

Mockup: [Scenaria on the shared library](mockups/scenaria-shared-ui/6.html). Entry Guided tour in states Step, Opening card and End card, and entry Production review in states Review, Refine cutout and Compare.

**Outcome** Every screen matches the mockup, and no old button class, error class or color name is left.

**Changes for members** The tour card and the Tours menu have the shared look. Production review is only on the development server, so members do not see it.

The slice covers:

- The tour card's panel, buttons, progress and end card, and the rows of the Tours menu.
- Production review's fields, buttons and compare view. At 760px and below its tools move under the panel buttons, as drawn.
- **Removed:** production review's field rules and the round ends of its layer label, the old color names in `ember.css`, and any button sizing left over from Slice 2. The dividers, the comparison and the panel buttons stay in `ember.css`, because the library has none of them.
- A small test that fails if a Scenaria style uses an old class or an old color name.
- A short section in `libs/scenaria/AGENTS.md`: where the theme is, when to use a shared part, and which rules are Scenaria's own.

**Verify** All tour tests, with the card's place, its keys, and playing with reduced motion. `production-callbacks.spec.ts`. The new test for old names. A last pass over every entry in the mockup at 1440, 768 and 390px, and over every screen at 360px, as the owner's test list.

## Considered and set aside

- **Moving each button to the shared part by hand.** It would edit 156 places and clash with all current work. Scenaria's own `Button` does it in one.
- **The library's menu and dialog parts.** They bring a dependency and new arrow keys. The browser's own elements work and are tested.
- **Adding a pressed button, a checkbox, a slider and a hint to the library.** Only Scenaria needs them in this form, and a library change runs three products' checks.
- **A list that keeps the library's stories and tests from deploying Scenaria.** It needs new code in the routing script to avoid a harmless release.
- **Taking the library's build out of Scenaria's checks.** It saves about 5 seconds and makes Scenaria's settings differ from the other projects.
- **A Storybook in Scenaria's colors.** Mechanaria has one for its own parts. Scenaria's parts are few, and its screens are the test.
- **Larger text, option B in the mockup.** The owner chose 13px (Decision 2).

## Risks

- **A shared rule changes a screen nobody looked at.** The reset touches everything. Slice 1 takes pictures of every screen before and after, before any part moves.
- **The order of the styles changes in a build.** A test page that imports a screen before the parts would show a different result from the app. One file sets the order, and Slice 1 fixes the one page that has it wrong.
- **Inter is wider.** Bars and tabs that just fit may not. The browser tests already check the tightest: the bar at 1100px and the sign-in tabs at 320px.
- **Tours lose a control.** They find controls by name and class. The names in [Rules for every slice](#rules-for-every-slice) stay, and the tour tests run in every slice.
- **A library change now also deploys Scenaria.** Its checks run first. If the new release does not start, the server goes back to the one before, as the [release guide](../../apps/scenaria/hosted/release/README.md) says.
- **Conflicts with current work.** Scenes and tours are changing quickly. The slices are small, and the old names work until Slice 6.
