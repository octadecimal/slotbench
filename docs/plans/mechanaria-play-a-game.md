# Mechanaria: play a finished game for real

**Status:** active
**Area:** Mechanaria
**Follows:** [Mechanaria engine](mechanaria-engine.md)
**Affects:** Emotiona, Scenaria

Proposed on Dec 28, 2026. Its slices are released with the merge of this plan (Decision 1). They run beside Slices 5 to 8 of [the shared scene format](shared-scene-format.md), called the format plan here, and join them at the end. No slice deploys a live site, changes a server, costs money or changes a stored scene.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Later](#later) · [Risks](#risks)

**Goal** One of the games whose pictures a trial made by rule is played for real: Emotiona's math decides each spin, Mechanaria shows it with that game's own pictures, on a computer and on a phone held upright. The next such game follows with one command.

## Why

A trial made finished pictures for more than ten games. They move only in demo pages, where nothing is won or lost. The format plan teaches Mechanaria to show such pictures. Four things are missing beside it:

| Missing today | Slice |
| --- | --- |
| The demo game's math has the right grid, 5 by 3, but only two symbols | 1 |
| The page and the server know one game, Pocket Lines, by name | 2 |
| Nothing turns a folder of finished pictures into a scene that Mechanaria reads. Scenaria's export reads only its own projects | 3 |
| Those pictures have no spin button, no bet and no display for a win | 3 |

## Decisions

1. Asked whether Mechanaria may learn to play these games for real: "Absolutely!" (the owner, Dec 28, 2026).
2. The games' pictures come from models whose license is not settled for this repository, which is public. So they stay outside it. The code and a made-up sample game are in it.

## Decided for the owner, can be changed

- **One math for all of these games.** Its symbols have plain ids, and each game says which picture stands for which. A game of its own math can come later.
- **The upright version keeps the three rows** of the math.
- **Plain buttons first,** the ones that Pocket Lines has. Displays in the game's own style come [later](#later).
- **The first game** is the one of the trial's two leading games whose pieces are cleaner after the trial has mended the edges of its reels. The coordinator names it before Slice 4 starts.
- **The special moment of the math is a short change of look,** and not free spins. Mechanaria cannot play free spins yet.

## Design

### The math

- **Six symbols:** `low-1`, `low-2`, `low-3`, `high-1`, `high-2` and `top`. Five reels, three rows, five lines from left to right. It is made with Emotiona's own libraries, in the same way as Pocket Lines' package.
- **A win in 35% of the rounds and 96% paid back,** as in Pocket Lines. So of a thousand players, about 994 see a win within their first twelve spins.
- **A second win rule named `feature`:** three or more `top` anywhere. It has a rule id of its own in each round's record, so a game can answer it. This is a rule of today's win rules, so the package needs nothing that the server refuses. Emotiona's free spins would need that.

### A game's folder

A folder holds everything about one game, in the form that Pocket Lines has: `game.json`, `scene/scene.json`, `assets/` with its manifest, and `math/` with the package, `identity.json` and `facts.json`. The page and the server each take the folder at their start. Without one, they open Pocket Lines.

### From pictures to a scene

- **One list names the pictures.** It is a small file, `pictures.json`, in the folder with the finished pictures. For each layout it names the background, the empty reels, the frame, the frame's soft shadow on the reels, the pieces at the sides, the logo and the pose for a win, with the place of each. It gives the shape of the opening and the box of the rows and columns. For the game it names the title and a picture for each of the six symbols. The files stay as the trial's rules made them, with their own names. Those rules write the list, so nobody types it.
- **A command reads the list and writes a game's folder:** the scene, copies of the pictures, the manifest, `game.json` with the buttons and readouts wired, and the math. It writes only into an empty folder or one that it made itself. It refuses a folder inside a Git repository, except for the sample game, so a private picture cannot be committed by accident.
- **From back to front:** background, the pieces that stand behind the frame, the empty reels, the symbols, the frame's shadow on them as the scene's overlay, the frame with its painted dividers, the pieces in front of it, the logo, the pose for a win, and the buttons and readouts.
- **The frame covers the edge of the symbols.** The scene has one mask for both layouts. It is a little larger than the opening in each of them, and the frame's own painted edge in front makes the visible cut. The rules and the four measures are those of [Where the symbols end](scenaria-whole-game.md#where-the-symbols-end).
- **An upright board needs the proportions of the landscape one,** because both layouts share one grid and a symbol is never stretched. The trial's upright boards are made for four or five rows. With three rows, parts of further symbols would show above and below. So the command allows a board that is at most 5% of a row too high or too low, and otherwise names the difference. The trial paints a lower upright board for the chosen game. If that fails, the landscape frame stands in the upright picture, smaller.
- **The buttons and readouts** are Pocket Lines' own plain pictures. In landscape they stand in one row under the reels, and in upright in two rows under the board, inside the safe area. The list can move them.
- **On a win** the figure changes to its cheering pose if the list has one, and back. **On `feature`** the scene goes to its second look and back at the end of the round. The second look is another background if the list names one, or else a tint.

## What can start together

- **At once:** Slice 1. **After [Slice 11a of Animatica's foundation](animatica-foundation.md#slice-11a-give-pocket-lines-a-scene-of-its-own) and Slice 5a of the format plan:** Slice 2. The first gives Pocket Lines its scene in its own folder, and the second changes the same client.
- **After Slices 1 and 2:** Slice 3. The trial can write its list as soon as Slice 3's first commit has the form of it.
- **Last:** Slice 4, after Slices 7 and 8 of the format plan.
- Slices 6 to 8 of the format plan change little in the same client. The later one rebases.

## Slices

### Slice 1: Math with six symbols

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Touches:** `libs/emotiona/export/tests/**`, `libs/mechanaria/games/sample-six/**`, `libs/mechanaria/tools/**`, `pnpm-lock.yaml`

**Outcome** A verified package with six symbols and a special moment, which Mechanaria's server accepts. **Changes for members** None.

- A test in Emotiona's export library builds [the math](#the-math) and writes it on request, as the one for Pocket Lines does. The new game library `sample-six` holds the package, its identity, its facts and three recorded rounds: a loss, a line win and a `feature`. It has no `game.json` yet.
- At least 200 different rounds, so that play does not repeat itself soon, in at most 2 MB.

**Verify** Two builds have the same bytes, and the SHA-256 is pinned. Emotiona's reader and Mechanaria's both accept the package. It pays back exactly 96% and wins in exactly 35% of the rounds, computed from its weights. The chance of at least one win in twelve spins is above 99%, from the same numbers. `feature` comes in one of 20 to one of 60 rounds. Each of the six symbols shows on every reel in some round and wins in some round. Each award names a recorded win with its cells, also for `feature`. No bet level that Pocket Lines offers leaves a fraction. The server's facts equal the committed ones.

### Slice 2: Open a game from its folder

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** animatica-foundation/11a, shared-scene-format/5a
- **Touches:** `apps/mechanaria/client/**`, `apps/mechanaria/server/**`, `apps/mechanaria/README.md`

**Outcome** The page and the server start with any game's folder, also one outside the repository. **Changes for members** None. Without a folder, Pocket Lines opens as before.

- **One object with the game's files** goes through the start of the page, its systems and its check, in place of today's fixed imports. The workbench and the test pages use it as well.
- The server takes `--game <folder>`, and the page's commands take `MECHANARIA_GAME`. Both check the whole folder at the start and say everything that is wrong with it, with the file's name. Every file is outside input, and is checked before it is used. The server compares `facts.json` with the package. When the page and the server have different games or different math, the page says so instead of playing. Today only a different scene is noticed.
- **The page serves only that folder's own game file, scene, facts and assets,** and no other file beside them. A path that leads out of the folder is refused, also through a link.
- A build of a page with a folder from outside writes its result outside the repository too.
- The journal of one game is refused by the server of another, because its open rounds belong to other math.
- The server's rehearsed win and loss come from the game's own recorded rounds. A game without them has none, and says so.
- The studio is not part of this, and keeps opening Pocket Lines.

**Verify** A copy of Pocket Lines under another name and with another title, in a temporary folder with a space in its path, plays a round to its end in the browser. Each of these stops the start with a clear message: no folder, a missing picture, a damaged package, facts of other math, a scene of another revision. The page answers no request for a file beside the game's own ones. A page and a server with different games. Every existing test passes with Pocket Lines.

### Slice 3: Make a game from finished pictures

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 1, Slice 2
- **Touches:** `apps/mechanaria/client/**`, `libs/mechanaria/games/sample-six/**`, `apps/mechanaria/README.md`, `libs/mechanaria/AGENTS.md`, `pnpm-lock.yaml`

**Outcome** One command turns [a list of pictures](#from-pictures-to-a-scene) into a game's folder that plays. **Changes for members** None. A second game, Sample Six, is in the repository.

- **The first commit is the form of `pictures.json`** with its check and one example, so that the trial can write its list.
- The command stands in the client's app, because it ends with the client's own check of a game. It uses the shared scene library, and nothing of Scenaria.
- **Sample Six is made with this same command** from simple pictures drawn by code: two layouts, an uneven carved frame, two side pieces, a pose for a win, a logo, six symbols and a second background. So every part of the way is tested without a private picture.
- It draws the scene at rest in both layouts beside the game's folder, so a person can look before playing.

**Verify** The same list gives the same folder, byte for byte. The scene passes the shared format, and its background, frame and pieces at rest match the pictures in their places. The four measures of the reels' edge hold in both layouts, and fail for a list whose opening is a rectangle over the carved edge. These are refused by name: a missing picture, a symbol without a picture, an opening that the frame does not cover, a board of the wrong proportions, a piece over the reels, a list with a path out of its folder, a target folder with other files in it, and one inside a repository. Buttons and readouts are inside the safe area, cover no reel, and can be pressed at 390 pixels wide. A round of Sample Six plays in the browser in both layouts.

### Slice 4: Play one of the trial's games

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 3, shared-scene-format/7, shared-scene-format/8
- **Gates:** the trial has the chosen game's pictures ready, with mended reel edges, an upright board for three rows and the list; the coordinator has named the game
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/games/sample-six/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** The owner plays one of the trial's games with play money, on a computer and on a phone. **Changes for members** None in the repository but mended faults, and what this plan learned.

- The command makes the game's folder outside the repository, on the machine that serves the preview. The brief names the pictures' place and checksums. The page is reached only over the owner's own network.
- What looks or feels wrong is mended here if it is small, first in Sample Six so that a test holds it. Anything larger becomes a line in this plan or in the plan that it belongs to.
- **The pull request shows only Sample Six.** Captures and a clip of the real game go to the owner outside the repository.
- A second of the trial's games is then made with the command alone, as proof that one command is enough. If it needs a hand, the report says where.

**Verify** Fifty rounds in a row in the browser, with every picture loaded and no error. A win, a loss and a `feature`, each in landscape and upright, and a turn of the screen in a spin. At ten moments of a spin and at rest, the four measures hold, against an inner edge that someone marked by hand on the frame's picture first. A dark symbol can be told from its reel at 390 pixels wide. Reloading in the middle of a round ends it with the same result. On the owner's phone: it starts, it can be played with a thumb, and it runs smoothly. The report says how large the pictures are together and how long the first start takes.

## Later

None of these is authorized here.

- **Displays and buttons in the game's own style.** The list then names their pictures too. Scenaria would paint them.
- **Free spins and other features.** Emotiona has them. Mechanaria needs the record of a round with more kinds of events, a second mode, and screens for its start and end. It is the first real step after this plan.
- **A win marker in the shape of the reels,** and moving parts: Animatica's clips on symbols and figures.
- **Scenaria makes such a game itself.** Its [whole-game plan](scenaria-whole-game.md) ends there, with its own export in place of the command here. This plan is the short way for pictures that exist already.
- **The studio opens any folder,** and the shared game file with id, title and math for all products.
- **A picture of twice the size.** The trial's pictures are 1152 × 672 and look soft on a large screen.

## Risks

- **The trial's pieces are not all whole.** Only six of its ten games have side pieces that can move. The first game is picked for that.
- **The list grows with every new wish.** It has only what the scene format can hold. Anything else is refused.
- **Two ways to make a game's folder** can drift apart, this command and Scenaria's export. Both write the same shared format, and the page checks both in the same way.
