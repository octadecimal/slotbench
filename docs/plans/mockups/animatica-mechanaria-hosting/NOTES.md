# The pages behind the sign-in

This folder is the visual specification for Slices 3, 4 and 5 of [Animatica and Mechanaria online](../../animatica-mechanaria-hosting.md). The owner approved all three pages on Dec 26, 2026: *"approved as recommended"*. A slice's own pull request deletes its page.

| File | Slice | SHA-256 |
| --- | --- | --- |
| [`3.html`](3.html) | 3: the studio's top bar and its messages | `ab5cc219c6c41e6c200fd9c2f358ed85c653d899d7753e134fabdc4d8a8f51f5` |
| [`4.html`](4.html) | 4: Mechanaria's start page | `dc03ae3c9712ef839974584e1923e31da9d7d86580f9632d5a3c905328706b4b` |
| [`5.html`](5.html) | 5: Animatica's plain page | `0b70d0abfb9a0c687cca5e13b7c4a8ffe577fe04a017f756433297652b882917` |

- **Open a state by its link,** such as `3.html#full`. The strip above the dashed line belongs to the mockup and not to the product. `?bare=1` hides it.
- **If a file cannot be opened or does not match its checksum, stop and report it.** See [Referenced material](../../../../AGENTS.md#referenced-material).
- **Not drawn, but approved with the pages:** in the online studio, the mark and the name at the top left lead back to the start page.
- Below the studio's bar, `3.html` is only a likeness of the studio. Follow the real studio there.

## Every state and its words

### 3.html, the studio

The chip is beside the game's name. "Off" means dimmed, but still reached by the keyboard.

| State | Link | Chip | Message, exactly | Buttons |
| --- | --- | --- | --- | --- |
| First visit | `#original` | Original game | None | Save and Start again off, Download on |
| Unsaved | `#unsaved` | Unsaved changes | None | All on |
| Saving | `#saving` | Unsaved changes | None | Save, Download and Start again off |
| Saved | `#saved` | Saved in this browser only | None | Save off, Download and Start again on |
| The question | `#start-again` | As before | See below | Cancel, Download, Start again |
| After it | `#after-start-again` | Original game | None. The original value is back | As on the first visit. The focus is on Start again |
| Another tab | `#other-tab` | Unsaved changes | This game was changed in another tab, so your changes here were not saved. They are still on this page. Download them as a file, or load the other copy and lose them. | In the message: Download, Load other copy. Save off |
| Over 1 MB | `#too-large` | Unsaved changes | This game is over 1 MB, which is too large to save in this browser. Your changes are still on this page, but closing it loses them. Download them as a file. | In the message: Download. Save on |
| Storage full | `#full` | Unsaved changes | This browser has no space left, so your changes were not saved. Your changes are still on this page, but closing it loses them. Download them as a file. | In the message: Download. Save on, to try again |
| No storage | `#no-storage` | Original game, then Unsaved changes | This browser does not let the studio save anything. You can still change the game, but closing this page loses your changes. Download them as a file. | In the message: Download. Save off |
| Download when it cannot save | `#download-not-saved` | Unsaved changes | The first sentence of the message that applies, then: The file you just downloaded has your changes. Closing this page loses them here. | As before |
| The same, another tab | From `#other-tab` | Unsaved changes | The first sentence, then: The file you just downloaded has your changes. You can now load the other copy. | As before |
| Cannot open | `#cannot-open` | No bar, only the name | **This version of the studio cannot open your copy.** Your copy of Pocket Lines is still in this browser, unchanged. Download it to keep it, or start again with the original game. | Download, Start again |
| The question there | `#cannot-open-question` | | The same question | The same |

- **The page for a copy that cannot open** has its title without a full stop. Under "What does not fit" it lists today's technical messages. "schemaVersion: Invalid input: expected 2" is an example.
- **The question:** "Start again with the original game?" Then: "This deletes all your changes to Pocket Lines in this browser. You cannot get them back. To keep them, download the game first." Its Download leaves the question open.
- **Hints:** "Save in this browser (Ctrl+S or ⌘S)", "Save, then download the game's file, game.json", "Delete your changes and bring the original game back". Without storage, Save's hint is "This browser does not let the studio save anything."

These have no drawing of their own, because they only change the words:

| Today | Online |
| --- | --- |
| The studio could not save the file. | The studio could not save your changes in this browser. |
| Loading the file. Save is available when loading finishes. | Loading the other copy. You can save when it is ready. |
| The document changed while the file was loading. You can load it again. | You changed the game while the other copy was loading, so it was not loaded. |
| (the storage's own error on loading) | The other copy could not be loaded. |

### 4.html and 5.html

"mira" stands for the username.

| State | Link | Words |
| --- | --- | --- |
| Signed in, Mechanaria | `#signed-in` | Signed in as mira · Mechanaria · **Open the studio** · Change the game Pocket Lines and see it run. Your changes stay in this browser. · **Play Pocket Lines** · With play money. · **Sign out** |
| On a screen up to 960 px | The same | Also: The studio is made for a computer. On a small screen it scrolls sideways. |
| Signed in, Animatica | `#signed-in` | Signed in as mira · Animatica · The editor is not here yet. · **Sign out** |
| Asking who is signed in | `#asking` | Nothing for 0.3 seconds, then: Checking who is signed in… |
| No answer to that | `#asking-no-answer` | Could not check who is signed in · Check your connection, then try again. · **Try again** |
| Signing out | `#signing-out` | **Signing out…**, off. The approved sign-in page then replaces this one |
| No answer to sign-out | `#sign-out-no-answer` | Could not confirm sign-out, so you may still be signed in. Check your connection, then try again. · **Sign out**, on |

## Where each value comes from

| Values | Source |
| --- | --- |
| Pages 4 and 5: bar, backdrop, panel, heading, footer, sizes, colors, mark | The approved sign-in pages. Their style sheet is copied without the carousel |
| The panel in the middle | The sign-in page's own rule for a panel without the carousel |
| 44 px controls and 16 px gaps | `.sign-in-form` on the sign-in page |
| The panel's arrival | `car-arrive`, 0.3 s. The 0.3 s wait is that of the shared `Skeleton` |
| Page 3: every style above "What Slice 3 adds" | The style sheets of `libs/shared/ui`, Mechanaria's theme, the studio's parts and views, `shell.css` and `save-controls.css`, copied whole |
| The question | The shared `ConfirmDialog`, with its `extraAction` for Download |
| The message below the bar | `Banner`, as `file-notice.tsx` uses it today |
| Errors | The shared `FieldError` and `ErrorState` |
| The picture of the game | `libs/shared/scene/fixtures/reference.png` |

Below the bar, 3.html is only a likeness of the studio. Its names and settings are real, but most of it does nothing.

## What the mockup adds to the plan, and why

- **The chip "Original game".** On a first visit and after Start again nothing is saved, so "Saved" would be untrue. It also confirms that Start again worked, without one more message.
- **"Only" in "Saved in this browser only".** It is the one place where a person always sees where the work is.
- **Download inside the messages and the question.** Each of them asks for it. On a phone the bar's own button is off the screen.
- **A sentence after a Download that could not save.** Otherwise the message still says "Download them", and a person wonders if it worked.
- **"Signed in as mira".** The page has the name from the server, and the line mirrors "Sign in to" on the page before.
- **A page for no answer to "who is signed in?".** Without it that page stays empty, or a signed-in person sees the sign-in form.
- **One line under each choice.** The studio's line says where changes stay, before anybody starts.

## Differences from today's studio

- Up to 1360 px wide, the caption "This game links to" is hidden but still read aloud, and the gaps are 10 px instead of 12. With the two new buttons, the full bar needs about 1,330 px.
- The message has "Load other copy" for "Load again", and shows it only for another tab. When saving failed, loading would throw the changes away, and Undo does the rest.
- The whole message is one alert. Today only its first sentence is.
- The page for a copy that cannot open has no columns, so it can be read on a phone. Today's failure sits inside the empty studio.
- On a phone, the buttons in this group and in the message are 44 px high, the message stays in view while the studio scrolls sideways, and the studio is 1,240 px wide instead of 1,180.

## What a builder must know

- **The studio's page needs `minimum-scale=1` in its viewport tag.** Without it, a phone lays fixed parts out on the full width of the studio. In Chromium's phone mode the question then opened far below the screen. A person can still zoom in, but not out.
- **Download needs the document itself,** which `StudioDocument` does not give out today. For a copy that cannot open it needs the kept text, unchanged.
- **The storage must say at once that it cannot save,** not only at the first Save. Today a storage has no way to say so when it opens.
- **"Original game" and Start again compare with the game in the build.** Start again deletes the entry instead of saving the original, so that a later release brings its own newer original.
- **In another tab, Start again counts as a change.** The words fit both cases.
- **Only a copy that breaks the document's format reaches "Cannot open".** A setting or module that a new version no longer has opens the studio as today, with a count of errors.
- **The copy belongs to the browser, not to the account.** The next person who signs in on the same browser sees it. Signing out does not delete it.
- **The new buttons and words are for the online storage only.** `dev`, `edit` and `try-save` keep today's bar.
- **Off buttons use `aria-disabled`,** so that the focus is not lost while signing out or saving. After signing in, move the focus to the heading.
- **Pocket Lines has no way back either.** On a phone the browser's Back does it.

## The shared interface library

`libs/shared/ui` needs no change. `Button`, `buttonClassName`, `Panel`, `Chip`, `ConfirmDialog`, `ErrorState` and `FieldError` have what the pages use. This comes from reading the library, not from building with it. The three CSS rules for the studio belong in its own `shell.css` and `save-controls.css`.

## What was not checked

The mockups were checked in headless Chromium at 1440, 960, 390 and 320 wide, and the studio at 1366, 1280 and 1180 too. They were not compared with the running studio, and not opened on a real phone, in Safari, in Firefox or with a screen reader.
