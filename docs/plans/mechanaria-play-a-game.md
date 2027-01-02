# Mechanaria: play a finished game for real

**Status:** active
**Area:** Mechanaria
**Follows:** [Mechanaria engine](mechanaria-engine.md)
**Affects:** Emotiona

Proposed on Dec 28, 2026. Its slices are released with the merge of this plan (Decision 1). They run between Slices 5a to 8 of [the shared scene format](shared-scene-format.md), called the format plan here, so that the first real game is played as soon as it can be. No slice deploys a live site, changes a server, costs money or changes a stored scene.

[Planning index](../plans.md) · [Decisions](#decisions) · [Design](#design) · [What can start together](#what-can-start-together) · [Slices](#slices) · [Later](#later) · [Risks](#risks)

**Goal** One of the games whose pictures a trial made by rule is played for real: Emotiona's math decides each spin, Mechanaria shows it with that game's own pictures, on a computer and on a phone held in portrait. The next such game follows with one command.

## Why

A trial made finished pictures for more than ten games. They move only in demo pages, where nothing is won or lost. The format plan teaches Mechanaria to show such pictures. Four things are missing beside it:

| Missing today                                                                                                                 | Slice    |
| ----------------------------------------------------------------------------------------------------------------------------- | -------- |
| The demo game's math has the right grid, 5 by 3, but only two symbols                                                         | 1        |
| The page and the server know one game, Pocket Lines, by name                                                                  | 2        |
| Nothing turns a folder of finished pictures into a scene that Mechanaria reads. Scenaria's export reads only its own projects | 3 and 3a |
| Those pictures have no spin button, no bet and no display for a win                                                           | 3        |

## Decisions

1. Asked whether Mechanaria may learn to play these games for real: "Absolutely!" (the owner, Dec 28, 2026).
2. The games' pictures come from models whose license is not settled for this repository, which is public. So they stay outside it. The code and a made-up sample game are in it.
3. After playing the first game, the owner wants its wins to feel premium, in every game (Dec 28, 2026). About the real game: "The overall win presentation […] is actually underwhelming. All it does is show win boxes, and the [figure] snaps to a winning static frame. Nothing very exciting about that." About the trial's page of wins: "I like the particles, animated symbols. I would like to see a bit more flair/premium-ness with the win boxes. This is overall a great foundation, but we still have room for a "premium" look." About its jump: "I feel like during the "jump" the character just moves up into the air, there's no "anticipation" or build-up to his jump (bending knees, generating force for the jump, etc)".
4. "Let's not "celebrate" losses at all, that's actually a requirement in some jurisdictions" (the owner, Dec 29, 2026). So a round that pays its bet or less is shown, but not celebrated ([A win](#a-win), Slice 5c).
5. After trying several ways for symbols and wins on the second game, the one with a stone figure: "Landing style by material. No win boxes. Mix symbols. Note that that's for this game, other games may want different settings. Also note the win boxes overlap" (the owner, Dec 29, 2026). So these are [choices of each game](#what-each-game-chooses), and no box touches the next one in any game.

6. The first game with the stone figure gets falling symbols, and should be "a bit richer in mechanics than just cascades" (the owner, Dec 30, 2026). So Slices 9 and 10 were put before the other open work here. Since Dec 31, 2026 Slice 10 waits, because another game goes first ([below](#decided-for-the-owner-can-be-changed)). Free rounds are the step after it.

## Decided for the owner, can be changed

- **The first game that goes all the way through the four products has reels that open,** and not falling symbols (Dec 31, 2026). So Slices 12, 12a, 12b and 12c come right after Slice 9, Slice 11 goes on, and Slices 10, 7 and 7a wait. They stay approved.
- **One math for all of these games.** Its symbols have plain ids, and each game says which picture stands for which. A game of its own math can come later.
- **The portrait version keeps the three rows** of the math.
- **Plain buttons first,** the ones that Pocket Lines has. Displays in the game's own style come [later](#later).
- **The first game is chosen** (Dec 28, 2026), of the trial's two leading ones. Its reels are evenly spaced, and its figure is the only one that also exists in movable parts, for later. The brief of Slice 4 names it.
- **The special moment of the math is a short change of look,** and not free spins. Mechanaria cannot play free spins yet. **The first play comes before that change of look,** and has a clear announcement in its place. The second look follows as the very next step, with [Slice 7 of the format plan](shared-scene-format.md#slice-7-switch-to-the-bonus-look).
- **Everything moves with one player** (Dec 28, 2026): the one that [Animatica](animatica-foundation.md) already has, and not a second one inside Mechanaria. See [One way to move](#one-way-to-move).
- **A round that pays exactly its bet counts as not won,** as in the rule that [A win](#a-win) quotes. In the first game's math that is 12 of 100 rounds, a third of all that pay something. No round there pays less than its bet. So about 23 of 100 rounds are celebrated. Math whose smallest award is above the bet would change that, and is not planned.
- **All of a win's numbers are first values.** They come from a trial that goes on, so each is a setting that is changed in one place.

## Design

### The math

- **Six symbols:** `low-1`, `low-2`, `low-3`, `high-1`, `high-2` and `top`. Five reels, three rows, five lines from left to right. It is made with Emotiona's own libraries, in the same way as Pocket Lines' package.
- **A return in 35% of the rounds and 96% paid back,** as in Pocket Lines. 23% of the rounds pay more than the bet and are a win. So of a thousand players, about 957 see a win within their first twelve spins.
- **A second win rule named `feature`:** three or more `top` anywhere. It has a rule id of its own in each round's record, so a game can answer it. This is a rule of today's win rules, so the package needs nothing that the server refuses. Emotiona's free spins would need that.

### A game's folder

A folder holds everything about one game, in the form that Pocket Lines has: `game.json`, `scene/scene.json`, `assets/` with its manifest, and `math/` with the package, `identity.json`, `facts.json` and `rounds/`, its recorded rounds. The page and the server each take the folder at their start. Without one, they open Pocket Lines.

### From pictures to a scene

- **One list names the pictures.** It is a small file, `pictures.json`, in the folder with the finished pictures. For each layout it names the background, the empty reels, the frame, the frame's soft shadow on the reels, the pieces at the sides, the logo and the pose for a win, with the place of each. It gives the shape of the opening and the box of the rows and columns. For the game it names the title and a picture for each of the six symbols. The files stay as the trial's rules made them, with their own names. Those rules write the list, so nobody types it.
- **A command reads the list and writes a game's folder:** the scene, copies of the pictures, the manifest, `game.json` with the buttons and readouts wired, and the math. It writes only into an empty folder or one that it made itself. It refuses a folder inside a Git repository, except for the sample game's own, so a private picture cannot be committed by accident. For this it follows links to the real place and looks for `.git` in every folder above it, as a folder or as a file, because worktrees have a file.
- **From back to front:** background, the pieces that stand behind the frame, the empty reels, the symbols, the frame's shadow on them as the scene's overlay, the frame with its painted dividers, the pieces in front of it, the logo, the pose for a win, the buttons and readouts, and the announcement of a special win, which is hidden at rest.
- **The frame covers the edge of the symbols.** The scene has one mask for both layouts. It is about 3 pixels larger than the opening in each of them, and the frame's own painted edge in front makes the visible cut. The rules and the four measures are those of [Where the symbols end](scenaria-whole-game.md#where-the-symbols-end).
- **A portrait board needs the proportions of the landscape one,** because both layouts share one grid and a symbol is never stretched. The trial's portrait boards are made for four or five rows, and three repaints for three rows failed. So the first game uses its landscape frame in portrait too, scaled, on the portrait background without its board. A wide frame may reach past the picture at the sides, so that the symbols become larger. The opening stays inside. It is found once, on the landscape frame, and scaled with it: on the small frame the finder missed a thin divider. For a board that is painted for portrait, parts of further symbols could show above and below. So the width of the opening must fit within 2 pixels at each side. In height, 5% of a row is allowed, because the reels go on above and below and each symbol has a margin of its own. No part of a further symbol may show at rest. Otherwise the command names the difference.
- **The columns are fitted to the painted strips** and not to the opening. Dividers have a width, so the even grid is a little wider than the opening and reaches under the frame. Each column's center is at most 2 pixels from the center of its strip.
- **A symbol fills 90% of its strip's width or 84% of its row's height,** whichever comes first, with its own proportions. The list can make one larger or smaller. Taller ones touched each other in the trial.
- **Shadows keep the pieces on the ground.** A piece and the pose for a win can each bring a shadow picture. The command draws a soft one under each symbol.
- **The buttons and readouts** are Pocket Lines' own plain pictures. In landscape they stand in one row under the reels, and in portrait in two rows under the board, inside the safe area. Places for them in the list can come later.
- **On a win** the figure changes to its cheering pose if the list has one, and back. **On `feature`** a plate with large words beside the reels says that it is a special win, with a sound of its own, until the end of the round. From [Slice 7 of the format plan](shared-scene-format.md#slice-7-switch-to-the-bonus-look) on, the scene also goes to its second look and back at the end of the round. The second look uses the second pictures that the list names: a background, and from that slice on also a frame and pieces. If the list names none at all, it is a tint.
- **Before the first round** the reels show the scene's grid at rest, never an empty board. The command writes a grid without a win, with each of the six symbols at least once.

### A win

A win has a size, and the size decides everything else. It is the win that the round pays divided by its bet. It decides nothing about money.

**Only a round that pays more than its bet is a win.** The British rules for remote games say: "The gambling system must not celebrate a return which is less than or equal to the total stake gambled." They call it celebrating to use sounds or effects that belong to a win, and allow the amount, the winning lines for a short time and a brief sound ([RTS 14F](https://www.gamblingcommission.gov.uk/standards/remote-gambling-and-software-technical-standards/rts-14-responsible-product-design), read on Dec 29, 2026). Every game here follows that, and none can turn it off:

- **A round that pays nothing** shows no box, amount, light or movement for its result.
- **A round that pays up to its bet,** the bet itself included, shows the plain box on the winning cells for 600 ms, and with several lines for at most 1,200 ms. A game can leave the box out ([Slice 12c](#slice-12c-a-small-return-shows-only-its-amount)). Then the amount appears in one step, in its normal size and without counting. Nothing else happens: no sound, dark sheet, particles, moving symbol, jump or change of pose, no nod or chime of a button and no swelling logo. The next spin is free right after the boxes, which leave softly as always.
- **What does not depend on the result stays:** the reels, a symbol that lands, and tension. When tension leads to nothing, it only ends.
- **The whole round counts,** what it pays in the end against what was bet on it. So a special win that pays up to the bet gets no sign, sound or second look either. No special win of the first game does, because the smallest pays four times the bet.
- **One field of the engine says it,** `settled.celebrates`. The parts that show a win ask only for that. In a round with [falling symbols](#falling-symbols) each step before the end asks whether the total so far is above the bet.

| Size                | Win ÷ bet        | Share of this math's rounds that pay | Length with one line | Figure                                      | Particles |
| ------------------- | ---------------- | ------------------------------------ | -------------------- | ------------------------------------------- | --------- |
| None, only a return | up to 1          | 34%                                  | 0.6 s                | stays as it is                              | none      |
| Small               | above 1, under 3 | 26%                                  | 1.3 s                | changes its pose in a short squash, no jump | 16        |
| Medium              | from 3           | 31%                                  | 2.2 s                | one jump                                    | 44        |
| Big                 | from 8           | 9%, one round in 33                  | 2.7 s                | three jumps, each lower                     | 96        |

- **The length of a win** counts from the moment when all reels rest until the next spin is free. The boxes come first, 600 ms for each line, and the count takes the rest. With several lines the boxes share at most 1,200 ms, and the time beyond 600 ms is added to the length. So no win is longer than 3.3 s, unless its sign for a special win asks for more. Today one line takes 1.8 s, two take 3.6 s and more lines take longer still, because each line has a count of its own. That sign still stays for at least 2.5 s after the boxes. From Slice 5d on, a special win is 0.6 s longer, because the scene passes into its second look before the first box. A game with [a throw](mechanaria-full-screen-demo.md#the-throw) has times of its own for that.
- **The count is one movement,** also over several lines. It slows down at its end, reaches the amount after three quarters of its time, and then stands still.
- **Everything is on screen until the round ends,** as Slice 4a made it: the boxes, the amount and the cheering figure. Then the boxes and the light leave softly within 700 ms. That holds up nothing. From Slice 5e on, a spin in that time shortens what is left to 300 ms, and no longer ends it at once. **It does not cut a clip that is still running,** because a piece would then jump back in one frame. The clip goes on to its own end, or eases back to rest, while the reels already turn. The symbols are at rest by then ([Slice 7](#slice-7-symbols-that-move-in-their-own-way)).
- **A press skips at any moment.** All of it ends at once, and the final amount is right.
- **One strength,** from 0 to 1, scales every movement and light of a win. At 0 a win is a steady box, or in the style `symbols` the dark sheet or the dimmed symbols with a steady glow, an amount and a pose. A player whose device asks for less movement gets the strength 0. It is read when a round starts, so a change counts from the next one. A jump inside a round keeps what was read, and a replay of a finished round reads it again. The lengths stay the same.
- **All numbers stand in one file of the command,** for every game. A game's list can change the strength and the two limits between the sizes. After a change, the command makes the folder again.

### What each game chooses

Its own style makes a game. So these are choices of each game and not of the engine. The list names them, the command writes them into the game's own files, and each has a default that suits every game.

| Choice                  | In the list                               | Default                                                                                                            | Others                                                                                                                                                                                     |
| ----------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| How symbols land        | `landing`                                 | `same`: each symbol is squashed and springs back with its reel                                                     | `material`: each as what it is made of. `reel`: the whole reel springs, and its symbols stay still ([Slice 7](#slice-7-symbols-that-move-in-their-own-way))                                |
| What shows a win        | `wins.style`                              | `symbols`: no box, the winners grow and the rest are dimmed ([Slice 12j](#slice-12j-wins-grow-and-dim-by-default)) | `boxes`, in one of three kinds and a color ([Slice 5e](#slice-5e-boxes-that-never-touch-and-wins-without-boxes))                                                                           |
| The light of the scene  | `hours`                                   | none: one look, and a second one at a special win                                                                  | several hours that pass by themselves, in a fixed order. A special win then only changes how bright things are ([the full screen plan](mechanaria-full-screen-demo.md#the-hours-of-a-day)) |
| The look of the symbols | their pictures, by their part in the math | none                                                                                                               | another set is six other files and one run of the command                                                                                                                                  |

- **Two more ways to show a win were tried:** a line of light through the winners, which the first game with [reels that open](#reels-that-open) uses ([Slice 12d](#slice-12d-a-line-of-light-runs-through-the-winners)), and a figure that causes it, which no game asks for yet. `wins.style` has room for them, and an unknown word is refused by name.
- **The first real game keeps its boxes.** About it the owner said on Dec 29, 2026: "I mean the win boxes look good, but it overall feels a bit lackluster." Other games come first, so nothing is planned for it here. Slices 6, 7 and 8 use the values of this plan and wait for nothing of that game.

### Room for a figure that changes symbols

In a later game the figure may cause what happens on the reels, for example change some symbols into others. No such game is approved, and no slice here builds it. Slices 6 to 8 only keep the way open:

- **A figure's clip is started by its name, at any moment of a round.** Its name and its start never depend on a win. That a win starts one is written in the game's round and not in the code.
- **Four moments stay apart:** a symbol has landed, it was collected, it was changed, and the win is shown. No event stands for two of them. Today there are events for the first and the last. The other two come with the first game that needs them.
- **A symbol in a cell can be exchanged while the reels rest,** without a spin. Nothing that Slices 6 to 8 build takes for granted that a cell keeps its landed symbol until the next spin. Which symbol it becomes is always in the math's record.

### Falling symbols

- **Winning symbols break, those above them fall, and new ones fall in,** until nothing wins. The math decides all of it before the round is shown. Emotiona has this since its evaluator 7, and its package reader carries it.
- **It is a rule of a game's math.** A game gets it by its package, and no setting of Mechanaria turns it on.
- **Mechanaria never multiplies by itself.** A pay that rises with each further win in a round comes from the math ([Emotiona's slice](composable-modes-and-effects.md#slice-10-a-pay-that-rises-with-each-cascade)), and the round records both the step and the amount it pays. Without that, every win pays its plain amount. [Slice 10](#slice-10-winning-symbols-break-and-new-ones-fall) tells the scene which step holds.
- The evaluator is 8 and not 7, because that is also the one for free rounds and for a rising pay.

### Reels that open

- **A symbol that lands opens its whole reel, and only then are the lines counted,** once. It usually stands for every other symbol. The math decides and records it before the round is shown. Emotiona has this as the grid action `expand`, and its package reader carries it.
- **It is a rule of a game's math,** as [falling symbols](#falling-symbols) are.
- **Many rounds with an opening pay nothing or less than the bet.** So the opening is something that happens and no win, and it says nothing about what follows.
- [Slice 12](#slice-12-a-round-in-which-reels-open) plays such a round, and [Slice 12a](#slice-12a-one-tall-picture-over-an-open-reel) gives it its picture. [Slice 12b](#slice-12b-an-open-reel-plays-a-made-movement) lets it play a movement made for it. [Slice 12c](#slice-12c-a-small-return-shows-only-its-amount) takes the last box out of a game without boxes, and [Slice 12e](#slice-12e-losing-symbols-are-dimmed-and-not-the-scene) the dark sheet.

### Light, life and a figure that notices

This is the owner's direction for every game, since Dec 29, 2026: a light that changes and has its source in the scene, a world in which something happens without a spin, and a figure that notices it. The first game to have it is the one with the stone figure, and [its plan](mechanaria-full-screen-demo.md#a-world-that-lives) says how. For every game holds:

- **The light and the events belong to no result.** They say nothing about a round, and the server knows nothing of them. The round is drawn first.
- **They never celebrate a loss,** and nothing in the world answers one.
- **They wait for the round and not the other way round.**
- What they look like is made for each game. The first real game gets nothing of it here.

### One way to move

Symbols, figures and particles move only as clips of the [motion format](animatica-foundation.md), played by its own player, which [Slice 12 of Animatica's foundation](animatica-foundation.md#slice-12-mechanaria-plays-animations) connects to Mechanaria. A second way would have to be taken out again, and it would look different from what Animatica shows.

- **The command writes the clips by rule** into the motion document of the game's folder. A clip needs only the finished picture: it moves the picture as a whole, or bends it along a few joints in a row. No picture is cut.
- **A clip has a fixed name.** What the figure does in a win is one sequence for each size: `win-small`, `win-medium` and `win-big`. A symbol has `win` and `land`. The game's file asks for the name only and does not know who made the clip.
- **So a clip made in Animatica can later take the place of a rule,** by having its name. A figure in parts then waves an arm, and nothing in Mechanaria changes. How the command takes such a document along is a small slice of its own, once there is one to take. See [Later](#later).

## What can start together

- **After Slice 12e:** [Slice 12f](#slice-12f-symbols-come-and-go-softly-at-the-edge-of-the-reels). It changes the same stage, so whatever else changes it rebases.
- **After Slice 12f:** [Slice 12g](#slice-12g-reels-spin-at-one-speed-and-stop-hard). It changes the same reels.
- **Before all other open work:** Slices 9 and 11, then Slice 12 as soon as Slice 9 is merged, with Slice 12a beside it if there is a place free for it, then Slices 12b and 12c. Slice 12e can be built as soon as [Slice 12a of the format plan](shared-scene-format.md#slice-12a-mechanaria-plays-rows-of-their-own-height) is in review, and is merged after it, because both change how the stage draws a winner. Slices 10, 7 and 7a wait until they are called for again. Slice 8 is finished first only if that delays none of the others. Whatever else changes the same files rebases.
- **A full screen demo on this engine** has [a plan of its own](mechanaria-full-screen-demo.md). It adds a page around a game, a second kind of figure and the speed check, which Slices 6 to 8 here have to pass. It was approved on Dec 29, 2026. The order is Slice 5c here, that plan's Slice 1, Slice 5d here, that plan's Slice 1a, and then Slices 5b and 5e here.
- **At once:** Slice 1. **After [Slice 11a of Animatica's foundation](animatica-foundation.md#slice-11a-give-pocket-lines-a-scene-of-its-own) and Slice 5a of the format plan:** Slice 2. The first gives Pocket Lines its scene in its own folder, and the second changes the same client.
- **After Slice 1:** Slice 3, which makes the folder and needs nothing of the engine. The form of the list is merged (#854).
- **After Slices 2 and 3, and Slice 6 of the format plan,** which brings the symbols as pictures: Slice 3a, which plays the folder.
- **Then the first play:** Slice 4. It waits neither for the second look nor for the symbols that go by in a spin.
- **After the first play:** Slice 4a, on top of Slice 8 of the format plan.
- **Right after it:** Slices 7 and 8 of the format plan. The real game gets each of them when its preview starts again. Slice 7 there needs only Slice 3a and Slice 8 only Slice 6 there, so they go first if Slice 4 has to wait for its pictures.
- **In a row, with one builder:** Slice 5a of the format plan, Slice 3, Slice 6 of the format plan, Slices 2, 3a and 4, then Slices 7 and 8 of the format plan.
- Slices 6 to 8 of the format plan change little in the same client. The later one rebases.
- **Better wins, playable first:** Slices 5 and 5a, right after Slice 4a. They need no clips. Slice 5 waits for nothing else, and the box of Slice 5a for its gate. **Slice 5c comes right after Slice 5a,** because Slices 6 and 7 give every win more movement and have to ask its question from the start. **Slice 1 of [the full screen plan](mechanaria-full-screen-demo.md#order) comes next, then Slice 5d, that plan's Slice 1a, and Slices 5b and 5e,** because Slices 6, 7 and 8 each bring more that the graphics card holds.
- **Beside it:** [Slice 12 of Animatica's foundation](animatica-foundation.md#slice-12-mechanaria-plays-animations), which can start as soon as Slice 8 of the format plan is merged, because both change the stage. It is now the piece that most of the wish waits for, so it goes before the other open work of that plan. Slices 5 and 5a and that slice all change the stage a little. The later one rebases.
- **After Slices 5c and 5b and Slice 12 there:** Slice 6, the figure and the particles. **After it, Slices 5e and 8, and Slice 13 of Animatica's foundation:** Slice 7, the symbols. **After that and the full screen plan's Slice 3:** Slice 7a, their light.
- **The reels:** Slice 8 comes before Slice 7, which decides for each style of landing whether the reel springs. It needs Slice 5b, and with it the speed check, but not Slice 6. It and Slice 13 of Animatica's foundation both change the reels and are never built at the same time.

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

**Verify** Fifty rounds in a row in the browser, with every picture loaded and no error. A win, a loss and a `feature`, each in landscape and portrait, and a turn of the screen in a spin. At ten moments of a spin and at rest, the four measures hold, against the marked inner edge. Reloading in the middle of a round ends it with the same result. Captures at 390 pixels wide go to the coordinator, who judges whether dark symbols stand out from their reels. The report says how large the pictures are together and how long the first start takes.

### Slice 4a: See what won

- **Status:** merged in #875
- **Merge:** on green
- **Depends on:** Slice 4, shared-scene-format/8
- **Touches:** `apps/mechanaria/client/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/groups/win-presentation/**`, `libs/mechanaria/games/sample-six/**`, `libs/mechanaria/engine/core/schemas/samples/valid/frontend/modules/win-highlight.json`, `libs/mechanaria/engine/core/schemas/samples/valid/frontend/groups/win-presentation.json`, `libs/mechanaria/engine/core/src/game-check/game-check.test.ts`, `libs/mechanaria/engine/core/src/walk/pocket-lines.test.ts`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** During a win a player sees every winning symbol, and which ones they are, until the win has been counted. **Changes for members** In the demo, the gold boxes stay until the end of the round.

The first play showed two faults: the sign for a special win covers the middle row, and the gold boxes are gone before the amount is counted.

- **The sign covers no symbol.** The command looks for its place above the opening and below it, and takes the one in which the sign becomes larger. It keeps clear of the logo, the pieces with all their poses, and the buttons and readouts. Only the frame and the background may lie behind it. If neither place is large enough to read it, the command warns with the layout; if no place is free, it goes over the middle of the reels and the command warns.
- **The gold boxes stay.** The wins are marked one after another as before. Then all winning cells stay marked together through the count and the cheer, until the round is completed. A round takes as long as before.
- A turn of the screen and a jump in that time show the boxes again; a reload shows the settled round without boxes. A stop, the next spin and a round without a win show none.

**Verify** In the browser at 640 × 360, 1280 × 720, 390 × 664, 390 × 844 and 360 × 640, no pixel of the sign lies over the opening, the logo, a piece, a pose, a button or a readout, and its words are readable. A round with one line, with several lines, with a special win and with both keeps the boxes until its end, also after a turn and a jump in the count; a reload shows the settled round without boxes. All event times equal those before. Pictures of Sample Six and Pocket Lines before and after.

### Slice 5: Wins in three sizes

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 4a
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/groups/win-presentation/**`, `libs/mechanaria/games/**`, `libs/mechanaria/studio/**`, `libs/mechanaria/AGENTS.md`, `apps/animatica/src/scene-model.test.ts`, `.github/workflows/ci.yml`, `scripts/ci/check.mjs`, `scripts/ci/check.test.mjs`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** A big win is clearly more than a small one, in every game. **Changes for members** In the demo, a bigger win builds longer, its amount is larger, and the picture around it goes darker.

- **The engine gives each round its win divided by its bet,** as a field `settled.winMultiple` that can only be read. It is set together with `settled.win`, from the amount that is really paid, so also after a cap. So every orchestration and module knows the size before the first box, after a skip and after a jump. An event of a module would not do: a skip and a jump do not run what listens to one.
- **The highlight and the counter take the two limits and the lengths as settings,** and work out their own times. The command writes them from its one file.
- **One count for all awards.** The answer to the first award claims the ones that follow, and counts once to the whole win. The figure and the special win's sign still hear their own award.
- **The amount** grows with the size and beats softly while it counts, as far as its panel has room. It never leaves the panel. Where there is no room it only counts, and the length, the dark sheet, the boxes and the figure tell the size. It never covers a symbol. It has its right size again after a turn and a skip.
- **A medium and a big win darken the picture around them,** by 22% and 46%, within 350 ms. The highlight draws one dark sheet over the board, the frame and the scene, with rounded openings for the winning cells. Openings that touch become one. So the other symbols step back too. The figure in front, the logo, the amount and the buttons stay bright. For this a shape can have openings, and an element knows the rectangle of the whole scene, so that nothing is drawn beside it. In Pocket Lines the place of the boxes moves behind the buttons and readouts.
- **Boxes stay once they came.** While a line has its turn, its boxes are brighter than those of the lines before. Today they go and come back.
- The page tells the stage whether the player's device asks for less movement, and the modules read it there.
- **A stopgap for the figure:** the cheering picture fades in over the first one within 150 ms and holds up nothing. It does not slide, because its shadow would leave the ground with it. The command writes it with the stage's `fade`, `show` and `hide`. If it needs any new code, it is left out. Slice 6 removes it.
- What does not change: the order of the round's events, the look of the box, the sounds and the special win's sign.

**Verify** Wins just under, at and just over both limits, at each bet, a round with several lines and a special win, and a capped round have the right size. The lengths are those of [the table](#a-win) within one frame, for one, two and five lines, at each size. The count never goes back, never stops between lines, and stands on the recorded amount after three quarters of its time. A press at the first box, between two lines, while the count rises, while it stands still and during a special win's sign ends the round with the right amount and nothing left on screen that belongs to the win. A turn of the screen and a jump in each of these moments show the right boxes, the right sheet and an amount of the right size; a reload shows the settled round with none of them. The sheet leaves exactly the winning cells open, also with crossing lines, covers no button and nothing beside the scene, and is gone 700 ms after the round or as soon as the next spin starts. With a strength of 0, and with less movement asked for, two pictures 200 ms apart differ only in the amount, once the sheet and the pose have come. At 390 pixels wide the amount is readable and covers no symbol. The longest amount at the smallest landscape and portrait windows stays inside its panel. The pull request shows Sample Six and Pocket Lines in all three sizes in both layouts, before and after.

### Slice 5a: Boxes with flair

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 5
- **Gates:** the builder can open the file with the trial's rules for a win as numbers, `win-rules.json`, and its checksum is the one in the brief of this slice
- **Touches:** `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/groups/win-presentation/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `apps/mechanaria/**`, `.github/workflows/ci.yml`, `scripts/ci/check.mjs`, `scripts/ci/check.test.mjs`

**Outcome** The winning cells look precious. **Changes for members** The demo's gold boxes are made of light and gold, and move.

- **Two boxes, and a setting that chooses.** The owner liked both of these in the trial (Dec 28, 2026). `gilded` is the default: a frame like polished gold, with a light that runs along it. `corners` has a golden piece at each corner, and a sheen that crosses the box. Today's plain box stays as `plain`. The trial's third one, light alone, is not built. Another box is one more kind and changes nothing else.
- **Both are drawn by the numbers of the file,** with a soft glow behind the symbol and a slow pulse. The file's lengths belong to a cell of 96 by 97 pixels, so they are scaled with the cell. The color comes from the game's list and is gold without one.
- **Both come and go softly.** A box arrives 7% too large and settles within 560 ms, reel by reel from the left, 110 ms apart. The last ones may still arrive while the count begins. As it leaves, it fades and widens by 5%.
- **The glow lies under the symbols** and ends at the opening of the reels. The highlight gets a second, optional place for it: the empty reels, or the table in the demo. Without that place there is no glow.
- **The stage's shapes get only what these two boxes need,** such as a gradient, a soft edge, light that adds up or an open line, and nothing else.

**Verify** Pictures of both boxes at five moments of their arrival, their pulse and their leaving, beside the trial's at the same moments, for each size. Every difference is named. Each box is right on a strip of another width, in both layouts and at 390 pixels wide, where it stays between its neighbors. No light lies over the logo, a button or a readout, and none shows outside the frame. A cell in three lines has one box. A press, a turn and a jump during the arrival leave the settled box or none. With a strength of 0 and with less movement asked for, the box stands still. It fades with the sheet. The plain box looks as before this slice. With the processor slowed four times, a big win with fifteen boxes keeps 50 frames a second, or the report gives the number and what costs most. The pull request has a clip of a big win and pictures before and after. Captures of the real game go to the owner outside the repository.

### Slice 5c: Nothing is celebrated that is not won

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Depends on:** Slice 5a, animatica-foundation/13
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** A round that pays its bet or less is shown plainly and never like a win (Decision 4). **Changes for members** In the demo, 7 of 100 rounds pay exactly the bet. They now show a plain box for a moment and the amount, without counting, stars, sound or moving symbols.

- **The engine sets `settled.celebrates`** together with `settled.win` and `settled.winMultiple`, from the amount that is really paid. It is true only when the round pays more than its bet, compared exactly and without rounding. It can only be read. It is false before the first round, and is right before the first box, after a skip, a jump and a reload, and in a replay.
- **The parts that show a win read it themselves,** before they look at the size: the counter, the highlight and what else the `win-presentation` group holds. When it is false, the highlight draws only the plain box, without glow, arrival, pulse, light, dark sheet or sound, and the counter shows the amount in one step, without a tick. So a game that uses them gets the quiet way without a word in its own file. Where Slice 5a already chooses the plain box for such a round, that choice moves to this field. No setting switches it off, and a strength of 1 changes nothing about it. A list whose limit for a medium win is not above 1 is refused.
- **What a game wires itself asks for the field first:** in Pocket Lines the stars, the nod of the button with its chime, and the symbols' `win`, and in a made game the pose, the sign of a special win with its sound and wait, and the second look. The command writes that condition itself, and the list has no field for it. What only puts things back at the end of a round may run as today.
- **A check without a browser finds what forgot to ask.** It uses the stand-ins for the stage, the sound and the clock. It plays a round that pays exactly the bet and one that pays half of it, made from the game's recorded rounds. For each further win rule that the game answers, such as `feature`, it plays one of each more, because a line win alone would never reach that sign.
- **It compares such a round with a losing one,** from the moment when all reels rest until 2 s after the round, at every step of the clock. It names every clip that starts, sound, look, and piece that changes its place, size or visibility in the one and not in the other. Allowed are the plain box, the amount in one step and the balance. A symbol that lands and a figure that breathes do so in both.
- **It runs for every game** in the folder of games, so one that is added later is in it without being named, and for a folder that the command has just made. The command runs it beside its other check before it finishes a folder, and refuses one that fails.
- **The recorded line win of Sample Six pays exactly the bet.** So it becomes the round for this check, and a new recorded round with a small win takes its place where a test wants a win.
- The rule stands in the instructions for Mechanaria's libraries, so that later modules and games keep it. The list of the engine's fields gets the new one, so the studio's editor offers it.

**Verify** Rounds that pay nothing, half the bet, a hundredth below it, exactly the bet, a hundredth above it and twice the bet, at each bet: only the last two are celebrated. A capped round goes by what it pays. One, two and five lines that together pay exactly the bet, and several lines that each pay less and together more. A made-up special win that pays exactly the bet has no sign, sound, wait or second look. In a quiet round the amount appears in one step when the time of the boxes is over, with no value in between and in its normal size, and is still there after a reload. The next spin is free after 600 ms with one line and after 1,200 ms at most, within one frame. A press ends it at once. The balance is right. A turn and a jump show the plain boxes, and the amount once it is paid, and nothing else. A quiet round after a big win, and a big win after a quiet round: nothing of the one is left in the other. A round without a win has the same pictures as before this slice. A round above the bet looks and sounds as before it, frame by frame. The check fails on a game whose stars do not ask, and on one whose sign for a special win does not ask, and names them. The pull request has a clip of a quiet round and of a small win, in both games.

### Slice 5d: A special win comes and goes softly

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Depends on:** Slice 5c, mechanaria-full-screen-demo/1
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** In a special win the scene passes into its second look and back, and the sign fades in and out. Today both change in a single picture. The owner wants effects to ease in and out. **Changes for members** The demo has no special win. Its boxes get a warmer gold.

- **The stage's change of look takes an optional time.** Without it, the change is as today. It works for every game with a second look. The new look counts as the scene's look from the moment when the change starts, so a spin, a skip or a jump that begins meanwhile remembers the right one.
- **The new picture fades in over the old one, which stays whole below it.** So nothing gets darker or see-through on the way. Where a picture has see-through parts, as a frame or a piece, the old one could stick out at its edges. It fades out in the last third of the time, when the new one is whole. A tint passes from one color to the other and needs no second picture. What is the same in both looks is not drawn twice.
- **A change that starts during another one goes on from what is on the screen.** So going back too early only turns around, without a jump.
- **On the way in,** the change takes 600 ms, right after the reels rest. The sign and its sound start with it, and the first box and the dark sheet after it. So a special win is 0.6 s longer, and no other round is.
- **On the way out,** it takes 600 ms again and starts when the round ends, together with the boxes and the dark sheet, which leave by then too. It holds up nothing. A spin that starts meanwhile does not cut it: the look goes on to its end behind the turning reels. If the next round has a special win too, the look turns around or starts again from where it is.
- **The sign** fades in within 300 ms and out within 300 ms, with the fade that the stage already has. Then it is hidden again. A round without a special win starts no fade for it. It does not grow: the stage cannot scale an element with its words yet, and that would be more work than the rest of this slice.
- **A press that skips, a jump and a reload** show at once the look that belongs to that moment, as today. After lost graphics too, the right look is there. A turn of the screen goes on with the change in the other layout.
- **With less movement asked for or a strength of 0,** all of this stays the same, because nothing in it moves and the lengths of a win never change.
- **A made game gets this from the command,** and its list has no field for it. The times stand with the command's other numbers for a win.
- **Two things keep changing in one picture:** a symbol with a second picture of its own, and a piece that the motion player draws. No made game has either today. The figure's cheering pose is not touched here, because [Slice 6](#slice-6-a-figure-that-jumps-and-particles) replaces that change.
- **It is counted what the change costs.** At most the pictures that differ are drawn a second time. The pull request lists them with what they cover, on the way in and out. Getting the second look onto the graphics card before the first spin is the work of [the full screen plan's Slice 1a](mechanaria-full-screen-demo.md#slice-1a-a-picture-costs-little), which comes next and brings this under its budget.
- **The boxes' color without a word in the list becomes `#ffc64a`,** a stronger gold, in a commit of its own. A game that names a color keeps it.

**Verify** With the clock held, the change of Sample Six's look, without the sign, at 0, 100, 200, 300, 400, 500 and 600 ms, in and out, in both layouts. In each of them every pixel lies between its value in the one look and in the other, within the limit of today's tests, except where one of the pictures is see-through. No pixel changes between two frames of 16 ms by more than a sixth of the way. A look that is only a tint passes the same test, and so does one with another background only. A way back that starts at 100 and at 500 ms of the way in goes on from the same picture. In a special win the sign fades in and out over 300 ms, and in a round without one nothing is drawn for it. The first box starts 600 ms later than before in a special win, and in no other round any time changes. After the end the next spin is free as soon as before, and a spin at once after it shows no jump of the scene and, when it is skipped, ends in the normal look. Two special wins in a row. A skip at 300 ms of the way in, and a jump and a reload at 300 ms of the way in and out show the right look at once, without a second picture. A turn and lost graphics at the same moments end the change in the right look and leave no second picture behind. The black spin button that Slice 5b repairs is left out of that comparison. A made-up special win at or below the bet shows nothing of all this, and the check of Slice 5c passes. A game that gives no time has the same pictures as before. After two hundred rounds no picture is left over. In the first part of the [speed check](mechanaria-full-screen-demo.md#speed), a special win that is not the first misses no picture beyond the one that is allowed, and the first one no more than before. The numbers of the second part are written down. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. If one does, the numbers go to the full screen plan's Slice 1a, which mends it. The boxes in the new gold beside the old ones, for both kinds. The same list gives the same folder, byte for byte. The pull request has a clip of a special win, before and after.

### Slice 5b: The whole picture comes back

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 5a, mechanaria-full-screen-demo/1a
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/button/**`, `apps/mechanaria/client/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** When the browser takes the graphics away and gives them back, the game looks as before. **Changes for members** In the demo, no button turns black after that. A phone can do this to a page that was in the background.

- **The fault:** after such a loss during a big win, the spin button comes back as a black square of 51 by 51 pixels. Everything else that was looked at comes back. It was found while Slice 5 was reviewed, and it is older than that slice. Today's two tests for a loss use a scene at rest, so they do not see it.
- **How to make it happen:** Sample Six without sound, with the stage's clock held, loaded at 1200 × 675 and then changed to 844 × 390 at pixel density 1. The recorded round 265 is played, a win of 8 times the bet. At 2,120 ms after the start of the spin the graphics are lost and given back with the browser's `WEBGL_lose_context`. Exactly 2,601 pixels differ, at x 583 to 633 and y 339 to 389. It was seen in Chromium drawing with the processor, and not yet tried in portrait, at rest, at another pixel density or on a phone. The older test with the small scene at rest passes. So what sets the two apart should lead to the cause: the change of size, the running round, the button's picture or the held clock.
- **[Slice 1a of the full screen plan](mechanaria-full-screen-demo.md#slice-1a-a-picture-costs-little) goes first** and changes how pictures get to the graphics card. If the fault is gone after it, or shows elsewhere, this slice looks for it on the commit before, names what removed or moved it, and still brings the test and mends what is left.
- **The cause is found first,** and is not known yet. The slice repairs the cause where the stage hands pictures and shapes to the graphics card, so that it holds for every element. It does not draw the button a second time or hide it for a moment. If the cause lies in the drawing library, the pull request names it and uses the smallest way around it.
- **One test for all that comes later:** it takes the graphics away and gives them back at a chosen moment, and compares the picture before and after. It includes the arrival and the pulse of Slice 5a's boxes. Slices 6, 7 and 8 each add their own moments to it.

**Verify** The test fails with the black square on the newest commit that still has it. Then, in Pocket Lines and in Sample Six, in both layouts: a loss at rest, while the reels spin, at the first box, while the count of a big win rises, during a special win's sign and while a button is held down or cannot be pressed. The clock of the stage stands still for the comparison, and no pixel differs by more than today's tests allow. Two losses one after the other. A turn of the screen between the loss and the return. The round goes on afterwards, ends with the right amount, and the next spin starts. Both parts of the [speed check](mechanaria-full-screen-demo.md#speed) still pass. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has the picture before and after.

### Slice 5e: Boxes that never touch, and wins without boxes

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Depends on:** Slice 5b
- **Gates:** the builder can open the trial's page of symbols and wins, and its checksum is the one in the brief
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/modules/counter/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/games/**`, `apps/mechanaria/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** The boxes of two neighbors never touch, a game can show its wins without any box, and a win that is still leaving fades out when the next spin starts (Decision 5). **Changes for members** The demo keeps its boxes. They stay apart, and no longer vanish in one picture when the next spin follows at once.

- **The fault:** at rest, two gilded boxes stand less than a pixel apart, and their shadows and the glow of the running light already lie over each other. They arrive 7% too large and leave 5% too large, so then the boxes do too.
- **Everything of a box stays inside its own cell,** at every moment: its frame, corner pieces, line, dark edge and running light. At least 1% of the cell stays free on each side. A box now arrives from 93% of its size and settles from below, and no longer widens as it leaves. Its shadow and the glow of its running light are drawn tighter or end at the edge of the cell, so that the crisp box keeps nearly its present size. The soft glow under the symbols is no part of the box and may reach further, as today.
- **The list gets `wins.style`,** and the command writes it into the game's settings:

| `wins.style`                    | What shows a win                                                                                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boxes`, also without the field | the boxes of `wins.boxKind`, as today                                                                                                                                                                                                                                                 |
| `symbols`                       | no box. A dark sheet of 56% lies over the whole opening of the reels, at every size of win, and comes within 320 ms. The winning symbols stand above it, so no bright cell is left around them. Each lights up within 260 ms, 85 ms after the one before it, by a soft glow behind it |

- **The glow is a picture that the stage makes once** from each symbol while the game loads. With several lines, the symbols of all lines stay above the sheet, and those of the line that is shown are the brightest.
- **The others step back** to 95% of their size as the sheet comes, and return as it goes. They stay the still pictures of the reels, inside the opening. At a strength of 0 or with less movement the sheet and a steady glow show, nothing pulses and nothing changes its size.
- **How the winners then move is not part of this.** [Slice 7](#slice-7-symbols-that-move-in-their-own-way) brings it for every style.
- **A spin that starts while a finished win is still leaving lets it fade within 300 ms,** while the reels already turn: boxes, sheet, glow and amount. A symbol above the sheet travels with its strip, inside the opening, and stays above the sheet until the sheet is gone. So it never turns dark in one picture. Nothing waits for this. Today the spin takes all of it away in one picture. A press while a win still runs is a skip and ends it at once, as today. A jump and a reload stay as they are too.
- `wins.boxKind` or `wins.boxColor` beside `symbols` is refused by name, because nothing would use it.

**Verify** For both kinds of box, in every cell and in both layouts, on strips of 60, 96 and 140 pixels and with a cell that is wider and one that is higher: at each 16 ms of the arrival, the pulse, the running light and the leaving, no pixel of a box lies outside its cell. Fifteen boxes at once show a gap between all neighbors. Pictures of the boxes before and after, at rest and in their arrival. With `symbols`: each size of win, one, two and five lines and a special win show no box and no bright rectangle, and the winning symbols lie above the sheet and behind the frame. A spin 100 ms and 350 ms after a big win ended, in both styles, fades everything within 300 ms, changes no brightness by more than a sixth of its way between two frames of 16 ms, and starts the reels as soon as before. With less movement and a strength of 0, `symbols` shows the sheet and a steady glow. A round at or below the bet shows the plain box and nothing else in both styles, and passes the check of Slice 5c. A skip, a jump, a reload, a turn and lost graphics in each of these moments. A list without `wins.style` gives the same folder as before. Both parts of the [speed check](mechanaria-full-screen-demo.md#speed) pass with fifteen winning symbols in both styles. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of each style.

### Slice 6: A figure that jumps, and particles

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 5b, Slice 5c, animatica-foundation/11c, animatica-foundation/12
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `libs/shared/motion/**`, `pnpm-lock.yaml`

**Outcome** The figure gathers itself, jumps, lands with weight and goes back to its place, and a win throws petals or sparks into the air. **Changes for members** None in the demo, which has no figure.

- **A jump has three parts** and starts with the first box:

| Part       | Share of its time | What the figure does                                                 |
| ---------- | ----------------- | -------------------------------------------------------------------- |
| Wind-up    | 30%               | goes down to 83% of its height and 10% wider, then pushes off        |
| In the air | 56%               | flies on the path of a thrown thing, at first 9% taller and narrower |
| Landing    | 14%               | down to 87%, 7% wider, and back                                      |

- **A medium win has one jump** of 860 ms and 21% of the figure's height. **A big one has three** of 640 ms each: 24%, then 0.62 and 0.34 of that. Then the figure sways until the win ends.
- **The change of pose is hidden in the movement.** The command puts both pictures on one canvas, with the feet at the same point, and makes the cheering one [another picture of the same part](animatica-foundation.md#slice-11c-show-another-picture-of-a-part). So a win is one movement of one figure. The first picture winds up, and at the push-off, where the figure is fastest, the movement shows the cheering one in the same place and with the same stretch. For a small win this happens at the lowest point of one squash, and so it does on the way back. No frame can show both pictures or neither. The shadow of the first picture stays for both. A movement that changes no picture works as well, so a later one from Animatica can do without it. **The motion format gets one optional mark for this:** a movement with it shows its pictures also at a strength of 0, where today a part always shows its own. So with less movement the pose still changes, and nothing else does.
- **The feet are the fixed point,** the middle of the picture's lower edge or of its shadow. The shadow stays on the ground, because the clip moves the figure's one joint and not the piece as a whole. One clip serves both layouts, so the jump is as high as the lower of the two allows: the figure stays inside the picture and off the special win's sign.
- **The way back never holds up a spin.** It starts when the round ends, and goes on while the next one begins. If the next win comes before it is over, the win first stops it and shows the first picture again.
- **At rest the figure breathes,** by 1% of its height. After a skip and after a jump to another moment it shows its first picture and breathes.
- **Particles** start with the first box, in the number of the table. They come in from above over the whole width, within 0.5, 1 or 1.5 s, and sway from side to side as they fall. Half of them fall behind the board. The others fall in front of the frame. On a big win these come 1 s later and within 0.5 s, so that they do not hide the row at once. What is still in the air at the end falls on and holds up nothing. It fades within 300 ms from the first picture of a new spin, and is gone at once after a press that skips. The list can name one small picture for them, and without one they are soft sparks in the box's color. None is larger than a third of a cell.
- **The motion format's particles get two optional values for this:** swaying, and being born along the upper or the lower edge of their place. A document without them draws exactly as before. The player is full since Dec 30, 2026. So the builder first looks for savings that change no picture. After that three things may raise its limit together, by what they really need and at most 400 bytes, compressed: the mark for a strength of 0, the particles from an edge, and the high precision for the sheen's corner points in `outline.ts`, which some older devices need to draw it. Swaying may not raise the limit. It is left out if the savings leave no room for it. The pull request gives the number for each.
- **The logo** swells by 14% and comes back.
- **The second look of the figure:** if a list names one, the figure changes to it as softly as the rest of the scene does since [Slice 5d](#slice-5d-a-special-win-comes-and-goes-softly), or while it moves fastest. It never changes alone in one picture while it stands still.
- A list without a pose for a win gets the same jump with the one picture. A list without a figure gets the particles and the logo.

**Verify** A test steps through each size frame by frame, also with frames of 50 ms: the lowest point comes before the figure leaves the ground, the feet are on the ground in the wind-up and the landing within 1 pixel, and exactly one of the two pictures is visible in every frame that is drawn. At the change, the feet, the scale and the height stay the same. The shadow does not leave the ground. In both layouts no jump leaves the picture or covers the sign. A press and a jump in the wind-up, in the air, at the change and on the way back leave the figure at rest, never between. A turn there goes on with the clip in the other layout, with exactly one picture visible. A win during the way back starts from the first picture. The next spin starts as soon as without the figure, and in none of its first frames does the figure or the logo change its place or size abruptly. A test starts the figure's clip when a reel stops, in a round without a win. The number of particles is that of the table, none is too large, and in both layouts they come in over the whole width. The sheen's shader asks for high precision in both of its halves, and the sheen looks as before. Twenty wins in a row, pressed through as fast as possible, leave no particle and no clip behind. With less movement and a strength of 0, only the pose changes. A round that pays exactly its bet passes the check of Slice 5c: no jump, squash, change of pose, particle or swelling logo, and the figure breathes on. A list without a pose, and one without a figure. The same list gives the same folder, byte for byte. The [speed check](mechanaria-full-screen-demo.md#speed) passes with a big win, also on a figure without a pose. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of each size and the frames of one jump in a row.

### Slice 7: Symbols that move in their own way

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 5e, Slice 6, Slice 8, animatica-foundation/13
- **Gates:** the builder can open the trial's page of symbols and wins, and its checksum is the one in the brief
- **Touches:** `libs/shared/motion/**`, `libs/animatica/**`, `apps/mechanaria/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/groups/**`

**Outcome** Each winning symbol moves as the thing it shows: a fish bends, a coin turns, a bell swings, a flower swells. Where a game wants it, each also lands as what it is made of. **Changes for members** None in the demo, whose two symbols move since Slice 13 of Animatica's foundation.

- **The list gives each symbol one of four moves,** in an optional field `move`:

| Move    | What it does                                                                     | Fixed at                                           |
| ------- | -------------------------------------------------------------------------------- | -------------------------------------------------- |
| `bend`  | bends along a row of joints, most at the free end                                | the right side, or another one that the list names |
| `turn`  | turns once around its portrait axis in 650 ms, with the same picture on its back | the middle                                         |
| `swing` | swings by up to 0.22 radians to each side                                        | the middle of its top                              |
| `swell` | grows by up to 10% and comes back                                                | the middle of its foot                             |

- **Without the field a symbol swells,** which suits every picture. In the style `symbols` it only holds its growth, as below. Whoever makes the list chooses the move from what the picture shows. A person can change it.
- **Winning symbols start one after the other,** 130 ms from reel to reel. Each first pops by up to 20% within 260 ms and then makes its move. **In the last 200 ms of the win it eases back,** so it is at rest when the next spin is free. A symbol that plays a clip lies outside the reels' mask, so it must not still move when its reel starts. The command makes the pop and the move of each symbol only as large as fits: it stays inside 99% of its strip. A symbol in several lines moves once and does not start again for each of them.
- **In a game with `wins.style` `symbols`** a winner starts with its light, 85 ms after the one before it. It grows by 6% within 260 ms in place of the pop, or as the game's own `wins.grow` and `wins.easeMs` say ([Slice 12e](#slice-12e-losing-symbols-are-dimmed-and-not-the-scene)), and then makes its move. There is only this one growth. If it and the move do not fit together, the move gets smaller. A symbol that the list gives no move only stays that large, until it eases back like every other.
- **A landing has one of three styles,** which the list names in `landing`. Nothing waits for it. If the reel starts again before it is over, the symbol comes to rest while it leaves with its strip, inside the mask. Slice 13 of Animatica's foundation brings that.
  - `same`, also without the field: each symbol is squashed by up to 19% and springs back within 260 ms, on the reel that just stopped.
  - `reel`: the whole reel goes past its place and springs back, as in [Slice 8](#slice-8-reels-with-weight), and no symbol moves alone.
  - `material`: each symbol settles as what it is made of. The reel itself then stops without its spring. The list gives each symbol its `material`, and one without it lands as in `same`:

| `material` | How it lands, in shares of a cell's height                                                                                       | Dust                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `stone`    | sinks by 8.4%, lowest after 62 ms, and comes back once                                                                           | two soft puffs at its foot   |
| `metal`    | sinks by 4.7%, lowest after 40 ms, short and dense                                                                               | the same, 0.6 times as large |
| `flame`    | sinks by 5.6%, lowest after 55 ms                                                                                                | none                         |
| `crystal`  | trembles by up to 3.2%, one swing in 250 ms, and dies away within 600 ms (4.7% at first, falling with a time constant of 150 ms) | none                         |

- **The dust** starts 40 ms after the reel stopped, spreads for 460 ms and is gone. It is one small picture for each game that the command draws, in a color that the list can name. **It belongs to the symbol's clip `land`.** Today a symbol can play only a movement. This slice lets its clip be a sequence of a movement and particles in the same cell. So nothing else has to know which material landed where, and Animatica can make such a clip too.
- Symbols on a moving reel stay still pictures, and at rest none moves. A landing is no celebration, so it is the same in a round without a win. Fifteen moving symbols would cost a phone too much.
- The clips are played with the triggers that [Slice 13 of Animatica's foundation](animatica-foundation.md#slice-13-animated-symbols-on-the-reels) adds, and this slice adds no second way. **It adds one trigger beside them, which ends the clips of given symbols softly,** with the easing that the player has for a clip that is stopped. The Symbols module gets it and the `reel-set` group passes it on. It is needed because wins differ in length, by their size, their lines and a special win's sign. The game's round calls it 200 ms before the win ends. A spin that starts earlier for any reason eases them back too, as that slice does it.

**Verify** Sample Six has each of the four moves and one symbol without the field. In each cell of the grid and in both layouts, no move crosses its strip, and none is cut by the mask. `turn` never shows a mirrored symbol. Five equal symbols in a row start in order, and a symbol where three lines cross starts once. Each style of landing, and each material beside the trial's page at 0, 40, 62, 100, 200 and 400 ms, within 2 pixels of the scene. No landing symbol leaves the opening, and the dust stays behind the frame. An unknown style or material is refused by name. In the style `symbols` a winner and one that steps back at the same moments. The landing comes on each reel as it stops, and a press during it ends the round as fast as before. A press and a jump in each move leave every symbol at rest, and a turn of the screen goes on with the move. The next spin starts as soon as before. Every winning symbol is at rest and back inside the mask in the frame in which that spin is free, at each size of win and with one, two and five lines. That holds for a win with a special win's sign as well. No symbol changes its size or place abruptly there, or when a spin follows directly on a landing. A symbol of a special win moves too. An unknown move is refused by name. Another clip named `win` in the document plays without a change in the game's file. With less movement and a strength of 0 the symbols are still. A round that pays exactly its bet passes the check of Slice 5c, and its winning symbols do not move. The [speed check](mechanaria-full-screen-demo.md#speed) passes with fifteen winning symbols, and with fifteen that land by material. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of each move.

### Slice 7a: Symbols with a light of their own

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Depends on:** Slice 7, mechanaria-full-screen-demo/2a, mechanaria-full-screen-demo/3
- **Gates:** the builder can open the trial's page of symbols and wins with its pictures, and their checksums are those in the brief
- **Touches:** `libs/shared/motion/**`, `libs/animatica/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/reel-set/**`, `libs/mechanaria/games/**`, `apps/mechanaria/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** A winning symbol comes alive as what it is: a rune fills with light, a sun swells, a flame grows, and a glint runs over gold and crystal. **Changes for members** None in the demo.

- **A symbol can have its light as a second picture,** and its own picture is then the one with that light dimmed. The list gets an optional `light` for a symbol: the picture, how it wakes, and the point that it wakes from. Its strength is a track over time, as [the full screen plan's Slice 3](mechanaria-full-screen-demo.md#slice-3-a-heavy-figure-with-light-inside) adds it to the motion format.
- **The light is a part of its own above the symbol,** so it can grow, flicker and lean while the symbol stands still. A flame leans by bending along two joints, as `bend` does. The light is laid over the symbol and not added to it, as on the trial's page.
- **On the reels nothing is added.** The command puts the dimmed picture and half the light together into one picture, and the scene uses that at rest, in a spin and in the blur. Only a clip shows the two apart. It starts and ends with the light at half its strength, so the change cannot be seen. The light goes back in the last 200 ms of the win, together with the movement.
- **At rest the light has half its strength,** and all of it in a win. How it gets there:

| `wakes`           | What happens, within 620 ms where nothing else is said                                                                                                   | First used for |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `from the middle` | it fills a circle that grows from its point                                                                                                              | a spiral       |
| `from below`      | it fills from the lower edge up                                                                                                                          | a peak         |
| `swell`           | as the first one, and then it swells by up to 5%                                                                                                         | a sun          |
| `flame`           | it grows by 22% in height and 6% in width from its foot within 260 ms, and flickers. On landing it leans to one side and swings out, within about 700 ms | a lantern      |

- **In any look that darkens the reels,** such as a night, the light of a symbol at rest is darkened with it. As it wakes, it passes to its own full color, and back again at the end. So a winner shines in the dark, and the change from the still picture cannot be seen. The glint keeps its color too.
- **The motion format gets one thing for the filling:** a light can be brighter inside a circle or up to a line that grows. Outside it keeps its strength at rest. It is a plain shape and no picture.
- **A symbol of the material `crystal` or `metal` without a light gets a glint,** a narrow streak that is cut to the symbol's outline. In a win it runs for 620 ms every 1.5 s, on a crystal for the first time after 1,150 ms and on metal at once. A crystal also shows one for 420 ms, 90 ms after it landed. The format has that streak already, but it runs without a pause. **It gets three optional values:** how long one run takes within its period, a delay, and whether it runs only once. A symbol's clip can then hold it, as Slice 7 lets it hold particles.
- **The motion player may grow by 700 bytes, compressed,** and its limit rises by what it really needs. The pull request gives the number.
- With less movement asked for or a strength of 0, the light only gets brighter, without filling, swelling, leaning or a glint.
- **If the time gets short,** the glint is left out first, and then the filling. The light then only gets brighter.

**Verify** Beside the trial's page, with its pictures outside the repository: each of the four ways at 0, 100, 200, 400 and 620 ms, the flame also at 260 ms, the glint of metal and of crystal at the start, the middle and the end of a run and in the pause, the glint of a landing crystal at 90, 300 and 510 ms, and the flame after a landing. Place and size within 2 pixels of the scene, and brightness within 5%. Every other difference is named. Five equal symbols, and fifteen lit ones of all kinds. Another look with other pictures, one that only darkens the reels, and none, and a lit symbol through a slow change of light. In the darkened one a woken light is as bright as in the normal look. A symbol that the reels carry shows half its light, also at full speed, and no pixel changes by more than 2% where a clip takes over from the still picture or hands back to it. A round at or below the bet passes the check of Slice 5c, with no light of a win and no glint of a win. In a round without a win only a landing flame leans and a landing crystal glints. A skip, a jump, a turn and lost graphics in the middle of each way, and a spin right after the win. A symbol without a light, and a list without any, are drawn as before. A light whose size is not that of its symbol is refused by name. Animatica opens and saves such a document without losing anything. Nothing is made anew in a round, and both parts of the [speed check](mechanaria-full-screen-demo.md#speed) pass with fifteen lit symbols. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The same list gives the same folder, byte for byte. In the repository all of it is shown with symbols drawn by code.

### Slice 8: Reels with weight

- **Status:** authorized on Dec 28, 2026
- **Merge:** on green
- **Depends on:** Slice 5b
- **Touches:** `libs/mechanaria/modules/reels/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/reel-set/**`, `libs/mechanaria/engine/**`, `apps/mechanaria/**`, `libs/mechanaria/games/**`

[Slice 12g](#slice-12g-reels-spin-at-one-speed-and-stop-hard) replaces the spin that is described here.

**Outcome** A spin has weight: the reels pull back, blur, stop one after another with a spring, and slow down when a special win is near. **Changes for members** The demo's reels move this way too, but never slow down for a special win, because it has none.

- **The start:** each reel pulls back by 0.14 of a cell in 150 ms and then runs, 80 ms after the one before it. The strip has a symbol below the last row from the first spin on, so that pulling back and springing never show a gap or jump by a row.
- **Speed shows as a blur.** The stage makes one smeared copy of each symbol when the scene loads, for each look, and shows more of it the faster the reel is, fully from 14 cells a second. Nothing is blurred while playing.
- **The stop:** the first reel stops 1.2 s after the spin began, with the pulling back in it, or later if the result is not there yet. Each next one stops 280 ms later. It goes past its place, springs back and rests 320 ms later. So a spin takes about 2.6 s until all reels rest, and today 1.1 s. A press ends the spin as it does today.
- **Tension** uses only what already stands. When two of the special win's symbols are on reels that stopped, each reel that still runs takes longer, by 0.8, 1.2 and 1.2 s, and by 1.2 s for any further one. It runs slower at its end, and the scene behind the board goes darker by up to 42%, drawn on the background by the reels themselves. A game with [hours](mechanaria-full-screen-demo.md#the-hours-of-a-day) gets another shade in its place, from the full screen plan's Slice 2a. Tension ends when the third one lands or the last reel stops. It never depends on the result that is still hidden, so it also comes when nothing follows, in about 13 of 100 rounds. The symbol and the number are settings, and without them there is no tension.
- Each of these has a setting of the game, and at 0 the reels are as today. The spring at the stop belongs to [how symbols land](#what-each-game-chooses): it is there for `same` and `reel`, and Slice 7, which comes later, sets it to 0 for `material`. Less movement asked for: no pulling back, no spring and no darkening. The blur stays, because it calms a fast reel.

**Verify** The times of start, stop and rest for each reel within one frame. The strip has no jump in place, none in speed beyond the pull and the spring, and no empty place, also in the very first spin. In every round of the package, tension comes exactly when two of the symbols stand on stopped reels and another reel still runs, and ends at once when a third one lands. A press during the start, at full speed, in the tension and in the spring stops on the recorded grid. A turn, a jump and a reload in each of them. After each of these no blur and no darkening is left. The four measures of the reels' edge hold at ten moments, also with the blur. The symbols that pass are still those of [Slice 8 of the format plan](shared-scene-format.md#slice-8-reels-show-every-symbol-as-they-spin). With all settings at 0, places and times are those of today. With less movement asked for, only the blur is left. The [speed check](mechanaria-full-screen-demo.md#speed) passes with a spin that has tension, for which Sample Six gets a recorded round. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of a plain spin and of one with tension, before and after.

### Slice 9: A round with several grids

- **Status:** authorized on Dec 30, 2026
- **Merge:** on green
- **Depends on:** Slice 5e
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/round-store/**`, `libs/mechanaria/modules/round-picker/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/studio/**`, `libs/mechanaria/tools/**`, `libs/mechanaria/games/**`, `libs/emotiona/export/tests/**`, `apps/mechanaria/**`, `pnpm-lock.yaml`

**Outcome** Mechanaria accepts, checks and keeps a round in which winning symbols are removed and new ones come in, as Emotiona already records it ([falling symbols](#falling-symbols)). **Changes for members** None.

- **One more kind of event, `grid-transformed`,** and only with the operation `cascade`. The round may be of evaluator 4, as today, or 8. Such a package declares the capability `grid-transformations`, which the round picker takes and no other. Rounds of evaluator 8 also carry `dimensions`, on the round and on `round-started`, and each `grid-transformed` has an empty `held` and `collected` of 0. Everything else that evaluator 8 can record is still refused by name: other operations, held or locked cells, collected amounts, variables, features and other wagers.
- **A new rule for it:** it starts from the grid that stands. It takes away exactly the cells of the accepted wins of the last `win-rules-evaluated`. **Its own `positions` are not those cells,** but the ones whose symbol differs before and after. Its `drawSequences` name the draws of the new symbols, one for each cell taken away. What stays keeps its order and lies at the bottom of its reel. All awards of those wins come before it, and one more `win-rules-evaluated` comes after it. A round may also end after a win without a fall, at its cap or at the last repeat.
- **Orchestrations and modules can ask one more thing** at any moment of a round: whether its total so far is above the bet. From a `win-rules-evaluated` on, the total has the accepted wins of that event in it, under the cap, because its awards are only recorded after it. It is exact, and it says nothing about what still follows.
- Everything that reads a round knows the new grid: the server's checks, the page without a server, the studio's list of events and its jump to any of them. So do the ones that make or check a round: a loss that is made out of a win has no falls, and the check of [Slice 5c](#slice-5c-nothing-is-celebrated-that-is-not-won) goes through every step of a round. The `reel-set` group answers the new event. Until Slice 10 it shows the new grid at once, without a movement, and the marks of the last win are cleared first.
- **The math package comes from this slice too,** and can be made beside the rest by a second worker. A test in Emotiona's export library builds it from an authored game, as for Slice 1: Sample Six's symbols, lines and special win, on evaluator 8, with `cascade` up to 8 times. The awards and the weights of the new symbols are fitted. The new game library `falling-six` holds the package, its facts, a `game.json`, and recorded rounds: `loss`, `feature` and `big-win`, as Sample Six names them, with at least four wins in a row in the last, and further ones with one win, with two, and with a total that is just the bet. The authored game opens in Emotiona's Studio without a change. **The list of a game's pictures can name this math** in an optional field, and without it stays with Sample Six's.

**First values:** 96% paid back exactly. Between 35% and 50% of the rounds pay something. At least one round in 15 has three wins in a row or more. At least 200 different rounds in at most 2 MB. If they do not go together, the pull request names what was reached. The math and the seeds are chosen so that no round of the package reaches the eighth fall, and the test holds that. A finished package cannot leave single rounds out.

**Verify** Two builds of the package have the same bytes. Both readers accept it, and the values above are computed from its weights. Every round of it passes the new rule. So does one in which a winning cell gets the same symbol again. A changed cell, a symbol that fell in the wrong order, a win that was not taken away, a missing award and each kind of event that is not carried are refused by name. Old packages and games open as before, and their files stay the same byte for byte. In the studio, a jump to each event of a round with four wins shows the grid of that moment. A reload in the middle of such a round ends in its last grid and its total. The page without a server plays it too. Counted exactly at each step, already as its winners are shown: the question about the bet, also when the total is just the bet.

### Slice 10: Winning symbols break and new ones fall

- **Status:** authorized on Dec 30, 2026
- **Merge:** on green
- **Depends on:** Slice 6, Slice 9
- **Gates:** the builder can open the trial's page with the falling symbols, and its checksums are those in the brief
- **Touches:** `libs/mechanaria/modules/reels/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/modules/counter/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `libs/shared/motion/**`, `apps/mechanaria/**`

**Outcome** After the reels have landed, winning symbols break, the ones above fall, and new ones fall in, until nothing wins. **Changes for members** None in the demo, whose math has no such rounds.

- **The spin and its landing stay as they are.** Only then, for each `grid-transformed` of the round:

| Step                                        | Time                                                                                |
| ------------------------------------------- | ----------------------------------------------------------------------------------- |
| The winners light up                        | 210 ms, or 250 ms once the total is above the bet                                   |
| They break, and 65 ms later the fall begins | the pieces fly, fall and fade within 560 ms                                         |
| Symbols fall                                | as [Slice 12i](#slice-12i-new-symbols-fall-into-the-cells-that-a-win-left) built it |
| The next win is looked at                   | 170 ms after the last one landed                                                    |

- **The stage learns one more thing for it:** to show a symbol's pieces. [Slice 12i](#slice-12i-new-symbols-fall-into-the-cells-that-a-win-left) already moves the symbol of one cell on its own. The recorded grid takes its place in the model when the fall is over, so a skip and a jump land in it.
- **A symbol breaks into five to eight pieces of its own picture.** Which ones break comes from the accepted wins. The stage makes their shapes while the game loads and makes nothing new in a round. The list can give each symbol its `material`, with the words of [Slice 7](#slice-7-symbols-that-move-in-their-own-way), whichever of the two slices comes first. It decides the shape of the pieces and the fall. Without it a symbol breaks like `stone`.
- **Quiet until it is a win.** While the round's total so far is not above the bet, the winners are shown as plainly as Slice 5c shows a round that is no win: no glow, no sheet, no win sound, and the pieces have no sparks. So nothing is celebrated that is not won ([A win](#a-win)), and nothing hints at what follows. The amount changes with each step, at its normal size, without counting and without a sound.
- **The celebration comes once,** after the last symbols have landed and nothing more wins, before the round ends: figure, particles, logo and the large amount that counts up, by the size of the whole round. In a round without a fall all of it starts as today. The lights of the winners belong to the steps, and there they play no clip `win`, because they break before it could end.
- **A special win** is announced when its symbols stand. They break when its sign is there, after 600 ms, and the sign stays until the end of the round. The wait of today moves to the celebration. Tension belongs to the spin and never to a fall.
- **A press goes to the end of the round,** as today. Less movement asked for: no pieces and no fall. The winners fade out and the new symbols fade in.
- In a fall, each reel makes its stop sound once, softly, never two within 55 ms.
- **The step of a rising pay is a signal to the scene.** If the round records one, orchestrations and modules can read it at any moment, as they read the amount. It changes when the next grid is about to be scored, and goes back to its first value when the round ends. An object in the scene can show it, for example a wheel that turns on by one field. The field in the round is agreed with Emotiona before either side builds it, and nothing else that a round can record is accepted with it. A round without a step reads as today.

**Verify** Beside the trial's page: the lights, the breaking, the fall and the landing at the times above, for each material. In every round of the package the grid after each fall is the recorded one, no place is empty, no symbol is there twice, and none shows outside the opening. New symbols never swap their picture when they land. A press, a turn, a jump, a reload and lost graphics in each step end in the recorded grid with nothing left over. A round that ends at or below the bet passes the check of Slice 5c in every frame. One whose second win brings it above the bet is quiet before and lit after. In a round with a rising pay each step is read before its win is shown, the amounts are the recorded ones, and after the round, a press, a jump or a reload the step is the right one. The figure jumps once, after the last landing. With less movement and a strength of 0. Sample Six and Pocket Lines look as before. The round with the most falls keeps the [layer budget](mechanaria-full-screen-demo.md#speed), makes nothing new and passes the speed check. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of one, of two and of at least four wins in a row.

### Slice 11: Objects that travel, and a check for every turn

- **Status:** authorized on Dec 30, 2026
- **Merge:** on green
- **Depends on:** Slice 6
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/studio/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/client/**`

**Outcome** An object of the scene can travel to another object or to a cell of the reels, and arrives in both layouts, also when the screen turns on its way. A game's maker can check with one command that a turn never disturbs a round. **Changes for members** None.

Turning in the middle of a round is there since [Slice 5a of the format plan](shared-scene-format.md#slice-5a-turn-in-the-middle-of-a-round). But a `move` is a distance, the same in both layouts, and a target is somewhere else in each of them.

- **One more thing the stage can do, `moveTo`:** an element, a target and a time. The target is another element of the same scene, or a cell of its reels by column and row. The middle of the one comes to the middle of the other. Without a time it is there at once, so an object can be put into a cell first and travel from there.
- **It starts and ends softly,** and it can rise on its way: an optional height, in parts of the distance, bends the path like that of a thrown thing.
- **The stage keeps the target and not the distance.** After a turn the object goes on to the same target in the new layout, at the same part of its way, and one that has arrived stands at the target there. A later `move` or `moveTo` goes on from where the object is. Moving to 0, 0 brings it back to its rest.
- **It fits what is there:** a clip on the same object plays on while it travels. A press that skips, a jump and a reload put the object where the end of the way is. A target that a layout doesn't have, or that isn't in the scene, is refused by its name when the game is loaded and not in a round. The studio lists the new command like the others.
- **One check for each game,** `turn-check.ts` beside the speed check, for any game's folder and as a browser test for the games of this repository. It plays every recorded round of the game twice with the clock held, once without a turn and once with a turn about every half second, in 390 × 844 and 844 × 390 and in 768 × 1024 and 1280 × 720. Both times the steps, the values, the sounds and the requests are the same, the canvas is the same one, the console is empty, and the picture at rest is that of a game that opened in that layout.

**Verify** An object goes from a cell to another object in both layouts, straight and in a bow, and its middle is within 1 pixel of the target's. Turned at the start, in the middle, just before the end and after it, and twice within one frame. Its path has no jump except the one of the turn itself. A second way during the first, a skip, a jump, a reload and lost graphics on the way. An object that is hidden, one with a clip, and one that is only in one layout. An unknown target is refused by name. With less movement the object is at its target at once. The check fails for a game whose round, sounds or picture is changed by a turn: a test breaks each of the three once. Every existing game looks as before.

### Slice 12: A round in which reels open

- **Status:** authorized on Dec 31, 2026
- **Merge:** on green
- **Depends on:** Slice 9
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/round-store/**`, `libs/mechanaria/modules/round-picker/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/studio/**`, `libs/mechanaria/tools/**`, `libs/mechanaria/games/**`, `libs/emotiona/export/tests/**`, `apps/mechanaria/**`, `pnpm-lock.yaml`

**Outcome** Mechanaria plays a round in which a symbol opens its whole reel before the lines are counted, as Emotiona already records it ([reels that open](#reels-that-open)). **Changes for members** None.

- **`grid-transformed` with one more operation, `expand`.** Slice 9 brought the event, for falls. The round is of evaluator 8 and has its `dimensions`, and the package declares the same capability, `grid-transformations`.
- **Its rule is another one than that of a fall.** It comes after the reels have landed and before the first `win-rules-evaluated`, at most once in a round, and no win goes before it. It starts from the grid that landed. One symbol opens: every reel that has it in some cell is filled with it from top to bottom, and every other reel stays as it is. So several reels can open in the same event. Its `positions` are the cells whose symbol differs before and after, and not the whole reel. `drawSequences` and `held` are empty, and `collected` is 0. Exactly one `win-rules-evaluated` follows, also in a round that pays nothing. **Which symbol opens is read from the event itself:** it is the one that fills the changed reels. No setting names it for the check. Emotiona also records an opening when each reel with the symbol was full of it already. Then nothing changes and `positions` is empty, and the rule asks only that some symbol fills every reel that has it.
- **A round with an opening and a fall is refused by name,** because no game has both. So is every other operation, as in Slice 9.
- **On the screen the grid is exchanged at once** after the last reel has landed, and the lines are shown after it. The `reel-set` group keeps one answer to `grid-transformed` and does one thing or the other by its operation, because two answers in the same phase may not both set the grid. A game puts its own step before it in the phase `before`. Slice 12a gives the opening a picture and a movement. An opening is no win: it looks and sounds the same in every round, whatever follows.
- **A round with an opening celebrates like a round of one grid,** as soon as its lines are counted, and not only at its end. Slice 9 waits for the end in every round that has a `grid-transformed`. That becomes true only of falls: in the engine's walk, in the `win-presentation` group, in the command that makes a folder and in the check of [Slice 5c](#slice-5c-nothing-is-celebrated-that-is-not-won). **A loss that is made out of a win keeps its opening,** and loses only wins, awards and falls. So that check compares the two through the same opening.
- Everything that Slice 9 taught to read a round with several grids reads this one too: the server's checks, the page without a server, the studio's list of events and its jump to any of them.
- **The math package of this slice is a made-up one,** and can be made beside the rest by a second worker, as in Slice 9. A test in Emotiona's export library builds it: Sample Six's symbols and lines on evaluator 8. `top` is on the three middle reels only, stands for every other symbol, pays nothing of its own and opens its reel, without a repeat. There is no special win. The awards are fitted. The new game library `opening-six` holds the package, its facts, a `game.json` and recorded rounds: a loss without an opening, a loss with one, a win with one, with two and with three open reels, and one with an opening whose total is just the bet. The authored game opens in Emotiona's Studio without a change. **A real game's own package is made outside this repository,** by an export from Studio, and this slice waits for none.

**First values:** 96% paid back exactly. Between 25% and 35% of the rounds pay something. One round in 4 to 6 has an opening. At least 200 different rounds in at most 2 MB, and rounds with three open reels among them. If they do not go together, the pull request names what was reached.

**Verify** Two builds of the package have the same bytes. Both readers accept it, and the values above are computed from its weights. Every round of it passes the new rule. So does one whose reel was already full of the symbol, alone and beside one that opens. Refused by name: a reel that is filled only in part, one that opened without the symbol, one that has the symbol and stayed closed, two symbols that open, a changed cell on another reel, `positions` that list the whole reel, an opening after the count, two openings, one without a count after it, and an opening together with a fall. The packages and games from before, Slice 9's among them, open as before, and their files stay the same byte for byte. In the studio, a jump to each event of a round with three open reels shows the grid of that moment. A skip, a reload and a turn right before and right after the opening end in its last grid and its total. The page without a server plays it too. In a loss with an opening nothing is celebrated in any frame. A win above the bet after an opening is celebrated once, at the same moment as in a round of one grid, and the falling rounds of Slice 9 still wait for their end.

### Slice 12a: One tall picture over an open reel

- **Status:** authorized on Dec 31, 2026
- **Merge:** on green
- **Depends on:** Slice 9
- **Touches:** `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `apps/mechanaria/**`

**Outcome** A reel that opens shows one tall picture that climbs through all its rows, in place of the same symbol three times. **Changes for members** None.

- **The picture is an element of the game's scene** that the scene itself does not show, with its own picture in each layout if they differ. The symbols module gets one more reference, `tall`, to it. So the shared scene format does not change, and one game has one such picture. Without the reference an open reel shows its symbols as before.
- **The symbols module learns `open`,** with the grids before and after the opening and a time, 500 ms at first. It announces `opened` when the last one stands. Several reels open together, unless a wave opens them (below). One setting names the symbol that has the picture. **Every reel that the grid after it fills with that symbol gets it,** also one that landed full already. The module finds these reels itself. Only `open` brings the picture and never the grid that is shown, so a reel that landed full shows its symbols until the opening comes. A jump and a reload play `open` again without its movement, as the win boxes do, so they show the picture from the opening on and not before it. The `reel-set` group calls `open` for an `expand`, and sets the recorded grid when it is over. **What happens before it is up to the game:** its own step can come between the landing and the opening, for example a figure that taps and a ring that reaches the reel.
- **A wave can open the reels one after another.** The symbols module gets one more optional reference for it, `waveFrom`, the element of the scene that the wave starts from, and a setting for the time it needs to the farthest of the reels that open, 500 ms for the first such game. The game's own step then ends when the figure touches that element, and `open` begins. Each reel opens when the wave reaches the middle of the cell in which its symbol landed, the nearest of them if there are several. So a single reel opens at the end of that time, and with several the nearest opens first and the farthest at its end. The wave slows as it goes: after a part _p_ of its time it has gone _p_ to the power of 0.78 of its way. It can run on flat ground, seen at an angle: one number, 1 at first, says how many times shorter a way up or down looks than one to the side. An opening may begin a little before the wave is there, by one more setting, 0 at first, for a movement that starts with a sign of what comes. It never begins before `open` itself. The stage works out the moments when `open` begins, because it knows where the element and the cells are in each layout, and they stay the same through a turn of the screen. Without the reference all reels open at once. With less movement asked for there is no wave, and all of them fade in together at once. The lines wait for the last reel in every case. The wave itself is not drawn here: a clip of the scene can show it.
- **A second picture may lie beneath it,** the reference `tallUnder`, for what belongs to the ground: a ripple, a reflection, a shadow. It is another element of the scene, at the same place and of the same size, always under the tall picture and over the reel's ground. It fades in while the other climbs, and does not climb itself. A win never lights it and never lifts it. Either picture can be exchanged later without the other.
- **It climbs from below,** within the opening of its reel, and slows down at its end. The symbols that stood there fade out within 120 ms as its upper edge reaches each of them. The picture may be clear in places, so nothing of them may show through afterwards. It fits the width of the reel and the height of its rows, and keeps its proportions.
- **It is part of its reel.** What stands in front of the reels stands in front of it. With the next spin it leaves together with the reel's symbols, also when the reel pulls back first ([Slice 8](#slice-8-reels-with-weight)), and it needs no smeared copy. At rest it stays until then, also after a round that paid nothing.
- **A win goes through it.** Boxes run over it at the same cells as over symbols. With `wins.style` as `symbols` the whole picture stands out when one of its cells wins, and it is dimmed with the others when none does. A clip for its cells plays nothing and ends at once.
- **Up to as many as there are reels,** all made while the game loads and from one stored picture, in both layouts. A round makes nothing new.
- A press, a jump and a reload show it standing. Less movement asked for: it fades in within 120 ms and does not climb. A movement that was made for it comes with [Slice 12b](#slice-12b-an-open-reel-plays-a-made-movement).
- `opening-six` gets a tall picture and one beneath it, drawn by code. The slice can be built beside Slice 12 against a hand-written grid. **Slice 12 is merged first.** This one then rebases, connects the two and does the checks that need both.

**Verify** One, two and three reels that open, also the first and the last reel and one that landed full, in both layouts: at the start, in the middle, just before the end and at rest. No old symbol shows through at rest, none is there twice, and nothing shows outside the opening of the reel. The grid in the model is the recorded one after it, and until then the one that landed. A jump to the landing shows no tall picture, also on a reel that landed full, and one to the opening or later shows it. A press, a turn, a jump, a reload and lost graphics in each of these moments and in the next spin's start end in the right picture with nothing left over. All of this with and without the picture beneath, which a win never lights. The opening is the same picture by picture in a loss and in a win, until the lines are counted. A game step before the opening delays it, and a press skips both. With a wave, each reel opens within one frame of its worked-out moment, for one, two and three reels, in both layouts and through a turn, and the lines come after the last. The press, the jump and the reload also come between two openings. A win with boxes and one with `symbols` through one and through three open reels. A loss with an opening passes the check of Slice 5c. The next spin takes the picture along without a jump or an empty place. With less movement. All other games look as before. A round with three open reels keeps the [layer budget](mechanaria-full-screen-demo.md#what-a-picture-may-cost), makes nothing new and passes the [speed check](mechanaria-full-screen-demo.md#speed). On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of one open reel, of three, and of a loss with one.

### Slice 12b: An open reel plays a made movement

- **Status:** authorized on Dec 31, 2026
- **Merge:** on green
- **Depends on:** Slice 12a
- **Touches:** `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`

**Outcome** An open reel plays a movement that was made for it, for example in Animatica, in place of the plain climb. **Changes for members** None.

- **If the tall picture's element has a clip `opens`** in the scene's motion document, each open reel plays it on its own, from the moment that Slice 12a gives that reel. `opens-1`, `opens-2` and so on stand for a landing in that row, counted from the top, and `opens` for every other case, also when the symbol landed in several rows of the reel. The picture beneath plays its own clips of the same names, from the same moment. Without a clip, each of the two behaves as in Slice 12a.
- **The symbols of the reel go when its clip starts,** because a clip has no upper edge that reaches them. They stay as they are for 60 ms from its first picture and then fade evenly until 180 ms. **How they leave is a choice of the game,** because each clip fills its places at its own pace, and it does not know which symbols landed. The settings are: when they begin to leave, when the one in the lowest row is gone, how much later one is gone in each row above it, how far it sinks as it fades, in parts of a cell, and a waterline, the height in its cell below which it cannot be seen, with a soft edge. At first nothing sinks, there is no waterline, and all rows end together. If the first look shows that sinking behind a waterline costs too much, the plain fade is enough to begin with, and the pull request says so. A mask for the waterline is made while the game loads and is no larger than the open reel. A game sets them so that the clip fills a row before its old symbol has gone, and no place of the reel stands empty even for a moment. Only with a clip for one row, such as `opens-2`, the symbol that landed there goes at once, because the clip's first picture draws it. With less movement, all of them fade out while the picture fades in.
- **The clip is one movement and not a sequence.** The motion player binds the pictures of an element once, and only those of symbols once for each cell. So the stage plays these clips itself, reel by reel, with what the motion library already exports, and leaves both elements out of the scene's own player. The player and the format do not change.
- **The reel counts as open at the start of the clip's loop,** or at its end if it has none. The stage tells that moment with the other facts of a clip. Then the lines are counted. The loop goes on until the next spin, so that an open reel never stands stiff. A press, a jump and a reload show the picture at the start of the loop, and the loop goes on from there. Less movement asked for: it fades in as it stands there and does not move.
- **An open reel may keep moving at rest,** and only that is new. The speed check takes a round that ends with one as at rest, and still reports any other movement that does not end. While it moves it costs what a figure's idle clip costs.
- **The game's own step may let the opening begin before the step is over,** at a mark in a sequence of the figure. A wait takes the first mark that comes, from any sequence. So in that step only one sequence with a mark may play, and it has one mark. Mechanaria's instructions say so.
- `opening-six` gets a short clip, drawn by code. So that both ways stay in the tests, the browser test of the plain climb runs on a copy of its folder without the `opens` clips, in both layouts and with less movement.

**Verify** All that Slice 12a checks about the picture, once with a clip, with and without the picture beneath, and for a landing in each row and in several. With a clip for its row, the symbol that landed is never there twice and never missing in a frame. In every case no old symbol of a row shows after the time that the settings give it, both with the first values and with one row after another, sinking behind a waterline, and no place of the reel is empty in any picture before or after it. Three open reels play at once, and also one after another by a wave, and do not disturb one another. The opening is the same picture by picture in a loss and in a win, until the lines are counted. The figure's step with a mark starts the opening at that mark within one frame, and a press skips both. The loop has no jump where it starts again, ends with the next spin, and is there again after a jump, a reload and lost graphics. The speed check passes for a round that ends with an open reel, and fails for one in which something else goes on moving. With less movement nothing moves. A round with three open reels keeps the [layer budget](mechanaria-full-screen-demo.md#what-a-picture-may-cost) and makes nothing new. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The motion player keeps its size. If the real game's own movement is there by then, with its path and checksum in the brief, it plays outside the repository in both layouts, for each row in which its symbol lands. This slice does not wait for it, and `opening-six` alone is enough. The pull request has a clip of one open reel and of three.

### Slice 12c: A small return shows only its amount

- **Status:** authorized on Dec 31, 2026
- **Merge:** on green
- **Depends on:** Slice 12
- **Touches:** `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/modules/counter/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`

**Outcome** In a game without boxes, a round that pays its bet or less shows no box either. **Changes for members** None in the demo, which keeps its plain box.

- Today such a round shows the plain box in every style, also with `wins.style` `symbols`. The first game with reels that open wants no box at any time.
- **The list gets `wins.quiet`,** with two words. `box` is the default and stays as it is ([A win](#a-win)). With `amount` no cell is marked at all. The amount appears in one step and in its normal size as soon as the lines are counted, and the next spin is free at once.
- **Nothing else in such a round changes.** It has no light, sound, count or movement, and no setting can give it one.
- **`amount` is only for games without falls** (decided on Dec 31, 2026). A falling round marks its winners in each step, so that a player sees what leaves. So a game whose rounds have the operation `cascade` and that asks for `amount` is refused by name when its folder is made. [Reels that open](#reels-that-open) have the operation `expand` and are fine.
- The check of [Slice 5c](#slice-5c-nothing-is-celebrated-that-is-not-won) looks for the plain box today and fails without it. It goes by the game's choice: with `amount` it allows the amount and the balance, and no box in any frame.

**Verify** Rounds that pay half the bet, exactly the bet and a hundredth above it, with one and with five lines, in both styles and with both words. With `amount` a round up to the bet differs from a losing one only by the amount and the balance, from the landing until 2 s after it. A test puts a box into such a round, and the check fails. A win above the bet looks the same with both words. After a press, a turn, a jump and a reload. Every existing game looks as before.

### Slice 12d: A line of light runs through the winners

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 12c
- **Gates:** the owner has said yes to it. The builder can open the approved page of the first game with reels that open, and its checksum is the one in the brief
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/modules/counter/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/games/**`, `apps/mechanaria/**`

**Outcome** A game can show a win by a line of light that runs from symbol to symbol, without boxes and without a dark sheet. **Changes for members** None in the demo, which keeps its boxes.

- **`wins.style` gets one more word, `line`.** The light starts at the first symbol of a winning line, below its middle, and runs in a soft bow to the next one, to the last. Each symbol answers as the light reaches it, with a short ring of light beneath it. Nothing is dimmed, and the settings of [Slice 12e](#slice-12e-losing-symbols-are-dimmed-and-not-the-scene) are refused beside it. Until then the first game with reels that open uses `symbols`, and `wins.quiet` with `amount`.
- **One paid line after the other,** in the order of the record, within 1,600 ms for all of them together at first. The amount grows with each line, and ends exactly at the recorded one. So the counter takes a time for one step of its count, and the `win-presentation` group goes through the lines and calls the highlight and the counter for each. That is an exception to the one movement of the amount in [A win](#a-win), only for this style.
- **A round that pays its bet or less runs no line,** whatever `wins.quiet` says ([Slice 12c](#slice-12c-a-small-return-shows-only-its-amount)).
- The color, the width and the place below the symbol are settings of the game. The light is drawn with shapes that are made while the game loads. A press goes to the end. Less movement asked for: each line stands there steadily, without running.

**Verify** Beside the approved page, in both layouts: a win of one, of two and of five lines, with and without open reels. The line passes the middle of each cell of the recorded win at the same distance, and leaves out every other. The amount after each line is the sum so far. A round at or below the bet passes the check of Slice 5c in every frame. A press, a turn, a jump, a reload and lost graphics leave nothing behind. The other styles look as before. The layer budget and the speed check hold, and on the owner's phone no half second shows fewer than 60 pictures a second. The pull request has a clip of one and of five lines.

### Slice 12e: Losing symbols are dimmed, and not the scene

- **Status:** merged in #1005
- **Merge:** on green
- **Depends on:** Slice 12c, shared-scene-format/12a
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** In a game that asks for it, the winners of a round clearly grow while every other symbol is dimmed by itself. What is painted behind the reels stays as it is. **Changes for members** None in the demo, which keeps its boxes.

The dark sheet of the style `symbols` covered the whole opening of the reels, which looked like a dark box on a painting without a frame, and its winners grew by 2.5%, which nobody noticed.

- **`wins.dim` turns it on,** beside `wins.style` `symbols`:

| Field         | What it says                                                                  | Allowed    | Without it                                                  |
| ------------- | ----------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------- |
| `wins.dim`    | how much of its brightness a losing symbol loses                              | 0.2 to 0.7 | 0.45 ([Slice 12j](#slice-12j-wins-grow-and-dim-by-default)) |
| `wins.grow`   | how much larger a winner becomes                                              | 0 to 0.2   | 0.13 ([Slice 12j](#slice-12j-wins-grow-and-dim-by-default)) |
| `wins.easeMs` | the time in which both come, and in which they pass from one line to the next | 100 to 400 | 180                                                         |

- **Any of them beside another style is refused by name.** Until [Slice 12j](#slice-12j-wins-grow-and-dim-by-default), a game had to name `wins.dim` for this look, and the other two were refused without it. Since then it is the default, and a game's `game.json` can still ask for the dark sheet with `dim` 0. The tests of this slice use copies of the games. The first game with [reels that open](#reels-that-open) begins with 0.45, 0.15 and 180.
- **No sheet and no other shade.** Each losing symbol is darkened itself, with its own light, shadow and clip, and keeps its size. The sheen of a clip and the particles are not dimmed. While one line is shown, only its symbols are enlarged, and those of the other lines are dimmed as any losing symbol. An open reel that did not win is dimmed as a whole, and one that won keeps its size. The picture beneath it is never dimmed.
- **What gives way when the growth does not fit is the growth.** The stage measures the solid part of each picture once while the game loads. The solid parts of two winners, and of a winner and an open reel, stay 1% of the smaller side of a cell apart, and at least 1 scene pixel. A winner that code draws has no picture to measure and keeps its size.
- **At the edge of the window** a winner is drawn past the opening only in a scene without a mask picture for the reels, a frame and an overlay. In every other scene its solid part stays inside the opening.
- **A round that pays its bet or less is not touched,** and the check of Slice 5c fails on a dimmed or enlarged symbol in it. With less movement or a strength of 0 the losing symbols are dimmed and nothing grows or breathes.
- [Slice 7](#slice-7-symbols-that-move-in-their-own-way) later adds the move of each symbol to this growth.

**Verify** With `wins.dim`, pictures at each 20 ms of a win and of its leaving show no changed pixel in the opening of the reels outside every symbol, its shadow and its glow, at rest and in that picture, with the amount, the figure and the particles left out, in both layouts and with rows of another height. The opaque pixels of a losing symbol, also with a clip or a second look, have the named share of their brightness at rest within rounding, and its own light adds the same share of its light. One, two and five lines, and fifteen winners. Every pair of the sample's symbols as winners beside, above and at a corner of one another, and a column of three: the solid parts never overlap at any moment, also while lines change and come together, and a pair that fills its cells does not grow. A winner in each corner cell is whole in a copy of `opening-six` without frame, overlay and mask picture, and inside the opening in copies with each of the three. In all of them nothing of a turning reel shows outside the opening. The shared controls stay in front, and the pull request names each size of screen at which a larger winner reaches beneath one. One and three open reels that win, and that do not, with and without a clip and the picture beneath. A spin 100 ms and 350 ms after a win: no symbol changes its brightness or size by more than a fifth of its way between two frames of 16 ms, and the reels start as soon as before. Rounds that pay nothing, half the bet, exactly the bet and a hundredth above it, with both words of `wins.quiet`. In the first three no symbol is dimmed or enlarged in any frame, and a test that puts one in makes the check fail. With less movement and with a strength of 0 and 0.5. A press, a rotation, a jump, a reload and lost graphics in the coming, the holding and the leaving end with every symbol at its normal size and brightness, or in the held win where the round still holds it. The three fields without `dim`, beside `boxes` and outside their limits are refused by name. Every game in the repository gives the same folder and the same pictures as before. A round makes and uploads no texture, the [layer budget](mechanaria-full-screen-demo.md#what-a-picture-may-cost) holds without the sheet, and the [speed check](mechanaria-full-screen-demo.md#speed) passes with fifteen winners. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of a win in each layout, beside the same win with the sheet.

### Slice 12f: Symbols come and go softly at the edge of the reels

- **Status:** merged in #1008
- **Merge:** on green
- **Depends on:** Slice 12e, shared-scene-format/12a
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** In a game that asks for it, symbols fade softly in at the top of the reels and out at the bottom while a reel moves. At rest every symbol is whole. **Changes for members** None in the demo.

In a game without a frame, the rolling symbols were cut in a hard straight line in the middle of the painting.

- **One setting of the reel set,** `edgeFade`: how deep the soft zone may become, in parts of a row of the layout that is drawn. 0 to 0.5, default 0, which is as before.
- **Refused by name:** a value outside, a mask picture at the reels, a symbol without a picture, and reels that repeat their grid because their scene lists no symbols.
- **The zone is never deeper than the reel is away from its place.** Its depth is the smaller of `edgeFade` and the way, in rows, since the start or to the landing. A picture goes from whole to nothing along an eased curve, at both edges alike.
- **In the pull-back and from the landing on** the reel's own rows are whole, although they go a little past the edge, with their shadow and an open reel's tall picture. The reels module marks the frames of a landed reel, whichever way it swings.
- **A larger winner is not cut in one frame** when its reel starts. Its line starts where the picture ends at rest and reaches the opening's edge after a way of `edgeFade`, and the landing does the same backwards. In a game with `edgeFade` this replaces the sentence of Slice 12e by which it moves back inside the clip.
- **A scene with a shown frame or overlay** cuts everything at the opening, as before.
- **Without a mask, a filter or a surface of its own.** A sprite that reaches a zone is drawn by a mesh of one rectangle, and a clip's meshes take the same shader. All are made while the game loads, but a symbol's clip: the motion player makes its drawing at its first play, with or without the setting. With a soft edge, a symbol's clip uploads its geometry when it is first drawn moving.
- **Not covered:** symbols that fall (Slice 10).

**Verify** With a zone of 0 every game in the repository gives the same folder and the same pictures as before. With a zone, copies of Sample Six without a frame play the same rounds beside copies without it, in both layouts and with portrait rows of another height: at rest the pictures are equal, a running reel shows nothing outside the opening and differs only within the zones, and the pull-back and the bounce go past it. A press at the start, at the landing and during Anticipation, a rotation, a reload and lost graphics end with whole symbols. A symbol's clip that hangs over no edge at rest fades at the same heights as its still picture, and is whole in the pull-back. A symbol's shadow fades with it, and a dimmed symbol that travels keeps its brightness. One and three open reels that scroll away fade in both layouts, with a clip and the picture beneath. After lost graphics the clips' geometry is uploaded before the next round and not in it. A round makes no program and no more textures than without the setting. A symbol's clip adds only its geometry, at most one vertex array and three buffers for each of its meshes when it is first drawn moving, and nothing when it is drawn again. A dimmed win looks the same with and without it. The pull request has the speed check's numbers, with the processor named. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second.

### Slice 12g: Reels spin at one speed and stop hard

- **Status:** authorized on Jan 1, 2027
- **Merge:** on green
- **Depends on:** Slice 12f
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/**`, `apps/mechanaria/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** A reel spins at one constant speed, stops hard on its cell and gives a short knock. It no longer brakes into a stop. **Changes for members** The demo's reels move this way too.

This replaces the spin of [Slice 8](#slice-8-reels-with-weight). Today's spin is not kept as a second way.

- **The start:** all reels start together, lift by 0.065 of a cell in 160 ms and are at their speed of 14 cells a second within a fraction of a second, `speedUpMs` 120.
- **The stops come evenly.** The first reel stops after 13 cells, about 1.05 s, and each next one 4 cells later, about 0.29 s. The gap in cells is `stagger − startStagger` at that speed, rounded, so all gaps are equal and each lies within half a cell of `stagger`. A result that comes late moves all stops back together. A reel that Anticipation holds back runs further at the same speed.
- **The knock:** from the hard stop, a symbol goes a little below its place and comes back. Its shape is the setting `knock`, which is `spring`, `light` (the default), `hanging`, `heavy` or `ringing`, and its size `bounce`, 0.051 of a cell. The last 70 ms before rest ease it to nothing.
- **A result starts 170 ms after the last stop,** when every reel is at rest, which is `springMs`. A game may set a longer knock, and its results then start later. The shade of Anticipation is gone by then.
- **Blur is off** unless a game sets `blurSpeed`, and the stage then builds no blurred pictures. The blur is full only if `blurSpeed` is clearly below `speed`. A value near `speed` draws both pictures of a symbol all through the spin.
- **Anticipation** holds the next reel back when one lands, so that reel must then still be far enough from its stop that its result is not in view. A game whose `stagger`, `speed` and `startStagger` leave it fewer cells is refused by name.
- **Less movement asked for:** no lift, and 30% of the knock.
- **Not covered:** a trace under a symbol that landed; a game can add one at `reelLanded`.

With the former values (speed 28, first stop 1,200 ms, `stagger` 280, `startStagger` 80), the reels of a five-reel game land at these times, in ms:

| Reel   | 1     | 2     | 3     | 4     | 5     |
| ------ | ----- | ----- | ----- | ----- | ----- |
| Before | 1,200 | 1,480 | 1,760 | 2,040 | 2,320 |
| Now    | 1,191 | 1,486 | 1,780 | 2,074 | 2,369 |

**Verify** A walk of the spin in steps of 1 ms shows no way back, no braking before a stop and no jump. Each shape of knock has its peak where it says, is nothing at `springMs`, and has no jump or kink where the easing begins. In a started game, the first picture of a win and of a quiet return, with boxes and with symbols, and the reach for a reel that opens come 170 ms after the last stop, at most two pictures later. Money, results, Stop, Skip, the minimum round length, falls and the way open reels leave are as before. A game without blur builds no blurred picture. The pull request has a film of a losing and of a winning spin in both layouts. On [the owner's phone](mechanaria-full-screen-demo.md#on-the-owners-phone) no half second shows fewer than 60 pictures a second.

### Slice 12h: One faint copy above a rolling symbol, and a color for rolling symbols

- **Status:** authorized on Jan 1, 2027
- **Merge:** on green
- **Depends on:** Slice 12f, Slice 12g
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/groups/**`, `apps/mechanaria/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** While a reel rolls, each symbol stays sharp and solid, with one faint copy of itself just above it. A game whose bright symbols flicker as they roll can draw them a little darker in their own color until they land. **Changes for members** The demo's reels show the faint copy.

- **The copy** is the symbol's own picture, with its size, rotation and color, 0.187 of a row higher. It lies behind every symbol and in front of the shadows. Its opacity grows evenly to 0.32 in the first 200 ms of a spin and then stays. It is gone in the picture of the hard stop.
- **`trail`** sets its opacity, from 0 to 0.6, 0.32 by default, and 0 turns it off. A game that blurs has to set it to 0; `trail` and `blurSpeed` together are refused by name.
- **No copy** where a clip takes the picture's place, for a tall picture or a symbol that leaves through its waterline, for a winner that is still larger, or with less movement. It dims like its symbol, and no part of it is more visible than the same part of that symbol: nothing of it shows outside the opening, and at a soft edge it is gone above the lower edge as much sooner as it sits higher.
- **`rollTint`** is a color, `#rrggbb`, that a rolling reel's symbols, copies, clips and tall pictures are multiplied by. The default `#ffffff` changes nothing. It comes in with the first 200 ms and goes in the 170 ms after that reel's hard stop. A press, a skip and a snap end in full color at once. It stays with less movement.
- **Nothing new** is made or uploaded in a round: the copy uses the place that a blurred picture would have.
- **Not covered:** reels that repeat their grid, in a scene that lists no symbols, have neither.
- The soft edge's check of a game now reads the reels' `cells`, as the module does.

**Verify** Tests walk the opacity and the color through a spin, with a late answer, Anticipation and a press. In a browser, at 3.5 screen pixels for each point and in both layouts, no solid pixel of a rolling symbol changes, the copy shows only above a symbol, a landed symbol and the ground keep their color, the pictures at rest are the same with and without either, and a round makes no texture, buffer or program.

### Slice 12i: New symbols fall into the cells that a win left

- **Status:** authorized on Jan 1, 2027
- **Merge:** on green
- **Depends on:** Slice 12g, Slice 12h, Slice 12j
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/groups/**`, `apps/mechanaria/client/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** In a game whose symbols fall, the winners fade out, the symbols above them drop by gravity and new ones drop in from above, and each knocks as it lands. **Changes for members** None in the demo, whose math has no such rounds.

- **This slice is the fall alone.** Symbols that knock by what they are made of follow as a slice of their own, 12k, which also adds the word to the scene format.
- **The winners leave in 180 ms** while their look from the win eases back. They do not break into pieces; that stays in [Slice 10](#slice-10-winning-symbols-break-and-new-ones-fall).
- **Then the fall, by gravity.** It begins 65 ms after the cells are empty, a reel 26 ms after the one before it, and in a reel each symbol 46 ms after the one below it. A symbol never comes closer than 30 ms of falling to the one below it. It knocks with the game's `knock` and `bounce`.
- **A new symbol comes from above the opening** with the picture that it lands with, and nothing of it shows outside.
- **A reel sounds at its first landing or not at all,** with its own stop sound, softer than at a stop of the spin. A reel that lands within 55 ms after another that sounded stays silent, and no sound is played later than its landing.
- **The next win is looked at 170 ms after the last symbol landed.**
- **The stage moves the symbol of one cell on its own,** with its shadow. It has no faint copy while it moves, and a round makes no texture, buffer or program for it.
- **The recorded grid takes its place in the model when the fall is over,** so a press, a jump, a reload and lost graphics end in it. With less movement nothing moves: every cell that changes fades out with the winners and fades in with what it now holds.

**Verify** The fall plan against written numbers for one cell, a full column and all fifteen. In every recorded round of Falling Six and in every frame, the grid after each fall is the recorded one, no place is empty, no symbol is there twice, and none changes its picture as it lands. A press at any moment ends in the last grid with nothing left over. A round at or below the bet passes the check of Slice 5c. The pull request has no film; the films of a round with two wins go to the review.

### Slice 12j: Wins grow and dim by default

- **Status:** authorized on Jan 1, 2027
- **Merge:** on green
- **Depends on:** Slices 12e, 12f
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/games/**`, `apps/mechanaria/client/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** Every game shows a win well without setting anything: winners grow by 13% in 180 ms with a small overshoot and breathe, every other symbol keeps its size and goes 45% of the way to the scene's own dim color, and a return at or below the bet changes only the amount. **Changes for members** None in the demo, which keeps its boxes.

- **`symbols` is the default style,** with `dim` 0.45, `grow` 0.13 and `easeMs` 180. A new setting `dimColor` is black unless a game names its own. `dim` 0 still gives the dark sheet.
- **A winner also gets its own picture once more, added as light,** 0.22 of it. A symbol that a clip draws, or that code draws, gets none. The light travels and fades with its reel.
- **All winners together first, then each line.** One win is shown for 1,250 ms with its coming and leaving. Several stand together for 900 ms, or as long as the amount counts, and then each line has 600 ms, or 3,000 ms divided by their number if that is shorter. A press ends all of it at once. The same order holds with the style `boxes`.
- **`time` is now the time of each line and `maxTime` that of all lines.** `togetherMs` and `oneMs` are new. A game that sets `maxTime` keeps its number, and its lines share that.
- **A return at or below the bet shows only the amount,** by the new default `auto` of `quiet`. In a round whose symbols fall, `auto` shows the plain box, because a player has to see what leaves. Pocket Lines names `box` and `boxes` itself.
- **The amount of such a return is shown with its result,** 170 ms after the last reel stops, and is cleared when the next spin starts. Until then it can be read for as long as the player likes.

**Verify** Size, darkness and light follow the named numbers in steps of 10 ms for one, three and ten lines, and go back from where they are within 180 ms whenever they are taken away. No two winners overlap in any frame with fifteen winners, a corner cell, both layouts, portrait rows of another height and one and three open reels. Returns of zero, half the bet, exactly the bet and a hundredth above it. In a started game, the amount of a quiet return appears 170 ms after the last reel stops, at most two pictures later, and stays until the next spin starts. A press, a spin 100 ms and 350 ms after a win, a rotation, a reload and lost graphics in the coming, the holding and the leaving. A round makes and uploads no texture, and the draws with fifteen winners are named before and after.

### Slice 13: The shared interface over a game

- **Status:** merged in #996
- **Merge:** on green
- **Depends on:** Slice 5c
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/counter/**`, `libs/mechanaria/groups/**`, `docs/plans/mechanaria-play-a-game.md`

A game whose `page.json` says `"controls": true` is played with one shared interface over its scene: balance, bet, win, Spin that stops the reels, Auto, sound with its volumes, full screen on touch screens, and a menu with the rules. The game then has no buttons or displays of its own. A page without the line is unchanged and loads nothing of the interface.

Rules:

- The interface reads the model and the counter, and asks for a spin or a bet as a game's own buttons would. It computes no money, and shows nothing of a result before the counter does.
- "Win" or "Returned" changes only with the amount shown. A return up to the bet is "Returned" and stays quiet.
- One press does one thing, decided when it begins, and the rest of it is swallowed, its repeats, release and click among them.
- Auto exists only where the session allows `autoplay`. Each of its rounds is an ordinary spin. It checks the balance and the loss limit right before each bet, and ends at a press that stops it, a hidden page, a lost connection, lost graphics or a refused round.
- The scene makes room for the interface: every reel and open tall picture stays clear of each control at every size. The interface never moves for a scene.
- A game that asks for the interface and has its own buttons or displays, has no counter, or uses a currency without two decimals, is refused by name.
- The celebration check reads the amount and the word on the page when the scene shows no amount, and fails when neither shows one.

### Slice 13a: Sounds with several files

- **Status:** authorized on Jan 1, 2027
- **Merge:** on green
- **Depends on:** Slice 12g
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/counter/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/groups/reel-set/**`, `libs/mechanaria/games/**`, `libs/mechanaria/tools/**`, `libs/mechanaria/studio/preview/**`, `docs/plans/mechanaria-play-a-game.md`

A sound of the bank can have several files and stays one sound with one name for the rest of the engine. One is taken by chance, never the one just played, with small differences in pitch and level. A variant can have one file for each reel, and a reel's stop names its reel. A game may set a limiter, and the counter may name a sound for a win and one for a big win. A game with none of this sounds as before. A sound of its own for the Spin button follows with the shared interface.

New games and the sample games play no sound while the reels roll. The reels' template brings no sound for `spinLoop`, which is optional and which a game may still set. A game that has one plays it as before. The [sound of the place](mechanaria-full-screen-demo.md#slice-3d-the-sound-of-the-place) needs no second way for sounds with several versions.

Rules:

- The chance belongs to the sound alone. It touches no round, no picture and no film.
- A win's sound plays once at most in a round, with the first amount that is celebrated, also when the round is skipped, and ends when the next round is asked for. A jump to before the win, or another round that is resumed, lets it be heard again. A round that pays its bet or less starts none, and the amount of the round before starts none. The counter plays it, and no orchestration, because a skip runs none.
- A skip plays no reel stop and ends those that play, so stops never pile up. The win's sound is the only one that a skip brings.
- The first press of a page is heard too, whichever of the page's listeners hears it first.
- The celebration check refuses a win's sound in every loss and every return up to the bet, also when both play it.
- The limiter is the browser's compressor, last before the speakers. Below its threshold it scales every quiet sound by the same constant factor and compresses nothing. In a fresh audio context the first sound comes out a little softer than the ones after it, which is left so.
- A sound with fewer files for a variant than the reels it names is refused by name.
- Real Safari is untested.

### Slice 13b: A Spin button that stops the reels

- **Status:** merged in #1013
- **Merge:** on green
- **Depends on:** Slice 13, Slice 12g, Slice 12h
- **Touches:** `apps/mechanaria/client/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/studio/**`, `apps/mechanaria/studio/**`, `docs/plans/mechanaria-play-a-game.md`

The shared interface has its approved look. Spin answers a press with a short half-turn. Once the round's answer is there it is Stop, and Stop lets the reels land at once. A win stands in the middle, above the controls.

Rules:

- A stop only shortens the way of the reels that still roll. They keep their speed, land together and stop hard. The symbols, amounts, balance, events and the round's record are as without it.
- The session's rule `quickStop` allows it. Without the rule, Spin is dimmed and disabled until the next bet.
- A round has one stop at most, by a new press after the half-turn. A press that began to pay never stops, and one that began to stop never pays.
- A stop starts no round, skips no win and ends no Auto. While Auto runs, the button ends Auto and stops no reels.
- `page.json` may name `spinSound`, a sound of the game's bank. It plays once for each spin that the shared interface asks for, each round of Auto among them, and never for a stop or a skip.
- Spin is disabled while a win is shown. A tap on the scene skips it. While the reels roll, a tap does nothing.
- From one bet to the next are 2.5 seconds at least, held by the engine, and 2.8 seconds in Auto. A longer `minimumSpinMs` of the session holds instead.
- The bet leaves the balance that is shown with the press, and comes back if the round is refused.
- After a round without a win nothing is shown for it, and its place stays free.
- Spin stays bright from its half-turn until it is Stop, while the answer is there and the reels come up to speed.
- Reels that a stop brings in within 55 ms of each other sound as one.
- For the later regulatory pass: what stands in Auto's place in a game that does not allow Auto. Until then the place stays empty.

### Slice 13e: The reels start with the press

- **Status:** authorized on Jan 2, 2027
- **Merge:** on green
- **Depends on:** Slice 13b
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/reels/**`, `docs/plans/mechanaria-play-a-game.md`

**Outcome** A press on Spin that the page accepts starts the reels in the same picture, whatever the connection does. When the answer comes, they land on it. When the spin is refused, they come to rest on the grid that was there, and nothing is lost. **Changes for members** On a slow connection the demo no longer stands still after a press.

- **The engine answers `spin-started` at the press.** That event is the second of every round and carries nothing, so its answers run before the round is there. Those to `round-started` may read the round, so they run when it comes, and the walk then takes the running spin on without starting it again.
- **The last win leaves at the press too:** its amount, its highlight and what opened on the reels. Nothing waits for that.
- **A late answer costs only what it must.** The shortest spin time and the pause between bets count from the press. Reels that already rolled long enough land as soon as they can, with their usual distances, knock and Anticipation.
- **Refused, or the connection lost:** the reels land on the grid that was shown, without Anticipation, and no result, amount or celebration follows. A refused spin gives the balance back at once. While the connection is lost the round stays awaited, and one that comes after all plays from its start.
- **Only a press does this.** A reload, a jump, the studio and a recorded round are as before.

**Verify** Tests walk answers after 0, 1, 200, 1,500 and 5,000 ms, refusals after each of these and a lost and found connection. With an answer at once, every picture and sound is as before. A browser shows that the first picture after the press moves, in both layouts, and measures press to answer to landing. The check of [Slice 5c](#slice-5c-nothing-is-celebrated-that-is-not-won) plays a late answer and a refused spin after a big win.

### Slice 13c: The sample games use the shared interface

- **Status:** proposed
- **Depends on:** Slice 13b

## Later

None of these is authorized here.

- **Displays and buttons in the game's own style.** The list then names their pictures too. Scenaria would paint them.
- **Free rounds and other features.** Emotiona has them. After Slice 9, Mechanaria still needs the events of a feature, a second mode, and screens for its start and end. The owner decides when falling symbols go on.
- **A win marker in the shape of the reels.**
- **Figures in parts,** which wave and look, from [Animatica](animatica-foundation.md). The list then names a motion document, and its clips take the place of those with the same name.
- **One symbol's light that breathes between two spins,** one at a time.
- **A win that the figure causes,** as one more word of `wins.style`. The line of light through the winners is [Slice 12d](#slice-12d-a-line-of-light-runs-through-the-winners).
- **Sounds for the three sizes of a win,** for a landing and for the tension. Until then the ones of today play.
- **A big win that throws the scene's own things into the air,** such as leaves or flowers.
- **Scenaria makes such a game itself.** Its [whole-game plan](scenaria-whole-game.md) ends there, with its own export in place of the command here. This plan is the short way for pictures that exist already.
- **The studio opens any folder,** and the shared game file with id, title and math for all products.
- **A picture of twice the size.** The trial's pictures are 1152 × 672 and look soft on a large screen.

## Risks

- **A whole picture that is squashed can look like rubber.** So the squash is small, and the strength is one number. If the owner does not like it, a figure in parts is the next try and not a stronger squash.
- **The trial goes on while this is built.** A new number there changes one file here. A new idea is a new slice.
- **The trial's pieces are not all whole.** Only six of its ten games have side pieces that can move. The first game is picked for that.
- **The list grows with every new wish.** It has only what the scene format can hold. Anything else is refused.
- **Two ways to make a game's folder** can drift apart, this command and Scenaria's export. Both write the same shared format, and the page checks both in the same way.
