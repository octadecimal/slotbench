# Mechanaria: a full screen demo on the engine

**Status:** active
**Area:** Mechanaria
**Follows:** [Mechanaria: play a finished game for real](mechanaria-play-a-game.md)
**Affects:** Animatica, Shared

Proposed on Dec 29, 2026. No slice deploys a site, puts a demo online, changes a server or costs money.

[Planning index](../plans.md) · [Decisions](#decisions) · [What the demo does](#what-the-demo-does) · [Design](#design) · [Order](#order) · [Slices](#slices) · [What stays out](#what-stays-out) · [Risks](#risks)

**Goal** One of the full screen demos, the one with a stone figure, runs on Mechanaria by Jan 12, 2027. It works in portrait and in landscape, looks and moves at least as well as the page made by hand, and never shows fewer than 60 pictures a second on the measured machine.

## Why

The full screen demos are pages of their own, drawn by hand-made code. Their loading screen can say "Powered by Mechanaria". That has to be true. So one of them moves to the engine, and the others drop the line until they have moved too.

The move also gives the engine what every game needs around it: a loading screen, a sharp picture that fits any screen, full screen, a small text about the game, and a rule for its speed.

## Decisions

1. "If any of our demos are running at less than 60fps then that's a red flag", and "we don't want to build battery drainers" (the owner, Dec 29, 2026).
2. "Let's allow our demos to go up to max frame rate. Later in the engine we can configure that" (the owner, Dec 29, 2026). So the screen's own speed is the default, and a game can set a limit.

## Decided for the owner, can be changed

- **The demo becomes a real game,** not a film on the engine's stage. Emotiona's six-symbol math decides each spin, the reels carry separate symbols, and what shows is what the math recorded.
- **One set of symbols for both layouts.** Today the two layouts of the demo show different boards and different symbols, painted into the background. A game has one set. So at least one of the layouts gets other symbols than it has now. A person picks them.
- **A page that needs no server.** The demos are plain files on a web address. So the page can bring its rounds along and draw them itself, with play money.
- **The drawings change only in a big win.** Smaller wins move the resting drawing. The owner liked whole drawings best for big moments, and small live movement for the rest.
- **On Jan 9, 2027 the plan is checked.** If Slice 3 is not merged by then, or Slice 4 has no pictures, the demo keeps its page made by hand and loses the line.

## What the demo does

| What the page does | Where the engine gets it |
| --- | --- |
| Five reels that stop one after another, and the last one much later before a big win | [Slice 8 of the play plan](mechanaria-play-a-game.md#slice-8-reels-with-weight) |
| Boxes with a glow, and an amount that counts up | Slices 5 and 5a there |
| Nothing is celebrated that is not won | Slice 5c there |
| The figure is one of four whole drawings, or the resting one with its eyes closed. Nothing of it bends. It is only tilted, squashed and stretched at its feet, over a soft shadow that stays on the ground | The motion format can already do it, with one joint at the feet and [another picture of a part](animatica-foundation.md#slice-11c-show-another-picture-of-a-part). The rule that writes such a clip is missing: Slice 3 |
| Light inside the stone, a second picture that is added on top and pulses | Missing: Slice 3 |
| It breathes, sways and blinks on a clock of its own that no round starts again | The idle clip goes on under a win, but starts at zero after a skip: Slice 3 |
| Dust along the ground at each change of drawing, and coins on a big win | The motion format has the particles, but they start only in the middle of their place. [Slice 6 of the play plan](mechanaria-play-a-game.md#slice-6-a-figure-that-jumps-and-particles) adds its edges. The rule is missing: Slice 3 |
| The whole picture shakes at the blow | Missing: Slice 3 |
| Loading screen, blurred borders, full screen, small text, one-line credit | Missing: Slice 2 |
| A picture as sharp as the screen, less sharp when the device is too slow | The engine always draws at the screen's full density: Slice 1 |
| One link for both layouts, which turns with the phone | Done |

## Design

### Speed

- **As fast as the screen, unless the game sets a limit.** The limit is one number, `maxFrameRate`, from 30 to 240. It holds for the whole page: with it, the clock's frame listeners and the drawing run at most that often.
- **Movement goes by time,** never by the number of pictures. At 60, 120 and 144 a second everything is in the same place at the same time.
- **Nothing is drawn that nobody sees.** A game in which nothing moves asks for no picture, as today. A hidden page draws nothing at all. Today a waiting timer can still make it draw. When the page is seen again, it draws once.
- **Sharpness gives way first.** The stage draws at the screen's density, but at most 2.5 points for each pixel of the scene, because the pictures have no more to show. If a device stays under 54 pictures a second for one second, the stage draws less sharp: 2, 1.5, 1.25, then 1. If a step does not help, as on a phone that saves power, it goes back and stays there. A turn or a new size starts the watching again. These are the numbers of the page made by hand. A game with a limit under 60 is measured against nine tenths of its limit.
- **The speed check is a command, and not part of CI.** CI has no graphics card, so its number would say nothing about a phone. The command needs a browser that draws with one, and refuses to judge otherwise.

| Speed check | |
| --- | --- |
| Processor | slowed four times |
| Screens | 892 × 412 and 412 × 892 at density 3.5, 1920 × 1080 at density 1, each in a browser that shows 60 pictures a second, whatever the machine's own screen does |
| What runs | 5 s at rest, a spin with tension, a big win, a special win, and a next spin right after it |
| Counts | what the stage really draws, in every stretch of one second in which something moves, wherever it begins. At rest without an idle clip, the right number is 0 |
| Fails | when such a second misses more than one of its 60 pictures, when the work for more than 1 of 100 pictures takes longer than 16.6 ms, or when the stage had to draw less sharp |
| Says | the slowest second and what ran in it, the time the processor needs for a picture, and the sharpness |

- **One missed picture a second is allowed,** because measuring alone can cost one. The time that a picture needs also shows whether a screen of 120 would be filled: that takes 8.3 ms.
- **A moment that a game does not have is named as left out,** such as tension before Slice 8 of the play plan, or a special win in Pocket Lines.
- **It takes a game's folder or an address.** So the pages made by hand can be measured in the same way, as long as they name their moments.
- **The rule is for every game and demo,** and stands in Mechanaria's instructions. A pull request that adds something that moves shows the result.

### The page around a game

- **A game's folder can hold one more file, `page.json`.** Without it a page looks as today. It has what belongs to the page and not to the game: the limit of the frame rate, the loading screen, the text of the small window, the credit, the full screen button, and buttons that show a recorded round. It has a schema and is checked at the start like the other files. It is not part of the game's fingerprint, because it changes no round.
- **The parts look as in the demos.** The two shared files of the demos are the visual specification: their sizes, colors, icons, texts and times are taken over. They are rewritten in TypeScript in the client, and the old files are not copied in.
- **The loading screen** follows the real progress and closes when the first picture is drawn. It is calm: one slow movement and a fade, no turning, blur or zoom. If loading fails, it says so and offers another try. The line "Powered by Mechanaria" is always true here.
- **The picture fits the window as large as it can,** whole or down to its safe area, as the scene says. What is left at the sides shows the scene's own background, blurred and darker. It is drawn once for each size, layout and look, and costs nothing while playing.
- **Full screen, the text and the credit** are ordinary elements of the page over the canvas, inside the phone's safe area. They cover no reel, button or readout. The words and the address of the credit are fixed in the code, as in the demos. Where the browser has no full screen, as on an iPhone, that button is missing.

### A page that needs no server

- **The build can write a page that stands alone.** It takes every round of the game's package with its weight, and the bets, the start balance, the currency and the shortest spin of the game's file. All of it goes through the same checks as at the server's start, also the one that no bet leaves a part of a cent. A build for a server never holds the rounds, and a page that stands alone has no workbench.
- **The page then answers its own requests** in the words that the server uses, so the engine does not know the difference. It draws a round by weight with the browser's secure random numbers and whole numbers only, in the way of the server's own drawing, so that no round is favored. The reader of Emotiona's packages stays out of the browser. The balance is play money and lives in the tab.
- **A button can show a recorded round by name,** such as "Big win". It says which of the game's recorded rounds comes next and then presses spin, so it works only when a spin does. It is an ordinary round with a chosen result, and the small text says so. It stands beside or under the picture where there is room, and otherwise in a corner of it. It covers no reel, button or readout. It exists only in a page that stands alone.
- **Its pictures are written as WebP,** because the command's PNG files would be several megabytes.
- **No page that stands alone takes a wallet or real money.** Its rounds can be read by anybody.

### A heavy figure

- **All drawings of the figure share one canvas,** with the feet at the same point. The command makes it. They become one part with other pictures, so there is never a moment with two figures or none. All movement is that of one joint at the feet, and never of the whole piece. So the shadow stays on the ground. The command draws it: a soft flat ellipse as wide as the figure is high.
- **Light is new in the motion format.** A part, and each of its other pictures, can name a light: a picture of the same size and place that is added to what is below it. A picture that names none shows the part's own light. The rig gives each light its brightness at rest, from 0 to 1, and a movement can say how it changes over time. A strength of 0 leaves it at rest. Brightness is blended between two clips like a pose, so it never jumps. A document without a light draws exactly as before.
- **The rule `heavy`** writes the clips from the pictures. A list picks it for its figure in place of the jump of [the play plan's Slice 6](mechanaria-play-a-game.md#slice-6-a-figure-that-jumps-and-particles). Its first values are those of the page made by hand:

| Clip | What happens |
| --- | --- |
| At rest | breathes by 0.8% of its height and half as much in width, tilts by 0.01 radians, blinks for 130 ms about every 4.8 s. The light swings between 0.06 and 0.5. In a blink it goes down to 15% of that, because the eyes are part of it. All of it repeats after 24 s without a seam |
| Tension on the reels | trembles, up to 1.2% of its height, growing over 1.5 s |
| Small win | the resting drawing, with a flare of light |
| Medium win | the resting drawing goes down by 5% and back with weight, with a flare, some dust and a small shake |
| Big win | gathers with raised arms for 850 ms, almost still; then the blow in one frame, with a flash, the shake and dust; it holds for 1,000 ms; then it cheers until the round ends, with less than half of the blow's squash, a flash, dust and a fifth of its shake |
| Way back | only after a big win: sinks by 8% in 130 ms, then the resting drawing with a short spring, under dust |

- **Dust and coins are small pictures that the command draws:** a flat soft ellipse in each of the dust's colors, which starts at the figure's feet and spreads along the ground, and a turning coin, which is thrown up from the lower edge of the board.

- **The first picture of a blow is the loudest.** Drawing, squash, flash, dust and shake start in the same frame.
- **The shake** moves the whole scene by up to 13 of the scene's pixels, down and back, and is over within 500 ms. It is a trigger of the stage. What it uncovers at the edge shows the blurred border behind, as in the page made by hand. The buttons can be pressed as always.
- **One clock for the idle clip.** It counts from the moment when the scene first came on. So after a win, a skip, a jump or a turn the figure breathes on from where it would be.
- **Less movement asked for, or a strength of 0:** no tremble, squash, dust, coins or shake. The light stays at its rest, and a big win still shows its drawings, in the way that Slice 6 of the play plan brings.
- **A round that pays its bet or less** changes nothing about the figure ([Slice 5c](mechanaria-play-a-game.md#slice-5c-nothing-is-celebrated-that-is-not-won)).

## Order

- **Needed from the play plan:** Slices 5, 5a, 5c, 5b, 6 and 8, in the order that it has. Its Slice 7, the moving symbols, is not needed, and the demo gets it when it is there.
- **Slice 1 can start at once,** beside them. It is best early, because the others then measure with it. It and the play plan's slices both change the stage, so the later one rebases.
- **Slice 2 after Slice 1.** Both change the client's start. It needs nothing of the wins.
- **Slice 3 after Slice 6 of the play plan,** because it adds a second rule beside the jump.
- **Slice 4 last.** Its pictures can be made from now on, and need no code.
- **At most two of the slices of all plans are built at once,** as everywhere.

| By | Merged |
| --- | --- |
| Jan 2 | play plan 5a, 5c and 5b; Slice 1 |
| Jan 5 | play plan 6 and 8; Slice 2; the pictures are picked |
| Jan 7 | Slice 3 |
| Jan 9 | Slice 4 can be looked at. The check of this plan |
| Jan 12 | the owner has looked at it, and what they found is mended |

On Dec 28, twelve slices of Mechanaria were merged. So the code fits into this time with room to spare. The pictures are less certain.

**If it gets tight,** these are left out first, in this order: the coins, the tremble during tension, the medium win's own movement. None of them may be replaced by something that is not true.

## Slices

### Slice 1: As fast as the screen, and never under 60

- **Status:** proposed
- **Merge:** on green
- **Gates:** the builder can open the demos' shared file for the screen, whose numbers this slice takes over, and its checksum is the one in the brief
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`, `docs/plans/mechanaria-full-screen-demo.md`

**Outcome** A game runs at the screen's speed or under a limit, and a command says whether it is fast enough. **Changes for members** The demo is less sharp on a phone that is too slow, instead of jerky.

- [Speed](#speed) says what to build: `page.json` with only `maxFrameRate`, the limit in the clock, the steps of sharpness in the stage, and the command.
- **First, today's games are measured,** Pocket Lines and Sample Six, before anything is changed. The numbers go into the pull request.
- **What fails is mended here if it is small.** If the cause is larger, the pull request names it with what it costs, and the coordinator decides where it goes. The check itself is not made easier.
- `?fps` in the address shows the pictures a second, the slowest half second and the sharpness, so that the owner can look at it on a phone. It loads nothing without it.

**Verify** With a clock held by the test, steps of 60, 120 and 144 a second show the same picture at the same time, in a spin and in a big win. With a limit of 60 on a screen of 144, every second has 59 or 60 pictures, and no two are more than three of the screen's steps apart. A limit under 30, over 240 or that is no number is refused by name. A hidden page, also one in which a timer ends, and a game in which nothing moves draw no picture in 5 s. After coming back, no clip jumps by the time away in a way it does not today. Slow pictures lower the sharpness step by step. When a step brings nothing, it goes back once and stays. A turn starts again. The picture at density 1 is the same as before this slice. The check passes for both games, fails for a game that wastes 20 ms on each picture, and for one whose stage draws every second picture while the page itself runs freely, and names the moment, and refuses to judge a browser that draws with the processor.

### Slice 2: A game as a page of its own

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 1
- **Gates:** the builder can open the two shared files of the demos, for the loading screen and for the screen around a demo, and their checksums are those in the brief
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/round-picker/**`, `libs/mechanaria/games/sample-six/**`, `libs/mechanaria/tools/**`, `libs/mechanaria/AGENTS.md`, `pnpm-lock.yaml`

**Outcome** Every game can switch on the page around it, and can be built as plain files that need no server. **Changes for members** None in the demo. Sample Six shows all of it.

- [The page around a game](#the-page-around-a-game) and [A page that needs no server](#a-page-that-needs-no-server) say what to build. The two are separate commits.
- A part that `page.json` does not name is not there and is not loaded. Its code is loaded apart from the game's, so a game without it does not grow. The size file shows what each part adds.
- All texts of the page come from `page.json` or are fixed ones in English. They are shown as plain text and never as markup.
- The page that stands alone can ask search engines to leave it out, with a setting that is on by default.

**Verify** Beside the demo's own page, at the same sizes: the loading screen at its start, in its middle and at its end, a failed load, the borders, the three corner elements and the open window, at 360 × 640, 390 × 844, 892 × 412, 1280 × 720 and 1920 × 1080. Every difference is named. No corner element and no button for a recorded round covers a reel, a button or a readout, also not in the safe area of a phone with a notch. The keyboard reaches each of them, Escape closes the window, and the focus goes back. Full screen on and off, and a turn in each of them. A second look changes the borders. The loading screen never closes before the first picture, also when a picture comes late, and stays with its words when one is missing. The alone page plays fifty rounds with the network switched off after its loading. Over 100,000 draws from a seeded source the share of each round fits its weight, and the return comes out within its expected spread. A reload keeps the balance and the last grid. A shown round pays what its record says, and its button does nothing while a round runs. A build for a server holds no rounds. The build refuses a package that the server's reader refuses. A game without `page.json` has the same picture and the same first files as before.

### Slice 3: A heavy figure with light inside

- **Status:** proposed
- **Merge:** on green
- **Depends on:** Slice 1, mechanaria-play-a-game/6, mechanaria-play-a-game/8
- **Gates:** the builder can open the demo's own page with its pictures, and its checksums are those in the brief
- **Touches:** `libs/shared/motion/**`, `libs/animatica/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`

**Outcome** A figure made of a few whole drawings has weight, and a light that lives in it. **Changes for members** None in the demo, which has no figure.

- [A heavy figure](#a-heavy-figure) says what to build: the light in the motion format and its player, the shake, the one clock of the idle clip, and the rule `heavy` in the command.
- **The list's form gets one optional field for the figure:** the piece that it stands for, its drawings for gathering, the blow and the cheer, the one with closed eyes, a light for each, the colors of the dust, and whether coins fly. A list has this field or the pose for a win, not both. `winPose` stays as it is.
- **Animatica keeps a light that it does not show in its editor.** Opening and saving such a document loses neither the light nor its picture.
- **An idle clip keeps its clock over a skip and a jump.** Today it starts again, and Mechanaria's instructions say so. This slice changes both, for every game.
- **The motion player may grow by 600 bytes, compressed,** for the light, and its limit rises by what it really needs. The pull request gives the number.
- The reels say when tension begins and ends, if Slice 8 of the play plan does not do so already.
- **Sample Six keeps its jump.** A second small list with a block figure, drawn by code, shows the rule and stands in the tests.

**Verify** Beside the demo's own page, with the private pictures outside the repository: the figure at rest at eight moments, in the tremble, at 0, 16, 50, 100, 200 and 400 ms after the blow, in the cheer and on the way back. Place and size within 2 pixels of the scene, and brightness within 5%. Every other difference is named. One difference is known: there the shadow gets up to 10% wider in a big win. At rest, in the tremble, where the idle clip repeats and wherever one clip passes into another, no edge of the figure moves by more than 3 pixels between two frames of 16 ms, and no light changes by more than 10%. That holds also for a spin that follows at once. Only the changes of drawing, the 500 ms after them and the 130 ms before the way back are faster, and they are compared with the demo's own page. Exactly one drawing shows in every frame. The feet stay on their point within 1 pixel. After a skip, a jump and a turn the idle clip is where its clock says. A small and a medium win never show the way back of a big one. The shake leaves the scene exactly in its place, also when it is skipped, and does not come with less movement. A light on a packed part, on another picture of a part, on a picture without a light of its own, with a strength of 0 and over a blend. A quiet round passes the check of Slice 5c. The test that takes the graphics away has the blow as one more moment. The motion document of every existing game gives the same pictures as before. The speed check passes with the private pictures. The same list gives the same folder, byte for byte.

### Slice 4: The stone figure plays on Mechanaria

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 2, Slice 3, mechanaria-play-a-game/5a, mechanaria-play-a-game/5b, mechanaria-play-a-game/5c
- **Gates:** the demo's pictures are ready with their list and checksums, as [below](#the-pictures-of-slice-4); a person has picked the symbols; someone who did not cut the frames has marked their inner edges
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/games/sample-six/**`, `docs/plans/mechanaria-full-screen-demo.md`

**Outcome** The owner plays the demo on the engine, on a phone in both directions and on a computer. **Changes for members** None in the repository but mended faults, and what this plan learned.

- The command makes the game's folder and the page that stands alone, both outside the repository.
- **The buttons and readouts keep off the figure.** The list gets an optional place for the spin button and for the readouts in each layout, and a color for them, so that they fit the scene. The spin button has at least its present size.
- What looks wrong is mended here if it is small, first with the small list of Slice 3, so that a test holds it.
- **The pull request shows only pictures drawn by code.** Captures and clips of the demo go to the owner outside the repository.
- **Putting it online is no part of this.** That needs the owner's word for this page.

**Verify** The page made by hand and this one side by side, in both layouts: at rest, in a spin, in tension, in each part of a big win, on the way back and in a losing round, as pictures and as one clip each. The coordinator names every difference before the owner looks. The owner says whether it looks and moves at least as well. If they say no, the demo stays as it is and loses the line. Two hundred rounds without an error, a picture missing or a loss that is celebrated. The speed check passes in both layouts, and the owner's phone shows 60 or more with `?fps`. The four measures of the reels' edge hold at ten moments of a spin. At 10 Mbit a second and 40 ms delay, the first picture comes at most 1 s later than in the page made by hand, and the report gives both sizes.

### The pictures of Slice 4

They are made outside this repository, where the demo was made, and stay there. The models' license is not settled for a public repository.

| Picture | Today | Needed |
| --- | --- | --- |
| Figure | four drawings, four lights, one with closed eyes | nothing new |
| Background | one for each layout, with the board painted in | the same two. What the board hides may stay |
| Empty reels | none: symbols are painted on the boards | one for each layout, with the symbols taken out |
| Frame | painted in | cut out of each layout, with its opening |
| Symbols | three kinds in portrait, other ones in landscape | six separate pictures, one set for both |

- **Both layouts share one grid,** and today's boards do not fit it: their proportions differ by 3.5%, and the [play plan](mechanaria-play-a-game.md#from-pictures-to-a-scene) allows 5% of one row, which is 1.7% of the board. So the opening of the portrait frame becomes about 6 of 322 pixels less high when it is cut. If that shows, the landscape frame is used in both layouts, as in the first game.
- **Six symbols fit what is there:** three carved stones, a lantern, a nugget and a crystal. They can be painted and cut with Scenaria's own steps, which can already match symbols to a scene. That needs the graphics card for about an hour.

## What stays out

- **The other full screen demos.** They stay made by hand, and lose the line "Powered by Mechanaria" until each has moved. Those whose figures bend or are cut into pieces need more than this plan has.
- **A figure in pieces, or one that bends.** This figure never bends, and that is part of why it works.
- **Sounds of its own.** The page made by hand is silent. The engine's plain sounds play, or none.
- **Settings of `page.json` in the studio's editor.**
- **Making such a page in Scenaria and Animatica alone.** This plan shows what they would have to write.

## Risks

- **The pictures come late or the symbols do not fit.** They are the only part that no slice can hurry. So they start first.
- **A real game is less tidy than a film.** The demo holds back its last reel before every big win, so it gives the result away. A game may slow down only for what already stands on the reels. So some big wins come without tension. The round behind "Big win" is picked so that it has everything.
- **A phone can be slower than a slowed computer.** The check says nothing about its graphics card. The owner's phone is the last word, and [Slice 14 of Animatica's foundation](animatica-foundation.md#slice-14-measure-on-real-phones) measures more of them.
- **Two rules for a figure,** the jump and the heavy one, could grow into many. A third one is made in Animatica as a clip, not in the command.
