# Scenaria on the shared interface library

**Status:** complete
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

- **Status:** merged in #735
- **Merge:** after testing
- **Risk:** shared protocol
- **Touches:** `libs/scenaria/ui/**`, `libs/scenaria/package.json`, `apps/scenaria/studio/*.html`, `apps/scenaria/studio/public/**`, `apps/scenaria/package.json`, `apps/scenaria/project.json`, `apps/scenaria/tsconfig.build.json`, `apps/scenaria/api/private-dev.ts`, `apps/scenaria/studio/**/*.css`, `apps/scenaria/studio/live/shape.tsx`, `apps/scenaria/tests/**`, `apps/scenaria/**/*.md`, `scripts/ci/**`, `AGENTS.md`, `pnpm-lock.yaml`

Scenaria adopts the shared interface library's warm color tokens and self-hosted Inter Variable typeface, ensures shared styles load before every screen stylesheet on every built entry, removes duplicate theme color/font/focus-ring declarations from `ember.css` and `.workbench`, updates translucent/direct status colors and card links to match the mockup, fixes Inter-metric wrapping and phone bar collisions so Slice 1 stands cleanly on its own (including rebased #720 split-scene controls), and wires Scenaria's checks and release routing to `libs/shared/ui`.

Rules:

- Scenaria owns its `[data-theme="scenaria"]` palette in `libs/scenaria/ui/scenaria.css` and its 8 product-only colors in `libs/scenaria/ui/product-colors.css`, validated against `@slotbench/ui/color-names`.
- `libs/scenaria/ui/styles.ts` fixes the stylesheet import order (`@fontsource-variable/inter/index.css`, `@slotbench/ui/base.css`, `@slotbench/ui/styles.css`, `./scenaria.css`, `./product-colors.css`) and is imported first by `libs/scenaria/ui/index.tsx`, which both `main.tsx` and `scene/demo.tsx` import first so screen rules always win over shared defaults of equal specificity.
- `@slotbench/ui` and `@fontsource-variable/inter` stay `devDependencies` and `libs/scenaria/ui` stays excluded from `apps/scenaria/tsconfig.build.json`, keeping the production Node release package free of browser UI dependencies.
- Changes to `libs/shared/ui/src/` or `libs/shared/ui/package.json` run Scenaria's checks and deploy Scenaria on `main`, while `libs/shared/ui/.storybook/` changes check without deploying and Scenaria changes do not trigger Emotiona's tests.

### Slice 2: Buttons and error messages

- **Status:** merged in #771
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `libs/scenaria/ui/**`, `apps/scenaria/studio/**`, `apps/scenaria/tests/**`

Scenaria's `Button` and `FieldError` in `libs/scenaria/ui/controls.tsx` draw `@slotbench/ui/button` and `@slotbench/ui/field-error`. The old button and error styles are gone, and so is every screen's own rule for disabled buttons.

Rules:

- `Button` without a tone is the shared `secondary` button. It keeps `type="button"` and takes `size`, `wrap` and `icon`. A button whose label can be long, such as one with a layer's name, asks for `wrap`, and then breaks anywhere so that it stays inside its card.
- Screen rules select the shared class `.button`. The shared height is fixed, so a rule that sets only `min-height` no longer changes it.
- Rows that hold an icon and a name set `justify-content: flex-start` and `line-height: 20px`. Without the line height, a clipped name loses the bottom of its letters.
- `libs/scenaria/ui/ember.css` holds what the shared button has no state for: the orange line of a pressed button, and `aria-disabled` buttons, which keep the pointer so that focus and Escape still work.
- The play button on the sign-in page keeps its hint while it is disabled. A comparison choice stays bright while disabled, unless it first needs the original back.

### Slice 3: Open scene

- **Status:** merged in #780
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `apps/scenaria/studio/scene/**`, `apps/scenaria/studio/Workbench.tsx`, `apps/scenaria/studio/workspace.css`, `apps/scenaria/studio/home/Editor.tsx`, `apps/scenaria/studio/home/Review.tsx`, `apps/scenaria/studio/live/Live.tsx`, `apps/scenaria/studio/live/LiveScene.tsx`, `apps/scenaria/studio/tours/tour.css`, `apps/scenaria/tests/**`

The open scene's frame, top bar, Layers, Inspector and History use the shared buttons, fields, chips and key hint. Their own rules for these are gone.

Rules:

- `Workbench` and `SceneEditor` take `tours` and `account` apart from `status`. `account` is optional: a tour's sample scene has none. At 640px and below the account is at the bottom of the Tools menu, and Tours stays in the bar.
- `Workbench` decides this with `matchMedia('(max-width: 640px)')`, the same limit as the styles. The bar's own measured width is 2px smaller, so it must not be used for it.
- When the account moves, keyboard focus moves with it: from the bar to Tools, and from the menu back to the bar. Cancel in the unsaved changes question returns focus to Tools.
- The bar and the panel headings are 28px high only above 640px. Below that, controls are 44px, and focus rings in the bar are drawn inside the control.
- The phone bar may take two rows at 320px, at 360px with Retry, and at 390px with Retry in a tour.
- A bar with Retry, or with the tools of two splits, uses tighter spacing, so that Sign out and Inspector stay in the window. The bar is checked from 1440 to 320px, saved and offline, with a 76-letter project name and two splits.
- The Tools menu never grows past the window. It scrolls, and long account names break.
- The color field has a box of its own.

### Slice 4: Chat and comparison

- **Status:** merged in #779
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `apps/scenaria/studio/live/**`, `libs/scenaria/ui/**`, `apps/scenaria/tests/**`

The Chat panel, the shape drawing and the comparison use the shared chips, fields, joined buttons, key hint and error text. Their own rules for these are gone, and their text sizes and corners come from the theme.

Rules:

- `libs/scenaria/ui` hands on the shared `Chip`, `Dot`, `Field`, `SelectField`, `TextAreaField`, `MenuKey` and the class names for the joined buttons. Screens import them from there.
- Joined buttons keep their label on one line. When they don't fit, whole buttons move to a second row. Text is wider on Linux than on Windows, so a test of a tight fit also runs with wider letters.
- A row or card that shows a layer's name sets `min-width: 0` on the way down and breaks the name anywhere. Chat is checked at 260px, its smallest width.
- Product rules for paragraphs leave `.ui-field-error` out, so that an error keeps the shared look.
- Sliders in `live` have their own size rule and don't depend on the editor's field rule.

### Slice 5: Home, sign-in, concept review and build page

- **Status:** merged in #786
- **Merge:** on green
- **Depends on:** Slice 2
- **Touches:** `apps/scenaria/studio/home/**`, `apps/scenaria/studio/concept/**`, `apps/scenaria/studio/live/Live.tsx`, `apps/scenaria/studio/live/live.css`, `apps/scenaria/studio/EmberApp.tsx`, `apps/scenaria/studio/workspace.css`, `apps/scenaria/tests/**`

Home, sign-in, concept review and the build page use the shared card, fields, empty state, loading rows, error message and dialog. Their own rules for these are gone.

Rules:

- `libs/scenaria/ui` also hands on `EmptyState`, `ErrorState`, `Skeleton`, `panelClassName`, `dialogClassName` and `dialogActionsClassName`. It hands on only what Scenaria uses.
- Every dialog takes its frame from `dialogClassName`. The confirmation in concept review and Split again in the open scene share `.cr-confirm`, which only adds spacing and text. In a tour's sample the confirmation isn't modal, and it moves 48px to the left from 641 to 1199px to leave room for the tour's card.
- At 640px and below every top bar is 49px high, its buttons are at least 44px wide, and focus rings are drawn inside the control.
- In a top bar below 760px the account name gives way first, with an ellipsis, so that the bar is one row and Sign out stays in the window. "Generation is disabled" takes a second row. A long project name breaks anywhere.
- A dialog's buttons stay in view when its content is longer than the window.
- The tools of concept review and the build page move under the panel buttons at 760px and below.
- On the sign-in page the phone scenery from #753 and #770 stays, although the mockup hides it.
- When a class loses a rule, search for every user of that class, not only the screens of the slice. Split again lost its frame that way.

### Slice 6: Tours, production review and the last old styles

- **Status:** merged in #787
- **Merge:** on green
- **Depends on:** Slice 3, Slice 4, Slice 5
- **Touches:** `apps/scenaria/studio/tours/**`, `apps/scenaria/studio/production/**`, `apps/scenaria/studio/**/*.css`, `libs/scenaria/ui/**`, `libs/scenaria/AGENTS.md`, `apps/scenaria/tests/**`

The tour card, the Tours menu and production review use the shared look, and the old color names and button classes are gone. A test fails if a Scenaria style uses one of them again. Chat, the tour card and Split again also work in small windows.

Rules:

- Scenaria's styles use only `--color-*` and the shared text, corner and spacing names. `theme.test.ts` in `libs/scenaria/ui` rejects the old names and classes. `libs/scenaria/AGENTS.md` says when to use a shared part.
- When Chat is taller than its panel, the whole panel scrolls. The attention toggle and one of its rows never shrink away, and the messages keep 160px.
- The tour's card is never wider or taller than the window. It scrolls inside when it must, and its buttons stay in view.
- While a modal dialog is open, the workbench's keys do nothing. The button that starts a split uses `aria-disabled`, so it keeps the focus when the split is refused.
- A label on a button needs 4.5:1, also under the pointer. Production review's Remove is therefore lighter than the mark it stands for.
- The browser tests use the built page. Build `apps/scenaria` before running them after a style change.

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
