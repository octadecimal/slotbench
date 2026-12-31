# Mechanaria: a full screen demo on the engine

**Status:** active
**Area:** Mechanaria
**Follows:** [Mechanaria: play a finished game for real](mechanaria-play-a-game.md)
**Affects:** Animatica, Shared

Approved on Dec 29, 2026. No slice deploys a site, puts a demo online, changes a server or costs money.

[Planning index](../plans.md) · [Decisions](#decisions) · [What the demo does](#what-the-demo-does) · [Design](#design) · [Order](#order) · [Slices](#slices) · [What stays out](#what-stays-out) · [Risks](#risks)

**Goal** One of the full screen demos, the one with a stone figure, runs on Mechanaria by Jan 12, 2027. It works in portrait and in landscape, looks and moves at least as well as the page made by hand, and never shows fewer than 60 pictures a second, on the measured machine and on the owner's phone.

## Why

The full screen demos are pages of their own, drawn by hand-made code. Their loading screen can say "Powered by Mechanaria". That has to be true. So one of them moves to the engine, and the others drop the line until they have moved too.

The move also gives the engine what every game needs around it: a loading screen, a sharp picture that fits any screen, full screen, a small text about the game, and a rule for its speed.

## Decisions

1. "If any of our demos are running at less than 60fps then that's a red flag", and "we don't want to build battery drainers" (the owner, Dec 29, 2026).
2. "Let's allow our demos to go up to max frame rate. Later in the engine we can configure that" (the owner, Dec 29, 2026). So the screen's own speed is the default, and a game can set a limit.
3. After a demo had become slow on their phone: "Something we want to discover now rather than later" (the owner, Dec 29, 2026). So what a picture costs is limited and measured from the start ([What a picture may cost](#what-a-picture-may-cost)).
4. The demo with the stone figure is rebuilt as a real Mechanaria game, with the loading screen and full screen built into the engine: "Yes!" (the owner, Dec 29, 2026). This releases all slices of this plan.
5. How this game shows its symbols and wins: "Landing style by material. No win boxes. Mix symbols. Note that that's for this game, other games may want different settings" (the owner, Dec 29, 2026). The mix is three carved stones, a lantern, a nugget and a crystal. The set stays [easy to swap](#slice-4-the-stone-figure-plays-on-mechanaria), and these are [choices of each game](mechanaria-play-a-game.md#what-each-game-chooses).
6. 2D stays the goal. The stone figure is the one exception that may be drawn live in 3D: "I'm open to us continuing to keep 3d in our toolkit, I just want to be very conservative; in cases like this, where it actually reduces memory consumption, that's a win" (the owner, Dec 29, 2026). So one move of one figure is drawn live, the throw at a special win ([A figure drawn live](#a-figure-drawn-live), Slices 3a and 3b). All his other moves stay drawings.
7. About the hours of the day: "Please let's make sure this cycles properly" (the owner, Dec 29, 2026). So dawn, day, dusk and night follow each other in this order, and nothing in a round skips an hour or looks like another one ([The hours of a day](#the-hours-of-a-day)).
8. About a figure that notices what happens around it: "That really makes things feel alive" (the owner, Dec 29, 2026). It is a direction for every game ([A world that lives](#a-world-that-lives)).

## Decided for the owner, can be changed

- **The demo becomes a real game,** not a film on the engine's stage. Emotiona's six-symbol math decides each spin, the reels carry separate symbols, and what shows is what the math recorded.
- **One set of symbols for both layouts.** Today the two layouts of the demo show different boards and different symbols, painted into the background. A game has one set. So at least one of the layouts gets other symbols than it has now.
- **A page that needs no server.** The demos are plain files on a web address. So the page can bring its rounds along and draw them itself, with play money.
- **The drawings change only in a big win.** Smaller wins move the resting drawing. The owner liked whole drawings best for big moments, and small live movement for the rest.
- **On Jan 9, 2027 the plan is checked.** If Slice 3, Slice 2a, Slice 3c or one of the play plan's Slices 7 and 10 is not merged by then, or Slice 4 has no pictures, the demo keeps its page made by hand and loses the line.
- **The game has the four hours of the trial's page,** and no longer only day and night. They pass by themselves. A special win no longer brings the night: it can come at any hour, and only [its light](#the-hours-of-a-day) depends on the hour.
- **The trial's newest page is the reference** since Dec 29, 2026, for the hours, the throw, the title, the sounds and the air. The page made by hand stays the one for the big win. The briefs name both with their checksums.

## What the demo does

| What the page does | Where the engine gets it |
| --- | --- |
| Five reels that stop one after another, and the last one much later before a big win | [Slice 8 of the play plan](mechanaria-play-a-game.md#slice-8-reels-with-weight) |
| An amount that counts up | Slice 5 there |
| Boxes with a glow. The game takes the way that the owner chose since: no box, the winners light up and the rest steps back | [Slice 5e](mechanaria-play-a-game.md#slice-5e-boxes-that-never-touch-and-wins-without-boxes) there |
| Symbols are painted in and stay still. The game's land as what they are made of, and come alive in a win | [Slices 7](mechanaria-play-a-game.md#slice-7-symbols-that-move-in-their-own-way) and [7a](mechanaria-play-a-game.md#slice-7a-symbols-with-a-light-of-their-own) there |
| Nothing is celebrated that is not won | Slice 5c there |
| The figure is one of four whole drawings, or the resting one with its eyes closed. Nothing of it bends. It is only tilted, squashed and stretched at its feet, over a soft shadow that stays on the ground | The motion format can already do it, with one joint at the feet and [another picture of a part](animatica-foundation.md#slice-11c-show-another-picture-of-a-part). The rule that writes such a clip is missing: Slice 3 |
| Light inside the stone, a second picture that is added on top and pulses | Missing: Slice 3 |
| It breathes, sways and blinks on a clock of its own that no round starts again | The idle clip goes on under a win, but starts at zero after a skip: Slice 3 |
| Dust along the ground at each change of drawing, and coins on a big win | The motion format has the particles, but they start only in the middle of their place. [Slice 6 of the play plan](mechanaria-play-a-game.md#slice-6-a-figure-that-jumps-and-particles) adds its edges. The rule is missing: Slice 3 |
| The whole picture shakes at the blow | Missing: Slice 3 |
| Loading screen, blurred borders, full screen, small text, one-line credit | Missing: Slice 2 |
| A picture as sharp as the screen, less sharp when the device is too slow | The engine always draws at the screen's full density: Slice 1 |
| One link for both layouts, which turns with the phone | Done |
| Not in the page made by hand: dawn, day, dusk and night, the sound of the place, air that moves and a title on the frame. They come from another page of the trial | Slices 2a, 3c, 3d and 3e |
| Not in the page made by hand: at three or more of the special symbol the figure throws a stone, which breaks them. It comes from another page of the trial | Slices 3a and 3b |

## Design

### Speed

- **As fast as the screen, unless the game sets a limit.** The limit is one number, `maxFrameRate`, from 30 to 240. It holds for the whole page: with it, the clock's frame listeners and the drawing run at most that often.
- **Movement goes by time,** never by the number of pictures. At 60, 120 and 144 a second everything is in the same place at the same time.
- **Nothing is drawn that nobody sees.** A game in which nothing moves asks for no picture, as today. A hidden page draws nothing at all. Today a waiting timer can still make it draw. When the page is seen again, it draws once.
- **What counts as a missed picture.** While something moves (a reel, a clip, a particle, a count of an amount, or any other continuous movement, as known from the clock and players rather than the stage's own draw requests), a picture is due at each picture of the screen or at the game's own limit, and one that is not drawn is missed. Discrete changes (such as a balance update or a static hold) make one picture due at the change and are not continuous movement. The command, `?fps`, `?check`, and sharpness step-down all use this single definition.
- **As sharp as makes sense.** The stage draws at the screen's density, but no sharper than two limits allow. On a phone or tablet these are 1.5 points for each pixel of the scene and 1.75 million points in all. Elsewhere they are 2.5 and 5 million. The first is what the pictures can show. The second holds for a scene with large pictures too, which would pass the first at a phone's full density. More costs much and is hardly seen: 1.5 times as sharp is 2.25 times as many points. A game can set its own first limit, `maxSharpness`, from 1 to 3, one number for phones and tablets and one for the rest. A game with a costly figure sets what its measurements show, and not what looks right on a computer. A device whose main pointer is a finger counts as a phone or tablet. At least one point for each pixel of the page is always allowed, even when a limit would ask for less.
- **Sharpness gives way first.** If a device stays under 54 pictures a second for one second, the stage draws a third fewer points, up to three times, but never fewer than one for each pixel of the page. If a step does not help, as on a phone that saves power, it goes back and stays there. A turn or a new size starts all of it again. A game with a limit under 60 is measured against nine tenths of its limit.
- **The speed check is a command, and not part of CI.** It has two parts, because a slowed processor alone does not notice too many pixels: a strong graphics card hides them. A phone's does not.

| Part 1: the work | |
| --- | --- |
| Processor | slowed four times |
| Screens | 892 × 412 and 412 × 892 at density 3.5, 1920 × 1080 at density 1, each in a browser that shows 60 pictures a second, whatever the machine's own screen does |
| What runs | 5 s at rest, a spin with tension, a big win, a special win, and a next spin right after it |
| Counts | what the stage really draws, in every stretch of one second in which something moves, wherever it begins. At rest without an idle clip, the right number is 0 |
| Fails | when such a second misses more than one of its 60 pictures, when the work for more than 1 of 100 pictures takes longer than 16.6 ms, or when the stage had to draw less sharp |
| Says | the slowest second and what ran in it, the time the processor needs for a picture, and the sharpness |

| Part 2: the pixels | |
| --- | --- |
| How | the browser draws everything with the processor and not with a graphics card, as fast as it can. So each further pixel takes time |
| Screens | 412 × 892 and 892 × 412 at density 3.5, as a phone |
| Compared with | a yardstick that runs right before and after it in the same browser: a page of the engine that fills the screen [as often as a game may](#what-a-picture-may-cost), four times or six times for each picture, with the points that a phone gets, 1.75 million or fewer. Both draw all the time while they are measured, also a game that rests, because at rest a game may draw nothing by itself |
| Fails | when the game shows more than 5% fewer pictures a second than the yardstick: at rest against the one with four, and in its most expensive second against the one with six |

- **The first part needs a browser that draws with a graphics card** and shows 60 pictures a second. It measures both before it starts, and refuses to judge otherwise.
- **The yardstick is set once by a real phone.** On the owner's phone both have to keep 60 pictures a second. If one does not, it gets fewer layers until it does, and the budget with it.
- **A real phone is the last word** ([below](#on-the-owners-phone)). With `?check` in its address a page plays the same moments by itself and then shows the result as text: the slowest half second, the moment in which it fell, and the sharpness at the start and at the end. So a phone only has to open a link. It plays the game's recorded rounds. A page that stands alone has them. On a preview, the server hands them out in order and starts again for each run, so both layouts can be tested one after the other. No server for real play can do that.
- **One missed picture a second is allowed,** because measuring alone can cost one. The time that a picture needs also shows whether a screen of 120 would be filled: that takes 8.3 ms.
- **A moment that a game does not have is named as left out,** such as tension before Slice 8 of the play plan, or a special win in Pocket Lines.
- **It takes a game's folder or an address.** So the pages made by hand can be measured in the same way, as long as they name their moments.
- **The rule is for every game and demo,** and stands in Mechanaria's instructions. A pull request that adds something that moves shows the result.

### On the owner's phone

Their screen shows 120 pictures a second when nothing holds it back. One demo fell to 37 in a big win, and they saw it.

- **No half second shows fewer than 60 pictures a second.** This counts what the stage draws in every stretch of half a second in which something moves, wherever it begins, from the first spin on, in each moment of the check and in both layouts: at least 30 pictures. Waiting for the network does not count, nor does a picture in which nothing moves. `?fps` counts in the same way. It holds at the sharpness that the game starts with. If the screen itself is set to 60, one missing picture in a half second is allowed.
- **Each slice that draws has this as a line under Verify.** Its pull request gives a `?check` link, which stays up until the owner has opened it. After the merge it may show `main` instead.
- **A slice that merges on green does not wait for the phone, and the next one does not wait to start.** Both parts of the speed check decide about its merge, and the line for the phone is looked at when the owner has opened the link. If the phone shows less, mending it comes first: no further slice that draws starts or merges before that. Slice 4 is merged only after the phone has passed.

### What a picture may cost

A demo made by hand became slow on a phone when it filled the screen. The new page around it cost nothing. All of it came from the canvas: 4.6 times as many pixels, times about nine layers that each covered the screen. A second demo was slow for other reasons: it drew eleven soft shadows anew on every picture of a big win, a button blurred the moving game behind it, and a small figure was drawn almost four times as large as it was shown. The engine could make the same mistake. Today it draws at the full density of the screen, and it hands a picture to the graphics card only when the picture is first shown, so the first spin can stutter.

- **A budget for layers.** Everything that is drawn for one picture, added up, covers the canvas at most four times at rest and six times at any moment. Each piece counts with its rectangle, as far as it lies on the canvas. What is drawn into a picture in between counts twice, as with a filter or a mask that is a picture. A mask that is a plain shape does not. Empty edges count too, so pictures and meshes leave them out. By a first count, Pocket Lines draws about two at rest and four in a big win. Sample Six comes close to both limits, or a little over them, mostly through its mask, its frame and empty stand-ins. These are first values, and the yardstick's phone decides about them.
- **Soft light and shadows are made once.** A blur, a glow or a soft shadow is a picture that is made while the game loads, or again after a new size. None is made for a picture of the round, and no blur, soft shadow or filter runs live in a win. Two exceptions stay, because the motion player needs them: a figure in parts that is see-through, and an outline or a sheen. Their filters are made while the game loads, and not at each start. They are only as large as the piece is shown, and count twice in the budget.
- **Nothing is drawn larger than it is shown.** A picture in between has the size that the piece has on the screen, and not that of its source. The command makes a picture smaller that has more than 2.5 points for each pixel it covers in the scene at its largest.
- **High smoothing is only for pictures that are kept.** Nothing that is drawn live on a canvas asks the browser for its best smoothing (`imageSmoothingQuality`). In the demos made by hand that setting alone halved the speed, with no difference to see. It may be used once, while a picture is made ready. The smaller copies that the graphics card makes of a picture when it is loaded stay, because they cost nothing in a round.
- **Only the reels are masked and cleared,** never the whole screen for their sake. A made game's mask is a picture as large as the scene. The stage cuts it to what is not empty when it loads it, so the format of the scene stays as it is.
- **The page over the canvas costs nothing either.** No button, window or text blurs or filters the game behind it, as with `backdrop-filter`: the browser would do that again for every picture. They have a plain dark ground.
- **Everything is on the graphics card before the first spin,** for both layouts and both looks. **The first big win is ready too:** everything that a win draws is drawn once while the game loads, never on the visible canvas and without sound, and no round, balance or clock notices. The loading ends only then. After the browser took the graphics away, it happens again before the game goes on.
- **In a round nothing new is made:** no picture, no texture and no upload, also in the first one. **So an amount that counts is put together from digits that are ready.** Today its words are drawn anew at each step. Words that change, such as the balance after a bet, may be drawn anew once for each change.
- **CI can test this without a graphics card,** because it counts and does not time. So each game is tested on each change, and a slice that goes over the budget is seen at once.

### The page around a game

- **A game's folder can hold one more file, `page.json`.** Without it a page looks as today. It has what belongs to the page and not to the game: the limits of the frame rate and the sharpness, the loading screen, the text of the small window, the credit, the full screen button, and buttons that show a recorded round. It has a schema and is checked at the start like the other files. It is not part of the game's fingerprint, because it changes no round.
- **The parts look as in the demos.** The two shared files of the demos are the visual specification: their sizes, colors, icons, texts and times are taken over. They are rewritten in TypeScript in the client, and the old files are not copied in.
- **The loading screen** follows the real progress and closes when the first picture is drawn. It is calm: one slow movement and a fade, no turning, blur or zoom. If loading fails, it says so and offers another try. The line "Powered by Mechanaria" is always true here.
- **The picture fits the window as large as it can,** whole or down to its safe area, as the scene says. What is left at the sides shows the scene's own background, blurred and darker. It is drawn once for each size, layout and look, at a density of at most 1.5, and costs nothing while playing.
- **Full screen, the text and the credit** are ordinary elements of the page over the canvas, inside the phone's safe area. They cover no reel, button or readout. The words and the address of the credit are fixed in the code, as in the demos. Where the browser has no full screen, as on an iPhone, that button is missing.

### A page that needs no server

- **The build can write a page that stands alone.** It takes every round of the game's package with its weight, and the bets, the start balance, the currency and the shortest spin of the game's file. All of it goes through the same checks as at the server's start, also the one that no bet leaves a part of a cent. A build for a server never holds the rounds, and a page that stands alone has no workbench.
- **The page then answers its own requests** in the words that the server uses, so the engine does not know the difference. It draws a round by weight with the browser's secure random numbers and whole numbers only, in the way of the server's own drawing, so that no round is favored. The reader of Emotiona's packages stays out of the browser. The balance is play money and lives in the tab.
- **A button can show a recorded round by name,** such as "Big win". It says which of the game's recorded rounds comes next and then presses spin, so it works only when a spin does. It is an ordinary round with a chosen result, and the small text says so. It stands beside or under the picture where there is room, and otherwise in a corner of it. It covers no reel, button or readout. Where no place is free, as on a very small phone, it stands in the small window with the text, which closes when the button starts a round. A page with such buttons always has that window. It exists only in a page that stands alone.
- **Its pictures are written as WebP,** because the command's PNG files would be several megabytes.
- **No page that stands alone takes a wallet or real money.** Its rounds can be read by anybody.

### A heavy figure

- **All drawings of the figure share one canvas,** with the feet at the same point. The command makes it. They become one part with other pictures, so there is never a moment with two figures or none. The mesh leaves out what is empty in all of them. A light is cut to what shines. All movement is that of one joint at the feet, and never of the whole piece. So the shadow stays on the ground. The command draws it: a soft flat ellipse as wide as the figure is high.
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

### A figure drawn live

Drawings are right for a blow, which happens in one frame. A throw is seen all the way. As drawings it took 42 pictures, 1.5 MB to load and about 120 MB of memory, and still looked like steps. Drawn live from 13 stones, the same throw takes 0.16 MB and about 6 MB, and every picture of the screen shows a new pose. So here 3D saves something, and nowhere else in this plan.

**It is kept small on purpose:**

- **Only for the throw,** which lasts 2.7 s. At rest and in every win the figure is its drawings. Nothing else may need a live figure: without it, a game loses the throw and nothing more.
- **On one condition.** On the trial's page the figure is drawn live at rest and in smaller wins too, so nothing changes there. Here there are two changes, just before and just after the throw, and nobody may see them. If one can be seen, the figure is drawn live at rest and in the small and medium win too, as on that page, and becomes a drawing only for the big win. Then it does not blink, as on that page, and it still has to keep the budget at rest. Slice 3a finds this out before Slice 3b starts.
- **Beside the motion format and not in it.** The format and Animatica learn nothing of 3D, and the scene's format stays as it is. The live figure has a small file of its own, which the game's file names. Its code, with everything that flies and breaks in the throw, is one folder that only a game with a throw loads. So it can be taken out again without a trace. This is the one exception to [the one way to move](mechanaria-play-a-game.md#one-way-to-move).
- **No 3D library.** It is an ordinary mesh of PixiJS with a shader of its own, in the place of the figure.
- **At most one in a game.**

**How it works:**

- **The file** has the stones as corners and faces, the joint that each hangs on, where each corner lies in the one picture, the points of light, the view, and the throw. The throw is the turn and place of each joint and the strength of the light, 60 times a second. A turn is stored as a quaternion, so no arm goes the long way round. So no curve of the trial becomes code of the engine. The file also names the hand and the moment when the hand lets go.
- **It takes the place of the resting drawing** in one frame, and gives it back in one frame. Both have the same canvas and the feet on the same point. The first and the last pose of the throw are the resting drawing, so nobody sees the change. The motion player says how the joint at the feet stands and how bright the light is at that moment, and the live figure takes both over. So the breathing goes on. The shadow on the ground stays the one of the drawing. The live figure has no closed eyes. A blink in that time does not show.
- **Its lights** shine on the stone near them, and each has a soft glow around it, one small picture that is made once.
- **The second look:** if the figure's drawings have a second look, the file has a second picture for it, made with the same calculation as the drawings' own, and the live figure passes from one to the other together with the scene. Without one, it gets the same tint as the drawings. With [hours](#the-hours-of-a-day) the second picture is the one for the night, and at the other hours the figure has the tint of the drawings.
- **The stones need depth,** because no order of drawing is right for them. Only this figure has it. It is drawn into a picture in between, which has a depth buffer of its own that is cleared each time, and smooth edges where one stone crosses another. That picture is made while the game loads, and once more after a new size, a turn or a step of the sharpness. It has the size of the figure on the screen, is drawn only while the live figure shows, and counts twice in [the budget](#what-a-picture-may-cost), also while the scene passes into its second look.
- **Fading, tint, mask and order** then work as for any picture.

A test page with this figure inside PixiJS ran smoothly on the owner's phone. Drawn straight onto the canvas, it cost about 0.4 ms for each picture more than a drawing, on a computer slowed down four times, and smooth edges about 0.5 ms more. The picture in between has not been measured. If it is too slow, the smooth edges are switched off. Not tested yet: what it takes from the battery, and WebGPU. The engine draws with WebGL. Where the figure cannot be drawn live, there is no throw.

### The throw

It is what this game does at a special win (`feature`), before the win itself is shown. The times are those of the trial, counted from the moment when all reels rest:

| When | What happens |
| --- | --- |
| 0 ms | the scene starts to pass into its second look, over 1,400 ms and not 600. In a game with hours, as here, [the light of the hour](#the-hours-of-a-day) changes instead, in the same time |
| 60 ms | a stone lifts from the ground beside the figure |
| 350 ms | he leans back, and the stone hangs above his fist and turns. It never touches it |
| 1,560 ms | he lets go. The stone flies on an arc, turns, gets smaller and has a short trail. Dust at his feet |
| 1,980 ms | it hits the special symbol that lies furthest to the right. The symbol breaks into its pieces, with a flash, crumbs, dust and a small shake |
| 2,040 ms | a light jumps from the broken one to the next on its left, which breaks at 2,330 ms. The one after it breaks at 2,680 ms, and any further one 350 ms later each |
| 2,700 ms | he stands at rest and is the drawing again |
| 720 ms after the last hit | the last pieces are gone, and the win starts |

- **Where a symbol broke, a mark of light stays in its cell** until the reel carries it away, or new symbols fall into its place. In a game with falling symbols the throw is what breaks these symbols, and they do not break twice. The recorded grid does not change. A mark counts as a winning symbol: it stands above the dark sheet, or has its box. It has no shadow and shines by itself. It plays no clip of a win, also when a line crosses its cell.
- **Then the win is shown as always,** with the light of the winners, the amount and what the figure does for its size. The sign for a special win and its sound come with it. So with three special symbols this round is 3.4 s longer than without a special win. In a game without a throw it stays 0.6 s.
- **The way out of the second look,** or of the shade, stays as it is, 600 ms from the end of the round.
- **With two special symbols nothing of this happens.** The tremble of the tension only ends.
- **No throw and no broken symbol** come with less movement asked for, a strength of 0 or a device that cannot draw the figure live. The special win is then shown as in a game without a throw, also in its length.
- **A press skips all of it.** The marks are there at once, and the amount is right. The same holds for a jump or a reload to a moment after the throw.

### The hours of a day

A light that changes, and that comes from something in the scene, is a large part of why this demo feels as good as it does. So the game has four looks that follow each other without a win: dawn, day, dusk and night, and then dawn again. The list names them in `hours`. Another game can have two or six, or none.

| Hour | Ends after this many rounds | Or after this long without one |
| --- | --- | --- |
| Dawn | 1 or 2 | 20 s |
| Day | 5 or 6 | 60 s |
| Dusk | 2 | 25 s |
| Night | 2 or 3 | 40 s |

- **The order is strict.** Each hour can only be followed by the next. No win, tension, throw or button skips one, holds one or brings one, and none looks like another hour.
- **Every finished round counts the same,** won or lost. The time without a round adds up within the hour, and only while the page can be seen. Whatever comes first ends the hour.
- **A change takes 4 s, slow at both ends,** in one movement for everything: the scene, the frame, the reels, the title, the symbols and the figure. It starts only between two rounds, when the last win, its shade and the change before have ended. It goes on under the next round, also when that is skipped: a skip ends what belongs to the round, and the sky does not jump.
- **A game starts by day,** which is the scene's normal look, also after a reload. A jump and a replay leave the hour as it is.
- **The blue of the day must not turn green on its way to orange.** Plain fading does that. So the changes from day to dusk, from dusk to night and from night to dawn each pass through three more pictures of the scene, at about 28, 50 and 72% of the way for the first and at 25, 50 and 75% for the others. Each is a look of its own that names only the scene, and no hour rests in it. From dawn to day none is needed.
- **Few pictures are needed.** The scene, the frame, the empty reels and the title have one for each hour. The figure has two, for the day and for the night, and a tint of the day's at dawn and dusk. The symbols have three, for dawn, day and dusk, and a tint of the day's at night. Gold and crystal run into white by day, so a tint cannot give their dawn and dusk back. For the figure a tint is enough: laid beside its pictures it looks the same. The scene format can hold all of this as it is, because its looks are a list.

**The hour never touches the odds.** The round is drawn first, by the server or by the page that stands alone, and neither is told the hour. How many rounds an hour lasts comes from other random numbers than the round. The hour is no part of a round's record. So it cannot say anything about the next round, and a win has the same length, count, sound and movement at each hour.

**A special win can come at any hour,** because nobody may hold a result back until the light suits it. So the game chooses only how its light looks:

| Hour | What a special win does to the light |
| --- | --- |
| Dawn, day and dusk | a shade darkens the surroundings by 28%, and never by more than a third: the scene, the frame and the empty reels. The feet of the frame go with it. The figure and the symbols keep their brightness. The trial's page also darkens the empty reels a second time. That is left out, because it is more than a third. The figure's light falls on the ground around it at a quarter of its strength at night. The hour stays as it is |
| Night | nothing gets darker. The light on the ground gets three quarters stronger |

- It comes within 600 ms, or 1,400 ms with [a throw](#the-throw), and leaves within 600 ms from the end of the round. The next hour can start only after that.
- **Tension uses the same shade** in this game, with 28% in place of 42%. A special win goes on from there, and the two never add up. At night it comes with no shade. With less movement asked for, tension has no shade, and a special win keeps its own.
- **In a game with hours a special win changes no look.** Every other game keeps [the change that it has](mechanaria-play-a-game.md#slice-5d-a-special-win-comes-and-goes-softly).
- **The trial's page shows a throw only at dusk or at night.** It can, because it is a film that picks what comes next.

### The sound of the place

- **Two loops, made from real recordings,** one for dawn and day and one for dusk and night. When the hour changes they pass into each other over 6.5 s, as on the trial's page, with the same loudness together. They are quiet from the start: 20 on a plain slider from 0 to 100.
- **Music is off** until the player switches it on. The switch is there only if the game has music.
- **Short sounds are soft,** such as a reel that stops, a landing or the blow. Each can have several versions. The next is picked at random and never twice in a row.
- **A sound button** stands with the corner elements of [the page around a game](#the-page-around-a-game). It opens a small panel with three rows: all sound on or off, the sound of the place with its slider, and music. The trial's page has more there, such as buttons for an hour or a throw. They are not taken over. The browser remembers them. It allows a sound only after the first press, and a page that cannot be seen is silent.
- **No sound of a win** comes in a round that pays its bet or less.

### A world that lives

The owner wants this in every game: a world in which something happens without a spin, and a figure that notices it.

- **The air** moves all the time: dust, a few fireflies, stars that flicker. The list says how much of each there is at each hour. By day it is only dust in the sun and thin mist above the ground.
- **An event is one small scene:** something happens, a quarter of a second later the figure sees it, answers, and both rest again. A light that floats past and a figure that turns its glow to it is one. It has a cause that can be seen, so it is not only more particles.
- **Events are rare.** One comes every 20 to 40 s, never the same twice in a row, and only while no round runs and no amount shows. If a spin starts meanwhile, it eases out within 300 ms, and the spin does not wait.
- **An event belongs to no result.** No win and no loss starts, picks or hurries one, and it stands in no record. So it cannot be read as a hint.
- **The scene format needs no new field for it.** The air and the events are clips of the motion document that comes with the scene. One clip can already move the figure and other things together. The game's file says which of them are events and at which hours they may come. So Animatica can make them, and a scene without any stays as it is.
- **The title is a piece of the scene:** a small carved sign on the upper edge of the frame, with the light of each hour. Its own light rests dim. In a win above the bet, and at a throw, it fills from one end to the other, glows and sinks back. The sign itself does not swell, unlike a [free logo](mechanaria-play-a-game.md#slice-6-a-figure-that-jumps-and-particles), because it hangs on the frame. Now and then a glint passes over it, by a clock of its own and never by a round.
- With less movement asked for or a strength of 0 there is no event and no air, and the title only gets brighter. The hours still pass.

## Order

**Since Dec 31, 2026 this plan waits.** Another game goes first, one with [reels that open](mechanaria-play-a-game.md#reels-that-open), and the play plan's Slices 10, 7 and 7a wait with it. The slices here stay approved. The order below still holds, and the dates do not. Until this plan goes on, the demo keeps its page made by hand, without the line.

- **Needed from the play plan:** Slices 5, 5a, 5c, 5d, 5b, 5e, 6, 8, 9, 10, 7 and 7a, in that order. Slices 9 and 10, the falling symbols, came in on Dec 30, 2026 and go before everything that is open here. Neither waits for Slice 8. Slices 7 and 7a became part of it when the owner chose how this game shows its symbols and wins (Decision 5).
- **Slice 1 can start at once,** beside the play plan's Slice 5c, or right after it. It has to be merged before Slice 1a, which measures with it. Both change the stage, so the later one rebases.
- **Slice 1a right after the play plan's Slice 5d,** which needs Slice 1, and before its Slices 5b and 6. So the budget counts the soft change of look too. Slice 5b repairs how pictures come back to the graphics card, and Slice 1a changes how they get there. So 5b comes second and does its work once.
- **Slice 2 after Slice 1a.** Sample Six passes the speed check only then. It needs nothing of the wins.
- **Slice 3 after Slice 6 of the play plan,** because it adds a second rule beside the jump. **The play plan's Slice 7a after both Slice 3 and Slice 7,** because a symbol's light is the light that Slice 3 brings.
- **Slice 3a after Slice 3. Slice 3b after Slice 3a and the play plan's Slice 7,** which gives the winning symbols their clips. Both can be built beside the play plan's Slice 7a.
- **Slice 2a after Slice 2** and the play plan's Slices 5e and 8, whose tension gets its shade. It can be built beside Slice 3 or the play plan's Slice 7, and the later one rebases.
- **Slice 3c after Slices 2a and 3,** whose light on the ground it uses. It goes before Slices 3a and 3b, because the light of the hours is seen all the time and the throw rarely. **After it Slice 3e,** which also needs the play plan's Slice 7a, **and Slice 3d.**
- **Slice 4 last.** Its pictures can be made from now on, and need no code. It needs Slice 3c. It does not depend on Slices 3a, 3b, 3d and 3e, nor on the play plan's Slice 7a. What is not merged of them by Jan 9 comes later, each in a pull request of its own, and the demo goes on without it.
- **At most two of the slices of all plans are built at once,** as everywhere.

The dates as they were:

| By | Merged |
| --- | --- |
| Dec 30 | play plan 5a and 5c; Slice 1; play plan 5d; Slice 1a; play plan 5b and 5e; Slice 2 |
| Jan 2 | play plan 6, 8 and 9 |
| Jan 5 | play plan 10; Slice 2a |
| Jan 8 | Slices 3 and 3c; play plan 7 |
| Jan 9 to 11 | Slice 4 can be looked at. The check of this plan. Of play plan 7a and Slices 3a, 3b, 3e and 3d those that are ready |
| Jan 12 | the owner has looked at it, and what they found is mended |

On Dec 28, twelve slices of Mechanaria were merged. So the code fits into this time, but with the hours there is little room left. The pictures are there.

**If it gets tight,** these are left out first, in this order: the sound of the place (Slice 3d), the world that lives (Slice 3e, and in it all events but one first), the throw (Slices 3a and 3b together), the glint on symbols and the way a symbol's light fills, the tremble during tension, the medium win's own movement. The falling symbols, the slow light and the hours always stay. None of them may be replaced by something that is not true.

## Slices

### Slice 1: As fast as the screen, and never under 60

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Gates:** the builder can open the demos' shared file for the screen, whose numbers this slice takes over, and its checksum is the one in the brief
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`, `docs/plans/mechanaria-full-screen-demo.md`

**Outcome** A game runs at the screen's speed or under a limit, and a command says whether it is fast enough. **Changes for members** The demo is less sharp on a phone that is too slow, instead of jerky.

- [Speed](#speed) says what to build: `page.json` with only `maxFrameRate` and `maxSharpness`, the limit in the clock, the limit and the steps of sharpness in the stage, and the command with both parts.
- **Sample Six gets a recorded round with a big win, and Pocket Lines gets its largest win (`largest-win`),** because Pocket Lines' math pays at most 4 times the bet (medium) and has no big win. The check leaves big win out by name for Pocket Lines. Neither changes any other round.
- **First, today's games are measured,** Pocket Lines and Sample Six, before anything is changed. The numbers go into the pull request.
- **What fails is mended here if it is small.** If the cause is larger, the pull request names it with what it costs, and the coordinator decides where it goes. The check itself is not made easier.
- `?fps` in the address shows the pictures a second, the slowest half second and the sharpness, so that the owner can look at it on a phone. `?check` plays the check's moments and shows the result. Neither loads anything without its word in the address.

**Verify** With a clock held by the test, steps of 60, 120 and 144 a second show the same picture at the same time, in a spin and in a big win. With a limit of 60 on a screen of 144, every second has 59 or 60 pictures, and no two are more than three of the screen's steps apart. A limit under 30, over 240 or that is no number is refused by name. `maxSharpness` changes the limit of phones and the limit of computers each on its own, and a value under 1, over 3 or that is no number is refused by name. Without it the defaults hold. `?check` runs twice on a preview, once in each layout, and shows the same rounds. A hidden page, also one in which a timer ends, and a game in which nothing moves draw no picture in 5 s. After coming back, no clip jumps by the time away in a way it does not today. Slow pictures lower the sharpness step by step. When a step brings nothing, it goes back once and stays. A turn starts again. The picture at density 1 is the same as before this slice. At density 3.5 neither limit is passed in either game, in both layouts, on a phone and on a computer, and words and amounts are still sharp enough to read at 390 pixels wide, with pictures beside those of today. The second part of the check fails for a scene with four more layers that cover the screen, although the first part passes on a machine with a strong graphics card. Run twice, both parts judge the same. The first part of the check passes for both games. The second part's numbers for both are written down, and Slice 1a brings them under the yardstick. The first part fails for a game that wastes 20 ms on each picture, and for one whose stage draws every second picture while the page itself runs freely, and names the moment, and refuses to judge a browser that draws with the processor. On [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second, in both of today's games. If one does, the numbers go to Slice 1a, which mends it.

### Slice 1a: A picture costs little

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Depends on:** Slice 1, mechanaria-play-a-game/5a, mechanaria-play-a-game/5c, mechanaria-play-a-game/5d
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `libs/shared/motion/**`, `apps/mechanaria/**`

**Outcome** The first spin runs as smoothly as the tenth, and no game can grow too heavy for a phone without a test that says so. **Changes for members** The demo loads a moment longer and does not stutter in its first spin.

- [What a picture may cost](#what-a-picture-may-cost) says what to build: the loading onto the graphics card, the first big win while the game loads, the size of pictures in between and of those that the command makes, the count of layers, and the tests that hold both for every game in the folder of games and for a folder that the command makes.
- **First, both games are counted** at rest, in a spin and in a big win, with each layer and what it covers. The list goes into the pull request.
- **Four things are known to be made anew in a round today,** besides the amount: the boxes' soft light while they arrive, with their stamps at the first win; the circle and the star of the particles, at each start; the single pictures of a sheet, for a clip or for particles such as coins, and the filter of an outline or a sheen, at each start; and a picture in between for a figure in parts that is see-through, or for an outline. The first three are made while the game loads. The last stays, as small as the piece, and counts in the budget.
- Empty pictures that only mark a place are not drawn.
- What is over the budget is mended here: layers that never change on their own are merged, empty edges are cut, and the stage cuts soft masks to the reels. The picture stays the same.
- The smoothing of edges by the graphics card is measured with and without. If nothing is lost to the eye, it is switched off when the stage starts. It cannot change later.
- The rule stands in Mechanaria's instructions.

**Verify** From the first picture on, twenty rounds with each size of win, a special win, a second look, a turn and a skip make no texture and upload none, but for words that change, once for each change. No step of a count does it. A new size may, once. After the graphics were taken away and given back, everything is there before the first picture. The spin button that then turns black is a known fault, which Slice 5b of the play plan repairs next. If it goes away here, the pull request says so. The first big win after loading misses no more pictures than the second, and getting it ready shows nothing on the screen and changes no balance, round, clock or sound. Clips with a sheet, coins, an outline and a sheen make nothing new at any start. A picture that is slow to load keeps the loading going, and none is missing in the first spin. Both games stay within the budget at every moment of a big win and of a special win, also while the look changes on the way in and out, in both layouts and looks. An amount that counts looks as before, in each language and currency of the tests. A test finds high smoothing that is asked for outside the making of a stored picture. The test of the layers fails and names the layer for a game with a filter over the whole screen, for one whose reels are masked over the whole screen, for one whose soft shadow runs live in a win, for one that draws a small piece at four times its size, for one that makes a blur in a round, for one that draws an amount anew at each step, and for one with three more sheets over the screen. All pictures of both games are the same as before this slice, within the limit of today's tests. Both parts of the speed check pass. On [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request gives the memory that the pictures take and how much longer the loading is.

### Slice 2: A game as a page of its own

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Depends on:** Slice 1a
- **Gates:** the builder can open the two shared files of the demos, for the loading screen and for the screen around a demo, and their checksums are those in the brief
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/round-picker/**`, `libs/mechanaria/games/sample-six/**`, `libs/mechanaria/tools/**`, `libs/mechanaria/AGENTS.md`, `pnpm-lock.yaml`

**Outcome** Every game can switch on the page around it, and can be built as plain files that need no server. **Changes for members** None in the demo. Sample Six shows all of it.

- [The page around a game](#the-page-around-a-game) and [A page that needs no server](#a-page-that-needs-no-server) say what to build. The two are separate commits.
- A part that `page.json` does not name is not there and is not loaded. Its code is loaded apart from the game's, so a game without it does not grow. The size file shows what each part adds.
- **The corner elements have a plain dark ground.** Older copies of the demos' shared file blur the game behind them, and that is not taken over.
- All texts of the page come from `page.json` or are fixed ones in English. They are shown as plain text and never as markup.
- The page that stands alone can ask search engines to leave it out, with a setting that is on by default.

**Verify** Beside the demo's own page, at the same sizes: the loading screen at its start, in its middle and at its end, a failed load, the borders, the three corner elements and the open window, at 360 × 640, 390 × 844, 892 × 412, 1280 × 720 and 1920 × 1080. Every difference is named. No corner element and no button for a recorded round covers a reel, a button or a readout, also not in the safe area of a phone with a notch. The keyboard reaches each of them, Escape closes the window, and the focus goes back. Full screen on and off, and a turn in each of them. A second look changes the borders. The loading screen never closes before the first picture, also when a picture comes late, and stays with its words when one is missing. The alone page plays fifty rounds with the network switched off after its loading. Over 100,000 draws from a seeded source the share of each round fits its weight, and the return comes out within its expected spread. A reload keeps the balance and the last grid. A shown round pays what its record says, and its button does nothing while a round runs. On a screen without a free place the button is in the small window, which closes when the round starts. A build for a server holds no rounds. The build refuses a package that the server's reader refuses. A game without `page.json` has the same picture and the same first files as before. A test fails when an element over the canvas blurs or filters what is behind it. With all parts of the page switched on, both parts of the speed check pass. The same game with and without the page around it, measured one right after the other in the same run, stays within 10% in both parts, at rest and in a big win. The pull request gives both numbers. On [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second, also in full screen.

### Slice 2a: A light that changes slowly

- **Status:** authorized on Dec 30, 2026
- **Merge:** on green
- **Depends on:** Slice 2, mechanaria-play-a-game/5e, mechanaria-play-a-game/8
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/reels/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `libs/shared/motion/**`, `apps/mechanaria/**`

**Outcome** The stage can pass from one light to another over seconds while the game goes on, and can darken the surroundings without another look. **Changes for members** None in the demo, which has one look.

This is the part of [the hours](#the-hours-of-a-day) that the stage needs. It knows nothing of hours or rounds.

- **A slow change of look is one change,** also when it passes through pictures in between. It gets the target, the time, and the pictures between with their shares of the way, and is slow at its two ends only. Several changes one after the other would stop at each picture. What has no picture between, such as the frame, passes straight from its old one to its new one over the whole time. The pictures between are looks of the scene that name only the elements that they are for, and the stage reads nothing else from them. Blurred symbols and borders are made once for each picture and tint that differs, and none for a look between.
- **Symbols and a figure of the motion player pass along with it.** Today they change in one picture at the start. This holds for a tint and for another picture, at rest, on a reel that spins, and in a clip, also while a clip shows another picture of a part. The motion player may grow by 400 bytes, compressed, to draw a figure in both pictures in the same pose, and its limit rises by what it really needs.
- **A slow change does not belong to a round.** A skip, a jump and a replay do not end it and do not bring back an older look, and nothing of the round waits for it. The trigger is finished as soon as the change has begun. Otherwise a skip in these seconds would find the stage busy and put things back too late, in the next round. The same holds for a shade that no round started. The change of a special win stays as it is. A game uses one of the two for a scene and never both.
- **A slow change that is asked for while one runs waits for its end,** and a newer one takes the place of one that waits.
- **The shade is a trigger of the stage.** It darkens the elements that the game names to a share of their brightness, within a time, on top of whatever their look gives them, and always from the brightness that they have at that moment. It is a tint and adds no layer. It belongs to the round: a skip and a jump take it away or set it as that moment needs.
- **Tension can use the shade.** The reels say when tension begins and ends, and the game's file calls the shade. A setting of the reels then takes away the dark sheet of their own. When the third special symbol lands, the shade stays until the last reel rests, so that a special win goes on from it. Without a third one it leaves when tension ends.
- **The blurred borders** pass between the small pictures of the old and the new look. The pictures in between are not blurred for them.

**Verify** With the clock held and pictures drawn by code: a change of 4 s with no, one and three pictures between, at 0, 25, 50, 75 and 100%. No element stops on the way, none shows a third look, and no channel of a pixel changes by more than 8 of 255 between two frames of 16 ms. The same for a symbol at rest, on a fast reel, in a clip of a win, and for a figure in a clip that changes its picture. A skip, a jump and a replay at each of these points, with a change that something outside the round started: it goes on, no older look comes back, and everything else of the round ends as before, also a fade and a hidden piece. A turn, a new size and lost graphics there. A reload ends in the normal look. A second and a third change during one: only the third follows. The blurred borders pass along, and nothing is blurred for a picture between. The shade at the start, in the middle and at the end of a change, over a picture that comes from the look itself: the brightness is the product of both within 1%. Tension that leads to a special win, also when the third symbol lands before the last reel, and tension that leads to nothing, with the shade and with the sheet of the reels. After a skip no shade is left. A special win in Sample Six gives the same pictures as before. The budget holds with a slow change under a big win. Nothing is made anew in a round. Both parts of the [speed check](#speed) pass during a change. On [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second.

### Slice 3: A heavy figure with light inside

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Depends on:** Slice 1a, mechanaria-play-a-game/6, mechanaria-play-a-game/8
- **Gates:** the builder can open the demo's own page with its pictures, and its checksums are those in the brief
- **Touches:** `libs/shared/motion/**`, `libs/animatica/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`

**Outcome** A figure made of a few whole drawings has weight, and a light that lives in it. **Changes for members** None in the demo, which has no figure.

- [A heavy figure](#a-heavy-figure) says what to build: the light in the motion format and its player, the shake, the one clock of the idle clip, and the rule `heavy` in the command.
- **The list's form gets one optional field for the figure:** the piece that it stands for, its drawings for gathering, the blow and the cheer, the one with closed eyes, a light for each, the colors of the dust, and whether coins fly. A list has this field or the pose for a win, not both. `winPose` stays as it is. Each drawing can also have a picture for the second look, all of them or none. The figure passes to it together with the scene, as the one of the play plan's Slice 6 does. In the second look its light can rest a little brighter, and it can throw a light on the ground, one picture for each layout. That light is an element of the scene, whose strength the stage can set whatever the look is, with room to get three quarters stronger. Nothing here takes for granted that a scene has only two looks: Slice 3c brings more, and then the list says which of them these pictures belong to.
- **Animatica keeps a light that it does not show in its editor.** Opening and saving such a document loses neither the light nor its picture.
- **An idle clip keeps its clock over a skip and a jump.** Today it starts again, and Mechanaria's instructions say so. This slice changes both, for every game.
- **The motion player may grow by 600 bytes, compressed,** for the light, and its limit rises by what it really needs. The pull request gives the number.
- The reels say when tension begins and ends, if Slice 8 of the play plan does not do so already.
- **Sample Six keeps its jump.** A second small list with a block figure, drawn by code, shows the rule and stands in the tests.

**Verify** Beside the demo's own page, with the private pictures outside the repository: the figure at rest at eight moments, in the tremble, at 0, 16, 50, 100, 200 and 400 ms after the blow, in the cheer and on the way back. Place and size within 2 pixels of the scene, and brightness within 5%. Every other difference is named. One difference is known: there the shadow gets up to 10% wider in a big win. At rest, in the tremble, where the idle clip repeats and wherever one clip passes into another, no edge of the figure moves by more than 3 pixels between two frames of 16 ms, and no light changes by more than 10%. That holds also for a spin that follows at once. Only the changes of drawing, the 500 ms after them and the 130 ms before the way back are faster, and they are compared with the demo's own page. Exactly one drawing shows in every frame. The feet stay on their point within 1 pixel. After a skip, a jump and a turn the idle clip is where its clock says. A small and a medium win never show the way back of a big one. The shake leaves the scene exactly in its place, also when it is skipped, and does not come with less movement. A light on a packed part, on another picture of a part, on a picture without a light of its own, with a strength of 0 and over a blend. A quiet round passes the check of Slice 5c. The test that takes the graphics away has the blow as one more moment. The motion document of every existing game gives the same pictures as before. Both parts of the speed check pass with the private pictures. On [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second, with the private pictures too. The same list gives the same folder, byte for byte.

### Slice 3a: A figure drawn live

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Depends on:** Slice 3
- **Gates:** the builder can open the trial's page with the throw, its figure and its script, and their checksums are those in the brief
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `libs/shared/motion/**`, `apps/mechanaria/**`, `docs/plans/mechanaria-full-screen-demo.md`

**Outcome** A game's figure can be drawn live for one move, and nobody sees where the drawing ends and the live figure begins. **Changes for members** None in the demo, which has no figure.

- [A figure drawn live](#a-figure-drawn-live) says what to build: the file with its schema and its limits, the mesh with its shader and its lights, the picture in between, and the change from the drawing and back.
- **The stage gets one trigger, `throw`,** whose code is loaded only where a game has a live figure. In this slice it plays the figure's part, and Slice 3b adds what flies and breaks. A skip ends it at once with the figure at rest.
- **The motion player tells two things about a part:** how its joint stands and how bright its light is. It can also leave out the part's picture and its light while the shadow stays. It may grow by 200 bytes, compressed, for this.
- **The game's file names the live figure's file,** and the reader of a game's folder checks and serves it like the others. The scene does not know of it.
- **The list's field for a heavy figure can name such a file.** The command copies it with its picture. It refuses a canvas other than that of the drawings, a second look, or a night, on only one of the two, and more than 24 stones, 1,500 corners or 6 lights.
- **A script turns the trial's figure into this form.** It stays outside the repository, beside the figure.
- **The second small list gets a live figure of a few blocks,** drawn by code, whose resting drawing is made from it. It shows everything here in the tests.
- The instructions for Mechanaria's libraries say when a figure may be drawn live: only where it measurably saves memory or loading, and only as a part that a game can do without.

**Verify** First the two changes, before the merge: a film of each at twice the size, by day and at night, or in the first and the second look before Slice 3c, in both layouts, with the figure on the trial's newest page beside it. The coordinator looks at them, and nobody can see a jump in outline, light, color or breathing. The films go to the coordinator outside the repository. If a jump can be seen, the slice draws the figure live as [the condition](#a-figure-drawn-live) says, and the pull request says so. Then, in both layouts beside that page and without the sway that the page adds: the move at 0, 350, 800, 1,180, 1,425, 1,500, 1,560, 1,650, 1,780, 1,930, 2,240 and 2,700 ms, within 2 pixels of the scene, and brightness within 5%. Every other difference is named. At both changes, in both layouts, at eight moments of the breathing: at most 0.6% of the figure's pixels differ clearly, no edge moves by more than 3 pixels, and no light changes by more than 10%. Exactly one figure and one shadow show in every frame. Stills every 20 ms show both eyes. No stone shows through another, also on the way into the night or the second look, with a tint, and at half opacity. A skip, a jump, a turn, a new size, a step of the sharpness and lost graphics at five moments of the move. A device that cannot draw it live keeps the drawing and shows no error. Each limit and each wrong canvas is refused by name. A game without a live figure loads no byte of its code and gives the same pictures and the same folder as before. Nothing is made anew in a round. The test of the budget counts the move together with the change of look. Both parts of the [speed check](#speed) pass with it, and the pull request gives what it adds to a picture and to the memory. On [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second, with the private figure too. The same list gives the same folder, byte for byte.

### Slice 3b: A throw that breaks the special symbols

- **Status:** authorized on Dec 29, 2026
- **Merge:** on green
- **Depends on:** Slice 3a, mechanaria-play-a-game/7
- **Gates:** the builder can open the trial's page with the throw and its pictures, and their checksums are those in the brief
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/symbols/**`, `libs/mechanaria/modules/win-highlight/**`, `libs/mechanaria/groups/**`, `libs/mechanaria/games/**`, `apps/mechanaria/**`, `docs/plans/mechanaria-full-screen-demo.md`

**Outcome** At a special win the figure throws a stone at the board, and the special symbols break one after another. **Changes for members** None in the demo, which has no special win.

- [The throw](#the-throw) says what happens and when. The command writes it into the game's round when the list names a throw, and all its times stand with the command's other numbers for a win.
- **The list gets one optional field, `throw`.** It names the stone and its light, the pieces of the special symbol with the middle of each, the light of its cracks, the mark that stays, and the point where the stone hits. It needs a figure with a live figure. Without the field, a special win is shown as today.
- **The trigger `throw` of Slice 3a does all of it,** from the cells of the special symbols: it puts them in order from right to left, and moves the stone, its trail, the jumping light and the pieces. The stone follows the hand until he lets go. The pieces hang for 80 ms, part from the others along the cracks, each turning about its own middle, then fall and fade within 640 ms. All of it is measured in cells, so it fits both layouts. It says when each symbol is hit and when the last pieces are gone.
- **Crumbs, dust, trail and flash are small shapes drawn by code,** and need no picture. The trial's beams between ground, stone and fist are left out.
- **The round asks one new field of the engine** whether there will be a throw. It is set when the round starts and is true only if the round is celebrated, has a special win, the strength is above 0 and the figure can be drawn live. The change of look or the shade, the sign and the marks go by it. A replay sets it again.
- **The symbols module can show another picture in a cell** until its reel turns again, for the mark. The recorded symbol stays in the model. It also does so in a replay, so a skip, a jump and a reload show the marks. A cell with a mark ignores the clips of a win.

**Verify** In both layouts beside the trial's newest page, at its dusk and night, or in the first and the second look before Slice 3c, with its pictures outside the repository: the stone, each breaking symbol and the jumping light at 100, 350, 1,000, 1,560, 1,770, 1,980, 2,060, 2,200, 2,330, 2,680 and 3,000 ms, within 3 pixels of the scene. Special wins with three, four and five special symbols, in made-up rounds where none is recorded, on every row, also with a line that wins and one that crosses a mark: each special symbol breaks exactly once, from right to left, and the win starts 720 ms after the last hit, within one frame. The stone leaves the hand without a step. The pieces, laid together, are the symbol. The dark sheet, the marks and the amount in both win styles. The marks are gone when their reel starts, and no broken symbol comes back into its place before. A made-up special win at or below the bet has no throw, and the check of Slice 5c fails on a game whose throw does not ask, and names it. Two special symbols do nothing, also beside a line that wins, which is celebrated as always. With less movement, a strength of 0 and a device that cannot draw the figure live, the round is that of a game without the field, in its pictures and its length. A skip, a jump, a reload, a turn and lost graphics at each time in the table. A spin right after the round, while the second look or the shade still leaves. If Slice 3c is merged, a throw at each hour and in the middle of a change between two. Twenty special wins in a row leave nothing behind. A list with a part of `throw` missing is refused by name. Both parts of the [speed check](#speed) pass with a special win that has a throw and a big win after it. On [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of the whole round in both layouts, with pictures drawn by code.

### Slice 3c: The hours of a day

- **Status:** authorized on Dec 30, 2026
- **Merge:** on green
- **Depends on:** Slice 2a, Slice 3
- **Gates:** the builder can open the trial's page with the hours and its pictures, and their checksums are those in the brief
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/games/**`, `libs/mechanaria/AGENTS.md`, `apps/mechanaria/**`, `pnpm-lock.yaml`, `docs/plans/mechanaria-full-screen-demo.md`

**Outcome** The light of a game goes from dawn to day, dusk and night while it is played, always in this order, and never touches a result. **Changes for members** None in the demo, which has one look.

- [The hours of a day](#the-hours-of-a-day) says what to build.
- **A small new module holds the hour.** It counts finished rounds and time with the clock system, and says when the next hour is due. The game's file then changes the look, as it does today for a special win. The command writes both when the list has `hours`, and refuses a list with fewer than two hours, with an hour without a scene in one of the layouts, or with a second look beside `hours`.
- **The change of light, the shade and the borders are those of Slice 2a.** The light on the ground is the one of Slice 3, and its strength goes by the hour and by a special win.
- **`?hour` in the address holds one hour** or one point between two, for comparisons and for the speed check.
- **If the throw of Slice 3b is there already,** it gets its light by the hour here. If not, Slice 3b brings it.
- **The title can have a picture for each hour,** in the place that the list has for a logo. A title on the frame does not get [the swelling](mechanaria-play-a-game.md#slice-6-a-figure-that-jumps-and-particles) of a free logo.
- **The pictures of all hours are on the graphics card before the first spin,** as [the budget](#what-a-picture-may-cost) says. The pull request gives the memory. If it is more than 100 MB for the private pictures, the pictures between two hours are kept at half the size, and the pull request shows whether that can be seen.
- **Sample Six keeps its two looks.** The second small list, with the block figure, gets four hours drawn by code.

**Verify** Beside the trial's page, with its pictures outside the repository, in both layouts: each hour at rest, and each of the four changes at 0, 25, 50, 75 and 100%, within 5% in brightness. No sky turns green or gray on the way. In a thousand rounds with every kind of result the hours come only in their order, each lasts as long as the table says, and a change never starts inside a round. The same with no round at all, with a page that is hidden for a minute in the middle of an hour, and with rounds that are skipped as fast as possible. A skip, a jump, a replay, a turn, lost graphics and a reload in the middle of a change. A hundred recorded rounds, played once with hours and once with a second look, have the same requests, answers, results, lengths and sounds. A test finds only the bet and the round's id in each request, also in the page that stands alone, and no field of a round that the new module writes. A special win, and one with a throw if Slice 3b is merged, at each hour and in the middle of each change: before the night the shade takes at most a third of the brightness of the surroundings, not counting the dark sheet over the reels in a win, the symbols and the figure lose none, and at the end all is as before. A win that a change of hour overlaps stays within the budget. A win at or below the bet changes no light. The other games give the same pictures and the same folders as before. Nothing is made anew in a round. Both parts of the [speed check](#speed) pass at each hour and during a change. On [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of a whole day.

### Slice 3d: The sound of the place

- **Status:** authorized on Dec 30, 2026
- **Merge:** on green
- **Depends on:** Slice 2, Slice 3c
- **Gates:** the builder can open the trial's page with its sounds, and their checksums are those in the brief
- **Touches:** `libs/mechanaria/engine/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/games/**`, `libs/mechanaria/groups/**`, `apps/mechanaria/**`, `docs/plans/mechanaria-full-screen-demo.md`

**Outcome** A game sounds like the place it shows, softly, and the player decides how loud it is. **Changes for members** None in the demo, which has no sound of a place.

- [The sound of the place](#the-sound-of-the-place) says what to build. The sound bank already knows the kind `ambience`. New are a sound that fades to a strength within a time, a level for each kind, and a sound with several versions, which stays one sound with one name for the rest of the engine. **The loops belong to the scene and not to a round,** so a skip does not end them, and no round waits while they pass into each other.
- **The list can name sound files:** the two loops, the music, and versions for what already has a sound today. What it does not name sounds as before.
- **`page.json` switches the controls on.** Without it a page shows none of them, and the volume of today's sounds stays as it is.
- The sounds of the trial stay outside the repository. The small list uses sounds made by code.

**Verify** At each hour only the right loop is heard, and in each change the loudness of both together rises or falls by at most 1 decibel beside the louder one. No loop has a gap or a click where it repeats. The slider at 0, 20, 50 and 100, beside the trial's page. Each switch off and on again in the middle of a loop. Switches and level are the same after a reload. Before the first press nothing plays, and no error shows. A hidden page is silent, and goes on when it is seen. Two hundred stops never play one version twice in a row. A quiet round has no sound of a win. A skip ends the short sounds and leaves the loops alone. A game without these sounds loads nothing new and sounds as before. The button and the three rows look as on the trial's page at 360 × 640, 892 × 412 and 1280 × 720, and the keyboard reaches them. The panel has a plain dark ground and covers no reel, button or readout.

### Slice 3e: A world that lives

- **Status:** authorized on Dec 30, 2026
- **Merge:** on green
- **Depends on:** Slice 3c, mechanaria-play-a-game/7a
- **Gates:** the builder can open the trial's page with its air and its title, and their checksums are those in the brief
- **Touches:** `libs/shared/motion/**`, `libs/animatica/**`, `libs/mechanaria/engine/**`, `libs/mechanaria/modules/**`, `libs/mechanaria/games/**`, `apps/mechanaria/**`, `pnpm-lock.yaml`, `docs/plans/mechanaria-full-screen-demo.md`

**Outcome** Something small happens in the scene without a spin, and the figure notices it. The title belongs to the scene. **Changes for members** None in the demo.

- [A world that lives](#a-world-that-lives) says what to build: the air by the hour, the player of events, and the title's light. It fills as a symbol's does in the play plan's Slice 7a, along a line that grows, here from left to right.
- **The list names the clips of the events and the hours in which they may come.** The command copies them. It writes none by rule, because an event is made for one scene.
- **The small list gets two events drawn by code,** one with the block figure. The first real one comes from the trial when the owner likes it, and needs no code.
- **Three things are missing in the player and the stage today:** a stopped effect goes in one picture and has to fade, a clip of the scene that never ends is gone after a skip and has to go on by its own clock, and an effect that runs cannot get weaker as the hour changes. The motion player may grow by 500 bytes, compressed, for this, and its limit rises by what it really needs. If that is not enough, the air is made simpler.
- **One real event is enough for the demo.** One good one is worth more than three.

**Verify** Ten minutes without a round with the clock held: events come within their times, never the same twice in a row, and only at their hours. In a thousand rounds none starts during a round or while an amount shows, and their times are the same whether the rounds were won or lost. A spin at five moments of each event starts as soon as without it, and the figure moves by no more than 3 pixels between two frames of 16 ms. A skip, a jump, a turn and lost graphics in each event leave nothing behind, and the air goes on after each of them. A figure whose resting clip goes on is at its place afterwards. The title in a round at the bet, below it and above it: only the last one wakes it, and the check of Slice 5c passes. The air and the title beside the trial's page at each hour. At each hour a still from second 2 and one from second 8 without a round differ outside the figure. With less movement nothing of this moves, but the hours pass. The budget at rest holds with the air, and the one for any moment with air, an event and a change of hour at once. Both parts of the [speed check](#speed) pass, at rest too. On [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second. The pull request has a clip of one minute without a spin.

### Slice 4: The stone figure plays on Mechanaria

- **Status:** authorized on Dec 29, 2026
- **Merge:** after testing
- **Depends on:** Slice 2, Slice 3, Slice 3c, mechanaria-play-a-game/5e, mechanaria-play-a-game/7, mechanaria-play-a-game/10
- **Gates:** the demo's pictures are ready with their list and checksums, as [below](#the-pictures-of-slice-4); the symbols are the final ones that the coordinator sent
- **Touches:** `apps/mechanaria/**`, `libs/mechanaria/games/sample-six/**`, `docs/plans/mechanaria-full-screen-demo.md`

**Outcome** The owner plays the demo on the engine, on a phone in both directions and on a computer. **Changes for members** None in the repository but mended faults, and what this plan learned.

- The command makes the game's folder and the page that stands alone, both outside the repository.
- **The buttons and readouts keep off the figure.** The list gets an optional place for the spin button and for the readouts in each layout, and a color for their grounds, so that they fit the scene. The words and amounts stay white. The spin button has at least its present size.
- **This game's choices stand in its list:** `landing` is `material`, `wins.style` is `symbols`, its math is the one with [falling symbols](mechanaria-play-a-game.md#falling-symbols), and the pictures are those of the mix. No coins fly, because it is a scene of stone. **It has the four [hours](#the-hours-of-a-day),** with the pictures below. The list names the throw, the sounds, the air and the title's light if their slices are merged.
- **The title** is a small sign on the upper edge of the frame, in the place that the list has for a logo.
- **The amount of a win gets its own place too,** where it lies free of the figure's raised arms: in portrait above the title, and in landscape above or below the board, wherever title, buttons and readouts leave it room.
- **The symbols are easy to swap.** They are six pictures, with the light of those that have one, in a folder of their own, and the list names them by their part in the math and not by what they show. Another set takes other files of the same names and one run of the command. No code, math, recorded round or place on the reels changes.
- What looks wrong is mended here if it is small, first with the small list of Slice 3, so that a test holds it.
- **The pull request shows only pictures drawn by code.** Captures and clips of the demo go to the owner outside the repository.
- **Putting it online is no part of this.** That needs the owner's word for this page.

**Verify** The page made by hand and this one side by side, in both layouts: at rest, in a spin, in tension, in the landing of each material, in each part of a big win, on the way back and in a losing round, as pictures and as one clip each. In landscape the frame is another one than there, so only what stands beside it is compared. The falling symbols are put beside the trial's page that has them, with one, two and at least four wins in a row. The hours, each change between them and the title are put beside the trial's newest page, in both layouts, and so are the throw, the sounds and the air if their slices are merged. The throw is compared at dusk and at night, the only hours at which that page shows it, and by day it is looked at for itself. The symbols and wins are put beside the trial's page, where the owner chose them, and not beside the page made by hand. The coordinator names every difference before the owner looks. The owner says whether it looks and moves at least as well. If they say no, the demo stays as it is and loses the line. Two hundred rounds without an error, a picture missing or a loss that is celebrated. Both parts of the speed check pass in both layouts, and the owner's phone passes with `?check`: on [the owner's phone](#on-the-owners-phone) no half second shows fewer than 60 pictures a second. With a second set of six symbols, drawn by code, only the symbols' pictures, their lights and shadows, their entries in the scene, the motion document and the lists of files differ in the made folder, and every check passes again. The game's file, the math, the places on the reels and all other pictures are the same. The four measures of the reels' edge hold at ten moments of a spin. At 10 Mbit a second and 40 ms delay, the first picture comes at most 1 s later than in the page made by hand, and the report gives both sizes. A second frame with other empty reels and another opening, drawn by code, takes the place of the first in one layout: the reels stand in it, no gap shows and no symbol is cut in either layout, and every check passes again.

### The pictures of Slice 4

They are made outside this repository, where the demo was made, and stay there. The models' license is not settled for a public repository.

| Picture | Today | Needed |
| --- | --- | --- |
| Figure | four drawings, four lights, one with closed eyes | the same, each in the light of the day and at night, and a tint for dawn and one for dusk |
| Background | one for each layout, with the board painted in | for each layout one for each hour, and the nine between two hours. What the board hides may stay |
| Empty reels | none: symbols are painted on the boards | one for each layout, with the symbols taken out, for each hour |
| Frame | painted in | one for each layout, with its opening, for each hour with the same outline. In landscape also its stone feet for each hour |
| Title | none | one for each hour, and its light if Slice 3e is merged |
| Light on the ground | none | one for each layout, for the night |
| Symbols | three kinds in portrait, other ones in landscape | six separate pictures, one set for both, each in the light of dawn, day and dusk, and a tint for the night. For each with a light of its own also that light alone, the symbol with its light dimmed, and the point that the light wakes from |
| For the throw, if Slice 3b is merged | made for the trial's page: the live figure with its pictures for day and night, the stone with its light, the pieces, cracks and mark of the special symbol | the same, made from the resting drawing and the special symbol that the game has. Both layouts use the same resting drawing |

- **All pictures are there since Dec 30, 2026,** in one pack with every hour, the pictures between the hours, the title and the symbols. The brief names it with its checksum. Older packs call the light of dusk day. The pieces laid together differ from the trial's newest page by less than 1% on average, in each hour and layout.
- **The day of the figure and the symbols is made by calculation,** as on that page, where they are a little brighter by day than their painting. A tint can only darken, so the figure's day has to be the picture. The pack also has its dawn and dusk as pictures, for the case that the tint can be told apart in the game.
- **Landscape has another frame than the page made by hand:** the carved stone frame of portrait in place of the board of wood, with empty reels, stone feet and a light on the ground of its own. The feet are a piece behind the frame.
- **The inner edges of both frames are checked** by someone who did not cut them and did not know the numbers. All edges agree within 1 pixel. In pixels of each scene, right and bottom are the first pixel of the frame again:

| Layout | Scene | Hole in the frame: left, top, right, bottom | Grid of the reels: place and size |
| --- | --- | --- | --- |
| Portrait | 672 × 1152 | 73, 321, 599, 637 | 70, 318 and 532 × 322 |
| Landscape | 1152 × 672 | 346, 175, 852, 494 | 343, 175 and 515 × 318 |

- **The painted corners of the wide frame are round** and the hole is not. A symbol that passes a corner covers 2 to 3 pixels of stone there. That is accepted.
- **The frame, the empty reels and the light on the ground can be replaced in each layout.** The list names the pictures and the opening. The command finds the places of the reels from them, and no code, test or clip holds a number of a certain frame, also not those above. Other pictures take a new list and one run of the command.
- **Each layout keeps its own opening, and one grid serves both.** The wide frame was painted a little higher for its width, so the proportions of the two openings differ by about 2%. No frame is stretched and none is scaled for both. By today's measures the command accepts the pair as it is: the grid follows the landscape opening, and in portrait it reaches about 3 pixels under the frame above and below. The reels go on there, so no gap shows, and each symbol has a margin of more than that.
- **The light on the ground** belongs to the night: the figure's light falls on the ground around it, stronger and weaker with it. It stays a picture of its own, because a special win makes it stronger.
- **The six symbols** (Decision 5): three carved stones, a lantern, a nugget and a crystal. The stones and the lantern have a light.

## What stays out

- **The other full screen demos.** They stay made by hand, and lose the line "Powered by Mechanaria" until each has moved. Those whose figures bend or are cut into pieces need more than this plan has.
- **A figure in pieces, or one that bends.** This figure never bends, and that is part of why it works. It is drawn live only for [the throw](#a-figure-drawn-live). A blow or another move drawn live may come later, and nothing here waits for it.
- **Hours, sounds of a place and events in other games.** The parts are there for each of them, and each game decides.
- **Settings of `page.json` in the studio's editor.**
- **Making such a page in Scenaria and Animatica alone.** This plan shows what they would have to write.

## Risks

- **The pictures come late or the symbols do not fit.** They are the only part that no slice can hurry. So they start first.
- **A real game is less tidy than a film.** The demo holds back its last reel before every big win, so it gives the result away. A game may slow down only for what already stands on the reels. So some big wins come without tension. The round behind "Big win" is picked so that it has everything.
- **A phone can still be slower than the check says.** Its second part only stands in for a weak graphics card. The owner's phone is the last word, and [Slice 14 of Animatica's foundation](animatica-foundation.md#slice-14-measure-on-real-phones) measures more of them.
- **A live figure is one more way to draw,** beside pictures and the motion player. It stays one file format, one trigger and one folder of code, and goes again if no second game needs it.
- **The hours came late.** They add four slices and more pictures than all that was there before. So only Slices 2a and 3c have to be ready for the demo.
- **A player may still believe in lucky hours,** as with everything that changes in a game. So no text, sign or sound says anything about an hour, and the small text of the page says that the hours change nothing.
- **Two rules for a figure,** the jump and the heavy one, could grow into many. A third one is made in Animatica as a clip, not in the command.
