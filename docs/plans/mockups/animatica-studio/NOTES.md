# The approved mockup of Animatica's main screen

This folder is the visual specification for the slices of the [Animatica studio plan](../../animatica-studio.md). The owner approved revision 4 of the study `animatica-main-screen` on Dec 26, 2026: _"All are approved."_

- **`1.html`, `3.html` to `6.html` and `8.html` to `13.html` are the same page**, one copy for each slice that follows it. A slice's own pull request deletes its copy.
- **`5-additions.html`** (`5c92e51317f060879fe4d18237ae4cc83d12bbc87a5d1c5a82785aaf31b6e0fb`) holds the seven approved Slice 5 additions (`?s=bar`, `?s=nolay`, `?s=menu`, `?s=rename`, `?s=taken`, `?s=used`, `?s=over`) that `5.html` does not show.
- **`10-additions.html`** (`56dffd23611702f1e71d16d519aec02eb56f9ea7b66b7f299c5ee86728926ad2`) holds the seven approved Slice 10 additions (`?s=new`, `?s=list`, `?s=sheen`, `?s=glow`, `?s=embers`, `?s=coins`, `?s=limit`) that `10.html` does not show.
- **`11-additions.html`** (`207d023573c41e8952f2f8330f6d769fd91220d7f44b8dfce3dc1c77feb69556`) holds the thirteen approved Slice 11 additions (`?s=new`, `?s=turn`, `?s=style`, `?s=wait`, `?s=ready`, `?s=burst`, `?s=size`, `?s=used`, `?s=particle`, `?s=forfx`, `?s=away`, `?s=busy`, `?s=stopped`) that `11.html` does not show, with the five approved points: new pictures belong to the scene; "the picture maker", never "Desktop"; room for the value at Speed; real sizes in the examples; at least 12 pictures and 24 a second.
- **`12-additions.html`** (`8d99ef218b72441810d1e1d4ef2d23bf97d308248b52a427aca56d1771a669d0`) holds the eleven approved Slice 12 additions (`?s=resize`, `?s=whole`, `?s=add`, `?s=marker`, `?s=mrename`, `?s=mtaken`, `?s=empty`, `?s=end`, `?s=new`, `?s=place`, `?s=game`) that `12.html` does not show.
- **`13-additions.html`** (`e21589668ba5cc3f462ca4b7fb3a7bbc2c1264565069688506df1ed4d5520360`) holds the six approved Slice 13 additions (`?s=idle`, `?s=land`, `?s=done`, `?s=nobig`, `?s=none`, `?s=noneidle`) that `13.html` does not show, with the three approved additions (shortened phone note, three alike winning places, and no amount/promise).
- **`14.html` to `17.html` and `19.html` do not exist yet.** They will hold revision 5, which Slice 1 of the plan makes and the owner approves. Slices 14 to 17 and 19 cannot start without them. Do not build those slices from revision 4. `18a.html` does not exist yet either. It will hold new screens, which Slice 17a makes and the owner approves.
- **Follow only the files in this folder.** Revisions 1 to 3, the working folder `main-screen` and the trial's demo are kept as history. They are not specifications.
- **Open a state by its link**, such as `1.html#E-parts`. The table in the plan names the links for each slice. Everything above the dashed line belongs to the mockup and not to the product.
- **If a file here cannot be opened or does not match its checksum, stop and report it.** See [Referenced material](../../../../AGENTS.md#referenced-material).

The plan settles all seven points under "Concerns to decide" below. Where these notes and the plan's decisions disagree, the plan wins. The rest of this page is what came with revision 4, unchanged. The folders and captures that it names are in `C:\code\animatica-mockups\`, on the laptop (Strix) and on Desktop, and not in the repository. At 390 wide, the captures cover only states A, E and I, and none shows a frames clip's panel. Capture those from the page.

## Revision 5, waiting for the owner

Slice 1 made this page. **It is not approved, so do not build from it.** It is not in this folder. It is `C:\code\animatica-mockup-drafts\main-screen-r5\index.html` on the laptop (Strix), with the SHA-256 `43681ccfdc707001cbe37403585ed6beeb7ed8982fe9aafac611f57c259d74c4`. Its captures are in `main-screen-r5-shots` beside it, as `pair-<state>-<width>.png` with revision 4 on the left.

| State | What changed |
| --- | --- |
| `#E-ask` | **Check the parts** is the main button. **Approve the cut** replaces it after the check. Three steps show where the user is. |
| `#E-parts` | The way on is **Nothing to fix** or **Apply marks**. The effect of swapping two names is said before the swap. |
| `#E-fixed`, `#E-approved` | The painted-in area becomes one of the scene's pictures and counts as artwork. |
| `#E-neutral`, `#E-neutral-parts` | A redraw is looked at twice, first the picture and then its parts. Only the second look can replace the picture. |
| `#E-neutral-plain` | The redraw without a list of changes. |
| `#E-refused` | An undo is refused because the picture has changed in Scenaria since. |
| `#E-bones`, `#E-bones-new` | Bones and parts open for every element, also for one without a clip. |
| `#I-list`, `#I-look` | The flag says "compare old and new". The flag, his row and his picture all open the comparison. |
| `#I-kept` | The previous picture was kept. The panel, his row and the scene all show it. |
| `#J-waiting`, `#J-kept`, `#J-hosted` | Scenaria's notice in its own theme: nobody has looked yet, the previous picture was kept, and no Animatica to link to. |

`#I-done` and every state that the table leaves out are as in revision 4. A link that ends in `~try`, such as `#E-ask~try`, hides everything that belongs to the mockup. Use `#E-ask~try` and `#I-list~try` for the trial with a newcomer.

## Check the files

Each page in this folder has the SHA-256 `7995f632ab6a52041858155de8ffc2e9dc60fd54b84d3afd6e5a26782acff216`. Compare it with `Get-FileHash` in PowerShell or `sha256sum` in Git Bash.

For a folder, this prints the number of files and one checksum for all of them:

```powershell
$root = 'C:\code\animatica-mockups\main-screen-r4-approved\shots'; $filter = 'r4-*.png'
[string[]]$lines = Get-ChildItem $root -Recurse -File -Filter $filter |
  Where-Object FullName -NotMatch '\\node_modules\\' |
  ForEach-Object { $_.FullName.Substring($root.Length).Replace('\', '/') + ' ' + (Get-FileHash $_.FullName).Hash.ToLower() }
[Array]::Sort($lines, [StringComparer]::Ordinal)
$bytes = [Text.Encoding]::UTF8.GetBytes($lines -join "`n")
$hash = [Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
"$($lines.Count) $([BitConverter]::ToString($hash).Replace('-', '').ToLower())"
```

| Root                                                                            | Filter     | Files | Checksum on both machines, Dec 26, 2026                            |
| ------------------------------------------------------------------------------- | ---------- | ----: | ------------------------------------------------------------------ |
| `C:\code\animatica-mockups\main-screen-r4-approved\shots`                       | `r4-*.png` |    61 | `6a389b3cd8705468b4afb8ed070381d8ac337d8943d1fac8194f5a1208b23ced` |
| `C:\code\animatica-mockups\main-screen-r4-approved`                             | `*`        |   245 | `d25f5d3f117834b2d2970d29081652f3bd851e652c52a9477255c3821ef46ab2` |
| `C:\code\animatica-mockups`, with the earlier revisions and the mockup's source | `*`        | 1,160 | `37b3daea3720fc8995af5bccf0ba6bf9f9f3d5ed63af867619298883630f24b6` |

---

## Notes that came with revision 4

Study `animatica-main-screen`. The owner approved the side panel in revision 1 (_"1, on the side"_) and the colours in revision 3 (_"rose calm"_). The question now: **are the new checks clear?**

Open `index.html`. It is one file with no network requests. The bar above the dashed line changes the state.

**Links.** `#E-parts` is state E, step "Check parts". Old links ending in `~2`, `~4` or `@1` still open their state, in Rose calm. Useful ones: `#E-parts`, `#E-fixed`, `#E-neutral`, `#F-sparkle`, `#H-win`, `#I`, `#I-look`.

Earlier revisions are kept in `main-screen-r1-approved-layout`, `main-screen-r2-themes` and `main-screen-r3-approved-rose-calm`.

### What was added, and why

### One theme

Rose calm only. The switch, Rose on wine and Sage are gone.

### A place the game picks (F Sparkle, H Win)

Only the game knows where a win landed, so a clip can now say "Where the game picks".

- A violet box says "Mechanaria picks the place", and the outline in the scene says "Example. The game picks the real place". Violet already means Mechanaria.
- The example can be moved with a list, or with Move and a click on the reels. Moving it can be undone.
- **sparkle** is a new live effect on the scene that uses it. In H Win it plays on the three winning places, and the list says the game picked them.

### Correcting parts (E Check parts, Corrected)

Trials showed that automatic cuts are often wrong. The proposal now shows a typical fault: the arm carries a strip of dungarees.

- **Check the parts** shows five tinted, named parts. Choose a part, then brush over what belongs to it. Brush size, Undo, Clear, the mark count and Apply follow Scenaria's cutout brush.
- **Swap** exchanges two names. **Find** looks for a missing part by name. Joints can still be moved.
- After Apply, **Before and after** play side by side, and either can be played large.

### Approving a redrawn pose (E Redrawn pose)

A redraw belongs to the scene, so approving it changes what Scenaria and the game show.

- The title asks "Replace Bruno's picture?" and the button says "Replace Bruno's picture". An orange box, Scenaria's colour, says it changes everywhere and that the old picture is kept.
- The current picture stands beside the redraw. There are two redraws. The second also changed two things nobody asked for, and those are marked.
- Afterwards the scene has a new revision number, and Bruno's panel offers "Bring back the old picture".
- Its parts now count as artwork in the download, not animation.

### Artwork changed (I)

- **Hanging hive** changed a little and refitted by itself. It gets a quiet line and the word "refitted" in the list.
- **Bruno** changed a lot and "needs a look". Previous and new play the same clip in step, for each of his clips. Accept, or Keep previous. Both can be reversed.

### Changed in approved parts

Small, but not strictly additions:

1. The first cut proposal in E used to be clean. It now shows the fault.
2. The line under the list said "Artwork is changed there". A redraw makes that untrue, so it says "The artwork belongs to it".
3. The redraw step replaces the earlier "neutral pose" step, which left Scenaria's picture alone.

### Concerns to decide

1. **"Keep previous" may conflict with "the scene owns the picture".** If Scenaria shows the new Bruno and the game keeps the old one, there are two current pictures. The mockup allows this and says so. The alternative is that Keep previous also puts the old picture back in Scenaria.
2. **Undo now reaches into Scenaria.** Undoing a replacement in Animatica also changes the scene. Someone may have edited that picture in Scenaria since.
3. **Parts cut from a redraw are not checked before approval.** Approving a redraw also accepts its cut. "Correct the parts" is offered afterwards. Given the trials, the check may belong before the approval.
4. **Who owns the painted-in area when there is no redraw?** The decision covers a redraw and its parts. A plain cut also paints new belly behind the arm. I still count that as animation.
5. **Correcting parts is the closest this gets to a rigging tool.** I kept each fix behind a plain question. Joints and brushing on the same picture is the busiest view, so joints start hidden.
6. **Swapping names changes every clip,** because clips follow names. The page says so only after the swap.
7. **Several places at once.** The win plays sparkle once for each winning place. I assumed Mechanaria decides how many.

### Animated or still, at a glance

- **Animated:** a filled dot in the accent colour, bright text, and the number of clips.
- **Still:** a short dash, the word "still", dimmer text and a dimmer picture.

The same dot and dash mark the pictures in the scene.

### Tokens

| Token          | Rose calm         |
| -------------- | ----------------- |
| canvas         | `#0f0f0e`         |
| chrome         | `#151514`         |
| card           | `#1c1c1a`         |
| input          | `#11110f`         |
| raised         | `#262624`         |
| raised-hover   | `#31312e`         |
| row-hover      | `#1f1f1d`         |
| line           | `#2c2c29`         |
| line-strong    | `#4a4a45`         |
| foreground     | `#f4f4f1`         |
| secondary      | `#cccbc5`         |
| muted          | `#adaca5`         |
| locked         | `#8a8982`         |
| action         | `#de6d9d`         |
| action-ink     | `#2a0a1a`         |
| action-hover   | `#ee86b0`         |
| action-soft    | `#3b2030`         |
| warning        | `#ffc384`         |
| warning-soft   | `#382925`         |
| warning-line   | `#5a4030`         |
| danger         | `#ff8f9c`         |
| danger-soft    | `#42201f`         |
| scrim          | `rgba(7,7,6,.66)` |
| shadow         | `rgba(3,3,2,.6)`  |
| skeleton-sheen | `#363632`         |
| tile-top       | `#272725`         |
| tile-bottom    | `#1b1b19`         |
| mark (own)     | `#ff6f9f`         |

The same as revision 3. The `mark` colour is not part of the shared theme. Neither is the rule that sliders, icons, fills and highlights stay grey. The five part tints appear only in Check the parts.

### States

| State             | What to try                                                                                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Scene           | Filled dots move, dashes are still. Select the download meter for the breakdown                                                                           |
| B Element         | Clips, suggestions and what each adds                                                                                                                     |
| C Make            | Prompt, Waiting, Results. Version 3 fails and can be tried again                                                                                          |
| D Adjust          | Send the prepared message, then undo it                                                                                                                   |
| E Solo, cut       | Proposal, Check parts, Corrected, Redrawn pose, Approved, Bones. In Check parts, brush the blue strip under his arm as Body, or press "Try a sample mark" |
| F Effect          | Coin shower, from the hive. Sparkle, where the game picks                                                                                                 |
| G Sequence        | Big win. Drag blocks and markers, or use the arrow keys                                                                                                   |
| H Moments         | Win, Big win and Spin                                                                                                                                     |
| I Artwork changed | What changed, Old beside new, Accepted                                                                                                                    |

### Questions still open from earlier revisions

1. **Who owns the download total?** Sounds are not counted. Mechanaria may be the better home for the budget.
2. **Saving.** I assumed saving as you go.
3. **A big win is timed in two places,** inside the sequence and in Mechanaria.
4. **Is the motion line too close to a timeline?** It has no keys to edit.
5. **Names:** "Movement", "Live effect", "Frames" and "Sequence".

Answered since: who owns a redrawn pose, and what happens when artwork changes.

### Simulated

Making clips, waiting, chat, cuts, redraws, refitting and Mechanaria's timing. Sizes and revision numbers are illustrative.

In Check the parts, only the strip under the right arm really changes. Other marks are accepted and the page says nothing changed. Find knows only the honey dipper.

### Checked

Rendered without a window in Chromium through Playwright, installed in `_tools`.

- **Interaction:** 119 checks pass. New ones cover the place the game picks, brushing with mouse and touch, swap, Find, before and after, replacing and restoring a picture, and accepting or keeping changed artwork.
- **Text contrast:** at 1440, in 22 views, the lowest is 5.20 to 1.
- **Layout:** at 1440, the main areas match revision 3 in all 15 shared views. At 390, the E Proposal, E Bones and H Win panels are taller. Nothing runs off the side.
- **Captured** in `shots/` as `r4-<state>-<width>.png`: every state and step at 1440, and A, E and I at 390.
- **Looked at, reduced:** every capture, on contact sheets. After that I made three small fixes (a button label, the "This clip" highlight in I, and the phone state bar), captured everything again, and looked again at E Redrawn pose, E restore, F Sparkle and I Old beside new at 1440, and at A, E Check parts, E Redrawn pose and I at 390.
- **Looked at, full size:** E Check parts with a mark, and I Old beside new, both before those fixes.

Earlier captures are in `shots/r1/`, `shots/r2/` and `shots/r3/`.

### Not checked

- Motion by eye. I saw still frames. The checks confirm that things move and stay in step, not that they look good.
- Brushing with only the keyboard. There is no way to do it, except the sample mark. Swap, Find, joints and brush size do work from the keyboard.
- The part tints with colour blindness. The names beside them do not depend on colour.
- Contrast of disabled controls, items struck out by undo, words drawn in the scene, and anything that is not text.
- B, C, D, F, G and H at 390 by eye.
- Firefox, Safari, a real phone, a screen reader, or widths between 390 and 1440.

The page is built from `_tools/src` and `_tools/themes.mjs` with `node build.mjs --swap`, run in `_tools`.
