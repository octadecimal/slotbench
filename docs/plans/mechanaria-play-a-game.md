# Mechanaria: play a finished game for real

**Status:** active
**Area:** Mechanaria
**Follows:** [Mechanaria engine](mechanaria-engine.md)
**Affects:** Emotiona

Proposed on Dec 28, 2026. Its slices are released with the merge of this plan (Decision 1). They run between Slices 5a to 8 of [the shared scene format](shared-scene-format.md), called the format plan here, so that the first real game is played as soon as it can be. No slice deploys a live site, changes a server, costs money or changes a stored scene.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Later](#later) · [Risks](#risks)

**Goal** One of the games whose pictures a trial made by rule is played for real: Emotiona's math decides each spin, Mechanaria shows it with that game's own pictures, on a computer and on a phone held upright. The next such game follows with one command.

## Why

A trial made finished pictures for more than ten games. They move only in demo pages, where nothing is won or lost. The format plan teaches Mechanaria to show such pictures. Four things are missing beside it:

| Missing today | Slice |
| --- | --- |
| The demo game's math has the right grid, 5 by 3, but only two symbols | 1 |
| The page and the server know one game, Pocket Lines, by name | 2 |
| Nothing turns a folder of finished pictures into a scene that Mechanaria reads. Scenaria's export reads only its own projects | 3 and 3a |
| Those pictures have no spin button, no bet and no display for a win | 3 |

## Decisions

1. Asked whether Mechanaria may learn to play these games for real: "Absolutely!" (the owner, Dec 28, 2026).
2. The games' pictures come from models whose license is not settled for this repository, which is public. So they stay outside it. The code and a made-up sample game are in it.

## Decided for the owner, can be changed

- **One math for all of these games.** Its symbols have plain ids, and each game says which picture stands for which. A game of its own math can come later.
- **The upright version keeps the three rows** of the math.
- **Plain buttons first,** the ones that Pocket Lines has. Displays in the game's own style come [later](#later).
- **The first game is chosen** (Dec 28, 2026), of the trial's two leading ones. Its reels are evenly spaced, and its figure is the only one that also exists in movable parts, for later. The brief of Slice 4 names it.
- **The special moment of the math is a short change of look,** and not free spins. Mechanaria cannot play free spins yet. **The first play comes before that change of look,** and has a clear announcement in its place. The second look follows as the very next step, with [Slice 7 of the format plan](shared-scene-format.md#slice-7-switch-to-the-bonus-look).

## Design

### The math

- **Six symbols:** `low-1`, `low-2`, `low-3`, `high-1`, `high-2` and `top`. Five reels, three rows, five lines from left to right. It is made with Emotiona's own libraries, in the same way as Pocket Lines' package.
- **A win in 35% of the rounds and 96% paid back,** as in Pocket Lines. So of a thousand players, about 994 see a win within their first twelve spins.
- **A second win rule named `feature`:** three or more `top` anywhere. It has a rule id of its own in each round's record, so a game can answer it. This is a rule of today's win rules, so the package needs nothing that the server refuses. Emotiona's free spins would need that.

### A game's folder

A folder holds everything about one game, in the form that Pocket Lines has: `game.json`, `scene/scene.json`, `assets/` with its manifest, and `math/` with the package, `identity.json`, `facts.json` and `rounds/`, its recorded rounds. The page and the server each take the folder at their start. Without one, they open Pocket Lines.

### From pictures to a scene

- **One list names the pictures.** It is a small file, `pictures.json`, in the folder with the finished pictures. For each layout it names the background, the empty reels, the frame, the frame's soft shadow on the reels, the pieces at the sides, the logo and the pose for a win, with the place of each. It gives the shape of the opening and the box of the rows and columns. For the game it names the title and a picture for each of the six symbols. The files stay as the trial's rules made them, with their own names. Those rules write the list, so nobody types it.
- **A command reads the list and writes a game's folder:** the scene, copies of the pictures, the manifest, `game.json` with the buttons and readouts wired, and the math. It writes only into an empty folder or one that it made itself. It refuses a folder inside a Git repository, except for the sample game's own, so a private picture cannot be committed by accident. For this it follows links to the real place and looks for `.git` in every folder above it, as a folder or as a file, because worktrees have a file.
- **From back to front:** background, the pieces that stand behind the frame, the empty reels, the symbols, the frame's shadow on them as the scene's overlay, the frame with its painted dividers, the pieces in front of it, the logo, the pose for a win, the buttons and readouts, and the announcement of a special win, which is hidden at rest.
- **The frame covers the edge of the symbols.** The scene has one mask for both layouts. It is about 3 pixels larger than the opening in each of them, and the frame's own painted edge in front makes the visible cut. The rules and the four measures are those of [Where the symbols end](scenaria-whole-game.md#where-the-symbols-end).
- **An upright board needs the proportions of the landscape one,** because both layouts share one grid and a symbol is never stretched. The trial's upright boards are made for four or five rows, and three repaints for three rows failed. So the first game uses its landscape frame in upright too, scaled, on the upright background without its board. A wide frame may reach past the picture at the sides, so that the symbols become larger. The opening stays inside. It is found once, on the landscape frame, and scaled with it: on the small frame the finder missed a thin divider. For a board that is painted for upright, parts of further symbols could show above and below. So the width of the opening must fit within 2 pixels at each side. In height, 5% of a row is allowed, because the reels go on above and below and each symbol has a margin of its own. No part of a further symbol may show at rest. Otherwise the command names the difference.
- **The columns are fitted to the painted strips** and not to the opening. Dividers have a width, so the even grid is a little wider than the opening and reaches under the frame. Each column's center is at most 2 pixels from the center of its strip.
- **A symbol fills 90% of its strip's width or 84% of its row's height,** whichever comes first, with its own proportions. The list can make one larger or smaller. Taller ones touched each other in the trial.
- **Shadows keep the pieces on the ground.** A piece and the pose for a win can each bring a shadow picture. The command draws a soft one under each symbol.
- **The buttons and readouts** are Pocket Lines' own plain pictures. In landscape they stand in one row under the reels, and in upright in two rows under the board, inside the safe area. Places for them in the list can come later.
- **On a win** the figure changes to its cheering pose if the list has one, and back. **On `feature`** a plate with large words beside the reels says that it is a special win, with a sound of its own, until the end of the round. From [Slice 7 of the format plan](shared-scene-format.md#slice-7-switch-to-the-bonus-look) on, the scene also goes to its second look and back at the end of the round. The second look uses the second pictures that the list names: a background, and from that slice on also a frame and pieces. If the list names none at all, it is a tint.
- **Before the first round** the reels show the scene's grid at rest, never an empty board. The command writes a grid without a win, with each of the six symbols at least once.

## What can start together

- **At once:** Slice 1. **After [Slice 11a of Animatica's foundation](animatica-foundation.md#slice-11a-give-pocket-lines-a-scene-of-its-own) and Slice 5a of the format plan:** Slice 2. The first gives Pocket Lines its scene in its own folder, and the second changes the same client.
- **After Slice 1:** Slice 3, which makes the folder and needs nothing of the engine. The form of the list is merged (#854).
- **After Slices 2 and 3, and Slice 6 of the format plan,** which brings the symbols as pictures: Slice 3a, which plays the folder.
- **Then the first play:** Slice 4. It waits neither for the second look nor for the symbols that go by in a spin.
- **After the first play:** Slice 4a, on top of Slice 8 of the format plan.
- **Right after it:** Slices 7 and 8 of the format plan. The real game gets each of them when its preview starts again. Slice 7 there needs only Slice 3a and Slice 8 only Slice 6 there, so they go first if Slice 4 has to wait for its pictures.
- **In a row, with one builder:** Slice 5a of the format plan, Slice 3, Slice 6 of the format plan, Slices 2, 3a and 4, then Slices 7 and 8 of the format plan.
- Slices 6 to 8 of the format plan change little in the same client. The later one rebases.

## Slices

### Slice 1: Math with six symbols

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Touches:** `libs/emotiona/export/tests/**`, `libs/mechanaria/games/sample-six/**`, `apps/mechanaria/server/**`, `pnpm-lock.yaml`

**Outcome** A verified package with six symbols and a special moment, which Mechanaria's server accepts. **Changes for members** None.

- A test in Emotiona's export library builds [the math](#the-math) and writes it on request, as the one for Pocket Lines does. The new game library `sample-six` holds the package, its identity, its facts and three recorded rounds: a loss, a line win and a `feature`. It has no `game.json` yet. A game library may not import the readers, so their tests stand with the server, beside those of Pocket Lines.
- At least 200 different rounds, so that play does not repeat itself soon, in at most 2 MB.

**Verify** Two builds have the same bytes, and the SHA-256 is pinned. Emotiona's reader and Mechanaria's both accept the package. It pays back exactly 96% and wins in exactly 35% of the rounds, computed from its weights. `feature` has a chance between 1 in 60 and 1 in 20, by weight and not by the number of records. Each of the six symbols shows on every reel in some round and wins in some round. Each award names a recorded win with its cells, also for `feature`. No bet level that Pocket Lines offers leaves a fraction. The server's facts equal the committed ones.

### Slice 2: Open a game from its folder

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** animatica-foundation/11a, shared-scene-format/5a
- **Touches:** `apps/mechanaria/client/**`, `apps/mechanaria/server/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/tools/**`, `apps/mechanaria/README.md`, `libs/mechanaria/AGENTS.md`, `pnpm-lock.yaml`

**Outcome** The page and the server start with any game's folder, also one outside the repository. **Changes for members** None. Without a folder, Pocket Lines opens as before.

- **One object with the game's files** goes through the start of the page, its systems and its check, in place of today's fixed imports. It brings the page's title and spoken name, and the id of the scene, which are Pocket Lines' own today. The workbench uses it as well. The test pages of the systems stay with Pocket Lines, because they name its parts.
- The server takes `--game <folder>`, and the page's commands take `MECHANARIA_GAME`. Both check the whole folder at the start and say everything that is wrong with it, with the file's name. Every file is outside input, and is checked before it is used. The server and the page's commands share one reader for the folder, a small library that runs in Node and that only the apps may use. The package is the one that `identity.json` names, with its checksum. The server compares `facts.json` with it.
- **The page and the server must have the same game.** The server answers one new request, `GET /api/game`, with a fingerprint of the game file, the scene and the math's identity. The page compares it before it opens a session, and says so instead of playing when they differ. While the server does not answer, the page waits and tries again, as it does for a session. Today only a different scene is noticed.
- **The page serves only that folder's own game file, scene, facts and assets,** and no other file beside them. So a list of the allowed files takes the place of the folder that is served whole today. A path that leads out of the folder is refused, also through a link or to another drive.
- A build of a page with a folder from outside writes its result outside the repository too, and is never taken from Nx's cache.
- A journal of other math is refused, as today. Two games with the same math may use the same one.
- The rounds that the server can rehearse are the game's own recorded ones, by name: Pocket Lines' win and loss, and later a `feature`. A game without them has none, and says so.
- The studio is not part of this, and keeps opening Pocket Lines.

**Verify** A copy of Pocket Lines under another name and with another title, in a temporary folder with a space in its path, plays a round to its end in the browser. Each of these stops the start with a clear message: no folder, a missing picture, a damaged package, facts of other math, a scene of another revision. The page answers no request for a file beside the game's own ones, for a path with `..` or for a link that leads out. A page and a server with different games, and with two games of the same math. A journal of other math. A game without recorded rounds. A build from outside leaves nothing in the repository. Every existing test passes with Pocket Lines.

### Slice 3: Make a game's folder from finished pictures

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 1
- **Touches:** `apps/mechanaria/client/**`, `libs/mechanaria/games/sample-six/**`, `libs/mechanaria/tools/**`, `apps/mechanaria/README.md`, `libs/mechanaria/AGENTS.md`, `pnpm-lock.yaml`

**Outcome** One command turns [a list of pictures](#from-pictures-to-a-scene) into a game's folder. **Changes for members** None. A second game, Sample Six, is in the repository.

- **The form of `pictures.json`** with its check and one example is merged (#854), so the trial could write its list.
- **The second look is written into the scene here,** and nothing switches to it yet. [Slice 7 of the format plan](shared-scene-format.md#slice-7-switch-to-the-bonus-look) does.
- **The hole in the frame's picture must be the opening.** Where the two differ by more than a soft edge, the command stops and names the place. In the first real folder an older cut had stayed in the frame.
- The command stands in the client's app, because from Slice 3a on it ends with the client's own check of a game. It gets a folder of its own for code that runs in Node, as the studio has, which the workspace's layout check must learn. It uses the shared scene library, and nothing of Scenaria.
- **Sample Six is made with this same command** from simple pictures drawn by code: two layouts, an uneven carved frame, two side pieces, a pose for a win, a logo, six symbols and a second background. So every part of the way is tested without a private picture.

**Verify** The same list gives the same folder, byte for byte. The scene passes the shared format, and in the shared drawing its background, frame and pieces at rest match the pictures in their places. The four measures of the reels' edge hold in both layouts, and fail for a list whose opening is a rectangle over the carved edge. These are refused by name: a missing picture, a symbol without a picture, an opening that the frame does not cover, a board of the wrong proportions, a piece over the reels, a list with a path out of its folder, a target folder with other files in it, and one inside a repository, a worktree or behind a link into one. Buttons and readouts are inside the safe area, cover no reel, and do not overlap at 390 pixels wide. A frame with another hole than the opening is refused as well. By the math's own rules, the grid at rest holds no win.

### Slice 3a: Play the made folder

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 2, Slice 3, shared-scene-format/6
- **Touches:** `apps/mechanaria/client/**`, `libs/mechanaria/modules/label/**`, `libs/mechanaria/engine/core/schemas/samples/valid/frontend/modules/label.json`, `libs/mechanaria/games/sample-six/**`, `apps/mechanaria/README.md`

**Outcome** The folder that the command makes plays from its first start to the end of a round. **Changes for members** None.

- The command ends with the client's own check of a game, the one that the page runs at its start. A folder that fails it is not left behind as if it were finished.
- **The command adds the announcement of a `feature`:** the plate, its words and its sound. The Label module has one fixed size and color for words today. It gets a setting for each, and without them it looks as before.
- Sample Six is started from its folder in the way of Slice 2, and what does not play is mended in the command and not by hand in the folder.

**Verify** In the browser, Sample Six's background, frame, pieces and grid at rest match the pictures in their places before the first round. The four measures hold at rest and at ten moments of a spin. A loss, a line win with the cheering pose and back, and a `feature` with its announcement play to their end, all in both layouts. The announcement is gone after the round, and a line win never shows it. After a reload in the middle of a `feature`, the round ends without the announcement staying on screen. Buttons and readouts can be pressed at 390 pixels wide. A folder that the client's check refuses stops the command with the place named.

### Slice 4: Play one of the trial's games

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 3a
- **Gates:** the trial has the chosen game's pictures ready, with mended reel edges, both layouts and the list, and their checksums; someone who did not write the trial's rule has marked the inner edge of the frame
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/games/sample-six/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** The owner plays one of the trial's games with play money, on a computer and on a phone. **Changes for members** None in the repository but mended faults, and what this plan learned.

- **The first play already looks like the game,** with its own frame, symbols, figure, logo and background in both layouts, and its special moment is announced so that nobody misses it. While a reel spins, the same few symbols go by again and again until Slice 8 of the format plan. The report says so.
- The command makes the game's folder outside the repository, on the machine that serves the preview. The brief names the pictures' place and checksums. The page is reached only over the owner's own network.
- What looks or feels wrong is mended here if it is small, first in Sample Six so that a test holds it. Anything larger becomes a line in this plan or in the plan that it belongs to.
- **The pull request shows only Sample Six.** Captures and a clip of the real game go to the owner outside the repository.
- **A second of the trial's games** is made with the command alone, as proof that one command is enough, if its pictures and list are ready by then. If it needs a hand, the report says where. If they are not ready, this stays open in the report and does not hold the pull request.
- **The pull request merges on green, and the owner plays from the preview** when it suits them: it starts on their phone, can be played with a thumb and runs smoothly. What they find becomes a small pull request of its own.

**Verify** Fifty rounds in a row in the browser, with every picture loaded and no error. A win, a loss and a `feature`, each in landscape and upright, and a turn of the screen in a spin. At ten moments of a spin and at rest, the four measures hold, against the marked inner edge. Reloading in the middle of a round ends it with the same result. Captures at 390 pixels wide go to the coordinator, who judges whether dark symbols stand out from their reels. The report says how large the pictures are together and how long the first start takes.

### Slice 4a: See what won

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 4, shared-scene-format/8
- **Touches:** `apps/mechanaria/client/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/groups/win-presentation/**`, `libs/mechanaria/games/sample-six/**`, `libs/mechanaria/engine/core/schemas/samples/valid/frontend/modules/win-highlight.json`, `libs/mechanaria/engine/core/schemas/samples/valid/frontend/groups/win-presentation.json`, `libs/mechanaria/engine/core/src/game-check/game-check.test.ts`, `libs/mechanaria/engine/core/src/walk/pocket-lines.test.ts`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** During a win a player sees every winning symbol, and which ones they are, until the win has been counted. **Changes for members** In the demo, the gold boxes stay until the end of the round.

The first play showed two faults: the sign for a special win covers the middle row, and the gold boxes are gone before the amount is counted.

- **The sign covers no symbol.** The command looks for its place above the opening and below it, and takes the one in which the sign becomes larger. It keeps clear of the logo, the pieces with all their poses, and the buttons and readouts. Only the frame and the background may lie behind it. If neither place is large enough to read it, the command warns with the layout; if no place is free, it goes over the middle of the reels and the command warns.
- **The gold boxes stay.** The wins are marked one after another as before. Then all winning cells stay marked together through the count and the cheer, until the round is completed. A round takes as long as before.
- A turn of the screen and a jump in that time show the boxes again; a reload shows the settled round without boxes. A stop, the next spin and a round without a win show none.

**Verify** In the browser at 640 × 360, 1280 × 720, 390 × 664, 390 × 844 and 360 × 640, no pixel of the sign lies over the opening, the logo, a piece, a pose, a button or a readout, and its words are readable. A round with one line, with several lines, with a special win and with both keeps the boxes until its end, also after a turn and a jump in the count; a reload shows the settled round without boxes. All event times equal those before. Pictures of Sample Six and Pocket Lines before and after.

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
